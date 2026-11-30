// An ephemeral, loopback-only application for the PROFILE-01 pilot.
import { createServer } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';

const profiles = new Map();
const sessions = new Map();
const variant = process.env.PROFILE_VARIANT;
const revision = process.env.QA_PILOT_STAGING_REVISION;
const stagingKey = process.env.QA_PILOT_STAGING_TOKEN;
const port = Number(process.env.QA_PILOT_STAGING_PORT ?? 0);
if ((revision || stagingKey || port) &&
    (!/^[a-f0-9]{40}$/.test(revision ?? '') || !/^[a-f0-9]{64}$/.test(stagingKey ?? '') ||
      !Number.isInteger(port) || port < 1 || port > 65535 || variant)) {
  throw Error('Staging requires the candidate revision, fixture key, and a dedicated loopback port.');
}

function canManageFixtures(req) {
  if (!stagingKey) return true;
  const actual = req.headers['x-qa-fixture-key'] ?? '';
  return /^[a-f0-9]{64}$/.test(actual) && timingSafeEqual(Buffer.from(actual), Buffer.from(stagingKey));
}
const page = `<!doctype html><html lang="en"><title>My profile</title>
<style>
  body, input, button { font: 16px/1.5 Arial, sans-serif; }
  body { margin: 32px; color: #20242a; }
  dialog { width: 320px; padding: 24px; border: 1px solid #596775; border-radius: 6px; }
  dialog h2 { margin: 0 0 16px; }
  input { display: block; width: 100%; box-sizing: border-box; margin: 4px 0 16px; }
  button { padding: 3px 12px; }
  ${variant === 'shifted-actions' ? '.actions { padding-left: 48px; }' : ''}
</style>
<main><h1>My profile</h1><p>Display name <strong id="current"></strong></p>
<button id="edit" disabled>Edit profile</button><p role="status"></p>
<dialog aria-labelledby="title"><h2 id="title">Edit profile</h2><form>
<label ${variant === 'unlabelled-name' ? '' : 'for="name"'}>Display name</label>
<input id="name" name="displayName" required maxlength="40" autofocus>
<div class="actions"><button>Save</button> <button type="button" id="cancel">Cancel</button></div>
</form></dialog></main>
<script type="module">
const form = document.querySelector('form');
const dialog = document.querySelector('dialog');
const edit = document.querySelector('#edit');
const current = document.querySelector('#current');
const field = form.elements.displayName;
const status = document.querySelector('[role=status]');
const profile = await fetch('/api/profile');
if (profile.ok) {
  current.textContent = (await profile.json()).name;
  edit.disabled = false;
}
edit.onclick = () => {
  field.value = current.textContent;
  status.textContent = '';
  dialog.showModal();
};
document.querySelector('#cancel').onclick = () => dialog.close();
${variant === 'lost-focus' ? "dialog.addEventListener('cancel', event => { event.preventDefault(); dialog.close(); edit.blur(); });" : ''}
form.addEventListener('submit', async event => {
  event.preventDefault();
  const response = await fetch('/api/profile', {method:'PUT', body:JSON.stringify({name:field.value})});
  if (response.ok) {
    current.textContent = field.value;
    dialog.close();
  }
  status.textContent = response.ok ? 'Saved' : 'Save failed';
});
</script></html>`;

const server = createServer(async (req, res) => {
  function json(code, body) {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  }
  const route = req.method + ' ' + req.url;
  if (revision && route === 'GET /release-revision') return json(200, {revision});
  if (route === 'POST /seed') {
    if (!canManageFixtures(req)) return json(403, {});
    const id = randomUUID();
    profiles.set(id, 'Before');
    return json(201, { id });
  }
  if (req.method === 'DELETE' && req.url.startsWith('/seed/')) {
    if (!canManageFixtures(req)) return json(403, {});
    const id = req.url.slice(6);
    profiles.delete(id);
    for (const [session, owner] of sessions) if (owner === id) sessions.delete(session);
    return json(200, {});
  }
  if (route === 'GET /') {
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    return res.end(page);
  }
  let body = {};
  if (req.method === 'POST' || req.method === 'PUT') {
    try {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 4096) return json(413, {});
      }
      body = JSON.parse(raw) ?? {};
    } catch { return json(400, {}); }
  }
  if (route === 'POST /session' && profiles.has(body.id)) {
    const token = randomUUID();
    sessions.set(token, body.id);
    res.setHeader('Set-Cookie', 'session=' + token + '; HttpOnly; SameSite=Strict; Path=/');
    return json(200, {});
  }
  const id = sessions.get(req.headers.cookie?.match(/(?:^|;\s*)session=([^;]+)/)?.[1]);
  if (!id) return json(401, {});
  if (route === 'GET /api/profile') {
    if (variant === 'perf-slow') await new Promise(resolve => setTimeout(resolve, 650));
    return json(200, { name: variant === 'perf-wrong-payload' ? 'Unexpected' : profiles.get(id) });
  }
  if (route === 'PUT /api/profile') {
    if (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 40) return json(422, {});
    if (process.env.PROFILE_VARIANT !== 'dropped-write') profiles.set(id, body.name);
    return json(200, {});
  }
  json(404, {});
});
process.on('disconnect', () => process.exit());
server.listen(port, '127.0.0.1', () => process.send?.({ url: 'http://127.0.0.1:' + server.address().port }));
