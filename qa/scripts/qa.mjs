import { execFileSync, fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const [command, target, ...flags] = process.argv.slice(2);
const runId = new Date().toISOString().replace(/:/g, '-') + '-' + process.pid;
const root = process.env.QA_DESKTOP_OUTPUT || path.resolve('artifacts', runId);
const smoke = ['api', 'ui'];
const suites = [...smoke, 'visual', 'a11y'];
const write = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + '\n');

function plan(base) {
  let reason = 'Full pilot baseline';
  let files = [];
  if (base) {
    try {
      const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim();
      const mergeBase = git('merge-base', 'HEAD', base);
      files = git('diff', '--name-only', mergeBase, 'HEAD').split('\n').filter(Boolean);
      reason = files.every(f => /^qa\/(tests|pilot)\//.test(f))
        ? 'PROFILE-01 is mandatory smoke' : 'Shared or unknown change requires full suite';
    } catch { reason = 'Missing diff base requires full suite'; }
  }
  return { suites, behaviors: ['PROFILE-01'], reason, files, estimatedDurationMs: null };
}

async function digest(paths) {
  const hash = createHash('sha256');
  for (const file of paths.sort()) hash.update(file).update('\0').update(await readFile(file));
  return hash.digest('hex');
}

async function run(variant, projects, extra = []) {
  const dir = path.join(root, variant);
  await mkdir(dir, { recursive: true });
  const started = Date.now();
  const sources = ['playwright.config.ts', 'package.json', 'package-lock.json'];
  async function addSources(folder) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name);
      if (entry.isDirectory()) await addSources(file);
      else sources.push(file);
    }
  }
  for (const folder of ['tests', 'fixtures', 'scripts']) await addSources(folder);
  const summary = {
    schemaVersion: 1, runId, suite: projects, behaviors: ['PROFILE-01'], environment: 'loopback-pilot',
    appRevision: (await digest(['pilot/server.mjs'])) + '/' + variant, testRevision: await digest(sources),
    candidate: process.env.GITHUB_SHA ?? null, variant, selection: extra.includes('--grep') ? 'Proof candidate' : 'Requested pilot suite',
    outcome: 'environment-error', tests: [], startedAt: new Date(started).toISOString()
  };
  const app = fork('pilot/server.mjs', [], { env: { ...process.env, PROFILE_VARIANT: variant } });
  try {
    const [{ url }] = await once(app, 'message', { signal: AbortSignal.timeout(10000) });
    if (!(await fetch(url, { signal: AbortSignal.timeout(5000) })).ok) throw Error('Pilot unavailable');
    summary.outcome = 'runner-error';
    const runner = spawn(process.execPath, ['node_modules/@playwright/test/cli.js', 'test',
      ...projects.map(p => '--project=' + p), ...extra], {
      stdio: 'inherit', env: { ...process.env, QA_URL: url, QA_OUTPUT: dir }
    });
    const [code] = await once(runner, 'exit');
    const report = JSON.parse(await readFile(path.join(dir, 'native.json'), 'utf8'));
    function collect(suite) {
      for (const spec of suite.specs ?? []) for (const test of spec.tests) {
        summary.tests.push({ id: spec.id, title: spec.title, project: test.projectName, outcome: test.status,
          attachments: test.results.flatMap(r => r.attachments.map(a => a.name)),
          attempts: test.results.length, errors: test.results.flatMap(r => r.errors.map(e => e.message)) });
      }
      for (const sub of suite.suites ?? []) collect(sub);
    }
    report.suites.forEach(collect);
    if (!report.errors.length && summary.tests.length) {
      if (code === 0 && summary.tests.every(t => t.outcome === 'expected')) summary.outcome = 'passed';
      else if (code === 1 && summary.tests.some(t => t.outcome === 'unexpected')) summary.outcome = 'failed';
    }
    summary.evidence = ['native.json', 'html/index.html'];
  } catch (error) { summary.error = String(error); }
  finally {
    app.kill();
    summary.durationMs = Date.now() - started;
    await write(path.join(dir, 'summary.json'), summary);
    console.log(summary.outcome, summary.durationMs + 'ms', dir);
  }
  return summary;
}

if (command === 'plan') {
  const args = process.argv.slice(3);
  console.log(JSON.stringify(plan(args.includes('--changed-from') ? args[args.indexOf('--changed-from') + 1] : undefined), null, 2));
} else if (command === 'run' && ['pr', 'smoke', ...suites].includes(target) && flags.every(f => /^--workers=[1-9]\d*$/.test(f))) {
  const result = await run('good', target === 'pr' ? suites : target === 'smoke' ? smoke : [target], flags);
  process.exitCode = Number(result.outcome !== 'passed');
} else if (command === 'baseline' && target === 'visual' && !flags.length) {
  const result = await run('good', ['visual'], ['--update-snapshots=all']);
  process.exitCode = Number(result.outcome !== 'passed');
} else if (command === 'prove' && target === 'review' && !flags.length) {
  const good = await run('good', ['visual', 'a11y']);
  const cases = [
    { variant: 'shifted-actions', project: 'visual', title: 'PROFILE-01 populated editor layout',
      signals: ['toHaveScreenshot', 'pixels'], evidence: ['profile-editor-expected.png', 'profile-editor-actual.png', 'profile-editor-diff.png'] },
    { variant: 'unlabelled-name', project: 'a11y', title: 'PROFILE-01 meets accessibility rules in the profile and editor',
      signals: ['Accessibility findings in editor', '"label"', '"#name"'], evidence: ['axe-editor'] },
    { variant: 'lost-focus', project: 'a11y', title: 'PROFILE-01 keyboard traversal and focus restoration',
      signals: ['Escape restores focus to Edit profile', 'toBeFocused', 'Received:'], evidence: [] }
  ];
  const checks = [];
  for (const { variant, project, title, signals, evidence } of cases) {
    const bad = await run(variant, [project], ['--grep', title]);
    const test = bad.tests[0];
    let outcome = 'inconclusive';
    if (good.outcome === 'passed' && good.tests.some(t => t.id === test?.id) && bad.tests.length === 1) {
      if (bad.outcome === 'passed') outcome = 'survived';
      if (bad.outcome === 'failed' && test.errors.length === 1
          && signals.every(signal => test.errors[0].includes(signal))
          && evidence.every(name => test.attachments.includes(name))) outcome = 'detected';
    }
    checks.push({ variant, title, outcome, report: variant + '/html/index.html' });
  }
  await write(path.join(root, 'proof.json'), { schemaVersion: 1, runId, behavior: 'PROFILE-01',
    good: 'good/summary.json', checks });
  console.table(checks.map(({ variant, outcome }) => ({ variant, outcome })));
  process.exitCode = Number(checks.some(c => c.outcome !== 'detected'));
} else if (command === 'prove' && target === 'PROFILE-01' && !flags.length) {
  const args = ['--grep', 'persists a saved name'];
  const good = await run('good', ['ui'], args);
  const bad = await run('dropped-write', ['ui'], args);
  const errors = bad.tests[0]?.errors ?? [];
  const intended = errors.length === 1 && ['PROFILE-01 persisted display name', '"After"', '"Before"'].every(s => errors[0].includes(s));
  let outcome = 'inconclusive';
  if (good.outcome === 'passed' && good.tests.length === 1 && bad.tests.length === 1 && good.tests[0].id === bad.tests[0].id) {
    if (bad.outcome === 'failed' && intended) outcome = 'detected';
    if (bad.outcome === 'passed') outcome = 'survived';
  }
  await write(path.join(root, 'proof.json'), { schemaVersion: 1, runId, behavior: target, outcome,
    assertion: 'PROFILE-01 persisted display name', good: 'good/summary.json', bad: 'dropped-write/summary.json' });
  console.log('Proof:', outcome);
  process.exitCode = Number(outcome !== 'detected');
} else {
  console.error('Usage: npm run qa -- plan [--changed-from REF --explain] | run pr|smoke|ui|api|a11y|visual [--workers=N] | baseline visual | prove PROFILE-01|review');
  process.exitCode = 2;
}
