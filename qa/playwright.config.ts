import { defineConfig } from '@playwright/test';
import path from 'node:path';

const dir = process.env.QA_OUTPUT ?? process.env.QA_DESKTOP_OUTPUT;
const url = process.env.QA_URL ?? process.env.QA_WEB_URL;
if (!dir || !url) throw Error('Start the pilot with npm run test:smoke or attach staging with QA Harness.');
export default defineConfig({
  testDir: './tests', fullyParallel: true, workers: 1, retries: 0,
  updateSnapshots: 'none',
  outputDir: path.join(dir, 'results'),
  reporter: [['list'], ['html', { outputFolder: path.join(dir, 'html'), open: 'never' }],
    ['json', { outputFile: path.join(dir, 'native.json') }]],
  use: { viewport: { width: 1024, height: 768 }, deviceScaleFactor: 1, locale: 'en-US',
    timezoneId: 'UTC', colorScheme: 'light', reducedMotion: 'reduce', baseURL: url, trace: 'retain-on-failure' },
  projects: [
    { name: 'api', testMatch: '**/api/*.spec.ts' },
    { name: 'ui', testMatch: '**/ui/*.spec.ts', use: { browserName: 'chromium' } },
    { name: 'visual', testMatch: '**/visual/*.spec.ts' },
    { name: 'a11y', testMatch: '**/accessibility/*.spec.ts' }
  ]
});
