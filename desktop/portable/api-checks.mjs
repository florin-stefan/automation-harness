import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { json, put, historyRoot } from './core.mjs';

const filename = (root, project) => path.join(historyRoot(root, project), 'api-checks.json');
export const apiCheckPrefix = 'api-check.';

export async function loadAPIChecks(root, project) {
  return json(filename(root, project), []);
}

export async function saveAPICheck(root, project, operation, draft) {
  const name = draft.name.trim().toLowerCase().replace(/^\//, '');
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(name)) throw Error('Enter a command name using letters, numbers, and hyphens.');
  const checks = await loadAPIChecks(root, project);
  if (checks.some(check => check.name === name) ||
      project.commands.some(command => command.name.toLowerCase() === name)) throw Error('/' + name + ' is already in use.');
  const status = Number(draft.status);
  if (!Number.isInteger(status) || status < 100 || status > 599) throw Error('Enter an expected HTTP status from 100 to 599.');
  let fields;
  try { fields = JSON.parse(draft.fields.trim() || '{}'); }
  catch { throw Error('Enter field assertions as a JSON object.'); }
  if (!fields || Array.isArray(fields) || typeof fields !== 'object' || Object.keys(fields).length > 30 ||
      Object.keys(fields).some(pointer => !/^\/(?:[^~]|~[01])*$/.test(pointer) || pointer.length > 300)) {
    throw Error('Use JSON Pointer keys, such as /id or /items/0/id, in the field assertions object.');
  }
  const supplied = draft.parameters ?? {};
  const parameters = {};
  if (draft.bearer?.trim() || operation.bearer) throw Error('Saved API checks currently use unauthenticated requests.');
  for (const parameter of operation.parameters) {
    const value = Object.hasOwn(supplied, parameter.id) ? supplied[parameter.id] : '';
    if (typeof value !== 'string' || value.length > 8000) throw Error('Invalid value for ' + parameter.name + '.');
    if (!value.trim() && parameter.required) throw Error('Enter ' + parameter.name + '.');
    if (value.trim()) {
      if (parameter.location === 'cookie' || /auth|secret|password|token|api[-_]?key/i.test(parameter.name)) {
        throw Error('Authentication values cannot be stored in a saved check.');
      }
      parameters[parameter.id] = value;
    }
  }
  const body = (draft.body ?? '').trim();
  if (body.length > 250000) throw Error('Request body exceeds the 250,000 character limit.');
  if (body || operation.body?.required) {
    if (!operation.body?.media) throw Error('The documented request body must support JSON.');
    try { JSON.parse(body); } catch { throw Error('Enter a valid JSON request body.'); }
  }
  await put(filename(root, project), [...checks, { name, operation: operation.id, parameters, body, status, fields }]);
  return name;
}

function atPointer(document, pointer) {
  let value = document;
  for (const segment of pointer.slice(1).split('/')) {
    const key = segment.replaceAll('~1', '/').replaceAll('~0', '~');
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return value;
}

export function compareAPIResponse(check, response) {
  const status = { expected: check.status, actual: response.status, passed: response.status === check.status };
  const entries = Object.entries(check.fields);
  let document;
  let error;
  if (entries.length) {
    if (response.truncated) error = 'Response exceeded the assertion size limit.';
    else {
      try { document = JSON.parse(response.text); } catch { error = 'Response was not valid JSON.'; }
    }
  }
  const fields = entries.map(([pointer, expected]) => {
    if (error) return { pointer, expected, outcome: 'Unavailable' };
    const value = atPointer(document, pointer);
    return { pointer, expected, outcome: value === undefined ? 'Missing' : isDeepStrictEqual(value, expected) ? 'Matched' : 'Mismatch' };
  });
  return { status, fields, error, passed: status.passed && !error && fields.every(field => field.outcome === 'Matched') };
}
