import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const script = fileURLToPath(new URL('./preview-release.mjs', import.meta.url));

test('publishes the existing tag after its draft becomes visible', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'qa-release-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { version } = JSON.parse(await readFile(path.join(repo, 'desktop/portable/package.json'), 'utf8'));
  const tag = `v${version}-preview.1`;
  const artifacts = path.join(root, 'artifacts');
  const bundle = path.join(root, 'bundle');
  const stateFile = path.join(root, 'github.json');
  for (const [artifact, name] of Object.entries({
    'qa-harness-windows': `QA-Harness-${version}-win-x64.exe`,
    'qa-harness-mac-x64': `QA-Harness-${version}-mac-x64.dmg`,
    'qa-harness-mac-arm64': `QA-Harness-${version}-mac-arm64.dmg`,
    'qa-harness-linux': `QA-Harness-${version}-linux-x86_64.AppImage`,
    'qa-harness-cli': `qa-harness-${version}.tgz`,
  })) {
    const folder = path.join(artifacts, artifact);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, name), name);
  }
  execFileSync(process.execPath, [script, 'assemble', tag, artifacts, bundle], { cwd: repo });

  await writeFile(stateFile, JSON.stringify({ creates: 0, hiddenReads: 0, visibleReads: 0 }));
  await writeFile(path.join(root, 'gh'), `#!/usr/bin/env node
const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { basename } = require('node:path');
const args = process.argv.slice(2);
const state = JSON.parse(readFileSync(process.env.FAKE_GITHUB_STATE, 'utf8'));

if (args[0] === 'api' && args[1].includes('/commits/')) {
  console.log(process.env.GITHUB_SHA);
} else if (args[0] === 'api' && args.some(arg => arg.includes('/releases?'))) {
  if (state.release && state.hiddenReads) {
    state.visibleReads++;
    console.log(JSON.stringify([[state.release]]));
  } else {
    if (state.release) state.hiddenReads++;
    console.log('[[]]');
  }
} else if (args[0] === 'release' && args[1] === 'create') {
  if (!args.includes('--verify-tag') || args.includes('--target')) {
    throw Error('Create the release using the existing verified tag.');
  }
  state.creates++;
  state.release = { tag_name: args[2], draft: true, prerelease: true,
    body: args[args.indexOf('--notes') + 1], assets: [], html_url: 'https://github.com/test/repo/releases/tag/' + args[2] };
} else if (args[0] === 'release' && args[1] === 'upload') {
  if (!state.visibleReads) throw Error('Uploads started before the draft was visible.');
  state.release.assets = args.slice(args.indexOf('--clobber') + 1).map(file => {
    const bytes = readFileSync(file);
    return { name: basename(file), size: bytes.length, state: 'uploaded',
      digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') };
  });
} else if (args[0] === 'release' && args[1] === 'edit') {
  state.release.draft = false;
} else {
  throw Error('Unexpected gh command: ' + args.join(' '));
}

writeFileSync(process.env.FAKE_GITHUB_STATE, JSON.stringify(state));
`, { mode: 0o755 });

  const published = execFileSync(process.execPath, [script, 'publish', tag, bundle], {
    cwd: repo,
    encoding: 'utf8',
    timeout: 40_000,
    env: {
      ...process.env,
      PATH: root + path.delimiter + process.env.PATH,
      FAKE_GITHUB_STATE: stateFile,
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REF: `refs/tags/${tag}`,
      GITHUB_REPOSITORY: 'test/repo',
      GITHUB_SHA: 'a'.repeat(40),
      GITHUB_SERVER_URL: 'https://github.com',
      GITHUB_RUN_ID: '1',
    },
  });
  const { creates, hiddenReads, release } = JSON.parse(await readFile(stateFile, 'utf8'));
  assert.equal(creates, 1);
  assert.equal(hiddenReads, 1);
  assert.equal(release.draft, false);
  assert.equal(release.assets.length, 6);
  assert.equal(published.trim(), release.html_url);
});
