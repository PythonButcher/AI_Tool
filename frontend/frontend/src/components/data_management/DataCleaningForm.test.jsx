import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import DataCleaningForm from './DataCleaningForm';
import { DataContext } from '../../context/DataContext';
import axios from 'axios';
import { HelpOverlayProvider } from '../../context/HelpOverlayContext';

jest.mock('axios', () => ({
  post: jest.fn(),
  get: jest.fn(),
  create: jest.fn(),
  default: { post: jest.fn(), get: jest.fn(), create: jest.fn() }
}));

describe('DataCleaningForm ML Studio integration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const mockContext = {
    uploadedData: [{ A: 1, B: 2 }],
    fullData: [{ A: 1, B: 2 }],
    cleanedData: null,
    setCleanedData: jest.fn(),
    setSemanticModel: jest.fn(),
    refreshSemanticModelFromDataset: jest.fn(),
  };

  const renderWithContext = (ui, value = mockContext) => {
    return render(
      <DataContext.Provider value={value}>
        <HelpOverlayProvider>
          {ui}
        </HelpOverlayProvider>
      </DataContext.Provider>
    );
  };

  it('ML Studio opening mode cannot clean global data', () => {
    const mockClose = jest.fn();
    const mlContext = {
      title: 'My Draft',
      experiment_id: 'exp-123',
      workspace_id: 'ws-456',
      snapshot_id: 'snap-789',
      field: 'ColA',
      action: 'fill_missing',
      explanation: 'Use mean to fill missing values'
    };

    renderWithContext(
      <DataCleaningForm
        mlStudioMode={true}
        mlStudioOpeningContext={mlContext}
        closeForm={mockClose}
        initialSteps={[{ type: 'fill_missing', params: { strategy: 'mean' }, id: 'step-1' }]}
      />
    );

    // Assert context labels
    expect(screen.getByText(/Experiment: My Draft \(exp-123\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Workspace: ws-456/i)).toBeInTheDocument();
    expect(screen.getByText(/Snapshot: snap-789/i)).toBeInTheDocument();
    expect(screen.getByText(/ColA/i)).toBeInTheDocument();
    expect(screen.getByText(/fill_missing/i)).toBeInTheDocument();
    expect(screen.getByText(/Use mean to fill missing values/i)).toBeInTheDocument();

    // Absent editing controls
    expect(screen.queryByRole('button', { name: /Run Preview/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Apply All/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Add Step')).not.toBeInTheDocument();
    
    // No global-row preview (DataCleaningPreview is isolated or not rendered)
    expect(screen.queryByTestId('data-cleaning-preview')).not.toBeInTheDocument();
    expect(screen.getByText(/Previewing and applying changes will arrive separately/i)).toBeInTheDocument();

    // No axios cleaning request
    expect(axios.post).not.toHaveBeenCalled();

    // Safe Return/close
    const returnBtn = screen.getByRole('button', { name: /Return to Prepare Data/i });
    fireEvent.click(returnBtn);
    expect(mockClose).toHaveBeenCalledTimes(1);
  });

  it('legacy Power Query still previews and applies', async () => {
    axios.post.mockResolvedValueOnce({
      data: {
        preview: [{ A: 10, B: 20 }],
        cleaned_data: [{ A: 10, B: 20 }],
        semantic_model: { fields: [] }
      }
    });

    const mockClose = jest.fn();
    const mockOnApplyComplete = jest.fn();
    
    renderWithContext(
      <DataCleaningForm
        mlStudioMode={false}
        closeForm={mockClose}
        onApplyComplete={mockOnApplyComplete}
        initialSteps={[{ type: 'fill_missing', params: { strategy: 'mean' }, id: 'step-1' }]}
      />
    );

    expect(screen.getByRole('table', { name: 'Current data' })).toBeVisible();

    const applyBtn = screen.getByRole('button', { name: /Apply All/i });
    fireEvent.click(applyBtn);

    await waitFor(() => {
      expect(axios.post).toHaveBeenCalledTimes(1);
      expect(mockContext.setCleanedData).toHaveBeenCalledWith([{ A: 10, B: 20 }]);
      expect(mockContext.setSemanticModel).toHaveBeenCalled();
      expect(mockOnApplyComplete).toHaveBeenCalled();
    });
  });

  it('opens the current named dataset and shows its first 100 rows before any request', () => {
    const rows = Array.from({ length: 125 }, (_, index) => ({ customer: `customer-${index + 1}`, paid: false }));
    rows[0].details = { region: 'East' };
    renderWithContext(
      <DataCleaningForm closeForm={jest.fn()} workingDatasetName="Quarterly orders"
        workingWorkspace={{ workspace_id: 'ws-orders', version: 2, primary_source_id: 'src-orders' }} onWorkingRefine={jest.fn()} />,
      { ...mockContext, cleanedData: rows, uploadedData: { source: { name: 'prepared.table.json' } } },
    );
    expect(screen.getByRole('dialog', { name: 'Power Query Editor' })).toHaveTextContent('Quarterly orders');
    expect(screen.getByText('100 of 125 rows · 3 fields')).toBeVisible();
    const table = within(screen.getByRole('table', { name: 'Current data' }));
    expect(table.getByRole('columnheader', { name: 'customer' })).toBeVisible();
    expect(table.getByRole('cell', { name: 'customer-100' })).toBeVisible();
    expect(table.getByRole('cell', { name: '{"region":"East"}' })).toBeVisible();
    expect(table.queryByRole('cell', { name: 'customer-101' })).not.toBeInTheDocument();
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('uses the active source for preview and apply and keeps renamed fields available for later steps', async () => {
    const workingWorkspace = { workspace_id: 'ws-orders', version: 4, primary_source_id: 'src-orders' };
    const params = { mappings: [{ from: 'A', to: 'Name' }] };
    const initialSteps = [{ type: 'rename_columns', label: 'Rename Columns', params, id: 'rename' }];
    const result = { full_data: [{ Name: 1 }], workspace: { workspace_id: 'ws-result' }, analysis_context: {} };
    axios.post.mockResolvedValueOnce({ data: { preview: [{ Name: 1 }], row_count: 1, schema: [{ name: 'Name' }], source_fingerprint: 'sha256:orders' } });
    axios.post.mockResolvedValueOnce({ data: result });
    const onWorkingRefine = jest.fn();
    renderWithContext(<DataCleaningForm closeForm={jest.fn()} workingWorkspace={workingWorkspace}
      onWorkingRefine={onWorkingRefine} initialSteps={initialSteps} />);

    fireEvent.click(screen.getByRole('button', { name: 'Run Preview' }));
    const table = within(await screen.findByRole('table', { name: 'Preview of applied steps' }));
    expect(table.getByRole('columnheader', { name: 'Name' })).toBeVisible();
    expect(table.queryByRole('columnheader', { name: 'A' })).not.toBeInTheDocument();
    const fields = { workspace_id: 'ws-orders', workspace_version: 4, source_id: 'src-orders',
      steps: [{ type: 'rename_columns', params: { mappings: { A: 'Name' } } }] };
    expect(axios.post).toHaveBeenCalledWith(expect.stringMatching(/refine-preview$/), fields, { signal: expect.anything() });

    fireEvent.click(screen.getByRole('button', { name: 'Apply All' }));
    await waitFor(() => expect(onWorkingRefine).toHaveBeenCalledWith(result));
    expect(axios.post).toHaveBeenLastCalledWith(expect.stringMatching(/refine-working$/),
      { ...fields, source_fingerprint: 'sha256:orders', request_id: expect.any(String) }, { signal: expect.anything() });
  });
});

describe('DataCleaningForm multi-table PostgreSQL Power Query', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const multiWorkspace = {
    workspace_id: 'ws-court-1',
    version: 3,
    workspace_kind: 'postgres',
    primary_source_id: 'src-cases',
    sources: [
      { source_id: 'src-cases', alias: 'cases', role: 'primary' },
      { source_id: 'src-status', alias: 'case_status', role: 'lookup' },
      { source_id: 'src-payments', alias: 'payments', role: 'lookup' },
    ],
  };

  const multiCapabilities = {
    refine: true,
    save_kind: 'model',
    refine_mode: 'multi_table',
    refine_unavailable_reason: null,
    refine_members: [
      {
        source_id: 'src-cases',
        name: 'court.cases',
        qualified_name: 'court.cases',
        schema_name: 'court',
        table_name: 'cases',
        alias: 'cases',
        role: 'primary',
        source_kind: 'sql',
        row_count: 4,
        column_count: 3,
        eligible: true,
        unavailable_code: null,
        unavailable_reason: null,
      },
      {
        source_id: 'src-status',
        name: 'court.case_status',
        qualified_name: 'court.case_status',
        schema_name: 'court',
        table_name: 'case_status',
        alias: 'case_status',
        role: 'lookup',
        source_kind: 'sql',
        row_count: 20,
        column_count: 2,
        eligible: false,
        unavailable_code: 'source_unavailable',
        unavailable_reason: 'Snapshot missing',
      },
      {
        source_id: 'src-payments',
        name: 'court.payments',
        qualified_name: 'court.payments',
        schema_name: 'court',
        table_name: 'payments',
        alias: 'payments',
        role: 'lookup',
        source_kind: 'sql',
        row_count: 5,
        column_count: 4,
        eligible: true,
        unavailable_code: null,
        unavailable_reason: null,
      },
    ],
  };

  const casesBaseline = {
    workspace_id: 'ws-court-1',
    workspace_version: 3,
    target: multiCapabilities.refine_members[0],
    preview: [{ case_id: 1, status_id: 1, caption: 'A' }],
    row_count: 4,
    schema: [{ name: 'case_id' }, { name: 'status_id' }, { name: 'caption' }],
    source_fingerprint: 'sha256:cases-fp',
    dependency_impact: { status: 'ok', blocking: false, relationships: [], business_objects: [], metrics: [], warnings: [], errors: [] },
  };

  const paymentsBaseline = {
    workspace_id: 'ws-court-1',
    workspace_version: 3,
    target: multiCapabilities.refine_members[2],
    preview: [{ payment_id: 1, case_id: 1, amount: 10, note: '  wire  ' }],
    row_count: 5,
    schema: [{ name: 'payment_id' }, { name: 'case_id' }, { name: 'amount' }, { name: 'note' }],
    source_fingerprint: 'sha256:payments-fp',
    dependency_impact: { status: 'ok', blocking: false, relationships: [], business_objects: [], metrics: [], warnings: [], errors: [] },
  };

  const renderMulti = (props = {}) => render(
    <DataContext.Provider
      value={{
        uploadedData: { source: { name: 'court.cases' } },
        fullData: [{ 'cases.case_id': 1, 'payments.amount': 10 }],
        cleanedData: [{ 'cases.case_id': 1, 'payments.amount': 10 }],
        setCleanedData: jest.fn(),
        setSemanticModel: jest.fn(),
        refreshSemanticModelFromDataset: jest.fn(),
      }}
    >
      <HelpOverlayProvider>
        <DataCleaningForm
          embedded
          visible
          workingDatasetName="Court Model"
          workingWorkspace={multiWorkspace}
          workspaceCapabilities={multiCapabilities}
          onWorkingRefine={jest.fn()}
          {...props}
        />
      </HelpOverlayProvider>
    </DataContext.Provider>
  );

  it('defaults to the eligible primary, shows qualified names and unavailable reasons, and swaps fields/rows when switching tables', async () => {
    axios.post.mockImplementation(async (url, payload) => {
      if (payload.source_id === 'src-cases' && payload.steps.length === 0) return { data: casesBaseline };
      if (payload.source_id === 'src-payments' && payload.steps.length === 0) return { data: paymentsBaseline };
      throw new Error(`Unexpected call: ${url} ${JSON.stringify(payload)}`);
    });

    renderMulti();

    const picker = screen.getByRole('combobox', { name: 'Target table' });
    expect(picker).toHaveValue('src-cases');
    expect(screen.getByRole('option', { name: 'court.cases (Primary)' })).toBeEnabled();
    expect(screen.getByRole('option', { name: 'court.payments (Lookup)' })).toBeEnabled();
    expect(screen.getByRole('option', { name: 'court.case_status (Lookup — Unavailable)' })).toBeDisabled();
    expect(screen.getByText(/Snapshot missing/)).toBeVisible();

    const casesTable = within(await screen.findByRole('table', { name: 'Current data — court.cases' }));
    expect(casesTable.getByRole('columnheader', { name: 'caption' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Preview court.cases' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Apply to court.cases' })).toBeVisible();

    fireEvent.change(picker, { target: { value: 'src-payments' } });

    const paymentsTable = within(await screen.findByRole('table', { name: 'Current data — court.payments' }));
    expect(paymentsTable.getByRole('columnheader', { name: 'payment_id' })).toBeVisible();
    expect(paymentsTable.getByRole('columnheader', { name: 'note' })).toBeVisible();
    expect(paymentsTable.queryByRole('columnheader', { name: 'caption' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Preview court.payments' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Apply to court.payments' })).toBeVisible();
  });

  it('prompts to keep or discard unapplied steps when switching tables and restores kept drafts on return', async () => {
    axios.post.mockImplementation(async (_url, payload) => ({
      data: payload.source_id === 'src-payments' ? paymentsBaseline : casesBaseline,
    }));

    renderMulti();
    await screen.findByRole('table', { name: 'Current data — court.cases' });

    fireEvent.click(screen.getByRole('button', { name: /Trim Whitespace/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Add Step' }));
    expect(screen.getByText('Trim Whitespace', { selector: '.step-name' })).toBeVisible();

    const picker = screen.getByRole('combobox', { name: 'Target table' });
    fireEvent.change(picker, { target: { value: 'src-payments' } });
    expect(screen.getByRole('region', { name: 'Unapplied steps confirmation' })).toHaveTextContent(/1 unapplied step for court\.cases/);

    // Keep steps and switch to payments
    fireEvent.click(screen.getByRole('button', { name: /Keep steps & switch/i }));
    await screen.findByRole('table', { name: 'Current data — court.payments' });
    expect(screen.getByText('No steps yet.')).toBeVisible();

    // Switch back to cases: kept step is restored
    fireEvent.change(picker, { target: { value: 'src-cases' } });
    await screen.findByRole('table', { name: 'Current data — court.cases' });
    expect(screen.getByText('Trim Whitespace', { selector: '.step-name' })).toBeVisible();

    // Now discard steps when switching to payments
    fireEvent.change(picker, { target: { value: 'src-payments' } });
    fireEvent.click(screen.getByRole('button', { name: /Discard steps & switch/i }));
    await screen.findByRole('table', { name: 'Current data — court.payments' });
    fireEvent.change(picker, { target: { value: 'src-cases' } });
    await screen.findByRole('table', { name: 'Current data — court.cases' });
    expect(screen.getByText('No steps yet.')).toBeVisible();
  });

  it('aborts and ignores stale responses when switching target tables during a pending request or after unmount', async () => {
    let resolveStaleCases;
    let casesSignal;
    axios.post.mockImplementation((_url, payload, options) => {
      if (payload.source_id === 'src-cases') {
        casesSignal = options?.signal;
        return new Promise((resolve) => {
          resolveStaleCases = resolve;
        });
      }
      if (payload.source_id === 'src-payments') {
        return Promise.resolve({ data: paymentsBaseline });
      }
      return Promise.reject(new Error('unexpected'));
    });

    const { unmount } = renderMulti();
    expect(screen.getByText('Loading court.cases…')).toBeVisible();

    fireEvent.change(screen.getByRole('combobox', { name: 'Target table' }), {
      target: { value: 'src-payments' },
    });
    expect(casesSignal.aborted).toBe(true);
    await screen.findByRole('table', { name: 'Current data — court.payments' });

    // Even if the stale cases promise settles late, payments table remains intact.
    resolveStaleCases({ data: casesBaseline });
    await waitFor(() => {
      expect(screen.getByRole('table', { name: 'Current data — court.payments' })).toBeVisible();
    });
    expect(screen.queryByRole('columnheader', { name: 'caption' })).not.toBeInTheDocument();

    // Unmount while another request is pending causes clean abort with no state errors.
    let resolveUnmount;
    axios.post.mockImplementationOnce((_url, _payload, options) => new Promise((resolve) => {
      resolveUnmount = { resolve, signal: options?.signal };
    }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Target table' }), {
      target: { value: 'src-cases' },
    });
    unmount();
    expect(resolveUnmount.signal.aborted).toBe(true);
    resolveUnmount.resolve({ data: casesBaseline });
  });

  it('shows inline dependency conflicts, prevents duplicate Apply clicks, and reuses request_id on explicit retry', async () => {
    let resolveApply;
    let applyCalls = 0;
    const onWorkingRefine = jest.fn();

    axios.post.mockImplementation((url, payload) => {
      if (url.endsWith('/refine-preview') && payload.steps.length === 0) {
        return Promise.resolve({ data: paymentsBaseline });
      }
      if (url.endsWith('/refine-working')) {
        applyCalls += 1;
        if (applyCalls === 1) {
          return new Promise((resolve, reject) => {
            resolveApply = { resolve, reject };
          });
        }
        if (applyCalls === 2) {
          return Promise.resolve({
            data: {
              workspace: { ...multiWorkspace, workspace_id: 'ws-court-2', version: 1 },
              source: { source_id: 'src-cases', name: 'court.cases' },
              prepared_source_id: 'src-payments-2',
              analysis_context: { workspace_id: 'ws-court-2', workspace_version: 1 },
              full_data: [{ 'payments.amount': 10 }],
            },
          });
        }
      }
      throw new Error(`Unexpected call: ${url}`);
    });

    renderMulti({ initialTargetSourceId: 'src-payments', onWorkingRefine });
    await screen.findByRole('table', { name: 'Current data — court.payments' });

    fireEvent.click(screen.getByRole('button', { name: /Trim Whitespace/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Add Step' }));

    const applyBtn = screen.getByRole('button', { name: 'Apply to court.payments' });
    fireEvent.click(applyBtn);
    // Duplicate click while pending must not issue a second request.
    fireEvent.click(applyBtn);
    expect(applyCalls).toBe(1);

    const firstApplyPayload = axios.post.mock.calls.find(([url]) => url.endsWith('/refine-working'))[1];
    expect(firstApplyPayload.source_id).toBe('src-payments');
    expect(firstApplyPayload.source_fingerprint).toBe('sha256:payments-fp');

    // Simulate a 409 dependency conflict response naming the affected relationship.
    resolveApply.reject({
      response: {
        data: {
          error: {
            code: 'refine_relationship_conflict',
            message: 'Relationship court.payments -> court.cases (rel-pay-cases): Missing field case_id.',
            relationship_ids: ['rel-pay-cases'],
            dependencies: [
              {
                kind: 'relationship',
                id: 'rel-pay-cases',
                name: 'court.payments -> court.cases (case_id = case_id)',
                code: 'relationship_field_missing',
                message: 'Relationship court.payments -> court.cases (rel-pay-cases): Missing field case_id.',
              },
            ],
          },
        },
      },
    });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/rel-pay-cases/);
    expect(alert).toHaveTextContent(/court\.payments -> court\.cases/);

    // Explicit Retry Apply reuses the exact same request_id and succeeds.
    fireEvent.click(screen.getByRole('button', { name: 'Retry Apply' }));
    await waitFor(() => expect(onWorkingRefine).toHaveBeenCalledTimes(1));
    const retryPayload = axios.post.mock.calls
      .filter(([url]) => url.endsWith('/refine-working'))[1][1];
    expect(retryPayload.request_id).toBe(firstApplyPayload.request_id);
  });

  it('rebinds to the newly prepared lookup table after Apply updates workspace identity', async () => {
    const updatedWorkspace = {
      ...multiWorkspace,
      workspace_id: 'ws-court-2',
      version: 1,
      sources: [
        { source_id: 'src-cases', alias: 'cases', role: 'primary' },
        { source_id: 'src-status', alias: 'case_status', role: 'lookup' },
        { source_id: 'src-payments-2', alias: 'payments', role: 'lookup' },
      ],
    };
    const updatedCapabilities = {
      ...multiCapabilities,
      refine_members: multiCapabilities.refine_members.map((member) =>
        member.source_id === 'src-payments'
          ? { ...member, source_id: 'src-payments-2' }
          : member
      ),
    };
    axios.post.mockImplementation(async (_url, payload) => {
      if (payload.source_id === 'src-payments-2') {
        return {
          data: {
            ...paymentsBaseline,
            workspace_id: 'ws-court-2',
            workspace_version: 1,
            preview: [{ payment_id: 1, case_id: 1, amount: 10, note: 'WIRE' }],
            source_fingerprint: 'sha256:payments-2-fp',
          },
        };
      }
      return { data: paymentsBaseline };
    });

    const { rerender } = renderMulti({ initialTargetSourceId: 'src-payments' });
    await screen.findByRole('table', { name: 'Current data — court.payments' });

    rerender(
      <DataContext.Provider
        value={{
          uploadedData: { source: { name: 'court.cases' } },
          fullData: [{ 'cases.case_id': 1, 'payments.note': 'WIRE' }],
          cleanedData: [{ 'cases.case_id': 1, 'payments.note': 'WIRE' }],
          setCleanedData: jest.fn(),
          setSemanticModel: jest.fn(),
          refreshSemanticModelFromDataset: jest.fn(),
        }}
      >
        <HelpOverlayProvider>
          <DataCleaningForm
            embedded
            visible
            workingDatasetName="Court Model"
            workingWorkspace={updatedWorkspace}
            workspaceCapabilities={updatedCapabilities}
            initialTargetSourceId="src-payments-2"
            onWorkingRefine={jest.fn()}
          />
        </HelpOverlayProvider>
      </DataContext.Provider>
    );

    expect(screen.getByRole('combobox', { name: 'Target table' })).toHaveValue('src-payments-2');
    const updatedTable = within(await screen.findByRole('table', { name: 'Current data — court.payments' }));
    expect(updatedTable.getByRole('cell', { name: 'WIRE' })).toBeVisible();
  });
});
