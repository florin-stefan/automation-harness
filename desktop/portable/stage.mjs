import { cp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('.', import.meta.url));
const root = path.resolve(dir, '../..');
const stage = path.join(dir, 'staged');
await rm(stage, { recursive: true, force: true });
await mkdir(stage, { recursive: true });
for (const file of ['package-run.mjs','site.mjs','static-server.mjs','repo-playwright.mjs','zap-passive.mjs','listeners.mjs']) {
  await cp(path.join(root, 'desktop', file), path.join(stage, file));
}
for (const folder of ['performance','pilot','scripts','fixtures','tests']) {
  await cp(path.join(root, 'qa', folder), path.join(stage, folder), { recursive: true });
}
for (const file of ['package.json','package-lock.json','playwright.config.ts']) {
  await cp(path.join(root, 'qa', file), path.join(stage, file));
}
for (const dep of ['npm','@playwright/test','playwright','playwright-core','@axe-core/playwright','axe-core']) {
  await cp(path.join(dir, 'node_modules', dep), path.join(stage, 'node_modules', dep), {
    recursive: true, filter: source => path.basename(source) !== '.bin',
  });
}
