import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './SemanticModelBuilder.css';

const API_URL = process.env.REACT_APP_API_URL || 'http://localhost:5000';

const METRIC_KIND_LABELS = {
  column_aggregation: 'Column aggregation',
  derived_formula: 'Derived formula',
  count_rows: 'Row count',
};

const AGGREGATION_LABELS = {
  sum: 'Sum',
  mean: 'Mean',
  min: 'Min',
  max: 'Max',
  count: 'Count',
  nunique: 'Distinct count',
};

const READINESS_LABELS = {
  ready: 'Ready',
  missing: 'Source missing',
  changed: 'Source changed',
  unsupported: 'Unsupported dataset',
  blocked: 'Governance blocked',
};

const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function formatTime(value) {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : timeFormat.format(parsed);
}

function makeRequestId(prefix = 'smb') {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now()}-${rand}`;
}

function makeMetricId(seed, existing) {
  const slug = String(seed || 'metric').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'metric';
  let candidate = `metric_${slug}`;
  let idx = 2;
  const taken = new Set(existing);
  while (taken.has(candidate)) {
    candidate = `metric_${slug}_${idx}`;
    idx += 1;
  }
  return candidate;
}

function parseAliases(text) {
  return String(text || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function emptyDraft() {
  return { name: '', description: '', fact: { grain: '', key_field_ids: [] }, dimensions: [], metrics: [] };
}

function draftFromDefinition(definition) {
  if (!definition) return emptyDraft();
  return {
    name: definition.name || '',
    description: definition.description || '',
    fact: {
      grain: definition.fact?.grain || '',
      key_field_ids: Array.isArray(definition.fact?.key_field_ids) ? [...definition.fact.key_field_ids] : [],
    },
    dimensions: Array.isArray(definition.dimensions)
      ? definition.dimensions.map((d) => ({
          field_id: d.field_id || '',
          name: d.name || '',
          description: d.description || '',
        }))
      : [],
    metrics: Array.isArray(definition.metrics)
      ? definition.metrics.map((m, i) => ({
          metric_id: m.metric_id || `metric_${i + 1}`,
          name: m.name || '',
          kind: m.kind || 'column_aggregation',
          field_id: m.field_id || '',
          formula: m.formula || '',
          aggregation: m.kind === 'count_rows' ? 'count' : (m.aggregation || 'sum'),
          description: m.description || '',
          unit: m.unit || '',
          owner: m.owner || '',
          aliasesText: Array.isArray(m.aliases) ? m.aliases.join(', ') : '',
        }))
      : [],
  };
}

function serializeDefinition(draft) {
  return {
    name: draft.name.trim(),
    description: draft.description.trim(),
    fact: {
      grain: draft.fact.grain.trim(),
      key_field_ids: draft.fact.key_field_ids.filter(Boolean),
    },
    dimensions: draft.dimensions.map((d) => ({
      field_id: d.field_id,
      name: d.name.trim(),
      description: (d.description || '').trim(),
    })),
    metrics: draft.metrics.map((m) => {
      const common = {
        metric_id: m.metric_id,
        name: m.name.trim(),
        description: (m.description || '').trim(),
        unit: (m.unit || '').trim(),
        owner: (m.owner || '').trim(),
        aliases: parseAliases(m.aliasesText),
        kind: m.kind,
      };
      if (m.kind === 'count_rows') return { ...common, aggregation: 'count' };
      if (m.kind === 'derived_formula') return { ...common, aggregation: m.aggregation, formula: (m.formula || '').trim() };
      return { ...common, field_id: m.field_id, aggregation: m.aggregation };
    }),
  };
}

function sameDependency(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.source_id === b.source_id && a.fingerprint === b.fingerprint && a.schema_version === b.schema_version;
}

function previewFormula(formula, fieldById) {
  if (!formula) return '';
  return formula.replace(/\[([^\]]+)\]/g, (match, id) => {
    const field = fieldById.get(id);
    return field ? `[${field.name}]` : match;
  });
}

function groupDiagnostics(diagnostics) {
  const buckets = { root: [], fact: [], dimensionsRoot: [], dimensions: {}, metricsRoot: [], metrics: {} };
  for (const diag of diagnostics || []) {
    const path = diag.path || '/';
    if (path.startsWith('/fact')) {
      buckets.fact.push(diag);
    } else if (path === '/dimensions') {
      buckets.dimensionsRoot.push(diag);
    } else if (path.startsWith('/dimensions/')) {
      const idx = Number(path.split('/')[2]);
      if (Number.isInteger(idx)) {
        buckets.dimensions[idx] = [...(buckets.dimensions[idx] || []), diag];
      } else {
        buckets.dimensionsRoot.push(diag);
      }
    } else if (path === '/metrics') {
      buckets.metricsRoot.push(diag);
    } else if (path.startsWith('/metrics/')) {
      const idx = Number(path.split('/')[2]);
      if (Number.isInteger(idx)) {
        buckets.metrics[idx] = [...(buckets.metrics[idx] || []), diag];
      } else {
        buckets.metricsRoot.push(diag);
      }
    } else {
      buckets.root.push(diag);
    }
  }
  return buckets;
}

async function readJsonSafe(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function InlineDiagnostics({ items }) {
  if (!items || items.length === 0) return null;
  return (
    <ul className="smb-diag-list" aria-label="Validation diagnostics">
      {items.map((diag, idx) => (
        <li key={`${diag.path}-${diag.code}-${idx}`} className={`smb-diag smb-diag--${diag.severity}`}>
          <span className="smb-diag__tag">{diag.severity}</span>
          <span className="smb-diag__msg">{diag.message}</span>
          <code className="smb-diag__meta">{diag.code} · {diag.path}</code>
        </li>
      ))}
    </ul>
  );
}

export default function SemanticModelBuilder({ datasetId, datasetName = '', onChooseDataset, onBackToModel }) {
  const [collection, setCollection] = useState(null);
  const [collectionStatus, setCollectionStatus] = useState('idle');
  const [collectionError, setCollectionError] = useState('');

  const [selectedModelId, setSelectedModelId] = useState(null);
  const [selectedRevision, setSelectedRevision] = useState(null);
  const [loadedModel, setLoadedModel] = useState(null);
  const [modelReadiness, setModelReadiness] = useState(null);
  const [modelStatus, setModelStatus] = useState('idle');
  const [modelError, setModelError] = useState('');
  const [reboundAnchor, setReboundAnchor] = useState(null);
  const [needsRebindValidation, setNeedsRebindValidation] = useState(false);

  const [draft, setDraft] = useState(emptyDraft);
  const [isDirty, setIsDirty] = useState(false);
  const [dimensionToAdd, setDimensionToAdd] = useState('');
  const [validation, setValidation] = useState({ status: 'idle', diagnostics: [], message: '', stale: false });
  const [saveState, setSaveState] = useState({
    status: 'idle',
    message: '',
    code: '',
    model: null,
    conflict: null,
  });
  const [retryableSave, setRetryableSave] = useState(null);
  const [announcement, setAnnouncement] = useState('');

  const mountedRef = useRef(true);
  const activeDatasetRef = useRef(datasetId);
  const collectionReqRef = useRef(0);
  const modelReqRef = useRef(0);
  const validateReqRef = useRef(0);
  const saveReqRef = useRef(0);
  const savePendingRef = useRef(false);
  const draftVersionRef = useRef(0);
  const collectionAbortRef = useRef(null);
  const modelAbortRef = useRef(null);
  const validateAbortRef = useRef(null);

  const baseUrl = useMemo(() => (
    datasetId ? `${API_URL}/api/datahub/datasets/${encodeURIComponent(datasetId)}/semantic-models` : ''
  ), [datasetId]);

  const fields = useMemo(() => collection?.fields || [], [collection]);
  const fieldById = useMemo(() => new Map(fields.map((f) => [f.field_id, f])), [fields]);
  const capabilities = collection?.capabilities || {
    mode: 'single_source',
    can_author: false,
    metric_kinds: [],
    aggregations: [],
  };
  const models = useMemo(() => collection?.models || [], [collection]);
  const activeSummary = useMemo(
    () => models.find((m) => m.model_id === selectedModelId) || null,
    [models, selectedModelId],
  );
  const latestRevisionForModel = activeSummary?.latest_revision ?? loadedModel?.model_revision ?? null;
  const isHistorical = Boolean(
    loadedModel && latestRevisionForModel && loadedModel.model_revision < latestRevisionForModel,
  );
  const hasServerDrift = useMemo(() => {
    if (!loadedModel) return false;
    if (reboundAnchor) return false;
    if (modelReadiness && modelReadiness.status !== 'ready') return true;
    const currentDs = collection?.dataset;
    if (!currentDs) return false;
    return (
      loadedModel.dataset?.dataset_revision !== currentDs.dataset_revision
      || !sameDependency(loadedModel.dataset?.dependencies?.[0], currentDs.dependencies?.[0])
    );
  }, [loadedModel, modelReadiness, collection, reboundAnchor]);

  const activeAnchor = useMemo(() => {
    if (reboundAnchor) return reboundAnchor;
    if (!collection?.dataset) return { dataset_revision: null, dependency: null };
    return {
      dataset_revision: collection.dataset.dataset_revision ?? null,
      dependency: collection.dataset.dependencies?.[0] || null,
    };
  }, [reboundAnchor, collection]);

  const diagGroups = useMemo(() => groupDiagnostics(validation.diagnostics), [validation.diagnostics]);
  const canAuthor = Boolean(capabilities.can_author && activeAnchor.dependency);
  const isFormReadOnly = !canAuthor || isHistorical;
  const hasConflict = saveState.status === 'conflict';
  const isSavePending = saveState.status === 'pending';

  const loadCollection = useCallback(async (targetId, { silent = false } = {}) => {
    if (!targetId) return null;
    const reqId = ++collectionReqRef.current;
    collectionAbortRef.current?.abort();
    const controller = new AbortController();
    collectionAbortRef.current = controller;

    if (!silent) {
      setCollectionStatus('loading');
      setCollectionError('');
    }
    try {
      const url = `${API_URL}/api/datahub/datasets/${encodeURIComponent(targetId)}/semantic-models`;
      const response = await fetch(url, { signal: controller.signal });
      const payload = await readJsonSafe(response);
      if (!mountedRef.current || reqId !== collectionReqRef.current || activeDatasetRef.current !== targetId) {
        return null;
      }
      if (!response.ok) {
        const msg = payload?.error?.message || 'Could not load semantic models for this dataset.';
        if (!silent) {
          setCollectionStatus('error');
          setCollectionError(msg);
        }
        return null;
      }
      setCollection(payload);
      setCollectionStatus('ready');
      setCollectionError('');
      return payload;
    } catch (err) {
      if (err?.name === 'AbortError') return null;
      if (!mountedRef.current || reqId !== collectionReqRef.current || activeDatasetRef.current !== targetId) {
        return null;
      }
      const msg = 'Could not reach the semantic model service. Check connectivity and retry.';
      if (!silent) {
        setCollectionStatus('error');
        setCollectionError(msg);
      }
      return null;
    }
  }, []);

  const loadModelRevision = useCallback(async (modelId, revision = null, { preserveDraft = false } = {}) => {
    if (!datasetId || !modelId) return null;
    const targetDatasetId = datasetId;
    const reqId = ++modelReqRef.current;
    modelAbortRef.current?.abort();
    const controller = new AbortController();
    modelAbortRef.current = controller;

    setSelectedModelId(modelId);
    setSelectedRevision(revision);
    setModelStatus('loading');
    setModelError('');
    if (!preserveDraft) {
      setValidation({ status: 'idle', diagnostics: [], message: '', stale: false });
      setSaveState({ status: 'idle', message: '', code: '', model: null, conflict: null });
      setRetryableSave(null);
      setReboundAnchor(null);
      setNeedsRebindValidation(false);
    }

    try {
      const query = revision != null ? `?revision=${encodeURIComponent(revision)}` : '';
      const url = `${API_URL}/api/datahub/datasets/${encodeURIComponent(targetDatasetId)}/semantic-models/${encodeURIComponent(modelId)}${query}`;
      const response = await fetch(url, { signal: controller.signal });
      const payload = await readJsonSafe(response);
      if (!mountedRef.current || reqId !== modelReqRef.current || activeDatasetRef.current !== targetDatasetId) {
        return null;
      }
      if (!response.ok) {
        const msg = payload?.error?.message || 'Could not load the selected semantic model revision.';
        setModelStatus('error');
        setModelError(msg);
        return null;
      }
      setLoadedModel(payload.model);
      setSelectedRevision(payload.model.model_revision);
      setModelReadiness(payload.dependency_readiness || null);
      setModelStatus('ready');
      setModelError('');
      if (!preserveDraft) {
        draftVersionRef.current += 1;
        setDraft(draftFromDefinition(payload.model.definition));
        setIsDirty(false);
        setAnnouncement(`Loaded ${payload.model.definition.name} revision ${payload.model.model_revision}.`);
      }
      return payload;
    } catch (err) {
      if (err?.name === 'AbortError') return null;
      if (!mountedRef.current || reqId !== modelReqRef.current || activeDatasetRef.current !== targetDatasetId) {
        return null;
      }
      const msg = 'Could not load the selected semantic model revision.';
      setModelStatus('error');
      setModelError(msg);
      return null;
    }
  }, [datasetId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      collectionReqRef.current += 1;
      modelReqRef.current += 1;
      validateReqRef.current += 1;
      saveReqRef.current += 1;
      collectionAbortRef.current?.abort();
      modelAbortRef.current?.abort();
      validateAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    activeDatasetRef.current = datasetId;
    collectionReqRef.current += 1;
    modelReqRef.current += 1;
    validateReqRef.current += 1;
    saveReqRef.current += 1;
    savePendingRef.current = false;
    collectionAbortRef.current?.abort();
    modelAbortRef.current?.abort();
    validateAbortRef.current?.abort();

    setCollection(null);
    setCollectionError('');
    setSelectedModelId(null);
    setSelectedRevision(null);
    setLoadedModel(null);
    setModelReadiness(null);
    setModelStatus('idle');
    setModelError('');
    setReboundAnchor(null);
    setNeedsRebindValidation(false);
    setDraft(emptyDraft());
    setIsDirty(false);
    setDimensionToAdd('');
    setValidation({ status: 'idle', diagnostics: [], message: '', stale: false });
    setSaveState({ status: 'idle', message: '', code: '', model: null, conflict: null });
    setRetryableSave(null);

    if (!datasetId) {
      setCollectionStatus('idle');
      return;
    }
    loadCollection(datasetId);
  }, [datasetId, loadCollection]);

  const updateDraft = useCallback((updater) => {
    draftVersionRef.current += 1;
    setDraft((prev) => (typeof updater === 'function' ? updater(prev) : updater));
    setIsDirty(true);
    setRetryableSave(null);
    setValidation((prev) => (prev.status === 'idle' ? prev : { ...prev, stale: true }));
    setSaveState((prev) => (prev.status === 'saved' || prev.status === 'replayed' || prev.status === 'failed'
      ? { status: 'idle', message: '', code: '', model: null, conflict: null }
      : prev));
  }, []);

  const startNewModel = useCallback((initialDraft = null) => {
    modelReqRef.current += 1;
    modelAbortRef.current?.abort();
    setSelectedModelId(null);
    setSelectedRevision(null);
    setLoadedModel(null);
    setModelReadiness(null);
    setModelStatus('idle');
    setModelError('');
    setReboundAnchor(null);
    setNeedsRebindValidation(false);
    setValidation({ status: 'idle', diagnostics: [], message: '', stale: false });
    setSaveState({ status: 'idle', message: '', code: '', model: null, conflict: null });
    setRetryableSave(null);
    draftVersionRef.current += 1;
    setDraft(initialDraft || emptyDraft());
    setIsDirty(Boolean(initialDraft));
    setAnnouncement('Started a new semantic model draft.');
  }, []);

  const applySuggestions = useCallback(() => {
    const sug = collection?.suggestions;
    if (!sug) return;
    updateDraft((prev) => ({
      ...prev,
      fact: {
        grain: prev.fact.grain,
        key_field_ids: Array.isArray(sug.key_field_ids) ? [...sug.key_field_ids] : [],
      },
      dimensions: Array.isArray(sug.dimensions)
        ? sug.dimensions.map((d) => ({ field_id: d.field_id, name: d.name, description: d.description || '' }))
        : [],
      metrics: Array.isArray(sug.metrics)
        ? sug.metrics.map((m, idx) => ({
            metric_id: m.metric_id || `metric_${idx + 1}`,
            name: m.name || '',
            kind: m.kind || 'column_aggregation',
            field_id: m.field_id || '',
            formula: m.formula || '',
            aggregation: m.kind === 'count_rows' ? 'count' : (m.aggregation || capabilities.aggregations[0] || 'sum'),
            description: m.description || '',
            unit: m.unit || '',
            owner: m.owner || '',
            aliasesText: Array.isArray(m.aliases) ? m.aliases.join(', ') : '',
          }))
        : [],
    }));
    setAnnouncement('Applied inferred dataset suggestions to the draft.');
  }, [collection, capabilities.aggregations, updateDraft]);

  const handleRebindDataset = useCallback(async () => {
    if (!datasetId) return;
    const fresh = await loadCollection(datasetId, { silent: false });
    if (!fresh || !mountedRef.current) return;
    setReboundAnchor({
      dataset_revision: fresh.dataset.dataset_revision ?? null,
      dependency: fresh.dataset.dependencies?.[0] || null,
    });
    setNeedsRebindValidation(true);
    setModelReadiness(fresh.dependency_readiness || null);
    setValidation({ status: 'idle', diagnostics: [], message: '', stale: true });
    setSaveState({ status: 'idle', message: '', code: '', model: null, conflict: null });
    setRetryableSave(null);
    setAnnouncement('Reloaded current dataset identity. Revalidate the draft before saving.');
  }, [datasetId, loadCollection]);

  const handleRefreshForConflict = useCallback(async () => {
    if (!datasetId) return;
    const freshCollection = await loadCollection(datasetId, { silent: false });
    if (!freshCollection || !mountedRef.current) return;
    if (selectedModelId) {
      await loadModelRevision(selectedModelId, null, { preserveDraft: true });
    }
    setReboundAnchor({
      dataset_revision: freshCollection.dataset.dataset_revision ?? null,
      dependency: freshCollection.dataset.dependencies?.[0] || null,
    });
    setValidation({ status: 'idle', diagnostics: [], message: '', stale: true });
    setSaveState({ status: 'idle', message: '', code: '', model: null, conflict: null });
    setRetryableSave(null);
    setAnnouncement('Loaded latest server version while preserving your draft edits. Validate and save when ready.');
  }, [datasetId, selectedModelId, loadCollection, loadModelRevision]);

  const handleValidate = useCallback(async () => {
    if (!datasetId || !canAuthor || validation.status === 'pending') return;
    const targetDatasetId = datasetId;
    const reqId = ++validateReqRef.current;
    validateAbortRef.current?.abort();
    const controller = new AbortController();
    validateAbortRef.current = controller;

    setValidation({ status: 'pending', diagnostics: [], message: '', stale: false });
    const body = {
      expected_dataset_revision: activeAnchor.dataset_revision,
      expected_dependency: activeAnchor.dependency,
      definition: serializeDefinition(draft),
    };

    try {
      const response = await fetch(`${baseUrl}/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const payload = await readJsonSafe(response);
      if (!mountedRef.current || reqId !== validateReqRef.current || activeDatasetRef.current !== targetDatasetId) {
        return;
      }
      if (!response.ok) {
        const errObj = payload?.error || {};
        if (response.status === 409) {
          setSaveState({
            status: 'conflict',
            message: errObj.message || 'The dataset identity changed before validation completed.',
            code: errObj.code || 'conflict',
            model: null,
            conflict: {
              code: errObj.code || 'conflict',
              message: errObj.message || 'Reload dataset identity to continue.',
              currentDatasetRevision: errObj.current_dataset_revision ?? null,
              currentModelRevision: errObj.current_model_revision ?? null,
            },
          });
          setValidation({ status: 'error', diagnostics: [], message: errObj.message || 'Validation conflict.', stale: true });
          return;
        }
        setValidation({
          status: 'error',
          diagnostics: Array.isArray(errObj.diagnostics) ? errObj.diagnostics : [],
          message: errObj.message || 'Validation request failed.',
          stale: false,
        });
        return;
      }
      const diags = Array.isArray(payload.diagnostics) ? payload.diagnostics : [];
      if (payload.valid) {
        const msg = diags.length > 0
          ? `Validated with ${diags.length} warning${diags.length === 1 ? '' : 's'}. Ready to save.`
          : 'Definition validated with no issues. Ready to save.';
        setValidation({ status: 'valid', diagnostics: diags, message: msg, stale: false });
        setNeedsRebindValidation(false);
      } else {
        const msg = `Validation found ${diags.length} issue${diags.length === 1 ? '' : 's'}. Fix the highlighted fields.`;
        setValidation({ status: 'invalid', diagnostics: diags, message: msg, stale: false });
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      if (!mountedRef.current || reqId !== validateReqRef.current || activeDatasetRef.current !== targetDatasetId) {
        return;
      }
      const msg = 'Network error during validation. Your draft has been preserved.';
      setValidation({ status: 'error', diagnostics: [], message: msg, stale: false });
    }
  }, [datasetId, baseUrl, canAuthor, activeAnchor, draft, validation.status]);

  const submitSave = useCallback(async (requestBody, submittedDraftVersion) => {
    if (!datasetId || savePendingRef.current) return;
    const targetDatasetId = datasetId;
    savePendingRef.current = true;
    const reqId = ++saveReqRef.current;

    setSaveState({ status: 'pending', message: 'Saving semantic model revision…', code: '', model: null, conflict: null });

    try {
      const response = await fetch(baseUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      });
      const payload = await readJsonSafe(response);
      if (!mountedRef.current || reqId !== saveReqRef.current || activeDatasetRef.current !== targetDatasetId) {
        return;
      }
      savePendingRef.current = false;

      if (response.status === 201 || response.status === 200) {
        const savedModel = payload.model;
        const replayed = Boolean(payload.replayed);
        setRetryableSave(null);
        setLoadedModel(savedModel);
        setSelectedModelId(savedModel.model_id);
        setSelectedRevision(savedModel.model_revision);
        setModelReadiness({ status: 'ready', code: null, message: null });
        setModelStatus('ready');
        setReboundAnchor(null);
        setNeedsRebindValidation(false);
        setValidation((prev) => ({ ...prev, status: 'valid', stale: false }));

        if (draftVersionRef.current === submittedDraftVersion) {
          setDraft(draftFromDefinition(savedModel.definition));
          setIsDirty(false);
        } else {
          setIsDirty(true);
        }

        const msg = replayed
          ? `Exact replay confirmed: "${savedModel.definition.name}" (Revision ${savedModel.model_revision}).`
          : `Saved "${savedModel.definition.name}" as Revision ${savedModel.model_revision}.`;
        setSaveState({
          status: replayed ? 'replayed' : 'saved',
          message: msg,
          code: '',
          model: savedModel,
          conflict: null,
        });
        loadCollection(targetDatasetId, { silent: true });
        return;
      }

      const errObj = payload?.error || {};
      const errCode = errObj.code || `http_${response.status}`;
      const errMsg = errObj.message || 'Could not save the semantic model.';

      if (response.status === 422 && errCode === 'invalid_semantic_model_definition') {
        setRetryableSave(null);
        const diags = Array.isArray(errObj.diagnostics) ? errObj.diagnostics : [];
        setValidation({ status: 'invalid', diagnostics: diags, message: errMsg, stale: false });
        setSaveState({ status: 'idle', message: '', code: '', model: null, conflict: null });
        return;
      }

      if (response.status === 409) {
        setRetryableSave(null);
        setSaveState({
          status: 'conflict',
          message: errMsg,
          code: errCode,
          model: null,
          conflict: {
            code: errCode,
            message: errMsg,
            currentDatasetRevision: errObj.current_dataset_revision ?? null,
            currentModelRevision: errObj.current_model_revision ?? null,
          },
        });
        return;
      }

      if (response.status === 500 || response.status === 503) {
        setRetryableSave({ requestBody, submittedDraftVersion });
        setSaveState({ status: 'failed', message: errMsg, code: errCode, model: null, conflict: null });
        return;
      }

      setRetryableSave(null);
      setSaveState({ status: 'failed', message: errMsg, code: errCode, model: null, conflict: null });
    } catch {
      if (!mountedRef.current || reqId !== saveReqRef.current || activeDatasetRef.current !== targetDatasetId) {
        return;
      }
      savePendingRef.current = false;
      const msg = 'Network interruption while saving. Your draft is intact—use Retry save to safely submit the same request.';
      setRetryableSave({ requestBody, submittedDraftVersion });
      setSaveState({ status: 'failed', message: msg, code: 'network_error', model: null, conflict: null });
    }
  }, [datasetId, baseUrl, loadCollection]);

  const handleSave = useCallback(() => {
    if (!canAuthor || isFormReadOnly || hasConflict || hasServerDrift || needsRebindValidation || savePendingRef.current) return;
    const submittedDraftVersion = draftVersionRef.current;
    const requestBody = {
      request_id: makeRequestId('smb'),
      expected_dataset_revision: activeAnchor.dataset_revision,
      expected_dependency: activeAnchor.dependency,
      definition: serializeDefinition(draft),
    };
    if (loadedModel) {
      requestBody.model_id = loadedModel.model_id;
      requestBody.expected_model_revision = loadedModel.model_revision;
    }
    submitSave(requestBody, submittedDraftVersion);
  }, [canAuthor, isFormReadOnly, hasConflict, hasServerDrift, needsRebindValidation, activeAnchor, draft, loadedModel, submitSave]);

  const handleRetrySave = useCallback(() => {
    if (!retryableSave || savePendingRef.current) return;
    submitSave(retryableSave.requestBody, retryableSave.submittedDraftVersion);
  }, [retryableSave, submitSave]);

  const toggleKeyField = (fieldId) => {
    updateDraft((prev) => {
      const exists = prev.fact.key_field_ids.includes(fieldId);
      return {
        ...prev,
        fact: {
          ...prev.fact,
          key_field_ids: exists
            ? prev.fact.key_field_ids.filter((id) => id !== fieldId)
            : [...prev.fact.key_field_ids, fieldId],
        },
      };
    });
  };

  const unusedDimensionFields = useMemo(() => {
    const used = new Set(draft.dimensions.map((d) => d.field_id));
    return fields.filter((f) => !used.has(f.field_id));
  }, [fields, draft.dimensions]);

  const addDimension = () => {
    const targetId = dimensionToAdd || unusedDimensionFields[0]?.field_id;
    const field = fieldById.get(targetId);
    if (!field) return;
    updateDraft((prev) => ({
      ...prev,
      dimensions: [...prev.dimensions, { field_id: field.field_id, name: field.name, description: '' }],
    }));
    setDimensionToAdd('');
  };

  const addMetric = () => {
    const defaultKind = capabilities.metric_kinds[0] || 'column_aggregation';
    const defaultAgg = defaultKind === 'count_rows' ? 'count' : (capabilities.aggregations[0] || 'sum');
    const defaultField = fields[0]?.field_id || '';
    updateDraft((prev) => ({
      ...prev,
      metrics: [
        ...prev.metrics,
        {
          metric_id: makeMetricId('metric', prev.metrics.map((m) => m.metric_id)),
          name: '',
          kind: defaultKind,
          field_id: defaultField,
          formula: '',
          aggregation: defaultAgg,
          description: '',
          unit: '',
          owner: '',
          aliasesText: '',
        },
      ],
    }));
  };

  const updateMetric = (index, patch) => {
    updateDraft((prev) => ({
      ...prev,
      metrics: prev.metrics.map((m, idx) => (idx === index ? { ...m, ...patch } : m)),
    }));
  };

  const replayHasNewer = Boolean(
    saveState.status === 'replayed'
    && saveState.model
    && activeSummary
    && activeSummary.latest_revision > saveState.model.model_revision,
  );

  if (!datasetId) {
    return (
      <section className="smb-empty-screen" aria-labelledby="smb-no-dataset-heading">
        <div className="smb-empty-screen__inner">
          <h1 id="smb-no-dataset-heading">Semantic Model Builder</h1>
          <p>Choose a saved Data Hub dataset to define its row grain, business dimensions, metrics, and named revisions.</p>
          <div className="smb-actions-row">
            {onChooseDataset && (
              <button type="button" className="smb-btn smb-btn--primary" onClick={onChooseDataset}>
                Choose dataset in Data Hub
              </button>
            )}
            {onBackToModel && (
              <button type="button" className="smb-btn" onClick={onBackToModel}>
                Return to Relationship canvas
              </button>
            )}
          </div>
        </div>
      </section>
    );
  }

  const datasetLabel = collection?.dataset?.name || datasetName || datasetId;
  const datasetRevLabel = collection?.dataset
    ? (collection.dataset.dataset_revision !== null ? `Dataset rev ${collection.dataset.dataset_revision}` : 'Legacy dataset')
    : '';
  const collectionReadiness = collection?.dependency_readiness;
  const hasSuggestions = Boolean(
    collection?.suggestions
    && (collection.suggestions.key_field_ids?.length || collection.suggestions.dimensions?.length || collection.suggestions.metrics?.length),
  );

  let draftStatusLabel = 'Unsaved draft';
  let draftStatusTone = 'neutral';
  if (isSavePending) {
    draftStatusLabel = 'Saving revision…';
    draftStatusTone = 'info';
  } else if (hasConflict) {
    draftStatusLabel = 'Revision conflict';
    draftStatusTone = 'error';
  } else if (saveState.status === 'failed') {
    draftStatusLabel = 'Save failed';
    draftStatusTone = 'error';
  } else if (isHistorical) {
    draftStatusLabel = `Historical · Rev ${loadedModel.model_revision} of ${latestRevisionForModel}`;
    draftStatusTone = 'warning';
  } else if (hasServerDrift) {
    draftStatusLabel = 'Dataset changed · Rebind required';
    draftStatusTone = 'warning';
  } else if (saveState.status === 'replayed' && !isDirty) {
    draftStatusLabel = `Replay confirmed · Rev ${saveState.model?.model_revision}`;
    draftStatusTone = 'success';
  } else if (loadedModel && !isDirty) {
    draftStatusLabel = `Saved · Rev ${loadedModel.model_revision}`;
    draftStatusTone = 'success';
  } else if (validation.status === 'valid' && !validation.stale) {
    draftStatusLabel = validation.diagnostics.length ? 'Validated with warnings' : 'Validated';
    draftStatusTone = 'success';
  } else if (validation.status === 'invalid') {
    draftStatusLabel = 'Validation errors';
    draftStatusTone = 'error';
  } else if (loadedModel && isDirty) {
    draftStatusLabel = `Unsaved edits · Base rev ${loadedModel.model_revision}`;
    draftStatusTone = 'info';
  }

  return (
    <section className="smb" aria-labelledby="smb-heading">
      <div className="smb-sr-only" role="status" aria-live="polite">{announcement}</div>

      <aside className="smb-rail" aria-label="Dataset and saved semantic models">
        <div className="smb-rail__section smb-dataset-box">
          <div className="smb-rail__eyebrow">Selected dataset</div>
          <h2 id="smb-heading" className="smb-dataset-box__name">{datasetLabel}</h2>
          <div className="smb-dataset-box__meta">
            <code>{datasetId}</code>
            {datasetRevLabel && <span>{datasetRevLabel}</span>}
          </div>
          {collectionReadiness && (
            <div className={`smb-readiness smb-readiness--${collectionReadiness.status}`}>
              <span className="smb-readiness__square" aria-hidden="true" />
              <span>{READINESS_LABELS[collectionReadiness.status] || collectionReadiness.status}</span>
            </div>
          )}
          <div className="smb-rail__links">
            {onChooseDataset && (
              <button type="button" className="smb-link-btn" onClick={onChooseDataset}>Change dataset</button>
            )}
            <button type="button" className="smb-link-btn" onClick={() => loadCollection(datasetId)} disabled={collectionStatus === 'loading'}>
              Reload
            </button>
          </div>
        </div>

        <div className="smb-rail__section smb-models-section">
          <div className="smb-rail__header">
            <h3>Saved models</h3>
            <button type="button" className="smb-btn smb-btn--compact" onClick={() => startNewModel()} disabled={!canAuthor}>
              New model
            </button>
          </div>

          {collectionStatus === 'loading' && !collection && (
            <p className="smb-muted" role="status">Loading semantic models…</p>
          )}
          {collectionStatus === 'ready' && models.length === 0 && (
            <p className="smb-muted">No saved models yet for this dataset.</p>
          )}
          {models.length > 0 && (
            <ul className="smb-model-list" aria-label="Saved semantic models">
              {models.map((item) => {
                const isActive = item.model_id === selectedModelId;
                return (
                  <li key={item.model_id}>
                    <button
                      type="button"
                      className={`smb-model-item${isActive ? ' is-active' : ''}`}
                      aria-current={isActive ? 'true' : undefined}
                      onClick={() => loadModelRevision(item.model_id, null)}
                    >
                      <span className="smb-model-item__name">{item.name}</span>
                      <span className="smb-model-item__meta">
                        Rev {item.latest_revision} · {formatTime(item.saved_at)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {fields.length > 0 && (
          <details className="smb-rail__section smb-schema-ref">
            <summary>Dataset fields ({fields.length})</summary>
            <ul className="smb-schema-list">
              {fields.map((field) => (
                <li key={field.field_id}>
                  <span className="smb-schema-list__name">{field.name}</span>
                  <code className="smb-schema-list__type">{field.data_type}</code>
                </li>
              ))}
            </ul>
          </details>
        )}
      </aside>

      <div className="smb-main">
        <header className="smb-toolbar">
          <div className="smb-toolbar__title">
            <div className="smb-toolbar__heading-row">
              <h3>{loadedModel ? loadedModel.definition.name : 'New semantic model'}</h3>
              {loadedModel && latestRevisionForModel && (
                <label className="smb-rev-picker">
                  <span className="smb-sr-only">Model revision</span>
                  <select
                    aria-label="Model revision"
                    value={selectedRevision ?? loadedModel.model_revision}
                    onChange={(event) => loadModelRevision(loadedModel.model_id, Number(event.target.value))}
                    disabled={modelStatus === 'loading' || isSavePending}
                  >
                    {Array.from({ length: latestRevisionForModel }, (_, idx) => latestRevisionForModel - idx).map((rev) => (
                      <option key={rev} value={rev}>
                        Revision {rev}{rev === latestRevisionForModel ? ' (latest)' : ''}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <div className={`smb-state-line smb-state-line--${draftStatusTone}`} role="status">
              <span>{draftStatusLabel}</span>
              {loadedModel?.saved_at && <span className="smb-state-line__sub">Saved {formatTime(loadedModel.saved_at)}</span>}
            </div>
          </div>

          <div className="smb-toolbar__actions">
            {onBackToModel && (
              <button type="button" className="smb-btn" onClick={onBackToModel}>Back to canvas</button>
            )}
            <button
              type="button"
              className="smb-btn"
              onClick={handleValidate}
              disabled={isFormReadOnly || isSavePending || hasServerDrift || validation.status === 'pending'}
            >
              {validation.status === 'pending' ? 'Validating…' : 'Validate'}
            </button>
            {retryableSave ? (
              <button type="button" className="smb-btn smb-btn--primary" onClick={handleRetrySave} disabled={isSavePending}>
                {isSavePending ? 'Retrying…' : 'Retry save'}
              </button>
            ) : (
              <button
                type="button"
                className="smb-btn smb-btn--primary"
                onClick={handleSave}
                disabled={isFormReadOnly || isSavePending || hasConflict || hasServerDrift || needsRebindValidation}
              >
                {isSavePending ? 'Saving…' : (loadedModel ? 'Save revision' : 'Save model')}
              </button>
            )}
          </div>
        </header>

        <div className="smb-workspace">
          {collectionStatus === 'loading' && !collection && (
            <div className="smb-banner smb-banner--info" role="status">Loading dataset schema and semantic models…</div>
          )}

          {collectionStatus === 'error' && (
            <div className="smb-banner smb-banner--error" role="alert">
              <p>{collectionError}</p>
              <button type="button" className="smb-btn smb-btn--compact" onClick={() => loadCollection(datasetId)}>
                Retry load
              </button>
            </div>
          )}

          {modelStatus === 'loading' && (
            <div className="smb-banner smb-banner--info" role="status">Loading selected model revision…</div>
          )}

          {modelStatus === 'error' && (
            <div className="smb-banner smb-banner--error" role="alert">
              <p>{modelError}</p>
            </div>
          )}

          {collectionReadiness && collectionReadiness.status !== 'ready' && (
            <div className="smb-banner smb-banner--warning" role="alert">
              <div>
                <strong>{READINESS_LABELS[collectionReadiness.status] || 'Authoring unavailable'}</strong>
                <p>{collectionReadiness.message}</p>
              </div>
              {collectionReadiness.status === 'changed' && (
                <button type="button" className="smb-btn smb-btn--compact" onClick={handleRebindDataset}>
                  Reload dataset
                </button>
              )}
            </div>
          )}

          {isHistorical && loadedModel && (
            <div className="smb-banner smb-banner--warning" role="status">
              <div>
                <strong>Viewing historical revision {loadedModel.model_revision} of {latestRevisionForModel}</strong>
                <p>Earlier revisions remain read-only so you cannot silently append over a newer revision.</p>
              </div>
              <div className="smb-actions-row">
                <button
                  type="button"
                  className="smb-btn smb-btn--compact"
                  onClick={() => loadModelRevision(loadedModel.model_id, latestRevisionForModel)}
                >
                  Open latest (rev {latestRevisionForModel})
                </button>
                {canAuthor && (
                  <button
                    type="button"
                    className="smb-btn smb-btn--compact"
                    onClick={() => startNewModel(draftFromDefinition(loadedModel.definition))}
                  >
                    Copy to new model
                  </button>
                )}
              </div>
            </div>
          )}

          {hasServerDrift && loadedModel && (
            <div className="smb-banner smb-banner--warning" role="alert">
              <div>
                <strong>Dependency drift detected on reopen</strong>
                <p>
                  {modelReadiness?.message
                    || `Model revision ${loadedModel.model_revision} is anchored to dataset revision ${loadedModel.dataset?.dataset_revision ?? 'legacy'}, while the catalog is at ${collection?.dataset?.dataset_revision ?? 'legacy'}.`}
                </p>
              </div>
              {(!modelReadiness || modelReadiness.status === 'changed' || modelReadiness.status === 'ready') && (
                <button type="button" className="smb-btn smb-btn--compact" onClick={handleRebindDataset}>
                  Reload dataset &amp; rebind draft
                </button>
              )}
            </div>
          )}

          {needsRebindValidation && !hasServerDrift && (
            <div className="smb-banner smb-banner--info" role="status">
              <div>
                <strong>Dataset identity reloaded</strong>
                <p>Validate this rebound draft against the current dataset before saving a new revision.</p>
              </div>
              <button type="button" className="smb-btn smb-btn--compact" onClick={handleValidate} disabled={validation.status === 'pending'}>
                Validate now
              </button>
            </div>
          )}

          {hasConflict && saveState.conflict && (
            <div className="smb-banner smb-banner--error" role="alert">
              <div>
                <strong>Version conflict ({saveState.conflict.code})</strong>
                <p>{saveState.conflict.message}</p>
              </div>
              <div className="smb-actions-row">
                <button type="button" className="smb-btn smb-btn--compact" onClick={handleRefreshForConflict}>
                  Refresh latest &amp; keep edits
                </button>
                {selectedModelId && (
                  <button
                    type="button"
                    className="smb-btn smb-btn--compact"
                    onClick={() => loadModelRevision(selectedModelId, null, { preserveDraft: false })}
                  >
                    Reopen server revision
                  </button>
                )}
              </div>
            </div>
          )}

          {saveState.status === 'failed' && (
            <div className="smb-banner smb-banner--error" role="alert">
              <div>
                <strong>Save failed</strong>
                <p>{saveState.message}</p>
              </div>
              {retryableSave && (
                <button type="button" className="smb-btn smb-btn--compact" onClick={handleRetrySave} disabled={isSavePending}>
                  Retry save
                </button>
              )}
            </div>
          )}

          {(saveState.status === 'saved' || saveState.status === 'replayed') && (
            <div className="smb-banner smb-banner--success" role="status">
              <div>
                <strong>{saveState.status === 'replayed' ? 'Replay receipt' : 'Saved'}</strong>
                <p>{saveState.message}</p>
                {replayHasNewer && (
                  <p>A newer revision (Revision {activeSummary.latest_revision}) exists on the server.</p>
                )}
              </div>
              {replayHasNewer && (
                <button
                  type="button"
                  className="smb-btn smb-btn--compact"
                  onClick={() => loadModelRevision(saveState.model.model_id, activeSummary.latest_revision)}
                >
                  Load latest (rev {activeSummary.latest_revision})
                </button>
              )}
            </div>
          )}

          {validation.message && (
            <div
              className={`smb-banner smb-banner--${validation.status === 'valid' ? 'success' : 'error'}`}
              role={validation.status === 'valid' ? 'status' : 'alert'}
            >
              <div>
                <strong>{validation.status === 'valid' ? 'Validation passed' : 'Validation issues'}</strong>
                <p>{validation.message}{validation.stale ? ' (Draft modified since last check.)' : ''}</p>
              </div>
            </div>
          )}

          {collectionStatus === 'ready' && (
            <div className="smb-editor-body">
              {!loadedModel && canAuthor && hasSuggestions && (
                <div className="smb-suggestions-bar">
                  <div>
                    <strong>Inferred starting point</strong>
                    <span>
                      Sampled from {collection.suggestions.sample_rows} rows: {collection.suggestions.key_field_ids.length} key
                      {' · '}{collection.suggestions.dimensions.length} dimensions
                      {' · '}{collection.suggestions.metrics.length} metrics
                    </span>
                  </div>
                  <button type="button" className="smb-btn smb-btn--compact" onClick={applySuggestions}>
                    Apply suggestions
                  </button>
                </div>
              )}

              <section className="smb-section" aria-labelledby="smb-sec-identity">
                <h4 id="smb-sec-identity" className="smb-section__title">Model identity</h4>
                <InlineDiagnostics items={diagGroups.root} />
                <div className="smb-grid-2">
                  <div className="smb-field">
                    <label htmlFor="smb-model-name">Model name</label>
                    <input
                      id="smb-model-name"
                      type="text"
                      maxLength={120}
                      placeholder="e.g., Order margins"
                      value={draft.name}
                      onChange={(e) => updateDraft((prev) => ({ ...prev, name: e.target.value }))}
                      disabled={isFormReadOnly}
                      aria-invalid={diagGroups.root.some((d) => d.path === '/name' && d.severity === 'error')}
                    />
                  </div>
                  <div className="smb-field">
                    <label htmlFor="smb-model-desc">Description</label>
                    <input
                      id="smb-model-desc"
                      type="text"
                      maxLength={1000}
                      placeholder="Optional business context for this model"
                      value={draft.description}
                      onChange={(e) => updateDraft((prev) => ({ ...prev, description: e.target.value }))}
                      disabled={isFormReadOnly}
                    />
                  </div>
                </div>
              </section>

              <section className="smb-section" aria-labelledby="smb-sec-fact">
                <h4 id="smb-sec-fact" className="smb-section__title">Fact grain &amp; key fields</h4>
                <InlineDiagnostics items={diagGroups.fact} />
                <div className="smb-field">
                  <label htmlFor="smb-fact-grain">Row grain</label>
                  <input
                    id="smb-fact-grain"
                    type="text"
                    maxLength={160}
                    placeholder="What does one row represent? e.g., One row per order line"
                    value={draft.fact.grain}
                    onChange={(e) => updateDraft((prev) => ({ ...prev, fact: { ...prev.fact, grain: e.target.value } }))}
                    disabled={isFormReadOnly}
                    aria-invalid={diagGroups.fact.some((d) => d.path === '/fact/grain' && d.severity === 'error')}
                  />
                </div>
                <fieldset className="smb-fieldset" disabled={isFormReadOnly}>
                  <legend>Key fields ({draft.fact.key_field_ids.length} selected)</legend>
                  {fields.length === 0 ? (
                    <p className="smb-muted">No dataset fields available.</p>
                  ) : (
                    <div className="smb-key-grid">
                      {fields.map((field) => {
                        const checked = draft.fact.key_field_ids.includes(field.field_id);
                        return (
                          <label key={field.field_id} className={`smb-key-option${checked ? ' is-checked' : ''}`}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleKeyField(field.field_id)}
                            />
                            <span className="smb-key-option__name">{field.name}</span>
                            <code className="smb-key-option__type">{field.data_type}</code>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </fieldset>
              </section>

              <section className="smb-section" aria-labelledby="smb-sec-dims">
                <div className="smb-section__header">
                  <h4 id="smb-sec-dims" className="smb-section__title">Dimensions ({draft.dimensions.length})</h4>
                  {!isFormReadOnly && unusedDimensionFields.length > 0 && (
                    <div className="smb-inline-add">
                      <select
                        aria-label="Field to add as dimension"
                        value={dimensionToAdd || unusedDimensionFields[0].field_id}
                        onChange={(e) => setDimensionToAdd(e.target.value)}
                      >
                        {unusedDimensionFields.map((field) => (
                          <option key={field.field_id} value={field.field_id}>
                            {field.name} ({field.data_type})
                          </option>
                        ))}
                      </select>
                      <button type="button" className="smb-btn smb-btn--compact" onClick={addDimension}>
                        Add dimension
                      </button>
                    </div>
                  )}
                </div>
                <InlineDiagnostics items={diagGroups.dimensionsRoot} />
                {draft.dimensions.length === 0 ? (
                  <p className="smb-muted">No dimensions defined yet.</p>
                ) : (
                  <div className="smb-rows">
                    {draft.dimensions.map((dim, idx) => {
                      const field = fieldById.get(dim.field_id);
                      const rowDiags = diagGroups.dimensions[idx];
                      return (
                        <div key={`${dim.field_id}-${idx}`} className="smb-row-band">
                          <div className="smb-dim-row">
                            <div className="smb-field">
                              <label>Source field</label>
                              <div className="smb-readonly-val" title={dim.field_id}>
                                {field ? field.name : dim.field_id}
                                {field && <code>{field.data_type}</code>}
                              </div>
                            </div>
                            <div className="smb-field">
                              <label htmlFor={`smb-dim-name-${idx}`}>Dimension name</label>
                              <input
                                id={`smb-dim-name-${idx}`}
                                type="text"
                                maxLength={120}
                                value={dim.name}
                                onChange={(e) => updateDraft((prev) => ({
                                  ...prev,
                                  dimensions: prev.dimensions.map((item, i) => (i === idx ? { ...item, name: e.target.value } : item)),
                                }))}
                                disabled={isFormReadOnly}
                              />
                            </div>
                            <div className="smb-field">
                              <label htmlFor={`smb-dim-desc-${idx}`}>Description</label>
                              <input
                                id={`smb-dim-desc-${idx}`}
                                type="text"
                                maxLength={1000}
                                placeholder="Optional"
                                value={dim.description}
                                onChange={(e) => updateDraft((prev) => ({
                                  ...prev,
                                  dimensions: prev.dimensions.map((item, i) => (i === idx ? { ...item, description: e.target.value } : item)),
                                }))}
                                disabled={isFormReadOnly}
                              />
                            </div>
                            {!isFormReadOnly && (
                              <button
                                type="button"
                                className="smb-btn smb-btn--danger smb-btn--compact"
                                aria-label={`Remove dimension ${dim.name || idx + 1}`}
                                onClick={() => updateDraft((prev) => ({
                                  ...prev,
                                  dimensions: prev.dimensions.filter((_, i) => i !== idx),
                                }))}
                              >
                                Remove
                              </button>
                            )}
                          </div>
                          <InlineDiagnostics items={rowDiags} />
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              <section className="smb-section" aria-labelledby="smb-sec-metrics">
                <div className="smb-section__header">
                  <h4 id="smb-sec-metrics" className="smb-section__title">Metrics ({draft.metrics.length})</h4>
                  {!isFormReadOnly && (
                    <button type="button" className="smb-btn smb-btn--compact" onClick={addMetric}>
                      Add metric
                    </button>
                  )}
                </div>
                <InlineDiagnostics items={diagGroups.metricsRoot} />
                {draft.metrics.length === 0 ? (
                  <p className="smb-muted">No metrics defined yet.</p>
                ) : (
                  <div className="smb-rows">
                    {draft.metrics.map((metric, idx) => {
                      const rowDiags = diagGroups.metrics[idx];
                      const metricKinds = capabilities.metric_kinds.length
                        ? capabilities.metric_kinds
                        : ['column_aggregation', 'derived_formula', 'count_rows'];
                      const aggregations = capabilities.aggregations.length
                        ? capabilities.aggregations
                        : ['sum', 'mean', 'min', 'max', 'count', 'nunique'];
                      return (
                        <div key={metric.metric_id} className="smb-row-band">
                          <div className="smb-metric-row">
                            <div className="smb-field">
                              <label htmlFor={`smb-metric-name-${idx}`}>Metric name</label>
                              <input
                                id={`smb-metric-name-${idx}`}
                                type="text"
                                maxLength={120}
                                placeholder="e.g., Margin"
                                value={metric.name}
                                onChange={(e) => updateMetric(idx, { name: e.target.value })}
                                disabled={isFormReadOnly}
                              />
                            </div>
                            <div className="smb-field">
                              <label htmlFor={`smb-metric-kind-${idx}`}>Kind</label>
                              <select
                                id={`smb-metric-kind-${idx}`}
                                value={metric.kind}
                                onChange={(e) => {
                                  const nextKind = e.target.value;
                                  updateMetric(idx, {
                                    kind: nextKind,
                                    aggregation: nextKind === 'count_rows' ? 'count' : (metric.aggregation || aggregations[0]),
                                  });
                                }}
                                disabled={isFormReadOnly}
                              >
                                {metricKinds.map((kind) => (
                                  <option key={kind} value={kind}>{METRIC_KIND_LABELS[kind] || kind}</option>
                                ))}
                              </select>
                            </div>
                            <div className="smb-field">
                              <label htmlFor={`smb-metric-agg-${idx}`}>Aggregation</label>
                              <select
                                id={`smb-metric-agg-${idx}`}
                                value={metric.kind === 'count_rows' ? 'count' : metric.aggregation}
                                onChange={(e) => updateMetric(idx, { aggregation: e.target.value })}
                                disabled={isFormReadOnly || metric.kind === 'count_rows'}
                              >
                                {(metric.kind === 'count_rows' ? ['count'] : aggregations).map((agg) => (
                                  <option key={agg} value={agg}>{AGGREGATION_LABELS[agg] || agg}</option>
                                ))}
                              </select>
                            </div>
                            {metric.kind === 'column_aggregation' && (
                              <div className="smb-field">
                                <label htmlFor={`smb-metric-field-${idx}`}>Field</label>
                                <select
                                  id={`smb-metric-field-${idx}`}
                                  value={metric.field_id}
                                  onChange={(e) => updateMetric(idx, { field_id: e.target.value })}
                                  disabled={isFormReadOnly}
                                >
                                  <option value="">Select field…</option>
                                  {fields.map((field) => (
                                    <option key={field.field_id} value={field.field_id}>
                                      {field.name} ({field.data_type})
                                    </option>
                                  ))}
                                </select>
                              </div>
                            )}
                            {metric.kind === 'count_rows' && (
                              <div className="smb-field">
                                <label>Target</label>
                                <div className="smb-readonly-val">All rows in fact</div>
                              </div>
                            )}
                            {!isFormReadOnly && (
                              <button
                                type="button"
                                className="smb-btn smb-btn--danger smb-btn--compact"
                                aria-label={`Remove metric ${metric.name || idx + 1}`}
                                onClick={() => updateDraft((prev) => ({
                                  ...prev,
                                  metrics: prev.metrics.filter((_, i) => i !== idx),
                                }))}
                              >
                                Remove
                              </button>
                            )}
                          </div>

                          {metric.kind === 'derived_formula' && (
                            <div className="smb-formula-block">
                              <div className="smb-field">
                                <label htmlFor={`smb-metric-formula-${idx}`}>Formula (bracketed field IDs)</label>
                                <input
                                  id={`smb-metric-formula-${idx}`}
                                  type="text"
                                  maxLength={1024}
                                  placeholder="[field_id_a] - [field_id_b]"
                                  value={metric.formula}
                                  onChange={(e) => updateMetric(idx, { formula: e.target.value })}
                                  disabled={isFormReadOnly}
                                />
                              </div>
                              {!isFormReadOnly && fields.length > 0 && (
                                <div className="smb-formula-inserts" aria-label="Insert dataset field into formula">
                                  <span>Insert field:</span>
                                  {fields.map((field) => (
                                    <button
                                      key={field.field_id}
                                      type="button"
                                      className="smb-insert-btn"
                                      onClick={() => updateMetric(idx, {
                                        formula: metric.formula
                                          ? `${metric.formula} [${field.field_id}]`
                                          : `[${field.field_id}]`,
                                      })}
                                    >
                                      {field.name}
                                    </button>
                                  ))}
                                </div>
                              )}
                              {metric.formula && (
                                <div className="smb-formula-preview">
                                  <span>Readable formula:</span>
                                  <code>{previewFormula(metric.formula, fieldById)}</code>
                                </div>
                              )}
                            </div>
                          )}

                          <details className="smb-metric-meta">
                            <summary>Details (unit, owner, aliases, description)</summary>
                            <div className="smb-grid-2">
                              <div className="smb-field">
                                <label htmlFor={`smb-metric-unit-${idx}`}>Unit</label>
                                <input
                                  id={`smb-metric-unit-${idx}`}
                                  type="text"
                                  maxLength={80}
                                  placeholder="e.g., USD, %"
                                  value={metric.unit}
                                  onChange={(e) => updateMetric(idx, { unit: e.target.value })}
                                  disabled={isFormReadOnly}
                                />
                              </div>
                              <div className="smb-field">
                                <label htmlFor={`smb-metric-owner-${idx}`}>Owner</label>
                                <input
                                  id={`smb-metric-owner-${idx}`}
                                  type="text"
                                  maxLength={120}
                                  placeholder="e.g., Finance Analytics"
                                  value={metric.owner}
                                  onChange={(e) => updateMetric(idx, { owner: e.target.value })}
                                  disabled={isFormReadOnly}
                                />
                              </div>
                              <div className="smb-field">
                                <label htmlFor={`smb-metric-aliases-${idx}`}>Aliases (comma-separated)</label>
                                <input
                                  id={`smb-metric-aliases-${idx}`}
                                  type="text"
                                  placeholder="e.g., Gross margin, Profit"
                                  value={metric.aliasesText}
                                  onChange={(e) => updateMetric(idx, { aliasesText: e.target.value })}
                                  disabled={isFormReadOnly}
                                />
                              </div>
                              <div className="smb-field">
                                <label htmlFor={`smb-metric-desc-${idx}`}>Description</label>
                                <input
                                  id={`smb-metric-desc-${idx}`}
                                  type="text"
                                  maxLength={1000}
                                  value={metric.description}
                                  onChange={(e) => updateMetric(idx, { description: e.target.value })}
                                  disabled={isFormReadOnly}
                                />
                              </div>
                            </div>
                          </details>

                          <InlineDiagnostics items={rowDiags} />
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
