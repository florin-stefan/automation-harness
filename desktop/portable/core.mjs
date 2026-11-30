import path from 'node:path';
import { access, readFile, realpath, readdir, writeFile, mkdir, rename } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { pluginCommands } from './plugins.mjs';

export async function exists(file) { try { await access(file); return true; } catch { return false; } }
export async function json(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}
export async function put(file, data) {
  await mkdir(path.dirname(file), { recursive: true });
  const pending = file + '.' + randomUUID();
  await writeFile(pending, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  await rename(pending, file);
}
export const commandFile = '.qa-harness-commands.json';
const commandName = /^[a-z][a-z0-9-]{0,39}$/;
export const authored = /^qa-authored-[a-z0-9-]+\.spec\.(?:ts|cjs)$/;
const builtIn = (id, name, detail) => ({ id, name, detail });

export async function discover(folder, tools = {}) {
  folder = await realpath(folder);
  const names = await readdir(folder);
  const manifest = await json(path.join(folder, 'package.json'), {});
  const scripts = manifest.scripts ?? {};
  const config = ['ts','js','mts','mjs','cts','cjs'].map(ext => 'playwright.config.' + ext)
    .find(file => names.includes(file));
  const start = ['dev','start','serve'].find(key => scripts[key]);
  const manager = manifest.packageManager?.split('@')[0] ??
    (names.includes('pnpm-lock.yaml') ? 'pnpm' : names.includes('yarn.lock') ? 'yarn' :
      names.some(file => ['bun.lock','bun.lockb'].includes(file)) ? 'bun' : 'npm');
  if (!['npm','pnpm','yarn','bun'].includes(manager)) throw Error('Unsupported package manager.');
  const harness = await exists(path.join(folder, 'qa/scripts/qa.mjs'));
  const staticSite = names.includes('index.html');
  const commands = [];
  if (harness) {
    commands.push(...[
      ['pr','test','Run the profile harness'], ['smoke','smoke','Functional smoke'],
      ['api','api','API contracts'], ['ui','ui','Browser journey'],
      ['a11y','accessibility','Accessibility and keyboard'], ['visual','visual','Visual comparison'],
    ].map(args => builtIn(...args)));
  } else {
    if (start || staticSite || tools.target?.web) commands.push(builtIn('page','page','Check the home page'), builtIn('a11y','accessibility','Run axe on the home page'));
    if ((start || tools.target?.web) && tools.k6) commands.push(builtIn('k6-smoke','performance','Send five GET requests using k6'));
    if (tools.target?.api) commands.push(builtIn('api-health','api-health','Check the running API’s /health endpoint'),
      builtIn('api-explorer','api','Discover OpenAPI and choose a request to run'));
    if (config) {
      commands.push(builtIn('playwright','playwright','Run the repository Playwright suite'));
      if (tools.zap) commands.push(builtIn('zap-passive','security','Observe local HTTP through ZAP Safe Mode'));
      if (tools.zap && names.includes('.qa-harness-zap.json')) {
        commands.push(builtIn('zap-staging','security-staging','Verify signed-in staging routes through ZAP Safe Mode'));
      }
    }
    for (const key of Object.keys(scripts).sort()) {
      if (/^(?:test|lint|check)(?::[a-z0-9_-]+)*$|^(?:typecheck|type-check|e2e)$/i.test(key) &&
          !/(?:^|:)(?:watch|fix|update|interactive)(?:$|:)/i.test(key) && !scripts[key].includes('no test specified')) {
        commands.push(builtIn('script.' + key, key, manager + ' run ' + key));
      }
    }
  }
  for (const file of names.filter(name => authored.test(name))) {
    commands.push(builtIn(file, 'saved:' + file.slice(12).split('.spec.')[0], 'Run ' + file));
  }
  commands.push(...await pluginCommands(folder));
  if (!harness && !staticSite && !start && !config && !commands.length) throw Error('Open a web app or its package folder.');
  const shared = await json(path.join(folder, commandFile), []);
  if (!Array.isArray(shared)) throw Error(commandFile + ' must contain an array.');
  const seen = new Set(commands.map(command => command.name.toLowerCase()));
  for (const item of shared) {
    if (typeof item.name !== 'string' || !commandName.test(item.name) || typeof item.instructions !== 'string' ||
      !item.instructions.trim() || typeof item.id !== 'string') throw Error('Invalid entry in ' + commandFile);
    if (seen.has(item.name)) continue;
    seen.add(item.name);
    commands.push({ id: item.id, name: item.name, detail: item.instructions, instructions: item.instructions });
  }
  return { folder, name: path.basename(folder), start, startBody: scripts[start] ?? '', manager, config, staticSite, harness, commands };
}

export function invocation(value, commands) {
  const match = /^\/([^\s]+)(?:\s+(.*))?$/s.exec(value.trim());
  if (!match) throw Error('Choose a slash command.');
  const command = commands.find(item => item.name.toLowerCase() === match[1].toLowerCase());
  if (!command) throw Error('Unknown command /' + match[1]);
  const argument = (match[2] ?? '').trim();
  if (!command.instructions) {
    if (command.pluginEntry) return { action: command.id, argument };
    if (argument) throw Error('This command takes no arguments.');
    return { action: command.id };
  }
  const placeholder = '{{args}}';
  if (command.instructions.includes(placeholder)) {
    if (!argument) throw Error('Add an argument after /' + command.name + '.');
    return { prompt: command.instructions.replaceAll(placeholder, () => argument) };
  }
  return { prompt: command.instructions + (argument ? '\n\nCommand argument: ' + argument : '') };
}

export async function saveCommand(project, draft) {
  const name = draft.name.trim().toLowerCase().replace(/^\//, '');
  const instructions = draft.instructions.trim();
  if (!commandName.test(name) || !instructions) throw Error('Enter a command name and instructions.');
  if (project.commands.some(command => !command.instructions && command.name.toLowerCase() === name)) {
    throw Error('/' + name + ' is reserved by an existing check.');
  }
  const file = path.join(project.folder, commandFile);
  const commands = await json(file, []);
  if (commands.some(command => command.name === name && command.id !== draft.id)) throw Error('/' + name + ' already exists.');
  await put(file, [...commands.filter(command => command.id !== draft.id),
    { id: draft.id || randomUUID(), instructions, name }].sort((a,b) => a.name.localeCompare(b.name)));
}

export function historyRoot(root, project) {
  const key = createHash('sha256').update(project.folder).digest('hex');
  return path.join(root, 'History', key);
}

export async function history(root, project) {
  const folder = historyRoot(root, project);
  if (!await exists(folder)) return [];
  const rows = await Promise.all((await readdir(folder)).filter(name => /^[a-f0-9-]{36}$/i.test(name))
    .map(async name => {
      const dir = path.join(folder, name);
      const entry = await json(path.join(dir, 'run.json'), null);
      if (!entry || entry.id.toLowerCase() !== name.toLowerCase()) return null;
      return entry;
    }));
  return rows.filter(Boolean).sort((a,b) => timestamp(b) - timestamp(a));
}
function timestamp(entry) {
  return typeof entry.startedAt === 'number' ? (entry.startedAt + 978307200) * 1000 : Date.parse(entry.startedAt);
}
export function reportDate(entry) { return new Date(timestamp(entry)).toLocaleString(); }

const localRoute = /^\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]*$/i;

// Provide UI affordances and existing test names without sending config files or storage states.
export async function evidence(root) {
  const fragments = [];
  const fixtures = new Set();
  const ignore = new Set(['node_modules','dist','build','coverage','artifacts','test-results','vendor']);
  async function scan(folder, depth) {
    if (depth > 5) return;
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (fragments.length >= 24 || entry.name.startsWith('.') || ignore.has(entry.name)) continue;
      const file = path.join(folder, entry.name);
      if (entry.isDirectory()) await scan(file, depth + 1);
      else if (entry.isFile() && /\.(html|jsx?|tsx?|vue|svelte)$/.test(entry.name)) {
        const text = (await readFile(file,'utf8')).slice(0, 200000);
        if (/\.(spec|test)\.[cm]?[jt]s$/.test(entry.name) && fixtures.size < 12) {
          const imported = /import\s*\{[^}\n]*\btest\b[^}\n]*\}\s*from\s*['"](\.{1,2}\/[a-z0-9_./-]+)['"]/i.exec(text)?.[1];
          if (imported) {
            const target = path.resolve(folder, imported);
            const relative = path.relative(root, target).split(path.sep).join('/');
            if (/^[a-z0-9_][a-z0-9_./-]*$/i.test(relative) && !relative.split('/').includes('..') &&
                (await Promise.all(['','.ts','.js','/index.ts'].map(ext => exists(target + ext)))).some(Boolean)) fixtures.add(relative);
          }
        }
        const labels = [...text.matchAll(/<(?:h[1-6]|button|label|a)\b[^>\n]{0,150}>([^<\n]{1,90})|(?:test|it)\(\s*['"]([^'"\n]{1,120})/g)]
          .map(match => match[1] ?? match[2]).filter(value => !/secret|password|token|authorization/i.test(value));
        const routes = [...text.matchAll(/\b(?:href|to|path)\s*(?:=|:)\s*(['"])([^'"\n]{1,150})\1/g)]
          .map(match => match[2]).filter(route => localRoute.test(route));
        if (labels.length || routes.length) fragments.push({ file: path.relative(root,file),
          labels: [...new Set(labels)].slice(0,12), routes: [...new Set(routes)].slice(0,8) });
      }
    }
  }
  await scan(root, 0);
  return { fragments, fixtures: [...fixtures] };
}

// The provider returns a recipe. Only the supported Playwright expressions are rendered.
export function renderRecipe(recipe, config, fixtures = []) {
  if (typeof recipe.title !== 'string' || !recipe.title.trim() || !Array.isArray(recipe.steps) ||
      recipe.steps.length < 1 || recipe.steps.length > 18) throw Error('The proposal is missing a test title or steps.');
  const locators = { text: 'getByText', label: 'getByLabel', testId: 'getByTestId' };
  const assertions = { visible: 'toBeVisible', hidden: 'toBeHidden', text: 'toHaveText', value: 'toHaveValue', focused: 'toBeFocused' };
  const literal = value => {
    if (typeof value !== 'string' || value.length > 300) throw Error('The proposal contains an invalid string.');
    return JSON.stringify(value);
  };
  if (!Object.hasOwn(assertions, recipe.steps.at(-1).op)) throw Error('The test needs a final assertion.');
  const lines = [];
  for (const step of recipe.steps) {
    if (step.op === 'goto' && localRoute.test(step.value)) lines.push('page.goto(' + literal(step.value) + ')');
    else if (step.op === 'reload') lines.push('page.reload()');
    else if (step.op === 'key' && ['Tab','Shift+Tab','Escape','Enter','Space','ArrowUp','ArrowDown'].includes(step.value)) {
      lines.push('page.keyboard.press(' + literal(step.value) + ')');
    } else {
      let locator;
      if (step.by === 'role') locator = 'page.getByRole(' + literal(step.role) + ', { name: ' + literal(step.name) + ', exact: true })';
      else if (Object.hasOwn(locators, step.by)) locator = 'page.' + locators[step.by] + '(' + literal(step.name) + ')';
      else throw Error('Unsupported locator.');
      if (step.op === 'click') lines.push(locator + '.click()');
      else if (step.op === 'fill') lines.push(locator + '.fill(' + literal(step.value) + ')');
      else if (Object.hasOwn(assertions, step.op)) {
        lines.push('expect(' + locator + ').' + assertions[step.op] + '(' + (['text','value'].includes(step.op) ? literal(step.value) : '') + ')');
      } else throw Error('Unsupported action.');
    }
  }
  if (recipe.fixture && (!config || !fixtures.includes(recipe.fixture))) throw Error('The requested fixture was not found.');
  if (recipe.steps[0].op !== 'goto' && !recipe.fixture) lines.unshift("page.goto('/')");
  const header = recipe.fixture
    ? "import { expect } from '@playwright/test';\nimport { test } from " + literal('./' + recipe.fixture) + ';'
    : config ? "import { test, expect } from '@playwright/test';" : "const { test, expect } = require('@playwright/test');";
  return header + '\n\ntest(' + literal(recipe.title) + ', async ({ page }) => {\n' +
    lines.map(line => '  await ' + line + ';').join('\n') + '\n});\n';
}

export function loopbackURL(value) {
  let parsed;
  try { parsed = new URL(value.trim()); } catch { throw Error('Enter a full local HTTP URL.'); }
  if (parsed.protocol !== 'http:' || !['127.0.0.1','localhost','[::1]'].includes(parsed.hostname) ||
      parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw Error('Use a local HTTP origin, such as http://127.0.0.1:5173.');
  }
  return parsed.origin;
}

export async function targetProfiles(root, project) {
  const saved = await json(path.join(historyRoot(root, project), 'targets.json'), { active: null, profiles: [] });
  return { ...saved, selected: saved.profiles.find(profile => profile.name === saved.active) };
}

export async function setTargetProfile(root, project, update) {
  const { profiles } = await targetProfiles(root, project);
  let active;
  if (Object.hasOwn(update, 'activate')) {
    active = update.activate || null;
    if (active && !profiles.some(profile => profile.name === active)) throw Error('Target profile not found.');
  } else {
    const name = update.name.trim();
    if (!name || name.length > 70) throw Error('Enter a profile name of up to 70 characters.');
    const web = loopbackURL(update.web);
    const api = update.api.trim() ? loopbackURL(update.api) : null;
    const existing = profiles.findIndex(profile => profile.name === name);
    const profile = { name, web, api };
    if (existing >= 0) profiles[existing] = profile;
    else profiles.push(profile);
    active = name;
  }
  await put(path.join(historyRoot(root, project), 'targets.json'), { active, profiles });
}
