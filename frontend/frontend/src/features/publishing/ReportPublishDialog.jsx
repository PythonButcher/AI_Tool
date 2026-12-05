import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  FaArrowDown,
  FaArrowUp,
  FaCheck,
  FaCheckCircle,
  FaCopy,
  FaExclamationTriangle,
  FaExternalLinkAlt,
  FaFileCode,
  FaFileExcel,
  FaFilter,
  FaPlus,
  FaRedo,
  FaShieldAlt,
  FaTable,
  FaTimes,
  FaTrash,
} from 'react-icons/fa';
import { useDatastreamAccount } from '../../components/layout/DatastreamAccount';
import {
  COLUMN_TYPE_OPTIONS,
  FILTER_OPERATOR_OPTIONS,
  FIXED_RECIPIENT,
  MAX_COLUMNS,
  RDL_MAX_BYTES,
  buildDataHubFilters,
  fetchDatasetFields,
  fetchReviewRows,
  formatByteLength,
  formatExpiryTime,
  inferAnalyticsColumns,
  releaseDevstreamReport,
  reviewDevstreamReport,
  todayIsoDate,
} from './reportPublishClient';
import './ReportPublishDialog.css';

const PAGE_SIZE = 100;

const RE_REVIEW_CODES = new Set([
  'selection_changed',
  'review_not_found',
  'version_conflict',
  'report_review_changed',
]);

function formatPreviewCell(value) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
}

function summarizeFilterCount(filters) {
  if (!filters) return 0;
  if (Array.isArray(filters)) {
    return filters.reduce((acc, item) => acc + (item && typeof item === 'object' && 'rules' in item ? summarizeFilterCount(item.rules) : 1), 0);
  }
  if (typeof filters === 'object' && Array.isArray(filters.rules)) {
    return summarizeFilterCount(filters.rules);
  }
  return 1;
}

function sourceIdentityKey(sourceRequest) {
  if (!sourceRequest) return '';
  if (sourceRequest.kind === 'datahub') {
    return `datahub:${sourceRequest.datasetId}:${sourceRequest.revision ?? ''}`;
  }
  return `analytics:${sourceRequest.result?.result_fingerprint ?? 'none'}:${sourceRequest.title ?? ''}:${sourceRequest.staleReason ?? ''}`;
}

export default function ReportPublishDialog({ open, onClose, sourceRequest }) {
  const account = useDatastreamAccount();
  const titleId = useId();
  const session = account?.session || null;
  const sessionKey = session ? `${session.tenant_id}:${session.actor_id}:${session.csrf_token}` : '';
  const canPublish = Boolean(
    account?.status === 'ready'
    && session?.can_publish
    && session.actor_id === 'dev',
  );
  const srcKey = sourceIdentityKey(sourceRequest);

  // Source fields (Data Hub)
  const [fieldsStatus, setFieldsStatus] = useState('idle');
  const [fieldsError, setFieldsError] = useState('');
  const [fieldsReloadTick, setFieldsReloadTick] = useState(0);

  // Draft form state
  const [title, setTitle] = useState('');
  const [scopeLabel, setScopeLabel] = useState('');
  const [asOf, setAsOf] = useState(() => todayIsoDate());
  const [format, setFormat] = useState('excel');
  const [includeSnapshot, setIncludeSnapshot] = useState(false);
  const [rdlFile, setRdlFile] = useState(null);
  const [columns, setColumns] = useState([]);
  const [filters, setFilters] = useState([]);
  const [formError, setFormError] = useState('');

  // Server review state (always invalidated on any draft edit)
  const [reviewPending, setReviewPending] = useState(false);
  const [review, setReview] = useState(null);
  const [previewPage, setPreviewPage] = useState(null);
  const [rowsLoading, setRowsLoading] = useState(false);
  const [rowsError, setRowsError] = useState('');

  // Release state
  const [confirmSnapshot, setConfirmSnapshot] = useState(false);
  const [releasePending, setReleasePending] = useState(false);
  const [releaseError, setReleaseError] = useState('');
  const [releaseNeedsReReview, setReleaseNeedsReReview] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const [copiedUrl, setCopiedUrl] = useState('');

  // Concurrency and lifecycle refs
  const openRef = useRef(open);
  openRef.current = open;
  const sessionKeyRef = useRef(sessionKey);
  sessionKeyRef.current = sessionKey;
  const srcKeyRef = useRef(srcKey);
  srcKeyRef.current = srcKey;
  const sourceRequestRef = useRef(sourceRequest);
  sourceRequestRef.current = sourceRequest;

  const dialogRef = useRef(null);
  const closeButtonRef = useRef(null);
  const filterIdRef = useRef(1);
  const requestSeqRef = useRef(0);
  const reviewEpochRef = useRef(0);
  const releaseInFlightRef = useRef(false);
  const copyTimerRef = useRef(null);
  const controllersRef = useRef({
    fields: null,
    review: null,
    rows: null,
    release: null,
  });

  const abortAll = useCallback(() => {
    const controllers = controllersRef.current;
    Object.keys(controllers).forEach(key => {
      if (controllers[key]) {
        controllers[key].abort();
        controllers[key] = null;
      }
    });
    releaseInFlightRef.current = false;
  }, []);

  const clearReviewAndRelease = useCallback(() => {
    reviewEpochRef.current += 1;
    if (controllersRef.current.review) {
      controllersRef.current.review.abort();
      controllersRef.current.review = null;
    }
    if (controllersRef.current.rows) {
      controllersRef.current.rows.abort();
      controllersRef.current.rows = null;
    }
    if (controllersRef.current.release) {
      controllersRef.current.release.abort();
      controllersRef.current.release = null;
    }
    releaseInFlightRef.current = false;
    setReviewPending(false);
    setReview(null);
    setPreviewPage(null);
    setRowsLoading(false);
    setRowsError('');
    setConfirmSnapshot(false);
    setReleasePending(false);
    setReleaseError('');
    setReleaseNeedsReReview(false);
    setReceipt(null);
  }, []);

  const resetAllPrivateState = useCallback(() => {
    requestSeqRef.current += 1;
    abortAll();
    setFieldsStatus('idle');
    setFieldsError('');
    setFormError('');
    setRdlFile(null);
    setReviewPending(false);
    setReview(null);
    setPreviewPage(null);
    setRowsLoading(false);
    setRowsError('');
    setConfirmSnapshot(false);
    setReleasePending(false);
    setReleaseError('');
    setReleaseNeedsReReview(false);
    setReceipt(null);
    setCopiedUrl('');
  }, [abortAll]);

  // Drop private state and cancel in-flight requests on close, unmount, or session change.
  useEffect(() => {
    if (!open) {
      resetAllPrivateState();
    }
  }, [open, resetAllPrivateState]);

  useEffect(() => {
    resetAllPrivateState();
  }, [sessionKey, resetAllPrivateState]);

  useEffect(() => () => {
    abortAll();
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
  }, [abortAll]);

  // Initialize draft state whenever the dialog opens or the source selection changes.
  useEffect(() => {
    const activeSource = sourceRequestRef.current;
    if (!open || !activeSource) return undefined;

    requestSeqRef.current += 1;
    const mySeq = requestSeqRef.current;
    const mySession = sessionKey;
    const mySrcKey = srcKey;

    abortAll();
    setFormError('');
    setFieldsError('');
    setFormat('excel');
    setIncludeSnapshot(false);
    setRdlFile(null);
    setFilters([]);
    setAsOf(todayIsoDate());
    setReviewPending(false);
    setReview(null);
    setPreviewPage(null);
    setRowsLoading(false);
    setRowsError('');
    setConfirmSnapshot(false);
    setReleasePending(false);
    setReleaseError('');
    setReleaseNeedsReReview(false);
    setReceipt(null);
    setCopiedUrl('');

    if (activeSource.kind === 'analytics') {
      const baseTitle = (activeSource.title || 'Analytics report').trim().slice(0, 160);
      setTitle(baseTitle || 'Analytics report');
      const total = activeSource.result?.total_result_rows;
      const shown = Array.isArray(activeSource.result?.rows) ? activeSource.result.rows.length : 0;
      const scopeDefault = activeSource.result?.truncated && Number.isFinite(total)
        ? `Selected Analytics page (${shown} of ${total} rows)`
        : 'Selected Analytics result';
      setScopeLabel(scopeDefault);
      setColumns(
        activeSource.staleReason
          ? []
          : inferAnalyticsColumns(activeSource.result, activeSource.metadataFields),
      );
      setFieldsStatus('ready');
      return undefined;
    }

    // Data Hub source: load server-suggested fields
    const defaultTitle = (activeSource.datasetName || activeSource.datasetId || 'Dataset report').trim().slice(0, 160);
    setTitle(defaultTitle);
    setScopeLabel('Selected Devstream dataset');
    setColumns([]);

    if (!canPublish) {
      setFieldsStatus('idle');
      return undefined;
    }

    const controllers = controllersRef.current;
    const controller = new AbortController();
    controllers.fields = controller;
    setFieldsStatus('loading');

    fetchDatasetFields(activeSource.datasetId, { signal: controller.signal })
      .then(data => {
        if (
          controller.signal.aborted
          || !openRef.current
          || requestSeqRef.current !== mySeq
          || sessionKeyRef.current !== mySession
          || srcKeyRef.current !== mySrcKey
        ) {
          return;
        }
        controllers.fields = null;
        setTitle(prev => (prev.trim() ? prev : data.title.slice(0, 160)));
        setColumns(
          data.fields.map((field, index) => ({
            field: field.name,
            id: `column-${index + 1}`,
            label: field.name,
            type: field.type,
            selected: index < MAX_COLUMNS,
          })),
        );
        setFieldsStatus('ready');
      })
      .catch(error => {
        if (
          error?.name === 'AbortError'
          || controller.signal.aborted
          || !openRef.current
          || requestSeqRef.current !== mySeq
          || sessionKeyRef.current !== mySession
          || srcKeyRef.current !== mySrcKey
        ) {
          return;
        }
        controllers.fields = null;
        setFieldsError(error?.message || 'Could not load dataset columns.');
        setFieldsStatus('error');
      });

    return () => {
      controller.abort();
      if (controllers.fields === controller) {
        controllers.fields = null;
      }
    };
  }, [open, srcKey, sessionKey, canPublish, fieldsReloadTick, abortAll]);

  // Focus management and Escape key handling.
  useEffect(() => {
    if (!open) return undefined;
    const previousFocus = document.activeElement;
    const focusTimer = window.requestAnimationFrame(() => {
      closeButtonRef.current?.focus({ preventScroll: true });
    });
    const onKeyDown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose?.();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.cancelAnimationFrame(focusTimer);
      document.removeEventListener('keydown', onKeyDown);
      if (previousFocus && typeof previousFocus.focus === 'function' && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true });
      }
    };
  }, [open, onClose]);

  const selectedColumns = useMemo(() => columns.filter(col => col.selected), [columns]);
  const fieldTypeMap = useMemo(() => new Map(columns.map(col => [col.field, col.type])), [columns]);

  const analyticsBlockingReason = useMemo(() => {
    if (sourceRequest?.kind !== 'analytics') return '';
    if (sourceRequest.staleReason) return sourceRequest.staleReason;
    if (!sourceRequest.result || !sourceRequest.executedConfig || !sourceRequest.executedQuery) {
      return 'Run the analysis before publishing its result.';
    }
    if (!sourceRequest.result.result_fingerprint) {
      return 'This saved result predates verifiable report fingerprints. Run the analysis again to publish it.';
    }
    if (!Array.isArray(sourceRequest.result.columns) || sourceRequest.result.columns.length === 0) {
      return 'The selected Analytics result has no publishable columns.';
    }
    return '';
  }, [sourceRequest]);

  const mutateDraft = useCallback(updater => {
    clearReviewAndRelease();
    setFormError('');
    updater();
  }, [clearReviewAndRelease]);

  const handleToggleColumn = index => {
    mutateDraft(() => {
      setColumns(prev => prev.map((col, i) => (i === index ? { ...col, selected: !col.selected } : col)));
    });
  };

  const handleMoveColumn = (index, delta) => {
    const target = index + delta;
    if (target < 0 || target >= columns.length) return;
    mutateDraft(() => {
      setColumns(prev => {
        const next = [...prev];
        const [moved] = next.splice(index, 1);
        next.splice(target, 0, moved);
        return next;
      });
    });
  };

  const handleColumnLabelChange = (index, nextLabel) => {
    mutateDraft(() => {
      setColumns(prev => prev.map((col, i) => (i === index ? { ...col, label: nextLabel } : col)));
    });
  };

  const handleColumnTypeChange = (index, nextType) => {
    mutateDraft(() => {
      setColumns(prev => prev.map((col, i) => (i === index ? { ...col, type: nextType } : col)));
    });
  };

  const handleSelectAllColumns = selectAll => {
    mutateDraft(() => {
      setColumns(prev => prev.map((col, index) => ({ ...col, selected: selectAll && index < MAX_COLUMNS })));
    });
  };

  const handleAddFilter = () => {
    const firstField = columns[0]?.field || '';
    if (!firstField) return;
    mutateDraft(() => {
      const nextId = filterIdRef.current++;
      setFilters(prev => [...prev, { id: nextId, field: firstField, operator: 'eq', value: '' }]);
    });
  };

  const handleUpdateFilter = (filterId, patch) => {
    mutateDraft(() => {
      setFilters(prev => prev.map(item => (item.id === filterId ? { ...item, ...patch } : item)));
    });
  };

  const handleRemoveFilter = filterId => {
    mutateDraft(() => {
      setFilters(prev => prev.filter(item => item.id !== filterId));
    });
  };

  const handleRdlChange = event => {
    const file = event.target.files?.[0] || null;
    mutateDraft(() => {
      setRdlFile(file);
    });
  };

  const handleFormatChange = nextFormat => {
    if (nextFormat === format) return;
    mutateDraft(() => {
      setFormat(nextFormat);
      if (nextFormat !== 'rdl') {
        setIncludeSnapshot(false);
        setRdlFile(null);
      }
    });
  };

  const handleReviewSubmit = async event => {
    if (event) event.preventDefault();
    if (!openRef.current || !canPublish || !session || !sourceRequest || reviewPending || releasePending) return;
    if (analyticsBlockingReason) {
      setFormError(analyticsBlockingReason);
      return;
    }

    const trimmedTitle = title.trim();
    const trimmedScope = scopeLabel.trim();
    if (!trimmedTitle || trimmedTitle.length > 160) {
      setFormError('Enter a report title of up to 160 characters.');
      return;
    }
    if (!trimmedScope || trimmedScope.length > 160) {
      setFormError('Enter a scope description of up to 160 characters.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
      setFormError('Choose a valid data as-of date in YYYY-MM-DD format.');
      return;
    }
    if (selectedColumns.length === 0 || selectedColumns.length > MAX_COLUMNS) {
      setFormError(`Select between 1 and ${MAX_COLUMNS} columns to include.`);
      return;
    }
    const projectedColumns = selectedColumns.map((col, idx) => ({
      field: col.field,
      id: `column-${idx + 1}`,
      label: col.label.trim() || col.field,
      type: col.type,
    }));

    if (format === 'rdl') {
      if (!rdlFile) {
        setFormError('Choose an SSRS 2016 .rdl file to publish.');
        return;
      }
      if (rdlFile.size === 0 || rdlFile.size > RDL_MAX_BYTES) {
        setFormError('Choose a nonempty .rdl file up to 1 MiB.');
        return;
      }
    }

    let sourcePayload;
    if (sourceRequest.kind === 'datahub') {
      try {
        const structuredFilters = buildDataHubFilters(filters, fieldTypeMap);
        sourcePayload = {
          kind: 'datahub',
          dataset_id: sourceRequest.datasetId,
          filters: structuredFilters,
        };
      } catch (validationError) {
        setFormError(validationError.message);
        return;
      }
    } else {
      const execSource = sourceRequest.executedConfig.source;
      sourcePayload = {
        kind: 'analytics',
        result_fingerprint: sourceRequest.result.result_fingerprint,
        source: execSource,
        query: sourceRequest.executedQuery,
        ...(execSource?.kind === 'inline'
          ? {
            dataset: sourceRequest.inlineDataset,
            ...(sourceRequest.inlineSemanticModel ? { semantic_model: sourceRequest.inlineSemanticModel } : {}),
          }
          : {}),
      };
    }

    const command = {
      source: sourcePayload,
      title: trimmedTitle,
      scope_label: trimmedScope,
      as_of: asOf,
      columns: projectedColumns,
      format,
      include_snapshot: format === 'rdl' ? Boolean(includeSnapshot) : false,
      view_actor_ids: [FIXED_RECIPIENT],
    };

    clearReviewAndRelease();
    setFormError('');

    const mySeq = requestSeqRef.current;
    const myEpoch = ++reviewEpochRef.current;
    const mySession = sessionKey;
    const mySrcKey = srcKey;
    const controller = new AbortController();
    controllersRef.current.review = controller;
    setReviewPending(true);

    try {
      const reviewed = await reviewDevstreamReport({
        command,
        rdlFile: format === 'rdl' ? rdlFile : null,
        csrfToken: session.csrf_token,
        signal: controller.signal,
      });
      if (
        controller.signal.aborted
        || !openRef.current
        || requestSeqRef.current !== mySeq
        || reviewEpochRef.current !== myEpoch
        || sessionKeyRef.current !== mySession
        || srcKeyRef.current !== mySrcKey
      ) {
        return;
      }
      controllersRef.current.review = null;
      setReview(reviewed);
      setPreviewPage(reviewed.preview || { offset: 0, rows: [], row_count: 0, next_offset: null });
      setReviewPending(false);
    } catch (error) {
      if (
        error?.name === 'AbortError'
        || controller.signal.aborted
        || !openRef.current
        || requestSeqRef.current !== mySeq
        || reviewEpochRef.current !== myEpoch
        || sessionKeyRef.current !== mySession
        || srcKeyRef.current !== mySrcKey
      ) {
        return;
      }
      controllersRef.current.review = null;
      setFormError(error?.message || 'Could not prepare the report review.');
      setReviewPending(false);
    }
  };

  const handleLoadRowsPage = async nextOffset => {
    if (!review || rowsLoading || nextOffset < 0) return;
    if (controllersRef.current.rows) {
      controllersRef.current.rows.abort();
    }
    const controller = new AbortController();
    controllersRef.current.rows = controller;
    const mySeq = requestSeqRef.current;
    const myEpoch = reviewEpochRef.current;
    const mySession = sessionKey;
    const targetReviewId = review.review_id;

    setRowsLoading(true);
    setRowsError('');

    try {
      const page = await fetchReviewRows(targetReviewId, nextOffset, { signal: controller.signal });
      if (
        controller.signal.aborted
        || !openRef.current
        || requestSeqRef.current !== mySeq
        || reviewEpochRef.current !== myEpoch
        || sessionKeyRef.current !== mySession
      ) {
        return;
      }
      controllersRef.current.rows = null;
      setPreviewPage(page);
      setRowsLoading(false);
    } catch (error) {
      if (
        error?.name === 'AbortError'
        || controller.signal.aborted
        || !openRef.current
        || requestSeqRef.current !== mySeq
        || reviewEpochRef.current !== myEpoch
        || sessionKeyRef.current !== mySession
      ) {
        return;
      }
      controllersRef.current.rows = null;
      setRowsError(error?.message || 'Could not load that page of reviewed rows.');
      setRowsLoading(false);
    }
  };

  const handleRelease = async () => {
    if (!openRef.current || !canPublish || !session || !review) return;
    if (releaseInFlightRef.current || releasePending || reviewPending || releaseNeedsReReview || receipt) return;
    if (review.include_snapshot && !confirmSnapshot) {
      setReleaseError('Confirm the displayed companion data snapshot before releasing.');
      return;
    }

    releaseInFlightRef.current = true;
    setReleasePending(true);
    setReleaseError('');

    const mySeq = requestSeqRef.current;
    const myEpoch = reviewEpochRef.current;
    const mySession = sessionKey;
    const targetReviewId = review.review_id;
    const snapshotConfirmed = Boolean(review.include_snapshot && confirmSnapshot);
    const controller = new AbortController();
    controllersRef.current.release = controller;

    try {
      const confirmed = await releaseDevstreamReport({
        reviewId: targetReviewId,
        confirmSnapshot: snapshotConfirmed,
        csrfToken: session.csrf_token,
        signal: controller.signal,
      });
      if (
        controller.signal.aborted
        || !openRef.current
        || requestSeqRef.current !== mySeq
        || reviewEpochRef.current !== myEpoch
        || sessionKeyRef.current !== mySession
      ) {
        return;
      }
      controllersRef.current.release = null;
      releaseInFlightRef.current = false;
      setReleasePending(false);
      setReceipt(confirmed);
    } catch (error) {
      if (
        error?.name === 'AbortError'
        || controller.signal.aborted
        || !openRef.current
        || requestSeqRef.current !== mySeq
        || reviewEpochRef.current !== myEpoch
        || sessionKeyRef.current !== mySession
      ) {
        return;
      }
      controllersRef.current.release = null;
      releaseInFlightRef.current = false;
      setReleasePending(false);
      setReleaseError(error?.message || 'The Publishing Portal did not confirm the release. Retry when available.');
      if (RE_REVIEW_CODES.has(error?.code)) {
        setReleaseNeedsReReview(true);
      }
    }
  };

  const handleCopyUrl = async (kind, url) => {
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        setCopiedUrl(kind);
        copyTimerRef.current = window.setTimeout(() => setCopiedUrl(''), 2500);
      }
    } catch {
      // Clipboard may be unavailable in restricted contexts; clickable links remain visible.
    }
  };

  if (!open || !sourceRequest) return null;

  const isDataHub = sourceRequest.kind === 'datahub';
  const isAnalytics = sourceRequest.kind === 'analytics';
  const analyticsResult = isAnalytics ? sourceRequest.result : null;
  const analyticsRowCount = Array.isArray(analyticsResult?.rows) ? analyticsResult.rows.length : 0;
  const analyticsOffset = Number.isFinite(analyticsResult?.offset) ? analyticsResult.offset : 0;
  const analyticsTotal = Number.isFinite(analyticsResult?.total_result_rows)
    ? analyticsResult.total_result_rows
    : analyticsRowCount;
  const analyticsFilterCount = summarizeFilterCount(analyticsResult?.filters);
  const canRequestReview = canPublish
    && !analyticsBlockingReason
    && fieldsStatus === 'ready'
    && !reviewPending
    && !releasePending;
  const canRelease = Boolean(review)
    && !reviewPending
    && !releasePending
    && !releaseNeedsReReview
    && !receipt
    && (!review.include_snapshot || confirmSnapshot);

  const previewRowCount = previewPage?.row_count ?? 0;
  const previewStart = previewRowCount > 0 ? (previewPage?.offset ?? 0) + 1 : 0;
  const previewEnd = previewRowCount > 0
    ? (previewPage?.offset ?? 0) + (previewPage?.rows?.length ?? 0)
    : 0;

  return (
    <div
      className="rpd-backdrop"
      role="presentation"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      <div
        ref={dialogRef}
        className="rpd-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header className="rpd-header">
          <div className="rpd-header-copy">
            <span className="rpd-eyebrow">
              <FaShieldAlt aria-hidden="true" />
              <span>Private Publishing Portal</span>
            </span>
            <h2 id={titleId}>Publish report to Portal</h2>
            <p className="rpd-subtitle">
              {isDataHub
                ? `Saved dataset: ${sourceRequest.datasetName || sourceRequest.datasetId}`
                : `Analytics result: ${sourceRequest.title || 'Current analysis'}`}
            </p>
          </div>
          <div className="rpd-header-right">
            <span className="rpd-recipient-chip" aria-label={`Fixed recipient: ${FIXED_RECIPIENT}`}>
              Recipient: <strong>{FIXED_RECIPIENT}</strong>
            </span>
            <button
              ref={closeButtonRef}
              type="button"
              className="rpd-close-btn"
              aria-label="Close report publisher"
              onClick={onClose}
            >
              <FaTimes aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="rpd-body">
          {!canPublish && (
            <div className="rpd-banner rpd-banner--error" role="alert">
              <FaExclamationTriangle aria-hidden="true" />
              <div>
                <strong>Publisher session required</strong>
                <p>
                  {account?.status === 'checking'
                    ? 'Checking your Datastream sign-in…'
                    : 'Sign in as the developer (dev) test account to review and release reports to the Publishing Portal.'}
                </p>
              </div>
            </div>
          )}

          {canPublish && analyticsBlockingReason && (
            <div className="rpd-banner rpd-banner--warning" role="alert">
              <FaExclamationTriangle aria-hidden="true" />
              <div>
                <strong>Fresh Analytics run required</strong>
                <p>{analyticsBlockingReason}</p>
              </div>
            </div>
          )}

          {canPublish && isDataHub && fieldsStatus === 'loading' && (
            <div className="rpd-state-card" role="status" aria-live="polite">
              <p>Loading dataset columns and types…</p>
            </div>
          )}

          {canPublish && isDataHub && fieldsStatus === 'error' && (
            <div className="rpd-banner rpd-banner--error" role="alert">
              <FaExclamationTriangle aria-hidden="true" />
              <div className="rpd-banner-body">
                <strong>Could not load dataset fields</strong>
                <p>{fieldsError}</p>
                <button
                  type="button"
                  className="rpd-btn rpd-btn--secondary"
                  onClick={() => setFieldsReloadTick(v => v + 1)}
                >
                  <FaRedo aria-hidden="true" /> Retry
                </button>
              </div>
            </div>
          )}

          {canPublish && !analyticsBlockingReason && fieldsStatus === 'ready' && (
            <>
              {receipt ? (
                <section className="rpd-receipt" aria-label="Release confirmed">
                  <div className="rpd-receipt-head">
                    <span className="rpd-receipt-icon" aria-hidden="true">
                      <FaCheckCircle />
                    </span>
                    <div>
                      <h3>Report released to Publishing Portal</h3>
                      <p>
                        <strong>{review?.package?.title || title}</strong> is now available to reader account{' '}
                        <strong>{FIXED_RECIPIENT}</strong>.
                      </p>
                    </div>
                  </div>

                  <dl className="rpd-meta-grid">
                    <div>
                      <dt>Publication ID</dt>
                      <dd><code className="rpd-code">{receipt.publication_id}</code></dd>
                    </div>
                    <div>
                      <dt>Version ID</dt>
                      <dd><code className="rpd-code">{receipt.version_id}</code></dd>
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

                  <div className="rpd-links-panel">
                    <div className="rpd-link-row">
                      <div className="rpd-link-info">
                        <strong>Stable report link</strong>
                        <span>Always opens the latest approved release</span>
                        <code className="rpd-url">{receipt.stable_url}</code>
                      </div>
                      <div className="rpd-link-actions">
                        <a
                          className="rpd-btn rpd-btn--primary"
                          href={receipt.stable_url}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          <FaExternalLinkAlt aria-hidden="true" /> Open current report
                        </a>
                        <button
                          type="button"
                          className="rpd-btn rpd-btn--secondary"
                          onClick={() => handleCopyUrl('stable', receipt.stable_url)}
                        >
                          {copiedUrl === 'stable'
                            ? <><FaCheck aria-hidden="true" /> Copied</>
                            : <><FaCopy aria-hidden="true" /> Copy link</>}
                        </button>
                      </div>
                    </div>

                    <div className="rpd-link-row">
                      <div className="rpd-link-info">
                        <strong>Pinned version link</strong>
                        <span>Immutable link to version {receipt.version_id.slice(0, 12)}</span>
                        <code className="rpd-url">{receipt.pinned_url}</code>
                      </div>
                      <div className="rpd-link-actions">
                        <a
                          className="rpd-btn rpd-btn--secondary"
                          href={receipt.pinned_url}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          <FaExternalLinkAlt aria-hidden="true" /> Open pinned version
                        </a>
                        <button
                          type="button"
                          className="rpd-btn rpd-btn--secondary"
                          onClick={() => handleCopyUrl('pinned', receipt.pinned_url)}
                        >
                          {copiedUrl === 'pinned'
                            ? <><FaCheck aria-hidden="true" /> Copied</>
                            : <><FaCopy aria-hidden="true" /> Copy link</>}
                        </button>
                      </div>
                    </div>
                  </div>
                </section>
              ) : (
                <div className="rpd-workspace">
                  <form className="rpd-form" onSubmit={handleReviewSubmit} noValidate>
                    {isAnalytics && analyticsResult && (
                      <section className="rpd-scope-summary" aria-label="Selected Analytics scope">
                        <div className="rpd-scope-summary-head">
                          <strong>Selected Analytics result scope</strong>
                          <code className="rpd-code" title={analyticsResult.result_fingerprint}>
                            {analyticsResult.result_fingerprint.slice(0, 12)}
                          </code>
                        </div>
                        <p className="rpd-scope-summary-meta">
                          {analyticsResult.truncated
                            ? `Publishing rows ${analyticsOffset + 1}–${analyticsOffset + analyticsRowCount} of ${analyticsTotal} (truncated page).`
                            : `Publishing ${analyticsRowCount} of ${analyticsTotal} rows.`}
                          {' '}
                          {analyticsFilterCount > 0
                            ? `${analyticsFilterCount} active ${analyticsFilterCount === 1 ? 'filter' : 'filters'}.`
                            : 'No active filters.'}
                          {analyticsResult.period?.field
                            ? ` Period: ${analyticsResult.period.field} (${analyticsResult.period.start} to ${analyticsResult.period.end}).`
                            : ''}
                        </p>
                      </section>
                    )}

                    <fieldset className="rpd-section">
                      <legend>1. Report details &amp; output format</legend>
                      <div className="rpd-field-grid">
                        <label className="rpd-field">
                          <span>Report title</span>
                          <input
                            type="text"
                            name="title"
                            maxLength={160}
                            required
                            value={title}
                            disabled={reviewPending || releasePending}
                            onChange={event => mutateDraft(() => setTitle(event.target.value))}
                          />
                        </label>
                        <label className="rpd-field">
                          <span>Data as of</span>
                          <input
                            type="date"
                            name="as_of"
                            required
                            value={asOf}
                            disabled={reviewPending || releasePending}
                            onChange={event => mutateDraft(() => setAsOf(event.target.value))}
                          />
                        </label>
                        <label className="rpd-field rpd-field--wide">
                          <span>Scope label</span>
                          <input
                            type="text"
                            name="scope_label"
                            maxLength={160}
                            required
                            value={scopeLabel}
                            disabled={reviewPending || releasePending}
                            onChange={event => mutateDraft(() => setScopeLabel(event.target.value))}
                          />
                        </label>
                      </div>

                      <div className="rpd-format-picker" role="radiogroup" aria-label="Output format">
                        <label className={`rpd-format-card${format === 'excel' ? ' is-active' : ''}`}>
                          <input
                            type="radio"
                            name="format"
                            value="excel"
                            checked={format === 'excel'}
                            disabled={reviewPending || releasePending}
                            onChange={() => handleFormatChange('excel')}
                          />
                          <FaFileExcel className="rpd-format-icon rpd-format-icon--excel" aria-hidden="true" />
                          <span>
                            <strong>Excel workbook (.xlsx)</strong>
                            <small>Devstream generates a literal-safe .xlsx workbook from approved rows.</small>
                          </span>
                        </label>

                        <label className={`rpd-format-card${format === 'rdl' ? ' is-active' : ''}`}>
                          <input
                            type="radio"
                            name="format"
                            value="rdl"
                            checked={format === 'rdl'}
                            disabled={reviewPending || releasePending}
                            onChange={() => handleFormatChange('rdl')}
                          />
                          <FaFileCode className="rpd-format-icon rpd-format-icon--rdl" aria-hidden="true" />
                          <span>
                            <strong>SSRS 2016 RDL (.rdl)</strong>
                            <small>Upload a validated RDL definition with an optional companion data snapshot.</small>
                          </span>
                        </label>
                      </div>

                      {format === 'rdl' && (
                        <div className="rpd-rdl-options">
                          <label className="rpd-field">
                            <span>SSRS 2016 RDL file (.rdl, up to 1 MiB)</span>
                            <input
                              type="file"
                              accept=".rdl,application/xml,text/xml"
                              disabled={reviewPending || releasePending}
                              onChange={handleRdlChange}
                            />
                          </label>
                          {rdlFile && (
                            <p className="rpd-file-pill">
                              Selected: <strong>{rdlFile.name}</strong> ({formatByteLength(rdlFile.size)})
                            </p>
                          )}
                          <label className="rpd-checkbox-row">
                            <input
                              type="checkbox"
                              checked={includeSnapshot}
                              disabled={reviewPending || releasePending}
                              onChange={event => mutateDraft(() => setIncludeSnapshot(event.target.checked))}
                            />
                            <span>Include companion data snapshot with this RDL release (requires separate confirmation)</span>
                          </label>
                        </div>
                      )}
                    </fieldset>

                    <fieldset className="rpd-section">
                      <legend>2. Ordered columns &amp; types ({selectedColumns.length} selected)</legend>
                      <div className="rpd-column-toolbar">
                        <span className="rpd-helper-text">
                          {isAnalytics
                            ? 'Only columns returned by this Analytics result can be projected.'
                            : 'Choose and order up to 100 columns. Text columns preserve leading zeros and literal characters.'}
                        </span>
                        <div className="rpd-column-bulk">
                          <button
                            type="button"
                            className="rpd-btn rpd-btn--ghost"
                            disabled={reviewPending || releasePending}
                            onClick={() => handleSelectAllColumns(true)}
                          >
                            Select all
                          </button>
                          <button
                            type="button"
                            className="rpd-btn rpd-btn--ghost"
                            disabled={reviewPending || releasePending}
                            onClick={() => handleSelectAllColumns(false)}
                          >
                            Clear
                          </button>
                        </div>
                      </div>

                      <div className="rpd-columns-list" role="list" aria-label="Projected columns">
                        {columns.map((col, index) => (
                          <div key={col.field} role="listitem" className={`rpd-column-row${col.selected ? '' : ' is-muted'}`}>
                            <label className="rpd-column-check">
                              <input
                                type="checkbox"
                                checked={col.selected}
                                aria-label={`Include column ${col.field}`}
                                disabled={reviewPending || releasePending}
                                onChange={() => handleToggleColumn(index)}
                              />
                              <span className="rpd-column-field" title={col.field}>{col.field}</span>
                            </label>
                            <input
                              type="text"
                              className="rpd-column-label"
                              aria-label={`Display label for ${col.field}`}
                              value={col.label}
                              maxLength={160}
                              disabled={!col.selected || reviewPending || releasePending}
                              onChange={event => handleColumnLabelChange(index, event.target.value)}
                            />
                            <select
                              className="rpd-column-type"
                              aria-label={`Type for ${col.field}`}
                              value={col.type}
                              disabled={!col.selected || reviewPending || releasePending}
                              onChange={event => handleColumnTypeChange(index, event.target.value)}
                            >
                              {COLUMN_TYPE_OPTIONS.map(option => (
                                <option key={option.value} value={option.value}>{option.label}</option>
                              ))}
                            </select>
                            <div className="rpd-column-order">
                              <button
                                type="button"
                                className="rpd-icon-btn"
                                aria-label={`Move ${col.field} up`}
                                disabled={index === 0 || reviewPending || releasePending}
                                onClick={() => handleMoveColumn(index, -1)}
                              >
                                <FaArrowUp aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                className="rpd-icon-btn"
                                aria-label={`Move ${col.field} down`}
                                disabled={index === columns.length - 1 || reviewPending || releasePending}
                                onClick={() => handleMoveColumn(index, 1)}
                              >
                                <FaArrowDown aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </fieldset>

                    {isDataHub && (
                      <fieldset className="rpd-section">
                        <legend>3. Row filters (optional)</legend>
                        <div className="rpd-filter-head">
                          <span className="rpd-helper-text">
                            Narrow Data Hub rows using structured Analytics filters (max 10,000 matching rows).
                          </span>
                          <button
                            type="button"
                            className="rpd-btn rpd-btn--secondary"
                            disabled={!columns.length || reviewPending || releasePending}
                            onClick={handleAddFilter}
                          >
                            <FaPlus aria-hidden="true" /> Add filter
                          </button>
                        </div>
                        {filters.length > 0 && (
                          <ul className="rpd-filter-list" aria-label="Dataset filters">
                            {filters.map((item, idx) => {
                              const needsValue = item.operator !== 'is_null' && item.operator !== 'not_null';
                              return (
                                <li key={item.id} className="rpd-filter-row">
                                  <FaFilter className="rpd-filter-icon" aria-hidden="true" />
                                  <select
                                    aria-label={`Filter ${idx + 1} field`}
                                    value={item.field}
                                    disabled={reviewPending || releasePending}
                                    onChange={event => handleUpdateFilter(item.id, { field: event.target.value })}
                                  >
                                    {columns.map(col => (
                                      <option key={col.field} value={col.field}>{col.field}</option>
                                    ))}
                                  </select>
                                  <select
                                    aria-label={`Filter ${idx + 1} operator`}
                                    value={item.operator}
                                    disabled={reviewPending || releasePending}
                                    onChange={event => handleUpdateFilter(item.id, { operator: event.target.value })}
                                  >
                                    {FILTER_OPERATOR_OPTIONS.map(option => (
                                      <option key={option.value} value={option.value}>{option.label}</option>
                                    ))}
                                  </select>
                                  {needsValue && (
                                    <input
                                      type="text"
                                      aria-label={`Filter ${idx + 1} value`}
                                      placeholder="Value"
                                      value={item.value}
                                      disabled={reviewPending || releasePending}
                                      onChange={event => handleUpdateFilter(item.id, { value: event.target.value })}
                                    />
                                  )}
                                  <button
                                    type="button"
                                    className="rpd-icon-btn"
                                    aria-label={`Remove filter ${idx + 1}`}
                                    disabled={reviewPending || releasePending}
                                    onClick={() => handleRemoveFilter(item.id)}
                                  >
                                    <FaTrash aria-hidden="true" />
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </fieldset>
                    )}

                    {formError && (
                      <div className="rpd-banner rpd-banner--error" role="alert">
                        <FaExclamationTriangle aria-hidden="true" />
                        <p>{formError}</p>
                      </div>
                    )}

                    <div className="rpd-form-actions">
                      <button
                        type="submit"
                        className="rpd-btn rpd-btn--primary"
                        disabled={!canRequestReview}
                      >
                        {reviewPending ? 'Preparing review…' : review ? 'Refresh review' : 'Review report'}
                      </button>
                      {reviewPending && (
                        <span className="rpd-status-note" role="status">
                          Generating and validating report output with the Portal…
                        </span>
                      )}
                    </div>
                  </form>

                  {review && (
                    <section className="rpd-review" aria-label="Server-confirmed report review">
                      <header className="rpd-review-head">
                        <div>
                          <span className="rpd-review-kicker">Server-confirmed review</span>
                          <h3>{review.package?.title}</h3>
                          <p>
                            {review.package?.scope_label} · Data as of <strong>{review.package?.as_of}</strong>
                          </p>
                        </div>
                        <div className="rpd-review-badges">
                          <span className="rpd-badge">Recipient: {review.view_actor_ids?.join(', ') || FIXED_RECIPIENT}</span>
                          {review.expires_at && (
                            <span className="rpd-badge">Review expires {formatExpiryTime(review.expires_at)}</span>
                          )}
                          {review.selection?.saved_revision != null && (
                            <span className="rpd-badge">Saved revision {review.selection.saved_revision}</span>
                          )}
                        </div>
                      </header>

                      {Array.isArray(review.assets) && review.assets.length > 0 && (
                        <div className="rpd-assets">
                          <h4>Reviewed file metadata</h4>
                          <ul className="rpd-asset-list">
                            {review.assets.map(asset => (
                              <li key={asset.asset_id || asset.kind} className="rpd-asset-item">
                                <div className="rpd-asset-top">
                                  <strong>{asset.filename}</strong>
                                  <span>{formatByteLength(asset.byte_length)} · {asset.media_type}</span>
                                </div>
                                <div className="rpd-asset-meta">
                                  <span>SHA-256: <code className="rpd-code">{asset.sha256}</code></span>
                                  {asset.workbook?.sheets && (
                                    <span>
                                      Sheets: {asset.workbook.sheets.map(sheet => sheet.name).join(', ')}
                                    </span>
                                  )}
                                  {asset.definition && (
                                    <span>
                                      SSRS {asset.definition.schema_version} · Parameters:{' '}
                                      {asset.definition.parameter_names?.length
                                        ? asset.definition.parameter_names.join(', ')
                                        : 'None'}
                                    </span>
                                  )}
                                </div>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      <div className="rpd-preview">
                        <div className="rpd-preview-head">
                          <h4>
                            <FaTable aria-hidden="true" /> Reviewed data preview
                          </h4>
                          <span className="rpd-preview-count" role="status">
                            {previewRowCount === 0
                              ? '0 matching rows'
                              : `Showing rows ${previewStart}–${previewEnd} of ${previewRowCount}`}
                          </span>
                        </div>

                        {previewRowCount > 0 ? (
                          <div className="rpd-table-wrap" tabIndex={0} aria-label="Reviewed report rows">
                            <table className="rpd-table">
                              <thead>
                                <tr>
                                  {(review.columns || []).map(col => (
                                    <th key={col.id} scope="col">
                                      <span>{col.label}</span>
                                      <small className="rpd-col-type">{col.type}</small>
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {(previewPage?.rows || []).map((row, rIndex) => (
                                  <tr key={(previewPage?.offset ?? 0) + rIndex}>
                                    {row.map((cell, cIndex) => (
                                      <td key={review.columns?.[cIndex]?.id || cIndex}>
                                        {formatPreviewCell(cell)}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        ) : (
                          <p className="rpd-empty-preview">
                            0 matching rows in this reviewed selection. You may still release an empty report or adjust filters.
                          </p>
                        )}

                        {rowsError && (
                          <div className="rpd-banner rpd-banner--error" role="alert">
                            <FaExclamationTriangle aria-hidden="true" />
                            <p>{rowsError}</p>
                          </div>
                        )}

                        {previewRowCount > PAGE_SIZE && (
                          <div className="rpd-pager">
                            <button
                              type="button"
                              className="rpd-btn rpd-btn--secondary"
                              disabled={rowsLoading || (previewPage?.offset ?? 0) === 0}
                              onClick={() => handleLoadRowsPage(Math.max(0, (previewPage?.offset ?? 0) - PAGE_SIZE))}
                            >
                              Previous rows
                            </button>
                            <button
                              type="button"
                              className="rpd-btn rpd-btn--secondary"
                              disabled={rowsLoading || previewPage?.next_offset === null || previewPage?.next_offset === undefined}
                              onClick={() => handleLoadRowsPage(previewPage.next_offset)}
                            >
                              {rowsLoading ? 'Loading rows…' : 'Next rows'}
                            </button>
                          </div>
                        )}
                      </div>

                      {review.include_snapshot && (
                        <div className="rpd-snapshot-confirm">
                          <div className="rpd-snapshot-digest">
                            <strong>Companion data snapshot</strong>
                            {review.snapshot_sha256 && (
                              <span>SHA-256: <code className="rpd-code">{review.snapshot_sha256}</code></span>
                            )}
                          </div>
                          <label className="rpd-checkbox-row">
                            <input
                              type="checkbox"
                              checked={confirmSnapshot}
                              disabled={releasePending}
                              onChange={event => {
                                setConfirmSnapshot(event.target.checked);
                                setReleaseError('');
                              }}
                            />
                            <span>I confirm publishing the displayed companion data snapshot alongside the RDL definition.</span>
                          </label>
                        </div>
                      )}

                      {releaseError && (
                        <div className="rpd-banner rpd-banner--error" role="alert">
                          <FaExclamationTriangle aria-hidden="true" />
                          <div className="rpd-banner-body">
                            <p>{releaseError}</p>
                            {releaseNeedsReReview && (
                              <button
                                type="button"
                                className="rpd-btn rpd-btn--secondary"
                                disabled={reviewPending}
                                onClick={() => handleReviewSubmit()}
                              >
                                <FaRedo aria-hidden="true" /> Review current selection again
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                      <div className="rpd-release-bar">
                        <div className="rpd-release-note">
                          Releasing publishes this exact reviewed output privately to <strong>{FIXED_RECIPIENT}</strong>.
                        </div>
                        <button
                          type="button"
                          className="rpd-btn rpd-btn--release"
                          disabled={!canRelease}
                          onClick={handleRelease}
                        >
                          {releasePending
                            ? 'Releasing…'
                            : releaseError && !releaseNeedsReReview
                              ? 'Retry release'
                              : 'Release to Portal'}
                        </button>
                      </div>
                    </section>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <footer className="rpd-footer">
          <button type="button" className="rpd-btn rpd-btn--secondary" onClick={onClose}>
            {receipt ? 'Done' : 'Cancel'}
          </button>
        </footer>
      </div>
    </div>
  );
}
