import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { attachedTarget } from './repo-playwright.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const scope = '^http://(?:localhost|127\\.0\\.0\\.1|\\[::1\\])(?::[0-9]+)?(?:/.*)?$';
const localHttp = new RegExp(scope, 'i');
const headerName = /^[A-Za-z0-9!#$%&'*+.^_|~-]+$/;
const historyLimit = 1000;

async function stagingProfile(root) {
  let profile;
  try { profile = JSON.parse(await readFile(path.join(root, '.qa-harness-zap.json'), 'utf8')); }
  catch { throw Error('Add a valid .qa-harness-zap.json staging profile to the repository.'); }
  const target = URL.parse(profile?.origin ?? '');
  if (!target || target.href !== target.origin + '/' || target.username || target.password ||
      (target.protocol !== 'https:' && !localHttp.test(target.href))) {
    throw Error('Set the staging origin to an HTTPS origin or a loopback HTTP test fixture.');
  }
  const session = profile.session;
  const cookie = session?.cookie;
  const header = session?.header;
  if (Object.keys(session ?? {}).length !== 1 ||
      ![cookie, header].some(name => typeof name === 'string' && headerName.test(name)) ||
      (typeof header === 'string' && header.toLowerCase() === 'cookie')) {
    throw Error('Set session.cookie or session.header to the name used for staging authentication.');
  }
  if (profile.project !== undefined && (typeof profile.project !== 'string' || !profile.project.trim())) {
    throw Error('Set project to a Playwright project name or omit it to run the full suite.');
  }
  if (!Array.isArray(profile.routes) || !profile.routes.length || profile.routes.length > 50) {
    throw Error('Configure between 1 and 50 required signed-in routes.');
  }
  const routes = new Map();
  for (const route of profile.routes) {
    const {method, path: pathname, responseHeader} = route ?? {};
    const url = typeof pathname === 'string' ? URL.parse(pathname, target) : null;
    if (!['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'].includes(method) ||
        !url || url.origin !== target.origin || pathname !== url.pathname || pathname.length > 300 ||
        (responseHeader !== undefined && (
          typeof responseHeader?.name !== 'string' || !headerName.test(responseHeader.name) ||
          typeof responseHeader.value !== 'string' || !/^[\x20-\x7e]{1,100}$/.test(responseHeader.value)
        ))) {
      throw Error('Each staging route needs a method and exact path. A responseHeader can name a non-secret success marker.');
    }
    const key = method + ' ' + pathname;
    if (routes.has(key)) throw Error('Each required staging route must appear once.');
    routes.set(key, {method, path: pathname, responseHeader, observed: 0, signedIn: 0});
  }
  return {origin: target.origin, session, project: profile.project, routes};
}

function headerValues(headers, name) {
  const prefix = name.toLowerCase() + ':';
  return (headers ?? '').split(/\r?\n/).slice(1)
    .filter(line => line.toLowerCase().startsWith(prefix)).map(line => line.slice(prefix.length).trim());
}

function observe(profile, message) {
  const [method, address] = (message.requestHeader ?? '').split(/\r?\n/, 1)[0].split(' ');
  const url = address && URL.parse(address, profile.origin);
  if (url?.origin !== profile.origin) return;
  const route = profile.routes.get(method + ' ' + url.pathname);
  if (!route) return;
  route.observed++;
  const authenticated = profile.session.cookie
    ? headerValues(message.requestHeader, 'cookie').some(line => line.split(';').some(pair => {
      const [name, ...value] = pair.trim().split('=');
      return name === profile.session.cookie && Boolean(value.join('=').trim());
    }))
    : headerValues(message.requestHeader, profile.session.header).some(Boolean);
  const succeeded = /^HTTP\/\S+ 2\d\d\b/.test(message.responseHeader ?? '');
  const marker = route.responseHeader;
  if (authenticated && succeeded && (!marker || headerValues(message.responseHeader, marker.name).includes(marker.value))) {
    route.signedIn++;
  }
}

async function collectStagingCoverage(profile, count, api) {
  for (let start = 0; start < Math.min(count, historyLimit); start += 20) {
    const size = Math.min(count - start, 20);
    const {messages} = await api('core/view/messages', {baseurl: profile.origin + '/', start, count: size});
    if (!Array.isArray(messages) || messages.length !== size) throw Error('ZAP history became unavailable before coverage could be verified.');
    for (const message of messages) observe(profile, message);
  }
  if (count > historyLimit) throw Error('ZAP history exceeded the coverage limit. Select a smaller Playwright project.');
}

function routeSummary(profile) {
  return Array.from(profile.routes.values(), ({ method, path, observed, signedIn }) => ({
    method, path, observed, signedIn,
    status: signedIn ? 'Covered' : observed ? 'Sign-in not verified' : 'Not observed',
  }));
}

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
  const routes = result.routes?.map(route => '<tr>' +
    [route.method + ' ' + route.path, route.observed, route.signedIn, route.status].map(cell => '<td>' + escape(cell) + '</td>').join('') + '</tr>');
  await writeFile(path.join(output, 'zap-findings.json'), JSON.stringify(result, null, 2) + '\n');
  await writeFile(path.join(output, 'zap-report.html'), `<!doctype html><html lang="en"><meta charset="utf-8">
<title>ZAP passive findings</title><style>
body{font:16px/1.55 system-ui;max-width:880px;margin:48px auto;padding:0 24px;color:#20242a}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:10px;border-bottom:1px solid #ccc}
</style><h1>ZAP passive findings</h1><p><strong>${escape(result.status)}</strong> · ${escape(result.detail)}</p>
${result.target ? '<p>Staging origin · ' + escape(result.target) + '</p>' : ''}
${result.queueDrained === undefined ? '' : '<p>' + (result.queueDrained ? 'Passive processing finished.' : 'Passive processing did not finish. Findings may be partial.') + '</p>'}
<h2>Traffic observed in scope</h2>${coverage.length ? '<ul>' + coverage.join('') + '</ul>' : '<p>No in-scope HTTP traffic recorded.</p>'}
${routes ? '<h2>Signed-in routes</h2><table><thead><tr><th scope="col">Expected request</th><th scope="col">Observed</th><th scope="col">Signed-in responses</th><th scope="col">Coverage</th></tr></thead><tbody>' + routes.join('') + '</tbody></table>' : ''}
<h2>Advisory findings</h2>${rows.length ? '<table><thead><tr><th>Risk</th><th>Rule</th><th>Finding</th><th>Origin</th></tr></thead><tbody>' + rows.join('') + '</tbody></table>' : '<p>No advisory findings in this report.</p>'}
<p>Coverage is limited to traffic observed during this Playwright run. Findings contain rule metadata and in-scope origins.</p></html>`);
}

export async function runPassive({ root, output, config, cli, port, launch, env, staging }) {
  const result = { status: 'Incomplete', detail: 'ZAP did not complete.', coverage: [], findings: [] };
  let home;
  let wrapper;
  let profile;
  const cleanup = () => {
    if (wrapper) rmSync(wrapper, { force: true });
    if (home) rmSync(home, { recursive: true, force: true });
  };
  process.once('exit', cleanup);
  try {
    profile = staging ? await stagingProfile(root) : null;
    if (profile && env.QA_RELEASE_TARGET && profile.origin !== env.QA_RELEASE_TARGET) {
      throw Error('The ZAP staging origin differs from the release target.');
    }
    if (profile) {
      result.target = profile.origin;
      result.routes = routeSummary(profile);
      result.detail = 'The staging scan stopped before coverage and passive processing could be verified.';
      await saveReport(output, result);
    }
    home = await mkdtemp(path.join(os.tmpdir(), 'qa-zap-'));
    const workspace = process.env.QA_ZAP_HOME ?? fileURLToPath(new URL('../../zap/', import.meta.url));
    const proxy = 'http://127.0.0.1:' + port;
    const key = randomBytes(24).toString('hex');
    async function api(endpoint, params = {}) {
      const url = new URL('/JSON/' + endpoint + '/', proxy);
      url.search = new URLSearchParams(params);
      const response = await fetch(url, { headers: { 'X-ZAP-API-Key': key }, signal: AbortSignal.timeout(2500) });
      let data;
      if (endpoint === 'core/view/messages') {
        let bytes = 0;
        const chunks = [];
        for await (const chunk of response.body) {
          bytes += chunk.length;
          if (bytes > 8 * 1024 * 1024) throw Error('ZAP history contained oversized responses. Select a smaller staging journey.');
          chunks.push(chunk);
        }
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { throw Error('ZAP returned unreadable history.'); }
      } else {
        try { data = await response.json(); }
        catch { throw Error('ZAP API returned unreadable data: ' + endpoint); }
      }
      if (!response.ok || data.code) throw Error('ZAP API call failed: ' + endpoint);
      return data;
    }
    const java = process.env.QA_ZAP_JAVA || path.join(workspace, 'jre/Contents/Home/bin/java');
    const jar = process.env.QA_ZAP_JAR || path.join(workspace, 'app/zap-2.17.0.jar');
    const daemonEnv = profile ? Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('QA_STAGING_'))) : env;
    const daemon = launch(java, [
      '-Xmx512m', '-jar', jar,
      '-daemon', '-silent', '-host', '127.0.0.1', '-port', String(port), '-dir', home,
      '-config', 'api.key=' + key, '-config', 'api.disablekey=false',
      '-config', 'autoupdate.checkOnStart=false',
    ], daemonEnv, 'ignore');
    let exited = false;
    daemon.finished.then(() => { exited = true; });
    await waitFor(async () => {
      if (exited) throw Error('The bundled ZAP daemon exited during startup.');
      try { return (await api('core/view/version')).version; } catch { return false; }
    }, 45_000, 'ZAP did not start within 45 seconds.');
    await api('core/action/setMode', { mode: 'safe' });
    const contextName = profile ? 'Approved staging origin' : 'Local HTTP';
    const regex = profile ? '^\\Q' + profile.origin + '\\E(?:/.*)?$' : scope;
    await api('context/action/newContext', { contextName });
    await api('context/action/includeInContext', { contextName, regex });
    await api('context/action/setContextInScope', { contextName, booleanInScope: 'true' });
    await api('pscan/action/setScanOnlyInScope', { onlyInScope: 'true' });

    const file = path.join(root, '.qa-zap-' + randomUUID() + '.config.mts');
    await writeFile(file, `import loaded from ${JSON.stringify('./' + config)};
const base = ${"(" + attachedTarget.toString() + ")"}(loaded.default ?? loaded);
const settings = { proxy: { server: ${JSON.stringify(proxy)}, bypass: '<-loopback>' }, trace: 'off', screenshot: 'off', video: 'off',
  ${profile?.origin.startsWith('https:') ? 'ignoreHTTPSErrors: true,' : ''} };
export default { ...base, use: { ...base.use, ...settings },
  projects: base.projects?.map(project => ({ ...project, use: { ...project.use, ...settings } })) };
`, { flag: 'wx' });
    wrapper = file;
    console.log(profile ? 'Running Playwright and its configured login setup against ' + profile.origin + ' through ZAP Safe Mode.'
      : 'Running repository Playwright checks through ZAP in Safe Mode.');
    const args = [cli, 'test', '--config', wrapper, '--reporter=list',
      '--output', path.join(profile ? home : output, 'test-results')];
    if (profile?.project) args.push('--project=' + profile.project);
    const playwrightEnv = profile ? {...env, QA_WEB_URL: profile.origin, WEB_URL: profile.origin} : env;
    const run = await launch(process.execPath, args, playwrightEnv, profile ? 'ignore' : 'inherit').finished;
    result.playwrightExitCode = run.code ?? null;
    let queueError;
    try {
      await waitFor(async () => {
        const queue = await api('pscan/view/recordsToScan');
        if (queue.recordsToScan !== '0' && queue.recordsToScan !== 0) return false;
        const tasks = await api('pscan/view/currentTasks');
        return Array.isArray(tasks.currentTasks) && tasks.currentTasks.length === 0;
      }, 30_000, 'The ZAP passive scan queue did not drain within 30 seconds.');
    } catch (error) {
      if (!profile) throw error;
      queueError = error.message;
    }
    if (profile) result.queueDrained = !queueError;
    const origins = profile ? [profile.origin] : (await api('core/view/sites')).sites.filter(site => localHttp.test(site));
    for (const origin of origins) {
      const baseurl = profile ? origin + '/' : origin;
      const { numberOfMessages } = await api('core/view/numberOfMessages', { baseurl });
      const count = Number(numberOfMessages);
      if (!Number.isSafeInteger(count) || count < 0) throw Error('ZAP did not report a valid history count.');
      if (count > 0) result.coverage.push({ origin: new URL(origin).origin, messages: count });
      if (!count) continue;
      if (profile) await collectStagingCoverage(profile, count, api);
      const { alerts } = await api('alert/view/alerts', { baseurl, start: '0', count: '200' });
      for (const item of alerts) {
        const finding = { origin: new URL(origin).origin, rule: item.pluginId, risk: item.risk, name: item.name ?? item.alert };
        if (!result.findings.some(previous => previous.origin === finding.origin && previous.rule === finding.rule)) {
          result.findings.push(finding);
        }
      }
    }
    if (profile) {
      const reasons = [
        run.code !== 0 && 'Playwright or its login setup did not pass. Check the repository suite against staging.',
        queueError,
        !result.coverage.length && 'No staging requests reached ZAP.',
        Array.from(profile.routes.values()).some(route => !route.signedIn) && 'Required signed-in coverage is missing. See the routes below.',
      ].filter(Boolean);
      result.status = reasons.length ? 'Incomplete' : 'Completed';
      result.detail = reasons.join(' ') || 'Playwright passed, all required signed-in routes were observed, and ZAP finished passive processing.';
    } else if (!result.coverage.length) result.detail = 'No local HTTP requests reached the proxy.';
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
  if (profile) result.routes = routeSummary(profile);
  await saveReport(output, result);
  console.log(result.status + ' · ' + result.detail + ' ' + result.findings.length + ' advisory findings.');
  return result.status === 'Completed' ? 0 : result.status === 'Playwright failed' ? 1 : 2;
}
