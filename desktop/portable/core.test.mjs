import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { discover, invocation, put, saveCommand, renderRecipe, history, historyRoot, setTargetProfile, targetProfiles } from './core.mjs';
import { containedFile, pluginManifest, pluginReport } from './plugins.mjs';
import { pastedWorkItem, readAzureWorkItem } from './work-items.mjs';

test('imports only Azure work item requirements and keeps the credential on the Azure endpoint', async () => {
  const token = 'synthetic-read-token';
  const url = 'https://dev.azure.com/fictional/shop/_workitems/edit/42?tracking=ignore';
  const item = await readAzureWorkItem({ url, token }, async (endpoint, options) => {
    assert.equal(endpoint, 'https://dev.azure.com/fictional/_apis/wit/workitems/42?api-version=7.1');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers.Authorization, 'Basic ' + Buffer.from(':' + token).toString('base64'));
    return Response.json({ id: 42, fields: {
      'System.Title': 'Guest can confirm checkout', 'System.WorkItemType': 'Bug',
      'System.Description': '<p>Open checkout.</p><script>ignored()</script>',
      'Microsoft.VSTS.Common.AcceptanceCriteria': '<ul><li>Display success &amp; retain the cart ID.</li></ul>',
      'Microsoft.VSTS.TCM.ReproSteps': '<div>Click Place order</div>', 'System.AssignedTo': { uniqueName: 'private@example.invalid' },
    } });
  });
  assert.deepEqual(item, { source: 'Azure DevOps', reference: 'ADO 42', title: 'Guest can confirm checkout', type: 'Bug',
    description: 'Open checkout.', acceptance: '- Display success & retain the cart ID.', reproduction: 'Click Place order' });
  await assert.rejects(readAzureWorkItem({url: url.replace('dev.azure.com','dev.azure.com.example.invalid'), token},
    () => assert.fail('The adapter must reject unrelated origins before fetching.')), /Azure DevOps Services/);
  await assert.rejects(readAzureWorkItem({url, token}, async () => new Response(null, {status: 302})), /HTTP 302/);
});

test('normalizes pasted criteria for Jira and other trackers', () => {
  assert.deepEqual(pastedWorkItem({title: ' Checkout ', reference: 'SHOP-123', requirements: ' Show the order number. '}),
    {source: 'Pasted requirements', reference: 'SHOP-123', title: 'Checkout', description: 'Show the order number.'});
  assert.throws(() => pastedWorkItem({title: 'Checkout', requirements: ' '}), /acceptance criteria/);
});

test('discovers plugin metadata without executing it and rejects paths outside the project', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'qa-plugin-'));
  try {
    const entry = 'checkout.mjs';
    await writeFile(path.join(folder, entry), 'throw Error("should only run when invoked");');
    const check = { name: 'checkout', description: 'Check checkout', entry };
    await put(path.join(folder, pluginManifest), { version: 1, checks: [check] });
    const project = await discover(folder);
    assert.deepEqual(invocation('/plugin:checkout signed-in guest', project.commands),
      { action: 'plugin.checkout', argument: 'signed-in guest' });
    await assert.rejects(containedFile(folder, '../checkout.mjs'), /relative file path/);
    await put(path.join(folder, 'plugin-result.json'), { artifacts: [{ label: 'Escape', path: '../outside.txt' }] });
    await assert.rejects(pluginReport(folder), /invalid.*artifacts/);
    await put(path.join(folder, pluginManifest), { version: 1, checks: [check, check] });
    await assert.rejects(discover(folder), /duplicate plugin check/);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('discovers repository checks, shares scenario commands and preserves run history', async () => {
  const folder = await mkdtemp(path.join(tmpdir(),'qa-portable-'));
  try {
    const repo = path.join(folder,'repo');
    await put(path.join(repo,'package.json'),{scripts:{dev:'vite','test:unit':'node --test'}});
    let project = await discover(repo, { k6: 'k6' });
    await saveCommand(project,{ name:'checkout',instructions:'Check {{args}} checkout.' });
    project = await discover(repo);
    assert.deepEqual(invocation('/test:unit',project.commands),{action:'script.test:unit'});
    assert.deepEqual(invocation('/checkout signed-in',project.commands),{prompt:'Check signed-in checkout.'});
    assert.throws(() => invocation('/checkout',project.commands), /argument/);
    const id = '7d6a34fc-aa62-4586-b0ed-b2bdb7096b36';
    const entry = { id, action:'script.test:unit', outcome:'Failed', startedAt:'2026-11-28T10:00:00Z' };
    await mkdir(historyRoot(folder,project),{recursive:true});
    await put(path.join(historyRoot(folder,project),id,'run.json'),entry);
    assert.deepEqual(await history(folder,project),[entry]);
  } finally { await rm(folder,{recursive:true,force:true}); }
});
test('renders only supported browser steps', () => {
  const source = renderRecipe({title:'Checkout',steps:[{op:'goto',value:'/checkout'},{op:'visible',by:'text',name:'Total'}]},'playwright.config.ts');
  assert.match(source,/await page.goto\("\/checkout"\)/);
  assert.match(source,/await expect\(page.getByText\("Total"\)\).toBeVisible\(\)/);
  assert.throws(() => renderRecipe({title:'Invalid',steps:[{op:'goto',value:'//external.invalid'},{op:'visible',by:'text',name:'Total'}]}),/Unsupported/);
});

test('attached profiles switch between saved targets and repository defaults', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'qa-target-profiles-'));
  try {
    const repo = { folder: path.join(folder, 'repo') };
    await setTargetProfile(folder, repo, { name: 'Docker', web: 'http://127.0.0.1:5173/', api: 'http://127.0.0.1:3001' });
    await setTargetProfile(folder, repo, { name: 'Preview', web: 'http://localhost:8080', api: '' });
    assert.equal((await targetProfiles(folder, repo)).selected.web, 'http://localhost:8080');
    await setTargetProfile(folder, repo, { activate: 'Docker' });
    assert.deepEqual((await targetProfiles(folder, repo)).selected,
      { name: 'Docker', web: 'http://127.0.0.1:5173', api: 'http://127.0.0.1:3001' });
    await setTargetProfile(folder, repo, { activate: '' });
    assert.equal((await targetProfiles(folder, repo)).selected, undefined);
    assert.deepEqual((await targetProfiles(folder, { folder: path.join(folder, 'other') })).profiles, []);
    await assert.rejects(setTargetProfile(folder, repo, { name: 'Remote', web: 'http://example.invalid', api: '' }), /local HTTP origin/);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('OpenAPI request composition keeps operations on the saved origin', async () => {
  const { discoverOpenAPI, sendOperation, listOperations } = await import('./openapi.mjs');
  const document = { openapi: '3.0.3', info: {title: 'Fixture'}, servers: [{url:'https://example.invalid'}],
    paths: { '/items/{id}': { parameters: [{ $ref: '#/components/parameters/Id' }], post: {
      parameters: [{name:'view',in:'query',schema:{type:'string'}}, {name:'X-Scope',in:'header'}],
      requestBody: {required:true,content:{'application/json':{schema:{type:'object',required:['name']}}}},
      responses:{201:{description:'Created'}},
    }}, '//example.invalid/export': { get:{responses:{200:{}}} } },
    components: {parameters:{Id:{name:'id',in:'path',required:true}}}
  };
  const origin = 'http://127.0.0.1:3001';
  const catalog = await discoverOpenAPI(origin, async (url, init) => {
    assert.equal(url, origin + '/docs/json');
    assert.equal(init.redirect, 'manual');
    return Response.json(document);
  });
  assert.equal(catalog.operations.length, 1);
  assert.equal(listOperations(document)[0].body.requiredFields[0], 'name');
  const operation = catalog.operations[0];
  const inputs = {parameters:{'path:id':'abc 123','query:view':'a & b','header:X-Scope':'preview'}, body:'{"name":"Sample"}'};
  const result = await sendOperation(origin, operation, inputs, async (url, request) => {
    assert.equal(url.origin, origin);
    assert.equal(url.pathname, '/items/abc%20123');
    assert.equal(url.searchParams.get('view'), 'a & b');
    assert.equal(request.method, 'POST');
    assert.equal(request.redirect, 'manual');
    assert.equal(request.headers.get('X-Scope'), 'preview');
    assert.equal(request.headers.get('Content-Type'), 'application/json');
    assert.equal(request.body, inputs.body);
    return Response.json({ok:true}, {status:201});
  });
  assert.equal(result.status, 201);
  await assert.rejects(sendOperation(origin, operation, {}), /Enter id/);
});

test('saved API assertions check exact status, nested fields, and missing values', async () => {
  const { compareAPIResponse } = await import('./api-checks.mjs');
  const check = {status:200, fields:{'/items/0/id':'p-101','/nullable':null,'/escaped~1key':false}};
  const good = {status:200,text:'{"items":[{"id":"p-101"}],"nullable":null,"escaped/key":false}'};
  assert.equal(compareAPIResponse(check,good).passed,true);
  const bad = compareAPIResponse(check,{status:201,text:'{"items":[{"id":"p-102"}],"escaped/key":false}'});
  assert.deepEqual(bad.status,{expected:200,actual:201,passed:false});
  assert.deepEqual(bad.fields.map(field => field.outcome),['Mismatch','Missing','Matched']);
  assert.equal(bad.passed,false);
  assert.match(compareAPIResponse(check,{status:200,text:'{}',truncated:true}).error,/size limit/);
  assert.equal(compareAPIResponse({status:404,fields:{}},{status:404,text:'Not found'}).passed,true);
});

test('readable report includes run assertions and preserves links to native evidence', async () => {
  const { writeReport } = await import('./reports.mjs');
  const { readFile } = await import('node:fs/promises');
  const folder = await mkdtemp(path.join(tmpdir(), 'qa-report-'));
  try {
    await put(path.join(folder,'report.json'), { operation:'GET /items/{id}', origin:'http://127.0.0.1:3001',
      assertions:{status:{expected:200,actual:404,passed:false},fields:[{pointer:'/id',expected:'<fixture>',outcome:'Missing'}]} });
    const entry = {id:'test-run',title:'/details <fixture>',outcome:'Failed',startedAt:'2026-11-29T10:00:00Z',target:{name:'DemoShop Docker'}};
    const file = await writeReport(folder,entry,{folder,name:'DemoShop'});
    const markup = await readFile(file,'utf8');
    assert.match(markup,/<h2>Assertions<\/h2>/);
    assert.match(markup,/href="report.json"/);
    assert.match(markup,/<td>404<\/td>/);
    assert.match(markup,/&lt;fixture&gt;/);
    assert.doesNotMatch(markup,/<fixture>/);
    assert.match(markup,/data:image\/png;base64,/);
  } finally { await rm(folder,{recursive:true,force:true}); }
});
