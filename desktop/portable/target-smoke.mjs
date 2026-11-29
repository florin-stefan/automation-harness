import { _electron as electron } from 'playwright';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { history, historyRoot } from './core.mjs';

const [executablePath, repo, web, api] = process.argv.slice(2);
if (!api) throw Error('Usage: node target-smoke.mjs <app-executable> <repo> <web-origin> <api-origin>');
const folder = await realpath(repo);
const scratch = await mkdtemp(path.join(os.tmpdir(), 'qa-attached-'));
const data = path.join(scratch, 'profile');
let instance;
async function launch() {
  instance = await electron.launch({ executablePath, args: ['--user-data-dir=' + data] });
  const window = await instance.firstWindow();
  await window.getByRole('button', { name: 'Open project', exact: true }).waitFor();
  return window;
}
try {
  let window = await launch();
  await instance.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
  }, folder);
  await window.getByRole('button', { name: 'Open project', exact: true }).click();
  await window.getByRole('button', { name: 'Targets', exact: true }).click();
  await window.getByLabel('Profile name').fill('DemoShop Docker');
  await window.getByLabel('Web URL', { exact: true }).fill(web);
  await window.getByLabel('API URL (optional)').fill(api);
  await window.getByRole('button', { name: 'Save and use profile' }).click();
  await window.getByText(/DemoShop Docker.*Attached web/).waitFor();

  // Reopening must restore the project and selected profile before any check runs.
  await instance.close();
  window = await launch();
  await window.getByText(/DemoShop Docker.*Attached web/).waitFor();
  for (const [command, attachedURL] of [['/page', web], ['/api-health', api]]) {
    const input = window.getByRole('textbox', { name: 'Request' });
    await input.fill(command);
    await input.press('Enter');
    await window.waitForFunction(() => document.querySelector('#status').textContent !== 'Running request…', null, { timeout: 90000 });
    const log = await window.locator('#log').textContent();
    assert.match(await window.locator('#status').textContent(), /^Passed/, log);
    assert.ok(log.includes(attachedURL), log);
    assert.doesNotMatch(log, /Starting (npm|pnpm|yarn|bun)/);
    console.log(command + ' passed at ' + attachedURL + ' using the saved profile.');
  }
  const results = await history(data, { folder });
  assert.deepEqual(results.map(run => run.action).sort(), ['api-health', 'page']);
  for (const run of results) {
    assert.equal(run.target.name, 'DemoShop Docker');
    const report = JSON.parse(await readFile(path.join(historyRoot(data, { folder }), run.id, run.report)));
    assert.equal(new URL(report.target).origin, new URL(run.action === 'page' ? web : api).origin);
  }
  console.log('Verified profile persistence and target evidence for both checks.');
} finally {
  await instance?.close();
  await rm(scratch, { recursive: true, force: true });
}
