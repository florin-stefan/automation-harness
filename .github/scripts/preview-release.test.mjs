import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { publicSummary, verifyPublicationHandoff } from './staging-handoff.mjs';
import { historyRoot } from '../../desktop/portable/core.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const script = fileURLToPath(new URL('./preview-release.mjs', import.meta.url));
const stagingScript = fileURLToPath(new URL('./staging-handoff.mjs', import.meta.url));
const sha = 'a'.repeat(40);
const runId = '1';
const ready = (tag, date = new Date().toISOString()) => ({
  schemaVersion: 1, status: 'Ready', tag, candidate: sha, runId, maxAgeHours: 1, generatedAt: date,
  checks: ['playwright','k6-smoke','zap-staging'].map(action => ({action, status:'Passed', commit:sha, startedAt:date})),
});

test('publication rejects missing, stale, incomplete, and unrelated staging evidence', () => {
  const tag = 'v0.18.0-rc.1';
  const date = '2026-11-30T09:00:00.000Z';
  const identity = {tag, runId, sha, now: Date.parse(date) + 1};
  const report = ready(tag, date);
  verifyPublicationHandoff(report, identity);
  for (const [label, change] of [
    ['blocked verdict', {status:'Blocked'}],
    ['another workflow run', {runId:'2'}],
    ['another candidate', {candidate:'b'.repeat(40)}],
    ['another tag', {tag:'v0.18.0-rc.2'}],
    ['missing k6 evidence', {checks:report.checks.filter(check => check.action !== 'k6-smoke')}],
    ['incomplete ZAP', {checks:report.checks.map(check => check.action === 'zap-staging' ? {...check,status:'Incomplete'} : check)}],
    ['stale Playwright evidence', {checks:report.checks.map(check => check.action === 'playwright' ? {...check,startedAt:'2026-11-30T07:00:00.000Z'} : check)}],
  ]) assert.throws(() => verifyPublicationHandoff({...report, ...change}, identity), /requires a fresh Ready staging handoff/, label);
});

test('a setup failure writes a blocked artifact without staging credentials', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'qa-release-setup-test-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const tag = 'v0.18.0-rc.1';
  const secret = 'fixture-staging-password-keep-private';
  const summaryFile = path.join(root, 'summary.md');
  assert.throws(() => execFileSync(process.execPath, [stagingScript, 'setup-failed', tag, sha, root], {
    env:{...process.env, GITHUB_RUN_ID:runId, GITHUB_STEP_SUMMARY:summaryFile, QA_STAGING_PASSWORD:secret},
  }), {status:1});
  const json = await readFile(path.join(root, 'handoff.json'), 'utf8');
  const handoff = JSON.parse(json);
  assert.equal(handoff.status, 'Blocked');
  assert.equal(handoff.candidate, sha);
  assert.deepEqual(handoff.checks.map(check => check.status), ['Incomplete','Incomplete','Incomplete']);
  for (const content of [json, await readFile(path.join(root,'index.html'),'utf8'), await readFile(summaryFile,'utf8')]) {
    assert.ok(!content.includes(secret));
  }
});

test('the uploaded handoff preserves per-check evidence without raw staging data', async t => {
  const data = await mkdtemp(path.join(tmpdir(), 'qa-release-public-test-'));
  t.after(() => rm(data, {recursive:true, force:true}));
  const folder = repo;
  const plan = {candidate:sha, origin:'https://staging.example.test', revisionPath:'/revision', maxAgeHours:1};
  const secret = 'private-cookie-or-output';
  const date = new Date().toISOString();
  const input = {...ready('v0.18.0-rc.1', date), ...plan, report:secret};
  const native = [
    ['playwright-results.json', {stats:{expected:3, unexpected:0, flaky:0, skipped:0}, errors:[{message:secret}]}],
    ['k6-summary.json', {requests:5, target:secret, metrics:{http_req_duration:{values:{'p(95)':42}}}}],
    ['zap-findings.json', {routes:[{signedIn:1, path:secret}], findings:[{evidence:secret}], queueDrained:true}],
  ];
  for (const [index, [filename, result]] of native.entries()) {
    const id = '00000000-0000-0000-0000-00000000000' + index;
    Object.assign(input.checks[index], {runId:id, detail:secret, evidence:secret});
    const run = path.join(historyRoot(data, {folder}), id);
    await mkdir(run, {recursive:true});
    await writeFile(path.join(run, filename), JSON.stringify(result));
  }
  const output = await publicSummary(input, plan, folder, data);
  assert.ok(!JSON.stringify(output).includes(secret));
  assert.equal(output.checks[0].metrics.Passed, 3);
  assert.equal(output.checks[1].metrics['p95 latency (ms)'], 42);
  assert.equal(output.checks[2].metrics['Verified signed-in routes'], 1);
  verifyPublicationHandoff({...output, tag:input.tag, candidate:sha, runId, schemaVersion:1},
    {tag:input.tag, sha, runId});
});

test('publishes the existing tag after its draft becomes visible', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'qa-release-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { version } = JSON.parse(await readFile(path.join(repo, 'desktop/portable/package.json'), 'utf8'));
  const tag = `v${version}-preview.1`;
  const artifacts = path.join(root, 'artifacts');
  const bundle = path.join(root, 'bundle');
  const handoffFile = path.join(root, 'handoff.json');
  const stateFile = path.join(root, 'github.json');
  for (const [artifact, name] of Object.entries({
    'qa-harness-windows': `QA-Harness-${version}-win-x64.exe`,
    'qa-harness-mac-x64': `QA-Harness-${version}-mac-x64.dmg`,
    'qa-harness-mac-arm64': `QA-Harness-${version}-mac-arm64.dmg`,
    'qa-harness-linux': `QA-Harness-${version}-linux-x86_64.AppImage`,
    'qa-harness-cli': `qa-harness-${version}.tgz`,
  })) {
    const folder = path.join(artifacts, artifact);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, name), name);
  }
  execFileSync(process.execPath, [script, 'assemble', tag, artifacts, bundle], { cwd: repo });

  await writeFile(stateFile, JSON.stringify({ creates: 0, hiddenReads: 0, visibleReads: 0 }));
  await writeFile(path.join(root, 'gh'), `#!/usr/bin/env node
const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { basename } = require('node:path');
const args = process.argv.slice(2);
const state = JSON.parse(readFileSync(process.env.FAKE_GITHUB_STATE, 'utf8'));

if (args[0] === 'api' && args[1].includes('/commits/')) {
  console.log(process.env.GITHUB_SHA);
} else if (args[0] === 'api' && args.some(arg => arg.includes('/releases?'))) {
  if (state.release && state.hiddenReads) {
    state.visibleReads++;
    console.log(JSON.stringify([[state.release]]));
  } else {
    if (state.release) state.hiddenReads++;
    console.log('[[]]');
  }
} else if (args[0] === 'release' && args[1] === 'create') {
  if (!args.includes('--verify-tag') || args.includes('--target')) {
    throw Error('Create the release using the existing verified tag.');
  }
  state.creates++;
  state.release = { tag_name: args[2], draft: true, prerelease: true,
    body: args[args.indexOf('--notes') + 1], assets: [], html_url: 'https://github.com/test/repo/releases/tag/' + args[2] };
} else if (args[0] === 'release' && args[1] === 'upload') {
  if (!state.visibleReads) throw Error('Uploads started before the draft was visible.');
  state.release.assets = args.slice(args.indexOf('--clobber') + 1).map(file => {
    const bytes = readFileSync(file);
    return { name: basename(file), size: bytes.length, state: 'uploaded',
      digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') };
  });
} else if (args[0] === 'release' && args[1] === 'edit') {
  state.release.draft = false;
} else {
  throw Error('Unexpected gh command: ' + args.join(' '));
}

writeFileSync(process.env.FAKE_GITHUB_STATE, JSON.stringify(state));
`, { mode: 0o755 });

  const publish = () => execFileSync(process.execPath, [script, 'publish', tag, bundle, handoffFile], {
    cwd: repo,
    encoding: 'utf8',
    timeout: 40_000,
    env: {
      ...process.env,
      PATH: root + path.delimiter + process.env.PATH,
      FAKE_GITHUB_STATE: stateFile,
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REF: `refs/tags/${tag}`,
      GITHUB_REPOSITORY: 'test/repo',
      GITHUB_SHA: sha,
      GITHUB_SERVER_URL: 'https://github.com',
      GITHUB_RUN_ID: runId,
    },
  });
  await writeFile(handoffFile, JSON.stringify({...ready(tag), status:'Blocked'}));
  assert.throws(publish, /requires a fresh Ready staging handoff/);
  assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).creates, 0);
  await writeFile(handoffFile, JSON.stringify(ready(tag)));
  const published = publish();
  const { creates, hiddenReads, release } = JSON.parse(await readFile(stateFile, 'utf8'));
  assert.equal(creates, 1);
  assert.equal(hiddenReads, 1);
  assert.equal(release.draft, false);
  assert.equal(release.assets.length, 6);
  assert.equal(published.trim(), release.html_url);
});
