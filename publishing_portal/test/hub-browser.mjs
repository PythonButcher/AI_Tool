import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const input = [];
for await (const chunk of process.stdin) input.push(chunk);
const { hub, passwords } = JSON.parse(Buffer.concat(input).toString());
const browser = await chromium.launch({ channel: 'chrome' });
const session = '/api/publishing/v1/test-session';

try {
  for (const [actor, role, count] of [['dev', 'Publisher', 4], ['user', 'Reader', 2]]) {
    const profile = await browser.newContext();
    const page = await profile.newPage();
    await page.goto(hub);
    const menu = page.locator('details.datastream-account');
    await menu.locator('summary').click();
    await menu.getByLabel('Username').fill(actor);
    await menu.getByLabel('Password').fill(passwords[actor]);
    await menu.getByRole('button', { name: 'Sign in', exact: true }).click();
    const name = `${actor} · ${role}`;
    await menu.locator('summary').getByText(name).waitFor();
    const apps = page.getByRole('region', { name: 'Platform applications' });
    assert.equal(await apps.getByRole('article').count(), count);
    await page.reload();
    await menu.locator('summary').getByText(name).waitFor();
    await apps.getByRole('link', { name: 'Open local Slipstream' }).waitFor();
    await apps.getByRole('link', { name: 'Open local Publishing Portal' }).waitFor();
    if (actor === 'user') {
      assert.equal(await page.getByText('Context Ledger', { exact: true }).count(), 0);
      assert.equal(await page.getByText('Devstream', { exact: true }).count(), 0);
      await page.goto(`${hub}/?app=devstream`);
      await page.waitForURL(hub + '/');
      await menu.locator('summary').getByText(name).waitFor();
      assert.equal(await page.getByRole('banner', { name: 'Devstream' }).count(), 0);
      await page.setViewportSize({ width: 390, height: 800 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    }
    await menu.locator('summary').click();
    await menu.getByRole('button', { name: 'Sign out', exact: true }).click();
    await menu.locator('summary').getByText('Sign in').waitFor();
    assert.equal((await profile.request.get(hub + session)).status(), 401);
    await profile.close();
  }
  console.log('HUB-ONLY PASS: both roles sign in, reload and sign out with no companion services, and the reader has exactly two apps.');
} finally {
  await browser.close();
}
