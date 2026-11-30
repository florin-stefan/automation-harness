import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { observeRelease, releaseChecks, releasePlan } from '../../desktop/portable/handoff.mjs';
import { historyRoot } from '../../desktop/portable/core.mjs';

const exec = promisify(execFile);
const repo = fileURLToPath(new URL('../../', import.meta.url));
const SHA = /^[a-f0-9]{40}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const verdicts = ['Passed', 'Failed', 'Missing', 'Stale', 'Incomplete'];
const escape = value => String(value ?? '').replace(/[&<>"']/g,
  char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);

async function projectFor(candidate) {
  const root = await realpath(repo);
  const configured = process.env.QA_RELEASE_PROJECT || '.';
  if (path.isAbsolute(configured) || /[\r\n]/.test(configured)) throw Error('QA_RELEASE_PROJECT must be a repository-relative folder.');
  const folder = await realpath(path.resolve(root, configured));
  const relative = path.relative(root, folder);
  if (relative === '..' || relative.startsWith('..' + path.sep) || /[\r\n]/.test(folder)) throw Error('The staging project must be inside the checkout.');
  const plan = await releasePlan(folder, candidate);
  if (plan.candidate !== candidate || !plan.origin.startsWith('https://') || plan.origin !== process.env.QA_STAGING_ORIGIN) {
    throw Error('The candidate policy must match the HTTPS QA_STAGING_ORIGIN in the staging environment.');
  }
  return {folder, plan};
}

const readJSON = async file => JSON.parse(await readFile(file, 'utf8'));

function numbers(values) {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => Number.isFinite(value) && value >= 0));
}

async function evidenceFor(folder, rule, runId) {
  if (!UUID.test(runId ?? '')) return {};
  let result;
  try { result = await readJSON(path.join(folder, runId, rule.native)); }
  catch { return {}; }
  if (rule.action === 'playwright') {
    return numbers({Passed: result?.stats?.expected, Failed: result?.stats?.unexpected, Flaky: result?.stats?.flaky, Skipped: result?.stats?.skipped});
  }
  if (rule.action === 'k6-smoke') {
    return numbers({Requests: result?.requests, 'Expected requests': result?.expectedRequests, 'p95 latency (ms)': result?.metrics?.http_req_duration?.values?.['p(95)']});
  }
  const routes = Array.isArray(result?.routes) ? result.routes : [];
  return {
    ...numbers({'Required routes': routes.length, 'Verified signed-in routes': routes.filter(route => route?.signedIn > 0).length,
      'Advisory findings': Array.isArray(result?.findings) ? result.findings.length : undefined}),
    ...(typeof result?.queueDrained === 'boolean' ? {'Passive processing finished': result.queueDrained} : {}),
  };
}

export async function publicSummary(summary, plan, folder, data) {
  if (summary.candidate !== plan.candidate || summary.origin !== plan.origin ||
      summary.revisionPath !== plan.revisionPath || summary.maxAgeHours !== plan.maxAgeHours ||
      !Array.isArray(summary.checks) || summary.checks.length !== releaseChecks.length) {
    throw Error('The handoff result does not match the candidate policy.');
  }
  const checks = [];
  for (const rule of releaseChecks) {
    const check = summary.checks.find(row => row?.action === rule.action);
    if (!check || !verdicts.includes(check.status)) throw Error('The handoff omitted a required check.');
    checks.push({
      action: rule.action, name: rule.name, status: check.status,
      commit: SHA.test(check.commit ?? '') ? check.commit : null,
      startedAt: Number.isFinite(Date.parse(check.startedAt)) ? new Date(check.startedAt).toISOString() : null,
      metrics: await evidenceFor(historyRoot(data, {folder}), rule, check.runId),
    });
  }
  return {status: summary.status === 'Ready' && checks.every(check => check.status === 'Passed') ? 'Ready' : 'Blocked',
    generatedAt: summary.generatedAt, maxAgeHours: summary.maxAgeHours, checks};
}

export function verifyPublicationHandoff(report, {tag, sha, runId, now = Date.now()}) {
  const fresh = time => {
    const age = now - Date.parse(time);
    return age >= 0 && age <= report.maxAgeHours * 3600000;
  };
  if (report?.schemaVersion !== 1 || report.status !== 'Ready' || !SHA.test(sha ?? '') ||
      !/^\d+$/.test(runId ?? '') || report.tag !== tag || report.candidate !== sha || report.runId !== runId ||
      !Number.isInteger(report.maxAgeHours) || report.maxAgeHours < 1 || report.maxAgeHours > 720 ||
      !fresh(report.generatedAt) || !Array.isArray(report.checks) || report.checks.length !== releaseChecks.length ||
      !releaseChecks.every(rule => report.checks.some(check => check?.action === rule.action &&
        check.status === 'Passed' && check.commit === sha && fresh(check.startedAt)))) {
    throw Error('Publication requires a fresh Ready staging handoff for this tag, commit, and workflow run.');
  }
}

function render(report) {
  const rows = report.checks.map(check => '<tr><th scope="row"><a href="#' + escape(check.action) + '">' + escape(check.name) +
    '</a></th><td>' + escape(check.status) + '</td><td><code>' + escape(check.commit ?? '—') + '</code></td><td>' +
    escape(check.startedAt ?? '—') + '</td></tr>');
  const results = report.checks.map(check => '<section id="' + escape(check.action) + '"><h2>' + escape(check.name) + '</h2><p>' +
    escape(check.status) + '</p><dl>' + Object.entries(check.metrics).map(([label, value]) => '<dt>' + escape(label) + '</dt><dd>' +
    escape(typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value) + '</dd>').join('') + '</dl></section>');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Staging release handoff</title>
<style>body{font:16px/1.5 system-ui;margin:2.5rem auto;max-width:70rem;padding:0 1rem}th,td{padding:.6rem;text-align:left;border-bottom:1px solid #bbb}dd{margin:0 0 .4rem}</style>
<h1>Staging release handoff</h1><p><strong>${escape(report.status)}</strong> · ${escape(report.tag)}</p>
<p>Candidate <code>${escape(report.candidate)}</code> · Run ${escape(report.runId)}</p>
${report.observedDeployment ? '<p>Observed deployment <code>' + escape(report.observedDeployment) + '</code></p>' : ''}
${report.issue ? '<p>' + escape(report.issue) + '</p>' : ''}
<table><thead><tr><th scope="col">Required check</th><th scope="col">Verdict</th><th scope="col">Run commit</th><th scope="col">Started</th></tr></thead>
<tbody>${rows.join('')}</tbody></table>${results.join('')}<p><a href="handoff.json">Handoff data (JSON)</a></p></html>`;
}

async function writeArtifact(output, report) {
  await mkdir(output, {recursive:true});
  await writeFile(path.join(output, 'index.html'), render(report));
  await writeFile(path.join(output, 'handoff.json'), JSON.stringify(report, null, 2) + '\n');
  if (process.env.GITHUB_STEP_SUMMARY) {
    await writeFile(process.env.GITHUB_STEP_SUMMARY,
      '## Staging release handoff\n\n**' + report.status + '** · `' + report.candidate + '`\n\n' +
      (report.issue ? report.issue + '\n\n' : '') +
      report.checks.map(check => '- ' + check.name + ' · ' + check.status).join('\n') +
      '\n\nDownload **staging-release-handoff** and open **index.html** for the combined report.\n', {flag:'a'});
  }
}

async function waitForDeployment(folder, plan) {
  const deadline = Date.now() + 5 * 60_000;
  let observation;
  do {
    observation = await observeRelease(folder, plan);
    if (!observation.issue || observation.checkout !== plan.candidate || !observation.clean) return observation;
    await delay(Math.max(0, Math.min(10000, deadline - Date.now())));
  } while (Date.now() < deadline);
  return observation;
}

async function main([command, tag, candidate, output]) {
  if (!SHA.test(candidate ?? '') || !/^v[0-9A-Za-z.-]+$/.test(tag ?? '') || !/^\d+$/.test(process.env.GITHUB_RUN_ID ?? '')) {
    throw Error('The staging gate requires a release tag, full commit, and GitHub run ID.');
  }
  if (command === 'project') {
    console.log((await projectFor(candidate)).folder);
    return;
  }
  if (!output || !['run','setup-failed'].includes(command)) throw Error('Expected run or setup-failed plus tag, commit, and report directory.');
  const report = {schemaVersion:1, tag, candidate, runId:process.env.GITHUB_RUN_ID};
  let result = {status:'Blocked', generatedAt:new Date().toISOString(),
    checks: releaseChecks.map(({name, action}) => ({name, action, status:'Incomplete', metrics:{}})),
    issue: 'Staging setup did not finish. Check the configuration and dependency steps in this Actions run.'};
  if (command === 'run') {
    let data;
    try {
      const {folder, plan} = await projectFor(candidate);
      const observation = await waitForDeployment(folder, plan);
      if (observation.issue) {
        result.issue = observation.issue;
        if (SHA.test(observation.deployment ?? '') && observation.deployment !== candidate) {
          result.observedDeployment = observation.deployment;
          for (const check of result.checks) check.status = 'Stale';
        }
        throw Error('Staging preflight did not pass.');
      }
      result.issue = 'The staging checks did not produce a usable handoff. Check tool availability and the committed staging profiles.';
      data = await mkdtemp(path.join(path.dirname(output), 'staging-handoff-private-'));
      await writeFile(path.join(data, 'settings.json'), JSON.stringify({
        k6:process.env.K6_BIN, java:process.env.QA_ZAP_JAVA, zapJar:process.env.QA_ZAP_JAR,
      }));
      const cli = path.join(repo, 'desktop/portable/cli.mjs');
      const response = await exec(process.execPath, [cli, 'handoff', candidate, '--run', '--json', '--data', data, '--project', folder],
        {cwd: repo, timeout: 35 * 60_000}).catch(error => error);
      if (response.code !== undefined && response.code !== 1) throw Error('Handoff did not complete.');
      const summary = await publicSummary(JSON.parse(response.stdout), plan, folder, data);
      if (summary.status === 'Ready' && response.code === 1) throw Error('The handoff returned conflicting verdicts.');
      if (summary.status === 'Ready') verifyPublicationHandoff({...report, ...summary}, {tag, sha:candidate, runId:report.runId});
      result = summary;
    } catch {
      // The public artifact contains fixed diagnostics and numeric evidence. Raw staging output stays local.
    } finally {
      if (data) await rm(data, {recursive:true, force:true});
    }
  }
  await writeArtifact(output, {...report, ...result});
  console.log('Staging handoff · ' + result.status + (result.issue ? ' · ' + result.issue : ''));
  process.exitCode = result.status === 'Ready' ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 2;
  });
}
