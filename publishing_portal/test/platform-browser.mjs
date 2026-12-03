import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const input = [];
for await (const chunk of process.stdin) input.push(chunk);
const { hub, portal, slipstream, passwords } = JSON.parse(Buffer.concat(input).toString());
const browser = await chromium.launch({ channel: 'chrome' });
const session = '/api/publishing/v1/test-session';
const account = { dev: /dev.*Publisher/, user: /user.*Reader/ };

async function fresh() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  return page;
}

const summary = (page, text) => page.locator('summary').filter({ hasText: text });
async function signIn(page, username) {
  await page.goto(hub);
  await summary(page, 'Sign in').click();
  const signIn = page.getByRole('button', { name: 'Sign in', exact: true });
  await page.getByLabel('Username').fill(username);
  if (username === 'dev') {
    await page.getByLabel('Password').fill('bad-password');
    await signIn.click();
    await page.getByRole('alert').getByText('The test username or password was rejected.').waitFor();
  }
  await page.getByLabel('Password').fill(passwords[username]);
  await signIn.click();
  await summary(page, account[username]).waitFor();
}

try {
  const dev = await fresh(), reader = await fresh(), guest = await fresh();
  await signIn(dev, 'dev');
  await signIn(reader, 'user');
  await dev.getByRole('link', { name: 'Open Devstream' }).click();
  await summary(dev, account.dev).waitFor();
  await dev.getByRole('button', { name: 'Data Hub', exact: true }).click();
  await dev.getByRole('button', { name: /View details for Browser test sales/ }).click();
  await dev.getByRole('link', { name: 'Publish selected dataset' }).click();
  await dev.getByRole('heading', { name: 'Publish Devstream data', level: 1 }).waitFor();
  await dev.getByRole('button', { name: account.dev }).waitFor();
  await dev.getByRole('checkbox', { name: 'Account', exact: true }).check();
  await dev.getByRole('checkbox', { name: 'Amount', exact: true }).check();
  await dev.getByLabel('Filter rows by').selectOption('Status');
  await dev.getByLabel('Exact value when filtering').fill('approved');
  await dev.getByLabel('Report title').fill('Published from Devstream');
  await dev.getByRole('button', { name: 'Preview snapshot' }).click();
  await dev.getByRole('cell', { name: '125.75', exact: true }).waitFor();
  assert.equal(await dev.getByRole('cell', { name: '99.0', exact: true }).count(), 0);
  await dev.getByRole('checkbox', { name: 'Include my publisher account' }).uncheck();
  await dev.getByRole('button', { name: 'Approve and publish' }).click();
  await dev.getByRole('heading', { name: 'Report published' }).waitFor();
  const devReport = new URL(await dev.getByRole('link', { name: 'Open published report' }).getAttribute('href'), portal);
  await dev.goto(devReport.href);
  await dev.getByRole('alert').getByText('The requested release is unavailable.').waitFor();
  await dev.getByRole('link', { name: 'Datastream hub' }).click();
  await summary(dev, account.dev).waitFor();
  await dev.getByRole('link', { name: 'Open local Slipstream' }).click();
  assert.equal(new URL(dev.url()).origin, new URL(slipstream).origin);
  await dev.getByRole('link', { name: 'Back to Datastream portal' }).getByText(/dev.*Publisher/).waitFor();
  await dev.goto(slipstream + '/?mode=data&doc=vendor_ledger_pdf');
  await dev.getByPlaceholder('Filter rows...').fill('CR-9061');
  await dev.getByRole('button', { name: 'Publish selected rows' }).click();
  const dialog = dev.getByRole('dialog', { name: 'Publish selected rows' });
  await dialog.getByLabel('Report title').fill('Published from Slipstream');
  await dialog.getByRole('button', { name: 'Preview snapshot' }).click();
  await dialog.getByRole('cell', { name: 'CR-9061', exact: true }).waitFor();
  assert.equal(await dialog.getByRole('row').count(), 2);
  await dialog.getByRole('button', { name: 'Approve and publish' }).click();
  await dialog.getByRole('link', { name: 'Open in Publishing Portal' }).click();
  await dev.getByRole('heading', { name: 'Published from Slipstream', level: 1 }).waitFor();
  await dev.getByRole('cell', { name: 'CR-9061', exact: true }).waitFor();
  const slipReport = dev.url();

  await reader.getByRole('link', { name: 'Open local Publishing Portal' }).click();
  await reader.getByRole('button', { name: account.user }).waitFor();
  const library = reader.getByRole('region', { name: 'Published reports' });
  await library.getByRole('link', { name: 'Published from Devstream' }).click();
  await reader.getByRole('cell', { name: '125.75', exact: true }).waitFor();
  await reader.getByRole('link', { name: 'Link to this version' }).click();
  await reader.reload();
  await reader.getByRole('cell', { name: '125.75', exact: true }).waitFor();
  await reader.goto(portal);
  await library.getByRole('link', { name: 'Published from Slipstream' }).click();
  assert.equal(reader.url(), slipReport);
  await reader.getByRole('cell', { name: 'CR-9061', exact: true }).waitFor();
  assert.equal(await reader.getByRole('row').count(), 2);
  const readerSession = await (await reader.request.get(portal + session)).json();
  const unauthorized = await reader.request.post(portal + '/api/publishing/v1/selections/preview', {
    headers: { 'X-Datastream-CSRF': readerSession.csrf_token }, data: {},
  });
  assert.equal(unauthorized.status(), 403);
  await guest.goto(slipReport);
  await guest.getByText('Sign in with an account that has access to this report.').waitFor();
  assert.equal(await guest.getByRole('cell', { name: 'CR-9061' }).count(), 0);
  await reader.getByRole('button', { name: account.user }).click();
  await reader.getByRole('button', { name: 'Sign out', exact: true }).click();
  await reader.getByText('Sign in with an account that has access to this report.').waitFor();
  await reader.getByRole('link', { name: 'Datastream hub' }).click();
  await summary(reader, 'Sign in').waitFor();
  assert.equal((await reader.request.get(hub + session)).status(), 401);
  assert.equal((await dev.request.get(slipstream + session)).status(), 200);
  console.log('SYSTEM PASS: Hub login, Devstream and Slipstream publishing, Portal Library and pinned read, denied access, shared sign-out, independent profiles.');
} finally {
  await browser.close();
}
