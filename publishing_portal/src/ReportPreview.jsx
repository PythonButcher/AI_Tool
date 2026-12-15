import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, ChevronLeft, ChevronRight,
  CircleAlert, EyeOff, FileCode2, FileSpreadsheet, Info, Search, Table2, X,
} from 'lucide-react';

const PAGE_SIZES = [25, 50, 100];
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

const TYPE_LABELS = {
  text: 'text',
  integer: 'int',
  decimal: 'dec',
  date: 'date',
  boolean: 'bool',
};

function columnLetter(index) {
  let value = index + 1;
  let letters = '';
  while (value > 0) {
    const remainder = (value - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    value = Math.floor((value - 1) / 26);
  }
  return letters;
}

function isEmptyCell(value) {
  return value === null || value === undefined;
}

function canUseFirstRowAsHeader(rows) {
  if (!Array.isArray(rows) || rows.length < 2) return false;
  const firstRow = rows[0];
  if (!Array.isArray(firstRow) || firstRow.length === 0) return false;
  let hasLabel = false;
  for (const cell of firstRow) {
    if (isEmptyCell(cell)) continue;
    if (typeof cell !== 'string') return false;
    if (cell.trim().length > 0) hasLabel = true;
  }
  if (!hasLabel) return false;
  return rows.slice(1).some(row => Array.isArray(row) && row.some(cell => !isEmptyCell(cell)));
}

function inferExcelColumnType(rows, columnIndex) {
  let seen = 0;
  let allNumbers = true;
  let allBooleans = true;
  let allDates = true;

  for (const row of rows) {
    const value = Array.isArray(row) ? row[columnIndex] : null;
    if (isEmptyCell(value)) continue;
    seen += 1;
    if (typeof value !== 'number' || !Number.isFinite(value)) allNumbers = false;
    if (typeof value !== 'boolean') allBooleans = false;
    if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value)) allDates = false;
    if (!allNumbers && !allBooleans && !allDates) return 'text';
  }

  if (seen === 0) return 'text';
  if (allNumbers) return 'number';
  if (allBooleans) return 'boolean';
  if (allDates) return 'date';
  return 'text';
}

function parseDecimalParts(raw) {
  const text = String(raw).trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return null;
  const intPart = match[2].replace(/^0+(?=\d)/, '');
  const fracPart = (match[3] || '').replace(/0+$/, '');
  const isZero = intPart === '0' && fracPart === '';
  return {
    sign: isZero ? 1 : (match[1] === '-' ? -1 : 1),
    intPart,
    fracPart,
  };
}

export function compareDecimalStrings(left, right) {
  const a = parseDecimalParts(left);
  const b = parseDecimalParts(right);
  if (!a || !b) return String(left).localeCompare(String(right), undefined, { sensitivity: 'base' });
  if (a.sign !== b.sign) return a.sign < b.sign ? -1 : 1;

  let mag = 0;
  if (a.intPart.length !== b.intPart.length) {
    mag = a.intPart.length < b.intPart.length ? -1 : 1;
  } else if (a.intPart !== b.intPart) {
    mag = a.intPart < b.intPart ? -1 : 1;
  } else {
    const maxLen = Math.max(a.fracPart.length, b.fracPart.length);
    const aFrac = a.fracPart.padEnd(maxLen, '0');
    const bFrac = b.fracPart.padEnd(maxLen, '0');
    if (aFrac !== bFrac) mag = aFrac < bFrac ? -1 : 1;
  }
  return mag * a.sign;
}

function compareTypedValues(a, b, type) {
  if (type === 'decimal') return compareDecimalStrings(a, b);
  if (type === 'integer' || type === 'number') {
    const diff = Number(a) - Number(b);
    return Number.isNaN(diff) ? String(a).localeCompare(String(b)) : diff;
  }
  if (type === 'boolean') return Number(Boolean(a)) - Number(Boolean(b));
  if (type === 'date') return String(a).localeCompare(String(b));
  return String(a).localeCompare(String(b), undefined, { sensitivity: 'base' });
}

function formatCellText(value) {
  if (isEmptyCell(value)) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
}

function isNumericType(type) {
  return type === 'integer' || type === 'decimal' || type === 'number';
}

export function buildPreviewSources(report) {
  const sources = [];
  if (report?.has_snapshot && report.snapshot && Array.isArray(report.snapshot.columns)) {
    sources.push({
      id: 'snapshot',
      kind: 'snapshot',
      label: 'Approved snapshot',
      rowCount: Array.isArray(report.snapshot.rows) ? report.snapshot.rows.length : 0,
      columnCount: report.snapshot.columns.length,
    });
  }
  const excelAsset = Array.isArray(report?.assets)
    ? report.assets.find(asset => asset?.kind === 'excel')
    : null;
  const sheets = Array.isArray(excelAsset?.workbook?.sheets) ? excelAsset.workbook.sheets : [];
  sheets.forEach((sheet, index) => {
    sources.push({
      id: `sheet:${index}`,
      kind: 'sheet',
      index,
      label: sheet?.name || `Sheet ${index + 1}`,
      sheet,
      excelAsset,
      available: Array.isArray(sheet?.rows),
      truncated: Boolean(sheet?.truncated),
    });
  });
  return sources;
}

function SortIcon({ direction }) {
  if (direction === 'asc') return <ArrowUp size={13} aria-hidden="true" />;
  if (direction === 'desc') return <ArrowDown size={13} aria-hidden="true" />;
  return <ArrowUpDown size={13} className="rd-sort-idle" aria-hidden="true" />;
}

export default function ReportPreview({ report, activeTab, onSelectTab }) {
  const sources = useMemo(() => buildPreviewSources(report), [report]);
  const resolvedSource = sources.find(source => source.id === activeTab) || sources[0] || null;
  const activeId = resolvedSource?.id || '';

  const [filterText, setFilterText] = useState('');
  const [filterColumn, setFilterColumn] = useState('all');
  const [sortState, setSortState] = useState({ column: null, direction: null });
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(PAGE_SIZES[0]);
  const [headerOverride, setHeaderOverride] = useState({});
  const tabRefs = useRef(new Map());

  useEffect(() => {
    setFilterText('');
    setFilterColumn('all');
    setSortState({ column: null, direction: null });
    setPage(0);
  }, [activeId, report?.publication_id, report?.version_id]);

  const sheetHeaderCandidate = resolvedSource?.kind === 'sheet' && resolvedSource.available
    ? canUseFirstRowAsHeader(resolvedSource.sheet.rows)
    : false;
  const useFirstRowHeader = resolvedSource?.kind === 'sheet'
    ? (headerOverride[activeId] ?? sheetHeaderCandidate)
    : false;

  const tableModel = useMemo(() => {
    if (!resolvedSource) return null;
    if (resolvedSource.kind === 'snapshot') {
      const columns = report.snapshot.columns.map((column, index) => ({
        id: column.id || `col-${index}`,
        index,
        label: column.label || column.id || `Column ${index + 1}`,
        type: column.type || 'text',
        showType: true,
      }));
      const rows = Array.isArray(report.snapshot.rows) ? report.snapshot.rows : [];
      return {
        columns,
        rows,
        isSnapshot: true,
        previewRowCount: rows.length,
        previewColCount: columns.length,
      };
    }

    if (!resolvedSource.available) return null;
    const rawRows = resolvedSource.sheet.rows || [];
    const maxCols = rawRows.reduce((max, row) => Math.max(max, Array.isArray(row) ? row.length : 0), 0);
    const colCount = maxCols;
    const headerRow = useFirstRowHeader && rawRows.length > 1 ? rawRows[0] : null;
    const dataRows = headerRow ? rawRows.slice(1) : rawRows;
    const columns = Array.from({ length: colCount }, (_, index) => {
      const candidateLabel = headerRow && typeof headerRow[index] === 'string' ? headerRow[index].trim() : '';
      return {
        id: `excel-col-${index}`,
        index,
        label: candidateLabel || (headerRow ? columnLetter(index) : `Column ${columnLetter(index)}`),
        type: inferExcelColumnType(dataRows, index),
        showType: false,
      };
    });

    return {
      columns,
      rows: dataRows,
      isSnapshot: false,
      previewRowCount: rawRows.length,
      previewColCount: colCount,
    };
  }, [resolvedSource, report?.snapshot, useFirstRowHeader]);

  const filteredAndSorted = useMemo(() => {
    if (!tableModel) return [];
    const term = filterText.trim().toLowerCase();
    const targetColIndex = filterColumn === 'all' ? null : Number(filterColumn);

    const indexed = [];
    for (let i = 0; i < tableModel.rows.length; i += 1) {
      const row = Array.isArray(tableModel.rows[i]) ? tableModel.rows[i] : [];
      if (term) {
        if (targetColIndex !== null && Number.isInteger(targetColIndex)) {
          const cellText = formatCellText(row[targetColIndex]).toLowerCase();
          if (!cellText.includes(term)) continue;
        } else {
          let matched = false;
          for (let col = 0; col < tableModel.columns.length; col += 1) {
            if (formatCellText(row[col]).toLowerCase().includes(term)) {
              matched = true;
              break;
            }
          }
          if (!matched) continue;
        }
      }
      indexed.push({ row, originalIndex: i });
    }

    if (sortState.column !== null && sortState.direction) {
      const colMeta = tableModel.columns[sortState.column];
      const colType = colMeta?.type || 'text';
      const factor = sortState.direction === 'asc' ? 1 : -1;
      indexed.sort((left, right) => {
        const a = left.row[sortState.column];
        const b = right.row[sortState.column];
        const aEmpty = isEmptyCell(a) || a === '';
        const bEmpty = isEmptyCell(b) || b === '';
        if (aEmpty && bEmpty) return left.originalIndex - right.originalIndex;
        if (aEmpty) return 1;
        if (bEmpty) return -1;
        const cmp = compareTypedValues(a, b, colType);
        if (cmp !== 0) return cmp * factor;
        return left.originalIndex - right.originalIndex;
      });
    }

    return indexed;
  }, [tableModel, filterText, filterColumn, sortState]);

  const totalSourceRows = tableModel?.rows.length || 0;
  const totalFiltered = filteredAndSorted.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
  const safePage = Math.min(page, totalPages - 1);
  const offset = safePage * pageSize;
  const visibleRows = filteredAndSorted.slice(offset, offset + pageSize);
  const hasFilterOrSort = Boolean(filterText.trim()) || filterColumn !== 'all' || sortState.column !== null;

  function toggleSort(columnIndex) {
    setPage(0);
    setSortState(current => {
      if (current.column !== columnIndex) return { column: columnIndex, direction: 'asc' };
      if (current.direction === 'asc') return { column: columnIndex, direction: 'desc' };
      return { column: null, direction: null };
    });
  }

  function resetTableControls() {
    setFilterText('');
    setFilterColumn('all');
    setSortState({ column: null, direction: null });
    setPage(0);
  }

  function handleTabKeyDown(event, index) {
    if (!sources.length) return;
    let nextIndex = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % sources.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + sources.length) % sources.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = sources.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const target = sources[nextIndex];
    onSelectTab(target.id);
    tabRefs.current.get(target.id)?.focus();
  }

  if (sources.length === 0) {
    const hasRdl = Array.isArray(report?.assets) && report.assets.some(asset => asset.kind === 'rdl');
    return (
      <section className="rd-section" aria-labelledby="rd-preview-heading">
        <div className="rd-section-head">
          <div>
            <h2 id="rd-preview-heading">Data preview</h2>
            <p className="rd-section-subtitle">Approved table snapshots and workbook sheet previews appear here.</p>
          </div>
        </div>
        <div className="rd-inline-notice">
          <FileCode2 size={17} aria-hidden="true" />
          <p>
            {hasRdl
              ? 'This release contains an RDL report definition without a companion table snapshot or Excel workbook. Inspect the schema and parameter metadata or download the definition in Released files below.'
              : 'No table snapshot or previewable workbook worksheet is attached to this release.'}
          </p>
        </div>
      </section>
    );
  }

  const isSnapshot = resolvedSource.kind === 'snapshot';
  const scopeLabel = isSnapshot ? 'approved snapshot' : 'available workbook preview';
  const showTabs = sources.length > 1;
  const activeSheet = resolvedSource.kind === 'sheet' ? resolvedSource.sheet : null;

  return (
    <section className="rd-section" aria-labelledby="rd-preview-heading">
      <div className="rd-section-head">
        <div>
          <h2 id="rd-preview-heading">Data preview</h2>
          <p className="rd-section-subtitle">
            {isSnapshot
              ? 'Approved table snapshot stored with this release.'
              : `Worksheet preview from ${resolvedSource.excelAsset?.filename || 'released workbook'}.`}
          </p>
        </div>
      </div>

      {showTabs && (
        <div className="rd-tabs" role="tablist" aria-label="Preview sources">
          {sources.map((source, index) => {
            const selected = source.id === activeId;
            return (
              <button
                key={source.id}
                ref={node => {
                  if (node) tabRefs.current.set(source.id, node);
                  else tabRefs.current.delete(source.id);
                }}
                type="button"
                role="tab"
                id={`rd-tab-${source.id}`}
                aria-selected={selected}
                aria-controls="rd-preview-panel"
                tabIndex={selected ? 0 : -1}
                className={
                  'rd-tab'
                  + (selected ? ' is-selected' : '')
                  + (source.kind === 'sheet' && !source.available ? ' is-unavailable' : '')
                }
                onClick={() => onSelectTab(source.id)}
                onKeyDown={event => handleTabKeyDown(event, index)}
              >
                {source.kind === 'snapshot' ? (
                  <Table2 size={14} aria-hidden="true" />
                ) : source.available ? (
                  <FileSpreadsheet size={14} aria-hidden="true" />
                ) : (
                  <EyeOff size={14} aria-hidden="true" />
                )}
                <span>{source.label}</span>
                {source.kind === 'snapshot' && (
                  <span className="rd-tab-meta">{source.rowCount}</span>
                )}
                {source.kind === 'sheet' && source.available && (
                  <span className="rd-tab-meta">
                    {source.truncated ? 'Clipped' : `${source.sheet.row_count ?? 0}`}
                  </span>
                )}
                {source.kind === 'sheet' && !source.available && (
                  <span className="rd-tab-meta">Unavailable</span>
                )}
              </button>
            );
          })}
        </div>
      )}

      <div
        id="rd-preview-panel"
        role={showTabs ? 'tabpanel' : undefined}
        aria-labelledby={showTabs ? `rd-tab-${activeId}` : undefined}
        className="rd-preview-card"
      >
        {resolvedSource.kind === 'sheet' && !resolvedSource.available ? (
          <div className="rd-unavailable-sheet" role="status">
            <span className="icon-tile" aria-hidden="true"><EyeOff size={20} /></span>
            <h3>Worksheet preview unavailable</h3>
            <p>
              Worksheet <strong>{activeSheet?.name}</strong> cannot be previewed in the Portal
              because it is hidden or falls outside the first four visible worksheets. Download{' '}
              <strong>{resolvedSource.excelAsset?.filename}</strong> from Released files below to
              inspect the complete workbook.
            </p>
          </div>
        ) : (
          <>
            {activeSheet?.truncated && (
              <div className="rd-clipped-banner" role="status">
                <CircleAlert size={16} aria-hidden="true" />
                <p>
                  <strong>Clipped workbook preview:</strong> showing the first{' '}
                  {tableModel.previewRowCount} of {activeSheet.row_count} rows and{' '}
                  {tableModel.previewColCount} of {activeSheet.column_count} columns in{' '}
                  <strong>{activeSheet.name}</strong>. Sorting and filtering apply only to this
                  available preview. Download <strong>{resolvedSource.excelAsset?.filename}</strong>{' '}
                  below for the complete worksheet.
                </p>
              </div>
            )}

            <div className="rd-scope-bar">
              <Info size={14} aria-hidden="true" />
              {isSnapshot ? (
                <span>
                  Controls below sort and filter all <strong>{totalSourceRows}</strong> rows in the{' '}
                  <strong>approved snapshot</strong> ({tableModel.columns.length}{' '}
                  {tableModel.columns.length === 1 ? 'column' : 'columns'}).
                </span>
              ) : (
                <span>
                  Controls below apply only to the <strong>available workbook preview</strong> for{' '}
                  <strong>{activeSheet?.name}</strong>
                  {activeSheet?.row_count != null && activeSheet?.column_count != null
                    ? ` (${activeSheet.row_count} × ${activeSheet.column_count} extent)`
                    : ''}
                  . Blank, formula, and error cells appear as — while the downloaded workbook
                  preserves original bytes.
                </span>
              )}
            </div>

            {tableModel.columns.length > 0 && tableModel.rows.length > 0 ? (
              <>
                <div className="rd-table-toolbar">
                  <label className="search-field rd-table-search">
                    <Search size={15} aria-hidden="true" />
                    <input
                      type="search"
                      aria-label={isSnapshot ? 'Filter approved snapshot rows' : 'Filter workbook preview rows'}
                      placeholder={`Filter ${scopeLabel}…`}
                      value={filterText}
                      onChange={event => {
                        setFilterText(event.target.value);
                        setPage(0);
                      }}
                    />
                    {filterText && (
                      <button
                        type="button"
                        className="search-clear"
                        aria-label="Clear row filter"
                        onClick={() => {
                          setFilterText('');
                          setPage(0);
                        }}
                      >
                        <X size={14} aria-hidden="true" />
                      </button>
                    )}
                  </label>

                  <div className="rd-table-controls">
                    <label className="filter-control">
                      <span className="filter-label">Column</span>
                      <span className="select-wrap">
                        <select
                          aria-label="Filter column"
                          value={filterColumn}
                          onChange={event => {
                            setFilterColumn(event.target.value);
                            setPage(0);
                          }}
                        >
                          <option value="all">All columns</option>
                          {tableModel.columns.map(column => (
                            <option key={column.id} value={String(column.index)}>
                              {column.label}
                            </option>
                          ))}
                        </select>
                        <ChevronDown size={14} aria-hidden="true" />
                      </span>
                    </label>

                    <label className="filter-control">
                      <span className="filter-label">Rows / page</span>
                      <span className="select-wrap">
                        <select
                          aria-label="Rows per page"
                          value={String(pageSize)}
                          onChange={event => {
                            setPageSize(Number(event.target.value));
                            setPage(0);
                          }}
                        >
                          {PAGE_SIZES.map(size => (
                            <option key={size} value={String(size)}>{size}</option>
                          ))}
                        </select>
                        <ChevronDown size={14} aria-hidden="true" />
                      </span>
                    </label>

                    {!isSnapshot && (activeSheet?.rows?.length || 0) > 1 && (
                      <label className="rd-header-toggle">
                        <input
                          type="checkbox"
                          checked={useFirstRowHeader}
                          onChange={event => {
                            const checked = event.target.checked;
                            setHeaderOverride(current => ({ ...current, [activeId]: checked }));
                            setSortState({ column: null, direction: null });
                            setFilterColumn('all');
                            setPage(0);
                          }}
                        />
                        <span>First row headers</span>
                      </label>
                    )}

                    {hasFilterOrSort && (
                      <button type="button" className="text-action rd-reset-btn" onClick={resetTableControls}>
                        <X size={14} aria-hidden="true" /> Reset
                      </button>
                    )}
                  </div>
                </div>

                {visibleRows.length > 0 ? (
                  <div
                    className="rd-table-wrap"
                    tabIndex={0}
                    role="region"
                    aria-label={isSnapshot ? 'Approved snapshot table' : `${activeSheet?.name || 'Worksheet'} preview table`}
                  >
                    <table className="rd-table">
                      <thead>
                        <tr>
                          {tableModel.columns.map(column => {
                            const sorted = sortState.column === column.index ? sortState.direction : null;
                            const ariaSort = sorted === 'asc'
                              ? 'ascending'
                              : sorted === 'desc'
                                ? 'descending'
                                : 'none';
                            return (
                              <th
                                key={column.id}
                                scope="col"
                                aria-sort={ariaSort}
                                className={isNumericType(column.type) ? 'is-numeric' : undefined}
                              >
                                <button
                                  type="button"
                                  className={'rd-sort-btn' + (sorted ? ' is-sorted' : '')}
                                  onClick={() => toggleSort(column.index)}
                                >
                                  <span>{column.label}</span>
                                  {column.showType && TYPE_LABELS[column.type] && (
                                    <span className="rd-col-type">{TYPE_LABELS[column.type]}</span>
                                  )}
                                  <SortIcon direction={sorted} />
                                </button>
                              </th>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody>
                        {visibleRows.map(({ row, originalIndex }) => (
                          <tr key={originalIndex}>
                            {tableModel.columns.map(column => {
                              const value = Array.isArray(row) ? row[column.index] : null;
                              const empty = isEmptyCell(value);
                              const classes = [
                                isNumericType(column.type) ? 'is-numeric' : '',
                                column.type === 'date' ? 'is-date' : '',
                                column.type === 'boolean' ? 'is-boolean' : '',
                                empty ? 'is-null' : '',
                              ].filter(Boolean).join(' ');
                              return (
                                <td key={column.id} className={classes || undefined}>
                                  {empty ? (
                                    <span className="rd-null" title="Empty value">—</span>
                                  ) : (
                                    formatCellText(value)
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="rd-empty-table" role="status">
                    <p>No rows in the {scopeLabel} match the current filter.</p>
                    <button type="button" className="button secondary" onClick={resetTableControls}>
                      <X size={14} aria-hidden="true" /> Clear filter
                    </button>
                  </div>
                )}

                <div className="rd-table-footer">
                  <p className="rd-row-summary" role="status">
                    {totalFiltered > 0
                      ? `Showing ${offset + 1}–${Math.min(offset + pageSize, totalFiltered)} of ${totalFiltered} ${totalFiltered === 1 ? 'row' : 'rows'}`
                      : '0 matching rows'}
                    {totalFiltered !== totalSourceRows ? ` (filtered from ${totalSourceRows})` : ''}
                    {` in ${scopeLabel}`}
                  </p>
                  {totalPages > 1 && (
                    <div className="rd-pager" aria-label="Table pagination">
                      <button
                        type="button"
                        className="button secondary rd-page-btn"
                        disabled={safePage === 0}
                        onClick={() => setPage(current => Math.max(0, current - 1))}
                      >
                        <ChevronLeft size={15} aria-hidden="true" /> Previous page
                      </button>
                      <span className="rd-page-indicator">
                        Page {safePage + 1} of {totalPages}
                      </span>
                      <button
                        type="button"
                        className="button secondary rd-page-btn"
                        disabled={safePage + 1 >= totalPages}
                        onClick={() => setPage(current => Math.min(totalPages - 1, current + 1))}
                      >
                        Next page <ChevronRight size={15} aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="rd-empty-table" role="status">
                <p>
                  {isSnapshot
                    ? 'This approved snapshot contains no data rows.'
                    : `Worksheet “${activeSheet?.name}” contains no stored cells in the preview.`}
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
