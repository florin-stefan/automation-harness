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
  const home = '<h1>Packaged browser fixture</h1><a href="/orders/checkout">Checkout</a>';
  const checkout = '<button onclick="document.querySelector(\'[role=status]\').textContent=\'Order confirmed\'">Place order</button><p role="status"></p>';
  const server = "require('node:http').createServer((req,res) => { res.setHeader('Content-Type','text/html'); res.end(req.url === '/orders/checkout' ? " +
    JSON.stringify(checkout) + ' : ' + JSON.stringify(home) + "); }).listen(Number(process.env.PORT), '127.0.0.1');";
  await writeFile(path.join(project,'server.cjs'), server);
  await writeFile(path.join(project,'index.html'), home);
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
    shell.openExternal = async url => { globalThis.smokeConsent = url; };
    const jiraState = 's'.repeat(43);
    const fetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      if (url === 'https://broker.example.test/jira/oauth/start') {
        const authorize = new URL('https://auth.atlassian.com/authorize');
        authorize.search = new URLSearchParams({state:jiraState, redirect_uri:'https://broker.example.test/jira/oauth/callback',
          scope:'read:jira-work', audience:'api.atlassian.com', response_type:'code'}).toString();
        return Response.json({id:jiraState, authorize:authorize.href});
      }
      if (url === 'https://broker.example.test/jira/oauth/result') {
        if (!globalThis.smokeConsent || JSON.parse(options.body).id !== jiraState) throw Error('Jira consent was not opened.');
        return Response.json({accessToken:'fixture-jira-access-token',expiresAt:Date.now()+60000});
      }
      if (url === 'https://api.atlassian.com/oauth/token/accessible-resources') {
        return Response.json([{id:'fixture-cloud',url:'https://fixture.atlassian.net',scopes:['read:jira-work']}]);
      }
      if (url === 'https://api.atlassian.com/ex/jira/fixture-cloud/rest/api/3/issue/SHOP-612?fields=summary%2Cissuetype%2Cdescription%2Ccustomfield_12345') {
        if (options.headers.Authorization !== 'Bearer fixture-jira-access-token') throw Error('Missing Jira authorization.');
        const doc = text => ({type:'doc',content:[{type:'paragraph',content:[{type:'text',text}]}]});
        return Response.json({fields:{summary:'Guest checkout',issuetype:{name:'Story'},description:doc('Place an order.'),
          customfield_12345:doc('Show Order confirmed after placing an order.')}});
      }
      if (url === 'https://dev.azure.com/fixture/_apis/wit/workitems/42?api-version=7.1') {
        if (options.headers.Authorization !== 'Basic ' + Buffer.from(':synthetic-token').toString('base64')) throw Error('Missing Azure credential.');
        return Response.json({ id: 42, fields: { 'System.Title': 'Guest checkout', 'System.WorkItemType': 'Bug',
          'Microsoft.VSTS.Common.AcceptanceCriteria': '<p>Show Order confirmed after placing an order.</p>' } });
      }
      if (url === 'https://api.openai.com/v1/responses') {
        const request = JSON.parse(options.body);
        let reply = 'plugin.checkout';
        if (request.text?.format?.type === 'json_object') {
          const context = JSON.parse(request.input);
          const item = context.workItem;
          const azure = item.reference === 'ADO 42' && item.acceptance.includes('Order confirmed');
          const pasted = item.reference === 'SHOP-123' && item.description.includes('Order confirmed');
          const jira = item.reference === 'SHOP-612' && item.type === 'Story' && item.acceptance.includes('Order confirmed');
          if ((!azure && !pasted && !jira) ||
              !context.repository.fragments.some(fragment => fragment.routes.includes('/orders/checkout')) ||
              /synthetic-token|fixture-jira-access-token/.test(request.input)) throw Error('Missing functional evidence or unexpected tracker credential.');
          reply = JSON.stringify({ title: 'Show confirmation', steps: [
            { op:'goto', value:'/orders/checkout' }, { op:'click', by:'role', role:'button', name:'Place order' },
            { op:'text', by:'role', role:'status', name:'', value:'Order confirmed' },
          ] });
        }
        return Response.json({output: [{content: [{type:'output_text', text:reply}]}]});
      }
      return fetch(url, options);
    };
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
  await window.getByRole('button',{name:'Work item',exact:true}).click();
  await window.getByLabel('Work item URL').fill('https://dev.azure.com/fixture/shop/_workitems/edit/42');
  await window.getByLabel('Azure DevOps read-only token').fill('synthetic-token');
  await window.getByRole('button',{name:'Import work item'}).click();
  await expect(window.locator('#dialog-body pre')).toContainText('Show Order confirmed after placing an order.');
  await window.getByRole('button',{name:'Draft with OpenAI'}).click();
  const diff = window.locator('#dialog-body pre');
  await expect(diff).toContainText('page.goto("/orders/checkout")');
  await expect(diff).toContainText('[ADO 42] Show confirmation');
  if (process.env.QA_SMOKE_BROWSER) {
    await window.getByRole('button',{name:'Approve and run'}).click();
    await expect(window.locator('#status')).toHaveText(/^Passed · Run qa-authored-ado-42-show-confirmation/, { timeout: 90000 });
    await writeFile(path.join(project,'server.cjs'), server.replace('Order confirmed', 'Order rejected'));
    await request.fill('/saved:ado-42-show-confirmation');
    await request.press('Enter');
    await expect(window.locator('#status')).toHaveText(/^Failed · Run qa-authored-ado-42-show-confirmation/, { timeout: 90000 });
    console.log('The work-item test passed on the checkout route and caught the changed confirmation message.');
  } else await window.getByRole('button',{name:'Discard',exact:true}).click();
  await window.getByRole('button',{name:'Work item',exact:true}).click();
  await window.getByLabel('Source', {exact:true}).selectOption('paste');
  await window.getByLabel('Work item title').fill('Confirm guest checkout');
  await window.getByLabel('Issue ID (optional)').fill('SHOP-123');
  await window.getByLabel('Acceptance criteria or bug reproduction and expected result').fill('Show Order confirmed after submitting checkout.');
  await window.getByRole('button',{name:'Review requirements'}).click();
  await expect(window.locator('#dialog-body pre')).toContainText('Show Order confirmed after submitting checkout.');
  await window.getByRole('button',{name:'Draft with OpenAI'}).click();
  await expect(diff).toContainText('[SHOP-123] Show confirmation');
  await window.getByRole('button',{name:'Discard',exact:true}).click();
  await window.getByRole('button',{name:'Work item',exact:true}).click();
  await window.getByLabel('Source', {exact:true}).selectOption('jira');
  await window.getByLabel('Jira OAuth service URL').fill('https://broker.example.test');
  await window.getByRole('button',{name:'Connect Jira',exact:true}).click();
  await window.getByText('Jira connected for this session.',{exact:true}).waitFor();
  await window.getByLabel('Jira issue URL').fill('https://fixture.atlassian.net/browse/SHOP-612');
  await window.getByLabel('Jira requirements field ID (optional)').fill('customfield_12345');
  await window.getByRole('button',{name:'Import work item'}).click();
  await expect(window.locator('#dialog-body pre')).toContainText('Show Order confirmed after placing an order.');
  await window.getByRole('button',{name:'Draft with OpenAI'}).click();
  await expect(diff).toContainText('[SHOP-612] Show confirmation');
  await expect(diff).toContainText('page.goto("/orders/checkout")');
  if (process.env.QA_SMOKE_BROWSER) {
    await writeFile(path.join(project,'server.cjs'), server);
    await window.getByRole('button',{name:'Approve and run'}).click();
    await expect(window.locator('#status')).toHaveText(/^Passed · Run qa-authored-shop-612-show-confirmation/, { timeout: 90000 });
    console.log('The Jira story produced a reviewed Playwright test that passed on the checkout route.');
  } else await window.getByRole('button',{name:'Discard',exact:true}).click();
  console.log('Desktop picker, plugin trust, Jira OAuth, Azure import, pasted requirements and history passed.');
} finally {
  await instance?.close();
  await rm(dir,{recursive:true,force:true});
}
