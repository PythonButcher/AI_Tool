import React from 'react';
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axios from 'axios';
import App from './App';
import { DataProvider } from './context/DataContext';
import { WindowProvider } from './context/WindowContext';
import { STORAGE_KEY, emptyWorkspace } from './features/analytics/analyticsStorage';
import { defaultAnalysis } from './features/analytics/analyticsModel';

jest.mock('axios', () => ({ get: jest.fn(), post: jest.fn() }));
jest.mock('./features/whiteboard/WhiteBoard', () => () => null);
jest.mock('./features/data-model/SourceModelCanvas', () => ({ workspaceId }) => workspaceId || null);

const originalFetch = global.fetch;
const originalLedgerPort = process.env.REACT_APP_DATASTREAM_CONTEXT_LEDGER_PORT;
const SESSION_URL = '/api/publishing/v1/test-session';
const signedOutResponse = { ok: false, status: 401, json: async () => ({ code: 'authentication_required' }) };

function sessionResponse(actor = 'dev') {
  return {
    ok: true, status: 200,
    json: async () => ({ tenant_id: 'datastream-test', actor_id: actor, can_publish: actor === 'dev', csrf_token: 'test' }),
  };
}

beforeEach(() => {
  localStorage.clear();
  jest.resetAllMocks();
  axios.get.mockResolvedValue({ data: { data_info: 'Data overview' } });
  global.fetch = jest.fn(async (url) => url === SESSION_URL
    ? sessionResponse()
    : { ok: false, status: 404, json: async () => ({}) });
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(() => {
  global.fetch = originalFetch;
  if (originalLedgerPort === undefined) delete process.env.REACT_APP_DATASTREAM_CONTEXT_LEDGER_PORT;
  else process.env.REACT_APP_DATASTREAM_CONTEXT_LEDGER_PORT = originalLedgerPort;
  jest.restoreAllMocks();
});

async function renderApp(address = '/?app=devstream') {
  window.history.replaceState(null, '', address);
  let view;
  await act(async () => {
    view = render(<DataProvider><WindowProvider><App /></WindowProvider></DataProvider>);
  });
  return view;
}

async function traverseBrowser(direction) {
  await act(async () => {
    const navigated = new Promise(resolve => window.addEventListener('popstate', resolve, { once: true }));
    window.history[direction]();
    await navigated;
  });
}

test.each([
  ['localhost', true],
  ['127.0.0.1', true],
  ['localhost.example.com', false],
])('offers signed-in local platform links on %s', async (host, enabled) => {
  const address = '/?source=example#notes';
  jest.spyOn(window, 'location', 'get').mockReturnValue(
    new URL(address, `http://${host}:3000`)
  );
  await renderApp(address);

  const slipstream = within(screen.getByRole('article', { name: 'Slipstream' }));
  if (enabled) {
    const link = slipstream.getByRole('link', { name: 'Open local Slipstream' });
    expect(slipstream.getByText('Local')).toBeVisible();
    expect(link).toHaveAttribute('href', `http://${host}:5173/`);
    expect(link).not.toHaveAttribute('target');
    expect(link).toHaveAttribute('rel', 'noreferrer');
    expect(link).toHaveAccessibleDescription(/Launch-Slipstream-Desktop\.cmd/);
    for (let step = 0; step < 20 && document.activeElement !== link; step += 1) userEvent.tab();
    expect(link).toHaveFocus();
  } else {
    expect(slipstream.getByText('Planned')).toBeVisible();
    expect(slipstream.queryByRole('link')).not.toBeInTheDocument();
  }
  const portal = within(screen.getByRole('article', { name: 'Publishing Portal' }));
  if (host === 'localhost.example.com') {
    expect(portal.queryByRole('link')).not.toBeInTheDocument();
    expect(global.fetch).not.toHaveBeenCalled();
  } else {
    expect(portal.getByRole('link', { name: 'Open local Publishing Portal' })).toHaveAttribute('href', `http://${host}:5174/`);
    expect(global.fetch).toHaveBeenCalledWith('/api/publishing/v1/test-session', expect.objectContaining({ method: 'GET' }));
  }
  expect(axios.get).not.toHaveBeenCalled();
});

function submitCredentials(actor) {
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: actor } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'example-only' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
}

test('waits for the initial session at a Devstream bookmark before showing the signed-out landing', async () => {
  let resolveSession;
  global.fetch.mockReturnValue(new Promise(resolve => { resolveSession = resolve; }));
  await renderApp('/?app=devstream&source=example#notes');

  expect(screen.getByRole('status')).toHaveTextContent('Checking Datastream sign-in');
  expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Platform applications' })).not.toBeInTheDocument();
  expect(screen.queryByRole('banner', { name: 'Devstream' })).not.toBeInTheDocument();

  await act(async () => { resolveSession(signedOutResponse); });
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Datastream', level: 1 })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Sign in' })).toBeVisible();
  expect(screen.queryByRole('region', { name: 'Platform applications' })).not.toBeInTheDocument();
  expect(window.location.search + window.location.hash).toBe('?source=example#notes');
});

test('the signed-out landing shows rejected credentials and lets the visitor retry', async () => {
  global.fetch.mockResolvedValue(signedOutResponse);
  await renderApp('/');
  submitCredentials('dev');

  expect(await screen.findByRole('alert')).toHaveTextContent('The test username or password was rejected.');
  expect(screen.getByLabelText('Username')).toHaveValue('dev');
  expect(screen.getByLabelText('Password')).toHaveValue('');
  expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
});

test('the signed-out landing inherits stored palette, toggles themes, and keeps apps hidden', async () => {
  localStorage.setItem('platform_hub_palette', 'emerald');
  global.fetch.mockResolvedValue(signedOutResponse);
  await renderApp('/');

  const main = screen.getByRole('main', { name: 'Datastream' });
  expect(main).toHaveAttribute('data-hub-palette', 'emerald');
  expect(screen.getByText('Data Analysis')).toBeVisible();
  expect(screen.getByText('Source Evidence')).toBeVisible();
  expect(screen.getByText('Published Reports')).toBeVisible();
  expect(screen.queryByRole('region', { name: 'Platform applications' })).not.toBeInTheDocument();

  const toggle = screen.getByRole('button', { name: 'Switch to light mode' });
  fireEvent.click(toggle);
  expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  expect(screen.getByRole('button', { name: 'Switch to dark mode' })).toBeVisible();
});

test('the signed-out login page offers a dark-mode-only night snow toggle that persists and stays off signed-in pages', async () => {
  global.fetch.mockResolvedValue(signedOutResponse);
  const { container, unmount } = await renderApp('/');

  const main = screen.getByRole('main', { name: 'Datastream' });
  const snowToggle = screen.getByRole('button', { name: 'Turn on night snow effect' });
  expect(snowToggle).toHaveAttribute('aria-pressed', 'false');
  expect(main).not.toHaveAttribute('data-night-snow');
  expect(container.querySelector('.platform-landing__snow-field')).not.toBeInTheDocument();

  // Enable night snow in dark mode
  fireEvent.click(snowToggle);
  expect(screen.getByRole('button', { name: 'Turn off night snow effect' })).toHaveAttribute('aria-pressed', 'true');
  expect(main).toHaveAttribute('data-night-snow', 'on');
  expect(container.querySelector('.platform-landing__snow-field')).toBeInTheDocument();
  expect(localStorage.getItem('platform_landing_night_snow')).toBe('on');

  // Switching to light mode hides both the toggle and the snow effect
  fireEvent.click(screen.getByRole('button', { name: 'Switch to light mode' }));
  expect(screen.queryByRole('button', { name: /night snow effect/i })).not.toBeInTheDocument();
  expect(main).not.toHaveAttribute('data-night-snow');
  expect(container.querySelector('.platform-landing__snow-field')).not.toBeInTheDocument();

  // Switching back to dark mode restores the user's night snow preference
  fireEvent.click(screen.getByRole('button', { name: 'Switch to dark mode' }));
  expect(screen.getByRole('button', { name: 'Turn off night snow effect' })).toBeVisible();
  expect(main).toHaveAttribute('data-night-snow', 'on');

  // Signed-in Reader page never renders the login-only night snow option
  unmount();
  global.fetch.mockResolvedValue(sessionResponse('user'));
  await renderApp('/');
  expect(screen.queryByRole('button', { name: /night snow effect/i })).not.toBeInTheDocument();
});

test('the reader sees only the two permitted apps and a Devstream bookmark returns to the Hub', async () => {
  delete process.env.REACT_APP_DATASTREAM_CONTEXT_LEDGER_PORT;
  global.fetch.mockResolvedValue(sessionResponse('user'));
  await renderApp('/?app=devstream');
  expect(window.location.search).toBe('');
  expect(screen.getByText('user · Reader', { selector: 'summary' })).toBeVisible();
  const apps = within(screen.getByRole('region', { name: 'Platform applications' }));
  expect(apps.getAllByRole('article')).toHaveLength(2);
  expect(apps.getByRole('link', { name: 'Open local Slipstream' })).toBeVisible();
  expect(apps.getByRole('link', { name: 'Open local Publishing Portal' })).toBeVisible();
  expect(screen.queryByText('Context Ledger')).not.toBeInTheDocument();
  expect(screen.queryByText('Devstream', { exact: true })).not.toBeInTheDocument();
  act(() => {
    window.history.pushState(null, '', '/?app=devstream');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  expect(window.location.search).toBe('');
  expect(screen.queryByRole('banner', { name: 'Devstream' })).not.toBeInTheDocument();
});

test.each(['dev', 'user'])('offers the configured Context Ledger link to %s', async (actor) => {
  process.env.REACT_APP_DATASTREAM_CONTEXT_LEDGER_PORT = '15273';
  global.fetch.mockResolvedValue(sessionResponse(actor));
  await renderApp('/');

  const ledger = within(screen.getByRole('article', { name: 'Context Ledger' }));
  expect(ledger.getByText('Local')).toBeVisible();
  expect(ledger.getByRole('link', { name: 'Open local Context Ledger' }))
    .toHaveAttribute('href', 'http://localhost:15273/');
});

test('the reader workspace provides a collapsible tool dock, working notes, follow-up tracker, and tool directory', async () => {
  global.fetch.mockResolvedValue(sessionResponse('user'));
  const { unmount } = await renderApp('/');

  const toolsAside = screen.getByRole('complementary', { name: 'Workspace tools' });
  const toolsRail = within(toolsAside);
  expect(screen.getByRole('region', { name: 'Document and report structure overview' })).toBeVisible();
  expect(toolsRail.getByRole('heading', { name: 'Working Notes' })).toBeVisible();

  // Create a new working note, edit it, and verify persistence
  fireEvent.click(toolsRail.getByRole('button', { name: 'New note' }));
  fireEvent.change(toolsRail.getByLabelText('Note title'), { target: { value: 'Q4 Ledger Variance' } });
  fireEvent.change(toolsRail.getByLabelText('Note category'), { target: { value: 'Document Check' } });
  fireEvent.change(toolsRail.getByLabelText('Note content'), { target: { value: 'Verify credit CR-9061 on page 2.' } });
  expect(toolsRail.getByRole('option', { name: /Q4 Ledger Variance/i })).toHaveAttribute('aria-selected', 'true');
  expect(localStorage.getItem('datastream_reader_notes_v1_user')).toContain('Q4 Ledger Variance');

  // Collapse the tools sidebar, then re-open straight into Follow-Up Tracker via the dock rail
  fireEvent.click(toolsRail.getByRole('button', { name: 'Collapse workspace tools' }));
  expect(toolsAside).toHaveAttribute('data-collapsed', '');
  expect(toolsRail.queryByRole('heading', { name: 'Working Notes' })).not.toBeInTheDocument();

  fireEvent.click(toolsRail.getByRole('button', { name: 'Follow-Up Tracker' }));
  expect(toolsAside).not.toHaveAttribute('data-collapsed');
  expect(toolsRail.getByRole('heading', { name: 'Follow-Up Tracker' })).toBeVisible();

  // Add and complete a follow-up item
  fireEvent.change(toolsRail.getByLabelText('Follow-up item'), { target: { value: 'Verify Q4 margin footnote' } });
  fireEvent.change(toolsRail.getByLabelText('Follow-up source'), { target: { value: 'Slipstream' } });
  fireEvent.change(toolsRail.getByLabelText('Follow-up priority'), { target: { value: 'high' } });
  fireEvent.click(toolsRail.getByRole('button', { name: 'Add' }));
  expect(toolsRail.getByText('Verify Q4 margin footnote')).toBeVisible();

  fireEvent.click(toolsRail.getByRole('button', { name: 'Mark Verify Q4 margin footnote complete' }));
  fireEvent.click(toolsRail.getByRole('button', { name: /Done \(1\)/ }));
  expect(toolsRail.getByText('Verify Q4 margin footnote')).toBeVisible();

  // Open Tool Directory, browse upcoming tools, filter, and customize rail pinning
  fireEvent.click(toolsRail.getByRole('button', { name: 'Tool Directory' }));
  expect(toolsRail.getByRole('heading', { name: 'Tool Directory' })).toBeVisible();
  expect(toolsRail.getByRole('heading', { name: 'Upcoming Tools' })).toBeVisible();
  expect(toolsRail.getByText('Report Bookmarks')).toBeVisible();
  expect(toolsRail.getByText('Variance Calculator')).toBeVisible();

  fireEvent.click(toolsRail.getByRole('button', { name: 'Unpin Follow-Up Tracker from dock' }));
  const dockNav = within(toolsRail.getByRole('navigation', { name: 'Tool dock' }));
  expect(dockNav.queryByRole('button', { name: 'Follow-Up Tracker' })).not.toBeInTheDocument();

  fireEvent.change(toolsRail.getByLabelText('Filter workspace tools'), { target: { value: 'Variance' } });
  expect(toolsRail.getByText('Variance Calculator')).toBeVisible();
  expect(toolsRail.queryByText('Report Bookmarks')).not.toBeInTheDocument();

  // Re-mount as reader and confirm tool prefs, notes, and follow-ups persisted
  unmount();
  await renderApp('/');
  const reloadedRail = within(screen.getByRole('complementary', { name: 'Workspace tools' }));
  expect(reloadedRail.getByRole('heading', { name: 'Tool Directory' })).toBeVisible();
  fireEvent.click(reloadedRail.getByRole('button', { name: 'Working Notes' }));
  expect(reloadedRail.getByRole('option', { name: /Q4 Ledger Variance/i })).toBeVisible();
  fireEvent.click(reloadedRail.getByRole('option', { name: /Q4 Ledger Variance/i }));
  fireEvent.click(reloadedRail.getByRole('button', { name: 'Delete note' }));
  expect(reloadedRail.queryByRole('option', { name: /Q4 Ledger Variance/i })).not.toBeInTheDocument();
});

test.each([
  ['dev', 'Publisher', 4],
  ['user', 'Reader', 2],
])('%s signs in from the landing and returns to it after sign-out', async (actor, role, appCount) => {
  global.fetch.mockImplementation(async (_url, { method }) => {
    if (method === 'POST') return sessionResponse(actor);
    if (method === 'DELETE') return { ok: true, status: 204 };
    return signedOutResponse;
  });
  await renderApp('/');
  submitCredentials(actor);
  let account = await screen.findByText(`${actor} · ${role}`, { selector: 'summary' });
  expect(within(screen.getByRole('region', { name: 'Platform applications' })).getAllByRole('article')).toHaveLength(appCount);
  if (actor === 'dev') {
    fireEvent.click(screen.getByRole('link', { name: 'Open Devstream' }));
    account = within(screen.getByRole('banner', { name: 'Devstream' })).getByText('dev · Publisher');
  }
  fireEvent.click(account);
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

  expect(await screen.findByRole('button', { name: 'Sign in' })).toBeVisible();
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Datastream' })).toHaveFocus());
  expect(screen.queryByRole('region', { name: 'Platform applications' })).not.toBeInTheDocument();
  expect(screen.queryByRole('banner', { name: 'Devstream', hidden: true })).not.toBeInTheDocument();
  expect(window.location.search).toBe('');
  expect(global.fetch).toHaveBeenCalledWith(SESSION_URL, expect.objectContaining({ method: 'POST' }));
  expect(global.fetch).toHaveBeenCalledWith(SESSION_URL, expect.objectContaining({
    method: 'DELETE', headers: expect.objectContaining({ 'X-Datastream-CSRF': 'test' }),
  }));
});

test('the default hub opens Devstream with the keyboard and preserves its destination across navigation', async () => {
  await renderApp('/?source=example#notes');

  const launch = screen.getByRole('link', { name: 'Open Devstream' });
  expect(screen.getByRole('heading', { name: 'Datastream' })).toBeVisible();
  expect(document.title).toBe('Datastream');
  expect(screen.queryByRole('banner', { name: 'Devstream' })).not.toBeInTheDocument();
  expect(axios.get).not.toHaveBeenCalled();
  expect(new URL(launch.href).searchParams.get('source')).toBe('example');
  expect(new URL(launch.href).hash).toBe('#notes');

  for (let step = 0; step < 20 && document.activeElement !== launch; step += 1) {
    userEvent.tab();
  }
  expect(launch).toHaveFocus();
  act(() => { userEvent.keyboard('{Enter}'); });
  expect(window.location.search).toBe('?source=example&app=devstream');
  expect(document.title).toBe('Devstream | Datastream');
  expect(screen.getByRole('main')).toHaveFocus();
  expect(screen.getByRole('button', { name: 'Devstream home' })).toBeVisible();
  const navigation = within(screen.getByRole('navigation', { name: 'Main navigation' }));
  expect(navigation.getByRole('button', { name: 'Workspace' })).toHaveAttribute('aria-current', 'page');
  fireEvent.click(navigation.getByRole('button', { name: 'Data Tools' }));

  await traverseBrowser('back');
  expect(screen.getByRole('heading', { name: 'Datastream' })).toHaveFocus();
  expect(screen.queryByRole('navigation', { name: 'Main navigation' })).not.toBeInTheDocument();

  await traverseBrowser('forward');
  expect(navigation.getByRole('button', { name: 'Data Tools' })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByRole('region', { name: 'Data Tools' })).toBeVisible();

  fireEvent.click(screen.getByRole('link', { name: 'Datastream hub' }));
  expect(window.location.search).toBe('?source=example');
  expect(window.location.hash).toBe('#notes');
  expect(screen.getByRole('heading', { name: 'Datastream' })).toHaveFocus();
  fireEvent.click(screen.getByRole('link', { name: 'Open Devstream' }));
  expect(navigation.getByRole('button', { name: 'Data Tools' })).toHaveAttribute('aria-current', 'page');
});

test('legacy workspace bookmarks open Devstream and the hub provides the current launch address', async () => {
  await renderApp('/?app=datastream&source=example#notes');

  expect(screen.getByRole('banner', { name: 'Devstream' })).toBeVisible();
  expect(document.title).toBe('Devstream | Datastream');
  fireEvent.click(screen.getByRole('link', { name: 'Datastream hub' }));

  expect(window.location.search).toBe('?source=example');
  expect(window.location.hash).toBe('#notes');
  expect(screen.getByRole('link', { name: 'Open Devstream' })).toHaveAttribute(
    'href', new URL('/?source=example&app=devstream#notes', window.location.origin).href
  );
});

test('the hub does not handle keyboard shortcuts from retained Analytics', async () => {
  await renderApp();
  fireEvent.click(screen.getByRole('button', { name: 'Analytics', exact: true }));
  const analytics = screen.getByRole('region', { name: 'Analytics workspace' });
  expect(fireEvent.keyDown(analytics, { key: 'z', ctrlKey: true })).toBe(false);

  fireEvent.click(screen.getByRole('link', { name: 'Datastream hub' }));
  expect(fireEvent.keyDown(screen.getByRole('main'), { key: 'z', ctrlKey: true })).toBe(true);
});

test('a workspace dialog stays off the hub and keeps its unsaved draft on browser forward', async () => {
  const rows = [{ Customer: 'customer-42' }];
  axios.post.mockResolvedValue({ data: {
    data_preview: rows,
    full_data: rows,
    source: { source_id: 'orders-source' },
    semantic_model: { dimensions: [], metrics: [] },
    workspace: { workspace_id: 'orders-workspace', primary_source_id: 'orders-source', version: 1, sources: [{ source_id: 'orders-source' }] },
    analysis_context: { workspace_id: 'orders-workspace' },
  } });
  const { container } = await renderApp('/');
  fireEvent.click(screen.getByRole('link', { name: 'Open Devstream' }));
  fireEvent.click(within(screen.getByRole('banner', { name: 'Devstream' })).getByRole('button', { name: 'Upload data' }));
  const file = new File(['Customer\ncustomer-42\n'], 'orders.csv', { type: 'text/csv' });
  fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } });
  fireEvent.click(screen.getByRole('button', { name: 'Complete Import' }));
  const workspace = within(await screen.findByRole('region', { name: 'Workspace' }));
  fireEvent.click(await workspace.findByRole('button', { name: 'Save Dataset' }));

  const dialog = screen.getByRole('dialog', { name: 'Save Dataset' });
  const name = within(dialog).getByRole('textbox', { name: 'Dataset name' });
  name.focus();
  fireEvent.change(name, { target: { value: 'Unsaved orders draft' } });

  await traverseBrowser('back');
  expect(screen.getByRole('heading', { name: 'Datastream' })).toHaveFocus();
  expect(dialog).not.toBeVisible();

  await traverseBrowser('forward');
  expect(dialog).toBeVisible();
  expect(name).toHaveFocus();
  expect(name).toHaveValue('Unsaved orders draft');
});

test('opens file import and Data Hub from an empty Workspace', async () => {
  axios.get.mockResolvedValue({ data: { datasets: [] } });
  await renderApp();

  const canvas = within(screen.getByRole('main'));
  fireEvent.click(canvas.getByRole('button', { name: 'Upload data' }));
  expect(screen.getByRole('button', { name: 'Browse Files' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Back to Sources' }));
  expect(screen.getByRole('button', { name: /Local File/ })).toBeVisible();

  fireEvent.click(canvas.getByRole('button', { name: 'Open from Data Hub' }));
  expect(await screen.findByText('No saved datasets yet')).toBeVisible();
  expect(axios.get).toHaveBeenCalledWith(expect.stringMatching(/\/api\/datahub\/datasets$/), { signal: expect.anything() });

  const banner = within(screen.getByRole('banner', { name: 'Devstream' }));
  fireEvent.click(banner.getByRole('button', { name: 'Upload data' }));
  expect(screen.getByRole('button', { name: 'Browse Files' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Browse saved datasets' }));
  expect(screen.getByRole('heading', { name: 'Data Hub', level: 1 })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Browse Files' })).not.toBeInTheDocument();
  fireEvent.click(banner.getByRole('button', { name: 'Data Hub' }));
  expect(screen.getByRole('searchbox', { name: 'Search datasets' })).toBeVisible();
});

test('an upload attaches its dataset and enables Data Preview', async () => {
  axios.post.mockResolvedValue({ data: {
    source: { source_id: 'orders-source' },
    data_preview: [{ Customer: 'customer-42' }],
    full_data: [{ Customer: 'customer-42' }],
    semantic_model: { dimensions: [], metrics: [] },
    workspace: { workspace_id: 'orders-workspace', sources: [] },
    analysis_context: { workspace_id: 'orders-workspace' },
  } });
  const { container } = await renderApp();
  const banner = within(screen.getByRole('banner', { name: 'Devstream' }));
  fireEvent.click(banner.getByRole('button', { name: 'Upload data' }));
  expect(banner.getByRole('button', { name: 'Data Preview' })).toBeDisabled();
  const file = new File(['Customer\ncustomer-42\n'], 'orders.csv', { type: 'text/csv' });
  fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } });
  fireEvent.click(screen.getByRole('button', { name: 'Complete Import' }));
  const workspace = within(screen.getByRole('region', { name: 'Workspace' }));
  expect(await workspace.findByRole('heading', { name: 'orders.csv', level: 1 })).toBeVisible();
  expect(workspace.getByRole('heading', { name: 'Deterministic dataset summary', level: 2 })).toBeVisible();
  expect(within(workspace.getByRole('table', { name: 'Deterministic field summary' })).getByText('Customer')).toBeVisible();
  expect(screen.queryByText('customer-42')).not.toBeInTheDocument();
  expect(axios.post.mock.calls[0][1].get('file')).toEqual(file);
  expect(banner.getByRole('button', { name: 'Data Preview' })).toBeEnabled();
  expect(workspace.getByRole('button', { name: 'Browse data tools' })).toBeVisible();
  fireEvent.click(banner.getByRole('button', { name: 'Data Preview' }));
  expect(screen.getByText('customer-42')).toBeVisible();
  fireEvent.click(screen.getByTitle('Minimize'));
  await waitFor(() => expect(screen.queryByText('customer-42')).not.toBeInTheDocument());
  expect(workspace.getByRole('heading', { name: 'Deterministic dataset summary', level: 2 })).toBeVisible();
});

test('upload and Refine stay out of Data Hub until Save Dataset, then the full edited rows reopen', async () => {
  const initialRows = Array.from({ length: 132 }, (_, index) => ({ Order: `order-${index}` }));
  const envelope = (id, rows) => ({
    data_preview: rows.slice(0, 5), full_data: rows, source: { source_id: id, name: 'orders.csv' },
    workspace: { workspace_id: `ws-${id}`, primary_source_id: id, version: 1, sources: [{ source_id: id }] },
    analysis_context: { workspace_id: `ws-${id}`, workspace_version: 1, primary_source_id: id, source_ids: [id], relationship_ids: [] },
    semantic_model: { dimensions: [], metrics: [] },
  });
  const original = envelope('uploaded', initialRows);
  const refined = envelope('refined', initialRows.slice(1));
  let entry;
  let finishRefine;
  axios.get.mockImplementation(async () => ({ data: { datasets: entry ? [entry] : [] } }));
  axios.post.mockImplementation(async (url, payload) => {
    if (url.endsWith('/api/upload')) return { data: original };
    if (url.endsWith('/api/numbers')) return { data: { data_info: 'Data overview' } };
    if (url.endsWith('/refine-working')) return new Promise(resolve => { finishRefine = resolve; });
    if (url.endsWith('/saved-datasets')) {
      entry = { dataset_id: 'saved-orders', name: payload.name, revision: (entry?.revision || 0) + 1, kind: 'refined' };
      return { data: { dataset: entry } };
    }
    if (url.endsWith('/saved-orders/open')) return { data: { dataset: entry, ...refined } };
    throw new Error(url);
  });
  const { container, unmount } = await renderApp();
  const banner = within(screen.getByRole('banner', { name: 'Devstream' }));
  const navigation = within(screen.getByRole('navigation', { name: 'Main navigation' }));
  fireEvent.click(navigation.getByRole('button', { name: 'Data Hub' }));
  expect(await screen.findByText('No saved datasets yet')).toBeVisible();
  fireEvent.click(banner.getByRole('button', { name: 'Upload data' }));
  const file = new File(['Order\norder-0\n'], 'orders.csv', { type: 'text/csv' });
  fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } });
  fireEvent.click(screen.getByRole('button', { name: 'Complete Import' }));
  expect(await within(await screen.findByRole('region', { name: 'Workspace' })).findByRole('heading', { name: 'orders.csv', level: 1 })).toBeVisible();
  expect(screen.queryByText('order-0')).not.toBeInTheDocument();
  expect(navigation.getByRole('button', { name: 'Workspace' })).toHaveAttribute('aria-current', 'page');
  expect(banner.getByRole('button', { name: 'Save Dataset' })).toBeVisible();
  fireEvent.click(navigation.getByRole('button', { name: 'Data Hub' }));
  expect(await screen.findByText('No saved datasets yet')).toBeVisible();
  fireEvent.click(navigation.getByRole('button', { name: 'Workspace' }));

  fireEvent.click(navigation.getByRole('button', { name: 'Data Tools' }));
  const tools = within(screen.getByRole('region', { name: 'Data Tools' }));
  expect(tools.getByText('orders.csv')).toBeVisible();
  expect(tools.getByText('132')).toBeVisible();
  expect(within(tools.getByRole('table', { name: 'Working rows' })).getByText('order-0')).toBeVisible();
  fireEvent.click(tools.getByRole('button', { name: 'Filter rows' }));
  fireEvent.change(tools.getByRole('textbox', { name: 'Value' }), { target: { value: 'order-131' } });
  fireEvent.click(tools.getByRole('button', { name: 'Apply preview filter' }));
  expect(within(tools.getByRole('table', { name: 'Matching rows' })).getByText('order-131')).toBeVisible();
  fireEvent.click(navigation.getByRole('button', { name: 'Workspace' }));
  fireEvent.click(within(screen.getByRole('region', { name: 'Workspace' })).getByRole('button', { name: 'Refine data' }));
  const editor = within(screen.getByRole('region', { name: 'Power Query Editor' }));
  expect(screen.queryByRole('dialog', { name: 'Power Query Editor' })).not.toBeInTheDocument();
  const sourcePreview = within(editor.getByRole('table', { name: 'Current data' }));
  expect(sourcePreview.getByRole('columnheader', { name: 'Order' })).toBeVisible();
  expect(sourcePreview.getByText('order-0')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Missing & Rows' }));
  fireEvent.click(screen.getByRole('button', { name: 'Remove Top' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add Step' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply All' }));
  expect(screen.getByRole('button', { name: 'Save Dataset' })).toBeDisabled();
  await act(async () => finishRefine({ data: refined }));
  expect(await screen.findByText(/Refine changes applied/)).toBeVisible();
  expect(navigation.getByRole('button', { name: 'Data Tools' })).toHaveAttribute('aria-current', 'page');
  expect(await screen.findByText('order-1')).toBeVisible();
  expect(screen.queryByText('order-0')).not.toBeInTheDocument();
  expect(axios.post).toHaveBeenCalledWith(expect.stringMatching(/refine-working$/), expect.objectContaining({
    source_id: 'uploaded', steps: [{ type: 'remove_top_rows', params: { count: 1 } }],
  }), expect.any(Object));
  fireEvent.click(navigation.getByRole('button', { name: 'Data Hub' }));
  expect(await screen.findByText('No saved datasets yet')).toBeVisible();
  fireEvent.click(navigation.getByRole('button', { name: 'Data Tools' }));

  fireEvent.click(within(screen.getByRole('region', { name: 'Data Tools' })).getByRole('button', { name: 'Save Dataset' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Save Dataset' }));
  fireEvent.change(dialog.getByRole('textbox', { name: 'Dataset name' }), { target: { value: 'Refined orders' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Save to Data Hub' }));
  expect(await screen.findByText(/Saved “Refined orders” to Data Hub/)).toBeVisible();
  expect(axios.post).toHaveBeenCalledWith(expect.stringMatching(/saved-datasets$/), expect.objectContaining({
    workspace_id: 'ws-refined', source_id: 'refined', kind: 'current', name: 'Refined orders',
  }), expect.any(Object));

  unmount();
  await renderApp();
  const reopenedBanner = within(screen.getByRole('banner', { name: 'Devstream' }));
  fireEvent.click(reopenedBanner.getByRole('button', { name: 'Data Hub' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Open dataset' }));
  expect(await within(await screen.findByRole('region', { name: 'Workspace' })).findByRole('heading', { name: 'Refined orders', level: 1 })).toBeVisible();
  expect(screen.queryByText('order-1')).not.toBeInTheDocument();
  fireEvent.click(within(screen.getByRole('region', { name: 'Workspace' })).getByRole('button', { name: 'Inspect rows' }));
  expect(screen.getByText('order-1')).toBeVisible();
  expect(screen.getByText('order-131')).toBeVisible();
  expect(screen.queryByText('order-0')).not.toBeInTheDocument();
  fireEvent.click(reopenedBanner.getByRole('button', { name: 'Save Dataset' }));
  const updateDialog = within(screen.getByRole('dialog', { name: 'Save Dataset' }));
  expect(updateDialog.getByRole('button', { name: 'Save a copy' })).toBeVisible();
  fireEvent.click(updateDialog.getByRole('button', { name: 'Update dataset' }));
  await waitFor(() => expect(axios.post).toHaveBeenCalledWith(expect.stringMatching(/saved-datasets$/), expect.objectContaining({
    dataset_id: 'saved-orders', expected_revision: 1,
  }), expect.any(Object)));
});

test('opening a saved model restores full workbench data and offers its exact Analytics scope without replacing a draft', async () => {
  const previous = { kind: 'datahub', id: 'orders-1', name: 'Orders' };
  const selected = { kind: 'model', dataset_id: 'orders-2', name: 'Orders', revision: 1 };
  const context = { workspace_id: 'saved-orders-workspace', workspace_version: 1, primary_source_id: 'orders-primary',
    source_ids: ['orders-primary', 'orders-items'], relationship_ids: ['orders-to-items'] };
  const rows = Array.from({ length: 131 }, (_, index) => ({ line: `restored-${index}` }));
  const workspace = emptyWorkspace();
  workspace.lastView = 'explore';
  workspace.drafts.current = { config: { ...defaultAnalysis(previous), title: 'Existing draft' } };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(workspace));
  axios.get.mockResolvedValue({ data: { datasets: [
    { dataset_id: 'orders-1', name: 'Orders', kind: 'source', revision: 1 }, selected,
  ] } });
  axios.post.mockResolvedValue({ data: {
    dataset: selected, data_preview: rows.slice(0, 5), full_data: rows,
    source: { source_id: context.primary_source_id }, semantic_model: { dimensions: [], metrics: [] },
    workspace: { workspace_id: context.workspace_id, primary_source_id: context.primary_source_id, version: 1, sources: [{}, {}] },
    analysis_context: context,
  } });
  global.fetch = jest.fn(async (url, options) => {
    if (url === SESSION_URL) return sessionResponse();
    const payload = options?.body && JSON.parse(options.body);
    if (!payload) return { ok: true, json: async () => [previous] };
    return { ok: true, json: async () => ({ fields: [], metrics: [] }) };
  });
  await renderApp();

  const banner = within(screen.getByRole('banner', { name: 'Devstream' }));
  const navigation = within(screen.getByRole('navigation', { name: 'Main navigation' }));
  fireEvent.click(navigation.getByRole('button', { name: 'Data Hub' }));
  const namedRecord = await screen.findByRole('button', { name: 'View details for Orders (orders-2)' });
  fireEvent.click(within(namedRecord.closest('li')).getByRole('button', { name: 'Open dataset' }));
  expect(await within(await screen.findByRole('region', { name: 'Workspace' })).findByRole('heading', { name: 'Orders', level: 1 })).toBeVisible();
  expect(screen.queryByText('restored-0')).not.toBeInTheDocument();
  expect(navigation.getByRole('button', { name: 'Workspace' })).toHaveAttribute('aria-current', 'page');
  fireEvent.click(within(screen.getByRole('region', { name: 'Workspace' })).getByRole('button', { name: 'Inspect rows' }));
  expect(screen.getByText('restored-130')).toBeVisible();
  fireEvent.click(navigation.getByRole('button', { name: 'Data Model' }));
  expect(screen.getByText(context.workspace_id)).toBeVisible();
  const drafts = JSON.parse(localStorage.getItem(STORAGE_KEY)).drafts;
  expect(Object.values(drafts)).toContainEqual(expect.objectContaining({
    config: expect.objectContaining({ title: 'Existing draft', source: previous }),
  }));
  fireEvent.click(navigation.getByRole('button', { name: 'Analytics' }));
  const selector = await screen.findByRole('combobox', { name: 'Analytics dataset' });
  expect(selector).toHaveValue('datahub:orders-1');
  fireEvent.change(selector, { target: { value: `workspace:${context.workspace_id}` } });
  await waitFor(() => {
    const request = global.fetch.mock.calls.map(([, options]) => options?.body && JSON.parse(options.body))
      .find(payload => payload?.source?.id === context.workspace_id);
    expect(request).toMatchObject({ source: { kind: 'workspace', analysis_context: context }, metadata_only: true });
    expect(request).not.toHaveProperty('dataset');
  });
});

test('the header exposes primary destinations and dismisses secondary actions from the keyboard', async () => {
  await renderApp();
  const banner = within(screen.getByRole('banner', { name: 'Devstream' }));
  const nav = within(banner.getByRole('navigation', { name: 'Main navigation' }));
  expect(nav.getByRole('button', { name: 'Workspace' })).toHaveAttribute('aria-current', 'page');
  for (const label of ['Data Tools', 'Data Hub', 'Data Model', 'Analytics', 'ML Studio']) {
    expect(nav.getByRole('button', { name: label })).toBeVisible();
  }
  fireEvent.click(nav.getByRole('button', { name: 'Data Model' }));
  expect(nav.getByRole('button', { name: 'Data Model' })).toHaveAttribute('aria-current', 'page');
  expect(banner.getByRole('button', { name: 'AI Chat' })).toBeVisible();
  expect(banner.queryByRole('button', { name: 'Commands' })).not.toBeInTheDocument();

  const more = banner.getByLabelText('More actions');
  fireEvent.click(more);
  expect(banner.getByRole('button', { name: 'Connect API' })).toBeVisible();
  fireEvent.keyDown(banner.getByRole('button', { name: 'Connect API' }), { key: 'Escape' });
  expect(more.closest('details')).not.toHaveAttribute('open');
  expect(more).toHaveFocus();
});

test('Data Tools exposes the actual data work and guides an empty workspace to a source', async () => {
  await renderApp();
  const nav = within(screen.getByRole('navigation', { name: 'Main navigation' }));
  fireEvent.click(screen.getByTitle('Expand Data Pane'));
  expect(screen.getByTitle('Collapse Data Pane')).toBeVisible();
  fireEvent.click(nav.getByRole('button', { name: 'Data Tools' }));
  expect(screen.getByTitle('Expand Data Pane')).toBeVisible();
  expect(nav.getByRole('button', { name: 'Data Tools' })).toHaveAttribute('aria-current', 'page');
  const tools = within(screen.getByRole('region', { name: 'Data Tools' }));
  for (const name of ['Power Query', 'Filter rows', 'Inspect rows', 'Fields and metrics', 'Column profile', 'Duplicate rows', 'Data Model']) {
    expect(tools.getByRole('button', { name })).toBeDisabled();
  }
  expect(tools.getByRole('button', { name: 'Upload data' })).toBeEnabled();
  expect(tools.getByRole('button', { name: 'Open Data Hub' })).toBeEnabled();
  fireEvent.click(tools.getByRole('button', { name: 'Connect API' }));
  expect(tools.getByRole('textbox', { name: 'Endpoint URL' })).toBeVisible();
});

test('loads API results into the inline grid and discards a connection response after leaving its tool', async () => {
  let finishStale;
  axios.post.mockImplementation((url, payload) => {
    if (url.endsWith('/api/fetch_external_data')) {
      if (payload.api_url.endsWith('/stale')) return new Promise(resolve => { finishStale = resolve; });
      return Promise.resolve({ data: { data_preview: [{ Region: 'North' }], semantic_model: { dataset: { name: 'API orders' } } } });
    }
    return Promise.resolve({ data: {} });
  });
  await renderApp();
  const nav = within(screen.getByRole('navigation', { name: 'Main navigation' }));
  fireEvent.click(nav.getByRole('button', { name: 'Data Tools' }));
  const connect = url => {
    const tools = within(screen.getByRole('region', { name: 'Data Tools' }));
    fireEvent.click(tools.getByRole('button', { name: 'Connect API' }));
    fireEvent.change(tools.getByRole('textbox', { name: 'Endpoint URL' }), { target: { value: url } });
    fireEvent.click(tools.getByRole('button', { name: 'Fetch Data' }));
  };
  connect('https://example.com/stale');
  const signal = axios.post.mock.calls.find(([, payload]) => payload?.api_url?.endsWith('/stale'))[2].signal;
  fireEvent.click(within(screen.getByRole('region', { name: 'Data Tools' })).getByRole('button', { name: 'Connect database' }));
  expect(signal.aborted).toBe(true);
  await act(async () => finishStale({ data: { data_preview: [{ Region: 'Stale' }] } }));
  expect(screen.getByRole('heading', { name: 'Connect database' })).toBeVisible();

  connect('https://example.com/orders');
  expect(await screen.findByRole('table', { name: 'Working rows' })).toHaveTextContent('North');
  expect(screen.getByText('API orders')).toBeVisible();
  expect(screen.queryByText('Stale')).not.toBeInTheDocument();
  expect(nav.getByRole('button', { name: 'Data Tools' })).toHaveAttribute('aria-current', 'page');
});

test('a completed upload does not replace a connection panel opened while it was pending', async () => {
  let finishUpload;
  axios.post.mockReturnValue(new Promise(resolve => { finishUpload = resolve; }));
  const { container } = await renderApp();
  const banner = within(screen.getByRole('banner', { name: 'Devstream' }));
  fireEvent.click(banner.getByRole('button', { name: 'Upload data' }));
  const file = new File(['Customer\ncustomer-43\n'], 'orders.csv', { type: 'text/csv' });
  fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } });
  fireEvent.click(screen.getByRole('button', { name: 'Complete Import' }));

  fireEvent.click(banner.getByLabelText('More actions'));
  fireEvent.click(banner.getByRole('button', { name: 'Connect API' }));
  expect(screen.getByPlaceholderText('https://api.example.com/data')).toBeVisible();
  finishUpload({ data: {
    source: { source_id: 'orders-source' },
    data_preview: [{ Customer: 'customer-43' }],
    semantic_model: { dimensions: [], metrics: [] },
  } });
  expect(await within(screen.getByRole('region', { name: 'Workspace' })).findByRole('heading', { name: 'orders.csv', level: 1 })).toBeVisible();
  expect(screen.queryByText('customer-43')).not.toBeInTheDocument();
  expect(screen.getByPlaceholderText('https://api.example.com/data')).toBeVisible();
});

test('multi-table PostgreSQL model opens Power Query, prepares payments while keeping cases primary, and saves/reopens', async () => {
  const mkCaps = (paymentsId) => ({
    refine: true,
    save_kind: 'model',
    refine_mode: 'multi_table',
    refine_unavailable_reason: null,
    refine_members: [
      { source_id: 'src-cases', name: 'court.cases', qualified_name: 'court.cases', schema_name: 'court', table_name: 'cases', alias: 'cases', role: 'primary', source_kind: 'sql', row_count: 4, column_count: 2, eligible: true, unavailable_code: null, unavailable_reason: null },
      { source_id: 'src-status', name: 'court.case_status', qualified_name: 'court.case_status', schema_name: 'court', table_name: 'case_status', alias: 'case_status', role: 'lookup', source_kind: 'sql', row_count: 20, column_count: 2, eligible: true, unavailable_code: null, unavailable_reason: null },
      { source_id: paymentsId, name: 'court.payments', qualified_name: 'court.payments', schema_name: 'court', table_name: 'payments', alias: 'payments', role: 'lookup', source_kind: 'sql', row_count: 5, column_count: 3, eligible: true, unavailable_code: null, unavailable_reason: null },
    ],
  });
  const savedEntry = { dataset_id: 'saved-court', name: 'Court Model', kind: 'model', revision: 1 };
  const initialOpen = {
    dataset: savedEntry,
    workspace: {
      workspace_id: 'ws-court-1', version: 1, workspace_kind: 'postgres', primary_source_id: 'src-cases',
      sources: [
        { source_id: 'src-cases', alias: 'cases', role: 'primary' },
        { source_id: 'src-status', alias: 'case_status', role: 'lookup' },
        { source_id: 'src-payments-1', alias: 'payments', role: 'lookup' },
      ],
    },
    source: { source_id: 'src-cases', name: 'court.cases', source_kind: 'sql' },
    sources: [
      { source_id: 'src-cases', name: 'court.cases', source_kind: 'sql' },
      { source_id: 'src-status', name: 'court.case_status', source_kind: 'sql' },
      { source_id: 'src-payments-1', name: 'court.payments', source_kind: 'sql' },
    ],
    analysis_context: { workspace_id: 'ws-court-1', workspace_version: 1, primary_source_id: 'src-cases', source_ids: ['src-cases', 'src-status', 'src-payments-1'], relationship_ids: ['rel-1'] },
    semantic_model: { dimensions: [], metrics: [] },
    data_preview: [{ 'cases.case_id': 1, 'payments.amount': 10 }],
    full_data: [{ 'cases.case_id': 1, 'payments.amount': 10 }],
    capabilities: mkCaps('src-payments-1'),
  };
  const appliedModel = {
    workspace: {
      workspace_id: 'ws-court-2', version: 1, workspace_kind: 'postgres', primary_source_id: 'src-cases',
      sources: [
        { source_id: 'src-cases', alias: 'cases', role: 'primary' },
        { source_id: 'src-status', alias: 'case_status', role: 'lookup' },
        { source_id: 'src-payments-2', alias: 'payments', role: 'lookup' },
      ],
    },
    source: { source_id: 'src-cases', name: 'court.cases', source_kind: 'sql' },
    sources: [
      { source_id: 'src-cases', name: 'court.cases', source_kind: 'sql' },
      { source_id: 'src-status', name: 'court.case_status', source_kind: 'sql' },
      { source_id: 'src-payments-2', name: 'court.payments', source_kind: 'sql' },
    ],
    prepared_source_id: 'src-payments-2',
    replaced_source_id: 'src-payments-1',
    analysis_context: { workspace_id: 'ws-court-2', workspace_version: 1, primary_source_id: 'src-cases', source_ids: ['src-cases', 'src-status', 'src-payments-2'], relationship_ids: ['rel-2'] },
    semantic_model: { dimensions: [], metrics: [] },
    data_preview: [{ 'cases.case_id': 1, 'payments.note': 'WIRE' }],
    full_data: [{ 'cases.case_id': 1, 'payments.note': 'WIRE' }],
    capabilities: mkCaps('src-payments-2'),
  };

  axios.get.mockResolvedValue({ data: { datasets: [savedEntry] } });
  axios.post.mockImplementation(async (url, payload) => {
    if (url.endsWith('/saved-court/open')) return { data: initialOpen };
    if (url.endsWith('/refine-preview')) {
      if (payload.source_id === 'src-cases') {
        return { data: { preview: [{ case_id: 1, caption: 'A' }], row_count: 4, schema: [{ name: 'case_id' }, { name: 'caption' }], source_fingerprint: 'sha256:cases', dependency_impact: { status: 'ok', blocking: false, warnings: [], errors: [] } } };
      }
      if (payload.source_id === 'src-payments-1') {
        return { data: { preview: [{ payment_id: 1, case_id: 1, note: payload.steps.length ? 'wire' : '  wire  ' }], row_count: 5, schema: [{ name: 'payment_id' }, { name: 'case_id' }, { name: 'note' }], source_fingerprint: 'sha256:pay1', dependency_impact: { status: 'ok', blocking: false, warnings: [], errors: [] } } };
      }
      if (payload.source_id === 'src-payments-2') {
        return { data: { preview: [{ payment_id: 1, case_id: 1, note: 'WIRE' }], row_count: 5, schema: [{ name: 'payment_id' }, { name: 'case_id' }, { name: 'note' }], source_fingerprint: 'sha256:pay2', dependency_impact: { status: 'ok', blocking: false, warnings: [], errors: [] } } };
      }
    }
    if (url.endsWith('/refine-working')) return { data: appliedModel };
    if (url.endsWith('/saved-datasets')) return { data: { dataset: { ...savedEntry, revision: 2 } } };
    throw new Error(`Unexpected POST ${url}`);
  });

  await renderApp();
  const navigation = within(screen.getByRole('navigation', { name: 'Main navigation' }));
  fireEvent.click(navigation.getByRole('button', { name: 'Data Hub' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Open dataset' }));

  const workspace = within(await screen.findByRole('region', { name: 'Workspace' }));
  const refineButton = workspace.getByRole('button', { name: 'Refine data' });
  expect(refineButton).toBeEnabled();
  fireEvent.click(refineButton);

  const editor = within(screen.getByRole('region', { name: 'Power Query Editor' }));
  await editor.findByRole('table', { name: 'Current data — court.cases' });

  const picker = editor.getByRole('combobox', { name: 'Target table' });
  expect(picker).toHaveValue('src-cases');
  fireEvent.change(picker, { target: { value: 'src-payments-1' } });
  await editor.findByRole('table', { name: 'Current data — court.payments' });

  fireEvent.click(editor.getByRole('button', { name: /Trim Whitespace/i }));
  fireEvent.click(editor.getByRole('button', { name: 'Add Step' }));
  fireEvent.click(editor.getByRole('button', { name: 'Preview court.payments' }));
  await editor.findByRole('table', { name: 'Preview of applied steps — court.payments' });

  fireEvent.click(editor.getByRole('button', { name: 'Apply to court.payments' }));
  expect(await screen.findByText(/Refine changes applied/)).toBeVisible();

  // Editor stays focused on prepared court.payments (src-payments-2) after Apply.
  const refreshedEditor = within(screen.getByRole('region', { name: 'Power Query Editor' }));
  expect(refreshedEditor.getByRole('combobox', { name: 'Target table' })).toHaveValue('src-payments-2');
  const refreshedTable = within(await refreshedEditor.findByRole('table', { name: 'Current data — court.payments' }));
  expect(refreshedTable.getByRole('cell', { name: 'WIRE' })).toBeVisible();

  // Save Dataset saves the new working model with cases still primary (src-cases).
  fireEvent.click(within(screen.getByRole('region', { name: 'Data Tools' })).getByRole('button', { name: 'Save Dataset' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Save Dataset' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Update dataset' }));
  await waitFor(() => {
    expect(axios.post).toHaveBeenCalledWith(
      expect.stringMatching(/saved-datasets$/),
      expect.objectContaining({
        workspace_id: 'ws-court-2',
        source_id: 'src-cases',
        dataset_id: 'saved-court',
        expected_revision: 1,
      }),
      expect.any(Object)
    );
  });
});
