import React, { useState, useEffect, useMemo, useCallback, useRef, useContext } from 'react';
import { ReactFlow, Controls, Background, MarkerType, Handle, Position, ConnectionMode, useNodesState, useEdgesState } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './SourceModelCanvas.css';
import RelationshipInspector from './RelationshipInspector';
import AddSourcePanel from './AddSourcePanel';
import BusinessObjectsPanel from './BusinessObjectsPanel';
import { DataContext } from '../../context/DataContext';

const API_URL = process.env.REACT_APP_API_URL || 'http://localhost:5000';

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
        {source.schema && source.schema.map(field => (
          <div key={field.name} className="field-row">
            <Handle type="target" position={Position.Left} id={field.name} style={{top: 'auto'}} className="field-handle target-handle" />
            <span className="field-name" title={field.name}>{field.name}</span>
            <span className="field-type">{field.data_type}</span>
            <Handle type="source" position={Position.Right} id={field.name} style={{top: 'auto'}} className="field-handle source-handle" />
          </div>
        ))}
      </div>
    </div>
  );
};

const SourceModelCanvas = ({ workspaceId }) => {
  const [sources, setSources] = useState([]);
  const [relationships, setRelationships] = useState([]);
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

  const handleSave = useCallback((updatedRel) => {
    setDraftRelationship(null);
    setSelectedRelationship(updatedRel);
    setRelationships(prev => {
      const idx = prev.findIndex(r => r.relationship_id === updatedRel.relationship_id);
      if (idx !== -1) {
        const next = [...prev];
        next[idx] = updatedRel;
        return next;
      }
      return [...prev, updatedRel];
    });
  }, []);

  const handleCancel = useCallback(() => {
    setDraftRelationship(null);
    setSelectedRelationship(null);
  }, []);

  const fetchWorkspaceData = useCallback(() => {
    if (!workspaceId) return Promise.resolve();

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
        const envelope = await refreshWorkspace(workspaceId);
        if (!envelope) {
          throw new Error('Failed to refresh workspace context');
        }

        if (currentFetchId !== fetchIdRef.current) return fetchPromiseRef.current;

        const currentWorkspace = envelope.workspace;
        const workspaceSources = currentWorkspace?.sources || [];

        const mergedSources = await Promise.all(workspaceSources.map(async (wsSrc) => {
          const memberSource = { workspace_id: currentWorkspace?.workspace_id || workspaceId, ...wsSrc };
          try {
            const res = await fetch(`${API_URL}/api/data-sources/${wsSrc.source_id}`, { signal });
            const data = await res.json();
            if (!res.ok) return memberSource;
            return { ...data.source, ...memberSource };
          } catch (e) {
            return memberSource;
          }
        }));

        const relRes = await fetch(`${API_URL}/api/data-workspaces/${workspaceId}/relationships`, { signal });
        const relData = await relRes.json();
        if (!relRes.ok) {
           throw new Error(relData.error?.message || 'Failed to fetch relationships');
        }
        const fetchedRelationships = (relData.relationships || []).map((rel) => ({
          workspace_id: currentWorkspace?.workspace_id || workspaceId,
          ...rel,
        }));

        if (currentFetchId !== fetchIdRef.current) return fetchPromiseRef.current;

        setSources(mergedSources);
        setRelationships(fetchedRelationships);

        // Reconcile selection if it exists (e.g. after validation or activation)
        setSelectedRelationship(current => {
           if (current) {
              return fetchedRelationships.find(r => r.relationship_id === current.relationship_id) || null;
           }
           return current;
        });

        return fetchedRelationships;
      } catch (err) {
        if (err.name === 'AbortError') {
           if (currentFetchId !== fetchIdRef.current) return fetchPromiseRef.current;
           throw err;
        }
        if (currentFetchId !== fetchIdRef.current) return fetchPromiseRef.current;
        setError(err);
        throw err;
      } finally {
        if (currentFetchId === fetchIdRef.current) setLoading(false);
      }
    };

    const promise = doFetch();
    fetchPromiseRef.current = promise;
    return promise;
  }, [workspaceId, refreshWorkspace]);

  useEffect(() => {
    fetchWorkspaceData().catch(() => {});
    return () => {
      fetchIdRef.current += 1;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, [fetchWorkspaceData]);

  const handleRefresh = useCallback(async (relId) => {
    const rels = await fetchWorkspaceData();
    if (rels && relId) {
      return rels.find(r => r.relationship_id === relId);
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
  }, [fetchWorkspaceData]);

  // Wrap handleSave to also refresh after updating selection
  const handleSaveAndRefresh = useCallback(async (updatedRel) => {
    handleSave(updatedRel);
    await handleRefresh();
  }, [handleSave, handleRefresh]);

  const onConnect = useCallback((params) => {
    if (params.source === params.target) return;

    setDraftRelationship({
      _draftId: Date.now(),
      left_source_id: params.source,
      right_source_id: params.target,
      field_pairs: [{ left_field: params.sourceHandle, right_field: params.targetHandle }],
<<<<<<< Updated upstream
      cardinality: 'one_to_one',
      join_behavior: 'inner',
      filter_direction: 'none'
=======
      cardinality: 'many_to_one',
      execution_mode: 'semantic',
      autoDetectCardinality: true,
>>>>>>> Stashed changes
    });
    setSelectedRelationship(null);
  }, []);

  const onEdgeClick = useCallback((event, edge) => {
    setDraftRelationship(null);
    if (edge.data && edge.data.relationship) {
      setSelectedRelationship(edge.data.relationship);
    }
  }, []);

  const onPaneClick = useCallback(() => {
    if (!draftRelationship) {
      setSelectedRelationship(null);
    }
  }, [draftRelationship]);

  useEffect(() => {
    const rfNodes = sources.map((src, i) => {
      const position = src.position ? { x: src.position.x ?? (250 * i + 100), y: src.position.y ?? 150 } : { x: 250 * i + 100, y: 150 };
      return {
        id: src.source_id,
        type: 'sourceNode',
        position: position,
        data: { source: src }
      };
    });
    setNodes(rfNodes);
  }, [sources, setNodes]);

  useEffect(() => {
    const rfEdges = relationships.map(rel => {
      const isExecutable = !rel.is_suggested && rel.is_active && rel.is_confirmed && rel.validation_state === 'valid' && rel.cardinality !== 'many_to_many';

      let strokeColor = '#888';
      if (isExecutable) strokeColor = '#4caf50'; // active, valid
      else if (rel.validation_state === 'invalid' || rel.validation_state === 'blocked' || rel.cardinality === 'many_to_many') strokeColor = '#dc3545';
      else strokeColor = '#ffc107'; // stale, suggested, unconfirmed

      const isSelected = selectedRelationship?.relationship_id === rel.relationship_id;
      if (isSelected) {
        strokeColor = '#0d6efd';
      }

      let statusList = [];
      if (rel.is_suggested) statusList.push('Suggested');
      if (!rel.is_active) statusList.push('Inactive');
      if (!rel.is_confirmed) statusList.push('Unconfirmed');
      if (rel.validation_state !== 'valid') statusList.push(rel.validation_state);
      if (rel.cardinality === 'many_to_many') statusList.push('many_to_many');

      const statusText = isExecutable ? 'Executable' : statusList.join(', ');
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
        style: { stroke: strokeColor, strokeWidth: isSelected ? 4 : (isExecutable ? 3 : 2) },
        markerEnd: { type: MarkerType.ArrowClosed, color: strokeColor },
        data: { relationship: rel }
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
        style: { stroke: '#0d6efd', strokeWidth: 3, strokeDasharray: '5,5' },
        markerEnd: { type: MarkerType.ArrowClosed, color: '#0d6efd' }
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
          position: { x, y }
        })
      });

      const data = await res.json();
      if (!res.ok) {
        if (data.error?.code === 'workspace_version_conflict') {
           recordWorkspaceMutationConflict({
             code: 'workspace_version_conflict',
             message: data.error.message,
             attemptedVersion: activeWorkspace.version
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
    <div className="source-model-canvas">
      {workspace && (
<<<<<<< Updated upstream
        <div className="canvas-header" style={{ position: 'absolute', top: 16, right: 16, zIndex: 10 }}>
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
          <button className="btn btn-secondary" style={{ marginRight: 8 }} onClick={() => {
            setDraftRelationship({
              _draftId: Date.now(),
              left_source_id: '',
              right_source_id: '',
              field_pairs: [{ left_field: '', right_field: '' }],
              cardinality: 'one_to_one',
              join_behavior: 'inner',
              filter_direction: 'none'
            });
            setSelectedRelationship(null);
          }} aria-label="Create Relationship">Create Relationship</button>
          <button className="btn btn-primary" onClick={() => setShowAddSource(true)} aria-label="Add Source">Add Source</button>
=======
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
>>>>>>> Stashed changes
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
