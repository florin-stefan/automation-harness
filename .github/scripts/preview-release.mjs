import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { verifyPublicationHandoff } from './staging-handoff.mjs';

const checksumName = 'SHA256SUMS.txt';
const readJSON = async file => JSON.parse(await readFile(file, 'utf8'));

async function versionFor(tag) {
  const match = /^v((?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2})(?:-(?:preview|rc)\.[1-9]\d*)?$/.exec(tag);
  if (!match) throw Error('Use a tag like v0.18.0-rc.1, v0.18.0-preview.2, or v0.18.0.');
  const version = match[1];
  const manifest = await readJSON('desktop/portable/package.json');
  const lock = await readJSON('desktop/portable/package-lock.json');
  if ([manifest.version, lock.version, lock.packages['']?.version].some(value => value !== version)) {
    throw Error('The tag version must match desktop/portable/package.json and package-lock.json.');
  }
  return version;
}

function filesFor(version) {
  return {
    'qa-harness-windows': `QA-Harness-${version}-win-x64.exe`,
    'qa-harness-mac-x64': `QA-Harness-${version}-mac-x64.dmg`,
    'qa-harness-mac-arm64': `QA-Harness-${version}-mac-arm64.dmg`,
    'qa-harness-linux': `QA-Harness-${version}-linux-x86_64.AppImage`,
    'qa-harness-cli': `qa-harness-${version}.tgz`,
  };
}

async function requireFiles(directory, names) {
  const actual = (await readdir(directory)).sort();
  const expected = [...names].sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw Error(`Expected ${expected.join(', ')} in ${directory}. Found ${actual.join(', ')}.`);
  }
}

async function digest(file) {
  const stats = await lstat(file);
  if (!stats.isFile() || !stats.size) throw Error(`Expected a nonempty file at ${file}.`);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return { hash: hash.digest('hex'), size: stats.size };
}

const checksums = records => records.map(({ name, hash }) => `${hash}  ${name}\n`).join('');

async function assemble(version, artifacts, destination) {
  const files = filesFor(version);
  await requireFiles(artifacts, Object.keys(files));
  await mkdir(destination);
  const records = [];
  for (const [artifact, name] of Object.entries(files).sort(([, first], [, second]) => first < second ? -1 : 1)) {
    const directory = path.join(artifacts, artifact);
    await requireFiles(directory, [name]);
    const input = path.join(directory, name);
    const record = await digest(input);
    await copyFile(input, path.join(destination, name));
    records.push({ name, ...record });
  }
  await writeFile(path.join(destination, checksumName), checksums(records));
}

function gh(...args) {
  return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}

async function publish(tag, version, directory, handoffFile) {
  const { GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, GITHUB_SERVER_URL, GITHUB_RUN_ID } = process.env;
  if (GITHUB_EVENT_NAME !== 'push' || GITHUB_REF !== `refs/tags/${tag}` || !/^[a-f0-9]{40}$/.test(sha ?? '') || !repo) {
    throw Error('Publication requires a GitHub Actions push of the matching version tag.');
  }
  const handoff = await readJSON(handoffFile);
  verifyPublicationHandoff(handoff, {tag, sha, runId: GITHUB_RUN_ID});
  const confirmTag = () => {
    if (gh('api', `repos/${repo}/commits/${tag}`, '--jq', '.sha') !== sha) {
      throw Error('The remote tag no longer points to the verified commit.');
    }
  };
  confirmTag();
  const names = Object.values(filesFor(version)).sort();
  await requireFiles(directory, [...names, checksumName]);
  const records = [];
  for (const name of names) records.push({ name, ...await digest(path.join(directory, name)) });
  const checksumFile = path.join(directory, checksumName);
  if (await readFile(checksumFile, 'utf8') !== checksums(records)) throw Error('The prepared assets do not match SHA256SUMS.txt.');
  records.push({ name: checksumName, ...await digest(checksumFile) });

  const marker = `<!-- qa-harness-automated-preview:${sha} -->`;
  const findRelease = () => JSON.parse(gh('api', '--paginate', '--slurp', `repos/${repo}/releases?per_page=100`))
    .flat().find(release => release.tag_name === tag);
  const matching = (release, record) => release.assets.some(asset => asset.name === record.name &&
    asset.state === 'uploaded' && asset.size === record.size && asset.digest === `sha256:${record.hash}`);
  const verify = release => {
    if (!release?.prerelease || !release.body?.includes(marker)) throw Error('A different release already uses this tag.');
    if (release.assets.some(asset => !records.some(record => record.name === asset.name))) {
      throw Error('The release contains unexpected assets.');
    }
    return records.filter(record => !matching(release, record));
  };

  let release = findRelease();
  if (!release) {
    const notes = `${marker}\n\nPreview builds for ${tag}. The desktop, CLI and profile checks passed, and the staging release handoff was Ready.\n\n` +
      `See the [verification run](${GITHUB_SERVER_URL}/${repo}/actions/runs/${GITHUB_RUN_ID}) and verify downloads with \`SHA256SUMS.txt\`. Desktop installers use preview signing.`;
    // An explicit target can require workflow-write permission even for an existing tag.
    gh('release', 'create', tag, '--repo', repo, '--verify-tag',
      '--title', `QA Harness ${tag.slice(1)} Preview`, '--notes', notes, '--draft', '--prerelease');
    release = findRelease();
    for (let retry = 0; !release && retry < 15; retry++) {
      await delay(2000);
      release = findRelease();
    }
    if (!release) throw Error(`The new draft for ${tag} is still missing from GitHub's release list after waiting 30 seconds.`);
  }
  const missing = verify(release);
  if (!release.draft) {
    if (missing.length) throw Error('The published release assets differ from this run.');
    console.log(`Already published and verified: ${release.html_url}`);
    return;
  }
  if (missing.length) {
    gh('release', 'upload', tag, '--repo', repo, '--clobber', ...missing.map(({ name }) => path.join(directory, name)));
  }
  release = findRelease();
  if (!release?.draft || verify(release).length) throw Error('GitHub did not verify all draft release assets.');
  confirmTag();
  verifyPublicationHandoff(handoff, {tag, sha, runId: GITHUB_RUN_ID});
  gh('release', 'edit', tag, '--repo', repo, '--draft=false', '--prerelease');
  release = findRelease();
  if (!release || release.draft || verify(release).length) throw Error('Could not confirm the published release.');
  console.log(release.html_url);
}

const [operation, tag, ...args] = process.argv.slice(2);
try {
  const version = await versionFor(tag);
  if (operation === 'validate' && !args.length) console.log(`Verified package version ${version} for ${tag}.`);
  else if (operation === 'assemble' && args.length === 2) await assemble(version, ...args);
  else if (operation === 'publish' && args.length === 2) await publish(tag, version, ...args);
  else throw Error('Expected validate TAG, assemble TAG ARTIFACTS DESTINATION, or publish TAG DESTINATION HANDOFF_JSON.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
