import { loopbackURL } from './core.mjs';

const methods = ['get','head','options','post','put','patch','delete'];
const limit = 2 * 1024 * 1024;

export async function readBounded(response, max) {
  if (!response.body) return { text: '', truncated: false };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return { text: text + decoder.decode(), truncated: false };
      const remaining = max - bytes;
      text += decoder.decode(value.subarray(0, remaining), { stream: true });
      bytes += value.length;
      if (bytes > max) {
        await reader.cancel();
        return { text: text + decoder.decode(), truncated: true };
      }
    }
  } finally { reader.releaseLock(); }
}

function resolve(document, item, depth = 0) {
  if (!item?.$ref) return item;
  if (depth >= 6 || !item.$ref.startsWith('#/')) return undefined;
  const tokens = item.$ref.slice(2).split('/').map(token => token.replaceAll('~1','/').replaceAll('~0','~'));
  const value = tokens.reduce((entry, token) => entry && Object.hasOwn(entry, token) ? entry[token] : undefined, document);
  return resolve(document, value, depth + 1);
}

export function listOperations(document) {
  if (!/^3\./.test(document?.openapi ?? '') || !document.paths || typeof document.paths !== 'object') {
    throw Error('Expected an OpenAPI 3 JSON document.');
  }
  const operations = [];
  for (const [route, pathItem] of Object.entries(document.paths)) {
    // Requests always use the selected origin and a documented path.
    if (!route.startsWith('/') || route.startsWith('//') || /[?#\\%\s]/.test(route) ||
        route.split('/').some(segment => segment === '.' || segment === '..')) continue;
    const item = resolve(document, pathItem);
    for (const method of methods) {
      const spec = item?.[method];
      if (!spec) continue;
      const parameters = new Map();
      const declared = [...(item.parameters ?? []), ...(spec.parameters ?? [])];
      for (const candidate of declared) {
        const param = resolve(document, candidate);
        if (!param?.name || !['path','query','header','cookie'].includes(param.in)) continue;
        if (param.in === 'header' && /^(accept|content-type|authorization|cookie|host|content-length|connection|transfer-encoding)$/i.test(param.name)) continue;
        const schema = resolve(document, param.schema);
        const id = param.in + ':' + param.name;
        parameters.set(id, { id, name: param.name, location: param.in, required: param.in === 'path' || param.required === true,
          description: param.description, choices: schema?.enum?.filter(value => ['string','number','boolean'].includes(typeof value)) });
      }
      for (const [, name] of route.matchAll(/\{([^{}]+)\}/g)) {
        const id = 'path:' + name;
        if (!parameters.has(id)) parameters.set(id, { id, name, location: 'path', required: true });
      }
      const request = resolve(document, spec.requestBody);
      const content = request?.content ?? {};
      const media = Object.keys(content).find(key => /^application\/(?:json|[\w.+-]+\+json)$/i.test(key));
      const schema = resolve(document, content[media]?.schema);
      const security = spec.security ?? document.security ?? [];
      operations.push({
        id: method.toUpperCase() + ' ' + route, method: method.toUpperCase(), route,
        summary: spec.summary ?? spec.operationId ?? '', tags: spec.tags ?? [],
        parameters: [...parameters.values()],
        responses: Object.entries(spec.responses ?? {}).map(([status, value]) => ({ status, description: resolve(document, value)?.description ?? '' })),
        bearer: security.some(entry => Object.keys(entry).some(name => document.components?.securitySchemes?.[name]?.scheme === 'bearer')),
        body: request ? { required: request.required === true, media, requiredFields: schema?.required ?? [] } : null,
      });
    }
  }
  return operations;
}

export async function discoverOpenAPI(origin, fetcher = fetch) {
  const target = loopbackURL(origin);
  const candidates = ['/docs/json','/openapi.json','/swagger.json','/v3/api-docs','/swagger/v1/swagger.json'];
  for (const route of candidates) {
    let response;
    try {
      response = await fetcher(target + route, {
        redirect: 'manual', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(1800),
      });
    } catch (error) {
      if (route === candidates[0]) throw Error('Could not reach the saved API at ' + target, { cause: error });
      continue;
    }
    if (!response.ok || !response.headers.get('content-type')?.includes('json')) {
      await response.body?.cancel();
      continue;
    }
    const { text, truncated } = await readBounded(response, limit);
    if (truncated) throw Error('The OpenAPI document exceeds 2 MiB.');
    let document;
    try { document = JSON.parse(text); } catch { continue; }
    if (!/^3\./.test(document?.openapi ?? '')) continue;
    return { target, source: target + route, title: document.info?.title ?? 'OpenAPI', operations: listOperations(document) };
  }
  throw Error('No OpenAPI 3 JSON document was found at the saved API’s standard documentation paths.');
}

export async function sendOperation(target, operation, inputs, fetcher = fetch) {
  const origin = loopbackURL(target);
  const { parameters = {}, body = '', bearer = '' } = inputs;
  const headers = new Headers({ Accept: '*/*' });
  const query = new URLSearchParams();
  const segments = new Map();
  const cookies = [];
  for (const param of operation.parameters) {
    const value = Object.hasOwn(parameters, param.id) ? parameters[param.id] : '';
    if (typeof value !== 'string' || value.length > 8000) throw Error('Invalid value for ' + param.name);
    if (!value.trim()) {
      if (param.required) throw Error('Enter ' + param.name + '.');
      continue;
    }
    if (param.location === 'path') {
      if (value === '.' || value === '..') throw Error('Enter a path value for ' + param.name + '.');
      segments.set(param.name, encodeURIComponent(value));
    } else if (param.location === 'query') query.append(param.name, value);
    else if (param.location === 'header') headers.set(param.name, value);
    else cookies.push(encodeURIComponent(param.name) + '=' + encodeURIComponent(value));
  }
  if (cookies.length) headers.set('Cookie', cookies.join('; '));
  if (bearer.trim()) headers.set('Authorization', 'Bearer ' + bearer.trim());
  const route = operation.route.replace(/\{([^{}]+)\}/g, (_, name) => segments.get(name));
  const url = new URL(route, origin);
  if (url.origin !== origin) throw Error('The operation must use the saved API target.');
  url.search = query.toString();
  const init = { method: operation.method, headers, redirect: 'manual', signal: AbortSignal.timeout(12000) };
  if (body.trim()) {
    if (!operation.body?.media) throw Error('The documented request body must support JSON.');
    if (body.length > 250000) throw Error('Request body exceeds the 250,000 character limit.');
    try { JSON.parse(body); } catch { throw Error('Enter a valid JSON request body.'); }
    headers.set('Content-Type', operation.body.media);
    init.body = body;
  } else if (operation.body?.required) throw Error('Enter the required JSON request body.');
  const start = performance.now();
  const response = await fetcher(url, init);
  const content = await readBounded(response, 96 * 1024);
  return {
    status: response.status, ok: response.ok, elapsedMs: Math.round(performance.now() - start),
    contentType: response.headers.get('content-type'), ...content,
  };
}
