import { _electron as electron } from 'playwright';
import { expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const target = process.argv[2];
if (!target) throw Error('Provide the Electron app executable.');
const dir = await mkdtemp(path.join(os.tmpdir(),'qa-desktop-smoke-'));
const project = path.join(dir,'Fixture project');
let instance;
try {
  await mkdir(project);
  await writeFile(path.join(project,'package.json'), JSON.stringify({scripts:{'test:unit':'node --test test.cjs',dev:'node server.cjs'}}));
  await writeFile(path.join(project,'server.cjs'),
    "require('node:http').createServer((req,res) => { res.setHeader('Content-Type','text/html'); res.end('<h1>Packaged browser fixture</h1>'); }).listen(Number(process.env.PORT), '127.0.0.1');");
  await writeFile(path.join(project,'test.cjs'), "require('node:test').test('portable fixture', () => {});");
  await writeFile(path.join(project,'.qa-harness-commands.json'), JSON.stringify([
    { id:'86dd09d7-00ce-49b5-8462-eca8209e3463', name:'checkout', instructions:'Check {{args}} checkout.' },
  ]));
  await writeFile(path.join(project,'.qa-harness-plugins.json'), JSON.stringify({ version: 1, checks: [
    { name: 'checkout', description: 'Check checkout totals', entry: 'checkout.mjs' },
  ] }));
  await writeFile(path.join(project,'checkout.mjs'), `
    import { writeFileSync } from 'node:fs';
    writeFileSync(process.env.QA_HARNESS_RESULT, JSON.stringify({
      summary: 'Plugin totals recorded', metrics: { Scenario: process.env.QA_HARNESS_ARGUMENT },
    }));
    process.exitCode = 1;
  `);
  const git = (...args) => execFileSync('git', args, {cwd:project, encoding:'utf8', stdio:['ignore','pipe','pipe']}).trim();
  await writeFile(path.join(project,'.qa-harness-release.json'), JSON.stringify({
    origin:'https://staging.example.test', revisionPath:'/release-revision',
  }));
  git('init');
  git('add', '.');
  git('-c','user.name=QA Fixture','-c','user.email=qa@example.invalid','-c','commit.gpgsign=false','commit','-m','Desktop smoke fixture');
  const candidate = git('rev-parse', 'HEAD');
  const args = ['--user-data-dir=' + path.join(dir,'profile')];
  if (process.env.QA_TEST_NO_SANDBOX) args.push('--no-sandbox');
  instance = await electron.launch({executablePath:target,args});
  await instance.evaluate(({dialog, shell}, project) => {
    dialog.showOpenDialog = async () => ({canceled:false,filePaths:[project]});
    shell.openPath = async file => { globalThis.smokeReport = file; return ''; };
    const fetch = globalThis.fetch;
    globalThis.fetch = (url, options) => url === 'https://api.openai.com/v1/responses'
      ? Promise.resolve(Response.json({ output: [{content: [{type: 'output_text', text: 'plugin.checkout'}]}] }))
      : fetch(url, options);
  },project);
  const window = await instance.firstWindow();
  await window.getByRole('button',{name:'Open project'}).click();
  await window.getByRole('heading',{name:'Fixture project'}).waitFor();
  const request = window.getByRole('textbox',{name:'Request'});
  await request.fill('/checkout');
  await window.getByRole('button',{name:/checkout.*argument/}).waitFor();
  await request.fill('/test:unit');
  await request.press('Enter');
  try {
    await window.waitForFunction(() => document.querySelector('#status').textContent === 'Passed · npm run test:unit', null, {timeout:12000});
  } catch {
    throw Error((await window.locator('#status').textContent()) + '\n' + await window.locator('#log').textContent());
  }
  await window.getByRole('button',{name:'History',exact:true}).click();
  await window.getByRole('button',{name:'Open report',exact:true}).waitFor();
  assert.match(await window.locator('#dialog-body').innerText(),/Passed · npm run test:unit/);
  await window.getByRole('button',{name:'Release handoff',exact:true}).click();
  await expect(window.getByLabel('Candidate commit or tag')).toHaveValue('HEAD');
  await window.getByRole('button',{name:'Build report',exact:true}).click();
  await expect(window.locator('#status')).toHaveText('Release blocked · ' + candidate);
  const handoffHTML = await readFile(await instance.evaluate(() => globalThis.smokeReport), 'utf8');
  assert.ok(handoffHTML.includes(candidate) && handoffHTML.includes('Missing'));
  await instance.evaluate(() => { globalThis.smokeReport = undefined; });
  await request.fill('/plugin:checkout guest');
  await window.getByRole('button',{name:/plugin:checkout.*Check checkout totals/}).click();
  await expect(window.locator('#status')).toContainText('Project plugin trust is required.');
  await window.evaluate(() => window.harness.call('settings', {key: 'fixture-provider-key'}));
  await request.fill('Check checkout using the plugin');
  await request.press('Enter');
  await expect(window.locator('#status')).toContainText('Project plugin trust is required.');
  await window.getByRole('button',{name:'Plugin trust',exact:true}).click();
  await window.getByText('/plugin:checkout · checkout.mjs',{exact:true}).waitFor();
  await window.getByRole('button',{name:'Trust plugins',exact:true}).click();
  await expect(window.locator('#status')).toHaveText('Plugin trust granted.');
  await request.fill('/plugin:checkout guest');
  await window.getByRole('button',{name:/plugin:checkout.*Check checkout totals/}).click();
  await window.getByText('Failed · Check checkout totals', {exact:true}).waitFor();
  await window.getByRole('button',{name:'History',exact:true}).click();
  const pluginRow = window.locator('#dialog-body .row').filter({hasText:'Failed · Check checkout totals'}).first();
  await pluginRow.getByRole('button',{name:'Open report'}).click();
  const openedReport = () => instance.evaluate(() => globalThis.smokeReport);
  await expect.poll(openedReport).toMatch(/qa-report\.html$/);
  const file = await openedReport();
  const html = await readFile(file,'utf8');
  assert.match(html, /Plugin totals recorded/);
  assert.match(html, /<dd>guest<\/dd>/);
  await pluginRow.getByRole('button',{name:'Rerun'}).click();
  await window.getByText('Failed · Check checkout totals', {exact:true}).waitFor();
  await window.getByRole('button',{name:'Open report · Check checkout totals'}).click();
  await expect.poll(openedReport).not.toBe(file);
  const rerun = await openedReport();
  assert.match(await readFile(rerun,'utf8'), /<dd>guest<\/dd>/);
  await window.getByRole('button',{name:'Plugin trust',exact:true}).click();
  await window.getByRole('button',{name:'Revoke plugin trust',exact:true}).click();
  await expect(window.locator('#status')).toHaveText('Plugin trust revoked.');
  await window.getByRole('button',{name:'History',exact:true}).click();
  await pluginRow.getByRole('button',{name:'Rerun'}).click();
  await expect(window.locator('#status')).toContainText('Project plugin trust is required.');
  if (process.env.QA_SMOKE_BROWSER) {
    await request.fill('/page');
    await request.press('Enter');
    await window.waitForFunction(() => document.querySelector('#status').textContent !== 'Running request…', null, {timeout:90000});
    assert.match(await window.locator('#status').textContent(), /^Passed/, await window.locator('#log').textContent());
    console.log('Packaged Chromium checked a dev server started on an owned loopback port.');
  }
  console.log('Desktop picker, shared commands, plugin trust, real npm execution and history passed.');
} finally {
  await instance?.close();
  await rm(dir,{recursive:true,force:true});
}
