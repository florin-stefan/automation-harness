import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { createServer as createHTTPServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const java = process.env.QA_ZAP_JAVA;
const zapJar = process.env.QA_ZAP_JAR;
if (!java || !zapJar) throw Error('Set QA_ZAP_JAVA and QA_ZAP_JAR to the absolute paths of Java and the ZAP jar.');
const dir = fileURLToPath(new URL('.', import.meta.url));
const temp = await mkdtemp(path.join(os.tmpdir(), 'qa-zap-smoke-'));
const repo = path.join(temp, 'repo');
const data = path.join(temp, 'data');
const secret = 'synthetic-session-do-not-report';
const query = 'synthetic-query-do-not-report';
const handoffMode = process.argv.includes('--handoff');
let server;
let mode;
let revision;

try {
  const key = path.join(temp, 'key.pem');
  const cert = path.join(temp, 'cert.pem');
  const app = (request, response) => {
    const pathname = new URL(request.url, 'https://localhost').pathname;
    if (pathname === '/release-revision') {
      response.writeHead(200, {'Content-Type': 'application/json'});
      return response.end(JSON.stringify({revision}));
    }
    if (pathname === '/login') {
      response.writeHead(200, {'Set-Cookie': 'session=' + secret + '; Path=/; HttpOnly' + (handoffMode ? '' : '; Secure'), 'Content-Type': 'text/html'});
      return response.end('<p>Login ran</p>');
    }
    if (pathname === '/account' && mode === 'redirect') {
      response.writeHead(302, {'Location': '/signed-out'});
      return response.end();
    }
    if (pathname === '/' && mode === 'failed-smoke') {
      response.writeHead(503);
      return response.end('Unavailable');
    }
    const signedIn = request.headers.cookie?.includes('session=' + secret) && pathname === '/account';
    response.writeHead(200, {'Content-Type': 'text/html', ...(signedIn ? {'X-Fixture-Account': 'signed-in'} : {})});
    response.end(signedIn ? '<p>Signed in</p>' : '<p>Signed out</p>');
  };
  if (handoffMode) server = createHTTPServer(app);
  else {
    await exec('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
      '-keyout', key, '-out', cert]);
    server = createServer({key: await readFile(key), cert: await readFile(cert)}, app);
  }
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = (handoffMode ? 'http' : 'https') + '://127.0.0.1:' + server.address().port;

  await mkdir(repo);
  await mkdir(data);
  await symlink(path.join(dir, 'node_modules'), path.join(repo, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(path.join(data, 'settings.json'), JSON.stringify({java, zapJar, k6: process.env.K6_BIN}));
  await writeFile(path.join(repo, 'package.json'), JSON.stringify({name:'zap-staging-fixture'}));
  await writeFile(path.join(repo, '.qa-harness-zap.json'), JSON.stringify({
    origin, project: 'signed-in', session: {cookie:'session'}, routes: [
      {method:'GET', path:'/account', responseHeader:{name:'X-Fixture-Account', value:'signed-in'}},
    ],
  }));
  await writeFile(path.join(repo, 'playwright.config.cjs'), `module.exports = {
  use: {baseURL: 'http://wrong.example'},
  projects: [
    {name: 'login', testMatch: '**/login.setup.cjs'},
    {name: 'signed-in', testMatch: '**/account.spec.cjs', dependencies: ['login'], use: {storageState: 'state.json'}},
  ],
  webServer: {command: 'node missing-dev-server.js', port: 35353},
};`);
  await writeFile(path.join(repo, 'login.setup.cjs'), `const {test, expect} = require('@playwright/test');
test('the original setup signs in', async ({page}) => {
  await page.goto('/login');
  await expect(page.getByText('Login ran')).toBeVisible();
  await page.context().storageState({path: 'state.json'});
});`);
  await writeFile(path.join(repo, 'account.spec.cjs'), `const {test, expect} = require('@playwright/test');
const https = require('node:https');
test('the staging journey', async ({page, baseURL}) => {
  if (process.env.QA_STAGING_FIXTURE === 'bypass') {
    await new Promise((resolve, reject) => {
      https.get(baseURL + '/account', {rejectUnauthorized: false}, response => {
        response.resume();
        response.on('end', resolve);
      }).on('error', reject);
    });
    return;
  }
  await page.goto('/account?sensitive=${query}');
  await expect(page.getByText(process.env.QA_STAGING_FIXTURE === 'redirect' ? 'Signed out' : 'Signed in')).toBeVisible();
});`);

  const cli = (...args) => exec(process.execPath, [path.join(dir, 'cli.mjs'), ...args, '--project', repo, '--data', data, '--json'],
    {env:{...process.env, QA_STAGING_FIXTURE:mode}, timeout:100_000});
  const checks = JSON.parse((await cli('checks')).stdout);
  assert.ok(checks.some(check => check.name === 'security-staging'));
  if (handoffMode) await proveHandoff(cli, origin);
  else for (const [testMode, exitCode, outcome, coverage] of [
    ['good', 0, 'Passed', 'Covered'],
    ['redirect', 2, 'Incomplete', 'Sign-in not verified'],
    ['bypass', 2, 'Incomplete', 'Not observed'],
  ]) {
    mode = testMode;
    await rm(path.join(repo, 'state.json'), {force:true});
    const run = await cli('run', '/security-staging').catch(error => error);
    assert.equal(run.code ?? 0, exitCode, run.stdout + run.stderr);
    const [{entry, report}] = JSON.parse(run.stdout);
    assert.equal(entry.outcome, outcome);
    const folder = path.dirname(report);
    const evidence = await readFile(path.join(folder, 'zap-findings.json'), 'utf8');
    const result = JSON.parse(evidence);
    assert.equal(result.playwrightExitCode, 0, evidence);
    assert.equal(result.queueDrained, true, evidence);
    assert.equal(result.routes[0].status, coverage, evidence);
    if (testMode === 'good') assert.ok(result.findings.some(finding => String(finding.rule) === '10021'), evidence);
    for (const contents of [evidence, await readFile(report, 'utf8'), await readFile(path.join(folder, 'runner.log'), 'utf8')]) {
      assert.ok(!contents.includes(secret) && !contents.includes(query));
    }
    const history = JSON.parse((await cli('history')).stdout);
    assert.equal(history.find(row => row.id === entry.id)?.outcome, outcome);
    console.log(testMode + ' · ' + outcome + ' · ' + coverage);
  }
} finally {
  server?.close();
  await rm(temp, {recursive:true, force:true});
}

async function proveHandoff(cli, origin) {
  if (!process.env.K6_BIN) throw Error('Set K6_BIN to the absolute path of k6 for the handoff smoke test.');
  const git = async (...args) => (await exec('git', args, {cwd:repo})).stdout.trim();
  await writeFile(path.join(repo, '.gitignore'), 'node_modules/\nstate.json\n');
  await writeFile(path.join(repo, '.qa-harness-release.json'), JSON.stringify({origin, revisionPath:'/release-revision', maxAgeHours:1}));
  await git('init');
  await git('add', '.');
  await git('-c', 'user.name=QA Fixture', '-c', 'user.email=qa@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Release fixture');
  const candidate = await git('rev-parse', 'HEAD');
  await git('tag', 'fixture-rc');
  revision = candidate;
  mode = 'good';
  const handoff = async (code, ...args) => {
    const response = await cli('handoff', 'fixture-rc', ...args).catch(error => error);
    assert.equal(response.code ?? 0, code, response.stdout + response.stderr);
    const result = JSON.parse(response.stdout);
    assert.equal(result.candidate, candidate);
    return result;
  };
  assert.deepEqual((await handoff(1)).checks.map(check => check.status), ['Missing','Missing','Missing']);
  const ready = await handoff(0, '--run');
  assert.deepEqual(ready.checks.map(check => check.status), ['Passed','Passed','Passed']);
  assert.match(await readFile(ready.report, 'utf8'), new RegExp(candidate));
  for (const check of ready.checks) {
    assert.equal(check.commit, candidate);
    await readFile(path.resolve(path.dirname(ready.report), check.evidence.split('/').map(decodeURIComponent).join(path.sep)), 'utf8');
  }
  const [first] = ready.checks;
  const records = JSON.parse((await cli('history')).stdout);
  const historyFolder = path.resolve(path.dirname(ready.report), '../..');
  const runFile = path.join(historyFolder, first.runId, 'run.json');
  const record = records.find(entry => entry.id === first.runId);
  await writeFile(runFile, JSON.stringify({...record, startedAt:new Date(Date.now() - 2 * 3600000).toISOString()}));
  assert.equal((await handoff(1)).checks[0].status, 'Stale');

  const native = path.join(historyFolder, first.runId, 'playwright-results.json');
  await writeFile(runFile, JSON.stringify(record));
  const contents = await readFile(native, 'utf8');
  await rm(native);
  assert.equal((await handoff(1)).checks[0].status, 'Incomplete');
  await writeFile(native, contents);

  revision = 'f'.repeat(40);
  assert.deepEqual((await handoff(1, '--run')).checks.map(check => check.status), ['Stale','Stale','Stale']);
  revision = candidate;
  mode = 'redirect';
  assert.deepEqual((await handoff(1, '--run')).checks.map(check => check.status), ['Passed','Passed','Incomplete']);
  await writeFile(path.join(repo, 'uncommitted.txt'), 'uncommitted code');
  assert.deepEqual((await handoff(1, '--run')).checks.map(check => check.status), ['Incomplete','Incomplete','Incomplete']);
  await rm(path.join(repo, 'uncommitted.txt'));
  mode = 'failed-smoke';
  assert.deepEqual((await handoff(1, '--run')).checks.map(check => check.status), ['Passed','Failed','Passed']);
  if (process.env.QA_HANDOFF_SMOKE_OUTPUT) {
    const output = path.resolve(process.env.QA_HANDOFF_SMOKE_OUTPUT);
    await cp(historyFolder, output, {recursive:true});
    console.log('Example handoff · ' + path.join(output, path.relative(historyFolder, ready.report)));
  }
  console.log('Release handoff verified all three native results and blocked missing, old, wrong-revision and incomplete evidence.');
}
