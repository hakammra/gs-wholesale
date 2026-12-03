// Isolated real POS components, fake data. No local app server or live writes.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.GS_TEST_PLAYWRIGHT_MODULE || 'playwright');
const fixture = resolve('scripts/fixtures/pos-returns-browser.jsx');
const built = await build({ entryPoints: [fixture], bundle: true, write: false, format: 'iife', plugins: [{ name: 'mock-contexts', setup(builder) {
  builder.onResolve({ filter: /(context\/(BusinessContext|NotificationContext)|hooks\/useWorkspaceState)$/ }, () => ({ path: fixture }));
} }] });
const html = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>' + await readFile('src/index.css', 'utf8') + '</style><div id="root"></div><script>' + built.outputFiles[0].text + '</script>';
const browser = await chromium.launch({ headless: true, executablePath: process.env.GS_TEST_BROWSER_EXECUTABLE || undefined });
try {
  for (const [width, flow] of [[1280, 'cash'], [390, 'cash'], [1280, 'offset'], [390, 'offset']]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('http://localhost/**', route => route.fulfill({ contentType: 'text/html', body: html }));
    await page.goto('http://localhost/');
    await page.getByRole('button', { name: '↩ Return items', exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '↩ Return items', exact: true }).isDisabled(), true);
    const offset = page.getByRole('button', { name: 'Offset', exact: true });
    assert.equal(await offset.isDisabled(), true, 'Offset is greyed out for an empty/zero bill');
    await page.locator('.pos-customer-combobox input').fill('Customer One');
    await page.getByRole('option').filter({ hasText: 'Customer One' }).click();
    await page.getByRole('button', { name: '↩ Return items', exact: true }).click();
    await page.getByLabel('Search return invoices').fill('INV-TEST');
    await page.locator('.pos-return-choice').first().waitFor();
    assert.equal(await page.locator('.pos-return-choice').count(), 2);
    await page.getByLabel('Search return invoices').fill('Returned SSD 1');
    await page.waitForTimeout(450);
    assert.equal(await page.locator('.pos-return-choice').count(), 1);
    await page.locator('.pos-return-choice input[type="number"]').fill('2');
    await page.getByRole('button', { name: 'Add return', exact: true }).click();
    await page.getByLabel('Search return invoices').fill('Returned SSD 2');
    await page.waitForTimeout(450);
    await page.getByRole('dialog').getByLabel('Damaged', { exact: true }).check();
    await page.getByRole('button', { name: 'Add return', exact: true }).click();
    assert.equal(await page.evaluate(() => document.querySelector('.pos-return-picker').getBoundingClientRect().right <= innerWidth), true, 'Picker fits mobile viewport');
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    assert.equal(await page.locator('.pos-return-card').count(), 2);
    const cash = page.getByRole('button', { name: /Cash \[F12\]/ });
    assert.equal(await cash.isDisabled(), true, 'Negative bill blocks checkout');
    await page.keyboard.press('F12');
    assert.equal(await page.evaluate(() => window.posPosts.length), 0, 'Shortcut must also block negative total');
    assert.equal(await offset.isDisabled(), false, 'Offset is enabled for a negative return bill');
    if (flow === 'cash') {
      await page.getByPlaceholder("Search product name, code, barcode (Press '/')...").fill('Replacement');
      await page.locator('.product-tile').filter({ hasText: 'Replacement SSD' }).getByTitle('Add to Bill', { exact: true }).click();
      assert.equal(await cash.isDisabled(), false);
      assert.equal(await offset.isDisabled(), true, 'Offset is disabled for positive totals');
      const price = page.locator('.pos-cart-card:not(.pos-return-card) input[type="number"]').nth(1);
      await price.fill('8000');
      assert.equal(await offset.isDisabled(), true, 'Offset is disabled at exactly zero');
      await price.fill('10000');
      await cash.click();
    } else {
      await offset.click();
      await page.getByText('Offset Saved', { exact: false }).waitFor();
    }
    await page.waitForFunction(() => window.posPosts.length === 1);
    const payload = await page.evaluate(() => window.posPosts[0]);
    assert.equal(payload.items.filter(item => item.is_return).length, 2);
    assert.deepEqual(payload.items.filter(item => item.is_return).map(item => item.qty), [-2, -1]);
    assert.deepEqual(payload.items.filter(item => item.is_return).map(item => item.return_damaged), [false, true]);
    if (flow === 'cash') assert.equal(payload.payment_lines[0].amount, 2000);
    else { assert.equal(payload.return_mode, 'offset'); assert.deepEqual(payload.payment_lines, []); }
    assert.ok(payload.exchange_id);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('Browser checks passed at desktop and 390px: customer/return search, negative payment block, Offset enabled only below zero, no-cash Offset submission and ordinary checkout.');
} finally { await browser.close(); }
