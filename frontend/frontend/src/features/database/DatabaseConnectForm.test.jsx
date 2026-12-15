import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import axios from 'axios';
import DatabaseConnectForm from './DatabaseConnectForm';

jest.mock('axios', () => ({ get: jest.fn(), post: jest.fn(), delete: jest.fn() }));

const base = 'http://localhost:5000/api/postgres';
const orders = { schema: 'sales', table: 'orders' };
const customers = { schema: 'sales', table: 'customers' };
const inventory = { schema: 'sales', table: 'inventory' };
const courtStatus = { schema: 'court', table: 'case_status' };
const courtCases = { schema: 'court', table: 'cases' };
const makeSuccessResponse = (modelPrimary = orders, recommendation = null) => ({
  workspace: { workspace_id: 'ws_sales', name: 'Sales model', primary_source_id: 'src_orders', version: 1 },
  analysis_context: { workspace_id: 'ws_sales', workspace_version: 1, primary_source_id: 'src_orders' },
  source: { source_id: 'src_orders', name: `${modelPrimary.schema}.${modelPrimary.table}` },
  sources: [{ source_id: 'src_orders', name: `${modelPrimary.schema}.${modelPrimary.table}` }],
  data_preview: [{ revenue: 35 }],
  full_data: [{ revenue: 35 }],
  semantic_model: { fields: [] },
  governance_readiness: { status: 'ready', reasons: [] },
  model_primary_table: modelPrimary,
  primary_recommendation: recommendation || {
    status: 'recommended',
    recommended_table: modelPrimary,
    candidates: [{
      ...modelPrimary,
      role: 'unknown',
      reason_codes: ['insufficient_grain_evidence', 'only_selected_table'],
      grain_evidence: {
        row_count: 1,
        keys: [{ fields: ['id'], kind: 'primary_key', state: 'verified', missing_rows: 0, distinct_keys: 1 }],
        dimension_fields: [],
        measure_fields: [],
        temporal_fields: [],
        relationships: [],
      },
    }],
  },
});
const response = makeSuccessResponse(orders);
const choiceRecommendation = {
  status: 'requires_choice',
  recommended_table: null,
  candidates: [
    {
      ...inventory,
      role: 'unknown',
      reason_codes: ['insufficient_grain_evidence'],
      grain_evidence: {
        row_count: 2,
        keys: [],
        dimension_fields: [],
        measure_fields: ['stock'],
        temporal_fields: [],
        relationships: [],
      },
    },
    {
      ...orders,
      role: 'unknown',
      reason_codes: ['insufficient_grain_evidence'],
      grain_evidence: {
        row_count: 2,
        keys: [],
        dimension_fields: [],
        measure_fields: ['amount'],
        temporal_fields: [],
        relationships: [],
      },
    },
  ],
};
const choiceRequiredError = {
  response: {
    status: 409,
    data: {
      error: {
        code: 'postgres_primary_choice_required',
        message: 'Choose the table whose rows represent your model.',
      },
      primary_recommendation: choiceRecommendation,
    },
  },
};

const openCatalog = async (tables, { database = 'warehouse', activate = jest.fn(), close = jest.fn() } = {}) => {
  axios.post.mockResolvedValueOnce({
    data: { database, limits: { tables: 12, columns_per_table: 100 }, tables },
  });
  const utils = render(<DatabaseConnectForm handleDatabaseData={activate} onClose={close} />);
  fireEvent.change(screen.getByLabelText('Host'), { target: { value: 'localhost' } });
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'reader' } });
  fireEvent.change(screen.getByLabelText('Database'), { target: { value: database } });
  fireEvent.click(screen.getByRole('button', { name: 'Browse tables' }));
  await screen.findByText('Select tables and columns');
  return { ...utils, activate, close };
};

beforeEach(() => {
  jest.resetAllMocks();
  axios.get.mockResolvedValue({ data: { workspaces: [] } });
});

test('selects a database, explicit columns and a primary table, then activates the saved model', async () => {
  axios.post.mockResolvedValueOnce({ data: { databases: ['operations', 'warehouse'] } });
  axios.post.mockResolvedValueOnce({ data: {
    database: 'warehouse',
    limits: { tables: 12, columns_per_table: 100 },
    tables: [
      { ...orders, columns: [{ name: 'customer_id', data_type: 'integer' }, { name: 'revenue', data_type: 'numeric' }, { name: 'note', data_type: 'text' }] },
      { ...customers, columns: [{ name: 'id', data_type: 'integer' }, { name: 'segment', data_type: 'text' }] },
      { schema: 'sales', table: 'excluded', columns: [{ name: 'id', data_type: 'integer' }] },
    ],
  } });
  axios.post.mockResolvedValueOnce({ data: response });
  const activate = jest.fn();
  const close = jest.fn();
  render(<DatabaseConnectForm handleDatabaseData={activate} onClose={close} />);

  fireEvent.change(screen.getByLabelText('Host'), { target: { value: 'localhost' } });
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'reader' } });
  fireEvent.click(screen.getByRole('button', { name: 'Find databases' }));
  fireEvent.change(await screen.findByLabelText('Available databases'), { target: { value: 'warehouse' } });
  fireEvent.click(screen.getByRole('button', { name: 'Browse tables' }));
  expect(await screen.findByRole('button', { name: 'Save PostgreSQL model' })).toBeDisabled();

  fireEvent.click(screen.getByRole('checkbox', { name: /sales\.customers/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /sales\.orders/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /note text/ }));
  fireEvent.change(screen.getByLabelText('Primary table'), { target: { value: JSON.stringify(['sales', 'orders']) } });
  fireEvent.change(screen.getByLabelText('Model name'), { target: { value: 'Sales model' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save PostgreSQL model' }));

  await waitFor(() => expect(activate).toHaveBeenCalledWith(response));
  expect(close).toHaveBeenCalledTimes(1);
  expect(axios.post).toHaveBeenNthCalledWith(2, `${base}/tables`, expect.objectContaining({ dbname: 'warehouse' }), expect.any(Object));
  expect(axios.post).toHaveBeenNthCalledWith(3, `${base}/workspaces`, {
    connection: expect.objectContaining({ dbname: 'warehouse' }),
    name: 'Sales model',
    tables: [{ ...customers, columns: ['id', 'segment'] }, { ...orders, columns: ['customer_id', 'revenue'] }],
    primary_mode: 'manual',
    primary: orders,
  }, expect.any(Object));
});

test('reopens a saved workspace without credentials and keeps it available after a failed request', async () => {
  axios.get.mockResolvedValue({ data: { workspaces: [{ workspace_id: 'ws_sales', name: 'Sales model', source_count: 2 }] } });
  axios.post.mockRejectedValueOnce({ response: { data: { error: { message: 'Could not load the snapshot.' } } } });
  axios.post.mockResolvedValueOnce({ data: response });
  const activate = jest.fn();
  render(<DatabaseConnectForm handleDatabaseData={activate} />);

  const open = await screen.findByRole('button', { name: 'Sales model' });
  fireEvent.click(open);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the snapshot.');
  expect(activate).not.toHaveBeenCalled();
  fireEvent.click(open);
  await waitFor(() => expect(activate).toHaveBeenCalledWith(response));
  expect(axios.post).toHaveBeenLastCalledWith(`${base}/workspaces/ws_sales/open`, undefined, expect.any(Object));
});

test('can still load a single table preview without saving a workspace', async () => {
  axios.post.mockResolvedValueOnce({ data: { tables: [{ table_name: 'orders' }] } });
  const preview = { data_preview: [{ revenue: 35 }] };
  axios.post.mockResolvedValueOnce({ data: preview });
  const activate = jest.fn();
  render(<DatabaseConnectForm handleDatabaseData={activate} />);

  fireEvent.click(screen.getByRole('button', { name: 'Preview without saving' }));
  fireEvent.submit(screen.getByRole('form', { name: 'Preview PostgreSQL table' }));
  fireEvent.change(await screen.findByLabelText('Select a Table'), { target: { value: 'orders' } });

  await waitFor(() => expect(activate).toHaveBeenCalledWith(preview));
  expect(axios.post.mock.calls.map(([url]) => url)).toEqual([
    'http://localhost:5000/api/db/connect',
    'http://localhost:5000/api/preview',
  ]);
});

test('cancels, retries and deletes only the selected saved model with a duplicate name', async () => {
  axios.get.mockResolvedValue({ data: { workspaces: [
    { workspace_id: 'ws_original', name: 'Sales model', source_count: 2, updated_at: '2026-12-08T12:00:00Z' },
    { workspace_id: 'ws_copy', name: 'Sales model', source_count: 2, updated_at: '2026-12-08T13:00:00Z' },
  ] } });
  axios.delete.mockRejectedValueOnce({ response: { data: { error: { message: 'Storage is unavailable.' } } } });
  let completeDeletion;
  axios.delete.mockImplementationOnce(() => new Promise(resolve => { completeDeletion = resolve; }));
  axios.post.mockResolvedValueOnce({ data: response });
  const activate = jest.fn();
  render(<DatabaseConnectForm handleDatabaseData={activate} />);

  const [, copy] = await screen.findAllByRole('listitem');
  const deleteCopy = within(copy).getByRole('button', { name: /^Delete Sales model/ });
  fireEvent.click(deleteCopy);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
  expect(axios.delete).not.toHaveBeenCalled();

  fireEvent.click(deleteCopy);
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.click(dialog.getByRole('button', { name: 'Delete model' }));
  expect(await dialog.findByRole('alert')).toHaveTextContent('Storage is unavailable.');
  expect(copy).toBeInTheDocument();

  fireEvent.click(dialog.getByRole('button', { name: 'Delete model' }));
  expect(dialog.getByRole('button', { name: 'Deleting…' })).toBeDisabled();
  expect(copy).toBeInTheDocument();
  completeDeletion({ status: 204 });
  await waitFor(() => expect(copy).not.toBeInTheDocument());
  expect(axios.delete.mock.calls.map(([url]) => url)).toEqual([
    `${base}/workspaces/ws_copy`, `${base}/workspaces/ws_copy`,
  ]);

  fireEvent.click(await screen.findByRole('button', { name: 'Sales model' }));
  await waitFor(() => expect(activate).toHaveBeenCalledWith(response));
  expect(axios.post).toHaveBeenCalledWith(`${base}/workspaces/ws_original/open`, undefined, expect.any(Object));
});

test('saves automatically with status selected first and omits primary from the request', async () => {
  const caseResponse = makeSuccessResponse(courtCases);
  const { activate, close } = await openCatalog([
    { ...courtStatus, columns: [{ name: 'status_id', data_type: 'integer' }, { name: 'label', data_type: 'text' }] },
    { ...courtCases, columns: [{ name: 'case_id', data_type: 'integer' }, { name: 'status_id', data_type: 'integer' }] },
  ], { database: 'court_db' });
  axios.post.mockResolvedValueOnce({ data: caseResponse });

  fireEvent.click(screen.getByRole('checkbox', { name: /court\.case_status/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /court\.cases/ }));
  expect(screen.getByLabelText('Primary table')).toHaveValue('');
  fireEvent.click(screen.getByRole('button', { name: 'Save PostgreSQL model' }));

  await waitFor(() => expect(activate).toHaveBeenCalledWith(caseResponse));
  expect(close).toHaveBeenCalledTimes(1);
  const [, payload] = axios.post.mock.calls[1];
  expect(payload).toEqual({
    connection: expect.objectContaining({ dbname: 'court_db' }),
    name: 'court_db model',
    tables: [
      { ...courtStatus, columns: ['status_id', 'label'] },
      { ...courtCases, columns: ['case_id', 'status_id'] },
    ],
    primary_mode: 'auto',
  });
  expect('primary' in payload).toBe(false);
});

test('supports deliberate first-table manual choice and returns to Automatic when removed', async () => {
  const statusResponse = makeSuccessResponse(courtStatus);
  const { activate } = await openCatalog([
    { ...courtStatus, columns: [{ name: 'status_id', data_type: 'integer' }, { name: 'label', data_type: 'text' }] },
    { ...courtCases, columns: [{ name: 'case_id', data_type: 'integer' }, { name: 'status_id', data_type: 'integer' }] },
  ], { database: 'court_db' });
  axios.post.mockResolvedValueOnce({ data: statusResponse });

  fireEvent.click(screen.getByRole('checkbox', { name: /court\.case_status/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /court\.cases/ }));
  const primarySelect = screen.getByLabelText('Primary table');
  fireEvent.change(primarySelect, { target: { value: JSON.stringify(['court', 'case_status']) } });
  expect(primarySelect).toHaveValue(JSON.stringify(['court', 'case_status']));

  fireEvent.click(screen.getByRole('checkbox', { name: /court\.case_status/ }));
  expect(primarySelect).toHaveValue('');

  fireEvent.click(screen.getByRole('checkbox', { name: /court\.case_status/ }));
  fireEvent.change(primarySelect, { target: { value: JSON.stringify(['court', 'cases']) } });
  fireEvent.click(screen.getByRole('button', { name: 'Save PostgreSQL model' }));

  await waitFor(() => expect(activate).toHaveBeenCalledWith(statusResponse));
  expect(axios.post).toHaveBeenNthCalledWith(2, `${base}/workspaces`, {
    connection: expect.objectContaining({ dbname: 'court_db' }),
    name: 'court_db model',
    tables: [
      { ...courtCases, columns: ['case_id', 'status_id'] },
      { ...courtStatus, columns: ['status_id', 'label'] },
    ],
    primary_mode: 'manual',
    primary: courtCases,
  }, expect.any(Object));
});

test('blocks picker navigation while import is pending', async () => {
  let resolveImport;
  const { activate } = await openCatalog([
    { ...orders, columns: [{ name: 'id', data_type: 'integer' }, { name: 'amount', data_type: 'numeric' }] },
  ]);
  axios.post.mockImplementationOnce(() => new Promise(resolve => { resolveImport = resolve; }));

  fireEvent.click(screen.getByRole('checkbox', { name: /sales\.orders/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Save PostgreSQL model' }));

  expect(screen.getByRole('button', { name: 'Change connection' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Preview without saving' })).toBeDisabled();

  resolveImport({ data: response });
  await waitFor(() => expect(activate).toHaveBeenCalledWith(response));
  expect(screen.getByRole('button', { name: 'Change connection' })).not.toBeDisabled();
  expect(screen.getByRole('button', { name: 'Preview without saving' })).not.toBeDisabled();
});

test('clears the choice when the table projection changes', async () => {
  let rejectFirst;
  const { activate } = await openCatalog([
    { ...inventory, columns: [{ name: 'id', data_type: 'integer' }, { name: 'stock', data_type: 'integer' }] },
    { ...orders, columns: [{ name: 'id', data_type: 'integer' }, { name: 'amount', data_type: 'numeric' }, { name: 'note', data_type: 'text' }] },
  ]);
  axios.post.mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject; }));
  axios.post.mockResolvedValueOnce({ data: response });

  fireEvent.click(screen.getByRole('checkbox', { name: /sales\.inventory/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /sales\.orders/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Save PostgreSQL model' }));

  expect(screen.getByRole('checkbox', { name: /note text/ })).toBeDisabled();
  rejectFirst(choiceRequiredError);

  await screen.findByRole('heading', { name: 'Choose a primary table' });
  fireEvent.change(screen.getByLabelText('Find a table'), { target: { value: 'orders' } });
  fireEvent.change(screen.getByLabelText('Model name'), { target: { value: 'Refined sales' } });
  expect(screen.getByRole('heading', { name: 'Choose a primary table' })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('checkbox', { name: /note text/ }));
  expect(screen.queryByRole('heading', { name: 'Choose a primary table' })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Save PostgreSQL model' }));
  await waitFor(() => expect(activate).toHaveBeenCalledWith(response));
  const [, retryPayload] = axios.post.mock.calls[2];
  expect(retryPayload).toEqual({
    connection: expect.objectContaining({ dbname: 'warehouse' }),
    name: 'Refined sales',
    tables: [
      { ...inventory, columns: ['id', 'stock'] },
      { ...orders, columns: ['id', 'amount'] },
    ],
    primary_mode: 'auto',
  });
  expect('primary' in retryPayload).toBe(false);
});

test('keeps the draft after a failed import and retries only on submit', async () => {
  const { activate } = await openCatalog([
    { ...orders, columns: [{ name: 'id', data_type: 'integer' }, { name: 'amount', data_type: 'numeric' }, { name: 'note', data_type: 'text' }] },
  ]);
  axios.post.mockRejectedValueOnce({
    response: { status: 500, data: { error: { code: 'postgres_storage_unavailable', message: 'Storage is temporarily offline.' } } },
  });
  axios.post.mockRejectedValueOnce(new Error('Network Error'));
  axios.post.mockResolvedValueOnce({ data: response });

  fireEvent.click(screen.getByRole('checkbox', { name: /sales\.orders/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /note text/ }));
  fireEvent.change(screen.getByLabelText('Model name'), { target: { value: 'Draft orders' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save PostgreSQL model' }));

  expect(await screen.findByRole('alert')).toHaveTextContent('Storage is temporarily offline.');
  expect(activate).not.toHaveBeenCalled();
  expect(axios.post).toHaveBeenCalledTimes(2);

  fireEvent.click(screen.getByRole('button', { name: 'Save PostgreSQL model' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The PostgreSQL request failed. Try again.');
  expect(axios.post).toHaveBeenCalledTimes(3);

  fireEvent.click(screen.getByRole('button', { name: 'Save PostgreSQL model' }));
  await waitFor(() => expect(activate).toHaveBeenCalledWith(response));
  expect(axios.post).toHaveBeenCalledTimes(4);
  expect(axios.post.mock.calls[3][1]).toEqual({
    connection: expect.objectContaining({ dbname: 'warehouse' }),
    name: 'Draft orders',
    tables: [{ ...orders, columns: ['id', 'amount'] }],
    primary_mode: 'auto',
  });
});

test('shows candidate reasons and retries the first selected table once', async () => {
  let resolveRetry;
  const manualSuccess = makeSuccessResponse(inventory, choiceRecommendation);
  const { activate, close } = await openCatalog([
    { ...inventory, columns: [{ name: 'id', data_type: 'integer' }, { name: 'stock', data_type: 'integer' }, { name: 'internal', data_type: 'text' }] },
    { ...orders, columns: [{ name: 'id', data_type: 'integer' }, { name: 'amount', data_type: 'numeric' }] },
  ]);
  axios.post.mockRejectedValueOnce(choiceRequiredError);
  axios.post.mockImplementationOnce(() => new Promise(resolve => { resolveRetry = resolve; }));

  fireEvent.click(screen.getByRole('checkbox', { name: /sales\.inventory/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /internal text/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /sales\.orders/ }));
  fireEvent.change(screen.getByLabelText('Model name'), { target: { value: 'Inventory vs orders' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save PostgreSQL model' }));

  const heading = await screen.findByRole('heading', { name: 'Choose a primary table' });
  const chooser = heading.closest('section');
  expect(chooser).toHaveFocus();
  expect(within(chooser).getByRole('alert')).toHaveTextContent('Choose the table whose rows represent your model.');
  expect(activate).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();

  const retryButton = within(chooser).getByRole('button', { name: 'Save with selected primary' });
  expect(retryButton).toBeDisabled();
  expect(within(chooser).getByText(/Measures: stock/)).toBeInTheDocument();
  expect(within(chooser).getByText(/Measures: amount/)).toBeInTheDocument();

  fireEvent.click(within(chooser).getByRole('radio', { name: /sales\.inventory/ }));
  expect(retryButton).not.toBeDisabled();

  fireEvent.click(retryButton);
  fireEvent.click(retryButton);
  expect(retryButton).toBeDisabled();
  expect(axios.post).toHaveBeenCalledTimes(3);

  resolveRetry({ data: manualSuccess });
  await waitFor(() => expect(activate).toHaveBeenCalledTimes(1));
  expect(activate).toHaveBeenCalledWith(manualSuccess);
  expect(close).toHaveBeenCalledTimes(1);
  expect(axios.post.mock.calls[2][1]).toEqual({
    connection: expect.objectContaining({ dbname: 'warehouse' }),
    name: 'Inventory vs orders',
    tables: [
      { ...inventory, columns: ['id', 'stock'] },
      { ...orders, columns: ['id', 'amount'] },
    ],
    primary_mode: 'manual',
    primary: inventory,
  });
});

test('ignores a late import response after unmount', async () => {
  let resolveImport;
  let capturedSignal;
  const { activate, close, unmount } = await openCatalog([
    { ...orders, columns: [{ name: 'id', data_type: 'integer' }, { name: 'amount', data_type: 'numeric' }] },
  ]);
  axios.post.mockImplementationOnce((_, __, options) => {
    capturedSignal = options.signal;
    return new Promise(resolve => { resolveImport = resolve; });
  });

  fireEvent.click(screen.getByRole('checkbox', { name: /sales\.orders/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Save PostgreSQL model' }));

  unmount();
  expect(capturedSignal.aborted).toBe(true);
  resolveImport({ data: response });
  await Promise.resolve();
  expect(activate).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

test('distinguishes qualified schemas, uses neutral fallback reasons, and handles malformed 409 responses', async () => {
  const workCases = { schema: 'work', table: 'cases' };
  const archiveCases = { schema: 'archive', table: 'cases' };
  const archiveSuccess = makeSuccessResponse(archiveCases);
  const { activate } = await openCatalog([
    { ...workCases, columns: [{ name: 'id', data_type: 'integer' }] },
    { ...archiveCases, columns: [{ name: 'id', data_type: 'integer' }] },
  ], { database: 'multi_schema' });

  axios.post.mockRejectedValueOnce({
    response: {
      status: 409,
      data: { error: { code: 'postgres_primary_choice_required', message: 'Choice metadata missing.' } },
    },
  });
  axios.post.mockRejectedValueOnce({
    response: {
      status: 409,
      data: {
        error: { code: 'postgres_primary_choice_required', message: 'Select which cases table leads.' },
        primary_recommendation: {
          status: 'requires_choice',
          recommended_table: null,
          candidates: [
            {
              ...workCases,
              role: 'unknown',
              reason_codes: ['future_server_reason_code'],
              grain_evidence: { row_count: 3, keys: [], dimension_fields: [], measure_fields: [], temporal_fields: [], relationships: [] },
            },
            {
              ...archiveCases,
              role: 'unknown',
              reason_codes: ['future_server_reason_code'],
              grain_evidence: { row_count: 4, keys: [], dimension_fields: [], measure_fields: [], temporal_fields: [], relationships: [] },
            },
          ],
        },
      },
    },
  });
  axios.post.mockResolvedValueOnce({ data: archiveSuccess });

  fireEvent.click(screen.getByRole('checkbox', { name: /work\.cases/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /archive\.cases/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Save PostgreSQL model' }));

  expect(await screen.findByRole('alert')).toHaveTextContent('Choice metadata missing.');
  expect(screen.queryByRole('heading', { name: 'Choose a primary table' })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Save PostgreSQL model' }));
  const chooser = (await screen.findByRole('heading', { name: 'Choose a primary table' })).closest('section');
  expect(within(chooser).getAllByText(/Server evidence requires a manual primary-table choice\./)).toHaveLength(2);
  fireEvent.click(within(chooser).getByRole('radio', { name: /archive\.cases/ }));
  fireEvent.click(within(chooser).getByRole('button', { name: 'Save with selected primary' }));

  await waitFor(() => expect(activate).toHaveBeenCalledWith(archiveSuccess));
  expect(axios.post.mock.calls[3][1]).toEqual({
    connection: expect.objectContaining({ dbname: 'multi_schema' }),
    name: 'multi_schema model',
    tables: [
      { ...workCases, columns: ['id'] },
      { ...archiveCases, columns: ['id'] },
    ],
    primary_mode: 'manual',
    primary: archiveCases,
  });
});

test('keeps HTTP 409 saved-model reopen errors in the generic error path', async () => {
  axios.get.mockResolvedValue({ data: { workspaces: [{ workspace_id: 'ws_sales', name: 'Sales model', source_count: 2 }] } });
  axios.post.mockRejectedValueOnce({
    response: {
      status: 409,
      data: { error: { code: 'postgres_snapshot_unavailable', message: 'The saved primary snapshot could not be loaded.' } },
    },
  });
  render(<DatabaseConnectForm handleDatabaseData={jest.fn()} />);

  fireEvent.click(await screen.findByRole('button', { name: 'Sales model' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The saved primary snapshot could not be loaded.');
  expect(screen.queryByRole('heading', { name: 'Choose a primary table' })).not.toBeInTheDocument();
});

test('preserves the draft when a choice response contains malformed evidence', async () => {
  const { activate } = await openCatalog([
    { ...inventory, columns: [{ name: 'id', data_type: 'integer' }, { name: 'stock', data_type: 'integer' }] },
    { ...orders, columns: [{ name: 'id', data_type: 'integer' }, { name: 'amount', data_type: 'numeric' }, { name: 'note', data_type: 'text' }] },
  ]);
  axios.post.mockRejectedValueOnce({
    response: {
      status: 409,
      data: {
        error: { code: 'postgres_primary_choice_required', message: 'Choose the table whose rows represent your model.' },
        primary_recommendation: {
          status: 'requires_choice',
          recommended_table: null,
          candidates: [
            {
              ...inventory,
              role: 'unknown',
              reason_codes: ['insufficient_grain_evidence'],
              grain_evidence: {
                row_count: 2,
                keys: [],
                dimension_fields: [],
                measure_fields: 'amount',
                temporal_fields: [],
                relationships: [],
              },
            },
          ],
        },
      },
    },
  });
  axios.post.mockRejectedValueOnce({
    response: {
      status: 409,
      data: {
        error: { code: 'postgres_primary_choice_required', message: 'Recommendation discriminator was inconsistent.' },
        primary_recommendation: {
          status: 'requires_choice',
          recommended_table: orders,
          candidates: choiceRecommendation.candidates,
        },
      },
    },
  });
  axios.post.mockResolvedValueOnce({ data: response });

  fireEvent.click(screen.getByRole('checkbox', { name: /sales\.inventory/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /sales\.orders/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /note text/ }));
  fireEvent.change(screen.getByLabelText('Model name'), { target: { value: 'Preserved draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save PostgreSQL model' }));

  expect(await screen.findByRole('alert')).toHaveTextContent('Choose the table whose rows represent your model.');
  expect(screen.queryByRole('heading', { name: 'Choose a primary table' })).not.toBeInTheDocument();
  expect(screen.getByLabelText('Model name')).toHaveValue('Preserved draft');
  expect(screen.getByRole('checkbox', { name: /sales\.inventory/ })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: /sales\.orders/ })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: /note text/ })).not.toBeChecked();
  expect(axios.post).toHaveBeenCalledTimes(2);
  expect(activate).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Save PostgreSQL model' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Recommendation discriminator was inconsistent.');
  expect(screen.queryByRole('heading', { name: 'Choose a primary table' })).not.toBeInTheDocument();
  expect(axios.post).toHaveBeenCalledTimes(3);

  fireEvent.click(screen.getByRole('button', { name: 'Save PostgreSQL model' }));
  await waitFor(() => expect(activate).toHaveBeenCalledWith(response));
  expect(axios.post).toHaveBeenCalledTimes(4);
  const [, retryPayload] = axios.post.mock.calls[3];
  expect(retryPayload).toEqual({
    connection: expect.objectContaining({ dbname: 'warehouse' }),
    name: 'Preserved draft',
    tables: [
      { ...inventory, columns: ['id', 'stock'] },
      { ...orders, columns: ['id', 'amount'] },
    ],
    primary_mode: 'auto',
  });
  expect('primary' in retryPayload).toBe(false);
});
