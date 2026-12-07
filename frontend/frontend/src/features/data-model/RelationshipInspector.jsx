import React, { useState, useEffect, useRef } from 'react';
import KeyCheckButton, { KeyIssueRows } from './KeyCheckButton';
import './RelationshipInspector.css';

const API_URL = process.env.REACT_APP_API_URL || 'http://localhost:5000';

<<<<<<< Updated upstream
=======
const CARDINALITY_LABELS = {
  one_to_one: 'One to One (1:1)',
  one_to_many: 'One to Many (1:N)',
  many_to_one: 'Many to One (N:1)',
  many_to_many: 'Many to Many (N:M)',
};

const RETAINED_SIDES_BY_JOIN = {
  inner: [],
  left: ['left'],
  right: ['right'],
  full: ['left', 'right'],
};

function resolveExecutionMode(relationship) {
  if (!relationship?.relationship_id) return 'semantic';
  if (relationship.execution_mode === 'legacy_merge') return 'legacy_merge';
  if (relationship.execution_mode === 'semantic') return 'semantic';
  return relationship.join_behavior ? 'legacy_merge' : 'semantic';
}

function invertCardinality(cardinality) {
  if (cardinality === 'one_to_many') return 'many_to_one';
  if (cardinality === 'many_to_one') return 'one_to_many';
  return cardinality;
}

function invertJoinBehavior(joinBehavior) {
  if (joinBehavior === 'left') return 'right';
  if (joinBehavior === 'right') return 'left';
  return joinBehavior;
}

function invertFilterDirection(filterDirection) {
  if (filterDirection === 'left_to_right') return 'right_to_left';
  if (filterDirection === 'right_to_left') return 'left_to_right';
  return filterDirection;
}

function formatCount(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric.toLocaleString('en-US') : '0';
}

function formatFilterDirectionLabel(filterDirection, leftLabel, rightLabel) {
  if (filterDirection === 'left_to_right') return `${leftLabel} filters ${rightLabel}`;
  if (filterDirection === 'right_to_left') return `${rightLabel} filters ${leftLabel}`;
  if (filterDirection === 'both') return `Both directions (${leftLabel} ↔ ${rightLabel})`;
  if (filterDirection === 'none') return 'None';
  return 'Derived by engine';
}

function formatLegacyJoinLabel(joinBehavior, leftLabel, rightLabel) {
  if (joinBehavior === 'left') return `Left join (keeps all ${leftLabel} rows)`;
  if (joinBehavior === 'right') return `Right join (keeps all ${rightLabel} rows)`;
  if (joinBehavior === 'inner') return 'Inner join (matching rows only)';
  if (joinBehavior === 'full') return `Full outer join (keeps all ${leftLabel} and ${rightLabel} rows)`;
  return joinBehavior || 'Explicit merge';
}

function buildKeySignature(workspaceId, leftSourceId, rightSourceId, fieldPairs) {
  return JSON.stringify([
    workspaceId || '',
    leftSourceId || '',
    rightSourceId || '',
    (fieldPairs || []).map((pair) => [pair.left_field || '', pair.right_field || '']),
  ]);
}

function buildConfigSignature(workspaceId, editorId, formData) {
  return JSON.stringify([
    workspaceId || '',
    editorId || '',
    formData.left_source_id || '',
    formData.right_source_id || '',
    formData.cardinality || '',
    formData.execution_mode || 'semantic',
    formData.legacy_join_behavior || '',
    formData.legacy_filter_direction || '',
    formData.field_pairs || [],
  ]);
}

function validateFormData(formData) {
  if (!formData.left_source_id || !formData.right_source_id) {
    return 'Both first and second sources must be selected.';
  }
  if (formData.left_source_id === formData.right_source_id) {
    return 'A relationship must connect two different sources.';
  }
  if (!formData.field_pairs || formData.field_pairs.length === 0) {
    return 'At least one field pair is required.';
  }
  const leftFields = new Set();
  const rightFields = new Set();
  for (const pair of formData.field_pairs) {
    if (!pair.left_field || !pair.right_field) {
      return 'Both left and right fields must be selected for all pairs.';
    }
    if (leftFields.has(pair.left_field)) {
      return `Left field "${pair.left_field}" is repeated.`;
    }
    if (rightFields.has(pair.right_field)) {
      return `Right field "${pair.right_field}" is repeated.`;
    }
    leftFields.add(pair.left_field);
    rightFields.add(pair.right_field);
  }
  return null;
}

async function safeReadJson(response) {
  try {
    const data = await response.json();
    if (!data || typeof data !== 'object') {
      return { ok: false, malformed: true, data: null };
    }
    return { ok: true, malformed: false, data };
  } catch (err) {
    return { ok: false, malformed: true, data: null };
  }
}

function buildInitialFormData(relationship) {
  const mode = resolveExecutionMode(relationship);
  const pairs = Array.isArray(relationship.field_pairs) && relationship.field_pairs.length > 0
    ? relationship.field_pairs.map((pair) => ({
      left_field: pair.left_field || '',
      right_field: pair.right_field || '',
    }))
    : [{ left_field: '', right_field: '' }];

  return {
    left_source_id: relationship.left_source_id || '',
    right_source_id: relationship.right_source_id || '',
    cardinality: relationship.cardinality || 'one_to_one',
    execution_mode: mode,
    legacy_join_behavior: mode === 'legacy_merge' ? (relationship.join_behavior || 'left') : null,
    legacy_filter_direction: mode === 'legacy_merge' ? (relationship.filter_direction || 'left_to_right') : null,
    field_pairs: pairs,
  };
}

function describeSemanticLookupSummary({
  semanticDiag,
  profileDiag,
  hasBlockingError,
  cardinality,
  labels,
  isPreviewLoading,
  canCheckKeys,
  isFromSaved,
  serverFilterDirection,
  proposedFilterDirection,
}) {
  if (cardinality === 'many_to_many') {
    return {
      tone: 'error',
      status: 'Blocked',
      headline: 'Many-to-many relationships cannot be activated',
      body: `Semantic lookups require one unique side so ${labels.left} and ${labels.right} rows are not multiplied. Keep this link inactive or model it through a bridge source.`,
      filterDirectionLabel: 'None',
      filterDirectionMeta: 'Read-only',
    };
  }

  if (hasBlockingError) {
    const dir = semanticDiag?.evidence?.filter_direction || serverFilterDirection || null;
    return {
      tone: 'error',
      status: 'Blocked',
      headline: 'Validation issues block semantic activation',
      body: 'Review the blocking issues below before confirming. Lookup behavior and row coverage are only executable once all blocking diagnostics clear.',
      filterDirectionLabel: dir ? formatFilterDirectionLabel(dir, labels.left, labels.right) : null,
      filterDirectionMeta: dir ? 'Derived' : null,
    };
  }

  const verifiedEvidence = semanticDiag?.evidence || profileDiag?.evidence || null;
  if (semanticDiag || profileDiag) {
    const retainedSides = Array.isArray(semanticDiag?.evidence?.retained_unmatched_sides)
      ? semanticDiag.evidence.retained_unmatched_sides
      : (Array.isArray(profileDiag?.evidence?.retained_unmatched_sides)
        ? profileDiag.evidence.retained_unmatched_sides
        : []);
    const filterDir = semanticDiag?.evidence?.filter_direction || serverFilterDirection || null;

    let headline = semanticDiag?.message || 'Keep every analyzed row and add matching lookup details where available.';
    let body = `Analyzed rows remain at the workspace primary grain and attach matching values between ${labels.left} and ${labels.right}. Missing lookup values appear blank.`;
    if (retainedSides.includes('left') && !retainedSides.includes('right')) {
      headline = `Keep every ${labels.left} row and add ${labels.right} details where available.`;
      body = `Analyzed ${labels.left} rows remain in the result and look up matching values from ${labels.right}. Missing ${labels.right} lookup values appear blank, and unmatched ${labels.right} rows do not enter the analysis.`;
    } else if (retainedSides.includes('right') && !retainedSides.includes('left')) {
      headline = `Keep every ${labels.right} row and add ${labels.left} details where available.`;
      body = `Analyzed ${labels.right} rows remain in the result and look up matching values from ${labels.left}. Missing ${labels.left} lookup values appear blank, and unmatched ${labels.left} rows do not enter the analysis.`;
    }

    return {
      tone: 'verified',
      status: isFromSaved ? 'Saved behavior' : 'Verified by key check',
      headline,
      body,
      filterDirectionLabel: filterDir ? formatFilterDirectionLabel(filterDir, labels.left, labels.right) : null,
      filterDirectionMeta: filterDir ? 'Read-only' : null,
      hasVerifiedEvidence: Boolean(verifiedEvidence),
    };
  }

  if (isPreviewLoading) {
    return {
      tone: 'pending',
      status: 'Checking keys…',
      headline: 'Checking columns and lookup coverage',
      body: `Inspecting ${labels.left} and ${labels.right} keys to verify which analyzed rows remain and how missing lookup values behave.`,
      filterDirectionLabel: null,
      filterDirectionMeta: null,
    };
  }

  if (!canCheckKeys) {
    return {
      tone: 'pending',
      status: 'Select columns',
      headline: 'Choose two tables and matching columns',
      body: 'Once both sources and a column pair are selected, Devstream checks key uniqueness and summarizes how analyzed rows and missing lookup values behave.',
      filterDirectionLabel: null,
      filterDirectionMeta: null,
    };
  }

  const fallbackDir = serverFilterDirection || proposedFilterDirection || null;
  return {
    tone: 'pending',
    status: isFromSaved ? 'Not yet validated' : 'Awaiting key check',
    headline: 'Run Check keys to verify row coverage',
    body: `Coverage between ${labels.left} and ${labels.right} has not been verified for this selection yet. Run Check keys to inspect matching rows before confirming.`,
    filterDirectionLabel: fallbackDir ? formatFilterDirectionLabel(fallbackDir, labels.left, labels.right) : null,
    filterDirectionMeta: fallbackDir ? (isFromSaved ? 'Saved' : 'Proposed') : null,
  };
}

function describeCoverageLines(evidence, executionMode, legacyJoinBehavior, labels, fieldPairs, serverRetainedSides) {
  if (!evidence) return [];
  const hasRowCounts = evidence.left_without_match_rows != null || evidence.right_without_match_rows != null;
  if (!hasRowCounts) return [];

  const isLegacy = executionMode === 'legacy_merge';
  const retainedSides = Array.isArray(serverRetainedSides)
    ? serverRetainedSides
    : Array.isArray(evidence.retained_unmatched_sides)
      ? evidence.retained_unmatched_sides
      : (isLegacy ? (RETAINED_SIDES_BY_JOIN[legacyJoinBehavior] || []) : null);

  const singlePair = fieldPairs.length === 1 ? fieldPairs[0] : null;
  const lines = [];

  const buildSideLine = (side, otherSide, fieldName) => {
    const withoutMatch = evidence[`${side}_without_match_rows`];
    const missingRows = evidence[`${side}_missing_rows`] || 0;
    const totalRows = evidence[`${side}_row_count`];
    if (withoutMatch == null) return null;

    const sideLabel = labels[side];
    const otherLabel = labels[otherSide];
    const isRetained = Array.isArray(retainedSides) ? retainedSides.includes(side) : null;

    if (totalRows === 0) {
      return {
        key: `${side}-empty`,
        text: `${sideLabel} currently has 0 rows.`,
      };
    }

    if (withoutMatch === 0) {
      if (singlePair && fieldName && missingRows === 0) {
        return {
          key: `${side}-all-match`,
          text: `Every ${sideLabel} ${fieldName} matches ${otherLabel}.`,
        };
      }
      if (missingRows > 0) {
        return {
          key: `${side}-complete-match`,
          text: `Every ${sideLabel} row with a complete key matches ${otherLabel} (${formatCount(missingRows)} ${missingRows === 1 ? 'row has' : 'rows have'} a missing key).`,
        };
      }
      return {
        key: `${side}-all-match`,
        text: `Every ${sideLabel} row with a complete key matches ${otherLabel}.`,
      };
    }

    const rowWord = withoutMatch === 1 ? 'row' : 'rows';
    if (!isLegacy) {
      if (isRetained === true) {
        return {
          key: `${side}-unmatched-kept`,
          text: `${formatCount(withoutMatch)} ${sideLabel} ${rowWord} without a match in ${otherLabel} remain in the analysis with blank ${otherLabel} values.`,
        };
      }
      if (isRetained === false) {
        return {
          key: `${side}-unmatched-outside`,
          text: `${formatCount(withoutMatch)} ${sideLabel} ${rowWord} without a match in ${otherLabel} do not enter the analysis.`,
        };
      }
      return {
        key: `${side}-unmatched-neutral`,
        text: `${formatCount(withoutMatch)} ${sideLabel} ${rowWord} do not have a matching key in ${otherLabel}.`,
      };
    }

    if (isRetained) {
      return {
        key: `${side}-unmatched-kept`,
        text: `${formatCount(withoutMatch)} ${sideLabel} ${rowWord} without a match in ${otherLabel} will be kept in the joined rows.`,
      };
    }
    return {
      key: `${side}-unmatched-outside`,
      text: `${formatCount(withoutMatch)} ${sideLabel} ${rowWord} without a match in ${otherLabel} are outside the joined rows.`,
    };
  };

  const leftLine = buildSideLine('left', 'right', singlePair?.left_field);
  const rightLine = buildSideLine('right', 'left', singlePair?.right_field);
  if (leftLine) lines.push(leftLine);
  if (rightLine) lines.push(rightLine);

  const missingLeft = evidence.left_missing_rows || 0;
  const missingRight = evidence.right_missing_rows || 0;
  if (missingLeft > 0 || missingRight > 0) {
    const parts = [];
    if (missingLeft > 0) {
      const status = !isLegacy
        ? (retainedSides?.includes('left') ? `kept with blank ${labels.right} values` : 'unmatched lookup key')
        : (retainedSides?.includes('left') ? 'kept unmatched' : 'outside joined rows');
      parts.push(`${formatCount(missingLeft)} ${labels.left} ${missingLeft === 1 ? 'row' : 'rows'} (${status})`);
    }
    if (missingRight > 0) {
      const status = !isLegacy
        ? (retainedSides?.includes('right') ? `kept with blank ${labels.left} values` : 'unmatched lookup key')
        : (retainedSides?.includes('right') ? 'kept unmatched' : 'outside joined rows');
      parts.push(`${formatCount(missingRight)} ${labels.right} ${missingRight === 1 ? 'row' : 'rows'} (${status})`);
    }
    lines.push({
      key: 'missing-keys',
      text: `Rows with missing keys: ${parts.join('; ')}.`,
    });
  }

  return lines;
}

function matchesSubmittedRelationship(candidate, workspaceId, formData, expectActive) {
  if (!candidate) return false;
  if (candidate.left_source_id !== formData.left_source_id) return false;
  if (candidate.right_source_id !== formData.right_source_id) return false;
  if (candidate.cardinality !== formData.cardinality) return false;
  const candidateMode = resolveExecutionMode(candidate);
  if (candidateMode !== formData.execution_mode) return false;
  if (formData.execution_mode === 'legacy_merge') {
    if (candidate.join_behavior !== formData.legacy_join_behavior) return false;
    if (candidate.filter_direction !== formData.legacy_filter_direction) return false;
  }
  if (buildKeySignature(workspaceId, candidate.left_source_id, candidate.right_source_id, candidate.field_pairs)
    !== buildKeySignature(workspaceId, formData.left_source_id, formData.right_source_id, formData.field_pairs)) {
    return false;
  }
  if (expectActive) {
    return Boolean(candidate.is_active && candidate.is_confirmed && candidate.validation_state === 'valid');
  }
  return true;
}

>>>>>>> Stashed changes
function JoinKeyEvidence({ evidence, labels }) {
  return (
    <ul>
      {['left', 'right'].map((side) => {
        const rows = evidence[`${side}_row_count`];
        const missing = evidence[`${side}_missing_rows`];
        const repeated = evidence[`${side}_repeated_rows`];
        const nullRate = evidence[`${side}_null_rate`];
        const complete = missing == null ? nullRate < 1 : rows > missing;
        return (
          <li key={side}>
            <strong>{labels[side]}</strong>
            {' · '}{!complete || !rows ? 'No complete keys' : evidence[`${side}_unique`] ? 'Unique among complete keys' : 'Repeated keys'}
            {missing == null ? ` · ${(nullRate * 100).toLocaleString()}% missing` : ` · ${missing} missing · ${repeated} rows with repeated keys`}
            {' · '}{evidence[`${side}_unmatched_key_count`]} unmatched distinct keys
            <KeyIssueRows issues={evidence[`${side}_issue_sample`]} issueCount={missing + repeated} />
          </li>
        );
      })}
    </ul>
  );
}

function RelationshipDiagnostics({ diagnostics, labels }) {
  return (
    <ul className="diagnostics-list">
      {diagnostics.map((diag) => (
        <li key={diag.code} className={`diagnostic-item severity-${diag.severity}`}>
          {diag.message}
          {diag.code === 'relationship_key_profile' && diag.evidence && (
            <JoinKeyEvidence evidence={diag.evidence} labels={labels} />
          )}
          {diag.next_action && <div className="next-action">{diag.next_action}</div>}
        </li>
      ))}
    </ul>
  );
}

const RelationshipInspector = ({ workspaceId, relationship, sources, onSave, onCancel, onRefresh }) => {
  const isDraft = !relationship.relationship_id;

<<<<<<< Updated upstream
  const [formData, setFormData] = useState({
    left_source_id: relationship.left_source_id || '',
    right_source_id: relationship.right_source_id || '',
    cardinality: relationship.cardinality || 'one_to_one',
    join_behavior: relationship.join_behavior || 'inner',
    filter_direction: relationship.filter_direction || 'none',
    field_pairs: relationship.field_pairs || [],
=======
  const [savedRecord, setSavedRecord] = useState(relationship);
  const [formData, setFormData] = useState(() => buildInitialFormData(relationship));
  const [version, setVersion] = useState(relationship.version);
  const [pendingAction, setPendingAction] = useState(null);
  const [errorState, setErrorState] = useState(null);
  const [savedDiagnostics, setSavedDiagnostics] = useState(relationship.diagnostics || []);
  const [mutationDiagnostics, setMutationDiagnostics] = useState(null);
  const [statusNotice, setStatusNotice] = useState('');
  const [previewState, setPreviewState] = useState({
    signature: '',
    keySignature: '',
    diagnostics: null,
    loading: false,
    error: '',
>>>>>>> Stashed changes
  });

  const [version, setVersion] = useState(relationship.version);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [diagnostics, setDiagnostics] = useState(relationship.diagnostics || []);

<<<<<<< Updated upstream
  const leftSource = sources.find(s => s.source_id === formData.left_source_id);
  const rightSource = sources.find(s => s.source_id === formData.right_source_id);
  const sourceLabels = {
=======
  const mountedRef = useRef(true);
  const dismissedRef = useRef(false);
  const mutationLockRef = useRef(false);
  const mutationSeqRef = useRef(0);
  const mutationAbortRef = useRef(null);
  const previewSeqRef = useRef(0);
  const previewAbortRef = useRef(null);
  const cardinalityManuallySetRef = useRef(false);
  const autoDetectCardinality = Boolean(isDraft && relationship.autoDetectCardinality);
  const workspaceIdRef = useRef(workspaceId);
  const identityKeyRef = useRef(identityKey);
  const currentIdentityRef = useRef(identityKey);

  workspaceIdRef.current = workspaceId;
  identityKeyRef.current = identityKey;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      previewSeqRef.current += 1;
      mutationSeqRef.current += 1;
      previewAbortRef.current?.abort();
      mutationAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (identityKey !== currentIdentityRef.current) {
      previewSeqRef.current += 1;
      mutationSeqRef.current += 1;
      previewAbortRef.current?.abort();
      mutationAbortRef.current?.abort();
      dismissedRef.current = false;
      mutationLockRef.current = false;
      cardinalityManuallySetRef.current = false;
      currentIdentityRef.current = identityKey;

      setSavedRecord(relationship);
      setFormData(buildInitialFormData(relationship));
      setPendingAction(null);
      setErrorState(null);
      setMutationDiagnostics(null);
      setStatusNotice('');
      setPreviewState({
        signature: '',
        keySignature: '',
        diagnostics: null,
        loading: false,
        error: '',
      });
    } else {
      setSavedRecord(relationship);
    }
    setSavedDiagnostics(relationship.diagnostics || []);
    setVersion(relationship.version);
  }, [identityKey, relationship]);

  const leftSource = useMemo(
    () => sources.find((src) => src.source_id === formData.left_source_id),
    [sources, formData.left_source_id]
  );
  const rightSource = useMemo(
    () => sources.find((src) => src.source_id === formData.right_source_id),
    [sources, formData.right_source_id]
  );

  const sourceLabels = useMemo(() => ({
>>>>>>> Stashed changes
    left: leftSource?.alias || leftSource?.name || 'Left source',
    right: rightSource?.alias || rightSource?.name || 'Right source',
  };
  const canCheckKeys = leftSource && rightSource && leftSource.source_id !== rightSource.source_id
    && formData.field_pairs.length > 0
    && formData.field_pairs.every(pair => pair.left_field && pair.right_field);
  const showingSavedDiagnostics = !isDraft
    && formData.cardinality === relationship.cardinality
    && JSON.stringify(formData.field_pairs) === JSON.stringify(relationship.field_pairs);

  const currentRelIdRef = useRef(relationship.relationship_id || relationship._draftId);

  useEffect(() => {
<<<<<<< Updated upstream
    // Only reset form data and diagnostics if the selected relationship ID (or draft ID) changes.
    const currentId = relationship.relationship_id || relationship._draftId;
    if (currentId !== currentRelIdRef.current) {
      setFormData({
        left_source_id: relationship.left_source_id || '',
        right_source_id: relationship.right_source_id || '',
        cardinality: relationship.cardinality || 'one_to_one',
        join_behavior: relationship.join_behavior || 'inner',
        filter_direction: relationship.filter_direction || 'none',
        field_pairs: relationship.field_pairs || [],
=======
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        handleDismiss();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleDismiss]);

  const runKeyPreview = useCallback(async (targetFormData, targetWorkspaceId, targetIdentityKey) => {
    if (!targetWorkspaceId || typeof fetch !== 'function') return;
    if (validateFormData(targetFormData)) return;

    const seq = ++previewSeqRef.current;
    previewAbortRef.current?.abort();
    const controller = new AbortController();
    previewAbortRef.current = controller;

    const expectedKeySignature = buildKeySignature(
      targetWorkspaceId,
      targetFormData.left_source_id,
      targetFormData.right_source_id,
      targetFormData.field_pairs
    );
    const expectedConfigSignature = buildConfigSignature(
      targetWorkspaceId,
      relationship.relationship_id || relationship._draftId || 'draft',
      targetFormData
    );

    setPreviewState((prev) => ({
      signature: prev.signature === expectedConfigSignature ? prev.signature : '',
      keySignature: prev.signature === expectedConfigSignature ? prev.keySignature : '',
      diagnostics: prev.signature === expectedConfigSignature ? prev.diagnostics : null,
      loading: true,
      error: '',
    }));

    const isLegacyTarget = targetFormData.execution_mode === 'legacy_merge';
    const payload = {
      left_source_id: targetFormData.left_source_id,
      right_source_id: targetFormData.right_source_id,
      field_pairs: targetFormData.field_pairs,
      cardinality: targetFormData.cardinality,
      execution_mode: isLegacyTarget ? 'legacy_merge' : 'semantic',
      ...(isLegacyTarget
        ? {
          join_behavior: targetFormData.legacy_join_behavior,
          filter_direction: targetFormData.legacy_filter_direction,
        }
        : {}),
      ...(relationship.relationship_id ? { relationship_id: relationship.relationship_id } : {}),
    };

    try {
      const response = await fetch(
        `${API_URL}/api/data-workspaces/${encodeURIComponent(targetWorkspaceId)}/relationship-key-preview`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        }
      );

      if (
        !mountedRef.current
        || dismissedRef.current
        || controller.signal.aborted
        || seq !== previewSeqRef.current
        || workspaceIdRef.current !== targetWorkspaceId
        || identityKeyRef.current !== targetIdentityKey
      ) {
        return;
      }

      const parsed = await safeReadJson(response);
      if (!mountedRef.current || dismissedRef.current || seq !== previewSeqRef.current) return;

      if (parsed.malformed) {
        setPreviewState({
          signature: '',
          keySignature: '',
          diagnostics: null,
          loading: false,
          error: 'Received an unexpected response while checking keys. Retry to inspect keys.',
        });
        return;
      }

      if (!response.ok) {
        const message = parsed.data?.error?.message || 'Unable to check keys for these columns.';
        setPreviewState({
          signature: '',
          keySignature: '',
          diagnostics: parsed.data?.error?.diagnostics || null,
          loading: false,
          error: message,
        });
        return;
      }

      if (!Array.isArray(parsed.data?.diagnostics)) {
        setPreviewState({
          signature: '',
          keySignature: '',
          diagnostics: null,
          loading: false,
          error: 'Key preview response was missing diagnostics. Retry to check keys.',
        });
        return;
      }

      const profileEntry = parsed.data.diagnostics.find((diag) => diag.code === 'relationship_key_profile');
      const observedCardinality = profileEntry?.evidence?.observed_cardinality;
      if (
        autoDetectCardinality
        && !cardinalityManuallySetRef.current
        && observedCardinality
        && CARDINALITY_LABELS[observedCardinality]
        && observedCardinality !== targetFormData.cardinality
      ) {
        const autoAlignedFormData = { ...targetFormData, cardinality: observedCardinality };
        setFormData(autoAlignedFormData);
        runKeyPreview(autoAlignedFormData, targetWorkspaceId, targetIdentityKey);
        return;
      }

      setPreviewState({
        signature: expectedConfigSignature,
        keySignature: expectedKeySignature,
        diagnostics: parsed.data.diagnostics,
        loading: false,
        error: '',
      });
    } catch (err) {
      if (
        err?.name === 'AbortError'
        || !mountedRef.current
        || dismissedRef.current
        || seq !== previewSeqRef.current
        || workspaceIdRef.current !== targetWorkspaceId
        || identityKeyRef.current !== targetIdentityKey
      ) {
        return;
      }
      setPreviewState({
        signature: '',
        keySignature: '',
        diagnostics: null,
        loading: false,
        error: err?.message || 'Could not reach the key preview service. Retry when available.',
>>>>>>> Stashed changes
      });
      setError(null);
      currentRelIdRef.current = currentId;
    }
<<<<<<< Updated upstream
    setDiagnostics(relationship.diagnostics || []);
    // Always sync authoritative version
    setVersion(relationship.version);
  }, [relationship]);

  const handleFieldChange = (index, field, value) => {
    const newPairs = [...formData.field_pairs];
    newPairs[index] = { ...newPairs[index], [field]: value };
    setFormData({ ...formData, field_pairs: newPairs });
  };

  const addFieldPair = () => {
    setFormData({
      ...formData,
      field_pairs: [...formData.field_pairs, { left_field: '', right_field: '' }]
    });
  };

  const removeFieldPair = (index) => {
    const newPairs = formData.field_pairs.filter((_, i) => i !== index);
    setFormData({ ...formData, field_pairs: newPairs });
  };

  const handleSave = async () => {
    // Prevent empty or duplicate fields
    if (formData.field_pairs.length === 0) {
      setError('At least one field pair is required.');
      return;
    }
    const leftFields = new Set();
    const rightFields = new Set();
    for (const pair of formData.field_pairs) {
      if (!pair.left_field || !pair.right_field) {
        setError('Both left and right fields must be selected for all pairs.');
        return;
      }
      if (leftFields.has(pair.left_field)) {
        setError(`Left field "${pair.left_field}" is repeated.`);
        return;
=======
  }, [relationship.relationship_id, relationship._draftId, autoDetectCardinality]);

  useEffect(() => {
    if (!canCheckKeys) {
      previewSeqRef.current += 1;
      previewAbortRef.current?.abort();
      setPreviewState({
        signature: '',
        keySignature: '',
        diagnostics: null,
        loading: false,
        error: '',
      });
      return;
    }

    if (showingSavedDiagnostics && savedDiagnostics.length > 0) {
      return;
    }

    runKeyPreview(formData, workspaceId, identityKey);
  }, [
    canCheckKeys,
    currentConfigSignature,
    formData,
    workspaceId,
    identityKey,
    showingSavedDiagnostics,
    savedDiagnostics.length,
    runKeyPreview,
  ]);

  const updateFormConfig = useCallback((updater, { clearPreview = true, notice = '', resetAutoCardinality = false } = {}) => {
    if (resetAutoCardinality) {
      cardinalityManuallySetRef.current = false;
    }
    setFormData((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      return next;
    });
    setErrorState(null);
    setMutationDiagnostics(null);
    setStatusNotice(notice);
    if (clearPreview) {
      previewSeqRef.current += 1;
      previewAbortRef.current?.abort();
      setPreviewState({
        signature: '',
        keySignature: '',
        diagnostics: null,
        loading: false,
        error: '',
      });
    }
  }, []);

  const handleFieldChange = (index, field, value) => {
    updateFormConfig((prev) => {
      const nextPairs = prev.field_pairs.map((pair, idx) => (
        idx === index ? { ...pair, [field]: value } : pair
      ));
      return { ...prev, field_pairs: nextPairs };
    }, { resetAutoCardinality: true });
  };

  const addFieldPair = () => {
    updateFormConfig((prev) => ({
      ...prev,
      field_pairs: [...prev.field_pairs, { left_field: '', right_field: '' }],
    }), { resetAutoCardinality: true });
  };

  const removeFieldPair = (index) => {
    updateFormConfig((prev) => ({
      ...prev,
      field_pairs: prev.field_pairs.filter((_, idx) => idx !== index),
    }), { resetAutoCardinality: true });
  };

  const handleSwapOrder = () => {
    if (!formData.left_source_id || !formData.right_source_id || isSubmitting) return;
    cardinalityManuallySetRef.current = true;
    const nextCardinality = invertCardinality(formData.cardinality);
    const nextLeftLabel = sourceLabels.right;
    const nextRightLabel = sourceLabels.left;

    if (isLegacy) {
      const nextJoin = invertJoinBehavior(formData.legacy_join_behavior);
      const nextFilter = invertFilterDirection(formData.legacy_filter_direction);
      updateFormConfig(
        (prev) => ({
          ...prev,
          left_source_id: prev.right_source_id,
          right_source_id: prev.left_source_id,
          field_pairs: prev.field_pairs.map((pair) => ({
            left_field: pair.right_field,
            right_field: pair.left_field,
          })),
          cardinality: nextCardinality,
          legacy_join_behavior: nextJoin,
          legacy_filter_direction: nextFilter,
        }),
        {
          clearPreview: true,
          notice: `Swapped order to ${nextLeftLabel} → ${nextRightLabel}. Preserved legacy semantics as ${formatLegacyJoinLabel(nextJoin, nextLeftLabel, nextRightLabel)}.`,
        }
      );
      return;
    }

    updateFormConfig(
      (prev) => ({
        ...prev,
        left_source_id: prev.right_source_id,
        right_source_id: prev.left_source_id,
        field_pairs: prev.field_pairs.map((pair) => ({
          left_field: pair.right_field,
          right_field: pair.left_field,
        })),
        cardinality: nextCardinality,
      }),
      {
        clearPreview: true,
        notice: `Swapped display order to ${nextLeftLabel} → ${nextRightLabel} (${CARDINALITY_LABELS[nextCardinality] || nextCardinality}). Workspace analysis grain is unchanged.`,
      }
    );
  };

  const previewDiagnostics = (
    previewState.signature === currentConfigSignature
    && previewState.keySignature === currentKeySignature
  )
    ? previewState.diagnostics
    : null;

  const activeDiagnostics = useMemo(() => {
    if (mutationDiagnostics && mutationDiagnostics.length > 0) {
      return mutationDiagnostics;
    }
    if (previewDiagnostics && previewDiagnostics.length > 0) {
      return previewDiagnostics;
    }
    if (showingSavedDiagnostics && savedDiagnostics.length > 0) {
      return savedDiagnostics;
    }
    return [];
  }, [mutationDiagnostics, previewDiagnostics, showingSavedDiagnostics, savedDiagnostics]);

  const previewProfile = useMemo(() => {
    if (!previewDiagnostics) return null;
    const entry = previewDiagnostics.find((diag) => diag.code === 'relationship_key_profile');
    return entry?.evidence || null;
  }, [previewDiagnostics]);

  const recommendation = useMemo(() => {
    if (!previewProfile || previewState.signature !== currentConfigSignature) return null;
    const observedCardinality = previewProfile.observed_cardinality;
    if (observedCardinality && observedCardinality === formData.cardinality && observedCardinality !== 'many_to_many') {
      return null;
    }
    const recommendedOrder = previewProfile.recommended_order;
    const recommendedCardinality = previewProfile.recommended_cardinality;
    if (!recommendedOrder || !recommendedCardinality) return null;

    const needsSwap = recommendedOrder === 'swap';
    const needsCardinalityChange = needsSwap
      ? true
      : recommendedCardinality !== formData.cardinality;

    if (!needsSwap && !needsCardinalityChange) return null;

    const targetLeftLabel = needsSwap ? sourceLabels.right : sourceLabels.left;
    const targetRightLabel = needsSwap ? sourceLabels.left : sourceLabels.right;
    const isBlockedM2M = recommendedCardinality === 'many_to_many';

    return {
      needsSwap,
      recommendedCardinality,
      observedCardinality: previewProfile.observed_cardinality,
      targetLeftLabel,
      targetRightLabel,
      isBlockedM2M,
    };
  }, [previewProfile, previewState.signature, currentConfigSignature, formData.cardinality, sourceLabels]);

  const handleApplyRecommendation = () => {
    if (!recommendation || isSubmitting) return;
    cardinalityManuallySetRef.current = true;
    const { needsSwap, recommendedCardinality, targetLeftLabel, targetRightLabel } = recommendation;

    if (isLegacy) {
      const nextJoin = needsSwap
        ? invertJoinBehavior(formData.legacy_join_behavior)
        : formData.legacy_join_behavior;
      const nextFilter = needsSwap
        ? invertFilterDirection(formData.legacy_filter_direction)
        : formData.legacy_filter_direction;

      updateFormConfig(
        (prev) => ({
          ...prev,
          left_source_id: needsSwap ? prev.right_source_id : prev.left_source_id,
          right_source_id: needsSwap ? prev.left_source_id : prev.right_source_id,
          field_pairs: needsSwap
            ? prev.field_pairs.map((pair) => ({
              left_field: pair.right_field,
              right_field: pair.left_field,
            }))
            : prev.field_pairs,
          cardinality: recommendedCardinality,
          legacy_join_behavior: nextJoin,
          legacy_filter_direction: nextFilter,
        }),
        {
          clearPreview: true,
          notice: needsSwap
            ? `Applied ${targetLeftLabel} → ${targetRightLabel} (${CARDINALITY_LABELS[recommendedCardinality] || recommendedCardinality}). Legacy semantics preserved as ${formatLegacyJoinLabel(nextJoin, targetLeftLabel, targetRightLabel)}.`
            : `Updated cardinality to ${CARDINALITY_LABELS[recommendedCardinality] || recommendedCardinality}.`,
        }
      );
      return;
    }

    updateFormConfig(
      (prev) => ({
        ...prev,
        left_source_id: needsSwap ? prev.right_source_id : prev.left_source_id,
        right_source_id: needsSwap ? prev.left_source_id : prev.right_source_id,
        field_pairs: needsSwap
          ? prev.field_pairs.map((pair) => ({
            left_field: pair.right_field,
            right_field: pair.left_field,
          }))
          : prev.field_pairs,
        cardinality: recommendedCardinality,
      }),
      {
        clearPreview: true,
        notice: needsSwap
          ? `Applied ${targetLeftLabel} → ${targetRightLabel} (${CARDINALITY_LABELS[recommendedCardinality] || recommendedCardinality}).`
          : `Updated cardinality to ${CARDINALITY_LABELS[recommendedCardinality] || recommendedCardinality}.`,
      }
    );
  };

  const guardMutationResponse = (seq, startedWorkspaceId, startedIdentityKey, controller) => (
    !mountedRef.current
    || dismissedRef.current
    || controller.signal.aborted
    || seq !== mutationSeqRef.current
    || workspaceIdRef.current !== startedWorkspaceId
    || identityKeyRef.current !== startedIdentityKey
  );

  const executeMutation = useCallback(async (actionKind) => {
    if (mutationLockRef.current) return;

    if (actionKind === 'activate' || actionKind === 'draft') {
      const formErr = validateFormData(formData);
      if (formErr) {
        setErrorState({
          message: formErr,
          code: 'validation_error',
          canRetry: false,
          uncertainOutcome: false,
          lastAction: actionKind,
        });
        return;
      }
    }

    if (actionKind === 'delete') {
      if (!window.confirm('Are you sure you want to delete this relationship?')) return;
    }

    mutationLockRef.current = true;
    const seq = ++mutationSeqRef.current;
    mutationAbortRef.current?.abort();
    const controller = new AbortController();
    mutationAbortRef.current = controller;

    const startedWorkspaceId = workspaceId;
    const startedIdentityKey = identityKey;
    const submittedFormData = {
      ...formData,
      field_pairs: formData.field_pairs.map((pair) => ({ ...pair })),
    };

    const isLegacyMutation = !isDraft && submittedFormData.execution_mode === 'legacy_merge';
    const endpointsSwapped = isLegacyMutation
      && submittedFormData.left_source_id === savedRecord.right_source_id
      && submittedFormData.right_source_id === savedRecord.left_source_id;
    const legacySwapFields = {};
    if (endpointsSwapped) {
      if (
        submittedFormData.legacy_join_behavior
        && submittedFormData.legacy_join_behavior !== savedRecord.join_behavior
      ) {
        legacySwapFields.join_behavior = submittedFormData.legacy_join_behavior;
>>>>>>> Stashed changes
      }
      if (rightFields.has(pair.right_field)) {
        setError(`Right field "${pair.right_field}" is repeated.`);
        return;
      }
      leftFields.add(pair.left_field);
      rightFields.add(pair.right_field);
    }

    setIsSubmitting(true);
    setError(null);
    try {
<<<<<<< Updated upstream
      let res;
      if (isDraft) {
        if (!formData.left_source_id || !formData.right_source_id) {
           setError('Both Left and Right sources must be selected.');
           setIsSubmitting(false);
           return;
        }
        res = await fetch(`${API_URL}/api/data-workspaces/${workspaceId}/relationships`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            left_source_id: formData.left_source_id,
            right_source_id: formData.right_source_id,
            field_pairs: formData.field_pairs,
            cardinality: formData.cardinality,
            join_behavior: formData.join_behavior,
            filter_direction: formData.filter_direction,
            validate: true
          })
        });
      } else {
        res = await fetch(`${API_URL}/api/data-workspaces/${workspaceId}/relationships/${relationship.relationship_id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            version,
            field_pairs: formData.field_pairs,
            cardinality: formData.cardinality,
            join_behavior: formData.join_behavior,
            filter_direction: formData.filter_direction
          })
=======
      let url = '';
      let method = 'POST';
      let body = null;

      const deferCardinalityToEngine = Boolean(
        isDraft
        && autoDetectCardinality
        && !cardinalityManuallySetRef.current
        && !previewDiagnostics
      );

      if (actionKind === 'activate') {
        if (isDraft) {
          url = `${API_URL}/api/data-workspaces/${encodeURIComponent(startedWorkspaceId)}/relationships`;
          method = 'POST';
          body = {
            left_source_id: submittedFormData.left_source_id,
            right_source_id: submittedFormData.right_source_id,
            field_pairs: submittedFormData.field_pairs,
            ...(deferCardinalityToEngine ? {} : { cardinality: submittedFormData.cardinality }),
            execution_mode: 'semantic',
            is_active: true,
            is_confirmed: true,
            ...(isSuggested ? { is_suggested: true } : {}),
          };
        } else {
          url = `${API_URL}/api/data-workspaces/${encodeURIComponent(startedWorkspaceId)}/relationships/${encodeURIComponent(relationship.relationship_id)}`;
          method = 'PATCH';
          body = {
            version,
            left_source_id: submittedFormData.left_source_id,
            right_source_id: submittedFormData.right_source_id,
            field_pairs: submittedFormData.field_pairs,
            cardinality: submittedFormData.cardinality,
            execution_mode: isLegacyMutation ? 'legacy_merge' : 'semantic',
            ...legacySwapFields,
            is_active: true,
            is_confirmed: true,
            ...(isSuggested ? { is_suggested: true } : {}),
          };
        }
      } else if (actionKind === 'draft') {
        if (isDraft) {
          url = `${API_URL}/api/data-workspaces/${encodeURIComponent(startedWorkspaceId)}/relationships`;
          method = 'POST';
          body = {
            left_source_id: submittedFormData.left_source_id,
            right_source_id: submittedFormData.right_source_id,
            field_pairs: submittedFormData.field_pairs,
            ...(deferCardinalityToEngine ? {} : { cardinality: submittedFormData.cardinality }),
            execution_mode: 'semantic',
            validate: true,
            ...(isSuggested ? { is_suggested: true } : {}),
          };
        } else {
          url = `${API_URL}/api/data-workspaces/${encodeURIComponent(startedWorkspaceId)}/relationships/${encodeURIComponent(relationship.relationship_id)}`;
          method = 'PATCH';
          body = {
            version,
            left_source_id: submittedFormData.left_source_id,
            right_source_id: submittedFormData.right_source_id,
            field_pairs: submittedFormData.field_pairs,
            cardinality: submittedFormData.cardinality,
            execution_mode: isLegacyMutation ? 'legacy_merge' : 'semantic',
            ...legacySwapFields,
          };
        }
      } else if (actionKind === 'validate') {
        url = `${API_URL}/api/data-workspaces/${encodeURIComponent(startedWorkspaceId)}/relationships/${encodeURIComponent(relationship.relationship_id)}/validate`;
        method = 'POST';
      } else if (actionKind === 'deactivate') {
        url = `${API_URL}/api/data-workspaces/${encodeURIComponent(startedWorkspaceId)}/relationships/${encodeURIComponent(relationship.relationship_id)}`;
        method = 'PATCH';
        body = { version, is_active: false };
      } else if (actionKind === 'delete') {
        url = `${API_URL}/api/data-workspaces/${encodeURIComponent(startedWorkspaceId)}/relationships/${encodeURIComponent(relationship.relationship_id)}`;
        method = 'DELETE';
      }

      const fetchOptions = {
        method,
        signal: controller.signal,
      };
      if (body !== null) {
        fetchOptions.headers = { 'Content-Type': 'application/json' };
        fetchOptions.body = JSON.stringify(body);
      }

      const response = await fetch(url, fetchOptions);
      if (guardMutationResponse(seq, startedWorkspaceId, startedIdentityKey, controller)) {
        return;
      }

      if (actionKind === 'delete' && response.status === 204) {
        if (onCancel) onCancel();
        if (onRefresh) await onRefresh();
        return;
      }

      const parsed = await safeReadJson(response);
      if (guardMutationResponse(seq, startedWorkspaceId, startedIdentityKey, controller)) {
        return;
      }

      if (parsed.malformed) {
        setErrorState({
          message: 'The server returned an unreadable response. Refresh to check whether the change was saved before retrying.',
          code: 'malformed_response',
          canRetry: true,
          uncertainOutcome: true,
          lastAction: actionKind,
>>>>>>> Stashed changes
        });
      }

      const data = await res.json();
      if (!res.ok) {
        if (data.error?.diagnostics) {
          setDiagnostics(data.error.diagnostics);
        }
        throw new Error(data.error?.message || 'Failed to save relationship');
      }

<<<<<<< Updated upstream
      setDiagnostics(data.relationship?.diagnostics || []);
      await onSave(data.relationship);
=======
      if (actionKind === 'delete') {
        if (onCancel) onCancel();
        if (onRefresh) await onRefresh();
        return;
      }

      const savedRel = data.relationship;
      if (!savedRel || typeof savedRel !== 'object') {
        setErrorState({
          message: 'The server response did not include the saved relationship. Refresh to verify before retrying.',
          code: 'malformed_response',
          canRetry: true,
          uncertainOutcome: true,
          lastAction: actionKind,
        });
        return;
      }

      setSavedRecord(savedRel);
      setFormData(buildInitialFormData(savedRel));
      setSavedDiagnostics(savedRel.diagnostics || []);
      setMutationDiagnostics(null);
      setVersion(savedRel.version);
      setStatusNotice('');
      setPreviewState({
        signature: '',
        keySignature: '',
        diagnostics: null,
        loading: false,
        error: '',
      });

      if (onSave) {
        await onSave(savedRel);
      }
>>>>>>> Stashed changes
    } catch (err) {
      setError(err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleValidate = async () => {
    if (isDraft) return;
    setIsSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`${API_URL}/api/data-workspaces/${workspaceId}/relationships/${relationship.relationship_id}/validate`, {
        method: 'POST'
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.error?.diagnostics) setDiagnostics(data.error.diagnostics);
        throw new Error(data.error?.message || 'Validation failed');
      }

      setDiagnostics(data.relationship?.diagnostics || []);
      await onSave(data.relationship);
    } catch (err) {
      setError(err.message);
    } finally {
      setIsSubmitting(false);
    }
<<<<<<< Updated upstream
  };
=======
  }, [
    autoDetectCardinality,
    formData,
    isDraft,
    isSuggested,
    previewDiagnostics,
    relationship.relationship_id,
    savedRecord,
    version,
    workspaceId,
    identityKey,
    onSave,
    onCancel,
    onRefresh,
  ]);
>>>>>>> Stashed changes

  const handleActivation = async (activate) => {
    setIsSubmitting(true);
    setError(null);
    try {
      const payload = { version };
      if (activate) {
        payload.is_active = true;
        payload.is_confirmed = true;
      } else {
        payload.is_active = false;
      }

      const res = await fetch(`${API_URL}/api/data-workspaces/${workspaceId}/relationships/${relationship.relationship_id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.error?.diagnostics) setDiagnostics(data.error.diagnostics);
        // Refresh version if conflict
        if (data.error?.code === 'relationship_version_conflict' || data.error?.code === 'relationship_not_activatable' || data.error?.code === 'relationship_confirmation_required') {
           const reconciledRel = await onRefresh(relationship.relationship_id); // Trigger parent to reload this relationship from server to reconcile
           if (reconciledRel) {
              setVersion(reconciledRel.version);
              setDiagnostics(reconciledRel.diagnostics || []);
           }
        }
        throw new Error(data.error?.message || `Failed to ${activate ? 'activate' : 'deactivate'} relationship`);
      }

      setDiagnostics(data.relationship?.diagnostics || []);
      await onSave(data.relationship);
    } catch (err) {
      setError(err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!window.confirm('Are you sure you want to delete this relationship?')) return;
    setIsSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`${API_URL}/api/data-workspaces/${workspaceId}/relationships/${relationship.relationship_id}`, {
        method: 'DELETE'
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error?.message || 'Failed to delete relationship');
      }
      onCancel();
      if (onRefresh) await onRefresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setIsSubmitting(false);
    }
<<<<<<< Updated upstream
  };
=======
  }, [errorState, onRefresh, workspaceId, identityKey, isDraft, relationship.relationship_id, formData, onSave, executeMutation]);

  const semanticDiag = useMemo(
    () => activeDiagnostics.find((diag) => diag.code === 'semantic_relationship_execution') || null,
    [activeDiagnostics]
  );
  const activeProfileDiag = useMemo(
    () => activeDiagnostics.find((diag) => diag.code === 'relationship_key_profile') || null,
    [activeDiagnostics]
  );
  const hasBlockingError = useMemo(
    () => activeDiagnostics.some((diag) => diag.severity === 'error'),
    [activeDiagnostics]
  );

  const isFromSavedSummary = Boolean(
    showingSavedDiagnostics && !previewDiagnostics && !mutationDiagnostics
  );

  const proposedCandidateFilterDirection = useMemo(() => {
    if (!isDraft || !isSuggested || !relationship.filter_direction) return null;
    const sameOrder = formData.left_source_id === relationship.left_source_id
      && formData.right_source_id === relationship.right_source_id
      && formData.cardinality === relationship.cardinality;
    return sameOrder ? relationship.filter_direction : null;
  }, [isDraft, isSuggested, relationship, formData]);

  const semanticSummary = useMemo(
    () => describeSemanticLookupSummary({
      semanticDiag,
      profileDiag: activeProfileDiag,
      hasBlockingError,
      cardinality: formData.cardinality,
      labels: sourceLabels,
      isPreviewLoading: previewState.loading,
      canCheckKeys,
      isFromSaved: isFromSavedSummary,
      serverFilterDirection: isFromSavedSummary ? savedRecord.filter_direction : null,
      proposedFilterDirection: proposedCandidateFilterDirection,
    }),
    [
      semanticDiag,
      activeProfileDiag,
      hasBlockingError,
      formData.cardinality,
      sourceLabels,
      previewState.loading,
      canCheckKeys,
      isFromSavedSummary,
      savedRecord.filter_direction,
      proposedCandidateFilterDirection,
    ]
  );

  const canSwap = Boolean(formData.left_source_id && formData.right_source_id && !isSubmitting);
  const canActivate = Boolean(!validationError && !isSubmitting);
>>>>>>> Stashed changes

  return (
    <div className="relationship-inspector">
      <div className="inspector-header">
        <h3>{isDraft ? 'Create Relationship' : 'Edit Relationship'}</h3>
        <button className="close-btn" onClick={onCancel} aria-label="Close">&times;</button>
      </div>

      <div className="inspector-body">
        {error && (
          <div className="inspector-alert error" role="alert">
            {error}
          </div>
        )}

        {!isDraft && (
          <div className="status-panel">
            <div className="status-row">
              <span className="status-label">Validation:</span>
              <span className={`status-value badge-${relationship.validation_state}`}>
                {relationship.validation_state}
              </span>
            </div>
            <div className="status-row">
              <span className="status-label">Status:</span>
              <span className={`status-value ${relationship.is_active ? 'active' : 'inactive'}`}>
                {relationship.is_active ? 'Active' : 'Inactive'}
              </span>
            </div>
            <div className="status-row">
              <span className="status-label">Confirmed:</span>
              <span>{relationship.is_confirmed ? 'Yes' : 'No'}</span>
            </div>
            <div className="status-row">
              <span className="status-label">Version:</span>
              <span>{relationship.version}</span>
            </div>
            <div className="status-row">
              <span className="status-label">Validated:</span>
              <span>{relationship.validated_at ? new Date(relationship.validated_at).toLocaleString() : 'Never'}</span>
            </div>
          </div>
        )}

        <div className="form-section">
          <div className="source-headers">
            {isDraft ? (
              <select
                value={formData.left_source_id}
<<<<<<< Updated upstream
                onChange={(e) => setFormData({...formData, left_source_id: e.target.value, field_pairs: [{left_field: '', right_field: ''}]})}
=======
                onChange={(e) => updateFormConfig((prev) => ({
                  ...prev,
                  left_source_id: e.target.value,
                  field_pairs: [{ left_field: '', right_field: '' }],
                }), { resetAutoCardinality: true })}
>>>>>>> Stashed changes
                className="source-select"
              >
                <option value="">Select Left Source...</option>
                {sources.map(s => <option key={s.source_id} value={s.source_id}>{s.alias || s.name}</option>)}
              </select>
            ) : (
              <div className="source-name" title={leftSource?.name}>{leftSource?.alias || leftSource?.name || 'Left Source'}</div>
            )}

            <div className="link-icon">↔</div>

            {isDraft ? (
              <select
                value={formData.right_source_id}
<<<<<<< Updated upstream
                onChange={(e) => setFormData({...formData, right_source_id: e.target.value, field_pairs: [{left_field: '', right_field: ''}]})}
=======
                onChange={(e) => updateFormConfig((prev) => ({
                  ...prev,
                  right_source_id: e.target.value,
                  field_pairs: [{ left_field: '', right_field: '' }],
                }), { resetAutoCardinality: true })}
>>>>>>> Stashed changes
                className="source-select"
              >
                <option value="">Select Right Source...</option>
                {sources.map(s => <option key={s.source_id} value={s.source_id}>{s.alias || s.name}</option>)}
              </select>
            ) : (
              <div className="source-name" title={rightSource?.name}>{rightSource?.alias || rightSource?.name || 'Right Source'}</div>
            )}
          </div>

          <div className="field-pairs">
            <h4>Field Pairs</h4>
            {formData.field_pairs.map((pair, idx) => (
              <div key={idx} className="field-pair-row">
                <select
                  value={pair.left_field}
                  onChange={(e) => handleFieldChange(idx, 'left_field', e.target.value)}
                  className="field-select"
                >
                  <option value="">Select field...</option>
                  {leftSource?.schema?.map(f => <option key={f.name} value={f.name}>{f.name}</option>)}
                </select>

                <span className="equals-sign">=</span>

                <select
                  value={pair.right_field}
                  onChange={(e) => handleFieldChange(idx, 'right_field', e.target.value)}
                  className="field-select"
                >
                  <option value="">Select field...</option>
                  {rightSource?.schema?.map(f => <option key={f.name} value={f.name}>{f.name}</option>)}
                </select>

                <button
                  className="remove-pair-btn"
                  onClick={() => removeFieldPair(idx)}
                  disabled={formData.field_pairs.length <= 1}
                  title="Remove pair"
                >&times;</button>
              </div>
            ))}
            <button className="btn-secondary btn-small add-pair-btn" onClick={addFieldPair}>
              + Add Field Pair
            </button>
          </div>

          <div className="config-grid">
            <div className="config-group">
              <label>Cardinality</label>
              <select
                value={formData.cardinality}
                onChange={(e) => setFormData({...formData, cardinality: e.target.value})}
              >
                <option value="one_to_one">One to One (1:1)</option>
                <option value="one_to_many">One to Many (1:N)</option>
                <option value="many_to_one">Many to One (N:1)</option>
                <option value="many_to_many">Many to Many (N:M)</option>
              </select>
            </div>

            <div className="config-group">
              <label>Join Behavior</label>
              <select
                value={formData.join_behavior}
                onChange={(e) => setFormData({...formData, join_behavior: e.target.value})}
              >
                <option value="inner">Inner</option>
                <option value="left">Left</option>
                <option value="right">Right</option>
                <option value="full">Full Outer</option>
              </select>
            </div>

            <div className="config-group">
              <label>Filter Direction</label>
              <select
                value={formData.filter_direction}
                onChange={(e) => setFormData({...formData, filter_direction: e.target.value})}
              >
                <option value="none">None</option>
                <option value="left_to_right">Left → Right</option>
                <option value="right_to_left">Right → Left</option>
                <option value="both">Both</option>
              </select>
            </div>
          </div>
        </div>

<<<<<<< Updated upstream
        {canCheckKeys && (
          <div className="diagnostics-section" aria-label="Join key check">
            <KeyCheckButton
              key={JSON.stringify([workspaceId, relationship.relationship_id || relationship._draftId, version, formData])}
              endpoint={`/api/data-workspaces/${encodeURIComponent(workspaceId)}/relationship-key-preview`}
              payload={formData}
              className="btn-secondary"
              disabled={isSubmitting}
            >
              {({ diagnostics: preview }) => <RelationshipDiagnostics diagnostics={preview} labels={sourceLabels} />}
            </KeyCheckButton>
=======
          <div className="config-group">
            <label htmlFor="ri-cardinality">Cardinality</label>
            <select
              id="ri-cardinality"
              value={formData.cardinality}
              onChange={(e) => {
                cardinalityManuallySetRef.current = true;
                updateFormConfig(
                  (prev) => ({ ...prev, cardinality: e.target.value }),
                  { clearPreview: true }
                );
              }}
              disabled={isSubmitting}
            >
              <option value="one_to_one">One to One (1:1)</option>
              <option value="one_to_many">One to Many (1:N)</option>
              <option value="many_to_one">Many to One (N:1)</option>
              <option value="many_to_many">Many to Many (N:M)</option>
            </select>
          </div>

          {isLegacy ? (
            <div className="ri-legacy-summary" aria-label="Legacy merge semantics">
              <div className="ri-summary-header">
                <span className="ri-summary-title">Stored legacy merge behavior</span>
                <span className="ri-summary-state">Read-only</span>
              </div>
              <dl className="ri-meta-list">
                <div className="ri-meta-row">
                  <dt>Join behavior</dt>
                  <dd>{formatLegacyJoinLabel(formData.legacy_join_behavior, sourceLabels.left, sourceLabels.right)}</dd>
                </div>
                <div className="ri-meta-row">
                  <dt>Filter direction</dt>
                  <dd>{formatFilterDirectionLabel(formData.legacy_filter_direction, sourceLabels.left, sourceLabels.right)}</dd>
                </div>
              </dl>
              <p className="ri-summary-footnote">
                Saved legacy settings remain read-only on edit. To adopt engine-owned semantic lookup, deactivate this link and create a new relationship.
              </p>
            </div>
          ) : (
            <div
              className={`ri-semantic-summary tone-${semanticSummary.tone}`}
              aria-label="Lookup behavior summary"
            >
              <div className="ri-summary-header">
                <span className="ri-summary-title">Semantic lookup</span>
                <span className="ri-summary-state">{semanticSummary.status}</span>
              </div>
              <p className="ri-summary-headline">{semanticSummary.headline}</p>
              <p className="ri-summary-body">{semanticSummary.body}</p>
              {semanticSummary.filterDirectionLabel && (
                <dl className="ri-meta-list">
                  <div className="ri-meta-row">
                    <dt>Filter direction</dt>
                    <dd>
                      <span>{semanticSummary.filterDirectionLabel}</span>
                      {semanticSummary.filterDirectionMeta && (
                        <span className="ri-meta-qualifier"> · {semanticSummary.filterDirectionMeta}</span>
                      )}
                    </dd>
                  </div>
                </dl>
              )}
            </div>
          )}

          {statusNotice && (
            <div className="ri-inline-notice" role="status" aria-live="polite">
              {statusNotice}
            </div>
          )}
        </section>

        <section className="ri-section" aria-label="Join key check">
          <div className="ri-section-header">
            <h4 className="ri-section-title">Key Check &amp; Diagnostics</h4>
            {canCheckKeys && (
              <button
                type="button"
                className="ri-btn ri-btn-secondary ri-btn-sm"
                onClick={() => runKeyPreview(formData, workspaceId, identityKey)}
                disabled={isSubmitting}
              >
                Check keys
              </button>
            )}
          </div>

          {previewState.loading && (
            <p className="ri-preview-status" role="status" aria-live="polite">
              Checking keys…
            </p>
          )}

          {previewState.error && (
            <div className="ri-preview-error" role="alert">
              <span>{previewState.error}</span>
              {canCheckKeys && (
                <button
                  type="button"
                  className="ri-btn ri-btn-ghost ri-btn-sm"
                  onClick={() => runKeyPreview(formData, workspaceId, identityKey)}
                  disabled={isSubmitting}
                >
                  Retry check
                </button>
              )}
            </div>
          )}

          {activeDiagnostics.length > 0 ? (
            <DiagnosticsGroups
              diagnostics={activeDiagnostics}
              labels={sourceLabels}
              executionMode={executionMode}
              legacyJoinBehavior={formData.legacy_join_behavior}
              fieldPairs={formData.field_pairs}
            />
          ) : (
            !previewState.loading && !previewState.error && (
              <p className="ri-empty-hint">
                {canCheckKeys
                  ? 'Select Check keys to inspect uniqueness, missing keys, and row coverage.'
                  : 'Choose two sources and at least one matching column pair to inspect row coverage.'}
              </p>
            )
          )}
        </section>
      </div>

      <div className="inspector-footer">
        {pendingAction && (
          <div className="ri-pending-status" role="status" aria-live="polite">
            {pendingAction === 'activate' && 'Saving and activating relationship…'}
            {pendingAction === 'draft' && 'Saving inactive draft…'}
            {pendingAction === 'validate' && 'Validating relationship…'}
            {pendingAction === 'deactivate' && 'Deactivating relationship…'}
            {pendingAction === 'delete' && 'Deleting relationship…'}
            {pendingAction === 'reconcile' && 'Refreshing server state…'}
>>>>>>> Stashed changes
          </div>
        )}

        {showingSavedDiagnostics && diagnostics.length > 0 && (
          <div className="diagnostics-section">
            <h4>Diagnostics</h4>
            <RelationshipDiagnostics diagnostics={diagnostics} labels={sourceLabels} />
          </div>
        )}

        {!isDraft && (
          <div className="edit-warning">
            Note: Saving changes will deactivate the relationship and require fresh validation.
          </div>
        )}
      </div>

      <div className="inspector-footer">
        <div className="footer-left">
          {!isDraft && (
            <button
              className="btn-secondary"
              onClick={() => handleActivation(!relationship.is_active)}
              disabled={isSubmitting}
            >
              {relationship.is_active ? 'Deactivate' : 'Activate'}
            </button>
          )}
          {!isDraft && (
            <button
              className="btn-secondary"
              onClick={handleValidate}
              disabled={isSubmitting}
            >
              Validate
            </button>
          )}
          {!isDraft && (
            <button
              className="btn-danger"
              onClick={handleDelete}
              disabled={isSubmitting}
            >
              Delete
            </button>
          )}
        </div>
        <div className="footer-right">
          <button className="btn-secondary" onClick={onCancel} disabled={isSubmitting}>
            Cancel
          </button>
          <button className="btn-primary" onClick={handleSave} disabled={isSubmitting}>
            {isDraft ? 'Create' : 'Save Changes'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default RelationshipInspector;
