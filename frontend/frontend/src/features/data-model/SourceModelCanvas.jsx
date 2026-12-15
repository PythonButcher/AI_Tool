import React, { useState, useEffect, useMemo, useCallback, useRef, useContext } from 'react';
import { ReactFlow, Controls, Background, MarkerType, Handle, Position, ConnectionMode, useNodesState, useEdgesState } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './SourceModelCanvas.css';
import RelationshipInspector from './RelationshipInspector';
import AddSourcePanel from './AddSourcePanel';
import BusinessObjectsPanel from './BusinessObjectsPanel';
import { DataContext } from '../../context/DataContext';

const API_URL = process.env.REACT_APP_API_URL || 'http://localhost:5000';

const CARDINALITY_SHORT = {
  one_to_one: '1:1',
  one_to_many: '1:N',
  many_to_one: 'N:1',
  many_to_many: 'N:M',
};

function buildNormalizedLinkSignatures(link) {
  const pairs = Array.isArray(link?.field_pairs) ? link.field_pairs : [];
  const forwardPairs = pairs
    .map((pair) => `${pair.left_field || ''}=${pair.right_field || ''}`)
    .sort();
  const reversedPairs = pairs
    .map((pair) => `${pair.right_field || ''}=${pair.left_field || ''}`)
    .sort();

  const forward = JSON.stringify([
    link?.left_source_id || '',
    link?.right_source_id || '',
    forwardPairs,
  ]);
  const reversed = JSON.stringify([
    link?.right_source_id || '',
    link?.left_source_id || '',
    reversedPairs,
  ]);
  return [forward, reversed];
}

function isCandidateEquivalentToStored(candidate, storedRelationships) {
  if (!candidate || !Array.isArray(storedRelationships) || storedRelationships.length === 0) {
    return false;
  }
  const [candForward, candReversed] = buildNormalizedLinkSignatures(candidate);
  return storedRelationships.some((rel) => {
    const [relForward] = buildNormalizedLinkSignatures(rel);
    return relForward === candForward || relForward === candReversed;
  });
}

function formatFieldPairsSummary(fieldPairs) {
  if (!Array.isArray(fieldPairs) || fieldPairs.length === 0) return '';
  return fieldPairs
    .map((pair) => `${pair.left_field} = ${pair.right_field}`)
    .join(', ');
}

async function safeParseJson(response) {
  try {
    const data = await response.json();
    if (!data || typeof data !== 'object') {
      return { ok: false, data: null };
    }
    return { ok: true, data };
  } catch (err) {
    return { ok: false, data: null };
  }
}

const SourceNode = ({ data }) => {
  const { source } = data;
  const isPrimary = source.role === 'primary';

  return (
    <div className={`source-node ${isPrimary ? 'primary' : 'context'}`}>
      <div className="node-header">
        <span className="node-title">{source.alias || source.name}</span>
        {isPrimary && <span className="badge">Primary</span>}
      </div>
      <div className="node-body">
        {source.schema && source.schema.map((field) => (
          <div key={field.name} className="field-row">
            <Handle type="target" position={Position.Left} id={field.name} className="field-handle target-handle" />
            <span className="field-name" title={field.name}>{field.name}</span>
            <span className="field-type">{field.data_type}</span>
            <Handle type="source" position={Position.Right} id={field.name} className="field-handle source-handle" />
          </div>
        ))}
      </div>
    </div>
  );
};

const SourceModelCanvas = ({ workspaceId }) => {
  const [sources, setSources] = useState([]);
  const [relationships, setRelationships] = useState([]);
  const [workspaceKind, setWorkspaceKind] = useState(null);
  const [candidates, setCandidates] = useState([]);
  const [candidatesLoading, setCandidatesLoading] = useState(false);
  const [candidatesError, setCandidatesError] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const { activeWorkspace, refreshWorkspace, setWorkspaceEnvelope, recordWorkspaceMutationConflict } = useContext(DataContext);
  const workspace = activeWorkspace;
  const [showAddSource, setShowAddSource] = useState(false);
  const [showBusinessObjects, setShowBusinessObjects] = useState(false);
  const businessObjectsBtnRef = useRef(null);

  const [draftRelationship, setDraftRelationship] = useState(null);
  const [selectedRelationship, setSelectedRelationship] = useState(null);
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);

  const fetchIdRef = useRef(0);
  const abortControllerRef = useRef(null);
  const fetchPromiseRef = useRef(null);
  const candidateFetchIdRef = useRef(0);
  const candidateAbortRef = useRef(null);
  const workspaceIdRef = useRef(workspaceId);
  const editorSessionRef = useRef(0);
  const editorOpenRef = useRef(false);

  workspaceIdRef.current = workspaceId;

  const isPostgresWorkspace = (workspaceKind || workspace?.workspace_kind) === 'postgres';

  const sourceLabelById = useMemo(() => {
    const map = {};
    sources.forEach((src) => {
      map[src.source_id] = src.alias || src.name || src.source_id;
    });
    return map;
  }, [sources]);

  const visibleCandidates = useMemo(() => {
    const seen = new Set();
    return candidates.filter((cand) => {
      if (isCandidateEquivalentToStored(cand, relationships)) {
        return false;
      }
      const [forward, reversed] = buildNormalizedLinkSignatures(cand);
      if (seen.has(forward) || seen.has(reversed)) {
        return false;
      }
      seen.add(forward);
      seen.add(reversed);
      return true;
    });
  }, [candidates, relationships]);

  const openDraft = useCallback((draft) => {
    editorSessionRef.current += 1;
    editorOpenRef.current = true;
    setDraftRelationship(draft);
    setSelectedRelationship(null);
  }, []);

  const openSavedRelationship = useCallback((rel) => {
    editorSessionRef.current += 1;
    editorOpenRef.current = true;
    setDraftRelationship(null);
    setSelectedRelationship(rel);
  }, []);

  const handleCancel = useCallback(() => {
    editorSessionRef.current += 1;
    editorOpenRef.current = false;
    setDraftRelationship(null);
    setSelectedRelationship(null);
  }, []);

  const fetchCandidates = useCallback(async (targetWorkspaceId) => {
    const wsId = targetWorkspaceId || workspaceIdRef.current;
    if (!wsId) return;

    const currentCandFetchId = ++candidateFetchIdRef.current;
    if (candidateAbortRef.current) {
      candidateAbortRef.current.abort();
    }
    const controller = new AbortController();
    candidateAbortRef.current = controller;

    setCandidatesLoading(true);
    setCandidatesError('');

    try {
      const response = await fetch(
        `${API_URL}/api/data-workspaces/${encodeURIComponent(wsId)}/relationship-candidates`,
        {
          method: 'POST',
          signal: controller.signal,
        }
      );

      if (
        controller.signal.aborted
        || currentCandFetchId !== candidateFetchIdRef.current
        || workspaceIdRef.current !== wsId
      ) {
        return;
      }

      const parsed = await safeParseJson(response);
      if (currentCandFetchId !== candidateFetchIdRef.current || workspaceIdRef.current !== wsId) {
        return;
      }

      if (!parsed.ok) {
        setCandidates([]);
        setCandidatesError('Received an unreadable response while loading declared links.');
        return;
      }

      if (!response.ok) {
        setCandidates([]);
        setCandidatesError(parsed.data?.error?.message || 'Unable to load declared PostgreSQL links.');
        return;
      }

      if (!Array.isArray(parsed.data?.candidates)) {
        setCandidates([]);
        setCandidatesError('Declared links response was incomplete. Retry to load suggestions.');
        return;
      }

      setCandidates(parsed.data.candidates);
      setCandidatesError('');
    } catch (err) {
      if (
        err?.name === 'AbortError'
        || currentCandFetchId !== candidateFetchIdRef.current
        || workspaceIdRef.current !== wsId
      ) {
        return;
      }
      setCandidates([]);
      setCandidatesError(err?.message || 'Declared link suggestions are currently unavailable.');
    } finally {
      if (currentCandFetchId === candidateFetchIdRef.current && workspaceIdRef.current === wsId) {
        setCandidatesLoading(false);
      }
    }
  }, []);

  const fetchWorkspaceData = useCallback(() => {
    if (!workspaceId) return Promise.resolve();

    const targetWorkspaceId = workspaceId;
    const currentFetchId = ++fetchIdRef.current;

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const abortController = new AbortController();
    abortControllerRef.current = abortController;
    const signal = abortController.signal;

    setLoading(true);
    setError(null);

    const doFetch = async () => {
      try {
        const envelope = await refreshWorkspace(targetWorkspaceId);
        if (!envelope) {
          throw new Error('Failed to refresh workspace context');
        }

        if (currentFetchId !== fetchIdRef.current || workspaceIdRef.current !== targetWorkspaceId) {
          return fetchPromiseRef.current;
        }

        const currentWorkspace = envelope.workspace;
        const workspaceSources = currentWorkspace?.sources || [];
        const detectedKind = currentWorkspace?.workspace_kind || null;
        setWorkspaceKind(detectedKind);

        const mergedSources = await Promise.all(workspaceSources.map(async (wsSrc) => {
          const memberSource = { workspace_id: currentWorkspace?.workspace_id || targetWorkspaceId, ...wsSrc };
          try {
            const res = await fetch(`${API_URL}/api/data-sources/${wsSrc.source_id}`, { signal });
            const parsed = await safeParseJson(res);
            if (!res.ok || !parsed.ok) return memberSource;
            return { ...parsed.data.source, ...memberSource };
          } catch (e) {
            return memberSource;
          }
        }));

        const relRes = await fetch(
          `${API_URL}/api/data-workspaces/${encodeURIComponent(targetWorkspaceId)}/relationships`,
          { signal }
        );
        const parsedRels = await safeParseJson(relRes);
        if (!parsedRels.ok) {
          throw new Error('Received an unexpected response while loading relationships.');
        }
        if (!relRes.ok) {
          throw new Error(parsedRels.data?.error?.message || 'Failed to fetch relationships');
        }
        const fetchedRelationships = (parsedRels.data?.relationships || []).map((rel) => ({
          workspace_id: currentWorkspace?.workspace_id || targetWorkspaceId,
          ...rel,
        }));

        if (currentFetchId !== fetchIdRef.current || workspaceIdRef.current !== targetWorkspaceId) {
          return fetchPromiseRef.current;
        }

        setSources(mergedSources);
        setRelationships(fetchedRelationships);

        setSelectedRelationship((current) => {
          if (!editorOpenRef.current || !current) return null;
          return fetchedRelationships.find((r) => r.relationship_id === current.relationship_id) || null;
        });

        if (detectedKind === 'postgres') {
          fetchCandidates(targetWorkspaceId);
        } else {
          candidateFetchIdRef.current += 1;
          candidateAbortRef.current?.abort();
          setCandidates([]);
          setCandidatesLoading(false);
          setCandidatesError('');
        }

        return fetchedRelationships;
      } catch (err) {
        if (err.name === 'AbortError') {
          if (currentFetchId !== fetchIdRef.current) return fetchPromiseRef.current;
          throw err;
        }
        if (currentFetchId !== fetchIdRef.current || workspaceIdRef.current !== targetWorkspaceId) {
          return fetchPromiseRef.current;
        }
        setError(err);
        throw err;
      } finally {
        if (currentFetchId === fetchIdRef.current) setLoading(false);
      }
    };

    const promise = doFetch();
    fetchPromiseRef.current = promise;
    return promise;
  }, [workspaceId, refreshWorkspace, fetchCandidates]);

  useEffect(() => {
    editorSessionRef.current += 1;
    editorOpenRef.current = false;
    setDraftRelationship(null);
    setSelectedRelationship(null);
    setCandidates([]);
    setCandidatesError('');
    setCandidatesLoading(false);
    setWorkspaceKind(null);

    fetchWorkspaceData().catch(() => {});
    return () => {
      fetchIdRef.current += 1;
      candidateFetchIdRef.current += 1;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      if (candidateAbortRef.current) {
        candidateAbortRef.current.abort();
      }
    };
  }, [fetchWorkspaceData]);

  const handleRefresh = useCallback(async (relId) => {
    const rels = await fetchWorkspaceData();
    if (Array.isArray(rels) && relId) {
      return rels.find((r) => r.relationship_id === relId);
    }
    return rels;
  }, [fetchWorkspaceData]);

  const handleAddSourceSuccess = useCallback(async (conflictRefresh = false, responseData = null) => {
    if (responseData && responseData.workspace && responseData.analysis_context) {
      setWorkspaceEnvelope({ workspace: responseData.workspace, analysis_context: responseData.analysis_context });
    }

    await fetchWorkspaceData();

    if (!conflictRefresh) {
      setShowAddSource(false);
    }
  }, [fetchWorkspaceData, setWorkspaceEnvelope]);

  const handleSaveAndRefresh = useCallback(async (updatedRel) => {
    const startedWorkspaceId = workspaceIdRef.current;
    const startedSession = editorSessionRef.current;

    if (
      updatedRel?.workspace_id
      && updatedRel.workspace_id !== workspaceIdRef.current
    ) {
      return;
    }

    setRelationships((prev) => {
      const idx = prev.findIndex((r) => r.relationship_id === updatedRel.relationship_id);
      if (idx !== -1) {
        const next = [...prev];
        next[idx] = updatedRel;
        return next;
      }
      return [...prev, updatedRel];
    });

    if (editorOpenRef.current && startedSession === editorSessionRef.current) {
      setDraftRelationship(null);
      setSelectedRelationship(updatedRel);
    }

    const refreshed = await handleRefresh();
    if (workspaceIdRef.current !== startedWorkspaceId) return;

    if (
      Array.isArray(refreshed)
      && editorOpenRef.current
      && startedSession === editorSessionRef.current
    ) {
      const latest = refreshed.find((r) => r.relationship_id === updatedRel.relationship_id);
      if (latest) {
        setSelectedRelationship(latest);
      }
    }
  }, [handleRefresh]);

  const handleSelectCandidate = useCallback((candidate) => {
    openDraft({
      _draftId: `cand:${candidate.candidate_id}:${Date.now()}`,
      candidate_id: candidate.candidate_id,
      left_source_id: candidate.left_source_id,
      right_source_id: candidate.right_source_id,
      field_pairs: (candidate.field_pairs || []).map((pair) => ({
        left_field: pair.left_field,
        right_field: pair.right_field,
      })),
      cardinality: candidate.cardinality || 'many_to_one',
      execution_mode: candidate.execution_mode || 'semantic',
      filter_direction: candidate.filter_direction || null,
      is_suggested: true,
      is_confirmed: false,
      is_active: false,
      explanation: candidate.explanation,
      evidence: candidate.evidence,
    });
  }, [openDraft]);

  const onConnect = useCallback((params) => {
    if (params.source === params.target) return;

    openDraft({
      _draftId: Date.now(),
      left_source_id: params.source,
      right_source_id: params.target,
      field_pairs: [{ left_field: params.sourceHandle, right_field: params.targetHandle }],
      cardinality: 'many_to_one',
      execution_mode: 'semantic',
      autoDetectCardinality: true,
    });
  }, [openDraft]);

  const onEdgeClick = useCallback((event, edge) => {
    if (edge.data && edge.data.relationship) {
      openSavedRelationship(edge.data.relationship);
    }
  }, [openSavedRelationship]);

  const onPaneClick = useCallback(() => {
    if (!draftRelationship) {
      editorSessionRef.current += 1;
      editorOpenRef.current = false;
      setSelectedRelationship(null);
    }
  }, [draftRelationship]);

  useEffect(() => {
    const rfNodes = sources.map((src, i) => {
      const position = src.position
        ? { x: src.position.x ?? (250 * i + 100), y: src.position.y ?? 150 }
        : { x: 250 * i + 100, y: 150 };
      return {
        id: src.source_id,
        type: 'sourceNode',
        position,
        data: { source: src },
      };
    });
    setNodes(rfNodes);
  }, [sources, setNodes]);

  useEffect(() => {
    const rfEdges = relationships.map((rel) => {
      const isExecutable = Boolean(
        rel.is_active
        && rel.is_confirmed
        && rel.validation_state === 'valid'
        && rel.cardinality !== 'many_to_many'
      );

      let strokeColor = 'var(--text-tertiary)';
      if (isExecutable) {
        strokeColor = 'var(--accent-green)';
      } else if (
        rel.validation_state === 'invalid'
        || rel.validation_state === 'blocked'
        || rel.cardinality === 'many_to_many'
      ) {
        strokeColor = 'var(--accent-red)';
      } else {
        strokeColor = 'var(--accent-warning)';
      }

      const isSelected = selectedRelationship?.relationship_id === rel.relationship_id;
      if (isSelected) {
        strokeColor = 'var(--accent-blue)';
      }

      const statusList = [];
      if (!rel.is_active) statusList.push('Inactive');
      if (!rel.is_confirmed) statusList.push('Unconfirmed');
      if (rel.validation_state && rel.validation_state !== 'valid') statusList.push(rel.validation_state);
      if (rel.cardinality === 'many_to_many') statusList.push('many_to_many');

      const isLegacyEdge = rel.execution_mode === 'legacy_merge';
      const statusText = isExecutable
        ? (isLegacyEdge ? 'Active · Legacy' : 'Active')
        : statusList.join(', ');
      const labelText = `${rel.cardinality}\n(${statusText})`;

      return {
        id: rel.relationship_id,
        source: rel.left_source_id,
        target: rel.right_source_id,
        sourceHandle: rel.field_pairs && rel.field_pairs[0] ? rel.field_pairs[0].left_field : undefined,
        targetHandle: rel.field_pairs && rel.field_pairs[0] ? rel.field_pairs[0].right_field : undefined,
        type: 'smoothstep',
        animated: isExecutable,
        label: labelText,
        style: { stroke: strokeColor, strokeWidth: isSelected ? 3.5 : (isExecutable ? 2.5 : 2) },
        markerEnd: { type: MarkerType.ArrowClosed, color: strokeColor },
        data: { relationship: rel, isExecutable },
      };
    });

    if (draftRelationship && draftRelationship.left_source_id && draftRelationship.right_source_id) {
      rfEdges.push({
        id: 'draft-edge',
        source: draftRelationship.left_source_id,
        target: draftRelationship.right_source_id,
        sourceHandle: draftRelationship.field_pairs[0]?.left_field,
        targetHandle: draftRelationship.field_pairs[0]?.right_field,
        type: 'smoothstep',
        animated: true,
        label: 'Draft',
        style: { stroke: 'var(--accent-blue)', strokeWidth: 2.5, strokeDasharray: '5,5' },
        markerEnd: { type: MarkerType.ArrowClosed, color: 'var(--accent-blue)' },
      });
    }

    setEdges(rfEdges);
  }, [relationships, selectedRelationship, draftRelationship, setEdges]);

  const onNodeDragStop = useCallback(async (event, node) => {
    const sourceId = node.id;
    const { x, y } = node.position;

    if (!Number.isFinite(x) || !Number.isFinite(y)) return;

    try {
      const res = await fetch(`${API_URL}/api/data-workspaces/${workspaceId}/sources/${sourceId}/position`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          version: activeWorkspace.version,
          position: { x, y },
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        if (data.error?.code === 'workspace_version_conflict') {
          recordWorkspaceMutationConflict({
            code: 'workspace_version_conflict',
            message: data.error.message,
            attemptedVersion: activeWorkspace.version,
          });
          await refreshWorkspace(workspaceId);
          return;
        }
        throw new Error(data.error?.message || 'Failed to save position');
      }

      if (data.workspace) {
        setWorkspaceEnvelope({ workspace: data.workspace }, true);
        await refreshWorkspace(workspaceId);
      }
    } catch (err) {
      setError(err);
    }
  }, [workspaceId, activeWorkspace, setWorkspaceEnvelope, refreshWorkspace, recordWorkspaceMutationConflict]);

  const nodeTypes = useMemo(() => ({ sourceNode: SourceNode }), []);

  if (loading && sources.length === 0) return <div className="canvas-state" role="status" aria-live="polite">Loading data model...</div>;
  if (error && sources.length === 0) {
    return <div className="canvas-state error" role="alert" aria-live="assertive">{error.message}</div>;
  }
  if (!workspaceId) {
    return <div className="canvas-state empty" role="status" aria-live="polite">No active workspace. Upload data to begin modeling.</div>;
  }
  if (sources.length === 0) {
    return <div className="canvas-state empty" role="status" aria-live="polite">Workspace has no sources.</div>;
  }

  const activeRelationship = draftRelationship || selectedRelationship;

  return (
    <div className={`source-model-canvas ${activeRelationship ? 'has-inspector' : ''}`}>
      {workspace && (
        <div className="canvas-command-bar">
          {isPostgresWorkspace && (
            <section className="declared-links-tray" aria-label="Declared PostgreSQL links">
              <div className="declared-links-header">
                <span className="declared-links-title">Declared links</span>
                {candidatesLoading ? (
                  <span className="declared-links-status" role="status" aria-live="polite">
                    Loading foreign keys…
                  </span>
                ) : (
                  visibleCandidates.length > 0 && (
                    <span className="declared-links-count">
                      {visibleCandidates.length} available
                    </span>
                  )
                )}
              </div>

              {candidatesError ? (
                <div className="declared-links-error" role="alert">
                  <span>{candidatesError}</span>
                  <button
                    type="button"
                    className="declared-retry-btn"
                    onClick={() => fetchCandidates(workspaceId)}
                  >
                    Retry
                  </button>
                </div>
              ) : !candidatesLoading && visibleCandidates.length === 0 ? (
                <div className="declared-links-empty" role="status">
                  {candidates.length > 0
                    ? 'All declared links are already configured.'
                    : 'No declared foreign keys found.'}
                </div>
              ) : (
                <ul className="declared-links-list">
                  {visibleCandidates.map((candidate) => {
                    const leftLabel = sourceLabelById[candidate.left_source_id] || candidate.left_source_id;
                    const rightLabel = sourceLabelById[candidate.right_source_id] || candidate.right_source_id;
                    const columnsText = formatFieldPairsSummary(candidate.field_pairs);
                    const cardinalityCode = CARDINALITY_SHORT[candidate.cardinality] || '';
                    return (
                      <li key={candidate.candidate_id} className="declared-link-row">
                        <button
                          type="button"
                          className="declared-link-btn"
                          onClick={() => handleSelectCandidate(candidate)}
                        >
                          <span className="declared-link-top">
                            <span className="declared-link-tables">
                              {leftLabel} → {rightLabel}
                            </span>
                            {cardinalityCode && (
                              <span className="declared-link-cardinality">{cardinalityCode}</span>
                            )}
                          </span>
                          <span className="declared-link-columns">{columnsText}</span>
                          {candidate.evidence?.constraint_name && (
                            <span className="declared-link-meta">
                              {candidate.evidence.constraint_name}
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          )}

          <div className="canvas-header">
            <button
              ref={businessObjectsBtnRef}
              type="button"
              className="btn btn-secondary bo-entry-btn"
              onClick={() => setShowBusinessObjects(true)}
              aria-label="Business Objects"
              aria-expanded={showBusinessObjects}
            >
              Business Objects
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => openDraft({
                _draftId: Date.now(),
                left_source_id: '',
                right_source_id: '',
                field_pairs: [{ left_field: '', right_field: '' }],
                cardinality: 'many_to_one',
                execution_mode: 'semantic',
                autoDetectCardinality: true,
              })}
              aria-label="Create Relationship"
            >
              Create Relationship
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setShowAddSource(true)}
              aria-label="Add Source"
            >
              Add Source
            </button>
          </div>
        </div>
      )}

      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeDragStop={onNodeDragStop}
        nodesConnectable={true}
        elementsSelectable={true}
        connectionMode={ConnectionMode.Loose}
        onConnect={onConnect}
        onEdgeClick={onEdgeClick}
        onPaneClick={onPaneClick}
      >
        <Background gap={20} color="var(--border-color)" />
        <Controls showInteractive={false} />
      </ReactFlow>

      {error && sources.length > 0 && (
        <div className="canvas-floating-error" role="alert" aria-live="assertive">
          {error.message}
        </div>
      )}

      {relationships.length === 0 && !draftRelationship && (
        <div className="no-relationships-overlay" role="status" aria-live="polite">
          No relationships defined. Connect fields between sources to draft one.
        </div>
      )}

      {activeRelationship && (
        <RelationshipInspector
          workspaceId={workspaceId}
          relationship={activeRelationship}
          sources={sources}
          onSave={handleSaveAndRefresh}
          onCancel={handleCancel}
          onRefresh={handleRefresh}
        />
      )}

      {showAddSource && workspace && (
        <AddSourcePanel
          workspace={workspace}
          existingSources={sources}
          onClose={() => setShowAddSource(false)}
          onSuccess={handleAddSourceSuccess}
        />
      )}

      {showBusinessObjects && (
        <BusinessObjectsPanel
          workspaceId={workspaceId}
          sources={sources}
          relationships={relationships}
          onRefreshModel={fetchWorkspaceData}
          triggerRef={businessObjectsBtnRef}
          onClose={() => setShowBusinessObjects(false)}
        />
      )}
    </div>
  );
};

export default SourceModelCanvas;
