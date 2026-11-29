import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, realpath, readFile, rm } from 'node:fs/promises';
import { history, historyRoot, put, setTargetProfile } from './core.mjs';

const [executablePath, repo, web, api, product] = process.argv.slice(2);
if (!product) throw Error('Usage: node api-check-smoke.mjs <app-executable> <repo> <web-origin> <api-origin> <product-id>');
const folder = await realpath(repo);
const scratch = await mkdtemp(path.join(os.tmpdir(), 'qa-api-check-'));
let instance;
async function launch() {
  instance = await electron.launch({ executablePath, args: ['--user-data-dir=' + scratch] });
  const window = await instance.firstWindow();
  await window.getByRole('button', {name:'API requests', exact:true}).waitFor();
  return window;
}
try {
  await setTargetProfile(scratch, {folder}, {name:'DemoShop Docker', web, api});
  await put(path.join(scratch,'settings.json'), {lastProject:folder});
  let window = await launch();
  await window.getByRole('button', {name:'API requests',exact:true}).click();
  await window.getByLabel('Filter operations').fill('/api/v1/products/{id}');
  await window.getByLabel('Operation',{exact:true}).selectOption('GET /api/v1/products/{id}');
  await window.getByLabel('id · path (required)').fill(product);
  await window.getByText('Save as check',{exact:true}).click();

  for (const [name, status, expected] of [['product-details','200',product], ['product-wrong','404','incorrect']]) {
    await window.getByLabel('Check name',{exact:true}).fill(name);
    await window.getByLabel('Expected HTTP status',{exact:true}).fill(status);
    await window.getByLabel('Response fields (JSON Pointer to expected value)',{exact:true}).fill(JSON.stringify({'/id':expected}));
    await window.getByRole('button',{name:'Save check',exact:true}).click();
    await window.getByText('Saved /' + name + '. Run it from the command picker.',{exact:true}).waitFor();
  }
  await instance.close();
  window = await launch();
  const request = window.getByRole('textbox',{name:'Request'});
  for (const [name, expected] of [['product-details','Passed'],['product-wrong','Failed']]) {
    await request.fill('/' + name);
    await window.getByRole('button',{name:new RegExp('/' + name + '.*GET /api/v1/products')}).waitFor();
    await request.press('Enter');
    await window.getByText(expected + ' · /' + name,{exact:true}).waitFor();
  }
  const runs = await history(scratch,{folder});
  assert.deepEqual(runs.map(run=>run.outcome),['Failed','Passed']);
  const failed = runs[0];
  const report = JSON.parse(await readFile(path.join(historyRoot(scratch,{folder}),failed.id,failed.report)));
  assert.equal(report.origin,api);
  assert.deepEqual(report.assertions.status,{ expected:404, actual:200, passed:false });
  assert.deepEqual(report.assertions.fields,[{pointer:'/id',expected:'incorrect',outcome:'Mismatch'}]);
  console.log('Both checks survived restart, ran through the picker, and distinguished the matching and mismatching assertions.');
} finally {
  await instance?.close();
  await rm(scratch,{recursive:true,force:true});
}
