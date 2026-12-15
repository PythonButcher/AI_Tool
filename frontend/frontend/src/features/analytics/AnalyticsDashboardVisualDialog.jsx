import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FaBookmark, FaPlay, FaPlus, FaSearch, FaTimes } from 'react-icons/fa';
import AnalyticsBuilder from './AnalyticsBuilder';
import AnalyticsResult from './AnalyticsResult';
import { dashboardTileQuery, queryAnalytics, querySignature, sourceKey } from './analyticsModel';
import useAnalyticsMetadata from './useAnalyticsMetadata';

function SavedVisualPicker({ explorations, onAdd, onDismiss, savePending }) {
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const term = search.trim().toLocaleLowerCase();
  const matches = explorations.filter(analysis =>
    [analysis.name, analysis.config.source?.name, ...(Array.isArray(analysis.tags) ? analysis.tags : [])].some(value =>
      String(value ?? '').toLocaleLowerCase().includes(term)));
  const selected = matches.find(analysis => analysis.id === selectedId);

  return <form onSubmit={event => {
    event.preventDefault();
    if (selected && !savePending) onAdd(selected.id);
  }}>
    <div className="analytics-visual-dialog-content">
      {!explorations.length ? <p className="analytics-empty-hint">Save a visual in Analysis to make it available here.</p> : <>
        <label className="analytics-search-box">
          <FaSearch className="analytics-search-icon" aria-hidden="true" />
          <input data-initial-focus aria-label="Search saved visuals" placeholder="Search by name, dataset, or tag"
            value={search} onChange={event => setSearch(event.target.value)} disabled={savePending} />
        </label>
        <fieldset className="analytics-saved-visuals" disabled={savePending}>
          <legend className="analytics-sr-select">Saved visuals</legend>
          {matches.map(analysis => <label key={analysis.id} className="analytics-saved-visual">
            <input type="radio" name="saved-visual" checked={selectedId === analysis.id} onChange={() => setSelectedId(analysis.id)} />
            <FaBookmark aria-hidden="true" />
            <span><strong>{analysis.name}</strong><small>{analysis.config.source?.name || 'No dataset selected'}</small></span>
          </label>)}
        </fieldset>
        {!matches.length && <p className="analytics-empty-hint">No saved visuals match your search.</p>}
      </>}
    </div>
    <div className="analytics-visual-dialog-footer">
      <button type="button" onClick={onDismiss}>Cancel</button>
      <button type="submit" className="is-primary" disabled={!selected || savePending}><FaPlus aria-hidden="true" /> Add to dashboard</button>
    </div>
  </form>;
}

function DashboardVisualEditor({ action, board, sources, attachments, savePending, onAdd, onDismiss }) {
  const [config, setConfig] = useState(action.config);
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(null);
  const resultPanel = useRef(null);
  const errorMessage = useRef(null);
  const metadata = useAnalyticsMetadata(config.source, attachments);
  const effectiveConfig = dashboardTileQuery(config, action.tileId, board);
  const signature = querySignature(effectiveConfig);
  const validPreview = preview?.signature === signature && preview.attachments === attachments && preview.view === config.view;

  useEffect(() => () => request.current?.abort(), [attachments, signature]);

  const changeConfig = next => {
    request.current?.abort();
    setLoading(false);
    setError('');
    setPreview(null);
    setConfig(next);
  };
  const run = async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError('');
    setPreview(null);
    try {
      const result = await queryAnalytics(effectiveConfig, attachments, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setPreview({ result, signature, attachments, view: config.view });
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure.message);
    } finally {
      if (request.current === controller) setLoading(false);
    }
  };
  useLayoutEffect(() => {
    if (validPreview) resultPanel.current?.scrollIntoView?.({ block: 'nearest' });
  }, [validPreview]);
  useLayoutEffect(() => {
    if (error) errorMessage.current?.scrollIntoView?.({ block: 'nearest' });
  }, [error]);

  return <>
    <div className="analytics-visual-dialog-content analytics-visual-editor-content">
      <div className="analytics-visual-editor-inputs">
        <label>Visual name<input data-initial-focus value={config.title} onChange={event => changeConfig({ ...config, title: event.target.value })} disabled={savePending} /></label>
        <label>Visual dataset<select value={sourceKey(config.source)} disabled={savePending} onChange={event => {
          const source = sources.find(value => sourceKey(value) === event.target.value);
          if (source) changeConfig({ ...config, source });
        }}>
          <option value="" disabled>Choose a dataset</option>
          {config.source && !sources.some(value => sourceKey(value) === sourceKey(config.source)) &&
            <option value={sourceKey(config.source)}>{config.source.name || config.source.id} (unavailable)</option>}
          {sources.map(source => <option key={sourceKey(source)} value={sourceKey(source)}>{source.name}</option>)}
        </select></label>
        {config.view === 'table' && <label className="analytics-visual-editor-table-mode">Table data
          <select value={config.query.mode} disabled={savePending} onChange={event => changeConfig({
            ...config, query: { ...config.query, mode: event.target.value, sort: undefined },
          })}>
            <option value="rows">Detail rows</option>
            <option value="aggregate">Grouped results</option>
          </select>
        </label>}
      </div>
      {(error || metadata?.error) && <p role="alert" className="analytics-error" ref={errorMessage}>{error || metadata.error}</p>}
      <div className="analytics-visual-editor-workbench" inert={savePending ? '' : undefined}>
        <AnalyticsBuilder key={sourceKey(config.source)} config={config} fields={metadata?.fields || []} metrics={metadata?.metrics || []}
          embedded sourceLoading={!!config.source && !metadata} replaceDefaultValue={action.replaceDefaultValue}
          onChange={changeConfig} results={<div className="analytics-result-panel" ref={resultPanel} aria-busy={loading}>
            {validPreview ? <AnalyticsResult config={config} result={preview.result} />
              : <p className="analytics-empty-hint">{loading ? 'Running preview…' : 'Run preview to see your visual here.'}</p>}
          </div>} />
      </div>
    </div>
    <footer className="analytics-visual-dialog-footer analytics-visual-editor-footer">
      <span role="status">{validPreview ? 'Preview ready' : loading ? 'Running preview…' : ''}</span>
      <button type="button" onClick={onDismiss}>Cancel</button>
      <button type="button" onClick={run} disabled={loading || !config.source || savePending}><FaPlay aria-hidden="true" /> Run preview</button>
      <button type="button" className="is-primary" disabled={!validPreview || !config.title.trim() || loading || savePending}
        onClick={() => onAdd(config, preview)}><FaPlus aria-hidden="true" /> Add to dashboard</button>
    </footer>
  </>;
}

export default function AnalyticsDashboardVisualDialog({ action, board, explorations, sources, attachments, onAddExisting, onAddNew, onDismiss, storageError, savePending }) {
  const dialog = useRef(null);
  const close = useRef(null);
  const building = action.type === 'new';
  useLayoutEffect(() => {
    const element = dialog.current;
    const returnFocus = document.activeElement;
    if (element.showModal) element.showModal();
    else element.setAttribute('open', '');
    (element.querySelector('[data-initial-focus]') || close.current).focus();
    return () => {
      if (element.open && element.close) element.close();
      returnFocus?.focus();
    };
  }, []);

  return <dialog ref={dialog} className={`analytics-visual-dialog${building ? ' analytics-visual-dialog--editor' : ''}`} aria-labelledby="analytics-visual-dialog-title"
    aria-describedby="analytics-visual-dialog-board" onCancel={event => { event.preventDefault(); onDismiss(); }}>
    <header className="analytics-visual-dialog-header">
      <div><h2 id="analytics-visual-dialog-title">{building ? 'Build a visual' : 'Add existing visual'}</h2>
        <p id="analytics-visual-dialog-board">{board.state.name}</p></div>
      <button ref={close} type="button" className="analytics-icon-btn" onClick={onDismiss}
        aria-label={building ? 'Close visual editor' : 'Close visual picker'}><FaTimes aria-hidden="true" /></button>
    </header>
    {storageError}
    {building ? <DashboardVisualEditor action={action} board={board} sources={sources} attachments={attachments}
      savePending={savePending} onAdd={onAddNew} onDismiss={onDismiss} />
      : <SavedVisualPicker explorations={explorations} onAdd={onAddExisting} onDismiss={onDismiss} savePending={savePending} />}
  </dialog>;
}
