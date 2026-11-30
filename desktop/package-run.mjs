// Execute a discovered project action. Run dev servers in their own process group.
import { spawn, fork, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { access, writeFile, symlink, readFile } from 'node:fs/promises';
import { unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { listenerURLs } from './listeners.mjs';
import { runPassive } from './zap-passive.mjs';
import { attachedConfig, authoredConfig } from './repo-playwright.mjs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [action, manager, start, startBody, config, output, pluginEntry, pluginArgument] = process.argv.slice(2);
const root = process.cwd();
const groups = new Set();
const report = { project: root, check: action, manager, startedAt: new Date().toISOString() };
const bundledBrowsers = process.env.PLAYWRIGHT_BROWSERS_PATH;
const env = { ...process.env, BROWSER: 'none' };
// Repository Playwright tests use their project's browser installations.
delete env.PLAYWRIGHT_BROWSERS_PATH;

function launch(command, args, environment = env, outputMode = "inherit") {
  if (command === 'npm' && env.QA_NPM_CLI) {
    args = [env.QA_NPM_CLI, ...args];
    command = process.execPath;
  }
  const managerShim = process.platform === 'win32' && ['pnpm','yarn','bun'].includes(command);
  const child = spawn(command, args, { env: environment, detached: true, windowsHide: true, shell: managerShim, stdio: ['ignore',outputMode,outputMode] });
  if (child.pid) groups.add(child.pid);
  const finished = new Promise(resolve => {
    child.once('error', error => resolve({ error: error.code === 'ENOENT' ? 'Executable unavailable: ' + command : error.message }));
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  return { child, finished };
}
function signalGroups(signal) {
  for (const pid of groups) {
    try {
      if (process.platform === 'win32') {
        execFileSync('taskkill.exe', ['/pid', String(pid), '/T', '/F'], { timeout: 3000, stdio: 'ignore' });
        groups.delete(pid);
      } else process.kill(-pid, signal);
    } catch (e) { if (e.code === 'ESRCH' || process.platform === 'win32') groups.delete(pid); }
  }
}
let wrapper;
process.on('exit', () => {
  signalGroups('SIGKILL');
  if (wrapper) {
    try { unlinkSync(wrapper); } catch (error) {
      if (error.code !== 'ENOENT') console.error('Could not remove temporary Playwright config:', error.message);
    }
  }
});
for (const signal of ['SIGTERM','SIGINT','SIGHUP']) process.once(signal, () => process.exit(2));
const parent = process.ppid;
const watchdog = setInterval(() => { if (process.ppid !== parent) process.exit(2); }, 1000);
const deadline = setTimeout(() => { console.error('Check exceeded the 10 minute limit.'); process.exit(2); }, 600_000);

async function freePort() {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}

async function startApp() {
  const port = String(await freePort());
  const args = ['run', start];
  const flags = /^vite(?:\s|$)/.test(startBody) ? ['--host','127.0.0.1','--port',port,'--strictPort']
    : /^next dev(?:\s|$)/.test(startBody) ? ['--hostname','127.0.0.1','--port',port] : [];
  if (flags.length) args.push(...(manager === 'npm' ? ['--'] : []), ...flags);
  console.log('Starting', manager, ...args);
  const { child, finished } = launch(manager, args, { ...env, HOST: '127.0.0.1', PORT: port });
  let ended;
  finished.then(result => { ended = result; });
  const until = Date.now() + 60000;
  while (Date.now() < until) {
    if (ended) throw Error(ended.error ?? 'Start command exited before readiness (exit ' + ended.code + ').');
    if (child.pid) {
      const urls = listenerURLs(child.pid);
      const preferred = urls.filter(url => new URL(url).port === port);
      for (const url of preferred.length ? preferred : urls) {
        try {
          const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(1200) });
          await response.body?.cancel();
          return url;
        } catch { /* The server may still be starting. */ }
      }
    }
    await delay(350);
  }
  throw Error('Start command did not expose a local HTTP endpoint within 60 seconds. See the run log.');
}

const attached = env.QA_WEB_URL;
if (attached) {
  report.target = attached;
  report.attached = true;
  console.log('Attached web target ·', attached);
}

async function webTarget() {
  if (attached) return attached;
  report.startCommand = manager + ' run ' + start;
  return startApp();
}

let staticServer;
let pilot;
try {
  let job;
  if (/^qa-authored-[a-z0-9-]+\.spec\.ts$/.test(action)) {
    if (!config) throw Error('Restore the repository Playwright config to run this authored test.');
    const require = createRequire(path.join(root, 'package.json'));
    const cli = require.resolve('@playwright/test/cli');
    const approved = await readFile(path.join(output, action));
    if (!approved.equals(await readFile(path.join(root, action)))) {
      throw Error('The reviewed test changed before execution.');
    }
    const configPath = path.join(root, '.qa-playwright-' + randomUUID() + '.config.mts');
    await authoredConfig(root, output, action, config, configPath);
    wrapper = configPath;
    console.log('Reusing Playwright setup from', config);
    // A file filter still allows Playwright to run dependency projects, including login setup.
    const filter = action.replaceAll('.', '\\.') + '$';
    job = launch(process.execPath, [cli, 'test', '--config', wrapper, filter]);
  } else if (/^qa-authored-[a-z0-9-]+\.spec\.cjs$/.test(action)) {
    if (attached || start) report.target = await webTarget();
    else if (env.QA_PROFILE_PILOT) {
      pilot = fork(path.join(root, 'qa/pilot/server.mjs'), [], { detached:true, env, stdio:['ignore','inherit','inherit','ipc'] });
      groups.add(pilot.pid);
      const [message] = await Promise.race([once(pilot,'message'), once(pilot,'exit').then(() => { throw Error('Pilot stopped during startup.'); })]);
      report.target = message.url;
    } else {
      const { serveStatic } = await import('./static-server.mjs');
      staticServer = await serveStatic(root);
      report.target = 'http://127.0.0.1:' + staticServer.address().port;
    }
    const engine = createRequire(import.meta.url).resolve('@playwright/test/cli');
    const dependencies = path.resolve(path.dirname(engine), '../..');
    await symlink(dependencies, path.join(output, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    const configPath = path.join(output, 'playwright.config.cjs');
    await writeFile(configPath, 'module.exports = ' + JSON.stringify({ testDir: output, testMatch: action,
      workers: 1, retries: 0, outputDir: path.join(output, 'results'),
      reporter: [['list'],['html',{open:'never',outputFolder:path.join(output,'html')}]],
      use: { baseURL:report.target, trace:'retain-on-failure' } }));
    job = launch(process.execPath, [engine, 'test','--config',configPath],
      { ...env, PLAYWRIGHT_BROWSERS_PATH: bundledBrowsers });
  } else if (action === 'k6-smoke') {
    if (!attached && !start) throw Error('Select an attached target or a local dev server for k6 smoke.');
    report.target = await webTarget();
    const k6 = env.QA_K6_BIN || fileURLToPath(new URL('../../k6/k6', import.meta.url));
    const smoke = fileURLToPath(new URL('./performance/smoke.js', import.meta.url));
    console.log('Running k6 smoke against', report.target);
    job = launch(k6, ['run', '--no-color', '--quiet', smoke], {
      ...env, K6_NO_USAGE_REPORT: 'true',
      QA_K6_RELEASE_TARGET: env.QA_RELEASE_TARGET ?? '',
      QA_K6_TARGET: new URL('/', report.target).href,
      QA_K6_OUTPUT: output,
    });
  } else if (action === 'page' || action === 'a11y') {
    report.target = await webTarget();
    console.log('Checking', report.target);
    job = launch(process.execPath, [fileURLToPath(new URL('./site.mjs', import.meta.url)), root, action, output, report.target],
      { ...env, PLAYWRIGHT_BROWSERS_PATH: bundledBrowsers });
  } else if (action === 'zap-passive' || action === 'zap-staging') {
    const require = createRequire(path.join(root, 'package.json'));
    const cli = require.resolve('@playwright/test/cli');
    const code = await runPassive({ root, output, config, cli, port: await freePort(), launch, env, staging: action === 'zap-staging' });
    job = { finished: Promise.resolve({ code }) };
  } else if (action === 'playwright') {
    const require = createRequire(path.join(root, 'package.json'));
    const cli = require.resolve('@playwright/test/cli');
    if (attached) {
      const configPath = path.join(root, '.qa-target-' + randomUUID() + '.config.mts');
      await attachedConfig(config, configPath);
      wrapper = configPath;
    }
    const args = [cli, 'test', '--config', wrapper ?? config, '--output', path.join(output, 'test-results')];
    const reporting = env.QA_REPORTS === '1' ? {
      PLAYWRIGHT_JSON_OUTPUT_FILE: path.join(output, 'playwright-results.json'),
      PLAYWRIGHT_HTML_OUTPUT_DIR: path.join(output, 'html'), PLAYWRIGHT_HTML_OPEN: 'never',
    } : null;
    if (reporting) args.push('--reporter=list,html,json');
    job = launch(process.execPath, args, { ...env, ...reporting });
  } else if (action.startsWith('plugin.') && pluginEntry) {
    job = launch(process.execPath, [pluginEntry], { ...env,
      QA_HARNESS_ARGUMENT: pluginArgument ?? '', QA_HARNESS_OUTPUT_DIR: output,
      QA_HARNESS_RESULT: path.join(output, 'plugin-result.json'),
    });
  } else if (action.startsWith('script.')) {
    job = launch(manager, ['run', action.slice('script.'.length)]);
  } else { throw Error('Unknown repository check.'); }
  const result = await job.finished;
  if (result.error) throw Error(result.error);
  report.exitCode = result.code;
  if (action === 'k6-smoke') {
    const summary = JSON.parse(await readFile(path.join(output, 'k6-summary.json'), 'utf8'));
    process.exitCode = result.code === 0 && summary.outcome === 'Passed' ? 0
      : result.code === 99 && summary.outcome === 'Failed' ? 1 : 2;
    report.outcome = summary.outcome;
  } else {
    process.exitCode = result.code ?? 2;
  }
} catch (error) {
  report.error = error.message;
  console.error(error.message);
  process.exitCode = 2;
} finally {
  staticServer?.close();
  clearInterval(watchdog);
  clearTimeout(deadline);
  signalGroups('SIGTERM');
  if (groups.size) await delay(250);
  signalGroups('SIGKILL');
  const file = path.join(output, 'report.json');
  // The browser adapter writes richer findings and a screenshot.
  try { await access(file); }
  catch { await writeFile(file, JSON.stringify({ ...report, passed: process.exitCode === 0 }, null, 2)); }
}
