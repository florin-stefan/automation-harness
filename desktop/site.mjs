// Serve a selected static project's built files on a temporary loopback port.
import { serveStatic } from './static-server.mjs';
import { realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';

const [folder, check, output, target] = process.argv.slice(2);
const root = await realpath(folder);
const server = target ? null : await serveStatic(root);
let browser;
const findings = [];
try {
  browser = await chromium.launch();
  const context = await browser.newContext();
  const page = await context.newPage();
  const response = await page.goto(target ?? 'http://127.0.0.1:' + server.address().port);
  if (!response.ok()) throw Error('Home page returned HTTP ' + response.status());
  if (check === 'page' && !(await page.locator('body').innerText()).trim()) findings.push('Home page contains no visible text.');
  if (check === 'a11y') {
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();
    for (const v of violations) for (const node of v.nodes) findings.push(v.id + ' — ' + node.target.join(' '));
  }
  await page.screenshot({ path: path.join(output,'page.png') });
  const report = { project: root, check, target, title: await page.title(), passed: !findings.length, findings };
  await writeFile(path.join(output,'report.json'), JSON.stringify(report,null,2));
  console.log(findings.length ? findings.join('\n') : 'Passed · ' + (check === 'page' ? 'Home page loaded with visible text.' : 'No axe violations found on the home page.'));
  process.exitCode = Number(Boolean(findings.length));
} finally { await browser?.close(); server?.close(); }
