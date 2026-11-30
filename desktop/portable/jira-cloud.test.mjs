import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createJiraConnection } from './jira-cloud.mjs';

test('uses the authorized Jira Cloud site and imports stories, bugs and epics as requirements', async () => {
  const broker = 'https://qa.example.test';
  const site = 'https://shop.atlassian.net';
  const state = 's'.repeat(43);
  let challenge;
  let opened = false;
  const types = ['Story','Bug','Epic'];
  let imports = 0;
  const doc = value => ({type:'doc',content:[{type:'paragraph',content:[{type:'text',text:value}]}]});
  const jira = createJiraConnection({openExternal: async url => {
    assert.match(url, /^https:\/\/auth\.atlassian\.com\/authorize\?/);
    opened = true;
  }, fetcher: async (url, options) => {
    assert.equal(options.redirect, 'error');
    if (url === broker + '/jira/oauth/start') {
      ({ challenge } = JSON.parse(options.body));
      const auth = new URL('https://auth.atlassian.com/authorize');
      auth.search = new URLSearchParams({state, redirect_uri: broker + '/jira/oauth/callback', scope: 'read:jira-work',
        response_type: 'code', audience: 'api.atlassian.com'}).toString();
      return Response.json({id: state, authorize: auth.href});
    }
    if (url === broker + '/jira/oauth/result') {
      assert.ok(opened);
      const {id, verifier} = JSON.parse(options.body);
      assert.equal(id, state);
      assert.equal(createHash('sha256').update(verifier).digest('base64url'), challenge);
      return Response.json({accessToken:'jira-access-token',expiresAt:Date.now()+60000});
    }
    assert.equal(options.headers.Authorization, 'Bearer jira-access-token');
    if (url === 'https://api.atlassian.com/oauth/token/accessible-resources') {
      return Response.json([{id:'fixture-cloud',url:site,scopes:['read:jira-work']}]);
    }
    assert.equal(url, `https://api.atlassian.com/ex/jira/fixture-cloud/rest/api/3/issue/SHOP-${imports + 1}?fields=summary%2Cissuetype%2Cdescription%2Ccustomfield_12345`);
    assert.equal(options.method, 'GET');
    return Response.json({fields:{summary:'Checkout confirmation', issuetype:{name:types[imports++]}, description: doc('Place a guest order.'),
      customfield_12345: doc('Display Order confirmed.'), assignee:{emailAddress:'private@example.test'}}});
  }});
  await assert.rejects(jira.readIssue({url:site + '/browse/SHOP-1'}), /Connect Jira Cloud/);
  assert.equal((await jira.connect(broker)).connected, true);
  await assert.rejects(jira.readIssue({url:'https://wrong.atlassian.net/browse/SHOP-1'}), /outside the current OAuth grant/);
  for (const [index, type] of types.entries()) {
    const reference = 'SHOP-' + (index + 1);
    assert.deepEqual(await jira.readIssue({url:`${site}/browse/${reference}`, requirementsField:'customfield_12345'}),
      {source:'Jira Cloud', reference, title:'Checkout confirmation', type, description:'Place a guest order.', acceptance:'Display Order confirmed.'});
  }
  assert.equal(jira.disconnect().connected, false);
});

test('rejects an OAuth service that tries to open a consent URL on another host', async () => {
  const jira = createJiraConnection({openExternal: () => assert.fail('Untrusted URL opened'),
    fetcher: async () => Response.json({id:'s'.repeat(43), authorize:'https://not-atlassian.example.test/authorize'})});
  await assert.rejects(jira.connect('https://qa.example.test'), /invalid consent link/);
});
