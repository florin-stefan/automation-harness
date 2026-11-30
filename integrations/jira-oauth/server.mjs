import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const lifetime = 5 * 60_000;
const callbackPath = '/jira/oauth/callback';
const opaque = /^[A-Za-z0-9_-]{43}$/;
const pages = {
  success: 'Jira is connected. Return to QA Harness.',
  failure: 'Jira authorization could not be completed. Return to QA Harness and try connecting again.',
};

function reply(response, status, body) {
  const plain = typeof body === 'string';
  response.writeHead(status, {
    'Content-Type': plain ? 'text/plain; charset=utf-8' : 'application/json',
    'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  });
  response.end(plain ? body : JSON.stringify(body));
}

async function readRequest(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? '')) throw Error('Expected JSON.');
  let bytes = 0;
  const chunks = [];
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 4096) throw Error('Request is too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function createJiraOAuthBroker({ clientId, clientSecret, redirectUri }, fetcher = fetch) {
  const redirect = new URL(redirectUri);
  if (!clientId || !clientSecret || redirect.protocol !== 'https:' || redirect.username || redirect.password ||
      redirect.pathname !== callbackPath || redirect.search || redirect.hash) {
    throw Error(`Configure the OAuth client ID, client secret and an HTTPS ${callbackPath} URI.`);
  }
  const sessions = new Map();
  const cleanup = setInterval(() => {
    for (const [id, session] of sessions) if (session.deadline <= Date.now()) sessions.delete(id);
  }, 30000).unref();

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      if (request.method === 'POST' && url.pathname === '/jira/oauth/start') {
        const { challenge } = await readRequest(request);
        if (typeof challenge !== 'string' || !opaque.test(challenge)) return reply(response, 400, {error: 'Invalid connection challenge.'});
        if (sessions.size >= 500) return reply(response, 503, {error: 'OAuth service is busy. Try again shortly.'});
        const id = randomBytes(32).toString('base64url');
        sessions.set(id, {challenge, deadline: Date.now() + lifetime, phase: 'waiting'});
        const authorize = new URL('https://auth.atlassian.com/authorize');
        authorize.search = new URLSearchParams({ audience: 'api.atlassian.com', client_id: clientId, scope: 'read:jira-work',
          redirect_uri: redirectUri, state: id, response_type: 'code', prompt: 'consent' }).toString();
        return reply(response, 201, {id, authorize: authorize.href});
      }

      if (request.method === 'GET' && url.pathname === callbackPath) {
        const session = sessions.get(url.searchParams.get('state'));
        if (!session || session.deadline <= Date.now() || session.phase !== 'waiting') return reply(response, 400, pages.failure);
        session.phase = 'exchanging';
        const code = url.searchParams.get('code');
        try {
          if (!code || url.searchParams.has('error')) throw Error('Consent did not complete.');
          const tokenResponse = await fetcher('https://auth.atlassian.com/oauth/token', {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
            headers: {'Content-Type': 'application/json', Accept: 'application/json'},
            body: JSON.stringify({ grant_type: 'authorization_code', client_id: clientId, client_secret: clientSecret,
              redirect_uri: redirectUri, code }),
          });
          if (!tokenResponse.ok) {
            await tokenResponse.body?.cancel();
            throw Error('Token exchange failed.');
          }
          const { access_token, expires_in } = await tokenResponse.json();
          if (typeof access_token !== 'string' || !access_token || !Number.isFinite(expires_in) || expires_in <= 0) {
            throw Error('Token exchange response is incomplete.');
          }
          session.token = { accessToken: access_token, expiresAt: Date.now() + expires_in * 1000 };
          session.phase = 'ready';
          return reply(response, 200, pages.success);
        } catch {
          session.phase = 'failed';
          return reply(response, 400, pages.failure);
        }
      }

      if (request.method === 'POST' && url.pathname === '/jira/oauth/result') {
        const { id, verifier } = await readRequest(request);
        const session = sessions.get(id);
        if (!session || session.deadline <= Date.now() || typeof verifier !== 'string' || !opaque.test(verifier) ||
            createHash('sha256').update(verifier).digest('base64url') !== session.challenge) {
          return reply(response, 404, {error: 'Jira connection expired or was not found.'});
        }
        if (session.phase === 'waiting' || session.phase === 'exchanging') return reply(response, 202, {pending: true});
        sessions.delete(id);
        return session.phase === 'ready' ? reply(response, 200, session.token)
          : reply(response, 400, {error: 'Jira consent did not complete. Try connecting again.'});
      }
      return reply(response, 404, {error: 'Not found.'});
    } catch {
      if (!response.destroyed) reply(response, 400, {error: 'Invalid OAuth service request.'});
    }
  });
  server.on('close', () => clearInterval(cleanup));
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createJiraOAuthBroker({clientId: process.env.JIRA_CLIENT_ID, clientSecret: process.env.JIRA_CLIENT_SECRET,
    redirectUri: process.env.JIRA_REDIRECT_URI});
  server.listen(Number(process.env.PORT ?? 8787), process.env.HOST ?? '127.0.0.1');
}
