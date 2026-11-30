import { fork, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const [command, profileName, ...extra] = process.argv.slice(2);
if (!['run','prove'].includes(command) || profileName !== 'profile-read' || extra.length) {
  console.error('Use npm run perf:baseline -- profile-read or npm run perf:prove -- profile-read.');
  process.exit(2);
}

const profile = { name: profileName, rate: 5, warmupSeconds: 2, measureSeconds: 5, vus: 6, p95BudgetMs: 180 };
const root = path.resolve('artifacts', new Date().toISOString().replaceAll(':', '-') + '-' + process.pid, 'performance');
const revision = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const build = await revision('pilot/server.mjs');
const workload = await revision('performance/baseline.js');
const k6 = process.env.K6_BIN || 'k6';
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^K6_/i.test(key)));

function render(summary) {
  const metrics = summary.measurements;
  const escape = value => String(value ?? 'Unavailable').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const rows = [
    ['Outcome', summary.outcome], ['Variant', summary.variant], ['Fixture variant', summary.serverVariant], ['Profile', summary.profile.name],
    ['Target', summary.environment], ['App revision', summary.appRevision], ['Workload revision', summary.workloadRevision],
    ['Dataset', summary.dataset], ['Warm-up', summary.profile.warmupSeconds + ' s'],
    ['Measurement window', summary.profile.measureSeconds + ' s'], ['Allocated virtual users', summary.profile.vus],
    ['Target rate', summary.profile.rate + ' requests/s'], ['Achieved rate', metrics?.achievedRate],
    ['Measured requests', metrics?.requests], ['Expected requests', metrics?.expected], ['Dropped iterations', metrics?.dropped],
    ['Correctness rate', metrics?.correctness], ['HTTP error rate', metrics?.httpErrorRate],
    ['p95 latency (ms)', Number.isFinite(metrics?.p95Ms) ? metrics.p95Ms.toFixed(2) : null], ['p95 budget (ms)', summary.profile.p95BudgetMs],
    ['Reasons', metrics?.reasons.join(', ')],
  ];
  return '<!doctype html><html lang="en"><meta charset="utf-8"><title>Profile performance baseline</title>' +
    '<style>body{font:16px/1.5 system-ui;max-width:52rem;margin:2rem auto;padding:0 1rem}th,td{text-align:left;padding:.25rem .7rem;border-bottom:1px solid #ddd;overflow-wrap:anywhere}</style>' +
    '<h1>Profile performance baseline</h1><table>' + rows.map(([name,value]) =>
      `<tr><th scope="row">${name}</th><td>${escape(value)}</td></tr>`).join('') +
    '</table><p><a href="summary.json">Run data (JSON)</a> · <a href="k6.log">Runner log</a></p></html>';
}

async function run(variant, settings, serverVariant = variant) {
  const folder = path.join(root, variant);
  const output = path.join(folder, 'k6-summary.json');
  await mkdir(folder, {recursive:true});
  const config = path.join(folder, 'k6-config.json');
  await writeFile(config, '{}');
  const summary = {schemaVersion: 1, variant, serverVariant, profile: settings, environment: 'Isolated local PROFILE-01 pilot',
    appRevision: build, workloadRevision: workload, dataset: 'One synthetic profile with display name Before',
    outcome: 'Run error', startedAt: new Date().toISOString()};
  const app = fork('pilot/server.mjs', [], {env:{...env, PROFILE_VARIANT: serverVariant}});
  let log = '';
  try {
    const [{url}] = await once(app, 'message', {signal:AbortSignal.timeout(10000)});
    const child = spawn(k6, ['run','--config',config,'--no-color','--quiet','performance/baseline.js'], {
      env:{...env, K6_NO_USAGE_REPORT:'true', QA_K6_TARGET:url, QA_K6_PROFILE:JSON.stringify(settings), QA_K6_OUTPUT:output},
      stdio:['ignore','pipe','pipe'], signal:AbortSignal.timeout(60000),
    });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log = (log + chunk).slice(-48000); });
    const [code] = await once(child, 'close');
    summary.exitCode = code;
    summary.measurements = JSON.parse(await readFile(output, 'utf8'));
    const measured = summary.measurements.outcome;
    if ((code === 0 && measured === 'Passed') || (code === 99 && ['Failed','Incomplete'].includes(measured))) summary.outcome = measured;
  } catch (error) {
    log += '\n' + error.message;
  } finally { app.kill(); }
  await writeFile(path.join(folder, 'k6.log'), log);
  await writeFile(path.join(folder, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  await writeFile(path.join(folder, 'k6-report.html'), render(summary));
  console.log(`${variant}: ${summary.outcome} · ${path.relative(process.cwd(), folder)}/k6-report.html`);
  return summary;
}

const good = await run('good', profile);
if (command === 'run') {
  process.exitCode = good.outcome === 'Passed' ? 0 : good.outcome === 'Failed' ? 1 : 2;
} else {
  const cases = [
    ['perf-wrong-payload', profile, 'perf-wrong-payload', 'Failed', 'wrong-payload'],
    ['perf-slow', profile, 'perf-slow', 'Failed', 'latency-budget'],
    ['perf-starved', {...profile, vus: 1}, 'perf-slow', 'Incomplete', 'insufficient-load'],
  ];
  const checks = [];
  for (const [variant, settings, serverVariant, outcome, reason] of cases) {
    const result = await run(variant, settings, serverVariant);
    const detected = result.outcome === outcome && result.measurements?.reasons.includes(reason);
    checks.push({variant, outcome: result.outcome, reason, detected, report: `${variant}/k6-report.html`});
  }
  await writeFile(path.join(root, 'proof.json'), JSON.stringify({good: good.outcome, checks}, null, 2) + '\n');
  process.exitCode = Number(good.outcome !== 'Passed' || checks.some(check => !check.detected));
}
