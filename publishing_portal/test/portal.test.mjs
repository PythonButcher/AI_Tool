import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const sessionPath = '/api/publishing/v1/test-session';
const reportsPath = '/api/publishing/v1/reports';
const devSession = { tenant_id: 'datastream-test', actor_id: 'dev', can_publish: true, csrf_token: 'dev-example' };
const userSession = { tenant_id: 'datastream-test', actor_id: 'user', can_publish: false, csrf_token: 'user-example' };

const LEDGER_ID = '11111111111111111111111111111111';
const LEDGER_VERSION = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const LEDGER_OLD_VERSION = 'dddddddddddddddddddddddddddddddd';
const CREDIT_ID = '22222222222222222222222222222222';
const CREDIT_VERSION = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const ARCHIVE_ID = '33333333333333333333333333333333';
const ARCHIVE_VERSION = 'cccccccccccccccccccccccccccccccc';
const MISSING_ID = '44444444444444444444444444444444';
const DENIED_ID = '55555555555555555555555555555555';
const EXCEL_FIXTURE_BYTES = Buffer.from('PK\x03\x04approved-november-ledger-fixture-bytes');

const sampleReports = [
  {
    schema_version: 1,
    publication_id: LEDGER_ID,
    version_id: LEDGER_VERSION,
    publisher_actor_id: 'dev',
    released_at: '2026-12-04T14:00:00+00:00',
    title: 'Approved November ledger',
    scope_label: 'Two approved ledger entries',
    as_of: '2026-11-30',
    source_app: 'devstream',
    has_snapshot: true,
    assets: [
      {
        asset_id: 'excel',
        kind: 'excel',
        filename: 'approved-november-ledger.xlsx',
        media_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        byte_length: 14820,
        sha256: '4f3c2b1a9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c8b7a6f5e4d3c2b',
      },
    ],
  },
  {
    schema_version: 1,
    publication_id: CREDIT_ID,
    version_id: CREDIT_VERSION,
    publisher_actor_id: 'dev',
    released_at: '2026-12-03T18:30:00+00:00',
    title: 'Vendor credit reconciliation',
    scope_label: 'Credit CR-9061 supporting schedule',
    as_of: '2026-12-02',
    source_app: 'slipstream',
    has_snapshot: false,
    assets: [
      {
        asset_id: 'rdl',
        kind: 'rdl',
        filename: 'vendor-credit-reconciliation.rdl',
        media_type: 'application/xml',
        byte_length: 6240,
        sha256: '9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b',
      },
    ],
  },
  {
    schema_version: 1,
    publication_id: ARCHIVE_ID,
    version_id: ARCHIVE_VERSION,
    publisher_actor_id: 'dev',
    released_at: '2026-11-20T09:15:00+00:00',
    title: 'Board summary archive',
    scope_label: 'Quarterly KPI table snapshot',
    as_of: '2026-10-31',
    source_app: 'portal',
    has_snapshot: true,
    assets: [],
  },
];

const ledgerReportDetail = {
  ...sampleReports[0],
  current_version_id: LEDGER_VERSION,
  snapshot: {
    schema_version: 1,
    asset_type: 'table',
    delivery_mode: 'snapshot',
    title: 'Approved November ledger',
    scope_label: 'Two approved ledger entries',
    as_of: '2026-11-30',
    columns: [
      { id: 'c1', label: 'Account', type: 'text' },
      { id: 'c2', label: 'Amount', type: 'decimal' },
      { id: 'c3', label: 'Posted', type: 'date' },
      { id: 'c4', label: 'Approved', type: 'boolean' },
    ],
    rows: [
      ['00019', '125.75', '2026-11-30', true],
      ['00020', '42.0050', '2026-11-29', null],
    ],
  },
  assets: [
    {
      ...sampleReports[0].assets[0],
      workbook: {
        sheets: [
          {
            name: 'Ledger',
            row_count: 310,
            column_count: 52,
            truncated: true,
            rows: [
              ['Account', 'Amount', 'As of', 'Computed'],
              ['00019', 12.5, '2026-11-30T00:00:00', null],
              ['00020', 2, '2026-11-29T00:00:00', null],
            ],
          },
          {
            name: 'Reference',
            row_count: 1,
            column_count: 2,
            truncated: false,
            rows: [['Currency', 'USD']],
          },
          {
            name: 'Hidden',
            row_count: null,
            column_count: null,
            rows: null,
          },
        ],
      },
    },
  ],
};

const ledgerOldReportDetail = {
  ...sampleReports[0],
  version_id: LEDGER_OLD_VERSION,
  current_version_id: LEDGER_VERSION,
  released_at: '2026-12-01T10:00:00+00:00',
  scope_label: 'Prior ledger revision',
  snapshot: {
    schema_version: 1,
    asset_type: 'table',
    delivery_mode: 'snapshot',
    title: 'Approved November ledger',
    scope_label: 'Prior ledger revision',
    as_of: '2026-11-30',
    columns: [
      { id: 'c1', label: 'Account', type: 'text' },
      { id: 'c2', label: 'Amount', type: 'decimal' },
    ],
    rows: [['00018', '10.00']],
  },
  assets: [],
};

const creditReportDetail = {
  ...sampleReports[1],
  current_version_id: CREDIT_VERSION,
  snapshot: null,
  assets: [
    {
      ...sampleReports[1].assets[0],
      definition: {
        schema_version: '2016',
        parameter_names: ['Period', 'VendorCode'],
      },
    },
  ],
};

const archiveRows = [
  ['00001', 10, '100.0000', '2026-10-31', true],
  ['00002', 2, '2.5000', '2026-10-02', false],
  ['00003', 3, '10.2500', '2026-10-15', true],
  ['00004', 4, '-5.7500', '2026-10-01', false],
  ['00005', 5, null, '2026-10-05', null],
  ...Array.from({ length: 25 }, (_, index) => {
    const n = index + 6;
    const code = String(n).padStart(5, '0');
    const day = String(Math.min(28, n)).padStart(2, '0');
    return [code, n, `${n * 3}.1250`, `2026-10-${day}`, n % 2 === 0];
  }),
];

const archiveReportDetail = {
  ...sampleReports[2],
  current_version_id: ARCHIVE_VERSION,
  snapshot: {
    schema_version: 1,
    asset_type: 'table',
    delivery_mode: 'snapshot',
    title: 'Board summary archive',
    scope_label: 'Quarterly KPI table snapshot',
    as_of: '2026-10-31',
    columns: [
      { id: 'code', label: 'Code', type: 'text' },
      { id: 'rank', label: 'Rank', type: 'integer' },
      { id: 'balance', label: 'Balance', type: 'decimal' },
      { id: 'period', label: 'Period', type: 'date' },
      { id: 'active', label: 'Active', type: 'boolean' },
    ],
    rows: archiveRows,
  },
  assets: [],
};

const sampleReportDetails = {
  [`/api/publishing/v1/reports/${LEDGER_ID}`]: ledgerReportDetail,
  [`/api/publishing/v1/reports/${LEDGER_ID}/versions/${LEDGER_VERSION}`]: ledgerReportDetail,
  [`/api/publishing/v1/reports/${LEDGER_ID}/versions/${LEDGER_OLD_VERSION}`]: ledgerOldReportDetail,
  [`/api/publishing/v1/reports/${CREDIT_ID}`]: creditReportDetail,
  [`/api/publishing/v1/reports/${CREDIT_ID}/versions/${CREDIT_VERSION}`]: creditReportDetail,
  [`/api/publishing/v1/reports/${ARCHIVE_ID}`]: archiveReportDetail,
  [`/api/publishing/v1/reports/${ARCHIVE_ID}/versions/${ARCHIVE_VERSION}`]: archiveReportDetail,
};

let server, browser, origin, context, page, errors;

const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
const signedOut = () => json(401, { error: 'A verified identity is required.', code: 'authentication_required' });
const defer = () => { let resolve; return { promise: new Promise(r => { resolve = r; }), resolve }; };
const heading = name => page.getByRole('heading', { name, level: 1 });
const nextPaint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));

async function assertFits() {
  await nextPaint();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'page fits viewport');
}

async function openSignIn(target, username, password) {
  await target.getByRole('button', { name: 'Account', exact: true }).click();
  await target.getByLabel('Username').fill(username);
  await target.getByLabel('Password').fill(password);
}

async function mockPortalApi(target, { session = userSession, reports = sampleReports, details = sampleReportDetails } = {}) {
  await target.route('**' + sessionPath, route => {
    const method = route.request().method();
    if (method === 'GET') return route.fulfill(session ? json(200, session) : signedOut());
    if (method === 'POST') return route.fulfill(json(200, session || devSession));
    return route.fulfill({ status: 204, body: '' });
  });
  await target.route('**' + reportsPath, route => route.fulfill(json(200, { reports })));
  await target.route('**/api/publishing/v1/reports/**', route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === `/api/publishing/v1/reports/${LEDGER_ID}/versions/${LEDGER_VERSION}/assets/excel`) {
      return route.fulfill({
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': 'attachment; filename=approved-november-ledger.xlsx',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, no-store',
        },
        body: EXCEL_FIXTURE_BYTES,
      });
    }
    const payload = details[pathname];
    if (payload) return route.fulfill(json(200, payload));
    return route.fulfill(json(404, { error: 'The requested release is unavailable.', code: 'release_not_found' }));
  });
  await target.route('**/api/publishing/v1/selections/devstream/*', route =>
    route.fulfill(json(200, {
      title: 'Browser test sales',
      fields: [{ name: 'Account', type: 'string' }, { name: 'Amount', type: 'number' }],
    })));
}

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
  context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 900 }, acceptDownloads: true });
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

test('Reports library renders real reports, filters, sorts, preserves URL filters on Back, and omits demo content', async () => {
  await mockPortalApi(page, { session: userSession, reports: sampleReports });
  await page.goto('/');
  await heading('Reports').waitFor();

  const region = page.getByRole('region', { name: 'Reports' });
  const list = region.getByRole('list', { name: 'Reports' });
  await list.waitFor();
  assert.equal(await list.getByRole('listitem').count(), 3);

  const initialTitles = await list.locator('h3 a').allTextContents();
  assert.deepEqual(initialTitles, [
    'Approved November ledger',
    'Vendor credit reconciliation',
    'Board summary archive',
  ]);

  const bodyText = await page.locator('body').innerText();
  for (const forbidden of [
    'Monthly Operating Expenses',
    'Featured report',
    'Sample workspace',
    'Catalog only',
    'Sample report',
    'Finance',
    'Operations',
    'Commercial',
  ]) {
    assert.equal(bodyText.includes(forbidden), false, 'unexpected sample content: ' + forbidden);
  }
  assert.equal(await page.getByRole('link', { name: 'Publish a Slipstream CSV' }).count(), 0);

  // Search by scope label
  const search = page.getByRole('searchbox', { name: 'Search reports' });
  await search.fill('CR-9061');
  assert.deepEqual(await list.locator('h3 a').allTextContents(), ['Vendor credit reconciliation']);
  await page.getByRole('button', { name: 'Clear search' }).click();
  assert.equal(await list.getByRole('listitem').count(), 3);

  // Format filter (multi-format report matches both Excel and Table snapshot)
  const formatFilter = page.getByRole('combobox', { name: 'Filter by format' });
  await formatFilter.selectOption('excel');
  assert.deepEqual(await list.locator('h3 a').allTextContents(), ['Approved November ledger']);
  await formatFilter.selectOption('rdl');
  assert.deepEqual(await list.locator('h3 a').allTextContents(), ['Vendor credit reconciliation']);
  await formatFilter.selectOption('snapshot');
  assert.deepEqual(await list.locator('h3 a').allTextContents(), [
    'Approved November ledger',
    'Board summary archive',
  ]);
  await formatFilter.selectOption('all');

  // Source filter
  const sourceFilter = page.getByRole('combobox', { name: 'Filter by source' });
  await sourceFilter.selectOption('slipstream');
  assert.deepEqual(await list.locator('h3 a').allTextContents(), ['Vendor credit reconciliation']);
  await sourceFilter.selectOption('all');

  // Sorting alternatives
  const sortSelect = page.getByRole('combobox', { name: 'Sort reports' });
  await sortSelect.selectOption('oldest');
  assert.deepEqual(await list.locator('h3 a').allTextContents(), [
    'Board summary archive',
    'Vendor credit reconciliation',
    'Approved November ledger',
  ]);
  await sortSelect.selectOption('title');
  assert.deepEqual(await list.locator('h3 a').allTextContents(), [
    'Approved November ledger',
    'Board summary archive',
    'Vendor credit reconciliation',
  ]);
  await sortSelect.selectOption('newest');

  // Navigate to a real publication and confirm Back restores filters
  await search.fill('ledger');
  await formatFilter.selectOption('excel');
  await sourceFilter.selectOption('devstream');
  await region.getByRole('link', { name: 'Approved November ledger' }).click();
  await heading('Approved November ledger').waitFor();
  assert.equal(new URL(page.url()).pathname, '/publications/' + LEDGER_ID);
  await page.getByRole('cell', { name: '125.75', exact: true }).waitFor();

  await page.goBack();
  await heading('Reports').waitFor();
  assert.equal(await search.inputValue(), 'ledger');
  assert.equal(await formatFilter.inputValue(), 'excel');
  assert.equal(await sourceFilter.inputValue(), 'devstream');

  // No-matches state and Clear filters
  await search.fill('zz-no-match');
  await page.getByRole('heading', { name: 'No matching reports' }).waitFor();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  assert.equal(await list.getByRole('listitem').count(), 3);

  // Unknown filter values fall back safely to defaults
  await page.goto('/?format=bogus&source=unknown&sort=unsupported');
  await heading('Reports').waitFor();
  assert.equal(await formatFilter.inputValue(), 'all');
  assert.equal(await sourceFilter.inputValue(), 'all');
  assert.equal(await sortSelect.inputValue(), 'newest');
  assert.equal(await list.getByRole('listitem').count(), 3);

  // Disabled demo route recovers to Reports
  await page.goto('/reports/monthly-operating-expenses');
  await heading('Report unavailable').waitFor();
  await page.getByRole('link', { name: 'Back to Reports' }).click();
  await heading('Reports').waitFor();
});

test('distinguishes checking sign-in, signed out, loading, empty, expired session, and service error with retry', async () => {
  const sessionGate = defer();
  const loadingGate = defer();
  let sessionMode = 'pending';
  let reportAttempt = 0;

  await page.route('**' + sessionPath, async route => {
    const method = route.request().method();
    if (method === 'GET') {
      if (sessionMode === 'pending') {
        await sessionGate.promise;
        return route.fulfill(signedOut());
      }
      if (sessionMode === 'unavailable') return route.abort('failed');
      return route.fulfill(sessionMode === 'signed-in' ? json(200, userSession) : signedOut());
    }
    if (method === 'POST') {
      sessionMode = 'signed-in';
      return route.fulfill(json(200, userSession));
    }
    return route.fulfill({ status: 204, body: '' });
  });

  await page.route('**' + reportsPath, async route => {
    reportAttempt += 1;
    if (reportAttempt === 1) {
      await loadingGate.promise;
      return route.fulfill(json(200, { reports: [] }));
    }
    if (reportAttempt === 2) {
      return route.fulfill(json(401, { error: 'Your session expired.', code: 'authentication_required' }));
    }
    if (reportAttempt === 3) {
      return route.fulfill(json(503, { error: 'Private release storage is unavailable.', code: 'storage_unavailable' }));
    }
    return route.fulfill(json(200, { reports: [sampleReports[0]] }));
  });

  // Checking sign-in
  await page.goto('/');
  await page.getByRole('heading', { name: 'Checking sign-in…' }).waitFor();
  sessionGate.resolve();

  // Signed-out state and Account entry
  await page.getByRole('heading', { name: 'Sign in to view Reports' }).waitFor();
  await openSignIn(page, 'user', 'user-secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: /user\s+Reader/ }).waitFor();
  await page.keyboard.press('Escape');

  // Report-list loading -> empty
  await page.getByText('Loading reports…').waitFor();
  loadingGate.resolve();
  await page.getByRole('heading', { name: 'No reports shared yet' }).waitFor();

  // Refresh -> 401 expired session
  await page.getByRole('button', { name: 'Refresh reports' }).click();
  await page.getByRole('heading', { name: 'Session expired' }).waitFor();
  await page.getByRole('alert').getByText('Your session expired.').waitFor();

  // Retry -> 503 service error
  await page.getByRole('button', { name: 'Retry' }).click();
  await page.getByRole('heading', { name: 'Reports service unavailable' }).waitFor();
  await page.getByRole('alert').getByText('Private release storage is unavailable.').waitFor();

  // Retry -> 200 recovery
  await page.getByRole('button', { name: 'Retry' }).click();
  await page.getByRole('link', { name: 'Approved November ledger' }).waitFor();
});

test('late report responses from a previous account cannot overwrite the new identity', async () => {
  const staleUserReports = defer();
  let active = userSession;

  await page.route('**' + sessionPath, route => {
    const method = route.request().method();
    if (method === 'GET') return route.fulfill(active ? json(200, active) : signedOut());
    if (method === 'DELETE') {
      active = null;
      return route.fulfill({ status: 204, body: '' });
    }
    active = devSession;
    return route.fulfill(json(200, devSession));
  });

  await page.route('**' + reportsPath, async route => {
    if (active?.actor_id === 'user') {
      await staleUserReports.promise;
      return route.fulfill(json(200, { reports: [sampleReports[1]] }));
    }
    return route.fulfill(json(200, { reports: [sampleReports[0]] }));
  });

  await page.goto('/');
  await page.getByText('Loading reports…').waitFor();
  await page.getByRole('button', { name: /user\s+Reader/ }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByLabel('Username').fill('dev');
  await page.getByLabel('Password').fill('dev-secret');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Approved November ledger' }).waitFor();

  staleUserReports.resolve();
  await nextPaint();
  await page.getByRole('link', { name: 'Approved November ledger' }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Vendor credit reconciliation' }).count(), 0);
});

test('preserves publisher Slipstream CSV entry, dataset publish route, Hub link, pinned publication and theme storage fallback', async () => {
  await mockPortalApi(page, { session: devSession, reports: sampleReports });
  await page.goto('/');
  await heading('Reports').waitFor();

  const hubLink = page.getByRole('link', { name: 'Datastream hub' });
  assert.match(await hubLink.getAttribute('href'), /^http:\/\/127\.0\.0\.1:\d+\/$/);

  await page.getByRole('link', { name: 'Publish a Slipstream CSV' }).click();
  await heading('Publish a Slipstream CSV').waitFor();
  assert.equal(new URL(page.url()).pathname, '/publish');

  await page.goto('/publish?dataset=demo-sales');
  await heading('Publish Devstream data').waitFor();
  await page.getByLabel('Report title').waitFor();

  await page.goto(`/publications/${LEDGER_ID}/versions/${LEDGER_VERSION}`);
  await heading('Approved November ledger').waitFor();
  await page.getByRole('cell', { name: '125.75', exact: true }).waitFor();

  const blocked = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 900 } });
  const blockedPage = await blocked.newPage();
  await blocked.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Disabled', 'SecurityError'); } });
  });
  await mockPortalApi(blockedPage, { session: userSession, reports: sampleReports });
  await blockedPage.goto('/');
  await blockedPage.getByRole('button', { name: 'Switch to light theme' }).click();
  assert.equal(await blockedPage.locator('html').getAttribute('data-theme'), 'light');
  await blockedPage.reload();
  assert.equal(await blockedPage.locator('html').getAttribute('data-theme'), 'dark');
  await blocked.close();
});

test('desktop and narrow layouts fit in both themes; mobile navigation and keyboard focus work', async () => {
  await mockPortalApi(page, { session: devSession, reports: sampleReports });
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
      await heading('Reports').waitFor();
      await page.getByRole('link', { name: 'Approved November ledger' }).waitFor();
      await assertFits();
      await page.goto('/publications/' + LEDGER_ID);
      await heading('Approved November ledger').waitFor();
      await page.getByRole('cell', { name: '125.75', exact: true }).waitFor();
      await assertFits();
      if (width === 320) {
        const menu = page.getByRole('button', { name: 'Workspace navigation' });
        await menu.click();
        assert.equal(await menu.getAttribute('aria-expanded'), 'true');
        await page.getByRole('link', { name: 'Publish CSV' }).press('Enter');
        await heading('Publish a Slipstream CSV').waitFor();
        assert.equal(await menu.getAttribute('aria-expanded'), 'false');
        await menu.click();
        await page.keyboard.press('Escape');
        assert.equal(await menu.evaluate(el => el === document.activeElement), true);
      }
    }
  }

  // Visible keyboard focus on primary report link
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await heading('Reports').waitFor();
  const reportLink = page.getByRole('link', { name: 'Approved November ledger' });
  await reportLink.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  assert.equal(
    await reportLink.evaluate(el => el === document.activeElement && getComputedStyle(el).outlineStyle === 'solid'),
    true,
  );
  await page.keyboard.press('Enter');
  await heading('Approved November ledger').waitFor();
});

test('account sign-in, sign-out non-overlap, failed retry, double submit, and late session guards remain intact', async () => {
  const loginGate = defer(), signOutGate = defer();
  let posts = 0, deletes = 0, refreshed = false;
  const csrfHeaders = [];

  await page.route('**' + sessionPath, async route => {
    const method = route.request().method();
    if (method === 'GET') {
      return route.fulfill(refreshed ? json(200, { ...devSession, csrf_token: 'dev-fresh' }) : signedOut());
    }
    if (method === 'POST') {
      posts += 1;
      if (posts === 1) return route.fulfill(json(401, { error: 'Test credentials were rejected.', code: 'invalid_test_credentials' }));
      await loginGate.promise;
      return route.fulfill(json(200, devSession));
    }
    deletes += 1;
    csrfHeaders.push(route.request().headers()['x-datastream-csrf']);
    if (deletes === 1) {
      await signOutGate.promise;
      return route.fulfill(json(403, { error: 'Refresh your session and try again.', code: 'csrf_required' }));
    }
    return route.fulfill({ status: 204, body: '' });
  });
  await page.route('**' + reportsPath, route => route.fulfill(json(200, { reports: sampleReports })));

  await page.goto('/');
  await openSignIn(page, 'dev', 'bad-pass');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('alert').getByText('Test credentials were rejected.').waitFor();
  assert.equal(posts, 1);

  await page.getByLabel('Password').fill('dev-secret');
  await page.evaluate(() => {
    const f = document.querySelector('.account-form');
    f.requestSubmit();
    f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await nextPaint();
  assert.equal(posts, 2);
  assert.equal(await page.getByRole('button', { name: 'Signing in…' }).isDisabled(), true);

  loginGate.resolve();
  await page.getByRole('button', { name: /dev\s+Publisher/ }).waitFor();
  assert.equal(
    await page.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage))
      .then(s => s.includes('dev-example') || s.includes('dev-secret')),
    false,
  );

  await page.getByRole('button', { name: 'Sign out' }).click();
  assert.equal(await page.getByRole('button', { name: 'Signing out…' }).isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Refresh session' }).isDisabled(), true);
  signOutGate.resolve();
  await page.getByRole('alert').getByText('Refresh your session and try again.').waitFor();

  refreshed = true;
  await page.getByRole('button', { name: 'Refresh session' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('button', { name: 'Account', exact: true }).waitFor();
  assert.deepEqual(csrfHeaders, ['dev-example', 'dev-fresh']);
});

test('report detail shows provenance, stable and pinned links, snapshot and workbook sheets, clipped/unavailable notices, and RDL metadata', async () => {
  await mockPortalApi(page, { session: userSession, reports: sampleReports });
  await page.goto('/publications/' + LEDGER_ID);
  await heading('Approved November ledger').waitFor();

  assert.equal(await page.title(), 'Approved November ledger · Datastream Publishing Portal');
  await page.getByText('Two approved ledger entries').waitFor();
  await page.getByText('Devstream').first().waitFor();
  await page.getByText('Nov 30, 2026').first().waitFor();
  await page.getByText('Dec 4, 2026 · 14:00 UTC').waitFor();

  // Approved snapshot preserves leading-zero text and decimal precision and labels control scope
  await page.getByRole('cell', { name: '00019', exact: true }).waitFor();
  await page.getByRole('cell', { name: '42.0050', exact: true }).waitFor();
  await page.getByText(/Controls below sort and filter all 2 rows in the approved snapshot/).waitFor();

  // Switch to Excel workbook sheet Ledger (clipped preview)
  await page.getByRole('tab', { name: /Ledger/ }).click();
  await page.getByText(/Clipped workbook preview: showing the first 3 of 310 rows and 4 of 52 columns/).waitFor();
  await page.getByText(/Controls below apply only to the available workbook preview/).waitFor();
  await page.getByRole('cell', { name: '00019', exact: true }).waitFor();
  await page.getByRole('cell', { name: '12.5', exact: true }).waitFor();
  await page.getByRole('cell', { name: '—', exact: true }).first().waitFor();

  // Switch to Reference sheet and unavailable Hidden sheet
  await page.getByRole('tab', { name: /Reference/ }).click();
  await page.getByRole('cell', { name: 'Currency', exact: true }).waitFor();
  await page.getByRole('cell', { name: 'USD', exact: true }).waitFor();

  await page.getByRole('tab', { name: /Hidden/ }).click();
  await page.getByRole('heading', { name: 'Worksheet preview unavailable' }).waitFor();
  await page.getByText(/cannot be previewed in the Portal/).waitFor();

  // Follow exact-version pinned link and verify historical pinned link notice + return to stable link
  const pinnedLink = page.getByRole('link', { name: 'Link to this version', exact: true });
  assert.equal(await pinnedLink.getAttribute('href'), `/publications/${LEDGER_ID}/versions/${LEDGER_VERSION}`);
  await pinnedLink.click();
  assert.equal(new URL(page.url()).pathname, `/publications/${LEDGER_ID}/versions/${LEDGER_VERSION}`);
  await page.getByText('Pinned version · Current').waitFor();

  await page.goto(`/publications/${LEDGER_ID}/versions/${LEDGER_OLD_VERSION}`);
  await heading('Approved November ledger').waitFor();
  await page.getByText('Pinned historical version').waitFor();
  await page.getByText(/A newer release/).waitFor();
  await page.getByRole('cell', { name: '00018', exact: true }).waitFor();
  await page.getByRole('link', { name: 'Current release', exact: true }).click();
  assert.equal(new URL(page.url()).pathname, `/publications/${LEDGER_ID}`);
  await page.getByRole('cell', { name: '125.75', exact: true }).waitFor();

  // Manual-copy fallback exposes a selectable URL when clipboard permission is unavailable
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')) },
    });
  });
  await page.getByRole('button', { name: 'Copy stable link', exact: true }).click();
  const manualCopyInput = page.getByLabel('Clipboard unavailable. Copy the stable link below:');
  await manualCopyInput.waitFor();
  assert.equal(await manualCopyInput.inputValue(), `${origin}/publications/${LEDGER_ID}`);
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
  assert.equal(await manualCopyInput.count(), 0);

  // RDL-only report shows schema version, parameter names, and Portal definition explanation
  await page.goto(`/publications/${CREDIT_ID}`);
  await heading('Vendor credit reconciliation').waitFor();
  await page.getByText('SSRS 2016').first().waitFor();
  const paramList = page.getByRole('list', { name: 'RDL parameters' });
  await paramList.getByText('Period', { exact: true }).waitFor();
  await paramList.getByText('VendorCode', { exact: true }).waitFor();
  await page.getByText(/compatible Reporting Services tool to run queries and render the report layout/).waitFor();
});

test('supports bounded paging, type-aware decimal sorting, and row filtering on report previews', async () => {
  await mockPortalApi(page, { session: userSession, reports: sampleReports });
  await page.goto('/publications/' + ARCHIVE_ID);
  await heading('Board summary archive').waitFor();

  // Bounded paging defaults to 25 rows per page
  await page.getByText('Showing 1–25 of 30 rows in approved snapshot').waitFor();
  assert.equal(await page.locator('tbody tr').count(), 25);

  await page.getByRole('button', { name: 'Next page' }).click();
  await page.getByText('Showing 26–30 of 30 rows in approved snapshot').waitFor();
  assert.equal(await page.locator('tbody tr').count(), 5);

  await page.getByRole('button', { name: 'Previous page' }).click();
  await page.getByText('Showing 1–25 of 30 rows in approved snapshot').waitFor();

  // Type-aware decimal sort preserves exact strings and sorts numerically (-5.7500 < 2.5000 < 10.2500)
  await page.getByRole('button', { name: /Balance/ }).click();
  const firstFourBalances = await page.locator('tbody tr td:nth-child(3)').evaluateAll(
    cells => cells.slice(0, 4).map(cell => cell.textContent?.trim()),
  );
  assert.deepEqual(firstFourBalances, ['-5.7500', '2.5000', '10.2500', '18.1250']);

  // Null values remain at the end even when sorting ascending
  await page.getByRole('button', { name: 'Next page' }).click();
  const lastBalance = await page.locator('tbody tr:last-child td:nth-child(3)').textContent();
  assert.equal(lastBalance?.trim(), '—');

  // Column-scoped filtering narrows results and Reset restores all 30 rows
  await page.getByRole('combobox', { name: 'Filter column' }).selectOption('0');
  await page.getByRole('searchbox', { name: 'Filter approved snapshot rows' }).fill('00002');
  await page.getByText('Showing 1–1 of 1 row (filtered from 30) in approved snapshot').waitFor();
  await page.getByRole('cell', { name: '2.5000', exact: true }).waitFor();

  await page.getByRole('button', { name: 'Reset' }).click();
  await page.getByText('Showing 1–25 of 30 rows in approved snapshot').waitFor();
});

test('serves pinned download links, safe identical 404 for missing/denied, 401/503 recovery, and stale-response cancellation', async () => {
  await mockPortalApi(page, { session: userSession, reports: sampleReports });

  // Stable browser URL still uses exact version_id from detail response for asset download
  await page.goto('/publications/' + LEDGER_ID);
  await heading('Approved November ledger').waitFor();
  const downloadLink = page.getByRole('link', { name: 'Download approved-november-ledger.xlsx' });
  const expectedAssetPath = `/api/publishing/v1/reports/${LEDGER_ID}/versions/${LEDGER_VERSION}/assets/excel`;
  assert.equal(await downloadLink.getAttribute('href'), expectedAssetPath);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    downloadLink.click(),
  ]);
  assert.equal(download.suggestedFilename(), 'approved-november-ledger.xlsx');
  const downloadedPath = await download.path();
  assert.ok(downloadedPath);
  assert.deepEqual(await readFile(downloadedPath), EXCEL_FIXTURE_BYTES);

  // Missing and denied reports show the exact same safe unavailable state
  await page.goto('/publications/' + MISSING_ID);
  await heading('Report unavailable').waitFor();
  const missingAlert = await page.getByRole('alert').textContent();
  assert.equal(missingAlert?.trim(), 'The requested release is unavailable.');

  await page.goto('/publications/' + DENIED_ID);
  await heading('Report unavailable').waitFor();
  const deniedAlert = await page.getByRole('alert').textContent();
  assert.equal(deniedAlert?.trim(), missingAlert?.trim());

  // 401 prompts sign-in, 503 exposes retry, and late stale route response cannot overwrite new route
  const staleGate = defer();
  let failureAttempt = 0;
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.route('**' + sessionPath, route => route.fulfill(json(200, userSession)));
  await page.route('**' + reportsPath, route => route.fulfill(json(200, { reports: sampleReports })));
  await page.route('**/api/publishing/v1/reports/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === `/api/publishing/v1/reports/${ARCHIVE_ID}`) {
      failureAttempt += 1;
      if (failureAttempt === 1) {
        return route.fulfill(json(401, { error: 'Your session expired.', code: 'authentication_required' }));
      }
      if (failureAttempt === 2) {
        return route.fulfill(json(503, { error: 'Private release storage is unavailable.', code: 'storage_unavailable' }));
      }
      return route.fulfill(json(200, archiveReportDetail));
    }
    if (pathname === `/api/publishing/v1/reports/${LEDGER_ID}`) {
      await staleGate.promise;
      try {
        await route.fulfill(json(200, ledgerReportDetail));
      } catch {
        // The stale detail request is expected to be aborted on navigation.
      }
      return;
    }
    if (pathname === `/api/publishing/v1/reports/${CREDIT_ID}`) {
      return route.fulfill(json(200, creditReportDetail));
    }
    return route.fulfill(json(404, { error: 'The requested release is unavailable.', code: 'release_not_found' }));
  });

  await page.goto('/publications/' + ARCHIVE_ID);
  await heading('Session expired').waitFor();
  await page.getByRole('button', { name: 'Sign in again' }).waitFor();

  await page.getByRole('button', { name: 'Retry' }).click();
  await heading('Report service unavailable').waitFor();
  await page.getByRole('alert').getByText('Private release storage is unavailable.').waitFor();

  await page.getByRole('button', { name: 'Retry' }).click();
  await heading('Board summary archive').waitFor();

  // Start slow LEDGER_ID fetch, navigate via SPA to CREDIT_ID before it finishes, then release stale response
  await page.goto('/publications/' + LEDGER_ID);
  await page.getByText('Loading report…').waitFor();
  await page.getByRole('link', { name: 'Back to Reports' }).click();
  await heading('Reports').waitFor();
  await page.getByRole('link', { name: 'Vendor credit reconciliation' }).click();
  await heading('Vendor credit reconciliation').waitFor();
  staleGate.resolve();
  await nextPaint();
  await heading('Vendor credit reconciliation').waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Approved November ledger', level: 1 }).count(), 0);
});

test('KPI format summary cards, quick-download row links, and direct Excel/RDL Publish Report flow work end to end', async () => {
  await mockPortalApi(page, { session: devSession, reports: sampleReports });
  const reviewRequests = [];
  const releaseRequests = [];

  await page.route('**/api/publishing/v1/reports/review', route => {
    reviewRequests.push({
      csrf: route.request().headers()['x-datastream-csrf'],
    });
    return route.fulfill(json(200, {
      package: {
        title: 'Direct Upload Pack',
        scope_label: 'Direct portal upload',
        as_of: '2026-12-05',
        source_app: 'portal',
      },
      view_actor_ids: ['user'],
      assets: [
        {
          asset_id: 'excel',
          kind: 'excel',
          filename: 'pack.xlsx',
          media_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          byte_length: EXCEL_FIXTURE_BYTES.length,
          sha256: 'a'.repeat(64),
          workbook: { sheets: [{ name: 'Summary', row_count: 10, column_count: 4, truncated: false }] },
        },
      ],
      snapshot_sha256: null,
      review_token: 'b'.repeat(64),
    }));
  });

  await page.route('**/api/publishing/v1/reports/releases', route => {
    releaseRequests.push({
      csrf: route.request().headers()['x-datastream-csrf'],
      idempotencyKey: route.request().headers()['idempotency-key'],
    });
    return route.fulfill(json(201, {
      schema_version: 1,
      publication_id: LEDGER_ID,
      version_id: LEDGER_VERSION,
      publisher_actor_id: 'dev',
      released_at: '2026-12-05T02:00:00Z',
    }));
  });

  await page.goto('/');
  await heading('Reports').waitFor();

  // KPI format cards toggle format filters live
  const kpiGroup = page.getByRole('group', { name: 'Report format summary' });
  await kpiGroup.getByRole('button', { name: /Excel workbooks/ }).click();
  const list = page.getByRole('region', { name: 'Reports' }).getByRole('list', { name: 'Reports' });
  assert.deepEqual(await list.locator('h3 a').allTextContents(), ['Approved November ledger']);

  // Direct quick-download link on the report list row delivers exact bytes
  const quickDownload = list.getByRole('link', { name: 'Download approved-november-ledger.xlsx' });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    quickDownload.click(),
  ]);
  assert.equal(download.suggestedFilename(), 'approved-november-ledger.xlsx');
  assert.deepEqual(await readFile(await download.path()), EXCEL_FIXTURE_BYTES);

  // Navigate to direct Excel/RDL publisher
  await page.getByRole('link', { name: 'Publish Excel / RDL' }).click();
  await heading('Publish Excel or RDL report').waitFor();
  await page.getByLabel('Report title').fill('Direct Upload Pack');
  await page.getByLabel('Choose .xlsx file').setInputFiles({
    name: 'pack.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: EXCEL_FIXTURE_BYTES,
  });

  await page.getByRole('button', { name: 'Validate & preview release' }).click();
  await page.getByText('Worksheets: Summary').waitFor();
  assert.equal(reviewRequests.length, 1);
  assert.equal(reviewRequests[0].csrf, 'dev-example');

  await page.getByRole('button', { name: 'Approve & release report' }).click();
  await heading('Report published').waitFor();
  assert.equal(releaseRequests.length, 1);
  assert.equal(releaseRequests[0].csrf, 'dev-example');
  assert.ok(releaseRequests[0].idempotencyKey);

  const openCurrent = page.getByRole('link', { name: 'Open current release' });
  assert.equal(await openCurrent.getAttribute('href'), `/publications/${LEDGER_ID}`);
});

test('Dashboards workspace renders live KPI summaries, interactive report breakdown, and fits desktop and mobile viewports', async () => {
  await mockPortalApi(page, { session: userSession, reports: sampleReports });
  await page.goto('/');
  await page.getByRole('link', { name: 'Dashboards' }).click();
  await heading('Dashboards').waitFor();
  assert.equal(new URL(page.url()).pathname, '/dashboards');

  // Auto-selects the newest tabular report and aggregates real approved rows (125.75 + 42.005 = 167.76)
  await page.getByRole('heading', { name: 'Approved November ledger', level: 2 }).waitFor();
  await page.getByText('167.76').waitFor();
  await page.getByRole('list', { name: 'Metric breakdown' }).getByText('00019').waitFor();

  // Switch active dashboard source to Board summary archive and verify live update
  await page.getByLabel('Active dashboard source').selectOption(ARCHIVE_ID);
  await page.getByRole('heading', { name: 'Board summary archive', level: 2 }).waitFor();

  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await assertFits();
  }
});
