import React, { useEffect, useId, useRef, useState } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle } from '@mui/material';
import axios from 'axios';
import DatabasePreviewForm from './DatabasePreviewForm';
import './DatabaseConnectForm.css';

const API_URL = process.env.REACT_APP_API_URL || 'http://localhost:5000';
const POSTGRES_URL = `${API_URL}/api/postgres`;
const initialConnection = { host: '', port: '5432', user: '', password: '', dbname: '', sslmode: 'prefer' };
const tableKey = ({ schema, table }) => JSON.stringify([schema, table]);
const tableLabel = ({ schema, table }) => `${schema}.${table}`;
const modelDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' });
const updatedLabel = model => modelDate.format(new Date(model.updated_at));
const displayError = (error) => {
  const { error: failure, governance_readiness: readiness } = error.response?.data || {};
  const message = failure?.message || 'The PostgreSQL request failed. Try again.';
  return [message, readiness?.reasons?.[0]?.message, readiness?.next_action].filter(Boolean).join(' ');
};
const ROLE_LABELS = {
  subject: 'Primary subject',
  fact: 'Event or measure table',
  detail: 'Detail table',
  reference: 'Reference lookup',
  bridge: 'Bridge table',
  unknown: 'Unclassified candidate',
};
const REASON_LABELS = {
  declared_subject_grain: 'Declared model subject grain.',
  independent_parent_grain: 'Parent entity with independent attributes or child records.',
  rows_enriched_by_verified_lookup: 'Rows look up a verified reference table.',
  compact_attributes_on_unique_side: 'Compact unique reference table used by another table.',
  descriptive_lookup_of_established_grain: 'Descriptive lookup table referenced by an established grain.',
  identity_only_declared_reference: 'Identity-only declared reference table.',
  dependent_on_subject_grain: 'Detail rows belonging to the parent subject grain.',
  grain_composed_of_foreign_keys: 'Bridge table keyed by multiple foreign keys.',
  bridge_endpoint_grain: 'Connected through a bridge table without a single preferred side.',
  cyclic_relationships: 'Part of a relationship cycle with no single preferred grain.',
  one_to_one_grains: 'Shares a one-to-one relationship, so either table could lead.',
  insufficient_grain_evidence: 'Available key and relationship evidence does not separate this grain.',
  only_selected_table: 'Only selected table in the model.',
};
const isQualifiedTable = value => (
  Boolean(value) && typeof value.schema === 'string' && value.schema.length > 0
  && typeof value.table === 'string' && value.table.length > 0
);
const isStringArray = value => Array.isArray(value) && value.every(item => typeof item === 'string');
const isValidEvidence = evidence => (
  Boolean(evidence) && typeof evidence === 'object' && !Array.isArray(evidence)
  && Number.isInteger(evidence.row_count) && evidence.row_count >= 0
  && Array.isArray(evidence.keys)
  && Array.isArray(evidence.relationships)
  && isStringArray(evidence.dimension_fields)
  && isStringArray(evidence.measure_fields)
  && isStringArray(evidence.temporal_fields)
);
const formatReason = code => REASON_LABELS[code] || 'Server evidence requires a manual primary-table choice.';
const summarizeEvidence = (evidence = {}) => {
  const parts = [];
  if (Number.isInteger(evidence.row_count) && evidence.row_count >= 0) {
    parts.push(`${evidence.row_count} ${evidence.row_count === 1 ? 'row' : 'rows'}`);
  }
  if (Array.isArray(evidence.measure_fields) && evidence.measure_fields.length) {
    parts.push(`Measures: ${evidence.measure_fields.join(', ')}`);
  }
  if (Array.isArray(evidence.dimension_fields) && evidence.dimension_fields.length) {
    parts.push(`Attributes: ${evidence.dimension_fields.join(', ')}`);
  }
  if (Array.isArray(evidence.temporal_fields) && evidence.temporal_fields.length) {
    parts.push(`Dates: ${evidence.temporal_fields.join(', ')}`);
  }
  return parts.join(' · ');
};
const parsePrimaryChoice = (err, currentSelections) => {
  const response = err?.response;
  if (response?.status !== 409) return null;
  const { error: failure, primary_recommendation: recommendation } = response.data || {};
  if (failure?.code !== 'postgres_primary_choice_required') return null;
  if (
    recommendation?.status !== 'requires_choice'
    || recommendation.recommended_table !== null
    || !Array.isArray(recommendation.candidates)
    || !recommendation.candidates.length
  ) {
    return null;
  }
  const valid = recommendation.candidates.every(
    candidate => isQualifiedTable(candidate)
      && typeof candidate.role === 'string'
      && isStringArray(candidate.reason_codes)
      && isValidEvidence(candidate.grain_evidence)
      && Boolean(currentSelections[tableKey(candidate)]),
  );
  if (!valid) return null;
  return {
    message: failure.message || 'Choose the table whose rows represent your model.',
    candidates: recommendation.candidates,
  };
};

function DatabaseConnectForm({ handleDatabaseData, onClose }) {
  const [previewOnly, setPreviewOnly] = useState(false);
  const [connection, setConnection] = useState(initialConnection);
  const [databases, setDatabases] = useState(null);
  const [catalog, setCatalog] = useState(null);
  const [selections, setSelections] = useState({});
  const [primaryKey, setPrimaryKey] = useState('');
  const [name, setName] = useState('');
  const [search, setSearch] = useState('');
  const [visibleCount, setVisibleCount] = useState(50);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [savedModels, setSavedModels] = useState(null);
  const [listError, setListError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [choice, setChoice] = useState(null);
  const [choiceKey, setChoiceKey] = useState('');
  const request = useRef(null);
  const requestSeq = useRef(0);
  const choiceRef = useRef(null);
  const id = useId();

  useEffect(() => {
    const controller = new AbortController();
    axios.get(`${POSTGRES_URL}/workspaces`, { signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        if (!Array.isArray(data?.workspaces)) throw new Error('Invalid saved models response');
        setSavedModels(data.workspaces);
      })
      .catch(() => { if (!controller.signal.aborted) setListError('Saved models could not be loaded. Reopen the panel to retry.'); });
    return () => {
      requestSeq.current += 1;
      controller.abort();
      request.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (choice) choiceRef.current?.focus();
  }, [choice]);

  const clearChoice = () => {
    setChoice(null);
    setChoiceKey('');
  };

  const perform = async (label, send, receive, onFailure) => {
    if (request.current) return;
    const controller = new AbortController();
    const seq = ++requestSeq.current;
    request.current = controller;
    setBusy(label);
    setError('');
    try {
      const { data } = await send({
        signal: controller.signal,
        timeout: 180000,
      });
      if (!controller.signal.aborted && requestSeq.current === seq) receive(data);
    } catch (err) {
      if (!controller.signal.aborted && requestSeq.current === seq) {
        if (!onFailure || !onFailure(err)) setError(displayError(err));
      }
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted && requestSeq.current === seq) setBusy('');
    }
  };

  const post = (label, path, payload, receive, onFailure) => perform(
    label, options => axios.post(`${POSTGRES_URL}${path}`, payload, options), receive, onFailure,
  );

  const dismissDelete = () => {
    if (request.current) return;
    setDeleteTarget(null);
    setError('');
  };

  const confirmDelete = () => {
    const { workspace_id: workspaceId } = deleteTarget;
    perform('Deleting model…', options => axios.delete(`${POSTGRES_URL}/workspaces/${encodeURIComponent(workspaceId)}`, options), () => {
      setSavedModels(models => models.filter(model => model.workspace_id !== workspaceId));
      setDeleteTarget(null);
    });
  };

  const changeConnection = ({ target: { name: field, value } }) => {
    setConnection(previous => ({ ...previous, [field]: value }));
    if (field !== 'dbname') setDatabases(null);
    clearChoice();
  };

  const findDatabases = event => {
    event.preventDefault();
    post('Finding databases…', '/databases', connection, data => {
      setDatabases(data.databases);
      if (!connection.dbname && data.databases.length === 1) {
        setConnection(previous => ({ ...previous, dbname: data.databases[0] }));
      }
    });
  };

  const browseTables = event => {
    event.preventDefault();
    post('Loading tables…', '/tables', connection, data => {
      setCatalog(data);
      setName(`${data.database} model`.slice(0, 100));
      setSelections({});
      setPrimaryKey('');
      clearChoice();
      setSearch('');
      setVisibleCount(50);
    });
  };

  const selectedTables = Object.values(selections);
  const toggleTable = table => {
    const key = tableKey(table);
    clearChoice();
    if (selections[key]) {
      const next = { ...selections };
      delete next[key];
      setSelections(next);
      if (primaryKey === key) setPrimaryKey('');
    } else {
      setSelections(previous => ({
        ...previous,
        [key]: { schema: table.schema, table: table.table, columns: table.columns.map(column => column.name) },
      }));
    }
  };

  const selectColumns = (key, columns) => {
    clearChoice();
    setSelections(previous => ({ ...previous, [key]: { ...previous[key], columns } }));
  };

  const openModel = data => {
    clearChoice();
    setConnection(initialConnection);
    handleDatabaseData(data);
    onClose?.();
  };

  const submitImport = (manualTarget = null) => {
    const payload = {
      connection,
      name: name.trim(),
      tables: selectedTables,
      primary_mode: manualTarget ? 'manual' : 'auto',
    };
    if (manualTarget) {
      payload.primary = { schema: manualTarget.schema, table: manualTarget.table };
    }
    post(
      'Saving snapshots…',
      '/workspaces',
      payload,
      openModel,
      err => {
        const parsed = parsePrimaryChoice(err, selections);
        if (!parsed) return false;
        setChoice(parsed);
        setChoiceKey('');
        return true;
      },
    );
  };

  const saveModel = event => {
    event.preventDefault();
    if (!canSave) return;
    submitImport(primaryKey ? selections[primaryKey] : null);
  };

  const retryWithChoice = () => {
    if (!canRetryChoice) return;
    submitImport(selectedChoice);
  };

  const matchingTables = catalog?.tables.filter(table => tableLabel(table).toLowerCase().includes(search.trim().toLowerCase())) || [];
  const canSave = Boolean(
    name.trim()
    && selectedTables.length
    && (!primaryKey || selections[primaryKey])
    && selectedTables.every(
      table => table.columns.length && table.columns.length <= catalog?.limits.columns_per_table,
    ),
  );
  const selectedChoice = choice?.candidates.find(candidate => tableKey(candidate) === choiceKey) || null;
  const canRetryChoice = Boolean(canSave && selectedChoice && selections[choiceKey]);

  const previewToggle = (
    <button type="button" className="db-form__secondary" aria-pressed={previewOnly} disabled={Boolean(busy)}
      onClick={() => setPreviewOnly(value => !value)}>
      Preview without saving
    </button>
  );

  return previewOnly ? (
    <div className="db-connect-content">
      {previewToggle}
      <DatabasePreviewForm handleDatabaseData={handleDatabaseData} onClose={onClose} />
    </div>
  ) : (
    <div className="db-connect-content">
      {previewToggle}
      {error && !deleteTarget && <p className="db-form__error" role="alert">{error}</p>}
      {busy && !deleteTarget && <p className="db-form__status" role="status">{busy}</p>}
      {!catalog ? (
        <>
          <section className="db-saved-models" aria-labelledby={`${id}-saved`}>
            <h3 id={`${id}-saved`}>Saved PostgreSQL models</h3>
            {listError ? <p role="alert">{listError}</p> : savedModels === null ? <p>Loading saved models…</p> : (
              savedModels.length ? (
                <ul>
                  {savedModels.map(model => (
                    <li key={model.workspace_id}>
                      <div className="db-saved-models__details">
                        <button type="button" className="db-form__secondary" disabled={Boolean(busy)}
                          onClick={() => post('Opening model…', `/workspaces/${encodeURIComponent(model.workspace_id)}/open`, undefined, openModel)}>
                          {model.name}
                        </button>
                        <small>
                          {model.source_count} {model.source_count === 1 ? 'source' : 'sources'}
                          {model.updated_at && <> · <time dateTime={model.updated_at}>{updatedLabel(model)}</time></>}
                        </small>
                      </div>
                      <button type="button" className="db-form__secondary db-saved-models__delete" disabled={Boolean(busy)}
                        aria-label={`Delete ${model.name}${model.updated_at ? `, updated ${updatedLabel(model)}` : ''}`}
                        onClick={() => { setError(''); setDeleteTarget(model); }}>
                        Delete
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <p>Saved models will appear here.</p>
            )}
          </section>
          <Dialog open={Boolean(deleteTarget)} onClose={dismissDelete}
            aria-labelledby={`${id}-delete-title`} aria-describedby={`${id}-delete-description`}>
            <DialogTitle id={`${id}-delete-title`}>Delete saved PostgreSQL model?</DialogTitle>
            <DialogContent>
              <DialogContentText id={`${id}-delete-description`}>
                This removes {deleteTarget?.name}{deleteTarget?.updated_at && ` (updated ${updatedLabel(deleteTarget)})`} from the saved models list. Its data and saved Data Hub datasets are kept.
              </DialogContentText>
              {error && deleteTarget && <p className="db-form__error" role="alert">{error}</p>}
            </DialogContent>
            <DialogActions>
              <Button autoFocus onClick={dismissDelete} disabled={Boolean(busy)}>Cancel</Button>
              <Button color="error" variant="contained" onClick={confirmDelete} disabled={Boolean(busy)}>
                {busy ? 'Deleting…' : 'Delete model'}
              </Button>
            </DialogActions>
          </Dialog>
          <form onSubmit={findDatabases} aria-label="PostgreSQL connection">
            <fieldset className="db-form__fields" disabled={Boolean(busy)}>
              <legend>Connect to PostgreSQL</legend>
              <div className="db-form__grid">
                <label className="db-form__field db-form__field--wide">
                  <span className="db-form__label">Host</span>
                  <input className="db-form__input" name="host" value={connection.host} onChange={changeConnection} required />
                </label>
                <label className="db-form__field">
                  <span className="db-form__label">Port</span>
                  <input className="db-form__input" name="port" type="number" min="1" max="65535" value={connection.port} onChange={changeConnection} required />
                </label>
                <label className="db-form__field">
                  <span className="db-form__label">SSL mode</span>
                  <select className="db-form__input" name="sslmode" value={connection.sslmode} onChange={changeConnection}>
                    <option value="prefer">Prefer</option>
                    <option value="require">Require</option>
                    <option value="verify-full">Verify server</option>
                    <option value="disable">Disable</option>
                  </select>
                </label>
                <label className="db-form__field">
                  <span className="db-form__label">Username</span>
                  <input className="db-form__input" name="user" value={connection.user} onChange={changeConnection} autoComplete="username" required />
                </label>
                <label className="db-form__field">
                  <span className="db-form__label">Password</span>
                  <input className="db-form__input" name="password" type="password" value={connection.password} onChange={changeConnection} autoComplete="off" />
                </label>
                <label className="db-form__field db-form__field--wide">
                  <span className="db-form__label">Database</span>
                  <input className="db-form__input" name="dbname" value={connection.dbname} onChange={changeConnection}
                    placeholder="Enter a name or find databases" list={`${id}-databases`} />
                  <datalist id={`${id}-databases`}>{databases?.map(database => <option key={database} value={database} />)}</datalist>
                </label>
              </div>
              <div className="db-form__actions">
                <button className="db-form__secondary" type="submit">Find databases</button>
                <button className="db-form__submit" type="button"
                  disabled={!connection.host.trim() || !connection.user.trim() || !connection.dbname.trim()}
                  onClick={browseTables}>Browse tables</button>
              </div>
              {databases && (
                <label className="db-form__field db-form__field--wide">
                  <span className="db-form__label">Available databases</span>
                  <select className="db-form__input" name="dbname" value={databases.includes(connection.dbname) ? connection.dbname : ''} onChange={changeConnection}>
                    <option value="">{databases.length ? 'Choose a database' : 'No databases found'}</option>
                    {databases.map(database => <option key={database} value={database}>{database}</option>)}
                  </select>
                </label>
              )}
            </fieldset>
          </form>
        </>
      ) : (
        <form onSubmit={saveModel} aria-label="Save PostgreSQL model">
          <fieldset className="db-form__fields" disabled={Boolean(busy)}>
            <legend>Select tables and columns</legend>
            <div className="db-form__actions">
              <span className="db-form__database">{catalog.database}</span>
              <button type="button" className="db-form__secondary" onClick={() => { setCatalog(null); clearChoice(); setError(''); }}>Change connection</button>
            </div>
            <p className="db-form__status">Save a copy of the selected data. Include the key columns you want to use in Data Model relationships.</p>
            <label className="db-form__field">
              <span className="db-form__label">Find a table</span>
              <input className="db-form__input" value={search} onChange={event => { setSearch(event.target.value); setVisibleCount(50); }} />
            </label>
            <p className="db-form__status">{selectedTables.length} of {catalog.limits.tables} tables selected</p>
            <div className="db-form__table-list">
              {!matchingTables.length && <p className="db-form__status">No readable tables match.</p>}
              {matchingTables.slice(0, visibleCount).map(table => {
                const key = tableKey(table);
                const selected = selections[key];
                const atLimit = selectedTables.length >= catalog.limits.tables;
                return (
                  <div className="db-form__table" key={key}>
                    <label className="db-form__check">
                      <input type="checkbox" checked={Boolean(selected)} disabled={!selected && atLimit} onChange={() => toggleTable(table)} />
                      <strong>{tableLabel(table)}</strong>
                      <span className="db-form__status">{table.columns.length} columns</span>
                    </label>
                    {selected && (
                      <details open>
                        <summary>Columns in {tableLabel(table)} ({selected.columns.length} selected)</summary>
                        <div className="db-form__actions">
                          <button type="button" className="db-form__secondary" onClick={() => selectColumns(key, table.columns.map(column => column.name))}>Select all</button>
                          <button type="button" className="db-form__secondary" onClick={() => selectColumns(key, [])}>Clear columns</button>
                        </div>
                        {selected.columns.length > catalog.limits.columns_per_table && (
                          <p className="db-form__error">Choose at most {catalog.limits.columns_per_table} columns from this table.</p>
                        )}
                        <ul className="db-form__column-list">
                          {table.columns.map(column => {
                            const checked = selected.columns.includes(column.name);
                            return (
                              <li key={column.name}>
                                <label className="db-form__check">
                                  <input type="checkbox" checked={checked} onChange={() => {
                                    const next = new Set(selected.columns);
                                    if (checked) next.delete(column.name);
                                    else next.add(column.name);
                                    selectColumns(key, table.columns.map(item => item.name).filter(columnName => next.has(columnName)));
                                  }} />
                                  <span>{column.name}</span>
                                  <small>{column.data_type}</small>
                                </label>
                              </li>
                            );
                          })}
                        </ul>
                      </details>
                    )}
                  </div>
                );
              })}
              {matchingTables.length > visibleCount && (
                <button type="button" className="db-form__secondary" onClick={() => setVisibleCount(count => count + 50)}>Show more tables</button>
              )}
            </div>
            <label className="db-form__field">
              <span className="db-form__label">Primary table</span>
              <select className="db-form__input" value={primaryKey} onChange={event => setPrimaryKey(event.target.value)}>
                <option value="">Automatic</option>
                {selectedTables.map(table => <option key={tableKey(table)} value={tableKey(table)}>{tableLabel(table)}</option>)}
              </select>
            </label>
            {choice && (
              <section
                ref={choiceRef}
                tabIndex={-1}
                className="db-saved-models"
                aria-labelledby={`${id}-choice-title`}
                aria-describedby={`${id}-choice-message`}
              >
                <h3 id={`${id}-choice-title`}>Choose a primary table</h3>
                <p id={`${id}-choice-message`} className="db-form__error" role="alert">{choice.message}</p>
                <div role="radiogroup" aria-labelledby={`${id}-choice-title`}>
                  <ul>
                    {choice.candidates.map(candidate => {
                      const key = tableKey(candidate);
                      const summary = summarizeEvidence(candidate.grain_evidence);
                      const reasons = (candidate.reason_codes.length ? candidate.reason_codes : ['']).map(formatReason).join(' ');
                      return (
                        <li key={key}>
                          <label className="db-form__check">
                            <input
                              type="radio"
                              name={`${id}-primary-choice`}
                              value={key}
                              checked={choiceKey === key}
                              onChange={() => setChoiceKey(key)}
                            />
                            <span className="db-saved-models__details">
                              <strong>{tableLabel(candidate)}</strong>
                              <small>{ROLE_LABELS[candidate.role] || 'Candidate table'} · {reasons}</small>
                              {summary && <small>{summary}</small>}
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </div>
                <div className="db-form__actions">
                  <button type="button" className="db-form__submit" disabled={!canRetryChoice} onClick={retryWithChoice}>
                    Save with selected primary
                  </button>
                </div>
              </section>
            )}
            <label className="db-form__field">
              <span className="db-form__label">Model name</span>
              <input className="db-form__input" value={name} maxLength={100} onChange={event => setName(event.target.value)} required />
            </label>
            <button className="db-form__submit" type="submit" disabled={!canSave}>Save PostgreSQL model</button>
          </fieldset>
        </form>
      )}
    </div>
  );
}

export default DatabaseConnectForm;
