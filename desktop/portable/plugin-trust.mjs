import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { historyRoot, json, put } from './core.mjs';
import { containedFile, pluginCommands } from './plugins.mjs';

async function snapshot(folder) {
  const commands = await pluginCommands(folder);
  if (!commands.length) return { entries: [] };
  const entries = await Promise.all(commands.map(async command => {
    const file = await containedFile(folder, command.pluginEntry);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return { ...command, file, digest: hash.digest('hex') };
  }));
  const fingerprint = createHash('sha256').update(JSON.stringify([folder, entries])).digest('hex');
  return { entries, fingerprint };
}

async function receipt(data, project, create = false) {
  const folder = historyRoot(data, project);
  if (create) await mkdir(folder, { recursive: true });
  let resolved;
  try { resolved = await realpath(folder); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const location = path.relative(project.folder, resolved);
  if (!location || (!location.startsWith('..' + path.sep) && location !== '..' && !path.isAbsolute(location))) {
    throw Error('Store plugin trust in a harness data folder outside the project.');
  }
  const file = path.join(resolved, 'plugin-trust.json');
  const existing = await lstat(file).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (existing && !existing.isFile()) throw Error('The plugin trust record must be a regular file.');
  return file;
}

async function inspect(data, project) {
  const current = await snapshot(project.folder);
  if (!current.fingerprint) return { ...current, state: 'none' };
  const file = await receipt(data, project);
  const saved = file ? await json(file, null) : null;
  const state = saved?.fingerprint === current.fingerprint ? 'trusted' : saved ? 'changed' : 'untrusted';
  return { ...current, state };
}

export async function pluginTrustStatus(data, project) {
  try {
    const { state, fingerprint } = await inspect(data, project);
    return { state, fingerprint };
  } catch (error) {
    return { state: 'unavailable', error: error.message };
  }
}

export async function setPluginTrust(data, project, operation) {
  if (operation === 'revoke') {
    const file = await receipt(data, project);
    if (file) await rm(file, { force: true });
    return;
  }
  if (operation !== 'grant') throw Error('Choose grant or revoke for project plugin trust.');
  const { fingerprint } = await snapshot(project.folder);
  if (!fingerprint) throw Error('This project has no plugin checks.');
  if (project.pluginTrust?.fingerprint !== fingerprint) throw Error('Plugin files changed. Refresh the project and review them before granting trust.');
  const file = await receipt(data, project, true);
  await put(file, { fingerprint });
}

export async function trustedPluginFile(data, project, check) {
  const { state, entries } = await inspect(data, project);
  const entry = entries.find(item => item.id === check.id && item.pluginEntry === check.pluginEntry);
  if (state !== 'trusted' || !entry) {
    throw Error('Project plugin trust is required. Review the runner files, then use Plugin trust in Desktop or qa-harness trust grant in the CLI.');
  }
  return entry.file;
}
