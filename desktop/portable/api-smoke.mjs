import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, realpath, readFile, rm } from 'node:fs/promises';
import { history, historyRoot, put, setTargetProfile } from './core.mjs';

const [executablePath, repo, web, api, product] = process.argv.slice(2);
if (!product) throw Error('Usage: node api-smoke.mjs <app-executable> <repo> <web-origin> <api-origin> <product-id>');
const folder = await realpath(repo);
const scratch = await mkdtemp(path.join(os.tmpdir(), 'qa-api-explorer-'));
let instance;
try {
  await setTargetProfile(scratch, { folder }, { name: 'DemoShop Docker', web, api });
  await put(path.join(scratch,'settings.json'), { lastProject: folder });
  instance = await electron.launch({ executablePath, args: ['--user-data-dir=' + scratch] });
  const window = await instance.firstWindow();
  await window.getByRole('button', {name:'API requests', exact:true}).click();
  await window.getByText(/DemoShop API Lab · API requests/).waitFor();
  await window.getByLabel('Filter operations').fill('/api/v1/products/{id}');
  await window.getByLabel('Operation', {exact:true}).selectOption('GET /api/v1/products/{id}');
  await window.getByLabel('id · path (required)').fill(product);
  await window.getByRole('button', {name:'Send GET request', exact:true}).click();
  await window.getByText(/^HTTP 200 ·/).waitFor();
  assert.ok((await window.locator('#dialog-body pre').textContent()).includes(product));
  await window.getByRole('button', {name:'Close', exact:true}).click();
  const request = window.getByRole('textbox', {name:'Request'});
  await request.fill('/page');
  await request.press('Enter');
  await window.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Passed · Check the home page'), null, {timeout:90000});
  assert.match(await window.locator('#log').textContent(), /Attached web target/);
  const runs = await history(scratch, {folder});
  assert.deepEqual(runs.map(run=>run.action).sort(), ['api-request','page']);
  const apiRun = runs.find(run=>run.action==='api-request');
  const record = JSON.parse(await readFile(path.join(historyRoot(scratch,{folder}),apiRun.id,apiRun.report)));
  assert.equal(record.origin,api);
  assert.equal(record.route,'/api/v1/products/{id}');
  assert.equal(record.status,200);
  assert.ok(!Object.hasOwn(record,'text'));
  console.log('Discovered DemoShop OpenAPI, ran a parameterized product GET, saved the API report, and passed the existing website check.');
} finally {
  await instance?.close();
  await rm(scratch,{recursive:true,force:true});
}
