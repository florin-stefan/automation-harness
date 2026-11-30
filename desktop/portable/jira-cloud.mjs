import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { readBounded } from './openapi.mjs';

const issuePath = /^\/browse\/([A-Z][A-Z0-9_]{0,63}-[1-9]\d*)\/?$/i;
const jiraHost = /^[a-z0-9][a-z0-9-]*\.atlassian\.net$/i;

function urlOf(value) {
  try { return new URL(typeof value === 'string' ? value.trim() : ''); } catch { return null; }
}

async function jsonRequest(fetcher, url, options, label) {
  const response = await fetcher(url, { ...options, redirect: 'error',
    signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000) });
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    await response.body?.cancel();
    throw Error(`${label} failed (HTTP ${response.status}). Check your connection and access.`);
  }
  const {text, truncated} = await readBounded(response, 2 * 1024 * 1024);
  if (truncated) throw Error(`${label} returned too much data.`);
  return JSON.parse(text);
}

function adfText(value, depth = 0) {
  if (typeof value === 'string') return value.trim().slice(0, 12000);
  if (!value || depth > 80) return '';
  if (value.type === 'text') return typeof value.text === 'string' ? value.text : '';
  if (value.type === 'hardBreak') return '\n';
  const children = Array.isArray(value.content) ? value.content.map(child => adfText(child, depth + 1)).join('') : '';
  if (value.type === 'listItem') return '- ' + children;
  if (['paragraph','heading','codeBlock','tableRow'].includes(value.type)) return children + '\n';
  return depth === 0 ? children.trim().slice(0, 12000) : children;
}

export function createJiraConnection({ openExternal, defaultBroker = '', fetcher = (...args) => fetch(...args) }) {
  let session;
  let attempt;
  let broker = defaultBroker;

  function status() {
    if (session && session.expiresAt <= Date.now()) session = undefined;
    return { connected: Boolean(session), connecting: Boolean(attempt), broker };
  }

  async function connect(address) {
    if (attempt) throw Error('Jira authorization is already in progress.');
    const base = urlOf(address);
    if (!base || base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
      throw Error('Enter the HTTPS origin of your QA Harness Jira OAuth service.');
    }
    broker = base.origin;
    session = undefined;
    const controller = new AbortController();
    attempt = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5 * 60_000)]);
    const post = (endpoint, body) => jsonRequest(fetcher, broker + '/jira/oauth/' + endpoint, {
      method: 'POST', signal, headers: {'Content-Type': 'application/json', Accept: 'application/json'},
      body: JSON.stringify(body),
    }, 'Jira OAuth service');
    try {
      const verifier = randomBytes(32).toString('base64url');
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      const {id, authorize} = await post('start', {challenge});
      const consent = urlOf(authorize);
      if (!consent || consent.origin !== 'https://auth.atlassian.com' || consent.username || consent.password ||
          consent.pathname !== '/authorize' || !/^[A-Za-z0-9_-]{43}$/.test(id ?? '') || consent.searchParams.get('state') !== id ||
          consent.searchParams.get('redirect_uri') !== broker + '/jira/oauth/callback' ||
          consent.searchParams.get('scope') !== 'read:jira-work' || consent.searchParams.get('response_type') !== 'code' ||
          consent.searchParams.get('audience') !== 'api.atlassian.com') throw Error('The Jira OAuth service returned an invalid consent link.');
      signal.throwIfAborted();
      await openExternal(consent.href);
      let result;
      do {
        result = await post('result', {id, verifier});
        if (result.pending) await delay(1500, undefined, {signal});
      } while (result.pending);
      const {accessToken, expiresAt} = result;
      if (typeof accessToken !== 'string' || !accessToken || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
        throw Error('The Jira OAuth service did not return a valid session.');
      }
      const sites = await jsonRequest(fetcher, 'https://api.atlassian.com/oauth/token/accessible-resources', {
        signal, headers: {Authorization: 'Bearer ' + accessToken, Accept: 'application/json'},
      }, 'Jira site discovery');
      const resources = Array.isArray(sites) ? sites.filter(site => typeof site.id === 'string' && /^[\w-]+$/.test(site.id) &&
        Array.isArray(site.scopes) && site.scopes.includes('read:jira-work') && jiraHost.test(urlOf(site.url)?.hostname ?? '')) : [];
      if (!resources.length) throw Error('The connected account did not grant Jira issue access to a supported Cloud site.');
      signal.throwIfAborted();
      session = { accessToken, expiresAt, resources };
    } catch (error) {
      if (controller.signal.aborted) throw Error('Jira connection cancelled.');
      if (signal.aborted) throw Error('Jira connection timed out. Try connecting again.');
      throw error;
    } finally { attempt = undefined; }
    return status();
  }

  async function readIssue(input) {
    if (!status().connected) throw Error('Connect Jira Cloud before importing an issue.');
    const link = urlOf(input?.url);
    const match = link && issuePath.exec(link.pathname);
    if (!match || link.protocol !== 'https:' || link.username || link.password || link.port || !jiraHost.test(link.hostname)) {
      throw Error('Enter a Jira Cloud issue link such as https://example.atlassian.net/browse/SHOP-123.');
    }
    const site = session.resources.find(site => urlOf(site.url)?.origin === link.origin);
    if (!site) throw Error('This Jira site is outside the current OAuth grant. Reconnect and choose the matching site.');
    const customField = typeof input?.requirementsField === 'string' ? input.requirementsField.trim() : '';
    if (customField && !/^customfield_\d{1,20}$/.test(customField)) throw Error('Enter a Jira field ID such as customfield_12345.');
    const issue = new URL(`https://api.atlassian.com/ex/jira/${site.id}/rest/api/3/issue/${match[1].toUpperCase()}`);
    issue.searchParams.set('fields', ['summary','issuetype','description',...(customField ? [customField] : [])].join(','));
    const current = session;
    const response = await jsonRequest(fetcher, issue.href, {
      method: 'GET', headers: {Authorization: 'Bearer ' + current.accessToken, Accept: 'application/json'},
    }, 'Jira issue import');
    if (current !== session) throw Error('Jira was disconnected during import.');
    const fields = response?.fields;
    if (typeof fields?.summary !== 'string' || !fields.summary.trim()) throw Error('Jira did not return an issue summary.');
    return { source: 'Jira Cloud', reference: match[1].toUpperCase(), title: fields.summary.trim().slice(0, 200),
      type: typeof fields.issuetype?.name === 'string' ? fields.issuetype.name.slice(0, 80) : '',
      description: adfText(fields.description), acceptance: customField ? adfText(fields[customField]) : '' };
  }

  function disconnect() {
    attempt?.abort();
    session = undefined;
    return status();
  }

  return { connect, disconnect, status, readIssue };
}
