import { useEffect, useRef, useState } from 'react';
import { Link } from './navigation.jsx';

const api = '/api/publishing/v1';

async function request(path, { body, csrf, key, signal } = {}) {
  const response = await fetch(api + path, {
    method: body ? 'POST' : 'GET', signal, cache: 'no-store',
    headers: {
      Accept: 'application/json',
      ...(body && { 'Content-Type': 'application/json', 'X-Datastream-CSRF': csrf }),
      ...(key && { 'Idempotency-Key': key }),
    },
    body: body && JSON.stringify(body),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error || 'The publishing service is unavailable. Try again.');
  return result;
}

function usePublicationData(path) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({ loading: true });
  useEffect(() => {
    const controller = new AbortController();
    setState({ loading: true });
    request(path, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setState({ data });
    }).catch(error => {
      if (!controller.signal.aborted) setState({ error: error.message });
    });
    return () => controller.abort();
  }, [path, attempt]);
  return { ...state, retry: () => setAttempt(value => value + 1) };
}

function LoadingPublication({ state }) {
  return state.loading ? <p role="status">Loading…</p> : <div>
    <p role="alert">{state.error}</p><button className="button secondary" onClick={state.retry}>Retry</button>
  </div>;
}

export function PrivateLibrary({ query }) {
  const state = usePublicationData('/publications');
  const matches = state.data?.publications.filter(report =>
    `${report.title} ${report.scope_label}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="publication-panel" aria-labelledby="private-publications">
    <h2 id="private-publications">Published reports</h2>
    {!matches ? <LoadingPublication state={state} /> : matches.length ? <ul className="publication-list">
      {matches.map(report => <li key={report.publication_id}>
        <Link href={'/publications/' + report.publication_id}>{report.title}</Link>
        <span>{report.scope_label} · As of {report.as_of}</span>
      </li>)}
    </ul> : <p>{query.trim() ? 'No published reports match this search.' : 'No published reports are shared with you yet.'}</p>}
  </section>;
}

function SnapshotTable({ manifest, limit = 100 }) {
  const [page, setPage] = useState(0);
  const offset = page * limit;
  return <>
    <div className="publication-table" tabIndex={0} aria-label="Snapshot table">
      <table>
        <thead><tr>{manifest.columns.map(column => <th key={column.id} scope="col">{column.label}</th>)}</tr></thead>
        <tbody>{manifest.rows.slice(offset, offset + limit).map((row, rowIndex) => <tr key={offset + rowIndex}>
          {row.map((value, index) => <td key={manifest.columns[index].id}>{value === null ? '—' : String(value)}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
    <div className="publication-controls">
      <p>{manifest.rows.length ? `${offset + 1}–${Math.min(offset + limit, manifest.rows.length)} of ${manifest.rows.length} rows` : 'No rows'}</p>
      {manifest.rows.length > limit && <>
        <button className="button secondary" type="button" disabled={!page} onClick={() => setPage(page - 1)}>Previous rows</button>
        <button className="button secondary" type="button" disabled={offset + limit >= manifest.rows.length} onClick={() => setPage(page + 1)}>Next rows</button>
      </>}
    </div>
  </>;
}

export function PrivatePublication({ path }) {
  const state = usePublicationData(path);
  if (!state.data) return <section className="publication-panel"><h1 tabIndex={-1}>Published report</h1><LoadingPublication state={state} /></section>;
  const { manifest, publication_id, version_id, publisher_actor_id, released_at } = state.data;
  const stable = '/publications/' + publication_id;
  return <article className="publication-panel">
    <h1 tabIndex={-1}>{manifest.title}</h1>
    <p>{manifest.scope_label} · As of {manifest.as_of}</p>
    <p>Published by {publisher_actor_id} on {new Date(released_at).toLocaleDateString()}</p>
    <p><Link href={stable}>Current release</Link> · <Link href={`${stable}/versions/${version_id}`}>Link to this version</Link></p>
    <SnapshotTable key={version_id} manifest={manifest} />
  </article>;
}

function defaultDay() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

function SelectionForm({ dataset, metadata, session }) {
  const [title, setTitle] = useState(metadata?.title || '');
  const [columns, setColumns] = useState(() => new Set());
  const [review, setReview] = useState(null);
  const [release, setRelease] = useState(null);
  const [result, setResult] = useState(null);
  const [includePublisher, setIncludePublisher] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(false);

  async function perform(action) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (failure) { setError(failure.message); }
    finally { active.current = false; setBusy(false); }
  }

  function preview(event) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    perform(async () => {
      const common = { title: title.trim(), scope_label: values.get('scope'), as_of: values.get('date') };
      let selection;
      if (dataset) {
        const projected = metadata.fields.filter(field => columns.has(field.name));
        if (!projected.length || projected.length > 100) throw new Error('Select 1 to 100 columns.');
        const filter = metadata.fields.find(field => field.name === values.get('filter'));
        let exact = values.get('equals');
        if (filter?.type === 'boolean') {
          if (exact !== 'true' && exact !== 'false') throw new Error('Use true or false for a boolean filter.');
          exact = exact === 'true';
        }
        selection = {
          ...common, source: 'devstream', dataset_id: dataset,
          columns: projected.map(({ name, type }, index) => ({ field: name, id: `column-${index + 1}`, label: name, type })),
          filters: filter ? [{ field: filter.name, operator: 'eq', value: exact }] : [],
        };
      } else {
        const file = values.get('csv');
        if (!file?.size || file.size > 4 * 1024 * 1024) throw new Error('Choose a nonempty CSV file up to 4 MiB.');
        selection = { ...common, source: 'slipstream_export', csv: await file.text() };
      }
      const shown = await request('/selections/preview', { body: { selection }, csrf: session.csrf_token });
      setReview({ ...shown, selection });
    });
  }

  function publish() {
    perform(async () => {
      let operation = release;
      if (!operation) {
        const { approval_id } = await request('/selections/approve', {
          body: { selection: review.selection, reviewed_sha256: review.reviewed_sha256 }, csrf: session.csrf_token,
        });
        operation = { key: crypto.randomUUID(), body: { approval_id, view_actor_ids: includePublisher ? ['user', 'dev'] : ['user'] } };
        setRelease(operation);
      }
      const released = await request('/releases', { ...operation, csrf: session.csrf_token });
      setResult(released);
    });
  }

  if (result) return <section className="publication-panel">
    <h1 tabIndex={-1}>Report published</h1>
    <p>{review.manifest.title} is available to the reader test account.</p>
    <Link href={'/publications/' + result.publication_id}>Open published report</Link>
  </section>;

  return <section className="publication-panel">
    <h1 tabIndex={-1}>{dataset ? 'Publish Devstream data' : 'Publish a Slipstream CSV'}</h1>
    {error && <p role="alert">{error}</p>}
    <form className="publication-form" onSubmit={preview} hidden={Boolean(review)}>
      <label>Report title <input required maxLength={160} value={title} onChange={event => setTitle(event.target.value)} /></label>
      <label>Scope description <input name="scope" required maxLength={160} defaultValue={dataset ? 'Selected Devstream data' : 'Selected Slipstream export'} /></label>
      <label>As of <input type="date" name="date" required defaultValue={defaultDay()} /></label>
      {dataset ? <>
        <fieldset><legend>Columns to publish</legend>
          <div className="publication-fields">{metadata.fields.map(field => <label key={field.name}>
            <input type="checkbox" checked={columns.has(field.name)} onChange={event => {
              const next = new Set(columns);
              if (event.target.checked) next.add(field.name); else next.delete(field.name);
              setColumns(next);
            }} /> {field.name}
          </label>)}</div>
        </fieldset>
        <label>Filter rows by <select name="filter"><option value="">Include all rows</option>
          {metadata.fields.map(field => <option key={field.name}>{field.name}</option>)}
        </select></label>
        <label>Exact value when filtering <input name="equals" /></label>
      </> : <label>Slipstream CSV <input type="file" accept=".csv,text/csv" name="csv" required /></label>}
      <button type="submit" className="button" disabled={busy}>{busy ? 'Preparing preview…' : 'Preview snapshot'}</button>
    </form>
    {review && <div>
      <h2>Review {review.manifest.title}</h2>
      <p>{review.manifest.scope_label} · As of {review.manifest.as_of}</p>
      <SnapshotTable manifest={review.manifest} />
      <p>Reader access will be granted to <strong>user</strong>.</p>
      <label><input type="checkbox" checked={includePublisher} disabled={busy || Boolean(release)}
        onChange={event => setIncludePublisher(event.target.checked)} /> Include my publisher account</label>
      <div className="publication-controls">
        <button type="button" className="button secondary" disabled={busy || Boolean(release)} onClick={() => { setReview(null); setError(''); }}>Edit selection</button>
        <button type="button" className="button" disabled={busy} onClick={publish}>{busy ? 'Publishing…' : 'Approve and publish'}</button>
      </div>
    </div>}
  </section>;
}

function DevstreamSelection({ dataset, session }) {
  const state = usePublicationData('/selections/devstream/' + encodeURIComponent(dataset));
  return state.data ? <SelectionForm dataset={dataset} metadata={state.data} session={session} />
    : <section className="publication-panel"><h1 tabIndex={-1}>Publish Devstream data</h1><LoadingPublication state={state} /></section>;
}

export function PublishSnapshot({ dataset, session }) {
  return dataset ? <DevstreamSelection key={dataset} dataset={dataset} session={session} /> : <SelectionForm session={session} />;
}
