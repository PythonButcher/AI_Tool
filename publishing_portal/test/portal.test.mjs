import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const path = '/reports/monthly-operating-expenses';
let server, browser, origin, context, page, errors;

before(async () => {
  server = await preview({ root, configFile: false, preview: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
  origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
});
after(async () => {
  await browser?.close();
  await server?.close();
});
beforeEach(async () => {
  context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(5000);
  errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (new URL(request.url()).origin !== origin) errors.push('External request: ' + request.url());
  });
});
afterEach(async () => {
  await context?.close();
  assert.deepEqual(errors, []);
});

const heading = name => page.getByRole('heading', { name, level: 1 });
const mode = name => page.getByRole('navigation', { name: 'Report mode' }).getByRole('link', { name });
const nextPaint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));

async function assertFits() {
  await nextPaint();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'page fits viewport');
}

test('Library search, empty state, collections and browser Back', async () => {
  await page.goto('/');
  await heading('Report library').waitFor();
  assert.equal(await page.getByRole('list', { name: 'Reports' }).getByRole('listitem').count(), 3);
  const search = page.getByRole('searchbox', { name: 'Search reports' });
  await search.fill('  eXpEnSeS ');
  await page.getByRole('heading', { name: 'Search results' }).waitFor();
  assert.equal(await page.getByRole('list', { name: 'Reports' }).getByRole('listitem').count(), 1);
  await page.getByRole('link', { name: 'Monthly Operating Expenses' }).click();
  await heading('Monthly Operating Expenses').waitFor();
  assert.equal(new URL(page.url()).pathname, path);
  await page.goBack();
  assert.equal(await search.inputValue(), '  eXpEnSeS ');
  await search.fill('zz-no-match');
  await page.getByRole('heading', { name: 'No matching reports' }).waitFor();
  await page.getByRole('button', { name: 'Clear search' }).click();
  await page.getByRole('link', { name: 'Open report' }).waitFor();
  await page.getByRole('link', { name: 'Operations', exact: true }).click();
  await heading('Operations collection').waitFor();
  assert.equal(await page.getByRole('listitem').count(), 1);
  assert.equal(await page.getByRole('listitem').getByRole('link').count(), 0);
  await page.getByText('Catalog only', { exact: true }).waitFor();
  await page.reload();
  await heading('Operations collection').waitFor();
});

test('direct report links survive refresh and recover from unavailable routes', async () => {
  await page.goto(path + '?mode=table&period=2026-02');
  await page.reload();
  await heading('Monthly Operating Expenses').waitFor();
  assert.equal(await mode('Table').getAttribute('aria-current'), 'page');
  assert.equal(await page.getByRole('combobox', { name: 'Period' }).inputValue(), '2026-02');
  await page.goto('/reports/does-not-exist');
  await heading('Report unavailable').waitFor();
  await page.getByRole('link', { name: 'Back to Library' }).click();
  await heading('Report library').waitFor();
  await page.goto(path + '?mode=unknown&period=outside-snapshot');
  assert.equal(await mode('Dashboard').getAttribute('aria-current'), 'page');
  assert.equal(await page.getByRole('combobox', { name: 'Period' }).inputValue(), '2026-06');
});

test('Dashboard, Table and Print reconcile to the same rows and period', async () => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Open report' }).click();
  const select = page.getByRole('combobox', { name: 'Period' });
  for (const [id, expected] of [
    ['2026-06', ['$128,450', '$132,000', '$3,550']],
    ['2026-02', ['$111,950', '$115,000', '$3,050']],
  ]) {
    await mode('Dashboard').click();
    await select.selectOption(id);
    await page.getByText(expected[0], { exact: true }).filter({ visible: true }).waitFor();
    assert.deepEqual(await page.locator('.metrics dd').allTextContents(), expected);
    const month = id.endsWith('06') ? 'June 2026' : 'February 2026';
    const chartLabel = await page.getByRole('img', { name: /actual.*budget/ }).getAttribute('aria-label');
    assert.ok(chartLabel.endsWith(month + ', actual ' + expected[0] + ', budget ' + expected[1]));
    let tableRows;
    for (const view of ['Table', 'Print']) {
      await mode(view).click();
      const table = page.getByRole('table');
      await table.waitFor();
      assert.equal(await select.inputValue(), id);
      assert.deepEqual(await table.locator('tfoot td').allTextContents(), expected);
      const rows = await table.locator('tbody tr').evaluateAll(elements =>
        elements.map(row => Array.from(row.cells, cell => cell.innerText)));
      assert.equal(rows.length, 5);
      if (view === 'Table') tableRows = rows;
      else assert.deepEqual(rows, tableRows);
      const dollars = value => Number(value.replace(/[$,]/g, ''));
      expected.forEach((total, index) => {
        assert.equal(rows.reduce((sum, row) => sum + dollars(row[index + 1]), 0), dollars(total));
      });
      const scope = view === 'Print' ? page.getByRole('article') : page.locator('.report-meta');
      assert.ok((await scope.innerText()).includes('As of Jun 30, 2026'));
    }
  }
  await page.evaluate(() => { window.print = () => document.body.dataset.printRequested = 'yes'; });
  await page.getByRole('button', { name: 'Print report' }).click();
  assert.equal(await page.locator('body').getAttribute('data-print-requested'), 'yes');
  await page.emulateMedia({ media: 'print' });
  assert.equal(await page.getByRole('navigation', { name: 'Report mode' }).count(), 0);
  assert.equal(await page.getByRole('table').count(), 1);
  assert.match(await page.getByRole('article').innerText(), /February 2026/);
  const pdf = await page.pdf({ preferCSSPageSize: true });
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
});

test('keyboard opens a report, switches modes and changes the shared period', async () => {
  await page.goto('/');
  await heading('Report library').waitFor();
  await page.keyboard.press('Tab');
  assert.equal(await page.locator(':focus').textContent(), 'Skip to content');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  const open = page.getByRole('link', { name: 'Open report' });
  assert.equal(await open.evaluate(el => el === document.activeElement && getComputedStyle(el).outlineStyle === 'solid'), true);
  await page.keyboard.press('Enter');
  await heading('Monthly Operating Expenses').waitFor();
  assert.equal(await heading('Monthly Operating Expenses').evaluate(el => el === document.activeElement), true);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  assert.equal(await mode('Table').getAttribute('aria-current'), 'page');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  assert.equal(await mode('Print').getAttribute('aria-current'), 'page');
  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  assert.equal(await page.getByRole('combobox', { name: 'Period' }).inputValue(), '2026-05');
  await page.reload();
  assert.match(await page.getByRole('article').innerText(), /May 2026/);
});

test('desktop and narrow layouts fit in both themes; preferences persist', async () => {
  await page.goto('/');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  for (const theme of ['dark', 'light']) {
    if (theme === 'light') {
      await page.getByRole('button', { name: 'Switch to light theme' }).click();
      await page.reload();
      assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
    }
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/');
      await heading('Report library').waitFor();
      await assertFits();
      if (width === 320) {
        const menu = page.getByRole('button', { name: 'Workspace navigation' });
        await menu.click();
        await page.getByRole('link', { name: 'Finance', exact: true }).press('Enter');
        await heading('Finance collection').waitFor();
        assert.equal(await menu.getAttribute('aria-expanded'), 'false');
        await menu.click();
        await page.keyboard.press('Escape');
        assert.equal(await menu.evaluate(el => el === document.activeElement), true);
      }
      await page.goto(path);
      for (const name of ['Dashboard', 'Table', 'Print']) {
        await mode(name).click();
        await assertFits();
      }
    }
  }
});

test('theme switching works with browser storage denied', async () => {
  await context.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Disabled', 'SecurityError'); } });
  });
  await page.goto(path);
  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  await mode('Print').click();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  await page.reload();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
});

const sessionPath = '/api/publishing/v1/test-session';
const devSession = { tenant_id: 'datastream-test', actor_id: 'dev', can_publish: true, csrf_token: 'dev-example' };
const userSession = { tenant_id: 'datastream-test', actor_id: 'user', can_publish: false, csrf_token: 'user-example' };
const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
const signedOut = () => json(401, { error: 'A verified identity is required.', code: 'authentication_required' });
const defer = () => { let resolve; return { promise: new Promise(r => { resolve = r; }), resolve }; };

async function openSignIn(target, username, password) {
  await target.getByRole('button', { name: 'Account' }).click();
  await target.getByLabel('Username').fill(username);
  await target.getByLabel('Password').fill(password);
}

test('sample remains usable across sign-in', async () => {
  let available = false;
  await page.route('**' + sessionPath, route => {
    const method = route.request().method();
    if (method === 'GET') return available ? route.fulfill(signedOut()) : route.abort('failed');
    return route.fulfill(method === 'POST' ? json(200, devSession) : { status: 204, body: '' });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('alert').getByText('Test sign-in service is unavailable.').waitFor();
  available = true;
  await page.getByRole('button', { name: 'Retry' }).click();
  await page.getByLabel('Username').fill('dev');
  await page.getByLabel('Password').fill('dev-secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: /dev\s+Publisher/ }).waitFor();
  assert.equal(await page.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage)).then(s => s.includes('dev-example') || s.includes('dev-secret')), false);
  await page.keyboard.press('Escape');
  await page.getByRole('searchbox', { name: 'Search reports' }).fill('expenses');
  await page.getByRole('link', { name: 'Monthly Operating Expenses' }).click();
  await heading('Monthly Operating Expenses').waitFor();
  await page.setViewportSize({ width: 320, height: 900 });
  await assertFits();
  const second = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 900 } });
  const reader = await second.newPage();
  await reader.route('**' + sessionPath, route => route.fulfill(route.request().method() === 'POST' ? json(200, userSession) : signedOut()));
  await reader.goto('/');
  await openSignIn(reader, 'user', 'user-secret');
  await reader.getByRole('button', { name: 'Sign in' }).click();
  await reader.getByRole('button', { name: /user\s+Reader/ }).waitFor();
  await second.close();
});

test('navigation during sign-in preserves the selected route', async () => {
  const loginGate = defer();
  await page.route('**' + sessionPath, async route => {
    if (route.request().method() === 'GET') return route.fulfill(signedOut());
    await loginGate.promise;
    return route.fulfill(json(200, devSession));
  });
  await page.goto('/');
  await openSignIn(page, 'dev', 'dev-secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Open report' }).click();
  await heading('Monthly Operating Expenses').waitFor();
  loginGate.resolve();
  await page.getByRole('button', { name: /dev\s+Publisher/ }).waitFor();
  assert.equal(new URL(page.url()).pathname, path);
});

test('sign-in and sign-out cannot overlap', async () => {
  const loginGate = defer(), signOutGate = defer();
  let posts = 0, deletes = 0, refreshed = false;
  const csrfHeaders = [];
  await page.route('**' + sessionPath, async route => {
    const method = route.request().method();
    if (method === 'GET') return route.fulfill(refreshed ? json(200, { ...devSession, csrf_token: 'dev-fresh' }) : signedOut());
    if (method === 'POST') { posts += 1; await loginGate.promise; return route.fulfill(json(200, devSession)); }
    deletes += 1;
    csrfHeaders.push(route.request().headers()['x-datastream-csrf']);
    if (deletes === 1) { await signOutGate.promise; return route.fulfill(json(403, { error: 'Refresh your session and try again.', code: 'csrf_required' })); }
    return route.fulfill({ status: 204, body: '' });
  });
  await page.goto('/');
  await openSignIn(page, 'dev', 'dev-secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
  assert.equal(await page.getByRole('button', { name: 'Signing in…' }).isDisabled(), true);
  assert.equal(posts, 1);
  loginGate.resolve();
  await page.getByRole('button', { name: 'Sign out' }).waitFor();
  await page.getByRole('button', { name: 'Sign out' }).click();
  assert.equal(await page.getByRole('button', { name: 'Signing out…' }).isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Refresh session' }).isDisabled(), true);
  assert.equal(deletes, 1);
  signOutGate.resolve();
  await page.getByRole('alert').getByText('Refresh your session and try again.').waitFor();
  refreshed = true;
  await page.getByRole('button', { name: 'Refresh session' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('button', { name: 'Account' }).waitFor();
  assert.deepEqual(csrfHeaders, ['dev-example', 'dev-fresh']);
});

test('failed sign-in allows an explicit retry', async () => {
  let posts = 0;
  await page.route('**' + sessionPath, route => {
    if (route.request().method() === 'GET') return route.fulfill(signedOut());
    posts += 1;
    return route.fulfill(posts === 1 ? json(401, { error: 'Test credentials were rejected.', code: 'invalid_test_credentials' }) : json(200, userSession));
  });
  await page.goto('/');
  await openSignIn(page, 'user', 'bad-pass');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('alert').getByText('Test credentials were rejected.').waitFor();
  assert.equal(posts, 1);
  assert.equal(await page.getByLabel('Username').inputValue(), 'user');
  assert.equal(await page.getByLabel('Password').inputValue(), 'bad-pass');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: /user\s+Reader/ }).waitFor();
  assert.equal(posts, 2);
});

test('double submit issues one login request', async () => {
  const loginGate = defer();
  let posts = 0, header = '', payload = null;
  await page.route('**' + sessionPath, async route => {
    if (route.request().method() === 'GET') return route.fulfill(signedOut());
    posts += 1;
    header = route.request().headers()['x-datastream-test-login'];
    payload = route.request().postDataJSON();
    await loginGate.promise;
    return route.fulfill(json(200, devSession));
  });
  await page.goto('/');
  await openSignIn(page, 'dev', 'dev-secret');
  await page.evaluate(() => { const f = document.querySelector('.account-form'); f.requestSubmit(); f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  await nextPaint();
  assert.equal(posts, 1);
  assert.equal(header, '1');
  assert.deepEqual(payload, { username: 'dev', password: 'dev-secret' });
  loginGate.resolve();
  await page.getByRole('button', { name: /dev\s+Publisher/ }).waitFor();
});

test('late session responses cannot replace current identity', async () => {
  const lookupGate = defer();
  let gets = 0;
  await page.route('**' + sessionPath, async route => {
    const method = route.request().method();
    if (method === 'GET') {
      gets += 1;
      if (gets === 1) { await lookupGate.promise; return route.fulfill(json(200, userSession)); }
      return route.fulfill(json(404, { error: 'Local test sign-in is disabled.', code: 'not_found' }));
    }
    return route.fulfill(method === 'POST' ? json(200, devSession) : signedOut());
  });
  await page.goto('/');
  await openSignIn(page, 'dev', 'dev-secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: /dev\s+Publisher/ }).waitFor();
  lookupGate.resolve();
  await nextPaint();
  await page.getByRole('button', { name: /dev\s+Publisher/ }).waitFor();
  assert.equal(await page.getByRole('button', { name: /user\s+Reader/ }).count(), 0);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('button', { name: 'Account' }).waitFor();
});
