import React from 'react';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ThemeProvider } from '../../context/ThemeContext';
import PlatformShell from './PlatformShell';

const original = global.fetch;
const api = '/api/publishing/v1/admin';
const response = (data, status = 200) => ({ ok: status === 200, status, json: async () => data });
const accounts = [
  { actor: 'admin', enabled: true, can_admin: true, can_open_devstream: true, can_publish: true },
  { actor: 'dev', enabled: true, can_admin: false, can_open_devstream: true, can_publish: true },
  { actor: 'user', enabled: true, can_admin: false, can_open_devstream: false, can_publish: false },
];
let actor;
let reply;
const session = () => actor ? response({
  ...accounts.find(item => item.actor === actor), tenant_id: 'north', actor_id: actor, csrf_token: 'synthetic',
}) : response({}, 401);

function open(address = '/?app=admin') {
  window.history.replaceState(null, '', address);
  render(<ThemeProvider><PlatformShell Workspace={() => <p>Inside workspace</p>} /></ThemeProvider>);
}

beforeEach(() => {
  actor = 'admin';
  reply = () => response({ accounts });
  global.fetch = jest.fn(async (url, options) => {
    if (url.endsWith('/test-session')) {
      if (options.method === 'DELETE') { actor = null; return response(null, 204); }
      return session();
    }
    return reply(url, options);
  });
});
afterEach(() => { global.fetch = original; });

test.each(['dev', 'user', null])('admin bookmark with identity %s never loads admin content', async name => {
  actor = name;
  open();
  await waitFor(() => expect(window.location.search).toBe(''));
  expect(screen.queryByText('Admin Portal')).toBeNull();
  expect(global.fetch).toHaveBeenCalledTimes(1);
  if (name) {
    expect(screen.getByRole('article', { name: 'Publishing Portal' })).toBeVisible();
    expect(screen.getByRole('article', { name: 'Slipstream' })).toBeVisible();
    expect(Boolean(screen.queryByRole('article', { name: 'Devstream' }))).toBe(name === 'dev');
  } else expect(screen.getByLabelText('Username')).toBeVisible();
});

test('admin can open all developer cards and return to Hub and enter the workspace', async () => {
  open('/?source=bookmark');
  for (const name of ['Admin Portal', 'Devstream', 'Publishing Portal', 'Slipstream', 'Context Ledger']) {
    expect(await screen.findByRole('article', { name })).toBeVisible();
  }
  fireEvent.click(screen.getByRole('link', { name: 'Open local Admin Portal' }));
  expect(await screen.findByRole('table')).toBeVisible();
  expect(screen.getByText('Last administrator')).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: 'Datastream Hub' }));
  expect(window.location.search).toBe('?source=bookmark');
  fireEvent.click(screen.getByRole('link', { name: 'Open Devstream' }));
  expect(await screen.findByText('Inside workspace')).toBeVisible();
});

test('only sends confirmed account and publishing changes with CSRF, refreshes effective rights', async () => {
  const rows = accounts.map(account => ({ ...account }));
  reply = (url, options) => {
    if (options.method === 'POST') {
      expect(url).toBe(api + '/accounts/dev');
      expect(options.headers['X-Datastream-CSRF']).toBe('synthetic');
      Object.assign(rows[1], JSON.parse(options.body));
    }
    return response({ accounts: rows.map(row => ({ ...row })) });
  };
  open();
  for (const action of ['Disable', 'Re-enable', 'Suspend publishing', 'Restore publishing']) {
    if (action === 'Suspend publishing') fireEvent.click(screen.getByRole('button', { name: 'Permissions' }));
    fireEvent.click(await screen.findByRole('button', { name: action + ' for dev' }));
    fireEvent.click(screen.getByText('Confirm'));
    await waitFor(() => expect(screen.getByText('Refresh')).toBeEnabled());
    await screen.findByRole('table');
  }
  expect(global.fetch.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(4);
  expect(rows).toEqual(accounts);
});

test('a pending response cannot restore data after switching to a suspended developer', async () => {
  let finish;
  reply = () => new Promise(resolve => { finish = resolve; });
  open();
  expect(await screen.findByText('Loading accounts…')).toBeVisible();
  actor = 'dev';
  global.fetch.mockResolvedValueOnce(response({ actor_id: 'dev', tenant_id: 'north',
    can_publish: false, can_open_devstream: true, can_admin: false, csrf_token: 'other' }));
  fireEvent.focus(window);
  await screen.findByRole('article', { name: 'Devstream' });
  await act(async () => finish(response({ accounts })));
  expect(screen.queryByText('Admin Portal')).toBeNull();
  expect(screen.queryByRole('table')).toBeNull();
});

test('filters security events, follows a request and refreshes monitoring', async () => {
  reply = url => {
    if (url.includes('monitoring')) return response({ services: [
      { service: 'devstream', state: 'unavailable', requests: 4, failures: 2, duration_ms: 125, mean_ms: 20, checked_at: new Date().toISOString() },
    ] });
    if (url.includes('/events')) return response({ events: [
      { id: 1, action: 'sign_in', service: 'hub', result: 'denied', request_id: 'synthetic-id', status: 401, duration_ms: 2 },
    ] });
    return response({ accounts });
  };
  open();
  await screen.findByRole('table');
  fireEvent.click(screen.getByRole('button', { name: 'Security' }));
  await screen.findByText('denied');
  fireEvent.change(screen.getByLabelText('Account'), { target: { value: 'dev' } });
  fireEvent.click(screen.getByText('Apply'));
  await screen.findByText('denied');
  expect(global.fetch.mock.calls.at(-1)[0]).toContain('account=dev&security=1');
  fireEvent.click(screen.getByText('sign in'));
  fireEvent.click(screen.getByText('Related events'));
  await screen.findByText('denied');
  expect(global.fetch.mock.calls.at(-1)[0]).toBe(api + '/events?request_id=synthetic-id');
  fireEvent.click(screen.getByRole('button', { name: 'Monitoring' }));
  expect(await screen.findByText('unavailable')).toBeVisible();
  reply = () => response({ services: [] });
  fireEvent.click(screen.getByText('Refresh'));
  expect(await screen.findByText('No services configured.')).toBeVisible();
});

test.each(['logout', 'expired', 'forbidden'])('clears admin data on %s', async reason => {
  open();
  await screen.findByRole('table');
  if (reason === 'logout') {
    fireEvent.click(screen.getByText(/admin · Administrator/));
    fireEvent.click(screen.getByText('Sign out'));
  } else {
    actor = reason === 'expired' ? null : 'dev';
    reply = () => response({}, actor ? 403 : 401);
    fireEvent.click(screen.getByText('Refresh'));
  }
  await waitFor(() => expect(screen.queryByText('Admin Portal')).toBeNull());
  expect(screen.queryByRole('table')).toBeNull();
});

test('recovers after a service failure', async () => {
  reply = () => response({}, 503);
  open();
  expect(await screen.findByRole('alert')).toHaveTextContent('unavailable');
  reply = () => response({ accounts: [] });
  fireEvent.click(screen.getByText('Refresh'));
  expect(await screen.findByText('No local accounts configured.')).toBeVisible();
});

test('another Hub tab signing out clears private account rows immediately', async () => {
  open();
  await screen.findByRole('table');
  actor = null;
  fireEvent(window, new StorageEvent('storage', { key: 'datastream-account-changed' }));
  expect(screen.queryByRole('table')).toBeNull();
  expect(await screen.findByLabelText('Username')).toBeVisible();
});
