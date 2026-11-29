import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

export const pluginManifest = '.qa-harness-plugins.json';
const namePattern = /^[a-z][a-z0-9-]{0,39}$/;
const resultLimit = 128 * 1024;

const relativeFile = value => typeof value === 'string' && value.length <= 300 &&
  value.split('/').every(part => part && part !== '.' && part !== '..' && !/[\\:\x00-\x1f]/.test(part));
const shortText = (value, limit) => typeof value === 'string' && value.trim() && value.length <= limit;

export async function containedFile(folder, file) {
  if (!relativeFile(file)) throw Error('Use a relative file path inside the folder.');
  const candidate = await realpath(path.join(folder, file));
  const relative = path.relative(await realpath(folder), candidate);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative) ||
      !(await stat(candidate)).isFile()) throw Error('The file must stay inside the folder.');
  return candidate;
}

export async function pluginCommands(folder) {
  const file = path.join(folder, pluginManifest);
  let manifest;
  try { manifest = JSON.parse(await readFile(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return [];
    throw Error('Could not read ' + pluginManifest + ' · ' + error.message);
  }
  if (manifest?.version !== 1 || !Array.isArray(manifest.checks)) {
    throw Error(pluginManifest + ' requires version 1 and a checks array.');
  }
  const names = new Set();
  return manifest.checks.map(check => {
    if (typeof check?.name !== 'string' || !namePattern.test(check.name) || names.has(check.name) ||
        !shortText(check.description, 200) || !relativeFile(check.entry) || !/\.(?:mjs|cjs|js)$/.test(check.entry)) {
      throw Error('Invalid or duplicate plugin check in ' + pluginManifest + ' · ' + (check?.name ?? '(unnamed)'));
    }
    names.add(check.name);
    return { id: 'plugin.' + check.name, name: 'plugin:' + check.name, detail: check.description.trim(), pluginEntry: check.entry };
  });
}

export async function pluginReport(folder) {
  const file = path.join(folder, 'plugin-result.json');
  let info;
  try { info = await lstat(file); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  if (!info.isFile() || info.size > resultLimit) throw Error('plugin-result.json must be a regular file of at most 128 KiB.');
  let result;
  try { result = JSON.parse(await readFile(file, 'utf8')); }
  catch { throw Error('plugin-result.json must contain valid JSON.'); }
  const { summary, findings = [], metrics = {}, artifacts = [] } = result ?? {};
  if (!result || typeof result !== 'object' || Array.isArray(result) ||
      (summary !== undefined && !shortText(summary, 2000)) ||
      !Array.isArray(findings) || findings.length > 100 || findings.some(item => !shortText(item, 2000)) ||
      !metrics || typeof metrics !== 'object' || Array.isArray(metrics) || Object.keys(metrics).length > 50 ||
      Object.entries(metrics).some(([key, value]) => !shortText(key, 100) || !(Number.isFinite(value) || shortText(value, 200))) ||
      !Array.isArray(artifacts) || artifacts.length > 50 || artifacts.some(item => !relativeFile(item?.path) || !shortText(item?.label, 120))) {
    throw Error('plugin-result.json has invalid summary, findings, metrics, or artifacts.');
  }
  for (const artifact of artifacts) {
    try { await containedFile(folder, artifact.path); }
    catch { throw Error('Plugin artifact must be a file inside the run folder · ' + artifact.path); }
  }
  return { summary, findings, metrics, artifacts: artifacts.map(({path, label}) => ({path, label})) };
}
