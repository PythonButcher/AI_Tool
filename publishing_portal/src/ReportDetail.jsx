import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, Check, CircleAlert, Clock, Copy, Link2, Lock, Printer, RefreshCw, SearchX,
} from 'lucide-react';
import { Link } from './navigation.jsx';
import { useReportDetail } from './Publications.jsx';
import ReportAssets from './ReportAssets.jsx';
import ReportPreview, { buildPreviewSources } from './ReportPreview.jsx';
import './reportDetail.css';

const SOURCE_LABELS = {
  devstream: 'Devstream',
  slipstream: 'Slipstream',
  portal: 'Portal',
};

const FORMAT_LABELS = {
  excel: 'Excel',
  rdl: 'RDL',
  snapshot: 'Snapshot',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatIsoDate(value) {
  if (typeof value !== 'string') return '—';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return value;
  const month = MONTHS[Number(match[2]) - 1];
  return month ? `${month} ${Number(match[3])}, ${match[1]}` : value;
}

function formatReleaseTimestamp(value) {
  if (typeof value !== 'string' || !value.trim()) return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  const month = MONTHS[parsed.getUTCMonth()];
  const hours = String(parsed.getUTCHours()).padStart(2, '0');
  const minutes = String(parsed.getUTCMinutes()).padStart(2, '0');
  return `${month} ${parsed.getUTCDate()}, ${parsed.getUTCFullYear()} · ${hours}:${minutes} UTC`;
}

function getReportFormats(report) {
  const kinds = new Set();
  if (Array.isArray(report?.assets)) {
    for (const asset of report.assets) {
      if (asset?.kind === 'excel' || asset?.kind === 'rdl') kinds.add(asset.kind);
    }
  }
  if (report?.has_snapshot) kinds.add('snapshot');
  return ['excel', 'rdl', 'snapshot'].filter(kind => kinds.has(kind));
}

function DetailState({ icon, heading, message, tone = '', alert = false, showTopBack = true, actions }) {
  return (
    <section className="rd-page">
      {showTopBack && (
        <div className="rd-top-nav">
          <Link className="rd-back-link" href="/">
            <ArrowLeft size={15} aria-hidden="true" /> Back to Reports
          </Link>
        </div>
      )}
      <div className={'reports-state rd-state' + (tone ? ' ' + tone : '')}>
        <span className={'icon-tile' + (tone === 'is-error' ? ' danger' : '')} aria-hidden="true">
          {icon}
        </span>
        <h1 tabIndex={-1}>{heading}</h1>
        <p role={alert ? 'alert' : 'status'}>{message}</p>
        {actions && <div className="reports-state-actions">{actions}</div>}
      </div>
    </section>
  );
}

function DetailLoading() {
  return (
    <section className="rd-page">
      <div className="rd-top-nav">
        <Link className="rd-back-link" href="/">
          <ArrowLeft size={15} aria-hidden="true" /> Back to Reports
        </Link>
      </div>
      <div className="rd-loading-card" role="status" aria-live="polite">
        <div className="reports-loading-head">
          <RefreshCw size={16} className="spin-icon" aria-hidden="true" />
          <span>Loading report…</span>
        </div>
        <div className="rd-loading-body">
          <h1 className="sr-only" tabIndex={-1}>Published report</h1>
          <div className="rd-skeleton-line rd-skeleton-title" aria-hidden="true" />
          <div className="rd-skeleton-line rd-skeleton-sub" aria-hidden="true" />
          <div className="rd-skeleton-grid" aria-hidden="true">
            <div className="rd-skeleton-cell" />
            <div className="rd-skeleton-cell" />
            <div className="rd-skeleton-cell" />
            <div className="rd-skeleton-cell" />
          </div>
          <div className="rd-skeleton-table" aria-hidden="true" />
        </div>
      </div>
    </section>
  );
}

export default function ReportDetail({
  path,
  auth,
  onOpenAccount,
  onRefreshSession,
  onReauthenticate,
  onTitleChange,
}) {
  const { session, status: authStatus, error: authError } = auth;
  const detail = useReportDetail(session, path);
  const [activeTab, setActiveTab] = useState('');
  const [copiedLink, setCopiedLink] = useState('');
  const [manualCopy, setManualCopy] = useState(null);
  const copyTimer = useRef(null);
  const manualCopyInputRef = useRef(null);
  const previewRef = useRef(null);

  const report = detail.report;
  const sources = useMemo(() => (report ? buildPreviewSources(report) : []), [report]);
  const firstExcelSource = useMemo(
    () => sources.find(source => source.kind === 'sheet' && source.available) || null,
    [sources],
  );

  useEffect(() => {
    setActiveTab('');
    setCopiedLink('');
    setManualCopy(null);
    if (copyTimer.current) {
      window.clearTimeout(copyTimer.current);
      copyTimer.current = null;
    }
  }, [path, session?.actor_id]);

  useEffect(() => {
    if (!manualCopy || !manualCopyInputRef.current) return;
    manualCopyInputRef.current.focus();
    manualCopyInputRef.current.select();
  }, [manualCopy]);

  useLayoutEffect(() => {
    onTitleChange?.(report?.title || '');
  }, [report?.title, onTitleChange]);

  useEffect(() => () => {
    onTitleChange?.('');
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
  }, [onTitleChange]);

  const copyLink = useCallback(async (kind, href) => {
    const absolute = new URL(href, window.location.origin).href;
    if (copyTimer.current) {
      window.clearTimeout(copyTimer.current);
      copyTimer.current = null;
    }
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(absolute);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (copied) {
      setManualCopy(null);
      setCopiedLink(kind);
      copyTimer.current = window.setTimeout(() => setCopiedLink(''), 2500);
      return;
    }
    setCopiedLink('');
    setManualCopy({ kind, url: absolute });
  }, []);

  const handleInspectExcel = useCallback(() => {
    if (!firstExcelSource) return;
    setActiveTab(firstExcelSource.id);
    previewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [firstExcelSource]);

  if (authStatus === 'checking') {
    return (
      <DetailState
        icon={<RefreshCw size={20} className="spin-icon" />}
        heading="Published report"
        message="Checking sign-in…"
      />
    );
  }

  if (authStatus === 'signed-out') {
    return (
      <DetailState
        icon={<Lock size={20} />}
        heading="Published report"
        message="Sign in with an account that has access to this report."
        actions={(
          <button type="button" className="button primary-button" onClick={onOpenAccount}>
            Open account sign-in
          </button>
        )}
      />
    );
  }

  if (authStatus === 'disabled' || authStatus === 'unavailable') {
    return (
      <DetailState
        icon={<CircleAlert size={20} />}
        heading={authStatus === 'disabled' ? 'Test sign-in disabled' : 'Sign-in service unavailable'}
        message={authError || 'The local Datastream sign-in service could not be reached.'}
        tone={authStatus === 'unavailable' ? 'is-error' : ''}
        alert={authStatus === 'unavailable'}
        actions={(
          <button type="button" className="button secondary" onClick={onRefreshSession}>
            <RefreshCw size={15} aria-hidden="true" /> Retry
          </button>
        )}
      />
    );
  }

  if (detail.status === 'loading' || detail.status === 'idle') {
    return <DetailLoading />;
  }

  if (detail.status === 'unauthorized') {
    return (
      <DetailState
        icon={<CircleAlert size={20} />}
        heading="Session expired"
        message={detail.error}
        tone="is-error"
        alert
        actions={(
          <>
            <button type="button" className="button primary-button" onClick={onReauthenticate}>
              Sign in again
            </button>
            <button type="button" className="button secondary" onClick={detail.retry}>
              <RefreshCw size={15} aria-hidden="true" /> Retry
            </button>
          </>
        )}
      />
    );
  }

  if (detail.status === 'unavailable') {
    return (
      <DetailState
        icon={<SearchX size={21} />}
        heading="Report unavailable"
        message="The requested release is unavailable."
        alert
        showTopBack={false}
        actions={(
          <Link className="button secondary" href="/">
            <ArrowLeft size={15} aria-hidden="true" /> Back to Reports
          </Link>
        )}
      />
    );
  }

  if (detail.status === 'error' || !report) {
    return (
      <DetailState
        icon={<CircleAlert size={20} />}
        heading="Report service unavailable"
        message={detail.error || 'The publishing service is unavailable. Try again.'}
        tone="is-error"
        alert
        actions={(
          <button type="button" className="button secondary" onClick={detail.retry}>
            <RefreshCw size={15} aria-hidden="true" /> Retry
          </button>
        )}
      />
    );
  }

  const isPinnedRoute = Boolean(detail.route?.isPinned);
  const currentVersionId = report.current_version_id || report.version_id;
  const isCurrentVersion = report.version_id === currentVersionId;
  const stableHref = `/publications/${report.publication_id}`;
  const pinnedHref = `/publications/${report.publication_id}/versions/${report.version_id}`;
  const formats = getReportFormats(report);
  const sourceLabel = SOURCE_LABELS[report.source_app] || report.source_app || 'Portal';
  const versionBadge = isPinnedRoute
    ? (isCurrentVersion ? 'Pinned version · Current' : 'Pinned historical version')
    : 'Current release';

  return (
    <article className="rd-page" aria-labelledby="rd-report-title">
      <div className="rd-top-nav">
        <Link className="rd-back-link" href="/">
          <ArrowLeft size={15} aria-hidden="true" /> Back to Reports
        </Link>
        <div className="rd-top-nav-right">
          <button type="button" className="text-action rd-print-btn" onClick={() => window.print()}>
            <Printer size={13} aria-hidden="true" /> Print report
          </button>
          <span className={'rd-version-badge' + (!isCurrentVersion ? ' is-historical' : '')}>
            {isPinnedRoute ? <Clock size={13} aria-hidden="true" /> : <Link2 size={13} aria-hidden="true" />}
            {versionBadge}
          </span>
        </div>
      </div>

      {!isCurrentVersion && (
        <div className="rd-historical-banner" role="status">
          <Clock size={16} aria-hidden="true" />
          <p>
            You are viewing pinned version <code className="rd-inline-code">{report.version_id.slice(0, 12)}</code>.
            A newer release (<code className="rd-inline-code">{currentVersionId.slice(0, 12)}</code>) is now current.
          </p>
          <Link className="button secondary rd-historical-cta" href={stableHref}>
            View latest version
          </Link>
        </div>
      )}

      <header className="rd-header">
        <div className="rd-header-main">
          <h1 id="rd-report-title" tabIndex={-1}>{report.title}</h1>
          <p className="rd-scope">{report.scope_label}</p>
        </div>
        {formats.length > 0 && (
          <div className="rd-header-formats" aria-label="Included formats">
            {formats.map(kind => (
              <span key={kind} className={'format-tag ' + kind}>{FORMAT_LABELS[kind]}</span>
            ))}
          </div>
        )}

        <dl className="rd-meta-grid">
          <div className="rd-meta-item">
            <dt>Data as of</dt>
            <dd>
              <time dateTime={report.as_of}>{formatIsoDate(report.as_of)}</time>
            </dd>
          </div>
          <div className="rd-meta-item">
            <dt>Released</dt>
            <dd>
              <time dateTime={report.released_at}>{formatReleaseTimestamp(report.released_at)}</time>
            </dd>
          </div>
          <div className="rd-meta-item">
            <dt>Publisher</dt>
            <dd>{report.publisher_actor_id}</dd>
          </div>
          <div className="rd-meta-item">
            <dt>Source</dt>
            <dd>{sourceLabel}</dd>
          </div>
          <div className="rd-meta-item">
            <dt>Version</dt>
            <dd>
              <code className="rd-version-id" title={report.version_id}>
                {report.version_id.slice(0, 12)}
              </code>
              <span className="rd-version-note">
                {isCurrentVersion ? 'Current' : 'Historical'}
              </span>
            </dd>
          </div>
        </dl>

        <div className="rd-links-bar" aria-label="Report links">
          <div className="rd-link-group">
            <div className="rd-link-meta">
              <span className="rd-link-label">Stable report link</span>
              <span className="rd-link-hint">Always opens the latest approved release</span>
            </div>
            <div className="rd-link-actions">
              <Link
                className={'rd-version-link' + (!isPinnedRoute ? ' is-active' : '')}
                href={stableHref}
                aria-current={!isPinnedRoute ? 'page' : undefined}
              >
                <Link2 size={14} aria-hidden="true" /> Current release
              </Link>
              <button
                type="button"
                className="text-action rd-copy-btn"
                onClick={() => copyLink('stable', stableHref)}
              >
                {copiedLink === 'stable'
                  ? <><Check size={13} aria-hidden="true" /> Copied</>
                  : <><Copy size={13} aria-hidden="true" /> Copy stable link</>}
              </button>
            </div>
            {manualCopy?.kind === 'stable' && (
              <div className="rd-link-fallback">
                <div className="rd-link-fallback-head">
                  <label htmlFor="rd-manual-copy-stable">
                    <span role="status">Clipboard unavailable. Copy the stable link below:</span>
                  </label>
                  <button
                    type="button"
                    className="text-action rd-link-fallback-close"
                    onClick={() => setManualCopy(null)}
                  >
                    Dismiss
                  </button>
                </div>
                <input
                  id="rd-manual-copy-stable"
                  ref={manualCopyInputRef}
                  type="text"
                  readOnly
                  className="rd-link-fallback-input"
                  value={manualCopy.url}
                  onFocus={event => event.currentTarget.select()}
                />
              </div>
            )}
          </div>

          <div className="rd-link-group">
            <div className="rd-link-meta">
              <span className="rd-link-label">Exact-version link</span>
              <span className="rd-link-hint">Pinned to version {report.version_id.slice(0, 12)}</span>
            </div>
            <div className="rd-link-actions">
              <Link
                className={'rd-version-link' + (isPinnedRoute ? ' is-active' : '')}
                href={pinnedHref}
                aria-current={isPinnedRoute ? 'page' : undefined}
              >
                <Clock size={14} aria-hidden="true" /> Link to this version
              </Link>
              <button
                type="button"
                className="text-action rd-copy-btn"
                onClick={() => copyLink('pinned', pinnedHref)}
              >
                {copiedLink === 'pinned'
                  ? <><Check size={13} aria-hidden="true" /> Copied</>
                  : <><Copy size={13} aria-hidden="true" /> Copy version link</>}
              </button>
            </div>
            {manualCopy?.kind === 'pinned' && (
              <div className="rd-link-fallback">
                <div className="rd-link-fallback-head">
                  <label htmlFor="rd-manual-copy-pinned">
                    <span role="status">Clipboard unavailable. Copy the exact-version link below:</span>
                  </label>
                  <button
                    type="button"
                    className="text-action rd-link-fallback-close"
                    onClick={() => setManualCopy(null)}
                  >
                    Dismiss
                  </button>
                </div>
                <input
                  id="rd-manual-copy-pinned"
                  ref={manualCopyInputRef}
                  type="text"
                  readOnly
                  className="rd-link-fallback-input"
                  value={manualCopy.url}
                  onFocus={event => event.currentTarget.select()}
                />
              </div>
            )}
          </div>
        </div>
      </header>

      <div ref={previewRef}>
        <ReportPreview
          report={report}
          activeTab={activeTab}
          onSelectTab={setActiveTab}
        />
      </div>

      <ReportAssets
        report={report}
        onSelectExcelPreview={firstExcelSource ? handleInspectExcel : null}
      />
    </article>
  );
}
