// Optional browser regression checks. Set GS_TEST_PLAYWRIGHT_MODULE to a Playwright module path
// and GS_TEST_BROWSER_EXECUTABLE to an installed Chromium/Chrome executable when needed.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { build } from 'esbuild';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.GS_TEST_PLAYWRIGHT_MODULE || 'playwright');
const built = await build({ entryPoints: ['scripts/fixtures/workspace-browser-fixture.jsx'], bundle: true, write: false,
  format: 'iife', plugins: [{ name: 'fake-auth', setup(builder) {
    builder.onResolve({ filter: /supabaseClient$/ }, () => ({ path: resolve('scripts/fixtures/workspace-auth-mock.js') }));
  } }] });
const html = '<!doctype html><div id="root"></div><script>' + built.outputFiles[0].text + '</script>';
const browser = await chromium.launch({ headless: true, executablePath: process.env.GS_TEST_BROWSER_EXECUTABLE || undefined });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://workspace.test/**', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('http://workspace.test/');
  await page.getByTestId('transit-search').fill('Samsung SSD');
  await page.getByTestId('transit-cost').fill('3620.50');
  await page.getByRole('button', { name: 'sales', exact: true }).click();
  await page.getByTestId('sales-search').fill('PC Major');
  await page.getByRole('button', { name: 'transit', exact: true }).click();
  assert.equal(await page.getByTestId('transit-cost').inputValue(), '3620.50');
  assert.equal(await page.evaluate(() => window.pageMounts.transit), 1, 'Switching pages must not remount the original form');
  await page.evaluate(() => window.mockAuth.emit());
  await page.waitForTimeout(100);
  assert.equal(await page.getByTestId('transit-search').inputValue(), 'Samsung SSD');
  assert.equal(await page.evaluate(() => window.pageMounts.transit), 1, 'Token refresh must not remount the form');
  await page.evaluate(() => { window.mockAuth.offline = true; window.mockAuth.emit(); });
  await page.waitForTimeout(100);
  assert.equal(await page.getByTestId('transit-cost').inputValue(), '3620.50', 'Offline focus refresh must preserve draft');
  await page.reload();
  assert.equal(await page.getByTestId('transit-search').inputValue(), 'Samsung SSD');
  assert.equal(await page.getByTestId('transit-cost').inputValue(), '3620.50', 'Tab reload must recover decimal costs');
  await page.getByRole('button', { name: 'sales', exact: true }).click();
  assert.equal(await page.getByTestId('sales-search').inputValue(), 'PC Major');
  await page.getByRole('button', { name: 'pos', exact: true }).click();
  await page.keyboard.press('F12');
  await page.getByRole('button', { name: 'sales', exact: true }).click();
  await page.keyboard.press('F12');
  assert.equal(await page.evaluate(() => window.postCount), 1, 'Hidden POS must not handle keyboard sale shortcuts');
  await page.evaluate(() => window.mockAuth.setStaff(null));
  await page.getByText('PIN required').waitFor();
  await page.evaluate(() => window.mockAuth.setStaff({ id: 'viewer', role: 'viewer' }));
  assert.equal(await page.getByTestId('sales-search').inputValue(), '', 'Another staff member must not inherit the draft');
  await page.evaluate(() => window.mockAuth.setStaff({ id: 'admin', role: 'admin' }));
  await page.waitForTimeout(100);
  assert.equal(await page.getByTestId('sales-search').inputValue(), 'PC Major');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByText('Signed out').waitFor();
  assert.equal(await page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith('gs_workspace_v1:')).length), 0);
  assert.deepEqual(errors, []);
  console.log('Browser checks passed: navigation, token refresh, offline refresh, reload recovery, hidden shortcuts, staff isolation, access revocation and logout cleanup.');
} finally { await browser.close(); }
