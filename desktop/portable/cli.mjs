#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { createRunner } from './runner.mjs';
import { history, historyRoot, invocation, json, reportDate, setTargetProfile } from './core.mjs';
import { discoverOpenAPI } from './openapi.mjs';
import { writeReport } from './reports.mjs';
import { setPluginTrust } from './plugin-trust.mjs';

const directory = path.dirname(fileURLToPath(import.meta.url));
const dataName = 'qa-harness-desktop';
const defaultData = process.platform === 'darwin' ? path.join(homedir(), 'Library', 'Application Support', dataName)
  : process.platform === 'win32' ? path.join(process.env.APPDATA ?? path.join(homedir(), 'AppData', 'Roaming'), dataName)
  : path.join(process.env.XDG_CONFIG_HOME ?? path.join(homedir(), '.config'), dataName);

function usage(mark) {
  return `${mark}  QA HARNESS
     Local QA workspace

  qa-harness checks                  List commands in the project
  qa-harness pick                    Choose a check interactively
  qa-harness run /product-details    Run an existing check
  qa-harness ask "Check the home page"  Select existing checks using OpenAI
  qa-harness history                 List recent runs
  qa-harness report [run-id] [--open] Build or open a readable report
  qa-harness handoff REF [--run] [--open] Verify release evidence, optionally run the checks
  qa-harness trust [status|grant|revoke] Manage trust for this project's plugins
  qa-harness api list                Discover operations at the active API target
  qa-harness targets                 Show saved local targets
  qa-harness targets save NAME --web URL [--api URL]
  qa-harness targets use NAME        Select a profile
  qa-harness targets default         Restore repository defaults

  --project DIR   Project folder, defaults to the current directory
  --data DIR      App data folder, defaults to the shared desktop profile
  --json          Machine-readable output
  --verbose       Include runner logs
  --logo          Show the terminal mark and the bundled PNG location
`;
}

function openReport(file) {
  const command = process.platform === 'darwin' ? ['open', file]
    : process.platform === 'win32' ? ['explorer.exe', file]
    : ['xdg-open', file];
  return new Promise((resolve, reject) => {
    const child = spawn(command[0], command.slice(1), { detached: true, stdio: 'ignore', windowsHide: true });
    const failed = () => Error('Could not open a browser. Open the HTML report using the path above.');
    child.once('error', () => reject(failed()));
    if (process.platform === 'win32') {
      // Explorer hands the file to its registered app and can return 1 even on success.
      child.once('spawn', () => { child.unref(); resolve(); });
      return;
    }
    const timer = setTimeout(() => { child.unref(); resolve(); }, 1000);
    child.once('exit', code => { clearTimeout(timer); code === 0 ? resolve() : reject(failed()); });
    child.once('error', () => clearTimeout(timer));
  });
}

async function route(prompt, project) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw Error('Set OPENAI_API_KEY to use plain-language requests in the CLI.');
  const options = project.commands.filter(item => !item.instructions && item.id !== 'api-explorer');
  const instructions = 'Select existing checks by exact ID, one per line. If a check is missing or ambiguous return unsupported.\n' +
    options.map(item => item.id + ' = ' + item.detail).join('\n');
  const response = await fetch('https://api.openai.com/v1/responses', {
    method:'POST', signal: AbortSignal.timeout(45000),
    headers:{ Authorization:'Bearer ' + key, 'Content-Type':'application/json' },
    body: JSON.stringify({ model:'gpt-4.1-mini', store:false, input:prompt, instructions }),
  });
  if (!response.ok) throw Error('OpenAI returned HTTP ' + response.status + '.');
  const reply = await response.json();
  const text = (reply.output ?? []).flatMap(item => item.content ?? [])
    .filter(item => item.type === 'output_text').map(item => item.text).join('').trim();
  const ids = text.split(/\r?\n/).map(id=>id.trim());
  if (new Set(ids).size !== ids.length || ids.some(id => !options.some(item => item.id === id))) {
    throw Error('No existing check matches. Use the desktop app to draft a new test for review.');
  }
  return ids;
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    project:{type:'string'}, data:{type:'string'}, web:{type:'string'}, api:{type:'string'},
    json:{type:'boolean'}, open:{type:'boolean'}, run:{type:'boolean'}, verbose:{type:'boolean'}, logo:{type:'boolean'},
    help:{type:'boolean',short:'h'}, version:{type:'boolean'},
  } });
  const [command, ...args] = positionals;
  const color = process.stdout.isTTY && !process.env.NO_COLOR && !values.json;
  const accent = text => color ? '\x1b[38;2;193;239;142m' + text + '\x1b[0m' : text;
  const mark = accent('[✓]');
  const print = (structured, human) => console.log(values.json ? JSON.stringify(structured,null,2) : human);
  if (values.version) {
    const { version } = await json(path.join(directory, 'package.json'), {});
    print({version}, version);
    return;
  }
  if (values.logo) {
    const image = path.join(directory,'ui/brand/qa-harness.png');
    print({mark:'[✓]', image}, mark + '  QA HARNESS\n     ' + image);
    return;
  }
  if (values.help || !command || command === 'help') { console.log(usage(mark)); return; }

  const data = path.resolve(values.data ?? defaultData);
  const settings = await json(path.join(data, 'settings.json'), {});
  const resources = path.join(directory, await json(path.join(directory, 'package.json'), {}).then(pkg => pkg.name === 'qa-harness' ? 'runtime' : 'staged'));
  const runner = createRunner({ resources, data, settings });
  const folder = path.resolve(values.project ?? process.cwd());
  let project = await runner.openProject(folder);

  async function run(ids, options) {
    const results = [];
    for (const id of ids) {
      const outcome = await runner.execute(project, id, options);
      const report = await writeReport(path.join(historyRoot(data,project), outcome.entry.id), outcome.entry, project);
      results.push({ ...outcome, report });
    }
    print(results, results.map(({entry,log,report}) =>
      mark + '  ' + entry.outcome + '  ' + entry.title + '\n     ' + report + (values.verbose ? '\n' + log : '')).join('\n'));
    process.exitCode = results.some(({entry}) => ['Incomplete','Run error'].includes(entry.outcome)) ? 2
      : results.some(({entry}) => entry.outcome === 'Failed') ? 1 : 0;
  }

  if (command === 'trust') {
    const operation = args[0] ?? 'status';
    if (args.length > 1 || !['status','grant','revoke'].includes(operation)) throw Error('Use trust status, trust grant, or trust revoke.');
    if (operation !== 'status') {
      await setPluginTrust(data, project, operation);
      project = await runner.openProject(folder);
    }
    const { state, error } = project.pluginTrust;
    print({project: project.folder, state, error}, mark + '  Plugin trust · ' + state + '\n     ' + project.folder + (error ? '\n     ' + error : ''));
  } else if (command === 'checks') {
    print(project.commands, mark + '  ' + project.name + ' · ' + (project.targets.selected?.name ?? 'Repository defaults') + '\n\n' +
      project.commands.map(item => '  ' + accent('/' + item.name) + '  ' + item.detail.split('\n')[0]).join('\n'));
  } else if (command === 'run' || command === 'pick') {
    let value = args.join(' ');
    if (command === 'pick') {
      if (!process.stdin.isTTY || values.json) throw Error('Use run /command for non-interactive execution.');
      const choices = project.commands.filter(item => !item.instructions && item.id !== 'api-explorer');
      console.log(mark + '  ' + project.name + '\n' + choices.map((item,index)=>'  ' + (index+1) + '  /' + item.name + '  ' + item.detail).join('\n'));
      const reader = createInterface({input:process.stdin,output:process.stdout});
      try {
        const answer = (await reader.question('\nChoose a command by number: ')).trim();
        if (!answer) return;
        const item = choices[Number(answer) - 1];
        if (!item || !/^\d+$/.test(answer)) throw Error('Enter one of the listed numbers.');
        value = '/' + item.name;
      } finally { reader.close(); }
    }
    const selected = invocation(value.startsWith('/') ? value : '/' + value, project.commands);
    if (selected.action === 'api-explorer') throw Error('Use api list to inspect the active OpenAPI catalog.');
    if (selected.action) await run([selected.action], { argument: selected.argument });
    else await run(await route(selected.prompt, project));
  } else if (command === 'ask') {
    if (!args.length) throw Error('Enter a plain-language request.');
    await run(await route(args.join(' '), project));
  } else if (command === 'history') {
    const rows = (await history(data,project)).slice(0,25);
    print(rows, mark + '  Run history · ' + project.name + '\n' + (rows.length ? rows.map(entry =>
      '  ' + entry.id + '  ' + entry.outcome + '  ' + entry.title + '  ' + reportDate(entry)).join('\n') : '  No runs recorded.'));
  } else if (command === 'report') {
    const rows = await history(data,project);
    const matching = args[0] ? rows.filter(run => run.id.startsWith(args[0])) : rows.slice(0,1);
    if (matching.length !== 1) throw Error(matching.length ? 'Use a longer run ID.' : 'No matching run.');
    const entry = matching[0];
    const report = await writeReport(path.join(historyRoot(data,project),entry.id),entry,project);
    print({entry,report}, mark + '  ' + entry.outcome + '  ' + entry.title + '\n     ' + report);
    if (values.open) await openReport(report);
  } else if (command === 'handoff') {
    if (args.length !== 1) throw Error('Use qa-harness handoff REF [--run] [--open].');
    const handoff = await runner.handoff(project, args[0], values.run);
    print(handoff, mark + '  Release ' + handoff.status.toLowerCase() + ' · ' + handoff.candidate + '\n' +
      handoff.checks.map(check => '  ' + check.status + ' · ' + check.name + ' · ' + check.detail).join('\n') + '\n     ' + handoff.report);
    if (values.open) await openReport(handoff.report);
    process.exitCode = handoff.status === 'Ready' ? 0 : 1;
  } else if (command === 'targets') {
    const [operation,name] = args;
    if (operation === 'save' && name && values.web) await setTargetProfile(data,project,{name,web:values.web,api:values.api ?? ''});
    else if (operation === 'use' && name) await setTargetProfile(data,project,{activate:name});
    else if (operation === 'default') await setTargetProfile(data,project,{activate:''});
    else if (operation) throw Error('Use targets, targets save NAME --web URL, targets use NAME, or targets default.');
    if (operation) project = await runner.openProject(folder);
    print(project.targets, mark + '  Active · ' + (project.targets.active ?? 'Repository defaults') + '\n' +
      project.targets.profiles.map(profile => '  ' + profile.name + '  ' + profile.web + (profile.api ? '  ' + profile.api : '')).join('\n'));
  } else if (command === 'api' && args[0] === 'list') {
    if (!project.targets.selected?.api) throw Error('Select a profile with an API URL.');
    const catalog = await discoverOpenAPI(project.targets.selected.api);
    print(catalog, mark + '  ' + catalog.title + ' · ' + catalog.target + '\n' +
      catalog.operations.map(operation => '  ' + accent(operation.id) + '  ' + operation.summary).join('\n'));
  } else {
    throw Error('Unknown command. Use qa-harness --help.');
  }
}
main().catch(error => {
  if (process.argv.includes('--json')) console.error(JSON.stringify({error:error.message}));
  else console.error('[!]  ' + error.message);
  process.exitCode = 2;
});
