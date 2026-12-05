import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, CheckCircle2, CircleAlert, Clock, FileCode2, FileSpreadsheet,
  Link2, RefreshCw, ShieldCheck, Upload, X,
} from 'lucide-react';
import { Link } from './navigation.jsx';
import { formatBytes } from './ReportAssets.jsx';

const REPORTS_API = '/api/publishing/v1/reports';
const EXCEL_LIMIT = 8 * 1024 * 1024;
const RDL_LIMIT = 1024 * 1024;

function defaultToday() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

function makeRequestKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `portal-${crypto.randomUUID()}`;
  }
  return `portal-${Date.now()}-${Math.random().toString(16).slice(2, 14)}`;
}

async function computeSourceRevision(title, scopeLabel, asOf, excelFile, rdlFile) {
  const chunks = [new TextEncoder().encode(JSON.stringify({ title, scopeLabel, asOf }))];
  if (excelFile) {
    chunks.push(new TextEncoder().encode(`excel:${excelFile.name}:${excelFile.size}`));
    chunks.push(new Uint8Array(await excelFile.arrayBuffer()));
  }
  if (rdlFile) {
    chunks.push(new TextEncoder().encode(`rdl:${rdlFile.name}:${rdlFile.size}`));
    chunks.push(new Uint8Array(await rdlFile.arrayBuffer()));
  }
  const totalLength = chunks.reduce((acc, chunk) => acc + chunk.byteLength, 0);
  const combined = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (typeof crypto !== 'undefined' && crypto.subtle?.digest) {
    const digest = await crypto.subtle.digest('SHA-256', combined);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  }
  // Fallback deterministic 64-hex fingerprint if SubtleCrypto is unavailable on non-secure origins.
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < combined.length; i += 1) {
    h1 = Math.imul(h1 ^ combined[i], 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ combined[i], 0x85ebca6b) >>> 0;
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).repeat(4);
}

async function postMultipart(endpoint, { command, excelFile, rdlFile, csrfToken, idempotencyKey, signal }) {
  const form = new FormData();
  form.append('command', JSON.stringify(command));
  if (excelFile) form.append('excel', excelFile, excelFile.name);
  if (rdlFile) form.append('rdl', rdlFile, rdlFile.name);

  const headers = {
    Accept: 'application/json',
    'X-Datastream-CSRF': csrfToken,
    ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
  };

  let response;
  try {
    response = await fetch(`${REPORTS_API}/${endpoint}`, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
      body: form,
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new Error('The Publishing Portal service could not be reached. Retry when available.');
  }

  const body = await response.json().catch(() => null);
  if (!response.ok || !body) {
    throw new Error(
      typeof body?.error === 'string' && body.error.trim()
        ? body.error.trim()
        : 'The Publishing Portal rejected the request. Check the files and try again.',
    );
  }
  return { status: response.status, body };
}

export default function PublishReport({ session }) {
  const [title, setTitle] = useState('');
  const [scopeLabel, setScopeLabel] = useState('Direct portal upload');
  const [asOf, setAsOf] = useState(() => defaultToday());
  const [excelFile, setExcelFile] = useState(null);
  const [rdlFile, setRdlFile] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [reviewState, setReviewState] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const abortRef = useRef(null);
  const releaseLockRef = useRef(false);

  useEffect(() => () => {
    abortRef.current?.abort();
  }, []);

  function invalidateReview() {
    setReviewState(null);
    setError('');
  }

  function resetAll() {
    abortRef.current?.abort();
    releaseLockRef.current = false;
    setTitle('');
    setScopeLabel('Direct portal upload');
    setAsOf(defaultToday());
    setExcelFile(null);
    setRdlFile(null);
    setBusy('');
    setError('');
    setReviewState(null);
    setReceipt(null);
  }

  async function handleReview(event) {
    event.preventDefault();
    if (busy) return;
    const trimmedTitle = title.trim();
    const trimmedScope = scopeLabel.trim();
    if (!trimmedTitle || trimmedTitle.length > 160) {
      setError('Enter a report title of up to 160 characters.');
      return;
    }
    if (!trimmedScope || trimmedScope.length > 160) {
      setError('Enter a scope description of up to 160 characters.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
      setError('Choose a valid data as-of date.');
      return;
    }
    if (!excelFile && !rdlFile) {
      setError('Attach at least one Excel workbook (.xlsx) or SSRS 2016 RDL definition (.rdl).');
      return;
    }
    if (excelFile && (excelFile.size === 0 || excelFile.size > EXCEL_LIMIT)) {
      setError('Choose a nonempty .xlsx file up to 8 MiB.');
      return;
    }
    if (rdlFile && (rdlFile.size === 0 || rdlFile.size > RDL_LIMIT)) {
      setError('Choose a nonempty .rdl file up to 1 MiB.');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy('review');
    setError('');

    try {
      const sourceRevision = await computeSourceRevision(trimmedTitle, trimmedScope, asOf, excelFile, rdlFile);
      const command = {
        package: {
          title: trimmedTitle,
          scope_label: trimmedScope,
          as_of: asOf,
          source_app: 'portal',
          source_id: `portal-upload-${Date.now()}`,
          source_revision: sourceRevision,
        },
        view_actor_ids: ['user'],
      };
      const { body } = await postMultipart('review', {
        command,
        excelFile,
        rdlFile,
        csrfToken: session.csrf_token,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setReviewState({
        command,
        excelFile,
        rdlFile,
        idempotencyKey: makeRequestKey(),
        response: body,
      });
    } catch (failure) {
      if (failure?.name !== 'AbortError') {
        setError(failure.message || 'Could not validate the uploaded files.');
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy('');
      }
    }
  }

  async function handleRelease() {
    if (!reviewState || busy || releaseLockRef.current) return;
    releaseLockRef.current = true;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy('release');
    setError('');

    try {
      const releaseCommand = {
        ...reviewState.command,
        review_token: reviewState.response.review_token,
      };
      const { status, body } = await postMultipart('releases', {
        command: releaseCommand,
        excelFile: reviewState.excelFile,
        rdlFile: reviewState.rdlFile,
        csrfToken: session.csrf_token,
        idempotencyKey: reviewState.idempotencyKey,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (status !== 201 || !body?.publication_id || !body?.version_id) {
        throw new Error('The Publishing Portal did not return a confirmed 201 receipt. Retry the release.');
      }
      setReceipt(body);
    } catch (failure) {
      if (failure?.name !== 'AbortError') {
        setError(failure.message || 'Release could not be confirmed. Retry safely using the same review.');
      }
    } finally {
      releaseLockRef.current = false;
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy('');
      }
    }
  }

  if (receipt) {
    const stableHref = `/publications/${receipt.publication_id}`;
    const pinnedHref = `/publications/${receipt.publication_id}/versions/${receipt.version_id}`;
    return (
      <section className="publish-report-page" aria-labelledby="publish-report-heading">
        <div className="rd-top-nav">
          <Link className="rd-back-link" href="/">
            <ArrowLeft size={15} aria-hidden="true" /> Back to Reports
          </Link>
        </div>

        <div className="publish-receipt-card">
          <div className="publish-receipt-head">
            <span className="publish-receipt-icon" aria-hidden="true">
              <CheckCircle2 size={24} />
            </span>
            <div>
              <h1 id="publish-report-heading" tabIndex={-1}>Report published</h1>
              <p>
                <strong>{reviewState?.response?.package?.title || title}</strong> is now live in Reports for reader account{' '}
                <strong>user</strong>.
              </p>
            </div>
          </div>

          <dl className="publish-receipt-meta">
            <div>
              <dt>Publication ID</dt>
              <dd><code>{receipt.publication_id}</code></dd>
            </div>
            <div>
              <dt>Version ID</dt>
              <dd><code>{receipt.version_id}</code></dd>
            </div>
            <div>
              <dt>Publisher</dt>
              <dd>{receipt.publisher_actor_id}</dd>
            </div>
            <div>
              <dt>Released</dt>
              <dd>{receipt.released_at}</dd>
            </div>
          </dl>

          <div className="publish-receipt-actions">
            <Link className="button primary-button" href={stableHref}>
              <Link2 size={15} aria-hidden="true" /> Open current release
            </Link>
            <Link className="button secondary" href={pinnedHref}>
              <Clock size={15} aria-hidden="true" /> Open pinned version
            </Link>
            <button type="button" className="button secondary" onClick={resetAll}>
              <Upload size={15} aria-hidden="true" /> Publish another report
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="publish-report-page" aria-labelledby="publish-report-heading">
      <div className="rd-top-nav">
        <Link className="rd-back-link" href="/">
          <ArrowLeft size={15} aria-hidden="true" /> Back to Reports
        </Link>
        <span className="publish-recipient-pill">
          <ShieldCheck size={14} aria-hidden="true" /> Recipient: <strong>user</strong>
        </span>
      </div>

      <header className="publish-report-head">
        <h1 id="publish-report-heading" tabIndex={-1}>Publish Excel or RDL report</h1>
        <p>
          Upload a macro-free Excel workbook (<code>.xlsx</code>), an SSRS 2016 report definition (<code>.rdl</code>), or both in one versioned release.
          You can also publish directly from Devstream Data Hub or Analytics.
        </p>
      </header>

      {error && (
        <div className="publish-alert" role="alert">
          <CircleAlert size={16} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <div className="publish-report-grid">
        <form className="publish-form-card" onSubmit={handleReview} noValidate>
          <div className="publish-form-section">
            <h2>1. Report metadata</h2>
            <div className="publish-field-grid">
              <label className="publish-field">
                <span>Report title</span>
                <input
                  type="text"
                  required
                  maxLength={160}
                  placeholder="e.g., Monthly Revenue & Ledger Pack"
                  value={title}
                  disabled={Boolean(busy)}
                  onChange={event => { setTitle(event.target.value); invalidateReview(); }}
                />
              </label>
              <label className="publish-field">
                <span>Data as of</span>
                <input
                  type="date"
                  required
                  value={asOf}
                  disabled={Boolean(busy)}
                  onChange={event => { setAsOf(event.target.value); invalidateReview(); }}
                />
              </label>
              <label className="publish-field publish-field--wide">
                <span>Scope label</span>
                <input
                  type="text"
                  required
                  maxLength={160}
                  placeholder="Describe the scope, period, or department covered"
                  value={scopeLabel}
                  disabled={Boolean(busy)}
                  onChange={event => { setScopeLabel(event.target.value); invalidateReview(); }}
                />
              </label>
            </div>
          </div>

          <div className="publish-form-section">
            <h2>2. Report attachments</h2>
            <div className="publish-upload-grid">
              <div className={'publish-dropcard' + (excelFile ? ' has-file' : '')}>
                <div className="publish-dropcard-head">
                  <span className="report-icon excel" aria-hidden="true">
                    <FileSpreadsheet size={18} />
                  </span>
                  <div>
                    <strong>Excel workbook (.xlsx)</strong>
                    <span>Macro-free workbook up to 8 MiB · interactive preview generated automatically</span>
                  </div>
                </div>
                <label className="publish-file-input">
                  <span>{excelFile ? 'Replace .xlsx file' : 'Choose .xlsx file'}</span>
                  <input
                    type="file"
                    accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    disabled={Boolean(busy)}
                    onChange={event => { setExcelFile(event.target.files?.[0] || null); invalidateReview(); }}
                  />
                </label>
                {excelFile && (
                  <div className="publish-selected-file">
                    <span>{excelFile.name} ({formatBytes(excelFile.size)})</span>
                    <button
                      type="button"
                      className="text-action"
                      aria-label="Remove Excel file"
                      disabled={Boolean(busy)}
                      onClick={() => { setExcelFile(null); invalidateReview(); }}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>

              <div className={'publish-dropcard' + (rdlFile ? ' has-file' : '')}>
                <div className="publish-dropcard-head">
                  <span className="report-icon rdl" aria-hidden="true">
                    <FileCode2 size={18} />
                  </span>
                  <div>
                    <strong>SSRS 2016 RDL (.rdl)</strong>
                    <span>Validated report definition XML up to 1 MiB · parameters extracted automatically</span>
                  </div>
                </div>
                <label className="publish-file-input">
                  <span>{rdlFile ? 'Replace .rdl file' : 'Choose .rdl file'}</span>
                  <input
                    type="file"
                    accept=".rdl,application/xml,text/xml"
                    disabled={Boolean(busy)}
                    onChange={event => { setRdlFile(event.target.files?.[0] || null); invalidateReview(); }}
                  />
                </label>
                {rdlFile && (
                  <div className="publish-selected-file">
                    <span>{rdlFile.name} ({formatBytes(rdlFile.size)})</span>
                    <button
                      type="button"
                      className="text-action"
                      aria-label="Remove RDL file"
                      disabled={Boolean(busy)}
                      onClick={() => { setRdlFile(null); invalidateReview(); }}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="publish-form-actions">
            <button type="submit" className="button primary-button" disabled={Boolean(busy)}>
              {busy === 'review' ? <><RefreshCw size={15} className="spin-icon" aria-hidden="true" /> Validating files…</> : 'Validate & preview release'}
            </button>
          </div>
        </form>

        {reviewState && (
          <aside className="publish-review-card" aria-label="Validated release summary">
            <div className="publish-review-head">
              <span className="account-kicker">Server-validated package</span>
              <h2>{reviewState.response.package.title}</h2>
              <p>{reviewState.response.package.scope_label} · As of {reviewState.response.package.as_of}</p>
            </div>

            <ul className="publish-review-assets">
              {(reviewState.response.assets || []).map(asset => (
                <li key={asset.asset_id} className="publish-review-asset">
                  <div className="publish-review-asset-top">
                    <strong>{asset.filename}</strong>
                    <span>{formatBytes(asset.byte_length)}</span>
                  </div>
                  {asset.workbook?.sheets && (
                    <p className="publish-review-asset-detail">
                      Worksheets: {asset.workbook.sheets.map(sheet => sheet.name).join(', ')}
                    </p>
                  )}
                  {asset.definition && (
                    <p className="publish-review-asset-detail">
                      SSRS {asset.definition.schema_version} · Parameters:{' '}
                      {asset.definition.parameter_names?.length ? asset.definition.parameter_names.join(', ') : 'None'}
                    </p>
                  )}
                  <code className="rd-hash" title={asset.sha256}>{asset.sha256}</code>
                </li>
              ))}
            </ul>

            <p className="publish-review-grant">
              Reader access will be granted privately to <strong>user</strong>.
            </p>

            <div className="publish-review-actions">
              <button
                type="button"
                className="button primary-button"
                disabled={Boolean(busy)}
                onClick={handleRelease}
              >
                {busy === 'release' ? 'Releasing…' : 'Approve & release report'}
              </button>
            </div>
          </aside>
        )}
      </div>
    </section>
  );
}
