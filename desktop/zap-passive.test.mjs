import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { runPassive } from './zap-passive.mjs';

test('interrupted passive processing leaves a scan incomplete even with authenticated route coverage', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'qa-zap-queue-test-'));
  const target = 'https://staging.example.com';
  const token = 'token-kept-out-of-the-report';
  const replies = new Map([
    ['/JSON/core/view/version/', { version: 'fixture' }],
    ['/JSON/pscan/view/recordsToScan/', { recordsToScan: '0' }],
    ['/JSON/pscan/view/currentTasks/', { code: 'scanner interrupted' }],
    ['/JSON/core/view/numberOfMessages/', { numberOfMessages: '1' }],
    ['/JSON/core/view/messages/', { messages: [{
      requestHeader: 'GET ' + target + '/api/account HTTP/1.1\r\nAuthorization: Bearer ' + token + '\r\n',
      responseHeader: 'HTTP/1.1 200 OK\r\n',
      responseBody: token,
    }] }],
    ['/JSON/alert/view/alerts/', { alerts: [] }],
  ]);
  const server = createServer((request, response) => {
    response.writeHead(200, {'Content-Type': 'application/json'});
    response.end(JSON.stringify(replies.get(new URL(request.url, 'http://localhost').pathname) ?? {Result: 'OK'}));
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await writeFile(path.join(root, '.qa-harness-zap.json'), JSON.stringify({
      origin: target,
      session: {header: 'Authorization'},
      routes: [{method: 'GET', path: '/api/account'}],
    }));
    const code = await runPassive({ root, output: root, config: 'playwright.config.cjs', cli: 'fixture-cli',
      port: server.address().port, env: {}, staging: true,
      launch: (_command, args) => ({finished: args[0] === 'fixture-cli' ? Promise.resolve({code: 0}) : new Promise(() => {})}),
    });
    const contents = await readFile(path.join(root, 'zap-findings.json'), 'utf8');
    const report = JSON.parse(contents);
    assert.equal(code, 2);
    assert.equal(report.status, 'Incomplete');
    assert.equal(report.queueDrained, false);
    assert.equal(report.routes[0].status, 'Covered');
    assert.ok(!contents.includes(token));
  } finally {
    server.close();
    await rm(root, {recursive:true, force:true});
  }
});
