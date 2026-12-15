import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight, BarChart3, CalendarDays, CircleAlert, Download, FileCode2,
  FilePlus2, FileSpreadsheet, Layers, LayoutDashboard, Lock, RefreshCw,
  ShieldCheck, Table2, TrendingUp, Upload,
} from 'lucide-react';
import { Link } from './navigation.jsx';
import { useReportDetail, useReports } from './Publications.jsx';
import { assetDownloadHref } from './ReportAssets.jsx';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const SOURCE_LABELS = {
  devstream: 'Devstream',
  slipstream: 'Slipstream',
  portal: 'Portal',
};

function formatIsoDate(value) {
  if (typeof value !== 'string') return '—';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return value;
  const month = MONTHS[Number(match[2]) - 1];
  return month ? `${month} ${Number(match[3])}, ${match[1]}` : value;
}

function formatNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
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

function toNumeric(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const cleaned = value.trim();
    if (/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
      const parsed = Number(cleaned);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

/**
 * Extracts structured tabular rows & columns from a real report detail
 * (preferring the approved snapshot, then falling back to the first previewable Excel sheet).
 */
function extractTabularDataset(detailReport) {
  if (!detailReport) return null;

  if (detailReport.snapshot && Array.isArray(detailReport.snapshot.columns) && Array.isArray(detailReport.snapshot.rows)) {
    const columns = detailReport.snapshot.columns.map((col, index) => ({
      index,
      label: col.label || col.id || `Column ${index + 1}`,
      type: col.type || 'text',
    }));
    return {
      sourceLabel: 'Approved table snapshot',
      columns,
      rows: detailReport.snapshot.rows,
    };
  }

  const excelAsset = (detailReport.assets || []).find(asset => asset?.kind === 'excel');
  const sheets = Array.isArray(excelAsset?.workbook?.sheets) ? excelAsset.workbook.sheets : [];
  const previewSheet = sheets.find(sheet => Array.isArray(sheet?.rows) && sheet.rows.length > 1);
  if (previewSheet) {
    const headerRow = previewSheet.rows[0] || [];
    const dataRows = previewSheet.rows.slice(1);
    const width = Math.max(headerRow.length, ...dataRows.map(r => (Array.isArray(r) ? r.length : 0)));
    const columns = Array.from({ length: width }, (_, index) => {
      const rawHeader = headerRow[index];
      const label = typeof rawHeader === 'string' && rawHeader.trim() ? rawHeader.trim() : `Column ${index + 1}`;
      const nonNull = dataRows.map(r => r?.[index]).filter(v => v !== null && v !== undefined && v !== '');
      const numeric = nonNull.length > 0 && nonNull.every(v => typeof v === 'number' && Number.isFinite(v));
      return { index, label, type: numeric ? 'decimal' : 'text' };
    });
    return {
      sourceLabel: `Excel worksheet · ${previewSheet.name}`,
      columns,
      rows: dataRows,
    };
  }

  return null;
}

function LiveReportAnalyticsPanel({ session, selectedReportId }) {
  const path = selectedReportId ? `/publications/${selectedReportId}` : '';
  const detail = useReportDetail(session, path);
  const [measureIndex, setMeasureIndex] = useState(null);
  const [groupIndex, setGroupIndex] = useState(null);

  const dataset = useMemo(() => extractTabularDataset(detail.report), [detail.report]);

  const numericColumns = useMemo(() => {
    if (!dataset) return [];
    return dataset.columns.filter(col => col.type === 'integer' || col.type === 'decimal');
  }, [dataset]);

  const categoryColumns = useMemo(() => {
    if (!dataset) return [];
    const numericSet = new Set(numericColumns.map(c => c.index));
    return dataset.columns.filter(col => !numericSet.has(col.index));
  }, [dataset, numericColumns]);

  useEffect(() => {
    setMeasureIndex(numericColumns[0]?.index ?? null);
    setGroupIndex(categoryColumns[0]?.index ?? null);
  }, [selectedReportId, numericColumns, categoryColumns]);

  const activeMeasure = numericColumns.find(c => c.index === measureIndex) || numericColumns[0] || null;
  const activeGroup = categoryColumns.find(c => c.index === groupIndex) || categoryColumns[0] || null;

  const stats = useMemo(() => {
    if (!dataset) return null;
    const rowCount = dataset.rows.length;
    if (!activeMeasure) {
      return { rowCount, sum: null, avg: null, max: null, breakdown: [] };
    }
    let sum = 0;
    let count = 0;
    let max = null;
    const buckets = new Map();

    for (let i = 0; i < dataset.rows.length; i += 1) {
      const row = dataset.rows[i];
      const val = toNumeric(row?.[activeMeasure.index]);
      if (val === null) continue;
      sum += val;
      count += 1;
      if (max === null || val > max) max = val;

      const labelRaw = activeGroup ? row?.[activeGroup.index] : `Row ${i + 1}`;
      const label = labelRaw === null || labelRaw === undefined || labelRaw === '' ? 'Unspecified' : String(labelRaw);
      buckets.set(label, (buckets.get(label) || 0) + val);
    }

    const breakdown = Array.from(buckets.entries())
      .map(([label, total]) => ({ label, total }))
      .sort((a, b) => Math.abs(b.total) - Math.abs(a.total))
      .slice(0, 8);

    const peak = breakdown.reduce((acc, item) => Math.max(acc, Math.abs(item.total)), 0);

    return {
      rowCount,
      sum,
      avg: count > 0 ? sum / count : null,
      max,
      breakdown,
      peak,
    };
  }, [dataset, activeMeasure, activeGroup]);

  if (detail.status === 'loading' || detail.status === 'idle') {
    return (
      <div className="dash-panel dash-panel--loading" role="status" aria-live="polite">
        <RefreshCw size={16} className="spin-icon" aria-hidden="true" />
        <span>Loading live report metrics…</span>
      </div>
    );
  }

  if (detail.status !== 'ready' || !detail.report) {
    return (
      <div className="dash-panel">
        <p className="dash-muted">Select a published report to inspect live metrics and breakdown visuals.</p>
      </div>
    );
  }

  const report = detail.report;
  const rdlAsset = (report.assets || []).find(a => a.kind === 'rdl');

  return (
    <div className="dash-panel dash-live-card">
      <div className="dash-panel-head">
        <div>
          <span className="dash-kicker">{dataset ? dataset.sourceLabel : 'Published definition'}</span>
          <h2>{report.title}</h2>
          <p className="dash-muted">
            {report.scope_label} · Data as of <strong>{formatIsoDate(report.as_of)}</strong>
          </p>
        </div>
        <div className="dash-panel-actions">
          <Link className="button secondary" href={`/publications/${report.publication_id}`}>
            Open full report <ArrowUpRight size={14} aria-hidden="true" />
          </Link>
          {(report.assets || []).map(asset => (
            <a
              key={asset.asset_id}
              className="button primary-button"
              href={assetDownloadHref(report.publication_id, report.version_id, asset.asset_id)}
            >
              <Download size={14} aria-hidden="true" /> {asset.kind === 'excel' ? 'Excel' : 'RDL'}
            </a>
          ))}
        </div>
      </div>

      {dataset && stats ? (
        <>
          <dl className="dash-measure-kpis">
            <div>
              <dt>Rows in preview</dt>
              <dd>{formatNumber(stats.rowCount)}</dd>
            </div>
            <div>
              <dt>Columns</dt>
              <dd>{formatNumber(dataset.columns.length)}</dd>
            </div>
            {activeMeasure && (
              <>
                <div>
                  <dt>Total {activeMeasure.label}</dt>
                  <dd>{formatNumber(stats.sum)}</dd>
                </div>
                <div>
                  <dt>Average {activeMeasure.label}</dt>
                  <dd>{formatNumber(stats.avg)}</dd>
                </div>
              </>
            )}
          </dl>

          {activeMeasure && stats.breakdown.length > 0 ? (
            <div className="dash-visual-block">
              <div className="dash-visual-toolbar">
                <h3>
                  <BarChart3 size={15} aria-hidden="true" />
                  <span>{activeMeasure.label}{activeGroup ? ` by ${activeGroup.label}` : ''}</span>
                </h3>
                <div className="dash-visual-selectors">
                  {numericColumns.length > 1 && (
                    <label className="dash-inline-select">
                      <span>Measure</span>
                      <select value={activeMeasure.index} onChange={e => setMeasureIndex(Number(e.target.value))}>
                        {numericColumns.map(col => <option key={col.index} value={col.index}>{col.label}</option>)}
                      </select>
                    </label>
                  )}
                  {categoryColumns.length > 1 && (
                    <label className="dash-inline-select">
                      <span>Group</span>
                      <select value={activeGroup?.index ?? ''} onChange={e => setGroupIndex(Number(e.target.value))}>
                        {categoryColumns.map(col => <option key={col.index} value={col.index}>{col.label}</option>)}
                      </select>
                    </label>
                  )}
                </div>
              </div>

              <ul className="dash-bars" aria-label="Metric breakdown">
                {stats.breakdown.map(item => {
                  const pct = stats.peak > 0 ? Math.max(4, Math.round((Math.abs(item.total) / stats.peak) * 100)) : 0;
                  return (
                    <li key={item.label} className="dash-bar-row">
                      <div className="dash-bar-meta">
                        <span className="dash-bar-label" title={item.label}>{item.label}</span>
                        <strong className="dash-bar-value">{formatNumber(item.total)}</strong>
                      </div>
                      <div className="dash-bar-track" aria-hidden="true">
                        <span className="dash-bar-fill" style={{ '--bar-pct': `${pct}%` }} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <p className="dash-muted">
              This report contains text/date fields without numeric columns to aggregate. Open the full report to inspect and filter every row.
            </p>
          )}
        </>
      ) : (
        <div className="dash-rdl-summary">
          <FileCode2 size={20} aria-hidden="true" />
          <div>
            <strong>{rdlAsset ? `${rdlAsset.filename} (SSRS ${rdlAsset.definition?.schema_version || '2016'})` : 'Definition-only report'}</strong>
            <p className="dash-muted">
              This release does not include a companion table snapshot or Excel preview. Download the approved definition or include a companion snapshot when publishing from Devstream to visualize metrics here.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

export default function Dashboards({
  auth, hubUrl, onOpenAccount, onRefreshSession, onReauthenticate,
}) {
  const { session, status: authStatus, error: authError } = auth;
  const reportsState = useReports(session);
  const [selectedId, setSelectedId] = useState('');

  const reports = reportsState.reports;
  const stats = useMemo(() => {
    let excel = 0;
    let rdl = 0;
    let snapshot = 0;
    const sources = { devstream: 0, slipstream: 0, portal: 0 };
    let latestAsOf = '';

    for (const report of reports) {
      const formats = getReportFormats(report);
      if (formats.includes('excel')) excel += 1;
      if (formats.includes('rdl')) rdl += 1;
      if (formats.includes('snapshot')) snapshot += 1;
      const src = report.source_app || 'portal';
      if (src in sources) sources[src] += 1;
      if (report.as_of && report.as_of > latestAsOf) latestAsOf = report.as_of;
    }
    return { total: reports.length, excel, rdl, snapshot, sources, latestAsOf };
  }, [reports]);

  // Auto-select the newest tabular/Excel report (or first report) when available.
  const activeReportId = useMemo(() => {
    if (selectedId && reports.some(r => r.publication_id === selectedId)) return selectedId;
    const visualPreferred = reports.find(r => r.has_snapshot || (r.assets || []).some(a => a.kind === 'excel'));
    return (visualPreferred || reports[0])?.publication_id || '';
  }, [reports, selectedId]);

  return (
    <section className="dashboards-page" aria-labelledby="dashboards-heading">
      <header className="reports-hero">
        <div className="reports-hero-copy">
          <div className="reports-hero-eyebrow">
            <LayoutDashboard size={13} aria-hidden="true" />
            <span>{session ? `Executive overview · ${session.actor_id}` : 'Executive overview'}</span>
          </div>
          <h1 id="dashboards-heading" tabIndex="-1">Dashboards</h1>
          <p>
            {session
              ? 'Live metrics, visual breakdowns, and release freshness built directly from your private published reports.'
              : 'Sign in to inspect live visual dashboards from reports published to your account.'}
          </p>
        </div>
        {session && (
          <div className="reports-header-actions">
            {reportsState.status === 'ready' && (
              <button type="button" className="button secondary" onClick={reportsState.retry}>
                <RefreshCw size={15} aria-hidden="true" /> Refresh
              </button>
            )}
            <Link className="button secondary" href="/">
              <Layers size={15} aria-hidden="true" /> Browse Reports
            </Link>
            {session.can_publish && (
              <Link className="button primary-button" href="/publish-report">
                <FilePlus2 size={15} aria-hidden="true" /> Publish Excel / RDL
              </Link>
            )}
          </div>
        )}
      </header>

      {authStatus === 'checking' && (
        <div className="reports-state" role="status">
          <span className="icon-tile"><RefreshCw size={20} className="spin-icon" aria-hidden="true" /></span>
          <h2>Checking sign-in…</h2>
          <p>Verifying your Datastream session before loading dashboards.</p>
        </div>
      )}

      {authStatus === 'signed-out' && (
        <div className="reports-state">
          <span className="icon-tile"><Lock size={20} aria-hidden="true" /></span>
          <h2>Sign in to view Dashboards</h2>
          <p>Live dashboards summarize private Excel workbooks, RDL definitions, and table snapshots shared with your account.</p>
          <div className="reports-state-actions">
            <button type="button" className="button primary-button" onClick={onOpenAccount}>
              Open account sign-in
            </button>
          </div>
        </div>
      )}

      {(authStatus === 'disabled' || authStatus === 'unavailable') && (
        <div className={'reports-state' + (authStatus === 'unavailable' ? ' is-error' : '')} role={authStatus === 'unavailable' ? 'alert' : 'status'}>
          <span className={'icon-tile' + (authStatus === 'unavailable' ? ' danger' : '')}><CircleAlert size={20} aria-hidden="true" /></span>
          <h2>{authStatus === 'disabled' ? 'Test sign-in disabled' : 'Sign-in service unavailable'}</h2>
          <p>{authError || 'The local Datastream sign-in service could not be reached.'}</p>
          <div className="reports-state-actions">
            <button type="button" className="button secondary" onClick={onRefreshSession}>
              <RefreshCw size={15} aria-hidden="true" /> Retry
            </button>
          </div>
        </div>
      )}

      {session && reportsState.status === 'loading' && (
        <div className="reports-loading-panel" role="status" aria-live="polite">
          <div className="reports-loading-head">
            <RefreshCw size={16} className="spin-icon" aria-hidden="true" />
            <span>Loading dashboard data…</span>
          </div>
          <div className="reports-skeleton-list" aria-hidden="true">
            <div className="reports-skeleton-row" />
            <div className="reports-skeleton-row" />
          </div>
        </div>
      )}

      {session && reportsState.status === 'unauthorized' && (
        <div className="reports-state is-error" role="alert">
          <span className="icon-tile danger"><CircleAlert size={20} aria-hidden="true" /></span>
          <h2>Session expired</h2>
          <p>{reportsState.error}</p>
          <div className="reports-state-actions">
            <button type="button" className="button primary-button" onClick={onReauthenticate}>Sign in again</button>
            <button type="button" className="button secondary" onClick={reportsState.retry}>
              <RefreshCw size={15} aria-hidden="true" /> Retry
            </button>
          </div>
        </div>
      )}

      {session && reportsState.status === 'error' && (
        <div className="reports-state is-error" role="alert">
          <span className="icon-tile danger"><CircleAlert size={20} aria-hidden="true" /></span>
          <h2>Dashboards service unavailable</h2>
          <p>{reportsState.error}</p>
          <div className="reports-state-actions">
            <button type="button" className="button secondary" onClick={reportsState.retry}>
              <RefreshCw size={15} aria-hidden="true" /> Retry
            </button>
          </div>
        </div>
      )}

      {session && reportsState.status === 'ready' && (
        <>
          <div className="dash-kpi-grid" aria-label="Workspace overview metrics">
            <article className="dash-kpi-card kpi-all">
              <div className="dash-kpi-top">
                <span>Published reports</span>
                <span className="reports-kpi-icon all" aria-hidden="true"><Layers size={16} /></span>
              </div>
              <strong className="dash-kpi-num">{stats.total}</strong>
              <small>Active private releases</small>
            </article>
            <article className="dash-kpi-card kpi-excel">
              <div className="dash-kpi-top">
                <span>Excel workbooks</span>
                <span className="reports-kpi-icon excel" aria-hidden="true"><FileSpreadsheet size={16} /></span>
              </div>
              <strong className="dash-kpi-num">{stats.excel}</strong>
              <small>Interactive sheet previews</small>
            </article>
            <article className="dash-kpi-card kpi-rdl">
              <div className="dash-kpi-top">
                <span>RDL definitions</span>
                <span className="reports-kpi-icon rdl" aria-hidden="true"><FileCode2 size={16} /></span>
              </div>
              <strong className="dash-kpi-num">{stats.rdl}</strong>
              <small>SSRS 2016 packages</small>
            </article>
            <article className="dash-kpi-card kpi-snapshot">
              <div className="dash-kpi-top">
                <span>Latest data as of</span>
                <span className="reports-kpi-icon snapshot" aria-hidden="true"><CalendarDays size={16} /></span>
              </div>
              <strong className="dash-kpi-num dash-kpi-date">
                {stats.latestAsOf ? formatIsoDate(stats.latestAsOf) : '—'}
              </strong>
              <small>{stats.latestAsOf ? 'Most recent report freshness' : 'Awaiting first release'}</small>
            </article>
          </div>

          {stats.total === 0 ? (
            <section className="reports-empty-hub" aria-label="Empty dashboards workspace">
              <div className="reports-empty-lead">
                <span className="icon-tile reports-empty-badge"><TrendingUp size={20} aria-hidden="true" /></span>
                <div>
                  <h2>No live dashboard data yet</h2>
                  <p>
                    {session.can_publish
                      ? 'Publish a report from Devstream Data Hub, Devstream Analytics, or directly here to generate live KPI cards and visual breakdowns.'
                      : 'Once reports are published to your account, live KPI summaries and visual breakdowns will appear automatically here.'}
                  </p>
                </div>
              </div>

              <div className="reports-capabilities-grid">
                <article className="capability-card capability-excel">
                  <span className="report-icon excel" aria-hidden="true"><BarChart3 size={18} /></span>
                  <h3>Automatic KPI &amp; Measure Charts</h3>
                  <p>Select any published workbook or table snapshot to inspect live totals, averages, and grouped breakdowns with zero manual setup.</p>
                </article>
                <article className="capability-card capability-rdl">
                  <span className="report-icon rdl" aria-hidden="true"><ShieldCheck size={18} /></span>
                  <h3>Verified Data Provenance</h3>
                  <p>Every metric reflects exact approved bytes and timestamps from Devstream, Slipstream, or Portal uploads—never hardcoded fixtures.</p>
                </article>
                <article className="capability-card capability-snapshot">
                  <span className="report-icon snapshot" aria-hidden="true"><Table2 size={18} /></span>
                  <h3>Seamless Drill to Reports</h3>
                  <p>Jump straight from any visual summary into full paginated previews, sheet tabs, pinned links, and exact file downloads.</p>
                </article>
              </div>

              <div className="reports-empty-actions">
                {session.can_publish ? (
                  <>
                    <Link className="button primary-button" href="/publish-report">
                      <FilePlus2 size={15} aria-hidden="true" /> Publish Excel / RDL
                    </Link>
                    <Link className="button secondary" href="/publish">
                      <Upload size={15} aria-hidden="true" /> Publish a Slipstream CSV
                    </Link>
                    {hubUrl && (
                      <a className="button secondary" href={hubUrl}>
                        Open Datastream Hub <ArrowUpRight size={15} aria-hidden="true" />
                      </a>
                    )}
                  </>
                ) : (
                  <>
                    <Link className="button primary-button" href="/">
                      <Layers size={15} aria-hidden="true" /> Open Reports
                    </Link>
                    <button type="button" className="button secondary" onClick={reportsState.retry}>
                      <RefreshCw size={15} aria-hidden="true" /> Refresh
                    </button>
                  </>
                )}
              </div>
            </section>
          ) : (
            <div className="dash-main-grid">
              <div className="dash-primary-col">
                <div className="dash-selector-bar">
                  <label className="dash-selector-label" htmlFor="dash-report-picker">
                    Active dashboard source
                  </label>
                  <select
                    id="dash-report-picker"
                    className="dash-selector-select"
                    value={activeReportId}
                    onChange={event => setSelectedId(event.target.value)}
                  >
                    {reports.map(report => (
                      <option key={report.publication_id} value={report.publication_id}>
                        {report.title} ({SOURCE_LABELS[report.source_app] || report.source_app} · {report.as_of})
                      </option>
                    ))}
                  </select>
                </div>

                <LiveReportAnalyticsPanel session={session} selectedReportId={activeReportId} />
              </div>

              <aside className="dash-side-col" aria-label="Release activity and source mix">
                <div className="dash-panel">
                  <span className="dash-kicker">Source distribution</span>
                  <h2 className="dash-side-title">Reports by source app</h2>
                  <ul className="dash-source-list">
                    {Object.entries(stats.sources).map(([key, count]) => {
                      const pct = stats.total > 0 ? Math.round((count / stats.total) * 100) : 0;
                      return (
                        <li key={key} className="dash-source-item">
                          <div className="dash-bar-meta">
                            <span>{SOURCE_LABELS[key]}</span>
                            <strong>{count} ({pct}%)</strong>
                          </div>
                          <div className="dash-bar-track" aria-hidden="true">
                            <span className="dash-bar-fill" style={{ '--bar-pct': `${pct}%` }} />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>

                <div className="dash-panel">
                  <div className="dash-recent-head">
                    <div>
                      <span className="dash-kicker">Recent releases</span>
                      <h2 className="dash-side-title">Latest in Reports</h2>
                    </div>
                    <Link className="text-action" href="/">View all</Link>
                  </div>
                  <ul className="dash-recent-list">
                    {reports.slice(0, 5).map(report => (
                      <li key={report.publication_id} className="dash-recent-item">
                        <Link href={`/publications/${report.publication_id}`}>
                          <strong>{report.title}</strong>
                          <span>{SOURCE_LABELS[report.source_app] || report.source_app} · As of {formatIsoDate(report.as_of)}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              </aside>
            </div>
          )}
        </>
      )}
    </section>
  );
}
