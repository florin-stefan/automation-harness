import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const archive = path.resolve(process.argv[2]);
const root = await mkdtemp(path.join(tmpdir(), 'qa cli smoke '));
const prefix = path.join(root, 'global tools');
const data = path.join(root, 'data folder');
const project = path.join(root, 'fixture site');
const windows = process.platform === 'win32';
const env = { ...process.env, XDG_CONFIG_HOME: data, APPDATA: data, npm_config_cache: path.join(root, 'empty cache') };
const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path') ?? 'PATH';
env[pathKey] = (windows ? prefix : path.join(prefix, 'bin')) + path.delimiter + env[pathKey];

function launch(command, args, expected = 0) {
  const result = spawnSync(command, args, { cwd: project, env, encoding: 'utf8', timeout: 180000 });
  if (result.error) throw result.error;
  assert.equal(result.status, expected, result.stdout + result.stderr);
  return result.stdout.trim();
}

function cli(args, expected = 0) {
  return windows ? launch(process.env.ComSpec, ['/d', '/c', 'qa-harness.cmd', ...args], expected)
    : launch('qa-harness', args, expected);
}

let browser;
try {
  await mkdir(project);
  const index = path.join(project, 'index.html');
  await writeFile(index, '<!doctype html><html lang="en"><title>Smoke fixture</title><h1>QA Harness works</h1></html>');
  launch(process.execPath, [process.env.npm_execpath, 'install', '--offline', '--global', '--prefix', prefix, archive]);

  assert.match(cli(['--version']), /^\d+\.\d+\.\d+$/);
  assert.match(cli(['checks']), /\/page/);
  assert.equal(JSON.parse(cli(['run', '/page', '--json']))[0].entry.outcome, 'Passed');
  const report = JSON.parse(cli(['report', '--json']));
  assert.match(await readFile(report.report, 'utf8'), /Passed/);

  await writeFile(index, '<!doctype html><html lang="en"><title>Empty page</title><body></body></html>');
  assert.equal(JSON.parse(cli(['run', '/page', '--json'], 1))[0].entry.outcome, 'Failed');

  if (process.platform === 'linux') {
    // Check the xdg-open handoff in environments with no default graphical browser.
    const handler = path.join(prefix, 'bin', 'qa-smoke-browser');
    env.QA_SMOKE_OPENED = path.join(root, 'opened');
    await writeFile(handler, '#!/bin/sh\nprintf "%s" "$1" > "$QA_SMOKE_OPENED"\n', { mode: 0o755 });
    env.BROWSER = 'qa-smoke-browser';
    env.XDG_CURRENT_DESKTOP = 'generic';
  }
  const opened = JSON.parse(cli(['report', report.entry.id, '--open', '--json']));
  assert.equal(opened.report, report.report);
  if (process.platform === 'linux') {
    const received = await readFile(env.QA_SMOKE_OPENED, 'utf8');
    assert.ok([report.report, pathToFileURL(report.report).href].includes(received), received);
  }

  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(pathToFileURL(report.report).href);
  assert.match(await page.locator('body').innerText(), /Passed/);

  await rm(index);
  await writeFile(path.join(project, '.qa-harness-plugins.json'), JSON.stringify({ version: 1, checks: [
    { name: 'checkout', description: 'Check checkout totals', entry: 'checkout runner.mjs' },
  ] }));
  await writeFile(path.join(project, 'checkout runner.mjs'), `
    import { writeFileSync } from 'node:fs';
    const arg = process.env.QA_HARNESS_ARGUMENT;
    writeFileSync('plugin ran.txt', arg);
    writeFileSync(process.env.QA_HARNESS_OUTPUT_DIR + '/checkout evidence.txt', 'Observed totals');
    writeFileSync(process.env.QA_HARNESS_RESULT, arg === 'invalid' ? '{' : JSON.stringify({
      summary: 'Checkout <reviewed>', findings: ['Observed total'], metrics: { Checked: 2, Scenario: arg },
      artifacts: [{ label: 'Checkout evidence', path: 'checkout evidence.txt' }],
    }));
    process.exitCode = arg === 'guest checkout' ? 1 : 0;
  `);
  assert.match(cli(['checks']), /\/plugin:checkout/);
  assert.equal(JSON.parse(cli(['trust', 'status', '--json'])).state, 'untrusted');
  cli(['run', '/plugin:checkout', 'member'], 2);
  await assert.rejects(readFile(path.join(project, 'plugin ran.txt')), { code: 'ENOENT' });
  assert.equal(JSON.parse(cli(['trust', 'grant', '--json'])).state, 'trusted');
  const failedPlugin = JSON.parse(cli(['run', '/plugin:checkout', 'guest', 'checkout', '--json'], 1))[0];
  assert.equal(failedPlugin.entry.argument, 'guest checkout');
  assert.equal(failedPlugin.entry.outcome, 'Failed');
  await page.goto(pathToFileURL(failedPlugin.report).href);
  assert.equal(await page.getByText('Checkout <reviewed>', { exact: true }).count(), 1);
  assert.equal(await page.getByText('Observed total', { exact: true }).count(), 1);
  assert.equal(await page.getByRole('link', { name: 'Checkout evidence' }).getAttribute('href'), './checkout%20evidence.txt');
  assert.equal(JSON.parse(cli(['run', '/plugin:checkout', 'member', '--json']))[0].entry.outcome, 'Passed');
  assert.equal(JSON.parse(cli(['run', '/plugin:checkout', 'invalid', '--json'], 2))[0].entry.outcome, 'Run error');
  assert.equal(JSON.parse(cli(['report', failedPlugin.entry.id, '--json'])).report, failedPlugin.report);
  const runner = path.join(project, 'checkout runner.mjs');
  await writeFile(runner, (await readFile(runner, 'utf8')) + '\n// Changed runner');
  assert.equal(JSON.parse(cli(['trust', 'status', '--json'])).state, 'changed');
  cli(['run', '/plugin:checkout', 'member'], 2);
  assert.equal(await readFile(path.join(project, 'plugin ran.txt'), 'utf8'), 'invalid');
  assert.equal(JSON.parse(cli(['trust', 'revoke', '--json'])).state, 'untrusted');
  console.log(`${process.platform}/${process.arch}: offline install, browser and plugin checks, trust, history and reports passed`);
} finally {
  await browser?.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
}
