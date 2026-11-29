import { defineConfig } from '@playwright/test';
import path from 'node:path';

const dir = process.env.QA_OUTPUT;
if (!dir || !process.env.QA_URL) throw Error('Start the pilot with npm run test:smoke');
export default defineConfig({
  testDir: './tests', fullyParallel: true, workers: 1, retries: 0,
  updateSnapshots: 'none',
  outputDir: path.join(dir, 'results'),
  reporter: [['list'], ['html', { outputFolder: path.join(dir, 'html'), open: 'never' }],
    ['json', { outputFile: path.join(dir, 'native.json') }]],
  use: { viewport: { width: 1024, height: 768 }, deviceScaleFactor: 1, locale: 'en-US',
    timezoneId: 'UTC', colorScheme: 'light', reducedMotion: 'reduce', baseURL: process.env.QA_URL, trace: 'retain-on-failure' },
  projects: [
    { name: 'api', testMatch: '**/api/*.spec.ts' },
    { name: 'ui', testMatch: '**/ui/*.spec.ts', use: { browserName: 'chromium' } },
    { name: 'visual', testMatch: '**/visual/*.spec.ts' },
    { name: 'a11y', testMatch: '**/accessibility/*.spec.ts' }
  ]
});
