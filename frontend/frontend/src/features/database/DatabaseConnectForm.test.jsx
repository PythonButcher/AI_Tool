import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import axios from 'axios';
import DatabaseConnectForm from './DatabaseConnectForm';

jest.mock('axios', () => ({ get: jest.fn(), post: jest.fn(), delete: jest.fn() }));

const base = 'http://localhost:5000/api/postgres';
const orders = { schema: 'sales', table: 'orders' };
const customers = { schema: 'sales', table: 'customers' };
const response = {
  workspace: { workspace_id: 'ws_sales', name: 'Sales model', primary_source_id: 'src_orders', version: 1 },
  analysis_context: { workspace_id: 'ws_sales', workspace_version: 1, primary_source_id: 'src_orders' },
  full_data: [{ revenue: 35 }],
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
