import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import axios from 'axios';
import { WarehouseProvider } from '../../context/WarehouseContext';
import { WindowProvider } from '../../context/WindowContext';
import DataHubWindow from '../database/DataHubWindow';
import AnalyticsShell from '../analytics/AnalyticsShell';
import { STORAGE_KEY, emptyWorkspace } from '../analytics/analyticsStorage';
import { defaultAnalysis, inlineIdentity } from '../analytics/analyticsModel';
import ReportPublishDialog from './ReportPublishDialog';

let mockAccountValue = null;

jest.mock('axios', () => ({ get: jest.fn(), delete: jest.fn(), post: jest.fn() }));
jest.mock('../../components/layout/DatastreamAccount', () => ({
  useDatastreamAccount: () => mockAccountValue,
}));

const mockInlineRows = [
  { account: '00047', amount: 125.75, booked: '2026-11-30' },
];
jest.mock('../../context/DataContext', () => ({
  DataContext: require('react').createContext({}),
  normalizeDatasetRows: value => value,
  useActiveDataset: () => mockInlineRows,
  useSemanticModel: () => null,
}));
jest.mock('../analytics/AnalyticsResult', () => ({ result }) => (
  <div data-testid="analytics-result">{result ? `rows:${result.rows?.length ?? 0}` : 'No result'}</div>
));
jest.mock('../charts/SmartChartWindow', () => () => null);
jest.mock('../dashboard/KpiCardWindow', () => () => null);

const DEV_ACCOUNT = {
  status: 'ready',
  portalUrl: 'http://localhost:5174/',
  session: {
    tenant_id: 'datastream-test',
    actor_id: 'dev',
    can_publish: true,
    csrf_token: 'csrf-dev-token',
  },
};

const USER_ACCOUNT = {
  status: 'ready',
  portalUrl: 'http://localhost:5174/',
  session: {
    tenant_id: 'datastream-test',
    actor_id: 'user',
    can_publish: false,
    csrf_token: 'csrf-user-token',
  },
};

const DATASET_FIELDS_RESPONSE = {
  title: 'Approved Ledger',
  fields: [
    { name: 'account', type: 'text' },
    { name: 'amount', type: 'decimal' },
    { name: 'booked', type: 'date' },
    { name: 'scope', type: 'text' },
  ],
};

function makeReviewResponse(overrides = {}) {
  return {
    review_id: 'rev-1111',
    expires_at: Math.floor(Date.now() / 1000) + 1800,
    package: {
      title: 'Approved Ledger',
      scope_label: 'Selected Devstream dataset',
      as_of: '2026-11-30',
      source_app: 'devstream',
    },
    view_actor_ids: ['user'],
    selection: {
      kind: 'datahub',
      source_revision: 'a'.repeat(64),
      saved_revision: 2,
      result_fingerprint: 'b'.repeat(64),
      filters: [{ field: 'scope', operator: 'eq', value: 'approved' }],
      period: null,
      offset: 0,
      total_result_rows: 102,
    },
    columns: [
      { field: 'account', id: 'column-1', label: 'account', type: 'text' },
      { field: 'amount', id: 'column-2', label: 'amount', type: 'decimal' },
      { field: 'booked', id: 'column-3', label: 'booked', type: 'date' },
    ],
    preview: {
      offset: 0,
      row_count: 102,
      next_offset: 100,
      rows: [
        ['00047', '125.75', '2026-11-30'],
        ['00048', null, '2026-12-01'],
      ],
    },
    include_snapshot: false,
    snapshot_sha256: null,
    assets: [
      {
        asset_id: 'excel',
        kind: 'excel',
        filename: 'Report.xlsx',
        media_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        byte_length: 8420,
        sha256: 'c'.repeat(64),
        workbook: { sheets: [{ name: 'Report', row_count: 103, column_count: 3, truncated: false }] },
      },
    ],
    ...overrides,
  };
}

function makeReceiptResponse(overrides = {}) {
  return {
    schema_version: 1,
    publication_id: '11111111111111111111111111111111',
    version_id: '22222222222222222222222222222222',
    publisher_actor_id: 'dev',
    released_at: '2026-12-05T01:00:00Z',
    stable_url: 'http://localhost:5174/publications/11111111111111111111111111111111',
    pinned_url: 'http://localhost:5174/publications/11111111111111111111111111111111/versions/22222222222222222222222222222222',
    ...overrides,
  };
}

function jsonResponse(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    text: async () => (body === null ? '' : JSON.stringify(body)),
    json: async () => body,
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  jest.resetAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  mockAccountValue = DEV_ACCOUNT;
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('preserves existing snapshot and Analytics actions', async () => {
  axios.get.mockResolvedValue({
    data: {
      datasets: [
        { dataset_id: 'ledger-1', name: 'Ledger', kind: 'source', revision: 1, row_count: 10 },
      ],
    },
  });
  global.fetch = jest.fn(async url => {
    if (String(url).includes('/api/publishing/v1/devstream-reports/datasets/ledger-1')) {
      return jsonResponse(200, DATASET_FIELDS_RESPONSE);
    }
    if (String(url).includes('/api/datahub/list')) {
      return jsonResponse(200, []);
    }
    if (String(url).includes('/api/analytics/query')) {
      return jsonResponse(200, {
        fields: [{ name: 'account', type: 'string' }, { name: 'amount', type: 'number' }],
        metrics: [],
        columns: ['account', 'amount'],
        rows: [{ account: '00047', amount: 125.75 }],
        total_result_rows: 1,
        offset: 0,
        truncated: false,
        filters: [],
        period: null,
        result_fingerprint: 'f'.repeat(64),
        executed_at: '2026-12-05T00:00:00Z',
      });
    }
    return jsonResponse(200, {});
  });

  // 1. Data Hub preserves legacy "Publish selected dataset" link alongside the new report flow
  const dataHubView = render(
    <WarehouseProvider>
      <DataHubWindow onUpload={jest.fn()} onOpenDataset={jest.fn()} />
    </WarehouseProvider>,
  );
  const selectBtn = await screen.findByRole('button', { name: 'View details for Ledger (ledger-1)' });
  fireEvent.click(selectBtn);

  const legacySnapshotLink = screen.getByRole('link', { name: /Publish selected dataset/i });
  expect(legacySnapshotLink).toHaveAttribute('href', 'http://localhost:5174/publish?dataset=ledger-1');

  const newReportBtn = screen.getByRole('button', { name: /Publish Excel \/ RDL report/i });
  fireEvent.click(newReportBtn);
  const dialog = await screen.findByRole('dialog', { name: 'Publish report to Portal' });
  expect(within(dialog).getByText(/Saved dataset: Ledger/)).toBeVisible();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  dataHubView.unmount();

  // 2. Analytics preserves Export result CSV alongside the new Publish report action
  const workspace = emptyWorkspace();
  workspace.lastView = 'explore';
  workspace.drafts.current = {
    config: defaultAnalysis({ kind: 'inline', id: inlineIdentity(mockInlineRows), name: 'Ledger' }),
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(workspace));

  render(
    <WindowProvider>
      <AnalyticsShell />
    </WindowProvider>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Run analysis' }));
  await waitFor(() => expect(screen.getByTestId('analytics-result')).toHaveTextContent('rows:1'));

  const publishFromBar = screen.getByRole('button', { name: 'Publish report' });
  expect(publishFromBar).toBeEnabled();

  fireEvent.click(screen.getByRole('button', { name: 'Reports' }));
  expect(screen.getByRole('button', { name: 'Export result CSV' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Export report PDF' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Publish report to Portal' })).toBeEnabled();
});

test('reviews and releases a Data Hub Excel workbook with filters, literal values, and row pagination', async () => {
  const requests = [];
  global.fetch = jest.fn(async (url, options = {}) => {
    requests.push({ url: String(url), method: options.method || 'GET', headers: options.headers, body: options.body });
    if (String(url).endsWith('/datasets/ledger-1')) {
      return jsonResponse(200, DATASET_FIELDS_RESPONSE);
    }
    if (String(url).endsWith('/review')) {
      return jsonResponse(200, makeReviewResponse());
    }
    if (String(url).includes('/reviews/rev-1111/rows?offset=100')) {
      return jsonResponse(200, {
        offset: 100,
        row_count: 102,
        next_offset: null,
        rows: [['00049', '999.00', '2026-12-02']],
      });
    }
    if (String(url).endsWith('/reviews/rev-1111/release')) {
      return jsonResponse(201, makeReceiptResponse());
    }
    return jsonResponse(404, { code: 'not_found', error: 'Unexpected path' });
  });

  render(
    <ReportPublishDialog
      open
      onClose={jest.fn()}
      sourceRequest={{ kind: 'datahub', datasetId: 'ledger-1', datasetName: 'Approved Ledger', revision: 2 }}
    />,
  );

  await screen.findByLabelText('Include column account');

  // Add a Data Hub structured filter
  fireEvent.click(screen.getByRole('button', { name: 'Add filter' }));
  fireEvent.change(screen.getByLabelText('Filter 1 field'), { target: { value: 'scope' } });
  fireEvent.change(screen.getByLabelText('Filter 1 value'), { target: { value: 'approved' } });

  fireEvent.click(screen.getByRole('button', { name: 'Review report' }));

  // Verify literal values and server-confirmed review
  expect(await screen.findByRole('cell', { name: '00047' })).toBeVisible();
  expect(screen.getByRole('cell', { name: '125.75' })).toBeVisible();
  expect(screen.getByRole('cell', { name: '2026-11-30' })).toBeVisible();
  expect(screen.getByText('Report.xlsx')).toBeVisible();
  expect(screen.getByText('Showing rows 1–2 of 102')).toBeVisible();

  // Verify review command multipart payload and CSRF header
  const reviewCall = requests.find(r => r.url.endsWith('/review'));
  expect(reviewCall.headers['X-Datastream-CSRF']).toBe('csrf-dev-token');
  const parsedCommand = JSON.parse(reviewCall.body.get('command'));
  expect(parsedCommand.source).toEqual({
    kind: 'datahub',
    dataset_id: 'ledger-1',
    filters: [{ field: 'scope', operator: 'eq', value: 'approved' }],
  });
  expect(parsedCommand.format).toBe('excel');
  expect(parsedCommand.view_actor_ids).toEqual(['user']);

  // Page to next rows via GET /reviews/{id}/rows?offset=100
  fireEvent.click(screen.getByRole('button', { name: 'Next rows' }));
  expect(await screen.findByText('00049')).toBeVisible();
  expect(screen.getByText('999.00')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Next rows' })).toBeDisabled();

  // Release and verify 201 links appear only after confirmation
  expect(screen.queryByRole('link', { name: /Open current report/i })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Release to Portal' }));

  const stableLink = await screen.findByRole('link', { name: /Open current report/i });
  const pinnedLink = screen.getByRole('link', { name: /Open pinned version/i });
  expect(stableLink).toHaveAttribute('href', makeReceiptResponse().stable_url);
  expect(pinnedLink).toHaveAttribute('href', makeReceiptResponse().pinned_url);

  const releaseCall = requests.find(r => r.url.endsWith('/reviews/rev-1111/release'));
  expect(releaseCall.headers['X-Datastream-CSRF']).toBe('csrf-dev-token');
  expect(JSON.parse(releaseCall.body)).toEqual({ confirm_snapshot: false });
});

test('reviews and releases an Analytics RDL report with separate companion snapshot confirmation', async () => {
  const requests = [];
  const rdlReview = makeReviewResponse({
    review_id: 'rev-rdl-2',
    include_snapshot: true,
    snapshot_sha256: 'd'.repeat(64),
    preview: { offset: 0, row_count: 0, next_offset: null, rows: [] },
    assets: [
      {
        asset_id: 'rdl',
        kind: 'rdl',
        filename: 'ledger-summary.rdl',
        media_type: 'application/xml',
        byte_length: 2048,
        sha256: 'e'.repeat(64),
        definition: { schema_version: '2016', parameter_names: ['Period', 'Region'] },
      },
    ],
  });

  global.fetch = jest.fn(async (url, options = {}) => {
    requests.push({ url: String(url), headers: options.headers, body: options.body });
    if (String(url).endsWith('/review')) return jsonResponse(200, rdlReview);
    if (String(url).endsWith('/reviews/rev-rdl-2/release')) return jsonResponse(201, makeReceiptResponse());
    return jsonResponse(404, { code: 'not_found', error: 'Unexpected' });
  });

  const analyticsSource = {
    kind: 'analytics',
    title: 'Regional Sales',
    result: {
      result_fingerprint: 'a'.repeat(64),
      columns: ['account', 'amount'],
      rows: [{ account: '00047', amount: 125.75 }],
      total_result_rows: 150,
      offset: 0,
      truncated: true,
      filters: [{ field: 'region', operator: 'eq', value: 'East' }],
      period: { field: 'booked', start: '2026-11-01', end: '2026-11-30' },
    },
    executedConfig: { source: { kind: 'datahub', id: 'ledger-1' }, query: { mode: 'rows', limit: 100 } },
    executedQuery: { mode: 'rows', columns: ['account', 'amount'], limit: 100 },
    staleReason: '',
  };

  render(<ReportPublishDialog open onClose={jest.fn()} sourceRequest={analyticsSource} />);

  // Truncated range notice is shown
  expect(screen.getByText(/Publishing rows 1–1 of 150 \(truncated page\)/)).toBeVisible();

  // Switch to RDL format, upload file, and opt into companion snapshot
  fireEvent.click(screen.getByRole('radio', { name: /SSRS 2016 RDL/i }));
  const rdlFile = new File(['<Report />'], 'ledger-summary.rdl', { type: 'application/xml' });
  const fileInput = screen.getByLabelText(/SSRS 2016 RDL file/i);
  fireEvent.change(fileInput, { target: { files: [rdlFile] } });
  fireEvent.click(screen.getByLabelText(/Include companion data snapshot/i));

  fireEvent.click(screen.getByRole('button', { name: 'Review report' }));

  expect(await screen.findByText(/Parameters: Period, Region/)).toBeVisible();
  expect(screen.getByText(/0 matching rows in this reviewed selection/)).toBeVisible();

  // Release button stays disabled until companion snapshot is separately confirmed
  const releaseBtn = screen.getByRole('button', { name: 'Release to Portal' });
  expect(releaseBtn).toBeDisabled();

  fireEvent.click(screen.getByLabelText(/I confirm publishing the displayed companion data snapshot/i));
  expect(releaseBtn).toBeEnabled();

  fireEvent.click(releaseBtn);
  await screen.findByRole('link', { name: /Open current report/i });

  const releaseCall = requests.find(r => r.url.endsWith('/reviews/rev-rdl-2/release'));
  expect(JSON.parse(releaseCall.body)).toEqual({ confirm_snapshot: true });
});

test('ignores a late review after dismissal', async () => {
  const deferredReview = createDeferred();
  global.fetch = jest.fn(async url => {
    if (String(url).endsWith('/datasets/ledger-1')) return jsonResponse(200, DATASET_FIELDS_RESPONSE);
    if (String(url).endsWith('/review')) return deferredReview.promise;
    return jsonResponse(404, {});
  });

  const sourceRequest = { kind: 'datahub', datasetId: 'ledger-1', datasetName: 'Approved Ledger' };
  const { rerender } = render(
    <ReportPublishDialog open onClose={jest.fn()} sourceRequest={sourceRequest} />,
  );

  await screen.findByLabelText('Include column account');
  fireEvent.click(screen.getByRole('button', { name: 'Review report' }));
  expect(screen.getByRole('button', { name: 'Preparing review…' })).toBeDisabled();

  // Dismiss dialog before review resolves
  rerender(<ReportPublishDialog open={false} onClose={jest.fn()} sourceRequest={sourceRequest} />);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

  await act(async () => {
    deferredReview.resolve(jsonResponse(200, makeReviewResponse()));
    await Promise.resolve();
  });

  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.queryByText('Report.xlsx')).not.toBeInTheDocument();
});

test('requires fresh review after editing the projection', async () => {
  global.fetch = jest.fn(async url => {
    if (String(url).endsWith('/datasets/ledger-1')) return jsonResponse(200, DATASET_FIELDS_RESPONSE);
    if (String(url).endsWith('/review')) return jsonResponse(200, makeReviewResponse());
    return jsonResponse(404, {});
  });

  render(
    <ReportPublishDialog
      open
      onClose={jest.fn()}
      sourceRequest={{ kind: 'datahub', datasetId: 'ledger-1', datasetName: 'Approved Ledger' }}
    />,
  );

  await screen.findByLabelText('Include column account');
  fireEvent.click(screen.getByRole('button', { name: 'Review report' }));
  expect(await screen.findByRole('button', { name: 'Release to Portal' })).toBeEnabled();

  // Edit projection by toggling a column off
  fireEvent.click(screen.getByLabelText('Include column booked'));

  // Release button and reviewed preview must disappear until a fresh review returns
  expect(screen.queryByRole('button', { name: 'Release to Portal' })).not.toBeInTheDocument();
  expect(screen.queryByText('00047')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Review report' }));
  expect(await screen.findByRole('button', { name: 'Release to Portal' })).toBeEnabled();
});

test('retries an uncertain release using the same review', async () => {
  const releaseCalls = [];
  let releaseAttempt = 0;

  global.fetch = jest.fn(async (url, options = {}) => {
    if (String(url).endsWith('/datasets/ledger-1')) return jsonResponse(200, DATASET_FIELDS_RESPONSE);
    if (String(url).endsWith('/review')) return jsonResponse(200, makeReviewResponse({ review_id: 'rev-retry-99' }));
    if (String(url).endsWith('/reviews/rev-retry-99/release')) {
      releaseAttempt += 1;
      releaseCalls.push({ url: String(url), body: JSON.parse(options.body) });
      if (releaseAttempt === 1) {
        return jsonResponse(503, {
          code: 'portal_unavailable',
          error: 'The Publishing Portal did not respond. Retry when it is available.',
        });
      }
      return jsonResponse(201, makeReceiptResponse());
    }
    return jsonResponse(404, {});
  });

  render(
    <ReportPublishDialog
      open
      onClose={jest.fn()}
      sourceRequest={{ kind: 'datahub', datasetId: 'ledger-1', datasetName: 'Approved Ledger' }}
    />,
  );

  await screen.findByLabelText('Include column account');
  fireEvent.click(screen.getByRole('button', { name: 'Review report' }));
  const releaseBtn = await screen.findByRole('button', { name: 'Release to Portal' });
  fireEvent.click(releaseBtn);

  // First release fails with 503 portal_unavailable; NO Portal links appear
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The Publishing Portal did not respond. Retry when it is available.',
  );
  expect(screen.queryByRole('link', { name: /Open current report/i })).not.toBeInTheDocument();

  // Explicit retry uses the exact same review path and confirmation
  const retryBtn = screen.getByRole('button', { name: 'Retry release' });
  fireEvent.click(retryBtn);

  expect(await screen.findByRole('link', { name: /Open current report/i })).toHaveAttribute(
    'href',
    makeReceiptResponse().stable_url,
  );
  expect(releaseCalls).toEqual([
    { url: '/api/publishing/v1/devstream-reports/reviews/rev-retry-99/release', body: { confirm_snapshot: false } },
    { url: '/api/publishing/v1/devstream-reports/reviews/rev-retry-99/release', body: { confirm_snapshot: false } },
  ]);
});

test('blocks duplicate release and recovers from a stale source', async () => {
  const firstRelease = createDeferred();
  let reviewCount = 0;
  let releaseCount = 0;

  global.fetch = jest.fn(async url => {
    if (String(url).endsWith('/datasets/ledger-1')) return jsonResponse(200, DATASET_FIELDS_RESPONSE);
    if (String(url).endsWith('/review')) {
      reviewCount += 1;
      return jsonResponse(200, makeReviewResponse({ review_id: `rev-stale-${reviewCount}` }));
    }
    if (String(url).includes('/release')) {
      releaseCount += 1;
      if (releaseCount === 1) return firstRelease.promise;
      return jsonResponse(201, makeReceiptResponse());
    }
    return jsonResponse(404, {});
  });

  render(
    <ReportPublishDialog
      open
      onClose={jest.fn()}
      sourceRequest={{ kind: 'datahub', datasetId: 'ledger-1', datasetName: 'Approved Ledger' }}
    />,
  );

  await screen.findByLabelText('Include column account');
  fireEvent.click(screen.getByRole('button', { name: 'Review report' }));
  const releaseBtn = await screen.findByRole('button', { name: 'Release to Portal' });

  // Attempt rapid double-click while pending
  fireEvent.click(releaseBtn);
  fireEvent.click(releaseBtn);
  expect(releaseCount).toBe(1);
  expect(screen.getByRole('button', { name: 'Releasing…' })).toBeDisabled();

  // Resolve with 409 selection_changed
  await act(async () => {
    firstRelease.resolve(
      jsonResponse(409, {
        code: 'selection_changed',
        error: 'The source changed. Review the current selection again.',
      }),
    );
    await Promise.resolve();
  });

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The source changed. Review the current selection again.',
  );
  expect(screen.getByRole('button', { name: 'Release to Portal' })).toBeDisabled();

  // Recover via the fresh review replacement action
  fireEvent.click(screen.getByRole('button', { name: /Review current selection again/i }));
  await waitFor(() => expect(reviewCount).toBe(2));
  const refreshedRelease = await screen.findByRole('button', { name: 'Release to Portal' });
  expect(refreshedRelease).toBeEnabled();

  fireEvent.click(refreshedRelease);
  expect(await screen.findByRole('link', { name: /Open current report/i })).toBeVisible();
});

test('drops reviewed data when the signed-in session changes', async () => {
  const deferredReview = createDeferred();
  let reviewCallCount = 0;

  global.fetch = jest.fn(async url => {
    if (String(url).endsWith('/datasets/ledger-1')) return jsonResponse(200, DATASET_FIELDS_RESPONSE);
    if (String(url).endsWith('/review')) {
      reviewCallCount += 1;
      if (reviewCallCount === 1) return jsonResponse(200, makeReviewResponse());
      return deferredReview.promise;
    }
    return jsonResponse(404, {});
  });

  const sourceRequest = { kind: 'datahub', datasetId: 'ledger-1', datasetName: 'Approved Ledger' };
  const { rerender } = render(
    <ReportPublishDialog open onClose={jest.fn()} sourceRequest={sourceRequest} />,
  );

  await screen.findByLabelText('Include column account');
  fireEvent.click(screen.getByRole('button', { name: 'Review report' }));
  expect(await screen.findByText('00047')).toBeVisible();

  // Start a second review, then switch signed-in account from dev to user before it resolves
  fireEvent.click(screen.getByRole('button', { name: 'Refresh review' }));
  mockAccountValue = USER_ACCOUNT;
  rerender(<ReportPublishDialog open onClose={jest.fn()} sourceRequest={sourceRequest} />);

  expect(screen.queryByText('00047')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(/Sign in as the developer/i);

  // Late response from old dev session must not restore reviewed data
  await act(async () => {
    deferredReview.resolve(jsonResponse(200, makeReviewResponse()));
    await Promise.resolve();
  });

  expect(screen.queryByText('00047')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Release to Portal' })).not.toBeInTheDocument();
});
