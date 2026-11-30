import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { exists, history, historyRoot, json, loopbackURL, put } from './core.mjs';
import { writeReport } from './reports.mjs';

const exec = promisify(execFile);
const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const policyFile = '.qa-harness-release.json';
export const releaseChecks = [
  {name: 'Playwright', action: 'playwright', native: 'playwright-results.json', html: 'html/index.html'},
  {name: 'k6 smoke', action: 'k6-smoke', native: 'k6-summary.json', html: 'k6-report.html'},
  {name: 'ZAP authenticated', action: 'zap-staging', native: 'zap-findings.json', html: 'zap-report.html'},
];

async function git(folder, ...args) {
  const {stdout} = await exec('git', ['--no-optional-locks', ...args], {cwd: folder, timeout: 10000, windowsHide: true});
  return stdout.trimEnd();
}

export async function releasePlan(folder, ref) {
  let candidate;
  try { candidate = await git(folder, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}'); }
  catch { throw Error('Use a release candidate commit or tag available in this Git checkout.'); }
  if (!sha.test(candidate)) throw Error('Git did not resolve the release candidate to a full commit ID.');
  let policy;
  try {
    const prefix = await git(folder, 'rev-parse', '--show-prefix');
    policy = JSON.parse(await git(folder, 'show', candidate + ':' + prefix + policyFile));
  } catch { throw Error('Commit a valid ' + policyFile + ' in the project folder at the candidate revision.'); }
  const origin = typeof policy?.origin === 'string' ? URL.parse(policy.origin) : null;
  if (!origin || origin.href !== origin.origin + '/' || origin.username || origin.password) {
    throw Error('Set the release origin to an HTTPS origin or an HTTP loopback fixture.');
  }
  if (origin.protocol !== 'https:') loopbackURL(origin.href);
  const endpoint = typeof policy.revisionPath === 'string' ? URL.parse(policy.revisionPath, origin) : null;
  if (!endpoint || endpoint.origin !== origin.origin || endpoint.pathname !== policy.revisionPath || endpoint.pathname === '/') {
    throw Error('Set revisionPath to the path of a same-origin deployment revision endpoint.');
  }
  const maxAgeHours = policy.maxAgeHours ?? 24;
  if (!Number.isInteger(maxAgeHours) || maxAgeHours < 1 || maxAgeHours > 720) {
    throw Error('Set maxAgeHours to a whole number from 1 to 720.');
  }
  return {candidate, origin: origin.origin, revisionPath: endpoint.pathname, maxAgeHours};
}

export async function observeRelease(folder, plan) {
  const observation = {checkout: null, clean: false, deployment: null};
  try {
    observation.checkout = await git(folder, 'rev-parse', 'HEAD');
    observation.clean = !await git(folder, 'status', '--porcelain=v1', '--untracked-files=normal', '--ignore-submodules=none');
  } catch { return {...observation, issue: 'The checkout could not be verified.'}; }
  if (observation.checkout !== plan.candidate) return {...observation, issue: 'The checkout differs from the release candidate.'};
  if (!observation.clean) return {...observation, issue: 'The checkout has tracked changes or unignored files.'};
  try {
    const response = await fetch(plan.origin + plan.revisionPath, {
      signal: AbortSignal.timeout(5000), redirect: 'error', cache: 'no-store', headers: {Accept: 'application/json'},
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Error();
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 16384) throw Error();
      chunks.push(chunk);
    }
    const {revision} = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof revision !== 'string' || !sha.test(revision)) throw Error();
    observation.deployment = revision;
  } catch { return {...observation, issue: 'The deployment revision endpoint could not be verified.'}; }
  if (observation.deployment !== plan.candidate) return {...observation, issue: 'The deployed commit differs from the release candidate.'};
  return observation;
}

function nativeOutcome(action, entry, result, target) {
  if (action === 'playwright') {
    if (!result?.stats || result.errors?.length) return ['Incomplete', 'Playwright did not finish with a usable test summary.'];
    if (result.stats.unexpected > 0) return ['Failed', 'Playwright reported a test failure.'];
    if (entry.outcome === 'Passed' && result.stats.expected > 0 && result.stats.flaky === 0 && result.stats.skipped === 0) {
      return ['Passed', 'Playwright passed without flaky or skipped tests.'];
    }
    return ['Incomplete', 'Playwright reported zero passing tests, flaky results, skipped tests, or a runner error.'];
  }
  if (action === 'k6-smoke') {
    if (result?.target === target + '/' && result.requests === 5 && result.expectedRequests === 5) {
      if (result.outcome === 'Failed') return ['Failed', 'k6 smoke breached its checks for successful, nonempty responses.'];
      if (entry.outcome === 'Passed' && result.outcome === 'Passed') return ['Passed', 'All five k6 smoke requests passed.'];
    }
    return ['Incomplete', 'k6 did not record a complete smoke run against the release origin.'];
  }
  if (entry.outcome === 'Passed' && result?.target === target && result.status === 'Completed' &&
      result.queueDrained === true && result.routes?.length && result.routes.every(route => route.signedIn > 0)) {
    return ['Passed', 'ZAP verified every required signed-in route and finished passive processing.'];
  }
  return ['Incomplete', 'ZAP did not verify signed-in route coverage and finish passive processing.'];
}

async function assess(plan, rule, entry, folder, now) {
  if (!entry) return ['Missing', 'No release evidence was recorded for this check.'];
  const record = entry.release;
  if (record.candidate !== plan.candidate || record.origin !== plan.origin || record.revisionPath !== plan.revisionPath) {
    return ['Stale', 'The result belongs to a different commit or target.'];
  }
  const started = Date.parse(entry.startedAt);
  if (!Number.isFinite(started) || started > now) return ['Incomplete', 'The run timestamp could not be verified.'];
  if (now - started > plan.maxAgeHours * 3600000) return ['Stale', 'The evidence is older than the release window.'];
  for (const observed of [record.before, record.after]) {
    if ((observed?.checkout && observed.checkout !== plan.candidate) ||
        (observed?.deployment && observed.deployment !== plan.candidate)) {
      return ['Stale', observed.issue ?? 'A different commit was checked out or deployed.'];
    }
    if (observed?.checkout !== plan.candidate || observed.deployment !== plan.candidate || observed.clean !== true || observed.issue) {
      return ['Incomplete', observed?.issue ?? 'The checkout and deployment were not verified before and after the run.'];
    }
  }
  let result;
  try { result = await json(path.join(folder, rule.native), null); }
  catch { return ['Incomplete', 'The native result file is unreadable.']; }
  if (!result) return ['Incomplete', 'The native result file is missing.'];
  const verdict = nativeOutcome(rule.action, entry, result, plan.origin);
  if (verdict[0] === 'Passed' && !await exists(path.join(folder, rule.html))) return ['Incomplete', 'The native HTML report is missing.'];
  return verdict;
}

const escape = value => String(value ?? '').replace(/[&<>"']/g,
  char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);

export async function writeHandoff(data, project, plan) {
  const entries = await history(data, project);
  const store = historyRoot(data, project);
  const folder = path.join(store, 'handoffs', randomUUID());
  const report = path.join(folder, 'index.html');
  const now = Date.now();
  const checks = [];
  for (const rule of releaseChecks) {
    const applicable = entries.filter(entry => entry.action === rule.action && entry.release);
    const entry = applicable.find(item => item.release.candidate === plan.candidate) ?? applicable[0];
    const runFolder = entry ? path.join(store, entry.id) : null;
    const [status, detail] = await assess(plan, rule, entry, runFolder, now);
    const check = {name: rule.name, action: rule.action, status, detail};
    if (entry) {
      check.runId = entry.id;
      check.commit = entry.release.candidate;
      check.startedAt = entry.startedAt;
      let file;
      try { file = await writeReport(runFolder, entry, project); } catch {
        const log = path.join(runFolder, 'runner.log');
        if (await exists(log)) file = log;
      }
      if (file) check.evidence = path.relative(folder, file).split(path.sep).map(encodeURIComponent).join('/');
    }
    checks.push(check);
  }
  const status = checks.every(check => check.status === 'Passed') ? 'Ready' : 'Blocked';
  const summary = {...plan, status, generatedAt: new Date(now).toISOString(), checks};
  await put(path.join(folder, 'handoff.json'), summary);
  const rows = checks.map(check => '<tr><th scope="row">' + escape(check.name) + '</th><td><strong>' + escape(check.status) +
    '</strong><br>' + escape(check.detail) + '</td><td><code>' + escape(check.commit ?? '—') + '</code><br>' +
    escape(check.startedAt ?? '') + '</td><td>' + (check.evidence ? '<a href="' + escape(check.evidence) + '">Open result</a>' : '—') + '</td></tr>');
  await writeFile(report, `<!doctype html><html lang="en"><meta charset="utf-8"><title>Release handoff</title>
<style>body{font:16px/1.5 system-ui;max-width:68rem;margin:3rem auto;padding:0 1rem}th,td{text-align:left;vertical-align:top;padding:.7rem;border-bottom:1px solid #bbb}code{overflow-wrap:anywhere}</style>
<h1>Release handoff</h1><p><strong>${status}</strong> · ${escape(project.name)} · ${escape(summary.generatedAt)}</p>
<p>Candidate <code>${escape(plan.candidate)}</code><br>Target <code>${escape(plan.origin)}</code><br>Evidence window ${plan.maxAgeHours} hours</p>
<table><thead><tr><th scope="col">Required check</th><th scope="col">Verdict</th><th scope="col">Run commit and time</th><th scope="col">Evidence</th></tr></thead><tbody>${rows.join('')}</tbody></table>
<p><a href="handoff.json">Download handoff data</a></p></html>`);
  return {...summary, report};
}
