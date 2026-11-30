import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { createJiraOAuthBroker } from './server.mjs';

test('binds Atlassian consent to one desktop request and delivers the token only once', async t => {
  const redirectUri = 'https://qa.example.test/jira/oauth/callback';
  let exchanges = 0;
  const server = createJiraOAuthBroker({clientId: 'client', clientSecret: 'fixture-secret', redirectUri}, async (url, options) => {
    exchanges++;
    assert.equal(url, 'https://auth.atlassian.com/oauth/token');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), {grant_type: 'authorization_code', client_id: 'client', client_secret: 'fixture-secret',
      redirect_uri: redirectUri, code: 'fixture-code'});
    return Response.json({access_token: 'fixture-access-token', expires_in: 300});
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/jira/oauth`;
  const post = (name, value) => fetch(`${base}/${name}`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(value)});
  const verifier = 'v'.repeat(43);
  const start = await post('start', {challenge: createHash('sha256').update(verifier).digest('base64url')});
  assert.equal(start.status, 201);
  const {id, authorize} = await start.json();
  const consent = new URL(authorize);
  assert.equal(consent.origin, 'https://auth.atlassian.com');
  assert.equal(consent.searchParams.get('state'), id);
  assert.equal(consent.searchParams.get('scope'), 'read:jira-work');
  assert.ok(!authorize.includes('fixture-secret'));
  assert.equal((await post('result', {id, verifier})).status, 202);
  assert.equal((await fetch(`${base}/callback?state=wrong&code=fixture-code`)).status, 400);
  const completed = await fetch(`${base}/callback?state=${id}&code=fixture-code`);
  assert.equal(completed.status, 200);
  assert.equal(completed.headers.get('cache-control'), 'no-store');
  assert.doesNotMatch(await completed.text(), /fixture-access-token/);
  assert.equal((await post('result', {id, verifier: 'x'.repeat(43)})).status, 404);
  assert.equal((await fetch(`${base}/callback?state=${id}&code=fixture-code`)).status, 400);
  const result = await post('result', {id, verifier});
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal((await result.json()).accessToken, 'fixture-access-token');
  assert.equal((await post('result', {id, verifier})).status, 404);
  assert.equal(exchanges, 1);
});
