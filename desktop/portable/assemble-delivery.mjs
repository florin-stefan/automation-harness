import { mkdir, copyFile, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('.', import.meta.url));
const output = path.resolve(source, '../dist/delivery');
const inputs = process.argv.slice(2);
if (!inputs.length) throw Error('Pass the finished installers and archives to include.');
const packages = new Set();
const checksums = [];
await mkdir(output, { recursive: true });
for (const input of inputs) {
  const name = path.basename(input);
  if (!/^QA-Harness-[\w.-]+\.(dmg|exe|zip|AppImage|tar\.gz)$/.test(name) || packages.has(name)) {
    throw Error('Invalid or repeated delivery file: ' + name);
  }
  packages.add(name);
  const destination = path.join(output, name);
  await copyFile(input, destination);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(destination)) hash.update(chunk);
  checksums.push(hash.digest('hex') + '  ' + name);
}
await copyFile(path.resolve(source, '../../README.md'), path.join(output, 'README.md'));
await writeFile(path.join(output, 'SHA256SUMS.txt'), checksums.sort().join('\n') + '\n');
console.log(output);
