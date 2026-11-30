import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { copyFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { authored, discover, exists, historyRoot, json, put, targetProfiles } from './core.mjs';
import { discoverOpenAPI, sendOperation } from './openapi.mjs';
import { apiCheckPrefix, compareAPIResponse, loadAPIChecks } from './api-checks.mjs';
import { pluginReport } from './plugins.mjs';
import { pluginTrustStatus, trustedPluginFile } from './plugin-trust.mjs';
import { observeRelease, releaseChecks, releasePlan, writeHandoff } from './handoff.mjs';

export function createRunner({ resources, data, settings, electron = false }) {
  const require = createRequire(path.join(resources, 'package.json'));
  const cli = require.resolve('@playwright/test/cli');
  const npmCLI = path.join(path.dirname(require.resolve('npm/package.json')), 'bin/npm-cli.js');

  function environment(extra = {}) {
    const vars = {};
    for (const key of ['PATH','Path','HOME','USERPROFILE','SYSTEMROOT','SystemRoot','WINDIR','ComSpec','TEMP','TMP','TMPDIR','APPDATA','LOCALAPPDATA','LANG','LD_LIBRARY_PATH','PLAYWRIGHT_BROWSERS_PATH']) {
      if (process.env[key]) vars[key] = process.env[key];
    }
    const paths = [vars.PATH ?? vars.Path ?? '', '/opt/homebrew/bin', '/usr/local/bin'];
    return { ...vars, PATH: paths.join(path.delimiter), CI: '1', ...(electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
      QA_NPM_CLI: npmCLI, ...extra };
  }

  function node(args, cwd, env, timeout = 0) {
    return new Promise((resolve, reject) => {
      let log = '';
      const child = spawn(process.execPath, args, { cwd, env, windowsHide: true, stdio: ['ignore','pipe','pipe'] });
      for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log = (log + chunk).slice(-48000); });
      let expired = false;
      const timer = timeout ? setTimeout(() => { expired = true; child.kill(); }, timeout) : null;
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('close', code => {
        clearTimeout(timer);
        if (expired) log += '\nThe runner exceeded its setup timeout.';
        resolve({ code: code ?? 2, log: log.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '') });
      });
    });
  }

  async function tool(name, configured) {
    if (configured) return await exists(configured) ? configured : null;
    const file = process.platform === 'win32' ? name + '.exe' : name;
    for (const folder of environment().PATH.split(path.delimiter).filter(Boolean)) {
      const candidate = path.join(folder, file);
      if (await exists(candidate)) return candidate;
    }
    return null;
  }

  async function tools() {
    return {
      k6: await tool('k6', settings.k6),
      zap: settings.zapJar && await exists(settings.zapJar) && await tool('java', settings.java),
    };
  }
  async function browsers() {
    const stamp = path.join(data, 'chromium-1.63.0.ready');
    if (await exists(stamp)) return;
    // Reuse a working browser cache before calling the installer.
    const probe = "require('playwright').chromium.launch({timeout:8000}).then(browser => browser.close()).catch(error => {console.error(error.message);process.exitCode=1})";
    const existing = await node(['-e', probe], resources, environment(), 10000);
    if (existing.code !== 0) {
      const result = await node([cli, 'install', 'chromium', '--only-shell'], resources, environment(), 120000);
      if (result.code !== 0) throw Error('Could not install Chromium.\n' + existing.log + result.log);
    }
    await writeFile(stamp, 'ready\n');
  }

  async function execute(project, action, { approvedSource, argument, release } = {}) {
    const check = project.commands.find(command => command.id === action && !command.instructions);
    if (!check) throw Error('This check is unavailable in the current project.');
    const trustedFile = check.pluginEntry ? await trustedPluginFile(data, project, check) : undefined;
    if (action.startsWith(apiCheckPrefix)) return runSavedAPICheck(project, action);
    const id = randomUUID();
    const output = path.join(historyRoot(data, project), id);
    await mkdir(output, { recursive: true });
    const startedAt = new Date().toISOString();
    const target = release ? {name: 'Release candidate', web: release.origin} : project.targets.selected;
    const verification = release ? {candidate: release.candidate, origin: release.origin, revisionPath: release.revisionPath} : null;
    let report = 'report.json';
    let result;
    try {
      const env = environment({ QA_DESKTOP_OUTPUT: output, QA_REPORTS: '1' });
      if (release) {
        verification.before = await observeRelease(project.folder, release);
        if (verification.before.issue) throw Error(verification.before.issue);
        env.QA_RELEASE_TARGET = release.origin;
      }
      if (target && action !== 'zap-staging') {
        env.QA_WEB_URL = target.web;
        env.WEB_URL = target.web;
        if (target.api) env.API_URL = target.api;
      }
      if (trustedFile) {
        result = await node([path.join(resources, 'package-run.mjs'), action, project.manager,
          '', '', '', output, trustedFile, argument ?? ''], project.folder, env);
        const plugin = await pluginReport(output);
        const details = await json(path.join(output, report), {});
        await put(path.join(output, report), { ...details, plugin });
      } else if (action === 'api-health') {
        const url = new URL('/health', target.api).href;
        try {
          const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(7000) });
          await response.body?.cancel();
          result = { code: response.ok ? 0 : 1, log: 'Attached API · GET ' + url + ' · HTTP ' + response.status };
          await put(path.join(output, report), { target: url, attached: true, status: response.status, passed: response.ok });
        } catch (error) {
          result = { code: 2, log: 'Could not reach ' + url + ' · ' + error.message };
          await put(path.join(output, report), { target: url, attached: true, error: error.message });
        }
      } else if (project.harness && !authored.test(action)) {
        if (['pr','smoke','ui','a11y','visual'].includes(action)) await browsers();
        result = await node([path.join(project.folder, 'qa/scripts/qa.mjs'), 'run', action], project.folder, env);
        report = 'good/html/index.html';
      } else if (!target && !project.start && ['page','a11y'].includes(action)) {
        await browsers();
        result = await node([path.join(resources, 'site.mjs'), project.folder, action, output], project.folder, env);
      } else {
        if (authored.test(action)) {
          const file = path.join(project.folder, action);
          if (approvedSource && await readFile(file, 'utf8') !== approvedSource) throw Error('The reviewed file changed before execution.');
          await copyFile(file, path.join(output, action));
          report = 'html/index.html';
        }
        if (['page','a11y'].includes(action) || action.endsWith('.spec.cjs')) await browsers();
        if (project.harness) env.QA_PROFILE_PILOT = '1';
        if (action === 'k6-smoke') { env.QA_K6_BIN = (await tools()).k6; report = 'k6-report.html'; }
        if (action === 'zap-passive' || action === 'zap-staging') {
          env.QA_ZAP_JAVA = (await tools()).zap;
          env.QA_ZAP_JAR = settings.zapJar;
          report = 'zap-report.html';
        }
        if (action === 'zap-staging' || (release && action === 'playwright')) {
          for (const [name, value] of Object.entries(process.env)) {
            if (/^QA_STAGING_[A-Z0-9_]+$/.test(name)) env[name] = value;
          }
        }
        result = await node([path.join(resources, 'package-run.mjs'), action, project.manager,
          project.start ?? '', project.startBody, project.config ?? '', output], project.folder, env);
      }
    } catch (error) {
      result = {code: 2, log: [result?.log, error.message].filter(Boolean).join('\n')};
      if (check.pluginEntry) await put(path.join(output, report), { error: error.message });
    }
    if (verification?.before && !verification.before.issue) {
      verification.after = await observeRelease(project.folder, release);
      if (verification.after.issue) result.log += '\n' + verification.after.issue;
    }
    await writeFile(path.join(output, 'runner.log'), result.log);
    const zap = report === 'zap-report.html' ? await json(path.join(output, 'zap-findings.json'), {}) : {};
    const releaseIncomplete = verification && (!verification.before || verification.before.issue || verification.after?.issue);
    const outcome = zap.status === 'Incomplete' || releaseIncomplete ? 'Incomplete' : result.code === 0 ? 'Passed' : result.code === 1 ? 'Failed' : 'Run error';
    const recordedTarget = action === 'zap-staging' && !release ? (zap.target ? {name: 'Staging', web: zap.target} : null) : target;
    const entry = { id, action, title: check.detail, startedAt, durationMs: Date.now() - Date.parse(startedAt), outcome, report, target: recordedTarget };
    if (verification) entry.release = verification;
    if (check.pluginEntry && argument) entry.argument = argument;
    await put(path.join(output, 'run.json'), entry);
    return { entry, log: result.log };
  }

  async function runSavedAPICheck(project, action) {
    const name = action.slice(apiCheckPrefix.length);
    const target = project.targets.selected;
    const check = (await loadAPIChecks(data, project)).find(item => item.name === name);
    if (!target?.api || !check) throw Error('Select an API target and choose an available saved API check.');
    const startedAt = new Date().toISOString();
    const id = randomUUID();
    const output = path.join(historyRoot(data, project), id);
    let result;
    let outcome;
    let log;
    try {
      const catalog = await discoverOpenAPI(target.api);
      const operation = catalog.operations.find(item => item.id === check.operation);
      if (!operation) throw Error('The operation is no longer documented at this target.');
      const response = await sendOperation(target.api, operation, check);
      const assertions = compareAPIResponse(check, response);
      outcome = assertions.error ? 'Run error' : assertions.passed ? 'Passed' : 'Failed';
      log = [operation.id + ' · ' + target.api, 'Expected HTTP ' + assertions.status.expected + ' · received ' + assertions.status.actual,
        ...assertions.fields.map(field => field.pointer + ' · ' + field.outcome), assertions.error].filter(Boolean).join('\n');
      result = { openapi: catalog.source, elapsedMs: response.elapsedMs, assertions };
    } catch (error) {
      outcome = 'Run error';
      log = error.message;
      result = { error: log };
    }
    const entry = { id, action, title: '/' + name, startedAt, durationMs: Date.now() - Date.parse(startedAt), outcome, report: 'report.json', target };
    await put(path.join(output, entry.report), { operation: check.operation, origin: target.api, ...result });
    await put(path.join(output, 'run.json'), entry);
    return { entry, log };
  }

  async function openProject(folder) {
    if (folder) {
      const targets = await targetProfiles(data, { folder: await realpath(folder) });
      const found = await discover(folder, { ...await tools(), target: targets.selected });
      if (targets.selected?.api) {
        const taken = new Set(found.commands.map(command => command.name.toLowerCase()));
        const checks = await loadAPIChecks(data, found);
        for (const check of checks) {
          if (!taken.has(check.name)) found.commands.push({
            id: apiCheckPrefix + check.name, name: check.name, detail: check.operation + ' · expect HTTP ' + check.status,
          });
        }
      }
      const pluginTrust = await pluginTrustStatus(data, found);
      return { ...found, targets, pluginTrust };
    }
  }

  async function handoff(project, ref, run) {
    const plan = await releasePlan(project.folder, ref);
    if (run) {
      const attached = await releaseProject(project, plan);
      for (const rule of releaseChecks) {
        if (attached.commands.some(command => command.id === rule.action)) await execute(attached, rule.action, {release: plan});
      }
    }
    return writeHandoff(data, project, plan);
  }

  async function releaseProject(project, plan) {
    const {commands} = await discover(project.folder, {...await tools(), target: {web: plan.origin}});
    return {...project, commands};
  }

  async function rerun(project, entry) {
    if (!entry.release) return execute(project, entry.action, {argument: entry.argument});
    const plan = await releasePlan(project.folder, entry.release.candidate);
    return execute(await releaseProject(project, plan), entry.action, {release: plan});
  }

  return { openProject, execute, handoff, rerun };
}
