import React, { useEffect, useRef, useState } from 'react';
import {
  FaArrowLeft, FaCheck, FaChevronRight, FaFingerprint, FaHeartbeat,
  FaKey, FaListUl, FaMoon, FaShieldAlt, FaSun, FaSyncAlt, FaUsers,
} from 'react-icons/fa';
import DatastreamAccount, { useDatastreamAccount } from './DatastreamAccount';
import { useHubTheme } from './PlatformHub';
import './AdminPortal.css';

const API = '/api/publishing/v1/admin';
const sections = [
  ['accounts', 'Accounts', FaUsers, 'Manage sign-in for this tenant. Disabling an account ends its current access.'],
  ['permissions', 'Permissions', FaKey, 'Publishing can be suspended without closing the developer’s workspace. Private reports always require a View grant.'],
  ['events', 'Activity logs', FaListUl, 'Search recent requests and follow a request ID between services.'],
  ['monitoring', 'Monitoring', FaHeartbeat, 'Live checks and recent request performance for each service.'],
  ['security', 'Security', FaFingerprint, 'Failed sign-ins, denied requests and changes to account access.'],
];
const services = { hub: 'Hub', devstream: 'Devstream API', publishing: 'Publishing Portal' };
const formatTime = value => value ? new Date(value).toLocaleString() : 'No sign-in recorded';
const words = text => text.replaceAll('_', ' ');

function Accounts({ accounts, permissions, update, busy }) {
  const [confirm, setConfirm] = useState(null);
  if (!accounts.length) return <p className="ad-message">No local accounts configured.</p>;
  const field = permissions ? 'can_publish' : 'enabled';
  return <>
    <div className="ad-table">
      <table aria-label={permissions ? 'Effective permissions' : 'Tenant accounts'}>
        <thead><tr><th>Account</th>
          {permissions ? <><th>Application access</th><th>Publishing</th></> : <><th>Status</th><th>Last sign-in</th></>}
          <th>Action</th></tr></thead>
        <tbody>{accounts.map(item => {
          const { actor, enabled, can_publish: publishes } = item;
          const role = { admin: 'Administrator', dev: 'Developer', user: 'Reader' }[actor];
          const action = permissions ? (publishes ? 'Suspend publishing' : 'Restore publishing') : (enabled ? 'Disable' : 'Re-enable');
          const locked = permissions ? actor !== 'dev' || !enabled : actor === 'admin';
          return <tr key={actor}>
            <td><div className="ad-person"><span aria-hidden="true">{actor[0]}</span><div><strong>{actor}</strong><small>{role}</small></div></div></td>
            {permissions ? <>
              <td>{enabled ? <>
                Slipstream · Publishing Portal
                {process.env.REACT_APP_DATASTREAM_CONTEXT_LEDGER_PORT && ' · Context Ledger'}
                {item.can_open_devstream && ' · Devstream'}
                {item.can_admin && ' · Admin Portal'}
              </> : 'Sign-in disabled'}</td>
              <td><span className="ad-status" data-ok={publishes}>{publishes ? 'Allowed' : enabled && actor === 'dev' ? 'Suspended' : 'Off'}</span></td>
            </> : <>
              <td><span className="ad-status" data-ok={enabled}>{enabled ? 'Active' : 'Disabled'}</span></td>
              <td>{formatTime(item.last_sign_in)}</td>
            </>}
            <td>{locked ? <small>{permissions ? 'Fixed by account status or role' : 'Last administrator'}</small> :
              <button className="ad-btn" disabled={busy} aria-label={action + ' for ' + actor}
                onClick={() => setConfirm({ actor, action, value: !item[field] })}>{action}</button>}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    {confirm && <div className="ad-confirm" role="group" aria-label="Confirm account change">
      <div><strong>{confirm.action} for {confirm.actor}?</strong>
        <small>{permissions ? 'Applies to the next publishing request.' : 'A new sign-in will be required.'}</small></div>
      <button className="ad-btn" disabled={busy} onClick={() => setConfirm(null)}>Cancel</button>
      <button className="ad-btn ad-primary" disabled={busy} onClick={() => {
        setConfirm(null);
        update(confirm.actor, { [field]: confirm.value });
      }}>Confirm</button>
    </div>}
  </>;
}

function Filters({ filters, apply, busy }) {
  return <form className="ad-filters" onSubmit={event => {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    if (fields.since) fields.since = new Date(fields.since).toISOString();
    apply(Object.fromEntries(Object.entries(fields).filter(([, value]) => value)));
  }}>
    <label>Search<input type="search" name="q" defaultValue={filters.q} placeholder="Action or error code" /></label>
    <label>Since<input type="datetime-local" name="since" defaultValue={filters.since &&
      new Date(new Date(filters.since).getTime() - new Date(filters.since).getTimezoneOffset() * 60000).toISOString().slice(0,16)} /></label>
    <label>Account<input name="account" defaultValue={filters.account} placeholder="Any account" /></label>
    <label>Service<select name="service" defaultValue={filters.service}><option value="">All services</option>
      {Object.entries(services).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
    <label>Action<input name="action" defaultValue={filters.action} placeholder="e.g. sign_in" /></label>
    <label>Result<select name="result" defaultValue={filters.result}><option value="">All results</option>
      <option value="success">Success</option><option value="denied">Denied</option><option value="failed">Failed</option>
    </select></label>
    <label>Request ID<input name="request_id" defaultValue={filters.request_id} placeholder="Exact ID" /></label>
    <div><button className="ad-btn ad-primary" disabled={busy}>Apply</button>
      <button type="button" className="ad-btn" onClick={() => apply({})}>Reset</button></div>
  </form>;
}

function Events({ page, filters, apply, trace }) {
  return <>
    {page.events.length === 0 && <p className="ad-message">No events match these filters.</p>}
    {page.events.map(event => <details key={event.id} className="ad-event">
      <summary>
        <FaChevronRight aria-hidden="true" />
        <span><strong>{words(event.action)}</strong><small>{services[event.service]} · {event.actor || 'Unidentified'}</small></span>
        <span>{event.target && <strong>{event.target} · </strong>}{event.change || event.code}</span>
        <time>{formatTime(event.timestamp)}</time>
        <span className="ad-status" data-ok={event.result === 'success'}>{event.result}</span>
      </summary>
      <div className="ad-detail">
        <span>HTTP {event.status} · {event.duration_ms} ms · <code>{event.action}</code></span>
        <span>Request ID <code>{event.request_id}</code></span>
        <button className="ad-btn" onClick={() => trace(event.request_id)}>Related events</button>
      </div>
    </details>)}
    <div className="ad-pager">
      {filters.before && <button className="ad-btn" onClick={() => apply({ ...filters, before: undefined })}>Newest</button>}
      {page.before && <button className="ad-btn" onClick={() => apply({ ...filters, before: page.before })}>Older events</button>}
    </div>
  </>;
}

function Monitoring({ rows }) {
  if (!rows.length) return <p className="ad-message">No services configured.</p>;
  return <div className="ad-services">{rows.map(item => <article key={item.service}>
    <span className="ad-status" data-ok={item.state === 'healthy'}>{item.state}</span>
    <h3>{services[item.service]}</h3>
    <small>Checked {formatTime(item.checked_at)}</small>
    <dl>
      <div><dt>Last probe</dt><dd>{item.state === 'unconfigured' ? '—' : item.duration_ms + ' ms'}</dd></div>
      <div><dt>Mean response</dt><dd>{item.mean_ms == null ? '—' : item.mean_ms + ' ms'}</dd></div>
      <div><dt>Failed or denied</dt><dd>{item.failures} / {item.requests}</dd></div>
    </dl>
    <small>Based on up to 100 recent requests</small>
  </article>)}</div>;
}

export default function AdminPortal({ hubLink, headingRef }) {
  const { session, invalidate } = useDatastreamAccount();
  const { isDark, palette, handleToggleTheme } = useHubTheme();
  const [section, setSection] = useState('accounts');
  const [filters, setFilters] = useState({});
  const [reload, setReload] = useState(0);
  const [result, setResult] = useState({});
  const [change, setChange] = useState({});
  const pending = useRef(null);
  const [, title, , caption] = sections.find(([key]) => key === section);
  const log = section === 'security' || section === 'events';
  const params = new URLSearchParams(Object.entries(filters).filter(([, value]) => value));
  if (section === 'security') params.set('security', '1');
  const path = log ? '/events?' + params : section === 'monitoring' ? '/monitoring' : '/accounts';
  const requestKey = section + path + reload;
  const current = result.key === requestKey ? result : {};
  const loading = !current.data && !current.error;
  const busy = loading || change.pending;
  function navigate(next, query = {}) {
    setChange({});
    setSection(next);
    setFilters(query);
    setReload(value => value + 1);
  }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const response = await fetch(API + path, { credentials: 'same-origin', cache: 'no-store', signal });
        if (signal.aborted) return;
        if ([401, 403].includes(response.status)) return invalidate();
        if (!response.ok) throw new Error();
        const data = await response.json();
        const key = path.startsWith('/events') ? 'events' : path === '/monitoring' ? 'services' : 'accounts';
        if (!Array.isArray(data[key])) throw new Error();
        if (!signal.aborted) setResult({ key: requestKey, data });
      } catch {
        if (!signal.aborted) setResult({ key: requestKey, error: 'This section is unavailable. Check the service and refresh.' });
      }
    }
    load();
    return () => controller.abort();
  }, [requestKey, path, invalidate]);

  useEffect(() => () => pending.current?.abort(), []);

  async function update(actor, payload) {
    const controller = new AbortController();
    pending.current = controller;
    setChange({ pending: true });
    try {
      const response = await fetch(API + '/accounts/' + encodeURIComponent(actor), {
        method: 'POST', credentials: 'same-origin', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', 'X-Datastream-CSRF': session.csrf_token },
        body: JSON.stringify(payload),
      });
      if (controller.signal.aborted) return;
      if ([401, 403].includes(response.status)) return invalidate();
      if (!response.ok) throw new Error();
      setChange({ message: 'Access updated for ' + actor + '.' });
      setReload(value => value + 1);
    } catch {
      if (!controller.signal.aborted) setChange({ error: 'Could not confirm the change. Refresh to check access before retrying.' });
    }
  }

  return <main className="platform-hub ad-portal" data-hub-palette={palette}>
    <header className="ad-bar">
      <a {...hubLink}><FaArrowLeft aria-hidden="true" /> Datastream Hub</a>
      <button className="ad-btn" onClick={handleToggleTheme} aria-label="Switch theme">{isDark ? <FaSun /> : <FaMoon />}</button>
      <DatastreamAccount />
    </header>
    <div className="ad-shell">
      <aside>
        <div className="ad-brand"><FaShieldAlt aria-hidden="true" /><div>
          <h1 ref={headingRef} tabIndex={-1}>Admin Portal</h1><small>{session.tenant_id}</small>
        </div></div>
        <nav aria-label="Administration">{sections.map(([key, label, Icon]) =>
          <button key={key} disabled={change.pending} aria-current={section === key ? 'page' : undefined}
            onClick={() => navigate(key)}><Icon aria-hidden="true" />{label}</button>)}</nav>
      </aside>
      <section className="ad-panel" aria-label={title} aria-busy={!!busy}>
        <div className="ad-title"><h2>{title}</h2>
          <button className="ad-btn" disabled={busy} onClick={() => navigate(section, filters)}><FaSyncAlt aria-hidden="true" /> Refresh</button>
        </div>
        <p>{caption}</p>
        {log && <Filters key={requestKey} filters={filters} apply={query => navigate(section, query)} busy={busy} />}
        {loading && <p className="ad-message" role="status">Loading {title.toLowerCase()}…</p>}
        {change.pending && <p role="status">Updating access…</p>}
        {change.message && <p role="status" className="ad-message"><FaCheck /> {change.message}</p>}
        {(change.error || current.error) && <p role="alert" className="ad-message">{change.error || current.error}</p>}
        {current.data && (log
          ? <Events page={current.data} filters={filters} apply={query => navigate(section, query)}
              trace={id => navigate('events', { request_id: id })} />
          : section === 'monitoring' ? <Monitoring rows={current.data.services} />
          : <Accounts accounts={current.data.accounts} permissions={section === 'permissions'} update={update} busy={busy} />)}
      </section>
    </div>
  </main>;
}
