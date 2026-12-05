import { useMemo } from 'react';
import {
  ChevronDown, ChevronRight, CircleAlert, FileCode2, FileSpreadsheet,
  FileText, Lock, RefreshCw, Search, Table2, Upload, X,
} from 'lucide-react';
import { Link, navigate } from './navigation.jsx';
import { useReports } from './Publications.jsx';

const FORMAT_OPTIONS = [
  { value: 'all', label: 'All formats' },
  { value: 'excel', label: 'Excel (.xlsx)' },
  { value: 'rdl', label: 'RDL (.rdl)' },
  { value: 'snapshot', label: 'Table snapshot' },
];

const SOURCE_OPTIONS = [
  { value: 'all', label: 'All sources' },
  { value: 'devstream', label: 'Devstream' },
  { value: 'slipstream', label: 'Slipstream' },
  { value: 'portal', label: 'Portal' },
];

const SORT_OPTIONS = [
  { value: 'newest', label: 'Newest released' },
  { value: 'oldest', label: 'Oldest released' },
  { value: 'as_of', label: 'Latest data as of' },
  { value: 'title', label: 'Title (A–Z)' },
];

const VALID_FORMATS = new Set(FORMAT_OPTIONS.map(option => option.value));
const VALID_SOURCES = new Set(SOURCE_OPTIONS.map(option => option.value));
const VALID_SORTS = new Set(SORT_OPTIONS.map(option => option.value));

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

export function reportsHref({ q = '', format = 'all', source = 'all', sort = 'newest' } = {}) {
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (format && format !== 'all' && VALID_FORMATS.has(format)) params.set('format', format);
  if (source && source !== 'all' && VALID_SOURCES.has(source)) params.set('source', source);
  if (sort && sort !== 'newest' && VALID_SORTS.has(sort)) params.set('sort', sort);
  return params.size ? '/?' + params.toString() : '/';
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

function formatIsoDate(value) {
  if (typeof value !== 'string') return '—';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return value;
  const month = MONTHS[Number(match[2]) - 1];
  return month ? `${month} ${Number(match[3])}, ${match[1]}` : value;
}

function formatReleaseDate(value) {
  if (typeof value !== 'string' || !value.trim()) return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  const month = MONTHS[parsed.getUTCMonth()];
  return `${month} ${parsed.getUTCDate()}, ${parsed.getUTCFullYear()}`;
}

function formatUtcTimestamp(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  const iso = parsed.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

function releaseTimeMs(report) {
  const ms = Date.parse(report?.released_at || '');
  return Number.isNaN(ms) ? 0 : ms;
}

function sortReports(items, sort) {
  const list = [...items];
  list.sort((a, b) => {
    if (sort === 'oldest') {
      const diff = releaseTimeMs(a) - releaseTimeMs(b);
      if (diff !== 0) return diff;
    } else if (sort === 'as_of') {
      const dateDiff = String(b.as_of || '').localeCompare(String(a.as_of || ''));
      if (dateDiff !== 0) return dateDiff;
      const diff = releaseTimeMs(b) - releaseTimeMs(a);
      if (diff !== 0) return diff;
    } else if (sort === 'title') {
      const titleDiff = String(a.title || '').localeCompare(String(b.title || ''), undefined, { sensitivity: 'base' });
      if (titleDiff !== 0) return titleDiff;
      const diff = releaseTimeMs(b) - releaseTimeMs(a);
      if (diff !== 0) return diff;
    } else {
      const diff = releaseTimeMs(b) - releaseTimeMs(a);
      if (diff !== 0) return diff;
    }
    return String(a.publication_id || '').localeCompare(String(b.publication_id || ''));
  });
  return list;
}

function primaryFormatKind(formats) {
  if (formats.includes('excel')) return 'excel';
  if (formats.includes('rdl')) return 'rdl';
  if (formats.includes('snapshot')) return 'snapshot';
  return 'default';
}

function ReportIcon({ kind }) {
  if (kind === 'excel') return <FileSpreadsheet size={19} aria-hidden="true" />;
  if (kind === 'rdl') return <FileCode2 size={19} aria-hidden="true" />;
  if (kind === 'snapshot') return <Table2 size={19} aria-hidden="true" />;
  return <FileText size={19} aria-hidden="true" />;
}

function StatePanel({ icon, title, message, tone = '', role, actions }) {
  return (
    <div className={'reports-state' + (tone ? ' ' + tone : '')} role={role}>
      <span className={'icon-tile' + (tone === 'is-error' ? ' danger' : '')}>{icon}</span>
      <h2>{title}</h2>
      <p>{message}</p>
      {actions && <div className="reports-state-actions">{actions}</div>}
    </div>
  );
}

function FilterSelect({ label, ariaLabel, value, options, onChange }) {
  return (
    <label className="filter-control">
      <span className="filter-label">{label}</span>
      <span className="select-wrap">
        <select aria-label={ariaLabel} value={value} onChange={event => onChange(event.target.value)}>
          {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        <ChevronDown size={14} aria-hidden="true" />
      </span>
    </label>
  );
}

function ReportsLoading() {
  return (
    <div className="reports-loading-panel" role="status" aria-live="polite">
      <div className="reports-loading-head">
        <RefreshCw size={16} className="spin-icon" aria-hidden="true" />
        <span>Loading reports…</span>
      </div>
      <div className="reports-skeleton-list" aria-hidden="true">
        <div className="reports-skeleton-row" />
        <div className="reports-skeleton-row" />
        <div className="reports-skeleton-row" />
      </div>
    </div>
  );
}

export default function Library({
  auth, params, onOpenAccount, onRefreshSession, onReauthenticate,
}) {
  const { session, status: authStatus, error: authError } = auth;
  const reportsState = useReports(session);

  const query = params.get('q') || '';
  const format = VALID_FORMATS.has(params.get('format')) ? params.get('format') : 'all';
  const source = VALID_SOURCES.has(params.get('source')) ? params.get('source') : 'all';
  const sort = VALID_SORTS.has(params.get('sort')) ? params.get('sort') : 'newest';
  const hasActiveFilters = Boolean(query.trim()) || format !== 'all' || source !== 'all';

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    const filtered = reportsState.reports.filter(report => {
      if (term) {
        const title = String(report.title || '').toLowerCase();
        const scope = String(report.scope_label || '').toLowerCase();
        if (!title.includes(term) && !scope.includes(term)) return false;
      }
      if (format !== 'all' && !getReportFormats(report).includes(format)) return false;
      if (source !== 'all' && report.source_app !== source) return false;
      return true;
    });
    return sortReports(filtered, sort);
  }, [reportsState.reports, query, format, source, sort]);

  const updateFilters = patch => navigate(reportsHref({ q: query, format, source, sort, ...patch }), { replace: true });
  const clearFilters = () => navigate(reportsHref({ sort }), { replace: true });

  const totalCount = reportsState.reports.length;
  const resultSummary = hasActiveFilters
    ? `${visible.length} of ${totalCount} ${totalCount === 1 ? 'report' : 'reports'}`
    : `${totalCount} ${totalCount === 1 ? 'report' : 'reports'}`;

  return (
    <section className="reports-page" aria-labelledby="reports-heading">
      <header className="reports-header">
        <div className="reports-heading-group">
          <h1 id="reports-heading" tabIndex="-1">Reports</h1>
          <p>
            {session
              ? 'Private publications shared with your account.'
              : 'Sign in to browse private publications shared with your account.'}
          </p>
        </div>
        {session && (
          <div className="reports-header-actions">
            {reportsState.status === 'ready' && (
              <button type="button" className="button secondary reports-refresh-button" onClick={reportsState.retry}>
                <RefreshCw size={15} aria-hidden="true" /> Refresh reports
              </button>
            )}
            {session.can_publish && (
              <Link className="button secondary" href="/publish">
                <Upload size={15} aria-hidden="true" /> Publish a Slipstream CSV
              </Link>
            )}
          </div>
        )}
      </header>

      {authStatus === 'checking' && (
        <StatePanel
          icon={<RefreshCw size={20} className="spin-icon" aria-hidden="true" />}
          title="Checking sign-in…"
          message="Verifying your Datastream session before loading private reports."
          role="status"
        />
      )}

      {authStatus === 'signed-out' && (
        <StatePanel
          icon={<Lock size={20} aria-hidden="true" />}
          title="Sign in to view Reports"
          message="Private Excel workbooks, RDL definitions, and table snapshots require an active Datastream session."
          actions={
            <button type="button" className="button primary-button" onClick={onOpenAccount}>
              Open account sign-in
            </button>
          }
        />
      )}

      {(authStatus === 'disabled' || authStatus === 'unavailable') && (
        <StatePanel
          icon={<CircleAlert size={20} aria-hidden="true" />}
          title={authStatus === 'disabled' ? 'Test sign-in disabled' : 'Sign-in service unavailable'}
          message={authError || 'The local Datastream sign-in service could not be reached.'}
          tone={authStatus === 'unavailable' ? 'is-error' : ''}
          role={authStatus === 'unavailable' ? 'alert' : 'status'}
          actions={
            <button type="button" className="button secondary" onClick={onRefreshSession}>
              <RefreshCw size={15} aria-hidden="true" /> Retry
            </button>
          }
        />
      )}

      {session && reportsState.status === 'loading' && <ReportsLoading />}

      {session && reportsState.status === 'unauthorized' && (
        <StatePanel
          icon={<CircleAlert size={20} aria-hidden="true" />}
          title="Session expired"
          message={reportsState.error}
          tone="is-error"
          role="alert"
          actions={<>
            <button type="button" className="button primary-button" onClick={onReauthenticate}>Sign in again</button>
            <button type="button" className="button secondary" onClick={reportsState.retry}>
              <RefreshCw size={15} aria-hidden="true" /> Retry
            </button>
          </>}
        />
      )}

      {session && reportsState.status === 'error' && (
        <StatePanel
          icon={<CircleAlert size={20} aria-hidden="true" />}
          title="Reports service unavailable"
          message={reportsState.error}
          tone="is-error"
          role="alert"
          actions={
            <button type="button" className="button secondary" onClick={reportsState.retry}>
              <RefreshCw size={15} aria-hidden="true" /> Retry
            </button>
          }
        />
      )}

      {session && reportsState.status === 'ready' && totalCount === 0 && (
        <StatePanel
          icon={<FileText size={20} aria-hidden="true" />}
          title="No reports shared yet"
          message="Published reports granted to your account from Devstream or Slipstream will appear here."
        />
      )}

      {session && reportsState.status === 'ready' && totalCount > 0 && (
        <div className="reports-workspace">
          <div className="reports-toolbar">
            <label className="search-field reports-search">
              <Search size={16} aria-hidden="true" />
              <input
                aria-label="Search reports"
                type="search"
                placeholder="Search title or scope…"
                value={query}
                onChange={event => updateFilters({ q: event.target.value })}
              />
              {query && (
                <button type="button" className="search-clear" aria-label="Clear search" onClick={() => updateFilters({ q: '' })}>
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </label>
            <div className="reports-filters">
              <FilterSelect label="Format" ariaLabel="Filter by format" value={format} options={FORMAT_OPTIONS} onChange={value => updateFilters({ format: value })} />
              <FilterSelect label="Source" ariaLabel="Filter by source" value={source} options={SOURCE_OPTIONS} onChange={value => updateFilters({ source: value })} />
              <FilterSelect label="Sort" ariaLabel="Sort reports" value={sort} options={SORT_OPTIONS} onChange={value => updateFilters({ sort: value })} />
            </div>
          </div>

          <div className="reports-summary-bar">
            <span className="reports-count" role="status">{resultSummary}</span>
            {hasActiveFilters && visible.length > 0 && (
              <button type="button" className="text-action" onClick={clearFilters}>
                <X size={14} aria-hidden="true" /> Clear filters
              </button>
            )}
          </div>

          {visible.length > 0 ? (
            <div className="reports-list">
              <div className="report-row report-head" aria-hidden="true">
                <span>Report</span><span>Format</span><span>Source</span><span>Data as of</span><span>Released</span><span />
              </div>
              <ul className="reports-rows" aria-label="Reports">
                {visible.map(report => {
                  const formats = getReportFormats(report);
                  const primaryKind = primaryFormatKind(formats);
                  const sourceText = SOURCE_LABELS[report.source_app] || report.source_app || 'Portal';
                  return (
                    <li key={report.publication_id} className="report-row report-item">
                      <div className="report-identity">
                        <span className={'report-icon ' + primaryKind}><ReportIcon kind={primaryKind} /></span>
                        <div className="report-text">
                          <h3><Link href={'/publications/' + report.publication_id}>{report.title}</Link></h3>
                          <p className="report-scope">{report.scope_label}</p>
                        </div>
                      </div>
                      <div className="report-formats">
                        {formats.length ? formats.map(kind => (
                          <span key={kind} className={'format-tag ' + kind}>{FORMAT_LABELS[kind]}</span>
                        )) : <span className="format-tag">Report</span>}
                      </div>
                      <span className="report-source">{sourceText}</span>
                      <span className="report-date report-as-of" data-label="As of ">
                        <time dateTime={report.as_of}>{formatIsoDate(report.as_of)}</time>
                      </span>
                      <span className="report-date report-released" data-label="Released ">
                        <time dateTime={report.released_at} title={formatUtcTimestamp(report.released_at)}>
                          {formatReleaseDate(report.released_at)}
                        </time>
                      </span>
                      <ChevronRight className="row-chevron" size={16} aria-hidden="true" />
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <StatePanel
              icon={<Search size={20} aria-hidden="true" />}
              title="No matching reports"
              message="Try a different search term or adjust the format and source filters."
              actions={
                <button type="button" className="button secondary" onClick={clearFilters}>
                  <X size={15} aria-hidden="true" /> Clear filters
                </button>
              }
            />
          )}
        </div>
      )}
    </section>
  );
}
