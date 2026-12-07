import React from 'react';
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import SourceModelCanvas from './SourceModelCanvas';
import { DataContext } from '../../context/DataContext';

let latestReactFlowProps = {};

jest.mock('@xyflow/react', () => {
  const ReactLib = require('react');
  return {
    ReactFlow: (props) => {
      latestReactFlowProps = props;
      return (
        <div data-testid="react-flow">
          {(props.edges || []).map((edge) => (
            <button
              key={edge.id}
              type="button"
              data-testid={`edge-${edge.id}`}
              data-animated={String(Boolean(edge.animated))}
              data-executable={String(Boolean(edge.data?.isExecutable))}
              onClick={(event) => props.onEdgeClick?.(event, edge)}
            >
              {edge.label}
            </button>
          ))}
          {props.children}
        </div>
      );
    },
    Controls: () => <div data-testid="rf-controls" />,
    Background: () => <div data-testid="rf-background" />,
    Handle: () => <div />,
    MarkerType: { ArrowClosed: 'arrowclosed' },
    Position: { Left: 'left', Right: 'right' },
    ConnectionMode: { Loose: 'loose' },
    useNodesState: (initial) => ReactLib.useState(initial),
    useEdgesState: (initial) => ReactLib.useState(initial),
  };
});

const createDeferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const jsonResponse = (body, status = 200) =>
  Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  });

const PG_WORKSPACE = {
  workspace_id: 'ws_pg_court',
  workspace_kind: 'postgres',
  name: 'Court Payments',
  version: 1,
  sources: [
    { workspace_id: 'ws_pg_court', source_id: 'src_payments', alias: 'Payments', role: 'primary' },
    { workspace_id: 'ws_pg_court', source_id: 'src_cases', alias: 'Cases', role: 'lookup' },
    { workspace_id: 'ws_pg_court', source_id: 'src_case_status', alias: 'Case Status', role: 'lookup' },
  ],
};

const OTHER_PG_WORKSPACE = {
  workspace_id: 'ws_pg_other',
  workspace_kind: 'postgres',
  name: 'Other Model',
  version: 1,
  sources: [
    { workspace_id: 'ws_pg_other', source_id: 'src_invoices', alias: 'Invoices', role: 'primary' },
    { workspace_id: 'ws_pg_other', source_id: 'src_clients', alias: 'Clients', role: 'lookup' },
  ],
};

const CATALOG_SOURCES = {
  src_payments: {
    source_id: 'src_payments',
    name: 'payments',
    schema: [
      { name: 'payment_id', data_type: 'integer' },
      { name: 'case_id', data_type: 'integer' },
      { name: 'amount', data_type: 'numeric' },
    ],
  },
  src_cases: {
    source_id: 'src_cases',
    name: 'cases',
    schema: [
      { name: 'case_id', data_type: 'integer' },
      { name: 'case_status_id', data_type: 'integer' },
    ],
  },
  src_case_status: {
    source_id: 'src_case_status',
    name: 'case_status',
    schema: [
      { name: 'case_status_id', data_type: 'integer' },
      { name: 'status_name', data_type: 'text' },
    ],
  },
  src_invoices: {
    source_id: 'src_invoices',
    name: 'invoices',
    schema: [{ name: 'client_id', data_type: 'integer' }],
  },
  src_clients: {
    source_id: 'src_clients',
    name: 'clients',
    schema: [{ name: 'client_id', data_type: 'integer' }],
  },
};

const PAYMENTS_CASES_CANDIDATE = {
  candidate_id: 'cand_payments_cases',
  workspace_id: 'ws_pg_court',
  left_source_id: 'src_payments',
  right_source_id: 'src_cases',
  field_pairs: [{ left_field: 'case_id', right_field: 'case_id' }],
  cardinality: 'many_to_one',
  execution_mode: 'semantic',
  filter_direction: 'right_to_left',
  is_active: false,
  is_suggested: true,
  is_confirmed: false,
  confirmation_required: true,
  confidence: 1.0,
  explanation: 'PostgreSQL declares a foreign key between these columns. Validate the saved snapshots before activating.',
  evidence: {
    kind: 'postgres_foreign_key',
    constraint_name: 'fk_payments_case_id',
    referencing_source_id: 'src_payments',
  },
};

const REVERSED_DUPLICATE_CANDIDATE = {
  candidate_id: 'cand_cases_payments_dup',
  workspace_id: 'ws_pg_court',
  left_source_id: 'src_cases',
  right_source_id: 'src_payments',
  field_pairs: [{ left_field: 'case_id', right_field: 'case_id' }],
  cardinality: 'one_to_many',
  execution_mode: 'semantic',
  filter_direction: 'left_to_right',
  is_active: false,
  is_suggested: true,
  is_confirmed: false,
  confirmation_required: true,
  confidence: 0.9,
  explanation: 'Equivalent candidate in reversed display order.',
  evidence: {
    kind: 'postgres_foreign_key',
    constraint_name: 'fk_payments_case_id',
    referencing_source_id: 'src_payments',
  },
};

const CASES_STATUS_CANDIDATE = {
  candidate_id: 'cand_cases_status',
  workspace_id: 'ws_pg_court',
  left_source_id: 'src_cases',
  right_source_id: 'src_case_status',
  field_pairs: [{ left_field: 'case_status_id', right_field: 'case_status_id' }],
  cardinality: 'many_to_one',
  execution_mode: 'semantic',
  filter_direction: 'right_to_left',
  is_active: false,
  is_suggested: true,
  is_confirmed: false,
  confirmation_required: true,
  confidence: 1.0,
  explanation: 'PostgreSQL declares a foreign key between these columns.',
  evidence: {
    kind: 'postgres_foreign_key',
    constraint_name: 'fk_cases_status_id',
    referencing_source_id: 'src_cases',
  },
};

const COVERAGE_DIAGNOSTICS = [
  {
    code: 'semantic_relationship_execution',
    severity: 'info',
    message: 'Devstream keeps the analysis rows and adds matching values. Missing lookup values are blank.',
    next_action: 'Confirm the matching columns and cardinality.',
    evidence: {
      retained_unmatched_sides: ['left'],
      filter_direction: 'right_to_left',
    },
  },
  {
    code: 'relationship_key_profile',
    severity: 'info',
    message: 'Relationship keys were profiled for uniqueness, nulls, and overlap.',
    evidence: {
      left_row_count: 100,
      right_row_count: 2561,
      left_unique: false,
      right_unique: true,
      left_missing_rows: 0,
      right_missing_rows: 0,
      left_repeated_rows: 20,
      right_repeated_rows: 0,
      left_unmatched_key_count: 0,
      right_unmatched_key_count: 2481,
      left_without_match_rows: 0,
      right_without_match_rows: 2481,
      retained_unmatched_sides: ['left'],
      observed_cardinality: 'many_to_one',
      recommended_order: 'as_selected',
      recommended_cardinality: 'many_to_one',
    },
  },
];

describe('SourceModelCanvas PostgreSQL relationship workflow', () => {
  beforeEach(() => {
    latestReactFlowProps = {};
    global.fetch = jest.fn();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('saves a declared Payments to Cases proposal as an active semantic edge without join selection and deduplicates equivalent proposals', async () => {
    let storedRelationships = [
      {
        relationship_id: 'rel_reversed_status',
        workspace_id: 'ws_pg_court',
        left_source_id: 'src_case_status',
        right_source_id: 'src_cases',
        field_pairs: [{ left_field: 'case_status_id', right_field: 'case_status_id' }],
        cardinality: 'one_to_many',
        execution_mode: 'semantic',
        join_behavior: null,
        filter_direction: 'left_to_right',
        is_active: false,
        is_confirmed: false,
        is_suggested: false,
        validation_state: 'unvalidated',
        version: 1,
        diagnostics: [],
      },
    ];

    global.fetch.mockImplementation((url, options = {}) => {
      if (url.includes('/api/data-sources/')) {
        const id = url.split('/api/data-sources/')[1];
        return jsonResponse({ source: CATALOG_SOURCES[id] });
      }
      if (url.endsWith('/api/data-workspaces/ws_pg_court/relationship-candidates')) {
        expect(options.method).toBe('POST');
        expect(options.body).toBeUndefined();
        return jsonResponse({
          candidates: [PAYMENTS_CASES_CANDIDATE, REVERSED_DUPLICATE_CANDIDATE, CASES_STATUS_CANDIDATE],
        });
      }
      if (url.endsWith('/api/data-workspaces/ws_pg_court/relationship-key-preview')) {
        const previewBody = JSON.parse(options.body);
        expect(previewBody.execution_mode).toBe('semantic');
        expect(previewBody).not.toHaveProperty('join_behavior');
        expect(previewBody).not.toHaveProperty('filter_direction');
        return jsonResponse({ diagnostics: COVERAGE_DIAGNOSTICS });
      }
      if (url.endsWith('/api/data-workspaces/ws_pg_court/relationships')) {
        if (options.method === 'POST') {
          const body = JSON.parse(options.body);
          expect(body.execution_mode).toBe('semantic');
          expect(body).not.toHaveProperty('join_behavior');
          expect(body).not.toHaveProperty('filter_direction');
          const created = {
            relationship_id: 'rel_payments_cases',
            workspace_id: 'ws_pg_court',
            ...body,
            join_behavior: null,
            filter_direction: 'right_to_left',
            validation_state: 'valid',
            version: 1,
            diagnostics: COVERAGE_DIAGNOSTICS,
          };
          storedRelationships = [...storedRelationships, created];
          return jsonResponse({ relationship: created }, 201);
        }
        return jsonResponse({ relationships: storedRelationships });
      }
      return jsonResponse({});
    });

    const contextValue = {
      activeWorkspace: PG_WORKSPACE,
      refreshWorkspace: jest.fn().mockResolvedValue({ workspace: PG_WORKSPACE }),
      setWorkspaceEnvelope: jest.fn(),
      recordWorkspaceMutationConflict: jest.fn(),
    };

    render(
      <DataContext.Provider value={contextValue}>
        <SourceModelCanvas workspaceId="ws_pg_court" />
      </DataContext.Provider>
    );

    const declaredTray = await screen.findByLabelText('Declared PostgreSQL links');
    expect(await within(declaredTray).findByText('Payments → Cases')).toBeVisible();
    expect(within(declaredTray).getByText('case_id = case_id')).toBeVisible();
    expect(within(declaredTray).queryByText('Cases → Payments')).not.toBeInTheDocument();
    expect(within(declaredTray).queryByText('Cases → Case Status')).not.toBeInTheDocument();

    fireEvent.click(within(declaredTray).getByRole('button', { name: /Payments → Cases/i }));
    expect(await screen.findByRole('heading', { name: 'Create Relationship' })).toBeVisible();
    expect(screen.queryByRole('radiogroup', { name: 'Row retention' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Join Behavior')).not.toBeInTheDocument();
    expect(await screen.findByText('2,481 Cases rows without a match in Payments do not enter the analysis.')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Save and activate' }));

    const activeEdge = await screen.findByTestId('edge-rel_payments_cases');
    expect(activeEdge).toHaveAttribute('data-animated', 'true');
    expect(activeEdge).toHaveAttribute('data-executable', 'true');
    expect(activeEdge).toHaveTextContent('many_to_one');
    expect(activeEdge).toHaveTextContent('(Active)');

    await waitFor(() => {
      expect(within(declaredTray).queryByText('Payments → Cases')).not.toBeInTheDocument();
    });
    expect(within(declaredTray).getByText('All declared links are already configured.')).toBeVisible();
  });

  test('manual selection and field-to-field drag both produce semantic requests without join selection', async () => {
    const submittedPayloads = [];

    global.fetch.mockImplementation((url, options = {}) => {
      if (url.includes('/api/data-sources/')) {
        const id = url.split('/api/data-sources/')[1];
        return jsonResponse({ source: CATALOG_SOURCES[id] });
      }
      if (url.endsWith('/relationship-candidates')) {
        return jsonResponse({ candidates: [] });
      }
      if (url.endsWith('/relationship-key-preview')) {
        const previewBody = JSON.parse(options.body);
        expect(previewBody.execution_mode).toBe('semantic');
        expect(previewBody).not.toHaveProperty('join_behavior');
        expect(previewBody).not.toHaveProperty('filter_direction');
        return jsonResponse({ diagnostics: COVERAGE_DIAGNOSTICS });
      }
      if (url.endsWith('/relationships') && options.method === 'POST') {
        const body = JSON.parse(options.body);
        submittedPayloads.push(body);
        return jsonResponse({
          relationship: {
            relationship_id: `rel_created_${submittedPayloads.length}`,
            workspace_id: 'ws_pg_court',
            ...body,
            join_behavior: null,
            filter_direction: 'right_to_left',
            validation_state: 'valid',
            version: 1,
            diagnostics: COVERAGE_DIAGNOSTICS,
          },
        }, 201);
      }
      if (url.endsWith('/relationships')) {
        return jsonResponse({ relationships: [] });
      }
      return jsonResponse({});
    });

    const contextValue = {
      activeWorkspace: PG_WORKSPACE,
      refreshWorkspace: jest.fn().mockResolvedValue({ workspace: PG_WORKSPACE }),
      setWorkspaceEnvelope: jest.fn(),
      recordWorkspaceMutationConflict: jest.fn(),
    };

    render(
      <DataContext.Provider value={contextValue}>
        <SourceModelCanvas workspaceId="ws_pg_court" />
      </DataContext.Provider>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Create Relationship' }));
    expect(await screen.findByRole('heading', { name: 'Create Relationship' })).toBeVisible();
    expect(screen.queryByRole('radiogroup', { name: 'Row retention' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Join Behavior')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('First source'), { target: { value: 'src_payments' } });
    fireEvent.change(screen.getByLabelText('Second source'), { target: { value: 'src_cases' } });
    fireEvent.change(screen.getByLabelText('Left field 1'), { target: { value: 'case_id' } });
    fireEvent.change(screen.getByLabelText('Right field 1'), { target: { value: 'case_id' } });
    fireEvent.change(screen.getByLabelText('Cardinality'), { target: { value: 'many_to_one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save and activate' }));

    await waitFor(() => expect(submittedPayloads).toHaveLength(1));
    expect(submittedPayloads[0]).toEqual({
      left_source_id: 'src_payments',
      right_source_id: 'src_cases',
      field_pairs: [{ left_field: 'case_id', right_field: 'case_id' }],
      cardinality: 'many_to_one',
      execution_mode: 'semantic',
      is_active: true,
      is_confirmed: true,
    });
    expect(submittedPayloads[0]).not.toHaveProperty('join_behavior');
    expect(submittedPayloads[0]).not.toHaveProperty('filter_direction');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    latestReactFlowProps.onConnect({
      source: 'src_cases',
      target: 'src_case_status',
      sourceHandle: 'case_status_id',
      targetHandle: 'case_status_id',
    });

    expect(await screen.findByRole('heading', { name: 'Create Relationship' })).toBeVisible();
    expect(screen.queryByRole('radiogroup', { name: 'Row retention' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Join Behavior')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Cardinality'), { target: { value: 'many_to_one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save and activate' }));

    await waitFor(() => expect(submittedPayloads).toHaveLength(2));
    expect(submittedPayloads[1]).toEqual({
      left_source_id: 'src_cases',
      right_source_id: 'src_case_status',
      field_pairs: [{ left_field: 'case_status_id', right_field: 'case_status_id' }],
      cardinality: 'many_to_one',
      execution_mode: 'semantic',
      is_active: true,
      is_confirmed: true,
    });
    expect(submittedPayloads[1]).not.toHaveProperty('join_behavior');
    expect(submittedPayloads[1]).not.toHaveProperty('filter_direction');
  });

  test('shows loading, retry, and empty suggestion states while keeping manual creation and drag available', async () => {
    const deferredCandidates = createDeferred();
    let candidateAttempt = 0;

    global.fetch.mockImplementation((url) => {
      if (url.includes('/api/data-sources/')) {
        const id = url.split('/api/data-sources/')[1];
        return jsonResponse({ source: CATALOG_SOURCES[id] });
      }
      if (url.endsWith('/relationships')) {
        return jsonResponse({ relationships: [] });
      }
      if (url.endsWith('/relationship-candidates')) {
        candidateAttempt += 1;
        if (candidateAttempt === 1) return deferredCandidates.promise;
        return jsonResponse({ candidates: [] });
      }
      return jsonResponse({});
    });

    const contextValue = {
      activeWorkspace: PG_WORKSPACE,
      refreshWorkspace: jest.fn().mockResolvedValue({ workspace: PG_WORKSPACE }),
      setWorkspaceEnvelope: jest.fn(),
      recordWorkspaceMutationConflict: jest.fn(),
    };

    render(
      <DataContext.Provider value={contextValue}>
        <SourceModelCanvas workspaceId="ws_pg_court" />
      </DataContext.Provider>
    );

    expect(await screen.findByText('Loading foreign keys…')).toBeVisible();

    deferredCandidates.resolve({
      ok: false,
      status: 503,
      json: () => Promise.resolve({ error: { code: 'service_unavailable', message: 'Suggestions temporarily unavailable.' } }),
    });

    expect(await screen.findByText('Suggestions temporarily unavailable.')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Create Relationship' }));
    expect(await screen.findByRole('heading', { name: 'Create Relationship' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    latestReactFlowProps.onConnect({
      source: 'src_payments',
      target: 'src_cases',
      sourceHandle: 'case_id',
      targetHandle: 'case_id',
    });
    expect(await screen.findByRole('heading', { name: 'Create Relationship' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No declared foreign keys found.')).toBeVisible();
  });

  test('late activation cannot reopen a dismissed editor in canvas', async () => {
    const deferredSave = createDeferred();

    global.fetch.mockImplementation((url, options = {}) => {
      if (url.includes('/api/data-sources/')) {
        const id = url.split('/api/data-sources/')[1];
        return jsonResponse({ source: CATALOG_SOURCES[id] });
      }
      if (url.endsWith('/relationship-candidates')) {
        return jsonResponse({ candidates: [PAYMENTS_CASES_CANDIDATE] });
      }
      if (url.endsWith('/relationship-key-preview')) {
        return jsonResponse({ diagnostics: COVERAGE_DIAGNOSTICS });
      }
      if (url.endsWith('/relationships') && options.method === 'POST') {
        return deferredSave.promise;
      }
      if (url.endsWith('/relationships')) {
        return jsonResponse({ relationships: [] });
      }
      return jsonResponse({});
    });

    const contextValue = {
      activeWorkspace: PG_WORKSPACE,
      refreshWorkspace: jest.fn().mockResolvedValue({ workspace: PG_WORKSPACE }),
      setWorkspaceEnvelope: jest.fn(),
      recordWorkspaceMutationConflict: jest.fn(),
    };

    render(
      <DataContext.Provider value={contextValue}>
        <SourceModelCanvas workspaceId="ws_pg_court" />
      </DataContext.Provider>
    );

    const declaredTray = await screen.findByLabelText('Declared PostgreSQL links');
    fireEvent.click(await within(declaredTray).findByRole('button', { name: /Payments → Cases/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Save and activate' }));

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Create Relationship' })).not.toBeInTheDocument();

    deferredSave.resolve({
      ok: true,
      status: 201,
      json: () => Promise.resolve({
        relationship: {
          relationship_id: 'rel_late_canvas',
          workspace_id: 'ws_pg_court',
          left_source_id: 'src_payments',
          right_source_id: 'src_cases',
          field_pairs: [{ left_field: 'case_id', right_field: 'case_id' }],
          cardinality: 'many_to_one',
          join_behavior: 'left',
          filter_direction: 'left_to_right',
          is_active: true,
          is_confirmed: true,
          is_suggested: true,
          validation_state: 'valid',
          version: 1,
          diagnostics: [],
        },
      }),
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(screen.queryByRole('dialog', { name: 'Create Relationship' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Edit Relationship' })).not.toBeInTheDocument();
  });

  test('ignores late candidate responses across workspace changes', async () => {
    const deferredWs1Candidates = createDeferred();

    global.fetch.mockImplementation((url) => {
      if (url.includes('/api/data-sources/')) {
        const id = url.split('/api/data-sources/')[1];
        return jsonResponse({ source: CATALOG_SOURCES[id] });
      }
      if (url.includes('/ws_pg_court/relationship-candidates')) {
        return deferredWs1Candidates.promise;
      }
      if (url.includes('/ws_pg_other/relationship-candidates')) {
        return jsonResponse({ candidates: [] });
      }
      if (url.endsWith('/relationships')) {
        return jsonResponse({ relationships: [] });
      }
      return jsonResponse({});
    });

    const refreshWorkspace = jest.fn((wsId) =>
      Promise.resolve({ workspace: wsId === 'ws_pg_court' ? PG_WORKSPACE : OTHER_PG_WORKSPACE })
    );

    const { rerender } = render(
      <DataContext.Provider
        value={{
          activeWorkspace: PG_WORKSPACE,
          refreshWorkspace,
          setWorkspaceEnvelope: jest.fn(),
          recordWorkspaceMutationConflict: jest.fn(),
        }}
      >
        <SourceModelCanvas workspaceId="ws_pg_court" />
      </DataContext.Provider>
    );

    expect(await screen.findByText('Loading foreign keys…')).toBeVisible();

    rerender(
      <DataContext.Provider
        value={{
          activeWorkspace: OTHER_PG_WORKSPACE,
          refreshWorkspace,
          setWorkspaceEnvelope: jest.fn(),
          recordWorkspaceMutationConflict: jest.fn(),
        }}
      >
        <SourceModelCanvas workspaceId="ws_pg_other" />
      </DataContext.Provider>
    );

    expect(await screen.findByText('No declared foreign keys found.')).toBeVisible();

    deferredWs1Candidates.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ candidates: [PAYMENTS_CASES_CANDIDATE] }),
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(screen.queryByText('Payments → Cases')).not.toBeInTheDocument();
    expect(screen.getByText('No declared foreign keys found.')).toBeVisible();
  });
});
