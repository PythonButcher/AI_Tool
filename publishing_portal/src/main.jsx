import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowLeft, ChevronDown, ChevronRight, CircleAlert, Database, Folder, Home,
  LibraryBig, LogOut, Menu, Moon, PanelLeftClose, RefreshCw, SearchX, Sun, User,
} from 'lucide-react';
import Library, { collectionIcons, libraryHref } from './Library.jsx';
import Report from './Report.jsx';
import { PrivateLibrary, PrivatePublication, PublishSnapshot } from './Publications.jsx';
import { expenseReport, reportPath } from './fixtures.js';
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

function AccountMenu({ auth, pending, onRefresh, onSignIn, onSignOut }) {
  const [open, setOpen] = useState(false);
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
    if (!session && (status === 'signed-out' || status === 'checking')) usernameRef.current?.focus();
    const onKeyDown = event => { if (event.key === 'Escape') { setOpen(false); triggerRef.current?.focus(); } };
    const onPointerDown = event => { if (containerRef.current && !containerRef.current.contains(event.target)) setOpen(false); };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => { document.removeEventListener('keydown', onKeyDown); document.removeEventListener('pointerdown', onPointerDown); };
  }, [open]);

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
        aria-expanded={open} aria-controls="account-panel" aria-haspopup="dialog" onClick={() => setOpen(current => !current)}>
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
              <p className="account-hint">Sample reports remain available while the test session service is unavailable.</p>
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

function Sidebar({ activeCollection, isLibrary, onSelect, open, hubUrl }) {
  return <aside id="workspace-nav" className={'sidebar' + (open ? ' sidebar-open' : '')}>
    <nav aria-label="Workspace navigation">
      <p className="nav-label">Workspace</p>
      <Link className="nav-link" href="/" aria-current={isLibrary && !activeCollection ? 'page' : undefined} onClick={onSelect}>
        <LibraryBig size={18} /> Report library
      </Link>
      {hubUrl && <a className="nav-link publication-mobile-hub" href={hubUrl}><ArrowLeft size={17} /> Datastream hub</a>}
      <p className="nav-label collection-heading">Collections</p>
      {Object.keys(collectionIcons).map(name =>
        <Link className="nav-link" key={name} href={libraryHref(name)} onClick={onSelect} aria-current={isLibrary && activeCollection === name ? 'page' : undefined}>
          <Folder size={17} /> {name}
        </Link>)}
    </nav>
    <div className="workspace-label"><Database size={18} /><div><strong>Sample workspace</strong><span>Local fixture data</span></div></div>
  </aside>;
}

function Missing({ report }) {
  return <section className="missing">
    <span className="icon-tile"><SearchX size={25} /></span>
    <h1 tabIndex="-1">{report ? 'Report unavailable' : 'Page not found'}</h1>
    <p>{report ? 'This link does not match an available sample report.' : 'This address does not match a page in the portal.'}</p>
    <Link href="/" className="button secondary"><ArrowLeft size={16} /> Back to Library</Link>
  </section>;
}

function App() {
  const url = useLocation();
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const isLibrary = path === '/';
  const isReport = path === reportPath;
  const isPrivateReport = /^\/publications\/[a-f0-9]{32}(?:\/versions\/[a-f0-9]{32})?$/.test(path);
  const isPublish = path === '/publish';
  const requestedCollection = url.searchParams.get('collection');
  const collection = Object.hasOwn(collectionIcons, requestedCollection) ? requestedCollection : '';
  const [theme, setTheme] = useState(document.documentElement.dataset.theme);
  const [menuOpen, setMenuOpen] = useState(false);
  const testSession = useTestSession();
  const { session, status } = testSession.auth;
  const search = url.searchParams.get('q') || '';
  const local = ['127.0.0.1', 'localhost'].includes(url.hostname);
  const hubUrl = local ? `http://${url.hostname}:${import.meta.env.VITE_DATASTREAM_HUB_PORT || '3000'}/` : null;
  const menuButton = useRef(null);
  const main = useRef(null);
  const lastPage = useRef(path + collection);
  const pageKey = path + collection;
  const title = isReport ? expenseReport.title : isLibrary ? collection || 'Report library'
    : isPrivateReport ? 'Published report' : isPublish ? 'Publish snapshot' : 'Unavailable';

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('theme', theme); } catch { /* In-memory theme stays active. */ }
  }, [theme]);

  useLayoutEffect(() => {
    document.title = title + ' · Datastream Publishing Portal';
    if (lastPage.current === pageKey) return;
    lastPage.current = pageKey;
    setMenuOpen(false);
    main.current?.querySelector('h1')?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [pageKey, title]);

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
        <AccountMenu auth={testSession.auth} pending={testSession.pending}
          onRefresh={testSession.refresh} onSignIn={testSession.signIn} onSignOut={testSession.signOut} />
      </div>
    </header>
    <div className="workspace">
      <Sidebar isLibrary={isLibrary} activeCollection={collection} open={menuOpen} onSelect={closeMenu} hubUrl={hubUrl} />
      <main id="main" tabIndex="-1" ref={main}>
        <nav aria-label="Breadcrumb" className="breadcrumbs">
          <Home size={14} aria-hidden="true" /><span>Workspace</span><ChevronRight size={13} />
          {isLibrary && !collection ? <span aria-current="page">Library</span> : <><Link href="/">Library</Link><ChevronRight size={13} /><span aria-current="page">{title}</span></>}
        </nav>
        {isLibrary && <>
          <Library collection={collection} query={search} />
          {session?.can_publish && !collection && <p><Link className="button secondary" href="/publish">Publish a Slipstream CSV</Link></p>}
          {session && !collection && <PrivateLibrary key={session.actor_id} query={search} />}
        </>}
        {isReport && <Report report={expenseReport} params={url.searchParams} />}
        {isPrivateReport && (session ? <PrivatePublication key={`${session.actor_id}:${path}`} path={path} />
          : <section className="publication-panel"><h1 tabIndex={-1}>Published report</h1><p>{status === 'checking' ? 'Checking sign-in…' : 'Sign in with an account that has access to this report.'}</p></section>)}
        {isPublish && (session?.can_publish ? <PublishSnapshot key={session.actor_id} session={session} dataset={url.searchParams.get('dataset')} />
          : <section className="publication-panel"><h1 tabIndex={-1}>Publish snapshot</h1><p>{status === 'checking' ? 'Checking sign-in…' : 'Sign in as the developer test account to publish.'}</p></section>)}
        {!isLibrary && !isReport && !isPrivateReport && !isPublish && <Missing report={path.startsWith('/reports/')} />}
      </main>
    </div>
  </>;
}

createRoot(document.getElementById('root')).render(<App />);
