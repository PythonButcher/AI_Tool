import React, { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import {
  FaChartBar,
  FaChartLine,
  FaArrowUp,
  FaArrowRight,
  FaBars,
  FaCommentAlt,
  FaRedo,
  FaCheckCircle,
  FaChevronRight,
  FaCircle,
  FaChevronDown,
  FaDatabase,
  FaExclamationTriangle,
  FaExternalLinkAlt,
  FaEye,
  FaFilePdf,
  FaInfoCircle,
  FaLayerGroup,
  FaPlus,
  FaShieldAlt,
  FaTimes,
  FaThumbtack,
  FaMagic,
  FaBolt,
  FaBrain,
} from 'react-icons/fa';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Chip,
  IconButton,
  ListSubheader,
  Menu,
  MenuItem,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { DataContext } from '../../context/DataContext';
import { WarehouseContext } from '../../context/WarehouseContext';
import { useWindowContext } from '../../context/WindowContext';
import MentionDropdown from '../../components/data_management/MentionDropdown';
import { getWorkspacePortalContainer } from '../../components/layout/workspacePortal';
import { detectToken, extractTokens } from '../../utils/mentionUtils';
import { AICommands } from '../workflow/AiCommandBlock';
import { generateAiResultPdf } from '../../utils/aiResultPdfExport';
import AICharts from './AICharts';
import DashboardDraft from './DashboardDraft';
import ChatHistory from './ChatHistory';
import useChatConversations from './useChatConversations';
import { restoreConversation } from './chatConversations';
import { buildChatSuggestions } from './chatSuggestions';
import { canSaveResult, resultKey } from '../../utils/aiDashboardResults';
import { analyticsChatPrompt, analyticsChatRequest, CHAT_CONTEXT_KEY } from '../analytics/analyticsChatBridge';
import './AIShell.css';

const API_URL = process.env.REACT_APP_API_URL || 'http://localhost:5000';
const BI_ARTIFACT_TYPES = new Set(['answer', 'chart']);

/**
 * Keep only the compact session state required for grounded BI follow-ups.
 * Decision-workspace state is intentionally discarded so an older chat cannot
 * silently re-enter the retired Decision Intelligence experience.
 */
const buildBiSessionState = (rawState = {}) => {
  const {
    draft_workspace,
    decision_state,
    clarification_state,
    available_actions,
    action_state,
    capability_state,
    decision_readiness,
    ...biState
  } = rawState || {};

  return {
    ...biState,
    active_mode: 'explore',
  };
};

/**
 * AI Chat is now a BI-only surface. Unknown and Decision Intelligence artifact
 * types are rejected at the integration boundary instead of leaking into the UI.
 */
const filterBiArtifacts = (artifacts) => (
  Array.isArray(artifacts)
    ? artifacts.filter((artifact) => BI_ARTIFACT_TYPES.has(artifact?.type))
    : []
);

const TrustedResultCard = ({ biGrounding, analysisLineage }) => {
  if (!biGrounding && !analysisLineage) return null;

  const lineage = analysisLineage || biGrounding?.analysis_lineage;

  const {
    dataset,
    row_count,
    source_row_count,
    freshness = {},
    cleaning = {},
    metric_definition,
    aggregation,
    dimensions = [],
    filters = [],
    time_period
  } = biGrounding || {};

  const datasetName = dataset?.dataset_name || 'unknown';
  const rowCount = row_count ?? 'unknown';
  const sourceRowCount = source_row_count ?? 'unknown';
  const metricName = metric_definition?.label || metric_definition?.name;

  return (
    <details className="ai-shell__trusted-result">
      <summary className="ai-shell__trusted-header">
        <FaShieldAlt /> <span>Source, metric and filters</span>
      </summary>
      <div className="ai-shell__trusted-content">
        <div className="ai-shell__trusted-row">
          <span className="ai-shell__trusted-label">Dataset</span>
          <span className="ai-shell__trusted-value">{datasetName}</span>
        </div>
        <div className="ai-shell__trusted-row">
          <span className="ai-shell__trusted-label">Row Basis</span>
          <span className="ai-shell__trusted-value">
            {rowCount} {rowCount !== 'unknown' && sourceRowCount !== 'unknown' && rowCount !== sourceRowCount ? `(filtered from ${sourceRowCount})` : ''}
          </span>
        </div>
        <div className="ai-shell__trusted-row">
          <span className="ai-shell__trusted-label">Freshness</span>
          <span className="ai-shell__trusted-value">
            {freshness.state || 'unknown'}{freshness.as_of ? ` as of ${freshness.as_of}` : ''}
          </span>
        </div>
        <div className="ai-shell__trusted-row">
          <span className="ai-shell__trusted-label">Cleaning</span>
          <span className="ai-shell__trusted-value">{cleaning.state || 'unknown'}</span>
        </div>
        {(metricName || aggregation) && (
          <div className="ai-shell__trusted-row">
            <span className="ai-shell__trusted-label">Metric</span>
            <span className="ai-shell__trusted-value">
              {metricName || 'unknown'} {aggregation ? `[${aggregation}]` : ''}
            </span>
          </div>
        )}
        {dimensions.length > 0 && (
          <div className="ai-shell__trusted-row">
            <span className="ai-shell__trusted-label">Dimensions</span>
            <span className="ai-shell__trusted-value">
              {dimensions.map(d => d.label || d.name || 'unknown').join(', ')}
            </span>
          </div>
        )}
        {filters.length > 0 && (
          <div className="ai-shell__trusted-row">
            <span className="ai-shell__trusted-label">Filters</span>
            <span className="ai-shell__trusted-value">
              {filters.map(f => `${f.label || f.field || 'unknown'} ${f.operator || ''} ${f.value ?? f.values?.join(',') ?? ''}`).join(' AND ')}
            </span>
          </div>
        )}
        {time_period && (
          <div className="ai-shell__trusted-row">
            <span className="ai-shell__trusted-label">Time Period</span>
            <span className="ai-shell__trusted-value">
              {time_period.start || 'unknown'} to {time_period.end || 'unknown'}
            </span>
          </div>
        )}
        {lineage && lineage.sources && lineage.sources.length > 1 && (
          <div className="ai-shell__trusted-row" style={{ gridColumn: '1 / -1' }}>
            <span className="ai-shell__trusted-label">Model Lineage</span>
            <span className="ai-shell__trusted-value" style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
              {lineage.sources.map((s, idx) => (
                <React.Fragment key={idx}>
                  {idx > 0 && <FaLayerGroup style={{ opacity: 0.4, fontSize: '0.65rem' }} />}
                  <span>{s.source_alias || s.source_name || 'unknown'}</span>
                </React.Fragment>
              ))}
            </span>
            {lineage.relationships && lineage.relationships.length > 0 && (
              <span className="ai-shell__trusted-value" style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap', marginTop: '4px' }}>
                {lineage.relationships.map((rel, idx) => (
                  <span key={idx} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '2px 6px', border: '1px solid var(--border-color)', borderRadius: '4px', background: 'var(--bg-primary)', fontSize: '0.65rem', color: 'var(--text-secondary)' }}>
                    <FaLayerGroup style={{ fontSize: '0.55rem', opacity: 0.7 }} />
                    <span style={{ fontFamily: 'monospace', fontWeight: 600 }}>{rel.relationship_id}</span>
                    {rel.join_behavior ? <span>{rel.join_behavior} join</span> : rel.execution_mode === 'semantic' ? <span>semantic lookup</span> : null}
                    {rel.cardinality && <span>({rel.cardinality.replace(/_/g, ' ')})</span>}
                  </span>
                ))}
              </span>
            )}
          </div>
        )}
      </div>
    </details>
  );
};

/**
 * AI Chat keeps its established split-pane layout while returning to a focused
 * workflow: grounded answers, tables, charts, and conversational refinements.
 */
function AIChatConversation({ onOpenDashboard, windowActions, windowNotice, conversation, conversations, storageError, onSnapshot, onNewChat, onSelectChat, onRenameChat, onDeleteChat, onResetChat, isSidebarOpen, setIsSidebarOpen }) {
  const {
    activeWorkspace,
    cleanedData,
    fullData,
    setCleanedData,
    semanticModel,
    refreshSemanticModelFromDataset,
  } = useContext(DataContext);
  const { datasets = [], refreshDatasets } = useContext(WarehouseContext);
  const { addDashboardResults, openDashboard, dashboardItems: currentDashboardItems = [], analyticsWorkspace } = useWindowContext();
  const [saveTarget, setSaveTarget] = useState('');
  const [analyticsContext, setAnalyticsContext] = useState(null);
  const dashboardItems = analyticsWorkspace?.dashboards.find(board => board.state.id === (saveTarget || analyticsWorkspace.activeDashboardId))?.items || currentDashboardItems;

  const dataScope = useMemo(() => ({ workspaceId: activeWorkspace?.workspace_id, version: activeWorkspace?.version, semanticModel, cleanedData, fullData, analyticsContext }), [activeWorkspace?.workspace_id, activeWorkspace?.version, semanticModel, cleanedData, fullData, analyticsContext]);
  const [initial] = useState(() => restoreConversation(conversation, dataScope));
  const [userMessages, setUserMessages] = useState(initial.messages);
  const [userInput, setUserInput] = useState(initial.draft);
  const [modelMode, setModelMode] = useState(initial.modelMode);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(initial.error);
  const [governanceWarning, setGovernanceWarning] = useState(initial.governanceWarning);
  const [awaitingCleanInstructions, setAwaitingCleanInstructions] = useState(initial.awaitingCleanInstructions);
  const [sessionState, setSessionState] = useState(initial.sessionState);
  const [activeArtifact, setActiveArtifact] = useState(initial.activeArtifact);
  const [isResultsPaneOpen, setIsResultsPaneOpen] = useState(false);
  const [pinFeedbackIds, setPinFeedbackIds] = useState({});
  const [failedRequest, setFailedRequest] = useState(initial.failedRequest);
  const [notice, setNotice] = useState(initial.notice);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [chatAction, setChatAction] = useState(null);
  const [isChatActionOpen, setIsChatActionOpen] = useState(false);
  const [chatName, setChatName] = useState('');
  const [datasetMenuAnchor, setDatasetMenuAnchor] = useState(null);
  const [datasetMenuStatus, setDatasetMenuStatus] = useState('idle');
  const datasetMenuId = useId();

  const [mentionQuery, setMentionQuery] = useState(null);
  const [isMentionOpen, setIsMentionOpen] = useState(false);
  const [mentionPosition, setMentionPosition] = useState({ top: 0, left: 0 });
  const [mentionStartIndex, setMentionStartIndex] = useState(-1);
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  const shellRef = useRef(null);
  const getOverlayContainer = () => getWorkspacePortalContainer(shellRef.current?.ownerDocument);
  const inputRef = useRef(null);
  const resultsToggleRef = useRef(null);
  const resultsHeadingRef = useRef(null);
  const chatBodyRef = useRef(null);
  const requestRef = useRef(null);
  const scopeRef = useRef(dataScope);
  scopeRef.current = dataScope;
  const previousScope = useRef(dataScope);

  useEffect(() => {
    onSnapshot({ messages: userMessages, draft: userInput, modelMode, sessionState, activeArtifact, sourceScope: dataScope,
      awaitingCleanInstructions, failedRequest, error, governanceWarning, notice });
  }, [onSnapshot, userMessages, userInput, modelMode, sessionState, activeArtifact, dataScope,
    awaitingCleanInstructions, failedRequest, error, governanceWarning, notice]);

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => {
    if (!datasetMenuAnchor || !refreshDatasets) return undefined;
    const controller = new AbortController();
    axios.get(`${API_URL}/api/data-sources`, { signal: controller.signal }).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (!Array.isArray(data?.sources)) throw new Error('Invalid catalog response');
      refreshDatasets(data.sources.map(({ source_id, name }) => ({ id: source_id, name })));
      setDatasetMenuStatus('ready');
    }).catch(() => {
      if (!controller.signal.aborted) setDatasetMenuStatus('error');
    });
    return () => controller.abort();
  }, [datasetMenuAnchor, refreshDatasets]);

  useEffect(() => {
    const receive = () => {
      try {
        const raw = sessionStorage.getItem(CHAT_CONTEXT_KEY);
        if (!raw) return;
        const context = JSON.parse(raw);
        if (!context.source || !context.query) throw new Error('Invalid Analytics context.');
        sessionStorage.removeItem(CHAT_CONTEXT_KEY);
        setAnalyticsContext(context);
        setUserInput(previous => [previous, analyticsChatPrompt(context)].filter(Boolean).join('\n\n'));
      } catch (failure) { setError(failure.message); }
    };
    receive(); window.addEventListener(CHAT_CONTEXT_KEY, receive);
    return () => window.removeEventListener(CHAT_CONTEXT_KEY, receive);
  }, []);

  const navigationSnapshot = () => {
    const pending = requestRef.current;
    pending?.controller.abort();
    requestRef.current = null;
    return { messages: userMessages, draft: userInput || pending?.message || '', modelMode, sessionState, activeArtifact,
      sourceScope: dataScope, awaitingCleanInstructions, failedRequest, error, governanceWarning,
      notice: pending ? 'The pending request was stopped when you left this chat. Send your question again to continue.' : notice };
  };

  const startNewChat = () => onNewChat(navigationSnapshot(), conversation.id);
  const selectChat = id => {
    if (id !== conversation.id) onSelectChat(id, navigationSnapshot(), conversation.id);
    else { setIsHistoryOpen(false); inputRef.current?.focus(); }
  };
  const prepareChatAction = (kind, chat = conversation) => {
    setChatName(chat.title);
    setChatAction({ kind, chat });
    setIsChatActionOpen(true);
  };
  const applyChatAction = () => {
    if (chatAction.kind === 'rename') onRenameChat(chatAction.chat.id, chatName);
    else if (chatAction.kind === 'delete') onDeleteChat(chatAction.chat.id);
    else onResetChat();
    setIsChatActionOpen(false);
  };

  useEffect(() => {
    if (isResultsPaneOpen) resultsHeadingRef.current?.focus();
  }, [isResultsPaneOpen]);

  const closeResults = () => {
    setIsResultsPaneOpen(false);
    resultsToggleRef.current?.focus();
  };
  const suggestions = useMemo(() => buildChatSuggestions(semanticModel), [semanticModel]);
  const datasetLabel = sessionState.dataset_context?.dataset?.dataset_name
    || activeWorkspace?.name || activeWorkspace?.workspace_name || semanticModel?.dataset?.name || 'No data selected';
  const viewDashboard = () => {
    openDashboard();
    onOpenDashboard?.();
  };

  useEffect(() => {
    if (previousScope.current !== dataScope) {
      requestRef.current?.controller.abort();
      requestRef.current = null;
      setLoading(false);
      setSessionState({ active_mode: 'explore' });
      setAwaitingCleanInstructions(false);
      setActiveArtifact(null);
      setError(null);
      setFailedRequest(null);
      setGovernanceWarning(null);
      setNotice('Data context changed. Your earlier results remain available; new questions use the selected data.');
      previousScope.current = dataScope;
    }
  }, [dataScope]);

  useEffect(() => () => {
    requestRef.current?.controller.abort();
    requestRef.current = null;
  }, []);

  const connectionStatus = useMemo(() => {
    const dataLoaded = Boolean(activeWorkspace?.workspace_id) || (cleanedData?.length > 0) || (fullData?.length > 0);
    return {
      semantic: semanticModel ? 'Active' : 'Standby',
      data: dataLoaded ? 'Connected' : 'Disconnected',
    };
  }, [activeWorkspace?.workspace_id, semanticModel, cleanedData, fullData]);

  useEffect(() => {
    if (chatBodyRef.current) {
      chatBodyRef.current.scrollTo?.({
        top: chatBodyRef.current.scrollHeight,
        behavior: 'smooth',
      });
    }
  }, [userMessages, loading]);

  const resolveDatasetForNlp = () => {
    if (Array.isArray(cleanedData) && cleanedData.length > 0) return cleanedData;
    if (Array.isArray(fullData) && fullData.length > 0) return fullData;
    return null;
  };

  /**
   * Preserve explicit Data Hub references without attaching unrelated active
   * inline rows. This is the same canonical dataset identity rule used by the
   * working conversational analytics path.
   */
  const resolveRequestContext = (targetSessionState, explicitTokens = []) => {
    const availableDatasets = Array.isArray(datasets) ? datasets : [];
    const resolvedDatasets = availableDatasets.filter((dataset) => explicitTokens.includes(dataset.name));
    let payloadDataset = resolveDatasetForNlp();
    let payloadSemanticModel = semanticModel;
    let datasetRef;

    if (resolvedDatasets.length === 1) {
      const selectedDataset = resolvedDatasets[0];
      const semanticDataset = payloadSemanticModel?.dataset;
      const isActiveInline = semanticDataset
        && (semanticDataset.id === selectedDataset.id || semanticDataset.name === selectedDataset.name);

      if (isActiveInline) {
        datasetRef = {
          source: 'active',
          dataset_id: selectedDataset.id,
          dataset_name: selectedDataset.name,
        };
      } else {
        datasetRef = {
          source: 'datahub',
          dataset_id: selectedDataset.id,
          dataset_name: selectedDataset.name,
        };
        payloadDataset = undefined;
        payloadSemanticModel = undefined;
      }
    } else if (resolvedDatasets.length > 1) {
      payloadDataset = undefined;
      payloadSemanticModel = undefined;
    } else {
      const scopedDataset = targetSessionState?.dataset_context?.dataset;
      if (scopedDataset?.source === 'datahub') {
        payloadDataset = undefined;
        payloadSemanticModel = undefined;
        datasetRef = scopedDataset;
      } else if (scopedDataset) {
        datasetRef = scopedDataset;
      }
    }

    return {
      payloadDataset,
      payloadSemanticModel,
      datasetRef,
      resolvedDatasets,
    };
  };

  const handleInspect = (artifact) => {
    if (!BI_ARTIFACT_TYPES.has(artifact?.type)) return;
    setActiveArtifact(artifact);
    setIsResultsPaneOpen(true);
  };

  const handleExportArtifactPdf = (artifact) => {
    if (!BI_ARTIFACT_TYPES.has(artifact?.type)) return;
    generateAiResultPdf({ artifact });
  };

  const renderExportButton = (artifact, className = '') => (
    <Tooltip title="Export result as PDF" arrow>
      <IconButton
        size="small"
        className={`ai-shell__export-icon-btn ${className}`}
        aria-label="Export result as PDF"
        onClick={(event) => {
          event.stopPropagation();
          handleExportArtifactPdf(artifact);
        }}
      >
        <FaFilePdf />
      </IconButton>
    </Tooltip>
  );

  const renderAnswerContent = (content = {}, canRefine = true) => {
    if (content.reason_code === 'analytics_clarification_required') {
      return <div className="ai-shell__clarification">
        <p>{content.message}</p>
        {content.choices?.map(choice => <button key={choice.user_message} type="button" disabled={loading || !canRefine}
          onClick={() => submitTurn({ message: choice.user_message })}>{choice.label}</button>)}
      </div>;
    }
    const metricLabel = content.metric?.label || content.metric?.name || content.fieldsUsed?.value;
    const summaryValue = content.summary?.value_formatted
      ?? content.summary?.value
      ?? content.value
      ?? content.top_group?.value;
    const rows = Array.isArray(content.rows) ? content.rows.slice(0, 20) : [];

    if (metricLabel || summaryValue !== undefined || rows.length > 0) {
      return (
        <div className="ai-shell__answer-card">
          {(summaryValue !== undefined || metricLabel) && (
            <div className="ai-shell__answer-metric-header">
              {summaryValue !== undefined && (
                <Typography className="ai-shell__answer-metric-value">{summaryValue}</Typography>
              )}
              {metricLabel && (
                <Typography className="ai-shell__answer-metric-label">{metricLabel}</Typography>
              )}
            </div>
          )}

          {content.message && (
            <Typography variant="body2" sx={{ lineHeight: 1.7, mb: rows.length ? 2 : 0 }}>
              {content.message}
            </Typography>
          )}

          {content.top_group?.label && (
            <div className="ai-shell__answer-highlight">
              <Typography variant="overline" sx={{ fontWeight: 900, color: 'var(--text-secondary)' }}>
                Top result
              </Typography>
              <Typography variant="h6" sx={{ fontWeight: 800 }}>{content.top_group.label}</Typography>
            </div>
          )}

          {rows.length > 0 && (
            <div className="ai-shell__answer-rows">
              {rows.map((row, index) => (
                <div key={`${row.group_label || 'row'}-${index}`} className="ai-shell__answer-row">
                  <span className="ai-shell__answer-row-label">
                    {row.group_label || (row.group && Object.values(row.group).map((value) => (value == null || value === '' ? '(Blank)' : value)).join(' | ')) || `Row ${index + 1}`}
                  </span>
                  <span className="ai-shell__answer-row-value">{row.value_formatted ?? row.value ?? ''}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      );
    }

    return (
      <Typography variant="body2" sx={{ lineHeight: 1.7 }}>
        {content.message || 'The query completed, but no readable result was returned.'}
      </Typography>
    );
  };

  const renderArtifact = (artifact, isInspector = false) => {
    if (!BI_ARTIFACT_TYPES.has(artifact?.type)) return null;
    const { type, content = {}, inspectable } = artifact;
    const baseClass = isInspector ? 'ai-shell__active-artifact' : 'ai-shell__artifact-preview-card';

    if (type === 'answer') {
      return (
        <div className={`${baseClass} is-answer`}>
          <div className="ai-shell__artifact-header">
            <span className="ai-shell__artifact-title"><FaCheckCircle /> Business result</span>
            <div className="ai-shell__artifact-header-actions">
              {canSaveResult(artifact) && <Button size="small" onClick={() => saveResult(artifact)}>
                {dashboardItems.some(item => item.sourceMetadata?.resultKey === resultKey(artifact)) ? 'On dashboard' : 'Save KPI'}
              </Button>}
              {renderExportButton(artifact)}
              {!isInspector && inspectable && (
                <IconButton size="small" onClick={() => handleInspect(artifact)} aria-label="Open result">
                  <FaExternalLinkAlt style={{ fontSize: '0.7rem' }} />
                </IconButton>
              )}
            </div>
          </div>
          <div className="ai-shell__artifact-content">{renderAnswerContent(content, artifact.scope === dataScope)}</div>
          <TrustedResultCard biGrounding={artifact.bi_grounding} analysisLineage={artifact.analysis_lineage} />
        </div>
      );
    }

    if (!isInspector) {
      return (
        <div className="ai-shell__artifact-preview-container">
          <div className="ai-shell__artifact-preview-link">
            <div className="ai-shell__preview-icon"><FaChartBar /></div>
            <button type="button" className="ai-shell__preview-info" onClick={() => handleInspect(artifact)}>
              <Typography variant="caption" className="ai-shell__preview-type">Visualization</Typography>
              <Typography variant="body2" className="ai-shell__preview-title">
                {artifact.title || content.title || content.explanation || `${content.chartType || 'Chart'} result`}
              </Typography>
            </button>
            <div className="ai-shell__preview-actions">
              {renderExportButton(artifact, 'is-preview-export')}
              <IconButton size="small" className="ai-shell__preview-action" aria-label="Open chart" onClick={() => handleInspect(artifact)}>
                <FaChevronRight />
              </IconButton>
            </div>
          </div>
          <TrustedResultCard biGrounding={artifact.bi_grounding} analysisLineage={artifact.analysis_lineage} />
        </div>
      );
    }

    return (
      <div className={`${baseClass} is-chart`}>
        <div className="ai-shell__artifact-content">
          <div className="ai-shell__artifact-export-bar">
            <span>Export this BI result</span>
            {renderExportButton(artifact)}
          </div>

          {content?.chartSpec?.schemaVersion === 'chart_spec_v1' && (
            <div className="ai-shell__chart-actions">
              <Button
                variant="contained"
                size="medium"
                startIcon={<FaThumbtack />}
                onClick={() => saveResult(artifact)}
                disabled={!canSaveResult(artifact) || dashboardItems.some(item => item.sourceMetadata?.resultKey === resultKey(artifact))}
              >
                {pinFeedbackIds[resultKey(artifact)] || dashboardItems.some(item => item.sourceMetadata?.resultKey === resultKey(artifact)) ? 'On dashboard' : 'Save to Dashboard'}
              </Button>
              <Button
                variant="outlined"
                size="medium"
                startIcon={<FaChartBar />}
                onClick={viewDashboard}
              >
                View Dashboard
              </Button>
            </div>
          )}

          <div className="ai-shell__chart-canvas"><AICharts aiChartType={content.chartType || 'Bar'} aiChartData={content.chartData} /></div>
          {content.explanation && (
            <Typography variant="body2" sx={{ mt: 2, lineHeight: 1.7, opacity: 0.75 }}>
              {content.explanation}
            </Typography>
          )}
        </div>
        <TrustedResultCard biGrounding={artifact.bi_grounding} analysisLineage={artifact.analysis_lineage} />
      </div>
    );
  };

  const handleMentionSelect = (datasetName) => {
    const startIndex = mentionStartIndex === -1 ? userInput.lastIndexOf('@') : mentionStartIndex;
    const before = userInput.substring(0, startIndex);
    const afterStart = userInput.substring(startIndex + 1);
    const spaceIndex = afterStart.search(/\s/);
    const endIndex = spaceIndex === -1 ? userInput.length : startIndex + 1 + spaceIndex;
    const after = userInput.substring(endIndex);
    setUserInput(`${before}@${datasetName} ${after}`);
    setIsMentionOpen(false);
    setMentionStartIndex(-1);
    inputRef.current?.focus();
  };

  const chooseData = () => {
    // Keep the question intact when data is selected from a toolbar control.
    const prefix = userInput.trimEnd();
    const value = prefix.endsWith('@') ? prefix : `${prefix}${prefix ? ' ' : ''}@`;
    setUserInput(value);
    setMentionQuery('');
    setMentionStartIndex(value.length - 1);
    setMentionPosition({ top: -180, left: 0 });
    setHighlightedIndex(0);
    setIsMentionOpen(true);
    inputRef.current?.focus();
  };

  const openDatasetMenu = (event) => {
    setIsMentionOpen(false);
    setDatasetMenuStatus(refreshDatasets ? 'loading' : 'idle');
    setDatasetMenuAnchor(event.currentTarget);
  };

  const closeDatasetMenu = () => {
    setDatasetMenuAnchor(null);
    datasetMenuAnchor?.focus();
  };

  const addDatasetToQuestion = (name) => {
    setUserInput(current => {
      if (extractTokens(current, datasets).includes(name)) return current;
      const draft = current.trimEnd().replace(/(^|\s)@$/, '$1').trimEnd();
      return `${draft}${draft ? ' ' : ''}@${name} `;
    });
    setMentionStartIndex(-1);
    setDatasetMenuAnchor(null);
    inputRef.current?.focus();
  };

  const isDatasetMenuOpen = Boolean(datasetMenuAnchor);
  const draftDatasets = isDatasetMenuOpen ? extractTokens(userInput, datasets) : [];

  const handleInputChange = (event) => {
    const value = event.target.value;
    const cursorPosition = event.target.selectionStart;
    setUserInput(value);
    setHighlightedIndex(0);
    const token = detectToken(value, cursorPosition);

    if (token !== null) {
      setMentionQuery(token);
      setIsMentionOpen(true);
      setMentionStartIndex(value.substring(0, cursorPosition).lastIndexOf('@'));
      setMentionPosition({ top: -180, left: 15 });
    } else {
      setIsMentionOpen(false);
      setMentionStartIndex(-1);
    }
  };

  const runCleanCommand = async (message, datasetContext, followUp = false, signal, isCurrent = () => true) => {
    const parts = message.split(' ');
    const instructions = followUp ? message : (parts.length > 1 ? parts.slice(1).join(' ') : null);
    const response = await axios.post(`${API_URL}/ai_cmd`, {
      command: '/clean',
      dataset: datasetContext,
      instructions,
    }, { signal, timeout: 120000 });

    if (!isCurrent()) return '';

    if (response.data.cleaned_data) {
      setCleanedData(response.data.cleaned_data);
      await refreshSemanticModelFromDataset(response.data.cleaned_data, {
        source: followUp ? 'ai_shell_clean_followup' : 'ai_shell_clean',
        preserveUserMetrics: true,
      });
      setAwaitingCleanInstructions(false);
      return 'Data cleaning complete. The semantic model is refreshed and ready for analysis.';
    }

    if (response.data.suggestions) {
      setAwaitingCleanInstructions(true);
      return response.data.suggestions;
    }

    setAwaitingCleanInstructions(false);
    return 'The active data context is ready.';
  };

  const submitTurn = async ({ message, previousState = sessionState, refinement, retry = false, requestModelMode = modelMode }) => {
    message = message.trim();
    if (!message || requestRef.current) return;
    const controller = new AbortController();
    const request = { controller, scope: dataScope, message };
    requestRef.current = request;
    const isCurrent = () => requestRef.current === request && scopeRef.current === request.scope;
    const tokens = extractTokens(message, datasets);
    const biSessionState = buildBiSessionState(previousState);
    setLoading(true);
    setError(null);
    setFailedRequest(null);
    setNotice(null);
    setGovernanceWarning(null);
    if (!retry) {
      setUserInput('');
      setUserMessages(previous => [...previous, { role: 'user', content: message, scope: dataScope }]);
    } else {
      setUserInput(current => current === message ? '' : current);
    }

    try {
      if (analyticsContext && ((AICommands.isCommand(message) && message.startsWith('/clean')) || awaitingCleanInstructions)) throw new Error('Clear the Analytics context before using dataset-cleaning commands.');
      if ((AICommands.isCommand(message) && message.split(' ')[0] === '/clean') || awaitingCleanInstructions) {
        const reply = await runCleanCommand(message, resolveDatasetForNlp(), awaitingCleanInstructions, controller.signal, isCurrent);
        if (isCurrent()) setUserMessages(previous => [...previous, { role: 'assistant', content: reply, scope: dataScope }]);
        return;
      }
      const { payloadDataset, payloadSemanticModel, datasetRef } = resolveRequestContext(biSessionState, tokens);
      const analyticsPayload = analyticsContext ? analyticsChatRequest(analyticsContext, resolveDatasetForNlp(), semanticModel) : null;
      const response = await axios.post(`${API_URL}/api/decision/chat/turns`, {
        workspace_id: tokens.length || datasetRef?.source === 'datahub' ? undefined : activeWorkspace?.workspace_id,
        user_message: message,
        model_mode: requestModelMode,
        dataset: payloadDataset,
        semantic_model: payloadSemanticModel,
        dataset_ref: datasetRef,
        resolved_datasets: tokens,
        requested_mode: (payloadDataset || datasetRef || activeWorkspace?.workspace_id) ? 'explore' : 'ask',
        conversation_history: userMessages.filter(item => item.scope === dataScope)
          .map(({ role, content, ai_commentary }) => ({ role, content, ...(ai_commentary ? { ai_commentary } : {}) })).slice(-10),
        session_state: biSessionState,
        ...(analyticsPayload ? { workspace_id: undefined, dataset: undefined, semantic_model: undefined, dataset_ref: undefined,
          ...analyticsPayload, resolved_datasets: [], session_state: { active_mode: 'explore' }, requested_mode: 'explore' } : {}),
        ...(refinement ? { analytics_refinement: refinement } : {}),
      }, { signal: controller.signal, timeout: 120000 });
      if (!isCurrent()) return;
      const data = response.data;
      if (data.status !== 'success') throw new Error(data.error?.message || 'The BI query could not be completed.');
      const nextSessionState = buildBiSessionState(data.session_state);
      const withIdentity = artifact => ({ ...artifact, dataset_context: nextSessionState.dataset_context, scope: dataScope });
      const biArtifacts = filterBiArtifacts(data.artifacts).map(withIdentity);
      const draft = data.dashboard_draft ? {
        ...data.dashboard_draft,
        items: data.dashboard_draft.items.map(item => ({
          ...item, ...(item.artifact ? { artifact: withIdentity(item.artifact) } : {}),
        })),
      } : null;
      const verified = biArtifacts.some(artifact => artifact.bi_grounding?.metric_definition && !artifact.content?.reason_code);
      setUserMessages(previous => [...previous, {
        role: 'assistant', content: data.assistant_message || 'The BI query completed.',
        ai_commentary: data.ai_commentary, model_routing: data.model_routing,
        artifacts: biArtifacts, dashboard_draft: draft,
        suggested_actions: data.suggested_actions || [],
        grounded: verified, session_state: nextSessionState, scope: dataScope,
      }]);
      setSessionState(nextSessionState);
      if (data.governance_readiness?.status === 'warning') {
        setGovernanceWarning(data.governance_readiness.reasons?.[0]?.message || 'The data has a quality warning that may affect this result.');
      }
      const latest = biArtifacts[biArtifacts.length - 1];
      if (latest && !draft) setActiveArtifact(latest);
    } catch (failure) {
      if (!isCurrent() || controller.signal.aborted) return;
      const detail = failure.response?.data;
      setError(detail?.governance_readiness?.reasons?.[0]?.message || detail?.error?.message
        || (failure.code === 'ECONNABORTED' ? 'This analysis took too long. Retry or ask a narrower question.' : 'Could not complete this analysis. Check your data connection and try again.'));
      setFailedRequest({ message, previousState: biSessionState, refinement, scope: dataScope, requestModelMode });
      setUserInput(current => current || message);
    } finally {
      if (requestRef.current === request) {
        requestRef.current = null;
        setLoading(false);
      }
    }
  };

  const handleSendMessage = () => submitTurn({ message: userInput });

  const handleSuggestedAction = (action, previousSessionState) => {
    if (action?.enabled && action.kind === 'analytics_refinement' && action.analytics_refinement) {
      return submitTurn({ message: action.label, previousState: previousSessionState, refinement: action.analytics_refinement });
    }
  };

  const stopRequest = () => {
    const request = requestRef.current;
    if (!request) return;
    request.controller.abort();
    requestRef.current = null;
    setLoading(false);
    setUserInput(current => current || request.message);
    setNotice('Stopped waiting for this result. Edit your question or send it again.');
  };

  const saveResult = artifact => {
    try {
      const result = addDashboardResults([{ artifact }], saveTarget || analyticsWorkspace?.activeDashboardId);
      setError(null);
      setPinFeedbackIds(previous => ({ ...previous, [resultKey(artifact)]: true }));
      setNotice(result.added.length ? 'Result saved to your dashboard.' : 'This result is already on your dashboard.');
    } catch (failure) {
      setError(failure.message);
    }
  };

  const handleKeyDown = (event) => {
    if (event.nativeEvent?.isComposing || event.isComposing) return;
    if (isMentionOpen) {
      if (event.key === 'Escape') {
        event.preventDefault();
        setIsMentionOpen(false);
        return;
      }

      const filteredDatasets = datasets.filter((dataset) => (
        dataset.name.toLowerCase().includes(mentionQuery?.toLowerCase() || '')
      ));
      if (filteredDatasets.length > 0) {
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          setHighlightedIndex((previous) => Math.min(previous + 1, filteredDatasets.length - 1));
          return;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          setHighlightedIndex((previous) => Math.max(previous - 1, 0));
          return;
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          handleMentionSelect(filteredDatasets[Math.min(highlightedIndex, filteredDatasets.length - 1)].name);
          setHighlightedIndex(0);
          return;
        }
      }
    }

    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      handleSendMessage();
    }
  };

  return (
    <div ref={shellRef} className={`ai-shell ${isResultsPaneOpen ? 'has-open-results' : ''}`}>
      <header className="ai-shell__header">
        <div className="ai-shell__masthead">
          <div className="ai-shell__brand-mark" aria-hidden="true"><FaLayerGroup /></div>
          <h1 className="ai-shell__main-title">AI Chat</h1>
          {windowActions}
        </div>
        {windowNotice && <div className="ai-shell__window-notice" role="status">{windowNotice}</div>}
        <div className="ai-shell__chat-toolbar">
          <div className="ai-shell__header-left">
            <Tooltip title={isSidebarOpen ? 'Hide sidebar for more chat space' : 'Show chat sidebar'}>
              <button type="button" className="ai-shell__sidebar-toggle"
                aria-label={isSidebarOpen ? 'Hide chat sidebar' : 'Show chat sidebar'}
                aria-expanded={isSidebarOpen} aria-controls="ai-chat-navigation"
                onClick={() => setIsSidebarOpen(open => !open)}><FaBars /></button>
            </Tooltip>
            <button type="button" className="ai-shell__conversation-title" aria-label="Show chat history" onClick={() => setIsHistoryOpen(true)}>
              <span>{conversation.title === 'New chat' && !conversation.customTitle ? 'Chat history' : conversation.title}</span><FaChevronDown />
            </button>
          </div>
          <div className="ai-shell__header-right">
            <Tooltip title="Start a new chat">
              <button type="button" className="ai-shell__header-action ai-shell__new-chat" aria-label="New chat" onClick={startNewChat}>
                <FaPlus /><span>New chat</span>
              </button>
            </Tooltip>
            <button type="button" className="ai-shell__dataset-trigger" id={`${datasetMenuId}-trigger`}
              aria-label="Choose dataset" aria-haspopup="menu" aria-expanded={isDatasetMenuOpen}
              aria-controls={isDatasetMenuOpen ? datasetMenuId : undefined}
              disabled={Boolean(analyticsContext)} title={analyticsContext ? 'Clear the Analytics context to choose a dataset' : 'Choose dataset'}
              onClick={openDatasetMenu}>
              <FaDatabase aria-hidden="true" />
              <span className="ai-shell__dataset-trigger-label"><span className="ai-shell__dataset-trigger-verb">Choose </span>dataset</span>
              <FaChevronDown className="ai-shell__dataset-trigger-chevron" aria-hidden="true" />
            </button>
            <Tooltip title="Reset this chat and start fresh">
              <span><button type="button" className="ai-shell__header-action ai-shell__reset-chat" aria-label="Reset current chat"
                disabled={!userMessages.length && !userInput.trim()} onClick={() => prepareChatAction('reset')}><FaRedo /></button></span>
            </Tooltip>
            <button type="button" className="ai-shell__header-action ai-shell__dashboard-link" aria-label="Open dashboard" onClick={viewDashboard}>
              <FaChartBar /><span>Dashboard</span><FaExternalLinkAlt className="ai-shell__external-icon" />
            </button>
            <button ref={resultsToggleRef} type="button" className={`ai-shell__header-action ${isResultsPaneOpen ? 'is-selected' : ''}`}
              aria-label="Toggle Results Pane" aria-expanded={isResultsPaneOpen} aria-controls="ai-chat-results"
              onClick={() => setIsResultsPaneOpen(open => !open)}>
              <FaEye /><span>Results</span>{activeArtifact && <span className="ai-shell__result-dot" />}
            </button>
          </div>
        </div>
      </header>

      <div className="ai-shell__body">
      <nav id="ai-chat-navigation" className={`ai-shell__left-rail ${isSidebarOpen ? 'is-open' : 'is-collapsed'}`}
        aria-label="Chat tools" aria-hidden={!isSidebarOpen} inert={!isSidebarOpen ? '' : undefined}>
        <div className="ai-shell__rail-inner">
        <div className="ai-shell__rail-top">
          <span className="ai-shell__rail-label">Workspace</span>
          <Tooltip title="AI Chat" placement="right">
            <button type="button" className="ai-shell__rail-item is-active" aria-label="Open chat history" onClick={() => setIsHistoryOpen(true)}><FaCommentAlt /><span>Chats</span></button>
          </Tooltip>
          <Tooltip title="Choose data" placement="right">
            <button type="button" className="ai-shell__rail-item" aria-label="Choose data" onClick={chooseData}><FaDatabase /><span>Data</span></button>
          </Tooltip>
          <Tooltip title="Prepare a cleaning request" placement="right">
            <button type="button" className="ai-shell__rail-item" aria-label="Clean Data" onClick={() => { setUserInput('/clean'); inputRef.current?.focus(); }}><FaShieldAlt /><span>Prepare</span></button>
          </Tooltip>
        </div>
        <section className="ai-shell__sidebar-chats" aria-label="Recent chats">
          <div className="ai-shell__sidebar-chat-heading"><span>Recent chats</span><button type="button" onClick={startNewChat} aria-label="Start another chat"><FaPlus /></button></div>
          <ChatHistory conversations={conversations} activeId={conversation.id} onSelect={selectChat}
            onRename={chat => prepareChatAction('rename', chat)} onDelete={chat => prepareChatAction('delete', chat)} />
        </section>
        <div className="ai-shell__rail-bottom">
          <span className="ai-shell__rail-label">Your work</span>
          <Tooltip title="Open dashboard" placement="right">
            <button type="button" className="ai-shell__rail-item" aria-label="Go to dashboard" onClick={viewDashboard}><FaChartBar /><span>Dashboard</span></button>
          </Tooltip>
          <Tooltip title="Show results" placement="right">
            <button type="button" className="ai-shell__rail-item" aria-label="Show results" onClick={() => setIsResultsPaneOpen(true)}><FaEye /><span>Results</span></button>
          </Tooltip>
        </div>
        </div>
      </nav>

      <main className="ai-shell__workspace">
        <details className="ai-shell__data-context">
          <summary>
            <span className="ai-shell__source-icon"><FaDatabase /></span>
            <span className="ai-shell__source-name"><strong>{datasetLabel}</strong></span>
            {semanticModel?.metrics?.length > 0 && (
              <span className="ai-shell__source-status"><FaCircle className={`ai-shell__indicator is-${connectionStatus.data.toLowerCase()}`} />{semanticModel.metrics.length} metrics</span>
            )}
            <FaChevronDown className="ai-shell__details-chevron" />
          </summary>
          <div className="ai-shell__data-details">
          <p>Metrics: {semanticModel?.metrics?.map(item => item.label || item.name).join(', ') || 'Select data to see available metrics.'}</p>
          <p>Breakdowns: {semanticModel?.dimensions?.map(item => item.label || item.field).join(', ') || 'No semantic dimensions loaded.'}</p>
          {activeWorkspace?.workspace_id && <p>Queries use the active workspace model. Source relationships are validated by the server.</p>}
          </div>
        </details>

        <div className="ai-shell__conversation" ref={chatBodyRef} aria-label="Conversation">
          {storageError && <div className="ai-shell__alert-bar" role="alert"><FaInfoCircle />{storageError}</div>}
          {userMessages.length === 0 && !loading && (
            <div className="ai-shell__welcome-hero">
              <div className="ai-shell__welcome-intro">
                <Typography component="h2" className="ai-shell__hero-title">Ask about your data</Typography>
                <Typography variant="body1" className="ai-shell__hero-subtitle">
                  Compare metrics, explore trends, or draft a dashboard from your data.
                </Typography>
              </div>
              <div className="ai-shell__empty-brand" data-testid="ai-chat-empty-brand" aria-hidden="true">
                <img
                  className="ai-shell__empty-brand-logo"
                  src={`${process.env.PUBLIC_URL || ''}/stream-mark.png`}
                  alt=""
                />
                <span className="ai-shell__empty-brand-name">Devstream</span>
              </div>
              {suggestions.length > 0 && (
                <div className="ai-shell__welcome-actions">
                  <div className="ai-shell__section-label">Suggested questions</div>
                  <div className="ai-shell__starter-grid" aria-label="Suggested business questions">
                    {suggestions.map(question => {
                      const kind = question.startsWith('Build') ? 'dashboard' : question.includes('monthly') ? 'trend' : question.includes('as a chart') ? 'breakdown' : 'metric';
                      const QuestionIcon = { dashboard: FaLayerGroup, trend: FaChartLine, breakdown: FaChartBar, metric: FaDatabase }[kind];
                      return <button key={question} type="button" aria-label={question} onClick={() => { setUserInput(question); inputRef.current?.focus(); }}>
                        <QuestionIcon aria-hidden="true" />
                        <span className="ai-shell__starter-question">{question}</span>
                        <FaArrowRight aria-hidden="true" />
                      </button>;
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {userMessages.map((message, index) => (
            <div key={`${message.role}-${index}`} className={`ai-shell__message-row is-${message.role}`}>
              {message.role === 'assistant' && <div className="ai-shell__message-avatar" aria-hidden="true"><FaLayerGroup /></div>}
              <div className="ai-shell__message-card">
                <div className="ai-shell__message-header">
                  <span className="ai-shell__message-author">{message.role === 'user' ? 'You' : 'AI Chat'}</span>
                  {message.grounded && (
                    <span className="ai-shell__grounded-tag"><FaShieldAlt /> Grounded</span>
                  )}
                </div>
                <div className="ai-shell__message-content">{message.content}</div>
                {message.model_routing && <p className="ai-shell__model-attribution" title={message.model_routing.reason}>
                  {message.model_routing.status === 'completed'
                    ? `${message.model_routing.selected_mode === 'deep' ? 'Deep analysis' : 'Quick'} · ${message.model_routing.model}`
                    : message.model_routing.status === 'local' ? 'Built-in analysis · No model call' : message.model_routing.reason}
                </p>}
                {message.ai_commentary && <section className="ai-shell__ai-commentary" aria-label="AI explanation">
                  <strong>AI explanation</strong>
                  <div className="ai-shell__message-content">{message.ai_commentary}</div>
                  <p>Interpretation may contain errors. Check the calculated results and source data.</p>
                </section>}

                {message.dashboard_draft && <DashboardDraft draft={message.dashboard_draft} onAdd={selections => addDashboardResults(selections, saveTarget || analyticsWorkspace?.activeDashboardId)} onInspect={handleInspect} onOpenDashboard={viewDashboard} />}

                {!message.dashboard_draft && message.artifacts?.length > 0 && (
                  <div className="ai-shell__artifact-container">
                    {message.artifacts.map((artifact, artifactIndex) => (
                      <React.Fragment key={artifact.artifact_id || artifact.id || artifactIndex}>
                        {renderArtifact(artifact, false)}
                      </React.Fragment>
                    ))}
                  </div>
                )}

                {message.suggested_actions?.length > 0 && (
                  <div className="ai-shell__suggested-actions">
                    {message.suggested_actions.map(action => {
                      const isDisabled = !action.enabled || loading || message.scope !== dataScope;
                      const title = isDisabled ? action.disabled_reason || 'Action disabled' : '';
                      return (
                        <Tooltip key={action.action_id} title={title}>
                          <span>
                            <Chip
                              label={action.label}
                              onClick={isDisabled ? undefined : () => handleSuggestedAction(action, message.session_state)}
                              disabled={isDisabled}
                              className={`ai-shell__suggested-action-chip ${isDisabled ? 'is-disabled' : 'is-enabled'}`}
                              clickable={!isDisabled}
                              variant="outlined"
                              size="small"
                            />
                          </span>
                        </Tooltip>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ))}

          {loading && (
            <div className="ai-shell__message-row is-assistant">
              <div className="ai-shell__message-card is-loading">
                <div className="ai-shell__typing"><span /><span /><span /></div>
                <span role="status">Analyzing your data…</span>
                <button type="button" onClick={stopRequest}>Stop waiting</button>
              </div>
            </div>
          )}
          {governanceWarning && (
            <div className="ai-shell__alert-bar is-warning">
              <FaExclamationTriangle /> {governanceWarning}
            </div>
          )}
          {notice && userMessages.length > 0 && <div className="ai-shell__notice" role="status">{notice}</div>}
          {error && <div className="ai-shell__alert-bar" role="alert"><FaInfoCircle /> {error}
            {failedRequest?.scope === dataScope && <button type="button" disabled={loading} onClick={() => submitTurn({ ...failedRequest, retry: true })}>Retry last question</button>}
          </div>}
        </div>

        <div className="ai-shell__footer">
          {analyticsWorkspace && <label>Save results to <select aria-label="AI result dashboard" value={saveTarget || analyticsWorkspace.activeDashboardId} onChange={event => { setSaveTarget(event.target.value); setPinFeedbackIds({}); }}>{analyticsWorkspace.dashboards.map(board => <option key={board.state.id} value={board.state.id}>{board.state.name}</option>)}</select></label>}
          {analyticsContext && <div role="status">Analytics context: {analyticsContext.title} · {analyticsContext.source.name || analyticsContext.source.id}<button type="button" onClick={() => setAnalyticsContext(null)}>Clear Analytics context</button></div>}
          <div className="ai-shell__input-wrapper">
            {isMentionOpen && (
              <MentionDropdown
                query={mentionQuery}
                position={mentionPosition}
                onSelect={handleMentionSelect}
                onClose={() => setIsMentionOpen(false)}
                highlightedIndex={highlightedIndex}
                onHighlight={setHighlightedIndex}
              />
            )}
            <div className="ai-shell__input-bar">
              <TextField
                inputRef={inputRef}
                onKeyDown={handleKeyDown}
                placeholder="Ask a question about your business…"
                inputProps={{ 'aria-label': 'Business question' }}
                variant="standard"
                fullWidth
                value={userInput}
                onChange={handleInputChange}
                multiline
                maxRows={6}
                InputProps={{ disableUnderline: true }}
              />
            </div>
            <div className="ai-shell__composer-toolbar">
              <div className="ai-shell__composer-tools">
                <Tooltip title="Choose data without clearing your question">
                  <button type="button" className="ai-shell__composer-tool" aria-label="Choose dataset for question" onClick={chooseData}><FaPlus /><span>Data</span></button>
                </Tooltip>
                <Tooltip title="Prepare a data cleaning request">
                  <button type="button" className="ai-shell__composer-tool" aria-label="Prepare data cleaning question" onClick={() => { setUserInput('/clean'); inputRef.current?.focus(); }}><FaShieldAlt /><span>Clean</span></button>
                </Tooltip>
              </div>
              <span className="ai-shell__keyboard-hint"><kbd>Enter</kbd> to send</span>
              <button
                type="button"
                className="ai-shell__send-btn"
                onClick={handleSendMessage}
                disabled={loading || !userInput.trim()}
                aria-label="Send Message"
              >
                {loading ? <div className="ai-shell__spinner" /> : <FaArrowUp className="ai-shell__send-icon" />}
              </button>
            </div>
            <fieldset className="ai-shell__model-controls" disabled={loading} aria-describedby="ai-chat-model-hint">
              <legend className="ai-shell__visually-hidden">Answer mode</legend>
              <div className="ai-shell__model-options">
                {[
                  { value: 'auto', label: 'Auto', detail: 'Matched to your question', Icon: FaMagic },
                  { value: 'quick', label: 'Quick', detail: 'Concise explanations', Icon: FaBolt },
                  { value: 'deep', label: 'Deep analysis', detail: 'More detailed reasoning', Icon: FaBrain },
                ].map(({ value, label, detail, Icon }) => (
                  <label key={value} className="ai-shell__model-option" title={detail}>
                    <input type="radio" name="ai-chat-answer-mode" value={value} checked={modelMode === value}
                      aria-label={label} onChange={() => setModelMode(value)} />
                    <span className="ai-shell__model-option-content">
                      <Icon aria-hidden="true" />
                      <span className="ai-shell__model-option-copy"><strong>{label}</strong></span>
                    </span>
                  </label>
                ))}
              </div>
              <p id="ai-chat-model-hint" className="ai-shell__model-hint">{modelMode === 'deep' ? 'More detailed reasoning · May take longer · No web search'
                : modelMode === 'quick' ? 'Brief explanations · Lower output budget'
                  : 'Local calculations first · Models chosen to fit your question'}</p>
            </fieldset>
          </div>
        </div>
      </main>

      <aside id="ai-chat-results" aria-label="BI Results" hidden={!isResultsPaneOpen} className={`ai-shell__results-pane ${isResultsPaneOpen ? 'is-open' : 'is-closed'} ${activeArtifact ? 'has-result' : ''}`}>
        <div className="ai-shell__pane-header">
          <h2 ref={resultsHeadingRef} tabIndex={-1}>Result details</h2>
          <IconButton onClick={closeResults} size="small" aria-label="Close Results Pane">
            <FaTimes />
          </IconButton>
        </div>

        <div className="ai-shell__result-viewer">
          {activeArtifact && <div className="ai-shell__viewer-label"><FaCircle /><span>{activeArtifact.title || 'Active result'}</span></div>}
          {activeArtifact ? (
            renderArtifact(activeArtifact, true)
          ) : (
            <div className="ai-shell__viewer-empty">
              <div className="ai-shell__viewer-empty-icon" aria-hidden="true"><FaChartBar /></div>
              <h3>No result selected</h3>
              <p>Open a chart or table from the conversation to inspect it here.</p>
            </div>
          )}
        </div>
      </aside>
      </div>

      <Menu anchorEl={datasetMenuAnchor} open={isDatasetMenuOpen} onClose={closeDatasetMenu}
        container={getOverlayContainer} className="ai-shell__dataset-menu"
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        disableScrollLock disableRestoreFocus disableEnforceFocus
        slotProps={{ list: { id: datasetMenuId, 'aria-labelledby': `${datasetMenuId}-trigger` } }}>
        <ListSubheader disableSticky>Datasets for this question</ListSubheader>
        {datasetMenuStatus === 'loading' ? (
          <MenuItem disabled>Loading saved datasets…</MenuItem>
        ) : [
          datasetMenuStatus === 'error' && <MenuItem key="error" disabled>Couldn’t load saved datasets.</MenuItem>,
          datasets.length === 0 && datasetMenuStatus !== 'error' && <MenuItem key="empty" disabled>No saved datasets yet.</MenuItem>,
          ...datasets.map(({ id, name }) => (
            <MenuItem key={id} selected={draftDatasets.includes(name)} onClick={() => addDatasetToQuestion(name)}>
              <span className="ai-shell__dataset-menu-icon"><FaDatabase aria-hidden="true" /></span>
              <span className="ai-shell__dataset-menu-name">{name}</span>
              {draftDatasets.includes(name) && <FaCheckCircle className="ai-shell__dataset-menu-check" aria-hidden="true" />}
            </MenuItem>
          )),
        ]}
      </Menu>

      <Dialog open={isHistoryOpen} onClose={() => setIsHistoryOpen(false)} fullWidth maxWidth="sm"
        container={getOverlayContainer}
        disableEnforceFocus={shellRef.current?.ownerDocument === document ? undefined : false}
        className="ai-shell__chat-dialog" aria-labelledby="ai-chat-history-title">
        <DialogTitle id="ai-chat-history-title">Your chats</DialogTitle>
        <DialogContent>
          <p className="ai-shell__history-note">Conversations are stored on this device.</p>
          <ChatHistory conversations={conversations} activeId={conversation.id} onSelect={selectChat}
            onRename={chat => prepareChatAction('rename', chat)} onDelete={chat => prepareChatAction('delete', chat)} />
        </DialogContent>
        <DialogActions><Button onClick={() => setIsHistoryOpen(false)}>Close</Button><Button onClick={startNewChat} startIcon={<FaPlus />}>New chat</Button></DialogActions>
      </Dialog>

      <Dialog open={isChatActionOpen} onClose={() => setIsChatActionOpen(false)} fullWidth maxWidth="xs"
        container={getOverlayContainer}
        disableEnforceFocus={shellRef.current?.ownerDocument === document ? undefined : false}
        TransitionProps={{ onExited: () => setChatAction(null) }}
        className="ai-shell__chat-dialog ai-shell__chat-action-dialog" aria-labelledby="ai-chat-action-title">
        <DialogTitle id="ai-chat-action-title">{chatAction?.kind === 'rename' ? 'Rename chat' : chatAction?.kind === 'delete' ? 'Delete this chat?' : 'Reset this chat?'}</DialogTitle>
        <DialogContent>
          {chatAction?.kind === 'rename' ? <TextField autoFocus fullWidth label="Chat name" value={chatName}
            inputProps={{ maxLength: 80 }} onChange={event => setChatName(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter' && chatName.trim()) { event.preventDefault(); applyChatAction(); } }} />
            : <p className="ai-shell__history-note">{chatAction?.kind === 'delete'
              ? `Delete “${chatAction.chat.title}” and its saved messages?`
              : 'Clear the messages, draft and analytical context in this chat and start fresh?'} Saved dashboard results remain available.</p>}
        </DialogContent>
        <DialogActions>
          <Button autoFocus={chatAction?.kind !== 'rename'} onClick={() => setIsChatActionOpen(false)}>Cancel</Button>
          <Button disabled={chatAction?.kind === 'rename' && !chatName.trim()} onClick={applyChatAction}
            color={chatAction?.kind === 'rename' ? 'primary' : 'error'}>
            {chatAction?.kind === 'rename' ? 'Save name' : chatAction?.kind === 'delete' ? 'Delete chat' : 'Reset chat'}
          </Button>
        </DialogActions>
      </Dialog>
    </div>
  );
}

function AIShell({ onOpenDashboard, initialSidebarOpen = true, windowActions, windowNotice } = {}) {
  const [isSidebarOpen, setIsSidebarOpen] = useState(initialSidebarOpen);
  const { conversations, activeId, storageError, saveActive, newChat, selectChat, renameChat, deleteChat, resetChat } = useChatConversations();
  const conversation = conversations.find(chat => chat.id === activeId);
  const saveSnapshot = useCallback(snapshot => saveActive(activeId, snapshot), [activeId, saveActive]);
  return <AIChatConversation key={conversation.id} conversation={conversation} conversations={conversations}
    isSidebarOpen={isSidebarOpen} setIsSidebarOpen={setIsSidebarOpen}
    storageError={storageError} onSnapshot={saveSnapshot} onOpenDashboard={onOpenDashboard}
    windowActions={windowActions} windowNotice={windowNotice}
    onNewChat={newChat} onSelectChat={selectChat} onRenameChat={renameChat} onDeleteChat={deleteChat} onResetChat={resetChat} />;
}

export default AIShell;
