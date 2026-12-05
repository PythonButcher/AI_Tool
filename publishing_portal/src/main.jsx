import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowLeft, ChevronDown, ChevronRight, CircleAlert, FileCode2, FilePlus2, FileSpreadsheet,
  Home, LayoutDashboard, LibraryBig, LogOut, Menu, Moon, PanelLeftClose, RefreshCw, SearchX,
  ShieldCheck, Sun, Table2, Upload, User,
} from 'lucide-react';
import Dashboards from './Dashboards.jsx';
import Library from './Library.jsx';
import { PublishSnapshot } from './Publications.jsx';
import PublishReport from './PublishReport.jsx';
import ReportDetail from './ReportDetail.jsx';
import { Link, useLocation } from './navigation.jsx';
import './styles.css';

const SESSION_API = '/api/publishing/v1/test-session';

function parseSession(data) {
  if (!data || typeof data !== 'object') return null;
  const { tenant_id, actor_id, can_publish, csrf_token } = data;
  if (typeof tenant_id !== 'string' || !tenant_id || typeof actor_id !== 'string' || !actor_id ||
      typeof can_publish !== 'boolean' || typeof csrf_token !== 'string' || !csrf_token) return null;
  return { tenant_id, actor_id, can_publish, csrf_token };
}

async function readJson(response) {
  if (response.status === 204) return null;
  try { const text = await response.text(); return text ? JSON.parse(text) : null; } catch { return null; }
}

const safeError = (body, fallback) => (typeof body?.error === 'string' && body.error.trim() ? body.error.trim() : fallback);

function useTestSession() {
  const [auth, setAuth] = useState({ status: 'checking', session: null, error: '', errorCode: '' });
  const [pending, setPending] = useState(null);
  const mounted = useRef(true);
  const seq = useRef(0);
  const mutating = useRef(false);
  const sessionRef = useRef(null);
  const controllers = useRef(new Set());

  const run = useCallback(async ({ kind, method, headers, body, lock }) => {
    if (mutating.current) return null;
    if (lock) mutating.current = true;
    const id = ++seq.current;
    setPending(current => (lock || !current ? kind : current));
    if (kind !== 'check') setAuth(current => ({ ...current, error: '', errorCode: '' }));
    const controller = new AbortController();
    controllers.current.add(controller);
    try {
      const response = await fetch(SESSION_API, {
        method, credentials: 'same-origin', cache: 'no-store',
        headers: { Accept: 'application/json', ...headers },
        body, signal: controller.signal,
      });
      const data = await readJson(response);
      if (!mounted.current || id !== seq.current) return null;
      return { status: response.status, data };
    } catch {
      if (!mounted.current || id !== seq.current) return null;
      return { status: 0, data: null };
    } finally {
      controllers.current.delete(controller);
      if (lock) mutating.current = false;
      if (mounted.current && id === seq.current) setPending(null);
    }
  }, []);

  const updateAuth = useCallback((status, session, error = '', errorCode = '') => {
    sessionRef.current = session;
    setAuth({ status, session, error, errorCode });
  }, []);

  const loadSession = useCallback(async (explicit = false) => {
    const result = await run({ kind: 'check', method: 'GET', lock: explicit });
    if (!result) return;
    const { status, data } = result;
    if (status === 200) {
      const next = parseSession(data);
      updateAuth(next ? 'signed-in' : 'unavailable', next, next ? '' : 'Test sign-in service is unavailable.', next ? '' : 'unavailable');
    } else if (status === 401) updateAuth('signed-out', null);
    else if (status === 404) updateAuth('disabled', null, safeError(data, 'Local test sign-in is disabled on this service.'), data?.code || 'disabled');
    else updateAuth('unavailable', null, safeError(data, 'Test sign-in service is unavailable.'), data?.code || 'unavailable');
  }, [run, updateAuth]);

  useEffect(() => {
    mounted.current = true;
    const active = controllers.current;
    loadSession(false);
    const restoreSession = event => { if (event.persisted) loadSession(false); };
    const refreshVisible = () => { if (document.visibilityState === 'visible') loadSession(false); };
    window.addEventListener('pageshow', restoreSession);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      window.removeEventListener('pageshow', restoreSession);
      document.removeEventListener('visibilitychange', refreshVisible);
      mounted.current = false;
      for (const controller of active) controller.abort();
      active.clear();
    };
  }, [loadSession]);

  const signIn = useCallback(async (username, password) => {
    const result = await run({
      kind: 'sign-in', method: 'POST', lock: true,
      headers: { 'Content-Type': 'application/json', 'X-Datastream-Test-Login': '1' },
      body: JSON.stringify({ username, password }),
    });
    if (!result) return false;
    const { status, data } = result;
    if (status === 200) {
      const next = parseSession(data);
      if (next) { updateAuth('signed-in', next); return true; }
      updateAuth('signed-out', null, 'Test sign-in service is unavailable. Try again.', 'unavailable');
      return false;
    }
    if (status === 404) updateAuth('disabled', null, safeError(data, 'Local test sign-in is disabled on this service.'), data?.code || 'disabled');
    else updateAuth('signed-out', null, safeError(data, status === 0 || status >= 500 ? 'Test sign-in service is unavailable. Try again.' : 'Sign-in could not be completed.'), data?.code || '');
    return false;
  }, [run, updateAuth]);

  const signOut = useCallback(async () => {
    const active = sessionRef.current;
    if (!active) return;
    const result = await run({ kind: 'sign-out', method: 'DELETE', lock: true, headers: { 'X-Datastream-CSRF': active.csrf_token } });
    if (!result) return;
    const { status, data } = result;
    if (status === 204 || status === 401) updateAuth('signed-out', null);
    else if (status === 403) setAuth(current => ({ ...current, error: safeError(data, 'Refresh your session and try again.'), errorCode: data?.code || 'csrf_required' }));
    else if (status === 404) updateAuth('disabled', null, safeError(data, 'Local test sign-in is disabled on this service.'), data?.code || 'disabled');
    else setAuth(current => ({ ...current, error: safeError(data, 'Test sign-in service is unavailable. Try again.'), errorCode: data?.code || 'unavailable' }));
  }, [run, updateAuth]);

  return { auth, pending, refresh: () => loadSession(true), signIn, signOut };
}

function AccountMenu({ auth, pending, open, onOpenChange, onRefresh, onSignIn, onSignOut }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const containerRef = useRef(null);
  const triggerRef = useRef(null);
  const usernameRef = useRef(null);
  const { session, status, error, errorCode } = auth;
  const role = session ? (session.can_publish ? 'Publisher' : 'Reader') : '';
  const mutating = pending === 'sign-in' || pending === 'sign-out';
  const busy = mutating || (pending === 'check' && status !== 'checking');

  useEffect(() => {
    if (!open) return;
    const onKeyDown = event => { if (event.key === 'Escape') { onOpenChange(false); triggerRef.current?.focus(); } };
    const onPointerDown = event => { if (containerRef.current && !containerRef.current.contains(event.target)) onOpenChange(false); };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => { document.removeEventListener('keydown', onKeyDown); document.removeEventListener('pointerdown', onPointerDown); };
  }, [open, onOpenChange]);

  useEffect(() => {
    if (open && !session && (status === 'signed-out' || status === 'checking')) usernameRef.current?.focus();
  }, [open, session, status]);

  async function handleSubmit(event) {
    event.preventDefault();
    if (busy) return;
    if (await onSignIn(username.trim(), password)) { setUsername(''); setPassword(''); }
    else requestAnimationFrame(() => { if (document.activeElement === document.body) usernameRef.current?.focus(); });
  }

  const heading = session ? session.actor_id : status === 'disabled' ? 'Test sign-in disabled' : status === 'unavailable' ? 'Service unavailable' : 'Sign in to test account';
  return (
    <div className="account-menu" ref={containerRef}>
      <button type="button" ref={triggerRef} className={'account-trigger' + (open ? ' is-open' : '')}
        aria-expanded={open} aria-controls="account-panel" aria-haspopup="dialog" onClick={() => onOpenChange(!open)}>
        {session ? <>
          <span className={'account-monogram' + (session.can_publish ? ' publisher' : '')} aria-hidden="true">{session.actor_id.slice(0, 1).toUpperCase()}</span>
          <span className="account-identity"><strong className="account-actor">{session.actor_id}</strong><span className="account-role">{role}</span></span>
        </> : <><User size={16} aria-hidden="true" /><span className="account-trigger-label">Account</span></>}
        <ChevronDown size={14} className="account-chevron" aria-hidden="true" />
      </button>
      {open && (
        <section id="account-panel" className="account-panel" role="dialog" aria-label="Datastream test account">
          <header className="account-panel-head"><span className="account-kicker">Datastream test session</span><h2>{heading}</h2></header>
          <div className="account-panel-body">
            {session ? <>
              <dl className="account-meta">
                <div><dt>Account</dt><dd>{session.actor_id}</dd></div>
                <div><dt>Role</dt><dd>{role}</dd></div>
                <div><dt>Tenant</dt><dd>{session.tenant_id}</dd></div>
              </dl>
              {error && <p className="account-alert" role="alert"><CircleAlert size={15} aria-hidden="true" /><span>{error}</span></p>}
              {pending && <p className="account-status" role="status">{pending === 'sign-out' ? 'Signing out…' : 'Refreshing session…'}</p>}
              <div className="account-actions">
                <button type="button" className="button secondary account-signout" disabled={busy} onClick={onSignOut}><LogOut size={15} aria-hidden="true" /> {pending === 'sign-out' ? 'Signing out…' : 'Sign out'}</button>
                <button type="button" className={'button account-refresh' + (errorCode === 'csrf_required' ? ' emphasized' : '')} disabled={busy} onClick={onRefresh}><RefreshCw size={14} aria-hidden="true" /> Refresh session</button>
              </div>
            </> : status === 'disabled' || status === 'unavailable' ? <>
              <p className={status === 'unavailable' ? 'account-alert' : 'account-notice'} role={status === 'unavailable' ? 'alert' : 'status'}>
                {status === 'unavailable' && <CircleAlert size={15} aria-hidden="true" />}<span>{error}</span>
              </p>
              <p className="account-hint">Start the local Datastream service and retry to sign in and view reports.</p>
              <div className="account-actions">
                <button type="button" className="button secondary account-full" disabled={busy} onClick={onRefresh}><RefreshCw size={14} aria-hidden="true" /> {pending === 'check' ? 'Checking…' : 'Retry'}</button>
              </div>
            </> : (
              <form className="account-form" onSubmit={handleSubmit} aria-busy={mutating} noValidate>
                {pending === 'check' && <p className="account-status" role="status">Checking current session…</p>}
                <label className="account-field" htmlFor="test-username"><span>Username</span>
                  <input id="test-username" ref={usernameRef} name="username" type="text" autoComplete="username"
                    placeholder="dev or user" value={username} disabled={busy} onChange={event => setUsername(event.target.value)} />
                </label>
                <label className="account-field" htmlFor="test-password"><span>Password</span>
                  <input id="test-password" name="password" type="password" autoComplete="current-password"
                    placeholder="Enter test password" value={password} disabled={busy} onChange={event => setPassword(event.target.value)} />
                </label>
                {error && <p className="account-alert" role="alert"><CircleAlert size={15} aria-hidden="true" /><span>{error}</span></p>}
                {pending === 'sign-in' && <p className="account-status" role="status">Signing in…</p>}
                <button type="submit" className="button account-submit" disabled={busy}>{pending === 'sign-in' ? 'Signing in…' : 'Sign in'}</button>
                <p className="account-hint">Use separate browser profiles to test dev and user simultaneously.</p>
              </form>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

function Sidebar({ isDashboards, isLibrary, activeFormat, isPublish, isPublishReport, session, onSelect, open, hubUrl }) {
  return <aside id="workspace-nav" className={'sidebar' + (open ? ' sidebar-open' : '')}>
    <nav aria-label="Workspace navigation">
      <p className="nav-label">Workspace</p>
      <Link className="nav-link" href="/dashboards" aria-current={isDashboards ? 'page' : undefined} onClick={onSelect}>
        <LayoutDashboard size={17} /> Dashboards
      </Link>
      <Link className="nav-link" href="/" aria-current={isLibrary && activeFormat === 'all' ? 'page' : undefined} onClick={onSelect}>
        <LibraryBig size={17} /> Reports
      </Link>
      {session && (
        <div className="nav-group">
          <p className="nav-label nav-group-label">By format</p>
          <Link className="nav-link nav-link-sub" href="/?format=excel" aria-current={isLibrary && activeFormat === 'excel' ? 'page' : undefined} onClick={onSelect}>
            <FileSpreadsheet size={16} className="nav-icon-excel" /> Excel workbooks
          </Link>
          <Link className="nav-link nav-link-sub" href="/?format=rdl" aria-current={isLibrary && activeFormat === 'rdl' ? 'page' : undefined} onClick={onSelect}>
            <FileCode2 size={16} className="nav-icon-rdl" /> RDL definitions
          </Link>
          <Link className="nav-link nav-link-sub" href="/?format=snapshot" aria-current={isLibrary && activeFormat === 'snapshot' ? 'page' : undefined} onClick={onSelect}>
            <Table2 size={16} className="nav-icon-snapshot" /> Table snapshots
          </Link>
        </div>
      )}
      {session?.can_publish && (
        <div className="nav-group">
          <p className="nav-label nav-group-label">Publishing</p>
          <Link className="nav-link" href="/publish-report" aria-current={isPublishReport ? 'page' : undefined} onClick={onSelect}>
            <FilePlus2 size={17} /> Publish report
          </Link>
          <Link className="nav-link" href="/publish" aria-current={isPublish ? 'page' : undefined} onClick={onSelect}>
            <Upload size={17} /> Publish CSV
          </Link>
        </div>
      )}
      {hubUrl && <a className="nav-link publication-mobile-hub" href={hubUrl}><ArrowLeft size={17} /> Datastream hub</a>}
    </nav>
    <div className="workspace-label">
      <span className="workspace-shield"><ShieldCheck size={16} /></span>
      <div>
        <strong>Private portal</strong>
        <span>{session ? `${session.actor_id} · ${session.can_publish ? 'Publisher' : 'Reader'}` : 'Local Datastream service'}</span>
      </div>
    </div>
  </aside>;
}

function Missing({ report }) {
  return <section className="missing">
    <span className="icon-tile"><SearchX size={25} /></span>
    <h1 tabIndex="-1">{report ? 'Report unavailable' : 'Page not found'}</h1>
    <p>{report ? 'This link does not match an available report.' : 'This address does not match a page in the portal.'}</p>
    <Link href="/" className="button secondary"><ArrowLeft size={16} /> Back to Reports</Link>
  </section>;
}

function App() {
  const url = useLocation();
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const isLibrary = path === '/';
  const isDashboards = path === '/dashboards';
  const rawFormat = url.searchParams.get('format');
  const activeFormat = ['excel', 'rdl', 'snapshot'].includes(rawFormat) ? rawFormat : 'all';
  const isPrivateReport = /^\/publications\/[a-f0-9]{32}(?:\/versions\/[a-f0-9]{32})?$/.test(path);
  const isPublish = path === '/publish';
  const isPublishReport = path === '/publish-report';
  const [theme, setTheme] = useState(document.documentElement.dataset.theme);
  const [menuOpen, setMenuOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [detailTitle, setDetailTitle] = useState('');
  const testSession = useTestSession();
  const { session, status } = testSession.auth;
  const local = ['127.0.0.1', 'localhost'].includes(url.hostname);
  const hubUrl = local ? `http://${url.hostname}:${import.meta.env.VITE_DATASTREAM_HUB_PORT || '3000'}/` : null;
  const menuButton = useRef(null);
  const main = useRef(null);
  const lastPage = useRef(path);
  const title = isLibrary ? 'Reports'
    : isDashboards ? 'Dashboards'
      : isPrivateReport ? (detailTitle || 'Published report')
        : isPublishReport ? 'Publish report'
          : isPublish ? 'Publish snapshot' : 'Unavailable';

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('theme', theme); } catch { /* In-memory theme stays active. */ }
  }, [theme]);

  useLayoutEffect(() => {
    document.title = title + ' · Datastream Publishing Portal';
    if (lastPage.current === path) return;
    lastPage.current = path;
    setMenuOpen(false);
    main.current?.querySelector('h1')?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [path, title]);

  useEffect(() => {
    if (!menuOpen) return;
    function escape(event) {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        menuButton.current?.focus();
      }
    }
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [menuOpen]);

  function closeMenu() {
    if (menuOpen) {
      setMenuOpen(false);
      main.current?.querySelector('h1')?.focus();
    }
  }

  const handleReauthenticate = useCallback(() => {
    testSession.refresh();
    setAccountOpen(true);
  }, [testSession.refresh]);

  return <>
    <a href="#main" className="skip-link">Skip to content</a>
    <header className="appbar">
      <button className="icon-button mobile-menu" aria-label="Workspace navigation" aria-expanded={menuOpen} aria-controls="workspace-nav"
        ref={menuButton} onClick={() => setMenuOpen(!menuOpen)}>{menuOpen ? <PanelLeftClose size={21} /> : <Menu size={21} />}</button>
      <Link className="brand" href="/" aria-label="Datastream Publishing Portal home"><img src="/stream-mark.png" alt="" />Datastream</Link>
      <span className="brand-divider" /><span className="app-name">Publishing Portal</span>
      <div className="appbar-actions">
        {hubUrl && <a className="publication-hub" href={hubUrl}>Datastream hub</a>}
        <button className="theme-button" aria-label={'Switch to ' + (theme === 'dark' ? 'light' : 'dark') + ' theme'}
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
          {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}<span>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
        </button>
        <span className="brand-divider account-divider" aria-hidden="true" />
        <AccountMenu auth={testSession.auth} pending={testSession.pending} open={accountOpen} onOpenChange={setAccountOpen}
          onRefresh={testSession.refresh} onSignIn={testSession.signIn} onSignOut={testSession.signOut} />
      </div>
    </header>
    <div className="workspace">
      <Sidebar isDashboards={isDashboards} isLibrary={isLibrary} activeFormat={activeFormat} isPublish={isPublish} isPublishReport={isPublishReport} session={session} open={menuOpen} onSelect={closeMenu} hubUrl={hubUrl} />
      <main id="main" tabIndex="-1" ref={main}>
        <nav aria-label="Breadcrumb" className="breadcrumbs">
          <Home size={14} aria-hidden="true" /><span>Workspace</span><ChevronRight size={13} />
          {isLibrary ? <span aria-current="page">Reports</span>
            : isDashboards ? <span aria-current="page">Dashboards</span>
              : <><Link href="/">Reports</Link><ChevronRight size={13} /><span aria-current="page">{title}</span></>}
        </nav>
        {isDashboards && (
          <Dashboards
            auth={testSession.auth}
            hubUrl={hubUrl}
            onOpenAccount={() => setAccountOpen(true)}
            onRefreshSession={testSession.refresh}
            onReauthenticate={handleReauthenticate}
          />
        )}
        {isLibrary && (
          <Library
            auth={testSession.auth}
            params={url.searchParams}
            hubUrl={hubUrl}
            onOpenAccount={() => setAccountOpen(true)}
            onRefreshSession={testSession.refresh}
            onReauthenticate={handleReauthenticate}
          />
        )}
        {isPrivateReport && (
          <ReportDetail
            path={path}
            auth={testSession.auth}
            onOpenAccount={() => setAccountOpen(true)}
            onRefreshSession={testSession.refresh}
            onReauthenticate={handleReauthenticate}
            onTitleChange={setDetailTitle}
          />
        )}
        {isPublishReport && (session?.can_publish ? <PublishReport key={session.actor_id} session={session} />
          : <section className="publication-panel"><h1 tabIndex={-1}>Publish report</h1><p>{status === 'checking' ? 'Checking sign-in…' : 'Sign in as the developer test account to publish.'}</p></section>)}
        {isPublish && (session?.can_publish ? <PublishSnapshot key={session.actor_id} session={session} dataset={url.searchParams.get('dataset')} />
          : <section className="publication-panel"><h1 tabIndex={-1}>Publish snapshot</h1><p>{status === 'checking' ? 'Checking sign-in…' : 'Sign in as the developer test account to publish.'}</p></section>)}
        {!isLibrary && !isDashboards && !isPrivateReport && !isPublish && !isPublishReport && <Missing report={path.startsWith('/reports/')} />}
      </main>
    </div>
  </>;
}

createRoot(document.getElementById('root')).render(<App />);
