import {
  Download, Eye, FileCode2, FileSpreadsheet, Info, Table2,
} from 'lucide-react';

export function assetDownloadHref(publicationId, versionId, assetId) {
  return `/api/publishing/v1/reports/${encodeURIComponent(publicationId)}/versions/${encodeURIComponent(versionId)}/assets/${encodeURIComponent(assetId)}`;
}

export function formatBytes(byteLength) {
  if (typeof byteLength !== 'number' || !Number.isFinite(byteLength) || byteLength < 0) return '—';
  if (byteLength < 1024) return `${byteLength} B`;
  if (byteLength < 1024 * 1024) return `${(byteLength / 1024).toFixed(1)} KB`;
  return `${(byteLength / (1024 * 1024)).toFixed(2)} MB`;
}

function summarizeWorkbook(asset) {
  const sheets = Array.isArray(asset?.workbook?.sheets) ? asset.workbook.sheets : [];
  const total = sheets.length;
  const previewable = sheets.filter(sheet => Array.isArray(sheet?.rows)).length;
  const unavailable = total - previewable;
  const clipped = sheets.filter(sheet => Boolean(sheet?.truncated)).length;
  return { total, previewable, unavailable, clipped };
}

function ExcelAssetCard({ asset, downloadHref, onSelectExcelPreview }) {
  const summary = summarizeWorkbook(asset);
  const sheetLabel = `${summary.total} ${summary.total === 1 ? 'worksheet' : 'worksheets'}`;
  const detailParts = [`${summary.previewable} previewable`];
  if (summary.unavailable > 0) detailParts.push(`${summary.unavailable} unavailable in preview`);
  if (summary.clipped > 0) detailParts.push(`${summary.clipped} clipped`);

  return (
    <li className="rd-asset-card rd-asset-excel">
      <div className="rd-asset-top">
        <div className="rd-asset-identity">
          <span className="report-icon excel" aria-hidden="true">
            <FileSpreadsheet size={19} />
          </span>
          <div className="rd-asset-heading">
            <span className="rd-asset-kicker">Excel workbook</span>
            <h3>{asset.filename}</h3>
            <p className="rd-asset-facts">
              <span>{formatBytes(asset.byte_length)}</span>
              <span aria-hidden="true">·</span>
              <span>{sheetLabel} ({detailParts.join(', ')})</span>
            </p>
          </div>
        </div>
        <div className="rd-asset-actions">
          {summary.previewable > 0 && onSelectExcelPreview && (
            <button
              type="button"
              className="button secondary rd-asset-preview-btn"
              onClick={onSelectExcelPreview}
            >
              <Eye size={15} aria-hidden="true" /> Inspect preview
            </button>
          )}
          <a className="button primary-button rd-download-link" href={downloadHref}>
            <Download size={15} aria-hidden="true" /> Download {asset.filename}
          </a>
        </div>
      </div>
      <dl className="rd-asset-meta">
        <div>
          <dt>Media type</dt>
          <dd>{asset.media_type}</dd>
        </div>
        <div>
          <dt>SHA-256</dt>
          <dd>
            <code className="rd-hash" title={asset.sha256}>{asset.sha256}</code>
          </dd>
        </div>
      </dl>
    </li>
  );
}

function RdlAssetCard({ asset, downloadHref, hasSnapshot }) {
  const schemaVersion = asset?.definition?.schema_version || 'Unknown';
  const parameters = Array.isArray(asset?.definition?.parameter_names)
    ? asset.definition.parameter_names
    : [];

  return (
    <li className="rd-asset-card rd-asset-rdl">
      <div className="rd-asset-top">
        <div className="rd-asset-identity">
          <span className="report-icon rdl" aria-hidden="true">
            <FileCode2 size={19} />
          </span>
          <div className="rd-asset-heading">
            <span className="rd-asset-kicker">RDL definition</span>
            <h3>{asset.filename}</h3>
            <p className="rd-asset-facts">
              <span>{formatBytes(asset.byte_length)}</span>
              <span aria-hidden="true">·</span>
              <span>SSRS {schemaVersion}</span>
              <span aria-hidden="true">·</span>
              <span>
                {parameters.length === 0
                  ? 'No parameters'
                  : `${parameters.length} ${parameters.length === 1 ? 'parameter' : 'parameters'}`}
              </span>
            </p>
          </div>
        </div>
        <div className="rd-asset-actions">
          <a className="button primary-button rd-download-link" href={downloadHref}>
            <Download size={15} aria-hidden="true" /> Download {asset.filename}
          </a>
        </div>
      </div>

      <div className="rd-rdl-body">
        <dl className="rd-asset-meta">
          <div>
            <dt>RDL schema</dt>
            <dd>SSRS {schemaVersion}</dd>
          </div>
          <div>
            <dt>Parameters</dt>
            <dd>
              {parameters.length > 0 ? (
                <ul className="rd-param-list" aria-label="RDL parameters">
                  {parameters.map(name => (
                    <li key={name}>
                      <code className="rd-param-token">{name}</code>
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="rd-muted-value">None declared</span>
              )}
            </dd>
          </div>
          <div>
            <dt>SHA-256</dt>
            <dd>
              <code className="rd-hash" title={asset.sha256}>{asset.sha256}</code>
            </dd>
          </div>
        </dl>

        <p className="rd-rdl-note">
          <Info size={15} aria-hidden="true" />
          <span>
            Publishing Portal serves this approved RDL definition file for download. Open the
            downloaded file in a compatible Reporting Services tool to run queries and render the
            report layout.
            {hasSnapshot ? ' Use the approved table snapshot above to inspect companion data.' : ''}
          </span>
        </p>
      </div>
    </li>
  );
}

export default function ReportAssets({ report, onSelectExcelPreview }) {
  const assets = Array.isArray(report?.assets) ? report.assets : [];

  return (
    <section className="rd-section" aria-labelledby="rd-assets-heading">
      <div className="rd-section-head">
        <div>
          <h2 id="rd-assets-heading">Released files</h2>
          <p className="rd-section-subtitle">
            {assets.length > 0
              ? 'Downloads are pinned to this exact approved version and served directly by the Portal.'
              : 'Approved release package contents for this version.'}
          </p>
        </div>
        {assets.length > 0 && (
          <span className="rd-section-count">
            {assets.length} {assets.length === 1 ? 'file' : 'files'}
          </span>
        )}
      </div>

      {assets.length > 0 ? (
        <ul className="rd-assets-list" aria-label="Released files">
          {assets.map(asset => {
            const href = assetDownloadHref(report.publication_id, report.version_id, asset.asset_id);
            if (asset.kind === 'excel') {
              return (
                <ExcelAssetCard
                  key={asset.asset_id}
                  asset={asset}
                  downloadHref={href}
                  onSelectExcelPreview={onSelectExcelPreview}
                />
              );
            }
            if (asset.kind === 'rdl') {
              return (
                <RdlAssetCard
                  key={asset.asset_id}
                  asset={asset}
                  downloadHref={href}
                  hasSnapshot={Boolean(report.has_snapshot)}
                />
              );
            }
            return (
              <li key={asset.asset_id} className="rd-asset-card">
                <div className="rd-asset-top">
                  <div className="rd-asset-identity">
                    <span className="report-icon" aria-hidden="true">
                      <FileSpreadsheet size={19} />
                    </span>
                    <div className="rd-asset-heading">
                      <span className="rd-asset-kicker">Approved file</span>
                      <h3>{asset.filename}</h3>
                      <p className="rd-asset-facts">{formatBytes(asset.byte_length)}</p>
                    </div>
                  </div>
                  <div className="rd-asset-actions">
                    <a className="button primary-button rd-download-link" href={href}>
                      <Download size={15} aria-hidden="true" /> Download {asset.filename}
                    </a>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="rd-inline-notice">
          <Table2 size={17} aria-hidden="true" />
          <p>
            This release contains an approved table snapshot with no separate Excel workbook or RDL
            definition attachments.
          </p>
        </div>
      )}
    </section>
  );
}
