import { mkdtemp, writeFile } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { attachedTarget } from './repo-playwright.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const scope = '^http://(?:localhost|127\\.0\\.0\\.1|\\[::1\\])(?::[0-9]+)?(?:/.*)?$';
const localHttp = new RegExp(scope, 'i');

async function waitFor(read, timeout, error) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const value = await read();
    if (value) return value;
    await delay(300);
  }
  throw Error(error);
}

async function saveReport(output, result) {
  const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const rows = result.findings.map(f => '<tr>' + [f.risk, f.rule, f.name, f.origin].map(v => '<td>' + escape(v) + '</td>').join('') + '</tr>');
  const coverage = result.coverage.map(c => '<li>' + escape(c.origin) + ' · ' + c.messages + ' HTTP messages</li>');
  await writeFile(path.join(output, 'zap-findings.json'), JSON.stringify(result, null, 2) + '\n');
  await writeFile(path.join(output, 'zap-report.html'), `<!doctype html><html lang="en"><meta charset="utf-8">
<title>ZAP passive findings</title><style>
body{font:16px/1.55 system-ui;max-width:880px;margin:48px auto;padding:0 24px;color:#20242a}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:10px;border-bottom:1px solid #ccc}
</style><h1>ZAP passive findings</h1><p><strong>${escape(result.status)}</strong> · ${escape(result.detail)}</p>
<h2>Local traffic observed</h2>${coverage.length ? '<ul>' + coverage.join('') + '</ul>' : '<p>No local HTTP traffic recorded.</p>'}
<h2>Advisory findings</h2>${rows.length ? '<table><thead><tr><th>Risk</th><th>Rule</th><th>Finding</th><th>Origin</th></tr></thead><tbody>' + rows.join('') + '</tbody></table>' : '<p>No advisory findings in this report.</p>'}
<p>Coverage is limited to traffic observed during this Playwright run. Findings contain rule metadata and local origins.</p></html>`);
}

export async function runPassive({ root, output, config, cli, port, launch }) {
  const result = { status: 'Incomplete', detail: 'ZAP did not complete.', coverage: [], findings: [] };
  let home;
  let wrapper;
  const cleanup = () => {
    if (wrapper) rmSync(wrapper, { force: true });
    if (home) rmSync(home, { recursive: true, force: true });
  };
  process.once('exit', cleanup);
  try {
    home = await mkdtemp(path.join(os.tmpdir(), 'qa-zap-'));
    const workspace = process.env.QA_ZAP_HOME ?? fileURLToPath(new URL('../../zap/', import.meta.url));
    const proxy = 'http://127.0.0.1:' + port;
    const key = randomBytes(24).toString('hex');
    async function api(endpoint, params = {}) {
      const url = new URL('/JSON/' + endpoint + '/', proxy);
      url.search = new URLSearchParams(params);
      const response = await fetch(url, { headers: { 'X-ZAP-API-Key': key }, signal: AbortSignal.timeout(2500) });
      const data = await response.json();
      if (!response.ok || data.code) throw Error('ZAP API call failed: ' + endpoint);
      return data;
    }
    const java = process.env.QA_ZAP_JAVA || path.join(workspace, 'jre/Contents/Home/bin/java');
    const jar = process.env.QA_ZAP_JAR || path.join(workspace, 'app/zap-2.17.0.jar');
    const daemon = launch(java, [
      '-Xmx512m', '-jar', jar,
      '-daemon', '-silent', '-host', '127.0.0.1', '-port', String(port), '-dir', home,
      '-config', 'api.key=' + key, '-config', 'api.disablekey=false',
      '-config', 'autoupdate.checkOnStart=false',
    ], undefined, 'ignore');
    let exited = false;
    daemon.finished.then(() => { exited = true; });
    await waitFor(async () => {
      if (exited) throw Error('The bundled ZAP daemon exited during startup.');
      try { return (await api('core/view/version')).version; } catch { return false; }
    }, 45_000, 'ZAP did not start within 45 seconds.');
    await api('core/action/setMode', { mode: 'safe' });
    await api('context/action/newContext', { contextName: 'Local HTTP' });
    await api('context/action/includeInContext', { contextName: 'Local HTTP', regex: scope });
    await api('context/action/setContextInScope', { contextName: 'Local HTTP', booleanInScope: 'true' });
    await api('pscan/action/setScanOnlyInScope', { onlyInScope: 'true' });

    const file = path.join(root, '.qa-zap-' + randomUUID() + '.config.mts');
    await writeFile(file, `import loaded from ${JSON.stringify('./' + config)};
const base = ${"(" + attachedTarget.toString() + ")"}(loaded.default ?? loaded);
const settings = { proxy: { server: ${JSON.stringify(proxy)}, bypass: '<-loopback>' }, trace: 'off', screenshot: 'off', video: 'off' };
export default { ...base, use: { ...base.use, ...settings },
  projects: base.projects?.map(project => ({ ...project, use: { ...project.use, ...settings } })) };
`, { flag: 'wx' });
    wrapper = file;
    console.log('Running repository Playwright checks through ZAP in Safe Mode.');
    const run = await launch(process.execPath, [cli, 'test', '--config', wrapper, '--reporter=list',
      '--output', path.join(output, 'test-results')]).finished;
    result.playwrightExitCode = run.code ?? null;
    await waitFor(async () => {
      const queue = await api('pscan/view/recordsToScan');
      if (Number(queue.recordsToScan) !== 0) return false;
      const tasks = await api('pscan/view/currentTasks');
      return Array.isArray(tasks.currentTasks) && tasks.currentTasks.length === 0;
    }, 30_000, 'The ZAP passive scan queue did not drain within 30 seconds.');
    const { sites } = await api('core/view/sites');
    for (const origin of sites.filter(site => localHttp.test(site))) {
      const { numberOfMessages } = await api('core/view/numberOfMessages', { baseurl: origin });
      const count = Number(numberOfMessages);
      if (count > 0) result.coverage.push({ origin: new URL(origin).origin, messages: count });
      if (!count) continue;
      const { alerts } = await api('alert/view/alerts', { baseurl: origin, start: '0', count: '200' });
      for (const item of alerts) {
        const finding = { origin: new URL(origin).origin, rule: item.pluginId, risk: item.risk, name: item.name ?? item.alert };
        if (!result.findings.some(previous => previous.origin === finding.origin && previous.rule === finding.rule)) {
          result.findings.push(finding);
        }
      }
    }
    if (!result.coverage.length) result.detail = 'No local HTTP requests reached the proxy.';
    else if (run.code === 0) {
      result.status = 'Completed';
      result.detail = 'Playwright passed and ZAP finished processing observed traffic.';
    } else {
      result.status = 'Playwright failed';
      result.detail = 'Findings cover traffic captured before the suite stopped.';
    }
  } catch (error) {
    result.detail = error.message;
  }
  await saveReport(output, result);
  console.log(result.status + ' · ' + result.detail + ' ' + result.findings.length + ' advisory findings.');
  return result.status === 'Completed' ? 0 : result.status === 'Playwright failed' ? 1 : 2;
}
