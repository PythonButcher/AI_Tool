import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import Modal from '@mui/material/Modal';
import { FaCheck, FaEye, FaQuestionCircle } from 'react-icons/fa';
import './DataCleaningForm.css';
import CloseButton from '../buttons/CloseButton';
import { DataContext, normalizeDatasetRows } from '../../context/DataContext';
import { useHelpOverlay } from '../../context/HelpOverlayContext';
import {
  TRANSFORM_LIBRARY,
  transformLookup,
  buildDefaultValues,
} from './cleaning_components/CleaningConstants';
import CleaningRibbon from './cleaning_components/CleaningRibbon';
import AppliedStepsList from './cleaning_components/AppliedStepsList';
import DataCleaningPreview from './cleaning_components/DataCleaningPreview';
import PreparationEditor from '../../features/ml_studio/PreparationEditor';

const API_URL = process.env.REACT_APP_API_URL || 'http://localhost:5000';
const PREVIEW_LIMIT = 100;

function previewColumns(rows, schema) {
  return Array.from(
    new Set([
      ...(schema ?? []).map((field) => field.name),
      ...rows.flatMap((row) => Object.keys(row ?? {})),
    ])
  );
}

function resolveDefaultTargetSourceId(members, preferredSourceId, primarySourceId) {
  if (Array.isArray(members) && members.length > 0) {
    if (
      preferredSourceId &&
      members.some((member) => member.source_id === preferredSourceId && member.eligible)
    ) {
      return preferredSourceId;
    }
    if (
      primarySourceId &&
      members.some((member) => member.source_id === primarySourceId && member.eligible)
    ) {
      return primarySourceId;
    }
    const firstEligible = members.find((member) => member.eligible);
    if (firstEligible) {
      return firstEligible.source_id;
    }
  }
  return preferredSourceId || primarySourceId || null;
}

function formatMemberOptionLabel(member) {
  const name = member.qualified_name || member.name || member.alias || member.source_id;
  const roleLabel = member.role === 'primary' ? 'Primary' : 'Lookup';
  if (!member.eligible) {
    return `${name} (${roleLabel} — Unavailable)`;
  }
  return `${name} (${roleLabel})`;
}

function extractConflictDetails(apiError) {
  if (!apiError || typeof apiError !== 'object') return null;
  const dependencies = Array.isArray(apiError.dependencies) ? apiError.dependencies : [];
  const relationshipIds = Array.isArray(apiError.relationship_ids) ? apiError.relationship_ids : [];
  const objectIds = Array.isArray(apiError.object_ids) ? apiError.object_ids : [];
  const metricIds = Array.isArray(apiError.metric_ids) ? apiError.metric_ids : [];
  const dependencyImpact = apiError.dependency_impact || null;
  if (
    dependencies.length === 0 &&
    relationshipIds.length === 0 &&
    objectIds.length === 0 &&
    metricIds.length === 0 &&
    !dependencyImpact?.blocking
  ) {
    return null;
  }
  return {
    code: apiError.code || 'refine_dependency_conflict',
    message: apiError.message || 'These steps conflict with configured model dependencies.',
    dependencies,
    relationshipIds,
    objectIds,
    metricIds,
    dependencyImpact,
  };
}

function DataCleaningForm(props) {
  if (
    props.mlStudioMode &&
    (props.mlStudioOpeningContext?.base_etag || props.mlStudioOpeningContext?.preparation)
  ) {
    return (
      <PreparationEditor
        context={props.mlStudioOpeningContext}
        initialSteps={props.initialSteps || []}
        closeForm={props.closeForm}
        onFinished={props.onPreparationFinished}
      />
    );
  }
  return <LegacyDataCleaningForm {...props} />;
}

function LegacyDataCleaningForm({
  closeForm,
  setShowDataPreview,
  initialSteps = [],
  onApplyComplete,
  mlStudioMode,
  mlStudioOpeningContext,
  workingWorkspace,
  workingDatasetName,
  workspaceCapabilities = null,
  initialTargetSourceId = null,
  onWorkingRefine,
  onApplyingRefine,
  embedded = false,
  visible = true,
}) {
  const {
    uploadedData,
    fullData,
    cleanedData,
    setCleanedData,
    setSemanticModel,
    refreshSemanticModelFromDataset,
  } = React.useContext(DataContext);

  const refineMembers = useMemo(
    () =>
      Array.isArray(workspaceCapabilities?.refine_members)
        ? workspaceCapabilities.refine_members
        : [],
    [workspaceCapabilities]
  );
  const isMultiTable =
    refineMembers.length > 1 || workspaceCapabilities?.refine_mode === 'multi_table';
  const workspaceId = workingWorkspace?.workspace_id || null;
  const workspaceVersion = workingWorkspace?.version ?? null;
  const primarySourceId = workingWorkspace?.primary_source_id || null;

  const [selectedSourceId, setSelectedSourceId] = useState(() =>
    resolveDefaultTargetSourceId(refineMembers, initialTargetSourceId, primarySourceId)
  );
  const [pendingSwitchTarget, setPendingSwitchTarget] = useState(null);
  const [selectedCategory, setSelectedCategory] = useState(TRANSFORM_LIBRARY[0]?.category);
  const [selectedTransform, setSelectedTransform] = useState(null);
  const [formValues, setFormValues] = useState({});
  const [steps, setSteps] = useState(initialSteps);
  const [tableBaseline, setTableBaseline] = useState(null);
  const [loadingTarget, setLoadingTarget] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [loadRetryToken, setLoadRetryToken] = useState(0);
  const [previewResult, setPreviewResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [error, setError] = useState(null);
  const [conflictDetails, setConflictDetails] = useState(null);
  const [lastFailedAction, setLastFailedAction] = useState(null);
  const [success, setSuccess] = useState(null);
  const [editingId, setEditingId] = useState(null);

  const loadInFlightRef = useRef(null);
  const loadSeqRef = useRef(0);
  const refineInFlight = useRef(null);
  const refineSeqRef = useRef(0);
  const applyLockRef = useRef(false);
  const refinePreview = useRef(null);
  const refineOperation = useRef(null);
  const draftsByScopeRef = useRef({});
  const isMountedRef = useRef(true);
  const lastWorkspaceIdentityRef = useRef(`${workspaceId ?? ''}:${workspaceVersion ?? ''}:${initialTargetSourceId ?? ''}`);
  const { isHelpVisible, toggleHelp, closeHelp } = useHelpOverlay();

  const helpId = 'dataCleaning';

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      loadInFlightRef.current?.abort();
      loadInFlightRef.current = null;
      refineInFlight.current?.abort();
      refineInFlight.current = null;
      applyLockRef.current = false;
    };
  }, []);

  // Re-resolve the active target when the workspace identity or preferred post-apply target changes.
  useEffect(() => {
    const nextIdentity = `${workspaceId ?? ''}:${workspaceVersion ?? ''}:${initialTargetSourceId ?? ''}`;
    if (nextIdentity === lastWorkspaceIdentityRef.current) {
      if (
        selectedSourceId &&
        refineMembers.length > 0 &&
        !refineMembers.some((member) => member.source_id === selectedSourceId && member.eligible)
      ) {
        setSelectedSourceId(
          resolveDefaultTargetSourceId(refineMembers, initialTargetSourceId, primarySourceId)
        );
      }
      return;
    }
    lastWorkspaceIdentityRef.current = nextIdentity;
    const nextTarget = resolveDefaultTargetSourceId(
      refineMembers,
      initialTargetSourceId,
      primarySourceId
    );
    loadInFlightRef.current?.abort();
    loadInFlightRef.current = null;
    loadSeqRef.current += 1;
    refineInFlight.current?.abort();
    refineInFlight.current = null;
    refineSeqRef.current += 1;
    applyLockRef.current = false;
    refinePreview.current = null;
    refineOperation.current = null;
    setSelectedSourceId(nextTarget);
    setPendingSwitchTarget(null);
    setSteps([]);
    setSelectedTransform(null);
    setEditingId(null);
    setPreviewResult(null);
    setTableBaseline(null);
    setLoadError(null);
    setLoadingTarget(false);
    setLoading(false);
    setIsApplying(false);
    setError(null);
    setConflictDetails(null);
    setLastFailedAction(null);
    setSuccess(null);
  }, [workspaceId, workspaceVersion, initialTargetSourceId, primarySourceId, refineMembers, selectedSourceId]);

  const activeSourceId = selectedSourceId || primarySourceId || null;
  const activeScopeKey = `${workspaceId ?? 'local'}:${workspaceVersion ?? 0}:${activeSourceId ?? 'none'}`;
  const activeScopeKeyRef = useRef(activeScopeKey);
  activeScopeKeyRef.current = activeScopeKey;

  const selectedMember = useMemo(
    () => refineMembers.find((member) => member.source_id === activeSourceId) || null,
    [refineMembers, activeSourceId]
  );
  const unavailableMembers = useMemo(
    () => refineMembers.filter((member) => !member.eligible),
    [refineMembers]
  );

  const sourceRows = useMemo(
    () => normalizeDatasetRows(cleanedData ?? fullData ?? uploadedData),
    [cleanedData, fullData, uploadedData]
  );
  const sourcePreview = useMemo(() => sourceRows.slice(0, PREVIEW_LIMIT), [sourceRows]);
  const schema = uploadedData?.schema ?? uploadedData?.source?.schema;
  const sourceColumns = useMemo(() => previewColumns(sourcePreview, schema), [sourcePreview, schema]);
  const datasetName =
    workingDatasetName || uploadedData?.source?.name || uploadedData?.semantic_model?.dataset?.name;
  const selectedTableLabel =
    selectedMember?.qualified_name || selectedMember?.name || datasetName || 'Current dataset';

  // Multi-table and saved-model workspaces load the selected table's raw unprefixed snapshot via steps: [].
  const needsTargetLoad =
    visible &&
    !mlStudioMode &&
    Boolean(workspaceId && activeSourceId) &&
    (isMultiTable || workspaceCapabilities?.save_kind === 'model');

  useEffect(() => {
    if (!needsTargetLoad) {
      loadInFlightRef.current?.abort();
      loadInFlightRef.current = null;
      setLoadingTarget(false);
      setLoadError(null);
      return undefined;
    }

    const scopeAtStart = activeScopeKey;
    const seq = ++loadSeqRef.current;
    loadInFlightRef.current?.abort();
    const controller = new AbortController();
    loadInFlightRef.current = controller;
    setLoadingTarget(true);
    setLoadError(null);

    axios
      .post(
        `${API_URL}/api/datahub/refine-preview`,
        {
          workspace_id: workspaceId,
          workspace_version: workspaceVersion,
          source_id: activeSourceId,
          steps: [],
        },
        { signal: controller.signal }
      )
      .then(({ data }) => {
        if (
          !isMountedRef.current ||
          controller.signal.aborted ||
          seq !== loadSeqRef.current ||
          activeScopeKeyRef.current !== scopeAtStart
        ) {
          return;
        }
        const rows = Array.isArray(data?.preview) ? data.preview : [];
        const loadedSchema = Array.isArray(data?.schema) ? data.schema : [];
        setTableBaseline({
          scopeKey: scopeAtStart,
          rows,
          rowCount: data?.row_count ?? rows.length,
          schema: loadedSchema,
          columns: previewColumns(rows, loadedSchema),
          sourceFingerprint: data?.source_fingerprint,
          target: data?.target || null,
          dependencyImpact: data?.dependency_impact || null,
        });
        setLoadError(null);
        setLastFailedAction((prev) => (prev === 'load' ? null : prev));
      })
      .catch((err) => {
        if (
          !isMountedRef.current ||
          controller.signal.aborted ||
          seq !== loadSeqRef.current ||
          activeScopeKeyRef.current !== scopeAtStart
        ) {
          return;
        }
        setLoadError(
          err.response?.data?.error?.message ||
            err.message ||
            `Could not load ${selectedTableLabel}.`
        );
        setLastFailedAction('load');
      })
      .finally(() => {
        if (
          isMountedRef.current &&
          !controller.signal.aborted &&
          seq === loadSeqRef.current &&
          activeScopeKeyRef.current === scopeAtStart
        ) {
          loadInFlightRef.current = null;
          setLoadingTarget(false);
        }
      });

    return () => {
      controller.abort();
      if (loadInFlightRef.current === controller) {
        loadInFlightRef.current = null;
      }
    };
  }, [
    needsTargetLoad,
    activeScopeKey,
    workspaceId,
    workspaceVersion,
    activeSourceId,
    selectedTableLabel,
    loadRetryToken,
  ]);

  useEffect(() => {
    setLoading(false);
    return () => {
      refineInFlight.current?.abort();
      refineInFlight.current = null;
      refineSeqRef.current += 1;
      applyLockRef.current = false;
    };
  }, [sourceRows, activeScopeKey]);

  const currentBaseline =
    needsTargetLoad && tableBaseline?.scopeKey === activeScopeKey ? tableBaseline : null;

  const baseRows = needsTargetLoad ? currentBaseline?.rows ?? [] : sourcePreview;
  const baseColumns = needsTargetLoad ? currentBaseline?.columns ?? [] : sourceColumns;
  const baseTotalRows = needsTargetLoad ? currentBaseline?.rowCount ?? 0 : sourceRows.length;
  const hasReadyTargetData = needsTargetLoad
    ? Boolean(currentBaseline && !loadingTarget && !loadError && currentBaseline.rowCount > 0)
    : Boolean(sourceRows.length);

  const currentPreview =
    previewResult?.scopeKey === activeScopeKey &&
    previewResult?.recipe === steps &&
    (needsTargetLoad || previewResult.sourceRows === sourceRows)
      ? previewResult
      : null;

  const columns = currentPreview
    ? Array.from(new Set([...baseColumns, ...currentPreview.columns]))
    : baseColumns;
  const hasDataset = Boolean(activeSourceId || uploadedData || sourceRows.length);

  const activeDependencyImpact =
    conflictDetails?.dependencyImpact ||
    currentPreview?.dependencyImpact ||
    null;

  const recordPreview = (rows, rowCount, resultSchema, extras = {}) => {
    setPreviewResult({
      scopeKey: extras.scopeKey || activeScopeKey,
      rows,
      rowCount,
      columns: previewColumns(rows, resultSchema),
      recipe: steps,
      sourceRows,
      sourceId: activeSourceId,
      workspaceVersion,
      sourceFingerprint: extras.sourceFingerprint,
      dependencyImpact: extras.dependencyImpact || null,
    });
  };

  const commitTargetSwitch = useCallback(
    (nextSourceId, keepCurrentSteps) => {
      if (applyLockRef.current) return;
      if (keepCurrentSteps && steps.length > 0) {
        draftsByScopeRef.current[activeScopeKey] = steps;
      } else {
        delete draftsByScopeRef.current[activeScopeKey];
      }

      loadInFlightRef.current?.abort();
      loadInFlightRef.current = null;
      loadSeqRef.current += 1;
      refineInFlight.current?.abort();
      refineInFlight.current = null;
      refineSeqRef.current += 1;
      refinePreview.current = null;
      refineOperation.current = null;

      const nextScopeKey = `${workspaceId ?? 'local'}:${workspaceVersion ?? 0}:${nextSourceId ?? 'none'}`;
      const restoredSteps = draftsByScopeRef.current[nextScopeKey] || [];
      setSelectedSourceId(nextSourceId);
      setPendingSwitchTarget(null);
      setSteps(restoredSteps);
      setSelectedTransform(null);
      setEditingId(null);
      setPreviewResult(null);
      setLoading(false);
      setError(null);
      setConflictDetails(null);
      setLastFailedAction(null);
      setSuccess(null);
    },
    [activeScopeKey, steps, workspaceId, workspaceVersion]
  );

  const handleTargetSelectionChange = (nextSourceId) => {
    if (!nextSourceId || nextSourceId === activeSourceId || applyLockRef.current) return;
    const nextMember = refineMembers.find((member) => member.source_id === nextSourceId);
    if (nextMember && !nextMember.eligible) return;

    if (steps.length > 0) {
      setPendingSwitchTarget({
        sourceId: nextSourceId,
        label: nextMember?.qualified_name || nextMember?.name || nextSourceId,
      });
      return;
    }
    commitTargetSwitch(nextSourceId, false);
  };

  const handleFieldChange = (name, value) => {
    setFormValues((prev) => ({ ...prev, [name]: value }));
  };

  const templateForField = (fieldName) => {
    const field = transformLookup[selectedTransform]?.fields?.find((f) => f.name === fieldName);
    if (!field) return {};
    if (field.type === 'conditions') return { column: '', operator: 'eq', value: '' };
    if (field.type === 'replacements') return { from: '', to: '' };
    if (field.type === 'aggregations') return { column: '', agg: 'sum', as: '' };
    if (field.type === 'sort-rules') return { column: '', direction: 'asc' };
    if (field.type === 'rename-map') return { from: '', to: '' };
    return {};
  };

  const handleArrayFieldChange = (fieldName, index, key, value) => {
    setFormValues((prev) => {
      const updated = [...(prev[fieldName] || [])];
      updated[index] = { ...updated[index], [key]: value };
      return { ...prev, [fieldName]: updated };
    });
  };

  const addRowToArrayField = (fieldName, template) => {
    setFormValues((prev) => ({ ...prev, [fieldName]: [...(prev[fieldName] || []), template] }));
  };

  const removeRowFromArrayField = (fieldName, index) => {
    setFormValues((prev) => {
      const updated = [...(prev[fieldName] || [])];
      updated.splice(index, 1);
      const fallback = templateForField(fieldName);
      return { ...prev, [fieldName]: updated.length ? updated : [fallback] };
    });
  };

  const addStep = () => {
    if (mlStudioMode || loading || !hasReadyTargetData) return;
    setError(null);
    setConflictDetails(null);
    setLastFailedAction(null);
    setSuccess(null);
    const active = transformLookup[selectedTransform];
    if (!active) return;
    const stepPayload = { type: active.type, label: active.label, params: formValues };
    if (editingId) {
      setSteps((prev) => prev.map((s) => (s.id === editingId ? { ...stepPayload, id: s.id } : s)));
      setEditingId(null);
      setSuccess('Step updated');
    } else {
      setSteps((prev) => [...prev, { ...stepPayload, id: Date.now() }]);
      setSuccess('Step added');
    }
  };

  const editStep = (step) => {
    if (mlStudioMode || loading) return;
    const category = TRANSFORM_LIBRARY.find((c) =>
      c.transforms.some((t) => t.type === step.type)
    )?.category;
    if (category) setSelectedCategory(category);
    setSelectedTransform(step.type);
    setFormValues(step.params);
    setEditingId(step.id);
    setError(null);
    setConflictDetails(null);
    setSuccess(null);
  };

  const deleteStep = (id) => {
    if (mlStudioMode || loading) return;
    setSuccess(null);
    setError(null);
    setConflictDetails(null);
    setSteps((prev) => prev.filter((s) => s.id !== id));
    if (editingId === id) {
      setEditingId(null);
      const active = transformLookup[selectedTransform];
      if (active) setFormValues(buildDefaultValues(active.fields));
    }
  };

  const moveStep = (index, direction) => {
    if (mlStudioMode || loading) return;
    setSuccess(null);
    setError(null);
    setConflictDetails(null);
    setSteps((prev) => {
      const newSteps = [...prev];
      const targetIndex = index + direction;
      if (targetIndex < 0 || targetIndex >= prev.length) return prev;
      const temp = newSteps[index];
      newSteps[index] = newSteps[targetIndex];
      newSteps[targetIndex] = temp;
      return newSteps;
    });
  };

  const renderField = (field) => {
    const value = formValues[field.name];
    switch (field.type) {
      case 'text':
        return (
          <input
            type="text"
            value={value || ''}
            onChange={(e) => handleFieldChange(field.name, e.target.value)}
          />
        );
      case 'number':
        return (
          <input
            type="number"
            value={value || 0}
            onChange={(e) => handleFieldChange(field.name, Number(e.target.value))}
          />
        );
      case 'checkbox':
        return (
          <div className="checkbox-wrapper">
            <input
              type="checkbox"
              checked={!!value}
              onChange={(e) => handleFieldChange(field.name, e.target.checked)}
            />
          </div>
        );
      case 'select':
        return (
          <select
            value={value ?? field.defaultValue ?? ''}
            onChange={(e) => handleFieldChange(field.name, e.target.value)}
          >
            {(field.options || []).map((opt) => (
              <option key={opt.value?.toString()} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        );
      case 'column':
        return (
          <select
            value={value || ''}
            onChange={(e) => handleFieldChange(field.name, e.target.value)}
          >
            <option value="">Select column</option>
            {columns.map((col) => (
              <option key={col} value={col}>
                {col}
              </option>
            ))}
          </select>
        );
      case 'column-multi':
        return (
          <select
            multiple
            value={value || []}
            onChange={(e) =>
              handleFieldChange(
                field.name,
                Array.from(e.target.selectedOptions).map((o) => o.value)
              )
            }
            className="multi-select"
          >
            {columns.map((col) => (
              <option key={col} value={col}>
                {col}
              </option>
            ))}
          </select>
        );
      case 'conditions':
        return (
          <div className="field-array">
            {(value || []).map((row, idx) => (
              <div className="field-array-row" key={`${field.name}-${idx}`}>
                <select
                  value={row.column || ''}
                  onChange={(e) => handleArrayFieldChange(field.name, idx, 'column', e.target.value)}
                >
                  <option value="">Column</option>
                  {columns.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
                <select
                  value={row.operator}
                  onChange={(e) =>
                    handleArrayFieldChange(field.name, idx, 'operator', e.target.value)
                  }
                >
                  <option value="eq">Equals</option>
                  <option value="neq">!=</option>
                  <option value="gt">&gt;</option>
                  <option value="gte">&gt;=</option>
                  <option value="lt">&lt;</option>
                  <option value="lte">&lt;=</option>
                  <option value="contains">Contains</option>
                  <option value="not_contains">!Contain</option>
                  <option value="in">In</option>
                  <option value="not_in">Not In</option>
                  <option value="startswith">Starts</option>
                  <option value="endswith">Ends</option>
                </select>
                <input
                  type="text"
                  value={row.value ?? ''}
                  placeholder="value"
                  onChange={(e) =>
                    handleArrayFieldChange(
                      field.name,
                      idx,
                      'value',
                      row.operator === 'in' || row.operator === 'not_in'
                        ? e.target.value.split(',').map((v) => v.trim())
                        : e.target.value
                    )
                  }
                />
                <button type="button" onClick={() => removeRowFromArrayField(field.name, idx)}>
                  ×
                </button>
              </div>
            ))}
            <button
              type="button"
              className="chip"
              onClick={() => addRowToArrayField(field.name, { column: '', operator: 'eq', value: '' })}
            >
              + Condition
            </button>
          </div>
        );
      case 'replacements':
        return (
          <div className="field-array">
            {(value || []).map((row, idx) => (
              <div className="field-array-row" key={`${field.name}-${idx}`}>
                <input
                  type="text"
                  placeholder="From"
                  value={row.from ?? ''}
                  onChange={(e) => handleArrayFieldChange(field.name, idx, 'from', e.target.value)}
                />
                <input
                  type="text"
                  placeholder="To"
                  value={row.to ?? ''}
                  onChange={(e) => handleArrayFieldChange(field.name, idx, 'to', e.target.value)}
                />
                <button type="button" onClick={() => removeRowFromArrayField(field.name, idx)}>
                  ×
                </button>
              </div>
            ))}
            <button
              type="button"
              className="chip"
              onClick={() => addRowToArrayField(field.name, { from: '', to: '' })}
            >
              + Replacement
            </button>
          </div>
        );
      case 'aggregations':
        return (
          <div className="field-array">
            {(value || []).map((row, idx) => (
              <div className="field-array-row" key={`${field.name}-${idx}`}>
                <select
                  value={row.column || ''}
                  onChange={(e) => handleArrayFieldChange(field.name, idx, 'column', e.target.value)}
                >
                  <option value="">Column</option>
                  {columns.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
                <select
                  value={row.agg || 'sum'}
                  onChange={(e) => handleArrayFieldChange(field.name, idx, 'agg', e.target.value)}
                >
                  <option value="sum">Sum</option>
                  <option value="mean">Mean</option>
                  <option value="count">Count</option>
                  <option value="max">Max</option>
                  <option value="min">Min</option>
                </select>
                <input
                  type="text"
                  placeholder="Alias"
                  value={row.as ?? ''}
                  onChange={(e) => handleArrayFieldChange(field.name, idx, 'as', e.target.value)}
                />
                <button type="button" onClick={() => removeRowFromArrayField(field.name, idx)}>
                  ×
                </button>
              </div>
            ))}
            <button
              type="button"
              className="chip"
              onClick={() => addRowToArrayField(field.name, { column: '', agg: 'sum', as: '' })}
            >
              + Aggregation
            </button>
          </div>
        );
      case 'sort-rules':
        return (
          <div className="field-array">
            {(value || []).map((row, idx) => (
              <div className="field-array-row" key={`${field.name}-${idx}`}>
                <select
                  value={row.column || ''}
                  onChange={(e) => handleArrayFieldChange(field.name, idx, 'column', e.target.value)}
                >
                  <option value="">Column</option>
                  {columns.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
                <select
                  value={row.direction || 'asc'}
                  onChange={(e) =>
                    handleArrayFieldChange(field.name, idx, 'direction', e.target.value)
                  }
                >
                  <option value="asc">Asc</option>
                  <option value="desc">Desc</option>
                </select>
                <button type="button" onClick={() => removeRowFromArrayField(field.name, idx)}>
                  ×
                </button>
              </div>
            ))}
            <button
              type="button"
              className="chip"
              onClick={() => addRowToArrayField(field.name, { column: '', direction: 'asc' })}
            >
              + Sort Rule
            </button>
          </div>
        );
      case 'rename-map':
        return (
          <div className="field-array">
            {(value || []).map((row, idx) => (
              <div className="field-array-row" key={`${field.name}-${idx}`}>
                <select
                  value={row.from || ''}
                  onChange={(e) => handleArrayFieldChange(field.name, idx, 'from', e.target.value)}
                >
                  <option value="">Column</option>
                  {columns.map((col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  placeholder="New name"
                  value={row.to ?? ''}
                  onChange={(e) => handleArrayFieldChange(field.name, idx, 'to', e.target.value)}
                />
                <button type="button" onClick={() => removeRowFromArrayField(field.name, idx)}>
                  ×
                </button>
              </div>
            ))}
            <button
              type="button"
              className="chip"
              onClick={() => addRowToArrayField(field.name, { from: '', to: '' })}
            >
              + Rename
            </button>
          </div>
        );
      case 'order-text':
        return (
          <textarea
            rows={2}
            placeholder="col1, col2, col3..."
            value={value || ''}
            onChange={(e) => handleFieldChange(field.name, e.target.value)}
          />
        );
      default:
        return null;
    }
  };

  const buildStepPayload = () =>
    steps.map(({ type, params }) => {
      if (type === 'rename_columns') {
        const mapping = {};
        (params.mappings || []).forEach((m) => {
          if (m.from && m.to) mapping[m.from] = m.to;
        });
        return { type, params: { mappings: mapping } };
      }
      if (type === 'reorder_columns') {
        const order = Array.isArray(params.order)
          ? params.order
          : (params.order || '')
              .split(',')
              .map((c) => c.trim())
              .filter(Boolean);
        return { type, params: { order } };
      }
      if (type === 'remove_duplicates') {
        const keep =
          params.keep === 'false' || params.keep === false ? false : params.keep || 'first';
        return { type, params: { ...params, keep } };
      }
      if (type === 'replace_values') {
        const replacements = (params.replacements || []).filter(
          (r) => r.from !== undefined && r.from !== ''
        );
        return { type, params: { ...params, replacements } };
      }
      if (type === 'split_column') {
        const newColumns =
          typeof params.new_columns === 'string'
            ? params.new_columns
                .split(',')
                .map((c) => c.trim())
                .filter(Boolean)
            : params.new_columns;
        return { type, params: { ...params, new_columns: newColumns } };
      }
      return { type, params };
    });

  const runWorkingRefine = async (stepPayload, previewOnly) => {
    const scopeAtStart = activeScopeKey;
    const seq = ++refineSeqRef.current;
    const controller = new AbortController();
    refineInFlight.current = controller;

    const fields = {
      workspace_id: workingWorkspace.workspace_id,
      workspace_version: workingWorkspace.version,
      source_id: activeSourceId,
      steps: stepPayload,
    };
    const signature = JSON.stringify(fields);
    const fingerprint =
      refinePreview.current?.signature === signature
        ? refinePreview.current.fingerprint
        : currentBaseline?.sourceFingerprint;

    if (
      !previewOnly &&
      (refineOperation.current?.signature !== signature ||
        refineOperation.current?.fingerprint !== fingerprint)
    ) {
      refineOperation.current = {
        signature,
        fingerprint,
        id: window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`,
      };
    }

    const payload = previewOnly
      ? fields
      : {
          ...fields,
          request_id: refineOperation.current.id,
          ...(fingerprint && { source_fingerprint: fingerprint }),
        };
    const endpoint = previewOnly ? 'refine-preview' : 'refine-working';

    try {
      const { data } = await axios.post(`${API_URL}/api/datahub/${endpoint}`, payload, {
        signal: controller.signal,
      });
      if (
        !isMountedRef.current ||
        controller.signal.aborted ||
        seq !== refineSeqRef.current ||
        activeScopeKeyRef.current !== scopeAtStart
      ) {
        return;
      }
      if (previewOnly) {
        refinePreview.current = { signature, fingerprint: data.source_fingerprint };
        recordPreview(data.preview || [], data.row_count, data.schema, {
          scopeKey: scopeAtStart,
          sourceFingerprint: data.source_fingerprint,
          dependencyImpact: data.dependency_impact || null,
        });
        if (data.dependency_impact?.blocking) {
          setConflictDetails({
            code: 'preview_dependency_conflict',
            message: 'Applying these steps would break configured model dependencies.',
            dependencies: data.dependency_impact.errors || [],
            relationshipIds: (data.dependency_impact.relationships || [])
              .filter((item) => item.blocking)
              .map((item) => item.relationship_id),
            objectIds: (data.dependency_impact.business_objects || [])
              .filter((item) => item.blocking)
              .map((item) => item.object_id),
            metricIds: (data.dependency_impact.metrics || [])
              .filter((item) => item.blocking)
              .map((item) => item.metric_id),
            dependencyImpact: data.dependency_impact,
          });
          setSuccess(null);
        } else {
          setConflictDetails(null);
          setSuccess(isMultiTable ? `Preview updated for ${selectedTableLabel}` : 'Preview updated');
        }
        setLastFailedAction(null);
      } else {
        if (!data.workspace?.workspace_id || !data.analysis_context || !Array.isArray(data.full_data)) {
          throw new Error('Incomplete Refine result. Try again.');
        }
        delete draftsByScopeRef.current[scopeAtStart];
        refineOperation.current = null;
        refinePreview.current = null;
        setConflictDetails(null);
        setLastFailedAction(null);
        onWorkingRefine(data);
      }
    } catch (err) {
      if (
        !isMountedRef.current ||
        controller.signal.aborted ||
        seq !== refineSeqRef.current ||
        activeScopeKeyRef.current !== scopeAtStart
      ) {
        return;
      }
      const apiError = err.response?.data?.error;
      const conflict = extractConflictDetails(apiError);
      setConflictDetails(conflict);
      setError(apiError?.message || err.message || 'Failed to apply cleaning steps.');
      setLastFailedAction(previewOnly ? 'preview' : 'apply');
    } finally {
      if (!previewOnly) {
        applyLockRef.current = false;
      }
      if (refineInFlight.current === controller) {
        refineInFlight.current = null;
      }
      if (
        isMountedRef.current &&
        !controller.signal.aborted &&
        seq === refineSeqRef.current
      ) {
        setLoading(false);
        if (!previewOnly) setIsApplying(false);
      }
    }
  };

  const runCleaning = async (previewOnly = true) => {
    if (mlStudioMode || !hasReadyTargetData || steps.length === 0) return;
    if (applyLockRef.current || loading || refineInFlight.current) return;
    if (!previewOnly) {
      applyLockRef.current = true;
      setIsApplying(true);
    }
    setLoading(true);
    setError(null);
    setConflictDetails(null);
    setLastFailedAction(null);
    setSuccess(null);

    if (workingWorkspace && onWorkingRefine) {
      if (!previewOnly) onApplyingRefine?.(true);
      try {
        await runWorkingRefine(buildStepPayload(), previewOnly);
      } finally {
        if (!previewOnly) {
          applyLockRef.current = false;
          if (isMountedRef.current) setIsApplying(false);
          onApplyingRefine?.(false);
        }
      }
      return;
    }

    const scopeAtStart = activeScopeKey;
    const seq = ++refineSeqRef.current;
    const controller = new AbortController();
    refineInFlight.current = controller;
    try {
      const response = await axios.post(
        `${API_URL}/api/manual_cleaning`,
        {
          steps: buildStepPayload(),
          preview_only: previewOnly,
        },
        { signal: controller.signal }
      );
      if (
        !isMountedRef.current ||
        controller.signal.aborted ||
        seq !== refineSeqRef.current ||
        activeScopeKeyRef.current !== scopeAtStart
      ) {
        return;
      }
      const { preview, cleaned_data, semantic_model } = response.data;
      recordPreview(preview || [], response.data.row_count ?? cleaned_data?.length);
      if (!previewOnly) {
        setCleanedData(cleaned_data);
        if (semantic_model) {
          setSemanticModel(semantic_model);
        } else {
          refreshSemanticModelFromDataset(cleaned_data, {
            source: 'manual_cleaning_apply',
            preserveUserMetrics: true,
          });
        }
        setSuccess('Cleaning applied and dataset updated.');
        if (embedded) {
          setSteps([]);
          setEditingId(null);
          setSelectedTransform(null);
        }
        if (setShowDataPreview) setShowDataPreview(true);
        if (onApplyComplete) onApplyComplete();
      } else {
        setSuccess('Preview updated');
      }
    } catch (err) {
      if (
        !isMountedRef.current ||
        controller.signal.aborted ||
        seq !== refineSeqRef.current ||
        activeScopeKeyRef.current !== scopeAtStart
      ) {
        return;
      }
      setError(
        err.response?.data?.error?.message ||
          err.response?.data?.error ||
          err.message ||
          'Failed to apply cleaning steps.'
      );
      setLastFailedAction(previewOnly ? 'preview' : 'apply');
    } finally {
      if (!previewOnly) {
        applyLockRef.current = false;
      }
      if (refineInFlight.current === controller) {
        refineInFlight.current = null;
      }
      if (isMountedRef.current && !controller.signal.aborted && seq === refineSeqRef.current) {
        setLoading(false);
        if (!previewOnly) setIsApplying(false);
      }
    }
  };

  const handleRetryLastAction = () => {
    if (lastFailedAction === 'load') {
      setLoadRetryToken((token) => token + 1);
      return;
    }
    if (lastFailedAction === 'preview') {
      runCleaning(true);
      return;
    }
    if (lastFailedAction === 'apply') {
      runCleaning(false);
    }
  };

  if (embedded && !visible) return null;

  const activeTransform = transformLookup[selectedTransform];
  const previewActionLabel = isMultiTable ? `Preview ${selectedTableLabel}` : 'Run Preview';
  const applyActionLabel = isMultiTable ? `Apply to ${selectedTableLabel}` : 'Apply All';
  const blockingItems =
    conflictDetails?.dependencies?.length
      ? conflictDetails.dependencies
      : activeDependencyImpact?.errors || [];
  const impactWarnings =
    !blockingItems.length && Array.isArray(activeDependencyImpact?.warnings)
      ? activeDependencyImpact.warnings
      : [];

  const editor = (
    <div
      className={`manual-cleaning-shell${embedded ? ' manual-cleaning-shell--embedded' : ''}`}
      role={mlStudioMode ? undefined : embedded ? 'region' : 'dialog'}
      aria-modal={mlStudioMode || embedded ? undefined : true}
      aria-labelledby="refine-editor-title"
    >
      <div className="manual-cleaning-header">
        <div className="header-left">
          <div className="header-title">
            <h2 id="refine-editor-title">Power Query Editor</h2>
            {mlStudioMode ? (
              <p className="subtitle">
                Experiment: {mlStudioOpeningContext?.title} ({mlStudioOpeningContext?.experiment_id})
                {' | '}Workspace: {mlStudioOpeningContext?.workspace_id} | Snapshot:{' '}
                {mlStudioOpeningContext?.snapshot_id}
              </p>
            ) : (
              <p className="subtitle">
                {datasetName || (hasDataset ? 'Current dataset' : 'No dataset selected')}
                {isMultiTable && selectedMember ? ` · Preparing ${selectedTableLabel}` : ''}
              </p>
            )}
          </div>
        </div>
        <div className="header-actions">
          {!mlStudioMode && (
            <>
              <button
                type="button"
                className="preview-trigger"
                onClick={() => runCleaning(true)}
                disabled={!hasReadyTargetData || steps.length === 0 || loading || loadingTarget}
              >
                <FaEye className="pq-header-btn-icon" aria-hidden="true" />
                <span>{previewActionLabel}</span>
              </button>
              <button
                type="button"
                className="apply-trigger"
                onClick={() => runCleaning(false)}
                disabled={!hasReadyTargetData || steps.length === 0 || loading || loadingTarget}
              >
                <FaCheck className="pq-header-btn-icon" aria-hidden="true" />
                <span>{isApplying ? 'Applying…' : applyActionLabel}</span>
              </button>
            </>
          )}
          {mlStudioMode && (
            <button type="button" className="apply-trigger" onClick={closeForm}>
              Return to Prepare Data
            </button>
          )}
          <button
            type="button"
            className="help-overlay-trigger"
            aria-label="Power Query help"
            title="Power Query help"
            onClick={() => toggleHelp(helpId)}
          >
            <FaQuestionCircle aria-hidden="true" />
          </button>
          {!embedded && <CloseButton onClick={closeForm} />}
        </div>
      </div>

      {!mlStudioMode && isMultiTable && (
        <div className="pq-target-bar" role="region" aria-label="Target table selection">
          <div className="pq-target-bar__picker">
            <label htmlFor="pq-target-table-select" className="pq-target-bar__label">
              Target table
            </label>
            <select
              id="pq-target-table-select"
              aria-label="Target table"
              className="pq-target-bar__select"
              value={activeSourceId || ''}
              disabled={isApplying}
              onChange={(event) => handleTargetSelectionChange(event.target.value)}
            >
              {refineMembers.map((member) => (
                <option
                  key={member.source_id}
                  value={member.source_id}
                  disabled={!member.eligible}
                  title={member.unavailable_reason || member.qualified_name}
                >
                  {formatMemberOptionLabel(member)}
                </option>
              ))}
            </select>
            {selectedMember && (
              <div className="pq-target-bar__meta">
                <span className="pq-target-bar__role">{selectedMember.role}</span>
                <span>Alias: {selectedMember.alias}</span>
                {selectedMember.row_count != null && (
                  <span>{selectedMember.row_count.toLocaleString()} rows</span>
                )}
              </div>
            )}
          </div>
          {unavailableMembers.length > 0 && (
            <div className="pq-target-bar__unavailable">
              Unavailable:{' '}
              {unavailableMembers
                .map((member) => `${member.qualified_name} (${member.unavailable_reason})`)
                .join('; ')}
            </div>
          )}
        </div>
      )}

      {!mlStudioMode && pendingSwitchTarget && (
        <div
          className="pq-switch-prompt"
          role="region"
          aria-label="Unapplied steps confirmation"
          onKeyDown={(event) => {
            if (event.key === 'Escape') setPendingSwitchTarget(null);
          }}
        >
          <span>
            You have {steps.length} unapplied {steps.length === 1 ? 'step' : 'steps'} for{' '}
            <strong>{selectedTableLabel}</strong>. Keep or discard them before switching to{' '}
            <strong>{pendingSwitchTarget.label}</strong>?
          </span>
          <div className="pq-switch-prompt__actions">
            <button
              type="button"
              className="pq-inline-btn pq-inline-btn--primary"
              onClick={() => commitTargetSwitch(pendingSwitchTarget.sourceId, true)}
            >
              Keep steps &amp; switch
            </button>
            <button
              type="button"
              className="pq-inline-btn pq-inline-btn--danger"
              onClick={() => commitTargetSwitch(pendingSwitchTarget.sourceId, false)}
            >
              Discard steps &amp; switch
            </button>
            <button
              type="button"
              className="pq-inline-btn"
              onClick={() => setPendingSwitchTarget(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="manual-cleaning-body">
        {!mlStudioMode && (
          <CleaningRibbon
            selectedCategory={selectedCategory}
            onSelectCategory={setSelectedCategory}
            selectedTransform={selectedTransform}
            onSelectTransform={(type) => {
              setSelectedTransform(type);
              setEditingId(null);
              setFormValues(buildDefaultValues(transformLookup[type]?.fields));
              setSuccess(null);
              setError(null);
            }}
          />
        )}

        {!mlStudioMode && activeTransform && (
          <div className="config-panel">
            <div className="config-header">
              <h3>Configure: {activeTransform.label}</h3>
              <button
                type="button"
                className="close-config"
                onClick={() => {
                  setSelectedTransform(null);
                  setEditingId(null);
                }}
              >
                ×
              </button>
            </div>
            <div className="config-content">
              <p className="config-desc">{activeTransform.description}</p>
              <div className="config-form-grid">
                {(activeTransform.fields || []).map((field) => (
                  <label key={field.name} className="config-field">
                    <span>{field.label}</span>
                    {renderField(field)}
                  </label>
                ))}
              </div>
            </div>
            <div className="config-footer">
              <button
                type="button"
                onClick={addStep}
                className="add-step-btn"
                disabled={loading || loadingTarget || !hasReadyTargetData}
              >
                {editingId ? 'Update Step' : 'Add Step'}
              </button>
            </div>
          </div>
        )}

        {!mlStudioMode && loadError && (
          <div className="status-bar error" role="alert">
            <span>{loadError}</span>
            <button
              type="button"
              className="pq-inline-btn"
              onClick={() => setLoadRetryToken((token) => token + 1)}
              disabled={loadingTarget}
            >
              Retry Load
            </button>
          </div>
        )}

        {!mlStudioMode && (error || success) && !conflictDetails && (
          <div className={`status-bar ${error ? 'error' : 'success'}`} role={error ? 'alert' : 'status'}>
            <span>{error || success}</span>
            {error && lastFailedAction && (
              <button
                type="button"
                className="pq-inline-btn"
                onClick={handleRetryLastAction}
                disabled={loading}
              >
                {lastFailedAction === 'apply' ? 'Retry Apply' : 'Retry'}
              </button>
            )}
          </div>
        )}

        {!mlStudioMode && (conflictDetails || blockingItems.length > 0) && (
          <div className="pq-impact-panel pq-impact-panel--error" role="alert">
            <div className="pq-impact-panel__header">
              <span className="pq-impact-panel__title">
                {blockingItems.length > 0 &&
                (!conflictDetails?.message ||
                  conflictDetails.message === blockingItems[0]?.message)
                  ? 'Cannot apply changes — model dependency conflict'
                  : conflictDetails?.message || 'Dependency conflict detected'}
              </span>
              {lastFailedAction === 'apply' && (
                <button
                  type="button"
                  className="pq-inline-btn"
                  onClick={handleRetryLastAction}
                  disabled={loading}
                >
                  Retry Apply
                </button>
              )}
            </div>
            {blockingItems.length > 0 && (
              <ul className="pq-impact-panel__list">
                {blockingItems.map((item, idx) => {
                  const label = item.name || item.id || item.kind;
                  const alreadyNamed =
                    label && typeof item.message === 'string' && item.message.includes(label);
                  return (
                    <li key={`${item.id || item.code || 'dep'}-${idx}`}>
                      {alreadyNamed ? (
                        item.message
                      ) : (
                        <>
                          <strong>{label}</strong>: {item.message}
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}

        {!mlStudioMode && impactWarnings.length > 0 && (
          <div className="pq-impact-panel pq-impact-panel--warning" role="status">
            <div className="pq-impact-panel__header">
              <span className="pq-impact-panel__title">Model coverage impact</span>
            </div>
            <ul className="pq-impact-panel__list">
              {impactWarnings.map((warning, idx) => (
                <li key={idx}>{warning}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="workspace-area">
          {mlStudioMode ? (
            <div className="ml-prep-panel">
              <h3>Suggested Preparation Step</h3>
              <div className="ml-prep-card info">
                <div className="ml-prep-card-header">
                  <span className="ml-prep-card-title">
                    Affected Column: {mlStudioOpeningContext?.field}
                  </span>
                </div>
                <p className="ml-prep-card-reason">
                  <strong>Action:</strong> {mlStudioOpeningContext?.action}
                </p>
                <p className="ml-prep-card-action">
                  <strong>Explanation:</strong> {mlStudioOpeningContext?.explanation}
                </p>
              </div>
              {steps.length > 0 && (
                <div className="config-panel">
                  <div className="config-header">
                    <h3>Step Parameters</h3>
                  </div>
                  <pre className="ml-prep-card">{JSON.stringify(steps[0].params, null, 2)}</pre>
                </div>
              )}
              <p className="text-muted ml-prep-hint">
                Previewing and applying changes will arrive separately in a future update. The
                global dataset preview is hidden to ensure safe isolation of your saved experiment.
              </p>
            </div>
          ) : (
            <>
              <DataCleaningPreview
                rows={currentPreview?.rows ?? baseRows}
                columns={currentPreview?.columns ?? baseColumns}
                totalRows={currentPreview?.rowCount ?? baseTotalRows}
                isResult={Boolean(currentPreview)}
                hasDataset={hasDataset}
                targetLabel={isMultiTable ? selectedTableLabel : null}
                isLoading={loadingTarget}
              />
              <div className="sidebar-right">
                <AppliedStepsList
                  steps={steps}
                  editingId={editingId}
                  onEditStep={editStep}
                  onDeleteStep={deleteStep}
                  onMoveStep={moveStep}
                  targetLabel={isMultiTable ? selectedTableLabel : null}
                />
              </div>
            </>
          )}
        </div>

        {isHelpVisible(helpId) && (
          <div className="help-overlay visible">
            <div className="help-overlay-content">
              <span className="help-overlay-close" onClick={() => closeHelp(helpId)}>
                ×
              </span>
              <h3>Data Cleaning</h3>
              <ul>
                <li>
                  Use the Data Cleaning tools to fix structural issues in your dataset, such as
                  missing values, incorrect data types, duplicate rows, or malformed columns.
                </li>
                <li>
                  Cleaning steps are added incrementally and can be previewed before being applied,
                  allowing you to safely refine your data without permanent changes.
                </li>
              </ul>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  if (mlStudioMode) return <div className="cleaning-form-overlay">{editor}</div>;
  if (embedded) return editor;

  return (
    <Modal open onClose={closeForm} hideBackdrop className="cleaning-form-overlay">
      {editor}
    </Modal>
  );
}

export default DataCleaningForm;
