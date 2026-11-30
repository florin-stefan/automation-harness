import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const output = path.resolve(root, '../dist/cli');
const desktop = JSON.parse(await readFile(path.join(root,'package.json'),'utf8'));
const dependencies = ['npm', '@playwright/test', '@axe-core/playwright'];
await import('./stage.mjs');
await mkdir(output,{recursive:true});
const packageDir = await mkdtemp(path.join(tmpdir(),'qa-harness-cli-'));
try {
  await writeFile(path.join(packageDir,'package.json'), JSON.stringify({
    name:'qa-harness', version:desktop.version, private:true, type:'module', description:'QA Harness command-line workspace',
    bin:{'qa-harness':'./cli.mjs'}, engines:{node:'>=22.12'}, license: desktop.license,
    dependencies:Object.fromEntries(dependencies.map(name=>[name,desktop.devDependencies[name]])),
    bundleDependencies:dependencies,
  },null,2) + '\n');
  for (const name of ['cli.mjs','runner.mjs','core.mjs','openapi.mjs','api-checks.mjs','reports.mjs','plugins.mjs','plugin-trust.mjs','handoff.mjs']) {
    await cp(path.join(root,name),path.join(packageDir,name));
  }
  await cp(path.join(root,'ui/brand'),path.join(packageDir,'ui/brand'),{recursive:true});
  await cp(path.join(root,'staged'),path.join(packageDir,'runtime'),{
    recursive:true, filter: source => path.basename(source) !== 'node_modules',
  });
  await cp(path.join(root,'staged/node_modules'),path.join(packageDir,'node_modules'),{recursive:true});
  await cp(path.join(root,'../../README.md'),path.join(packageDir,'README.md'));
  await cp(path.join(root,'../../LICENSE'),path.join(packageDir,'LICENSE'));
  const npm = path.join(root,'node_modules/npm/bin/npm-cli.js');
  const result = spawnSync(process.execPath,[npm,'pack','--pack-destination',output,'--quiet'],{cwd:packageDir,stdio:'inherit'});
  if (result.status !== 0) throw result.error ?? Error('Could not package the CLI.');
} finally {
  await rm(packageDir,{recursive:true,force:true});
}
