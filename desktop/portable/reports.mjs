import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { exists, reportDate } from './core.mjs';
import { containedFile } from './plugins.mjs';

const escape = value => String(value ?? '').replace(/[&<>"']/g,
  char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);
const symbol = { Passed: '✓', Failed: '×', Incomplete: '!', 'Run error': '!' };
const palette = value => value === 'Passed' || value === 'Matched' ? 'pass'
  : value === 'Failed' || value === 'Mismatch' || value === 'Missing' ? 'fail' : 'warn';
const badge = (value, mark = '') => '<span class="badge ' + palette(value) + '">' + escape(mark + value) + '</span>';
const table = (columns, rows) => rows.length
  ? '<div class="table"><table><thead><tr>' + columns.map(x => '<th scope="col">' + escape(x) + '</th>').join('') +
    '</tr></thead><tbody>' + rows.map(row => '<tr>' + row.map(x => '<td>' + x + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>'
  : '';
const section = (title, content) => content ? '<section><h2>' + escape(title) + '</h2>' + content + '</section>' : '';
const code = text => '<code>' + escape(text) + '</code>';
const ms = value => Number.isFinite(value) ? Math.round(value * 100) / 100 + ' ms' : '';
const metric = (name, value) => value == null || value === '' ? ''
  : '<div class="metric"><dt>' + escape(name) + '</dt><dd>' + escape(value) + '</dd></div>';
const note = text => '<p class="note">' + escape(text) + '</p>';

async function readJSON(folder, name) {
  try { return JSON.parse(await readFile(path.join(folder, name), 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

const links = [
  ['html/index.html','Playwright report'], ['good/html/index.html','Playwright report'],
  ['k6-report.html','k6 report'], ['zap-report.html','ZAP report'],
  ['page.png','Page screenshot'], ['runner.log','Runner log'],
  ['report.json','Run data (JSON)'], ['k6-summary.json','k6 metrics (JSON)'], ['zap-findings.json','ZAP findings (JSON)'],
  ['playwright-results.json','Playwright results (JSON)'], ['good/native.json','Playwright results (JSON)'],
  ['test-results','Playwright artifacts'],
];

export async function writeReport(folder, entry, project) {
  const [result, perf, zap, pilot, playwright] = await Promise.all(
    ['report.json','k6-summary.json','zap-findings.json','good/summary.json','playwright-results.json'].map(file => readJSON(folder,file)));
  const metrics = [];
  if (entry.target?.name) metrics.push(['Target profile', entry.target.name]);
  const endpoint = result?.origin ?? result?.target ?? perf?.target ?? zap?.target;
  if (endpoint) metrics.push(['Endpoint', endpoint]);
  if (Number.isInteger(result?.status)) metrics.push(['HTTP status', result.status]);
  if (Number.isFinite(result?.elapsedMs)) metrics.push(['Response time', ms(result.elapsedMs)]);
  if (Number.isFinite(entry.durationMs)) metrics.push(['Run duration', ms(entry.durationMs)]);
  const parts = [];
  if (entry.release) {
    const {candidate, before, after} = entry.release;
    const rows = [['Before',before],['After',after]].map(([label, observation]) => [
      escape(label), code(observation?.checkout ?? 'Unavailable'), code(observation?.deployment ?? 'Unavailable'),
      escape(observation?.issue ?? (observation?.clean ? 'Clean checkout' : 'Unavailable')),
    ]);
    parts.push(section('Release verification', note('Candidate ' + candidate) +
      table(['Observation','Checkout commit','Deployed commit','Verification'], rows)));
  }
  if (entry.action?.startsWith('plugin.')) {
    metrics.push(['Check runner', '/plugin:' + entry.action.slice('plugin.'.length)]);
    if (entry.argument) metrics.push(['Argument', entry.argument]);
  }
  const plugin = result?.plugin;
  if (plugin?.summary) parts.push(section('Summary', note(plugin.summary)));
  if (plugin?.metrics && Object.keys(plugin.metrics).length) {
    parts.push(section('Metrics', '<dl class="metrics">' + Object.entries(plugin.metrics).map(([key, value]) => metric(key, value)).join('') + '</dl>'));
  }
  if (plugin?.findings?.length) {
    parts.push(section('Findings', '<ul>' + plugin.findings.map(item => '<li>' + escape(item) + '</li>').join('') + '</ul>'));
  }
  if (result?.operation || (result?.method && result?.route)) {
    parts.push(section('Request', code(result.operation ?? result.method + ' ' + result.route)));
  }
  if (result?.assertions) {
    const a = result.assertions;
    const rows = [[escape('HTTP status'), escape(a.status.expected), escape(a.status.actual), badge(a.status.passed ? 'Passed' : 'Failed')],
      ...a.fields.map(field => [code(field.pointer), Object.hasOwn(field,'expected') ? code(JSON.stringify(field.expected)) : escape('Saved expectation'), escape(''), badge(field.outcome)])];
    parts.push(section('Assertions', table(['Check','Expected','Received','Result'], rows) + (a.error ? note(a.error) : '')));
  }
  if (perf) {
    parts.push(section('Performance', '<dl class="metrics">' + [
      ['Requests', perf.requests + ' / ' + perf.expectedRequests],
      ['Check pass rate', Number.isFinite(perf.metrics?.checks?.values?.rate) ? Math.round(perf.metrics.checks.values.rate * 100) + '%' : ''],
      ['p95 latency', ms(perf.metrics?.http_req_duration?.values?.['p(95)'])],
      ['Maximum latency', ms(perf.metrics?.http_req_duration?.values?.max)],
    ].map(([name,value]) => metric(name,value)).join('') + '</dl>' + note('Latency is informational for this smoke check.')));
  }
  if (zap) {
    parts.push(section('Passive security', note(zap.detail) +
      table(['Observed origin','HTTP messages'], zap.coverage.map(item => [code(item.origin), escape(item.messages)])) +
      (zap.queueDrained === undefined ? '' : note(zap.queueDrained ? 'Passive processing finished.' : 'Passive processing did not finish. Findings may be partial.')) +
      (zap.findings.length ? table(['Risk','Rule','Finding','Origin'], zap.findings.map(item =>
        [escape(item.risk), code(item.rule), escape(item.name), code(item.origin)])) : note('No advisory findings were recorded.'))));
    if (zap.routes) {
      parts.push(section('Signed-in routes', table(['Expected request','Observed','Signed-in responses','Coverage'],
        zap.routes.map(route => [code(route.method + ' ' + route.path), escape(route.observed), escape(route.signedIn), badge(route.status)]))));
    }
  }
  if (result?.findings?.length) {
    parts.push(section('Findings', '<ul>' + result.findings.map(item => '<li>' + escape(item) + '</li>').join('') + '</ul>'));
  }
  const tests = pilot?.tests?.map(item => ({
    title: item.title, project: item.project,
    outcome: ({expected:'Passed',unexpected:'Failed',flaky:'Flaky',skipped:'Skipped'})[item.outcome] ?? item.outcome,
  })) ?? [];
  if (playwright?.suites) {
    function traverse(suite) {
      for (const spec of suite.specs ?? []) for (const test of spec.tests ?? []) {
        tests.push({ title: spec.title, project: test.projectName,
          outcome: ({expected:'Passed',unexpected:'Failed',flaky:'Flaky',skipped:'Skipped'})[test.status] ?? test.status });
      }
      for (const child of suite.suites ?? []) traverse(child);
    }
    for (const suite of playwright.suites) traverse(suite);
  }
  if (tests.length) parts.push(section('Tests', table(['Test','Project','Result'], tests.map(item =>
    [escape(item.title), escape(item.project), badge(item.outcome)]))));
  if (result?.error) parts.push(section('Run error', note(result.error)));
  const nativeArtifacts = (await Promise.all(links.map(async ([file,label]) =>
    await exists(path.join(folder,file)) ? '<li><a href="' + file + '">' + escape(label) + '</a></li>' : ''))).join('');
  const pluginArtifacts = await Promise.all((plugin?.artifacts ?? []).map(async artifact => {
    try { await containedFile(folder, artifact.path); }
    catch { return ''; }
    const href = './' + artifact.path.split('/').map(encodeURIComponent).join('/');
    return '<li><a href="' + escape(href) + '">' + escape(artifact.label) + '</a></li>';
  }));
  const artifacts = nativeArtifacts + pluginArtifacts.join('');
  const logo = await readFile(new URL('./ui/brand/qa-harness-small.png', import.meta.url)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  const logoMark = logo ? '<img src="data:image/png;base64,' + logo.toString('base64') + '" alt="" width="50" height="50">'
    : '<span class="mark" aria-hidden="true">[✓]</span>';
  const output = path.join(folder, 'qa-report.html');
  await writeFile(output, `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(entry.title)} · QA Harness</title><style>
:root{color-scheme:light;--ink:#212831;--muted:#4b5963;--edge:#d9e1e1;--paper:#f3f6f4;--green:#c1ef8e}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.55 system-ui,sans-serif}
.wrap{max-width:940px;margin:auto;padding:0 24px}.hero{background:#12161b;color:#f6f8f7;padding:24px 0 36px}
.brand{display:flex;align-items:center;gap:12px;font-weight:700;color:var(--green)}.brand img{object-fit:contain}.mark{font:700 24px ui-monospace,monospace}
h1{font-size:clamp(1.8rem,5vw,3rem);line-height:1.1;overflow-wrap:anywhere;letter-spacing:-.03em;margin:20px 0 12px}
h2{font-size:1.2rem;margin:0 0 14px}.hero p{margin:0;color:#bdc9cc}main.wrap{padding-top:24px;padding-bottom:40px}
section{background:white;border:1px solid var(--edge);border-radius:13px;padding:20px;margin:0 0 14px;overflow-wrap:anywhere}
.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(155px,1fr));gap:14px;margin:0}.metric dt{font-size:.82rem;color:var(--muted)}.metric dd{margin:0;font-weight:700}
.badge{display:inline-block;padding:2px 9px;border-radius:5px;font-size:.84rem;font-weight:700;white-space:nowrap}
.pass{background:#e2f6d6;color:#24401e}.fail{background:#f8dfdf;color:#78252b}.warn{background:#f9ecd2;color:#654813}
.table{overflow:auto}table{border-collapse:collapse;width:100%;text-align:left}th,td{padding:9px 10px;border-bottom:1px solid var(--edge);vertical-align:top}
th{font-size:.83rem;color:var(--muted)}td:first-child,th:first-child{padding-left:0}tr:last-child td{border-bottom:none}
p.note{color:var(--muted);margin:10px 0}a{color:#235844;text-underline-offset:3px}footer{color:var(--muted);font-size:.83rem;overflow-wrap:anywhere}
code{font:.88em ui-monospace,monospace}ul{margin:0;padding-left:20px}
@media print{body{background:white}.hero{background:white;color:black;padding:12px 0}.brand,.hero p{color:black}section{break-inside:avoid}}
</style></head><body><header class="hero"><div class="wrap">
<div class="brand">${logoMark} QA Harness</div>
<h1>${escape(entry.title)}</h1><p>${badge(entry.outcome, symbol[entry.outcome] ? symbol[entry.outcome] + ' ' : '')} · ${escape(project.name ?? path.basename(project.folder))} · ${escape(reportDate(entry))}</p>
</div></header><main class="wrap">
${metrics.length ? section('Run details','<dl class="metrics">' + metrics.map(([k,v])=>metric(k,v)).join('') + '</dl>') : ''}
${parts.join('')}${artifacts ? section('Evidence','<ul>' + artifacts + '</ul>') : ''}
<footer>Run ${code(entry.id)}</footer></main></body></html>`, 'utf8');
  return output;
}
