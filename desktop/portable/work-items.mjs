import { readBounded } from './openapi.mjs';

const maxText = 12000;
const azurePath = /^\/([a-z0-9][a-z0-9-]{0,49})(?:\/[^/]+)?\/_workitems\/edit\/([1-9]\d{0,9})\/?$/i;

const text = (value, limit = maxText) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function workItemText(html) {
  if (typeof html !== 'string') return '';
  return text(html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<br\b[^>]*>|<\/(?:p|div|li|h[1-6]|pre)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39);/g, match => entities[match.slice(1,-1)] ?? "'")
    .replace(/\n{3,}/g, '\n\n'));
}

export function pastedWorkItem(input) {
  const title = text(input?.title, 200);
  const description = text(input?.requirements);
  if (!title || !description) throw Error('Enter a title and paste the relevant requirements or acceptance criteria.');
  const reference = text(input?.reference, 60);
  if (reference && !/^[\w][\w .:-]*$/.test(reference)) throw Error('Enter a short issue ID, such as SHOP-123.');
  return { source: 'Pasted requirements', reference, title, description };
}

export async function readAzureWorkItem(input, fetcher = fetch) {
  let link;
  try { link = new URL(text(input?.url, 1500)); } catch { /* validated below */ }
  const match = link && azurePath.exec(link.pathname);
  if (!match || link.origin !== 'https://dev.azure.com' || link.username || link.password) {
    throw Error('Enter an Azure DevOps Services work item link from https://dev.azure.com.');
  }
  const token = text(input?.token, 500);
  if (!token || /\s/.test(token)) throw Error('Enter an organization-scoped Azure DevOps token with work item read access.');
  const [, organization, id] = match;
  const endpoint = `${link.origin}/${organization}/_apis/wit/workitems/${id}?api-version=7.1`;
  let response;
  try {
    response = await fetcher(endpoint, {
      method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(12000),
      headers: { Accept: 'application/json', Authorization: 'Basic ' + Buffer.from(':' + token).toString('base64') },
    });
  } catch { throw Error('Could not connect to Azure DevOps.'); }
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    await response.body?.cancel();
    throw Error(`Azure DevOps did not return a work item (HTTP ${response.status}). Check the link and token permissions.`);
  }
  const {text: body, truncated} = await readBounded(response, 2 * 1024 * 1024);
  if (truncated) throw Error('The Azure DevOps response is too large. Paste the relevant requirements instead.');
  const item = JSON.parse(body);
  const fields = item?.fields;
  const title = text(fields?.['System.Title'], 200);
  if (String(item?.id) !== id || !title) throw Error('Azure DevOps did not return the requested work item.');
  return {
    source: 'Azure DevOps', reference: 'ADO ' + id, title,
    type: text(fields['System.WorkItemType'], 80),
    description: workItemText(fields['System.Description']),
    acceptance: workItemText(fields['Microsoft.VSTS.Common.AcceptanceCriteria']),
    reproduction: workItemText(fields['Microsoft.VSTS.TCM.ReproSteps']),
  };
}
