import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const input = [];
for await (const chunk of process.stdin) input.push(chunk);
const { hub, passwords } = JSON.parse(Buffer.concat(input).toString());
const browser = await chromium.launch({ channel: 'chrome' });
const session = '/api/publishing/v1/test-session';

try {
  for (const [actor, role, count] of [['dev', 'Publisher', 4], ['user', 'Reader', 2]]) {
    const desktop = { width: 1440, height: 900 };
    const profile = await browser.newContext({ viewport: desktop });
    const page = await profile.newPage();
    const apps = page.getByRole('region', { name: 'Platform applications' });
    const workspace = page.getByRole('banner', { name: 'Devstream' });
    const signIn = page.getByRole('button', { name: 'Sign in', exact: true });
    const signInForm = page.getByRole('region', { name: 'Sign in with your test account' });
    const menu = page.locator('details.datastream-account');

    let releaseSessionCheck;
    const sessionGate = new Promise(resolve => { releaseSessionCheck = resolve; });
    await page.route(hub + session, async route => {
      await sessionGate;
      await route.continue();
    }, { times: 1 });
    try {
      await page.goto(`${hub}/?app=devstream`);
      await page.getByRole('status').filter({ hasText: 'Checking Datastream sign-in…' }).waitFor();
      assert.equal(await apps.count(), 0);
      assert.equal(await workspace.count(), 0);
      assert.equal(await signIn.count(), 0);
    } finally {
      releaseSessionCheck();
    }

    await page.waitForURL(hub + '/');
    await signIn.waitFor();
    await page.getByText(/Datastream connects data analysis/).waitFor();
    assert.equal(await apps.count(), 0);
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      assert.equal(await signIn.isVisible(), true);
    }
    await page.setViewportSize(desktop);
    await signInForm.getByLabel('Username').fill(actor);
    await signInForm.getByLabel('Password').fill(passwords[actor]);
    await signIn.click();

    const name = `${actor} · ${role}`;
    await menu.locator('summary').getByText(name).waitFor();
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
      assert.equal(await workspace.count(), 0);
      await page.setViewportSize({ width: 390, height: 800 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    } else {
      await page.goto(`${hub}/?app=devstream`);
      await workspace.waitFor();
      assert.equal(new URL(page.url()).searchParams.get('app'), 'devstream');
    }
    await menu.locator('summary').click();
    await menu.getByRole('button', { name: 'Sign out', exact: true }).click();
    await signIn.waitFor();
    await page.waitForURL(hub + '/');
    assert.equal(await apps.count(), 0);
    assert.equal(await workspace.count(), 0);
    assert.equal((await profile.request.get(hub + session)).status(), 401);
    await profile.close();
  }
  console.log('HUB-ONLY PASS: session check, desktop and mobile landing, both roles, Devstream bookmarks and sign-out passed with no companion services.');
} finally {
  await browser.close();
}
