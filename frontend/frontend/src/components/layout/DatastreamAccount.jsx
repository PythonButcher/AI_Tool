import React, { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import { FaLock } from 'react-icons/fa';
import { AccountGlyph } from './ModernActionIcons';
import './DatastreamAccount.css';

const SESSION_URL = '/api/publishing/v1/test-session';
const UNAVAILABLE = 'The Hub could not load local Datastream accounts. Try again.';
const AccountContext = createContext(null);
const ACCOUNT_CHANGED = 'datastream-account-changed';

function notifyTabs() {
  try {
    window.localStorage.setItem(ACCOUNT_CHANGED, String(Date.now()));
  } catch {
    // Focus and session refresh still work without browser storage.
  }
}

export function useDatastreamAccount() {
  return useContext(AccountContext);
}

export function isReader(session) {
  return (session?.can_open_devstream ?? session?.can_publish) === false;
}

function validSession(session) {
  return Boolean(session?.actor_id && session.tenant_id && session.csrf_token && typeof session.can_publish === 'boolean');
}

export function DatastreamAccountProvider({ portalUrl, children }) {
  const [account, setAccount] = useState({ status: 'checking', session: null, error: '' });
  const [pending, setPending] = useState(false);
  const request = useRef(null);

  const send = useCallback(async (method, options) => {
    if (request.current && method === 'GET') return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    try {
      const response = await fetch(SESSION_URL, {
        method, credentials: 'same-origin', cache: 'no-store', ...options,
        headers: { Accept: 'application/json', ...options?.headers }, signal: controller.signal,
      });
      const body = response.status === 204 ? null : await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (response.ok && validSession(body)) {
        setAccount({ status: 'ready', session: body, error: '' });
        if (method === 'POST') notifyTabs();
      } else if (response.status === 204 || response.status === 401) {
        const error = method === 'POST' ? 'The test username or password was rejected.' : '';
        setAccount({ status: 'ready', session: null, error });
        if (method === 'DELETE') notifyTabs();
      } else if (response.status === 403 && body?.code === 'csrf_required') {
        setAccount({ status: 'unavailable', session: null, error: 'Refresh your account before signing out again.' });
      } else {
        setAccount(previous => ({ session: previous.session?.can_admin ? null : previous.session,
          status: 'unavailable', error: body?.error || UNAVAILABLE }));
      }
    } catch {
      if (!controller.signal.aborted) setAccount(previous => ({
        session: previous.session?.can_admin ? null : previous.session, status: 'unavailable', error: UNAVAILABLE,
      }));
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (!controller.signal.aborted) setPending(false);
      }
    }
  }, []);

  useEffect(() => {
    function refresh() { send('GET'); }
    refresh();
    window.addEventListener('pageshow', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('pageshow', refresh);
      window.removeEventListener('focus', refresh);
      request.current?.abort();
      request.current = null;
    };
  }, [send]);

  const refresh = useCallback(() => send('GET'), [send]);
  const invalidate = useCallback(() => {
    request.current?.abort();
    request.current = null;
    setAccount({ status: 'checking', session: null, error: '' });
    send('GET');
  }, [send]);
  useEffect(() => {
    function changed(event) {
      if (event.key === ACCOUNT_CHANGED) invalidate();
    }
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [invalidate]);
  useEffect(() => {
    if (!account.session?.can_admin) return undefined;
    const timer = window.setInterval(refresh, 15000);
    const expiry = account.session.expires_at;
    const deadline = expiry && window.setTimeout(invalidate, Math.max(0, expiry * 1000 - Date.now()));
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(deadline);
    };
  }, [account.session?.can_admin, account.session?.expires_at, refresh, invalidate]);

  function signIn(username, password) {
    return send('POST', {
      headers: { 'Content-Type': 'application/json', 'X-Datastream-Test-Login': '1' },
      body: JSON.stringify({ username, password }),
    });
  }

  function signOut() {
    return send('DELETE', { headers: { 'X-Datastream-CSRF': account.session.csrf_token } });
  }

  return (
    <AccountContext.Provider value={{ ...account, portalUrl, pending, signIn, signOut, refresh, invalidate }}>
      {children}
    </AccountContext.Provider>
  );
}

export default function DatastreamAccount({ inline = false }) {
  const account = useDatastreamAccount();
  const titleId = useId();
  if (!account) return null;

  const { session, status, error, pending, signIn, signOut, refresh } = account;
  const role = session?.can_admin ? 'Administrator' : session?.can_publish ? 'Publisher' : isReader(session) ? 'Reader' : 'Developer';

  function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const credentials = new FormData(form);
    signIn(String(credentials.get('username')).trim(), String(credentials.get('password')));
    form.elements.password.value = '';
  }

  const panel = (
    <section className="datastream-account__panel" aria-labelledby={titleId}>
      <div className="datastream-account__header">
        {inline && (
          <p className="datastream-account__eyebrow">
            <FaLock aria-hidden="true" />
            <span>Workspace authentication</span>
          </p>
        )}
        <h2 id={titleId}>{inline ? 'Sign in with your test account' : 'Datastream test account'}</h2>
        {inline && status === 'ready' && !session && (
          <p className="datastream-account__subtitle">
            Role permissions determine which applications open after sign-in.
          </p>
        )}
      </div>
      {error && <p className="datastream-account__error" role="alert">{error}</p>}
      {status === 'checking' && <p role="status">Checking sign-in…</p>}
      {session && <p>Signed in as <strong>{session.actor_id}</strong> · {role}</p>}
      {session && <button type="button" disabled={pending} onClick={signOut}>Sign out</button>}
      {(status === 'unavailable' || (error && session)) && (
        <button type="button" disabled={pending} onClick={refresh}>Refresh account</button>
      )}
      {status === 'ready' && !session && (
        <form className="datastream-account__form" onSubmit={submit} aria-busy={pending}>
          <label>
            <span className="datastream-account__label">Username</span>
            <input name="username" autoComplete="username" placeholder="Enter username" required />
          </label>
          <label>
            <span className="datastream-account__label">Password</span>
            <input name="password" type="password" autoComplete="current-password" placeholder="Enter password" required />
          </label>
          <button type="submit" disabled={pending}>{pending ? 'Signing in…' : 'Sign in'}</button>
        </form>
      )}
      {inline && (
        <dl className="datastream-account__meta">
          <div>
            <dt>Environment</dt>
            <dd>Local Datastream</dd>
          </div>
          <div>
            <dt>Access</dt>
            <dd>Role-scoped session</dd>
          </div>
        </dl>
      )}
    </section>
  );

  if (inline) return <div className="datastream-account datastream-account--inline">{panel}</div>;

  return (
    <details className="datastream-account" onKeyDown={event => {
      if (event.key !== 'Escape' || !event.currentTarget.open) return;
      event.currentTarget.open = false;
      event.currentTarget.querySelector('summary').focus();
    }}>
      <summary>
        {session ? (
          <span
            className={`datastream-account__avatar${session.can_publish ? ' is-publisher' : ''}`}
            aria-hidden="true"
          >
            {session.actor_id.slice(0, 1).toUpperCase()}
          </span>
        ) : (
          <span className="datastream-account__avatar is-guest" aria-hidden="true">
            <AccountGlyph size={14} />
          </span>
        )}
        {session ? `${session.actor_id} · ${role}` : 'Sign in'}
        <svg
          className="datastream-account__chevron"
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M3 4.5L6 7.5L9 4.5"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </summary>
      {panel}
    </details>
  );
}
