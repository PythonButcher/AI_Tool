import React from 'react';
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import RelationshipInspector from './RelationshipInspector';

const createDeferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const jsonResponse = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

const sources = [
  { source_id: 'products', alias: 'Products', schema: [{ name: 'sku' }, { name: 'warehouse' }] },
  { source_id: 'stock', alias: 'Stock', schema: [{ name: 'sku' }, { name: 'warehouse' }] },
];

const courtSources = [
  {
    source_id: 'src_payments',
    alias: 'Payments',
    role: 'primary',
    schema: [{ name: 'payment_id' }, { name: 'case_id' }, { name: 'amount' }],
  },
  {
    source_id: 'src_cases',
    alias: 'Cases',
    role: 'lookup',
    schema: [{ name: 'case_id' }, { name: 'case_status_id' }],
  },
  {
    source_id: 'src_case_status',
    alias: 'Case Status',
    role: 'lookup',
    schema: [{ name: 'case_status_id' }, { name: 'status_label' }],
  },
];

const form = {
  left_source_id: 'products',
  right_source_id: 'stock',
  cardinality: 'one_to_one',
  field_pairs: [{ left_field: 'sku', right_field: 'sku' }],
};

const profile = {
  code: 'relationship_key_profile',
  severity: 'info',
  message: 'Join key results',
  evidence: {
    left_row_count: 3,
    left_unique: false,
    left_missing_rows: 1,
    left_repeated_rows: 2,
    left_unmatched_key_count: 0,
    left_issue_sample: [{ row_number: 3, reason: 'missing' }],
    right_row_count: 3,
    right_unique: true,
    right_missing_rows: 0,
    right_repeated_rows: 0,
    right_unmatched_key_count: 1,
  },
};

test('shows key evidence for an unsaved join and clears it when a field changes', async () => {
  const originalFetch = global.fetch;
  const deferredPreview = createDeferred();
  global.fetch = jest.fn().mockImplementation(() => deferredPreview.promise);
  const onSave = jest.fn();
  try {
    render(<RelationshipInspector workspaceId="model" relationship={form} sources={sources} onSave={onSave} />);
    expect(screen.getByText('Checking columns and lookup coverage')).toBeVisible();
    expect(screen.queryByText('Verified by key check')).not.toBeInTheDocument();

    deferredPreview.resolve(jsonResponse({
      diagnostics: [
        {
          code: 'semantic_relationship_execution',
          severity: 'info',
          message: 'Devstream keeps the analysis rows and adds matching values. Missing lookup values are blank.',
          evidence: { retained_unmatched_sides: ['left'], filter_direction: 'both' },
        },
        profile,
      ],
    }));

    expect(await screen.findByText('Join key results')).toBeVisible();
    expect(screen.getByText(/1 missing · 2 rows with repeated keys/)).toBeVisible();
    expect(screen.getByText(/Unique among complete keys/)).toBeVisible();
    const previewBody = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(previewBody).toEqual({
      left_source_id: 'products',
      right_source_id: 'stock',
      field_pairs: form.field_pairs,
      cardinality: 'one_to_one',
      execution_mode: 'semantic',
    });
    expect(previewBody).not.toHaveProperty('join_behavior');
    expect(previewBody).not.toHaveProperty('filter_direction');
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.change(screen.getAllByRole('combobox').find((select) => select.value === 'sku'), {
      target: { value: 'warehouse' },
    });
    expect(screen.queryByText('Join key results')).not.toBeInTheDocument();
  } finally {
    global.fetch = originalFetch;
  }
});

test('shows evidence returned by saved relationship validation', () => {
  render(
    <RelationshipInspector
      workspaceId="model"
      sources={sources}
      relationship={{
        ...form,
        relationship_id: 'saved',
        execution_mode: 'semantic',
        join_behavior: null,
        filter_direction: 'both',
        validation_state: 'valid',
        is_active: true,
        is_confirmed: true,
        version: 2,
        diagnostics: [
          {
            code: 'semantic_relationship_execution',
            severity: 'info',
            message: 'Devstream keeps the analysis rows and adds matching values. Missing lookup values are blank.',
            evidence: { retained_unmatched_sides: ['left'], filter_direction: 'both' },
          },
          profile,
        ],
      }}
    />
  );
  expect(screen.getByText('Join key results')).toBeVisible();
  expect(screen.getByText(/1 missing · 2 rows with repeated keys/)).toBeVisible();
  expect(screen.getByText('Saved behavior')).toBeVisible();
  expect(screen.getByText(/Both directions \(Products ↔ Stock\)/)).toBeVisible();
});

test('explains semantic lookup summary and informational coverage without row-retention or join inputs', async () => {
  const originalFetch = global.fetch;
  const semanticExecDiag = {
    code: 'semantic_relationship_execution',
    severity: 'info',
    message: 'Devstream keeps the analysis rows and adds matching values. Missing lookup values are blank.',
    next_action: 'Confirm the matching columns and cardinality.',
    evidence: {
      retained_unmatched_sides: ['left'],
      filter_direction: 'right_to_left',
    },
  };
  const coverageProfile = {
    code: 'relationship_key_profile',
    severity: 'info',
    message: 'Relationship keys were profiled for uniqueness, nulls, and overlap.',
    evidence: {
      left_row_count: 120,
      right_row_count: 2561,
      left_unique: false,
      right_unique: true,
      left_missing_rows: 0,
      right_missing_rows: 0,
      left_repeated_rows: 40,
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
  };
  const unmatchedDiag = {
    code: 'relationship_unmatched_keys',
    severity: 'info',
    message: 'Some distinct keys do not have a counterpart in the other source.',
    next_action: 'Review unmatched rows before confirmation.',
  };

  global.fetch = jest.fn().mockImplementation((url) => {
    if (url.endsWith('/relationship-key-preview')) {
      return Promise.resolve(jsonResponse({ diagnostics: [semanticExecDiag, coverageProfile, unmatchedDiag] }));
    }
    return Promise.resolve(jsonResponse({
      relationship: {
        relationship_id: 'rel_payments_cases',
        workspace_id: 'ws_court',
        left_source_id: 'src_payments',
        right_source_id: 'src_cases',
        field_pairs: [{ left_field: 'case_id', right_field: 'case_id' }],
        cardinality: 'many_to_one',
        execution_mode: 'semantic',
        join_behavior: null,
        filter_direction: 'right_to_left',
        is_active: true,
        is_confirmed: true,
        is_suggested: true,
        validation_state: 'valid',
        version: 1,
        diagnostics: [semanticExecDiag, coverageProfile, unmatchedDiag],
      },
    }, 201));
  });

  const onSave = jest.fn();
  try {
    render(
      <RelationshipInspector
        workspaceId="ws_court"
        sources={courtSources}
        relationship={{
          _draftId: 'cand_payments_cases',
          left_source_id: 'src_payments',
          right_source_id: 'src_cases',
          field_pairs: [{ left_field: 'case_id', right_field: 'case_id' }],
          cardinality: 'many_to_one',
          execution_mode: 'semantic',
          filter_direction: 'right_to_left',
          is_suggested: true,
          is_confirmed: false,
          is_active: false,
          evidence: { kind: 'postgres_foreign_key', constraint_name: 'fk_payments_case_id' },
        }}
        onSave={onSave}
      />
    );

    expect(screen.queryByRole('radiogroup', { name: 'Row retention' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Join Behavior')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Filter Direction')).not.toBeInTheDocument();

    const summaryRegion = await screen.findByLabelText('Lookup behavior summary');
    await waitFor(() => {
      expect(within(summaryRegion).getByText('Verified by key check')).toBeVisible();
    });
    expect(within(summaryRegion).getByText('Keep every Payments row and add Cases details where available.')).toBeVisible();
    expect(within(summaryRegion).getByText(/Analyzed Payments rows remain/i)).toBeVisible();
    expect(within(summaryRegion).getByText(/Missing Cases lookup values appear blank/i)).toBeVisible();
    expect(within(summaryRegion).getByText('Cases filters Payments')).toBeVisible();

    const coverageRegion = await screen.findByLabelText('Row coverage');
    expect(within(coverageRegion).getByText('Every Payments case_id matches Cases.')).toBeVisible();
    expect(
      within(coverageRegion).getByText('2,481 Cases rows without a match in Payments do not enter the analysis.')
    ).toBeVisible();
    expect(within(coverageRegion).getByText(/2481 unmatched distinct keys/)).toBeVisible();
    expect(screen.queryByText('Blocking issues')).not.toBeInTheDocument();

    const activateBtn = screen.getByRole('button', { name: 'Save and activate' });
    expect(activateBtn).toBeEnabled();
    fireEvent.click(activateBtn);

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const saveCalls = global.fetch.mock.calls.filter(([url]) => url.endsWith('/relationships'));
    expect(saveCalls).toHaveLength(1);
    const savePayload = JSON.parse(saveCalls[0][1].body);
    expect(savePayload).toEqual({
      left_source_id: 'src_payments',
      right_source_id: 'src_cases',
      field_pairs: [{ left_field: 'case_id', right_field: 'case_id' }],
      cardinality: 'many_to_one',
      execution_mode: 'semantic',
      is_active: true,
      is_confirmed: true,
      is_suggested: true,
    });
    expect(savePayload).not.toHaveProperty('join_behavior');
    expect(savePayload).not.toHaveProperty('filter_direction');
  } finally {
    global.fetch = originalFetch;
  }
});

test('confirms reversed Case Status and Cases with valid reversed cardinality and preserved field pair', async () => {
  const originalFetch = global.fetch;
  global.fetch = jest.fn().mockImplementation((url, options = {}) => {
    if (url.endsWith('/relationship-key-preview')) {
      const body = JSON.parse(options.body);
      expect(body.execution_mode).toBe('semantic');
      expect(body).not.toHaveProperty('join_behavior');
      expect(body).not.toHaveProperty('filter_direction');

      if (body.left_source_id === 'src_case_status') {
        return Promise.resolve(jsonResponse({
          diagnostics: [
            {
              code: 'semantic_relationship_execution',
              severity: 'info',
              message: 'Devstream keeps the analysis rows and adds matching values. Missing lookup values are blank.',
              evidence: {
                retained_unmatched_sides: ['right'],
                filter_direction: 'left_to_right',
              },
            },
            {
              code: 'relationship_key_profile',
              severity: 'info',
              message: 'Profiled reversed status link',
              evidence: {
                left_row_count: 4,
                right_row_count: 2561,
                left_unique: true,
                right_unique: false,
                left_missing_rows: 0,
                right_missing_rows: 0,
                left_repeated_rows: 0,
                right_repeated_rows: 2561,
                left_unmatched_key_count: 0,
                right_unmatched_key_count: 0,
                left_without_match_rows: 0,
                right_without_match_rows: 0,
                retained_unmatched_sides: ['right'],
                observed_cardinality: 'one_to_many',
                recommended_order: 'swap',
                recommended_cardinality: 'many_to_one',
              },
            },
          ],
        }));
      }
      return Promise.resolve(jsonResponse({
        diagnostics: [
          {
            code: 'semantic_relationship_execution',
            severity: 'info',
            message: 'Devstream keeps the analysis rows and adds matching values. Missing lookup values are blank.',
            evidence: {
              retained_unmatched_sides: ['left'],
              filter_direction: 'right_to_left',
            },
          },
          {
            code: 'relationship_key_profile',
            severity: 'info',
            message: 'Profiled cases to status link',
            evidence: {
              left_row_count: 2561,
              right_row_count: 4,
              left_unique: false,
              right_unique: true,
              left_missing_rows: 0,
              right_missing_rows: 0,
              left_repeated_rows: 2561,
              right_repeated_rows: 0,
              left_unmatched_key_count: 0,
              right_unmatched_key_count: 0,
              left_without_match_rows: 0,
              right_without_match_rows: 0,
              retained_unmatched_sides: ['left'],
              observed_cardinality: 'many_to_one',
              recommended_order: 'as_selected',
              recommended_cardinality: 'many_to_one',
            },
          },
        ],
      }));
    }
    if (url.endsWith('/relationships/rel_status') && options.method === 'PATCH') {
      const body = JSON.parse(options.body);
      return Promise.resolve(jsonResponse({
        relationship: {
          relationship_id: 'rel_status',
          workspace_id: 'ws_court',
          ...body,
          join_behavior: null,
          filter_direction: body.cardinality === 'one_to_many' ? 'left_to_right' : 'right_to_left',
          version: 3,
          validation_state: 'valid',
          diagnostics: [
            {
              code: 'semantic_relationship_execution',
              severity: 'info',
              message: 'Devstream keeps the analysis rows and adds matching values. Missing lookup values are blank.',
              evidence: {
                retained_unmatched_sides: ['right'],
                filter_direction: 'left_to_right',
              },
            },
          ],
        },
      }));
    }
    return Promise.resolve(jsonResponse({}));
  });

  const onSave = jest.fn();
  try {
    render(
      <RelationshipInspector
        workspaceId="ws_court"
        sources={courtSources}
        relationship={{
          relationship_id: 'rel_status',
          workspace_id: 'ws_court',
          left_source_id: 'src_cases',
          right_source_id: 'src_case_status',
          field_pairs: [{ left_field: 'case_status_id', right_field: 'case_status_id' }],
          cardinality: 'many_to_one',
          execution_mode: 'semantic',
          join_behavior: null,
          filter_direction: 'right_to_left',
          is_active: false,
          is_confirmed: false,
          validation_state: 'unvalidated',
          version: 2,
          diagnostics: [],
        }}
        onSave={onSave}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Swap source order' }));

    expect(screen.getByLabelText('Left field 1')).toHaveValue('case_status_id');
    expect(screen.getByLabelText('Right field 1')).toHaveValue('case_status_id');
    expect(screen.getByLabelText('Cardinality')).toHaveValue('one_to_many');
    expect(screen.getByText(/Workspace analysis grain is unchanged/i)).toBeVisible();

    const summaryRegion = screen.getByLabelText('Lookup behavior summary');
    await waitFor(() => {
      expect(within(summaryRegion).getByText(/Analyzed Cases rows remain/i)).toBeVisible();
    });
    expect(within(summaryRegion).getByText('Case Status filters Cases')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Save and activate' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const patchCall = global.fetch.mock.calls.find(
      ([url, opts]) => url.endsWith('/relationships/rel_status') && opts.method === 'PATCH'
    );
    expect(patchCall).toBeTruthy();
    const patchBody = JSON.parse(patchCall[1].body);
    expect(patchBody).toEqual({
      version: 2,
      left_source_id: 'src_case_status',
      right_source_id: 'src_cases',
      field_pairs: [{ left_field: 'case_status_id', right_field: 'case_status_id' }],
      cardinality: 'one_to_many',
      execution_mode: 'semantic',
      is_active: true,
      is_confirmed: true,
    });
    expect(patchBody).not.toHaveProperty('join_behavior');
    expect(patchBody).not.toHaveProperty('filter_direction');
  } finally {
    global.fetch = originalFetch;
  }
});

test('preserves legacy merge behavior as read-only and only sends inverted fields on endpoint swap', async () => {
  const originalFetch = global.fetch;
  global.fetch = jest.fn().mockImplementation((url, options = {}) => {
    if (url.endsWith('/relationship-key-preview')) {
      return Promise.resolve(jsonResponse({ diagnostics: [profile] }));
    }
    if (url.endsWith('/relationships/rel_legacy') && options.method === 'PATCH') {
      const body = JSON.parse(options.body);
      return Promise.resolve(jsonResponse({
        relationship: {
          relationship_id: 'rel_legacy',
          workspace_id: 'ws_court',
          left_source_id: body.left_source_id,
          right_source_id: body.right_source_id,
          field_pairs: body.field_pairs,
          cardinality: body.cardinality,
          execution_mode: 'legacy_merge',
          join_behavior: body.join_behavior || 'left',
          filter_direction: body.filter_direction || 'left_to_right',
          is_active: false,
          is_confirmed: false,
          validation_state: 'unvalidated',
          version: (body.version || 1) + 1,
          diagnostics: [],
        },
      }));
    }
    return Promise.resolve(jsonResponse({}));
  });

  const onSave = jest.fn();
  try {
    render(
      <RelationshipInspector
        workspaceId="ws_court"
        sources={courtSources}
        relationship={{
          relationship_id: 'rel_legacy',
          workspace_id: 'ws_court',
          left_source_id: 'src_payments',
          right_source_id: 'src_cases',
          field_pairs: [{ left_field: 'case_id', right_field: 'case_id' }],
          cardinality: 'many_to_one',
          execution_mode: 'legacy_merge',
          join_behavior: 'left',
          filter_direction: 'left_to_right',
          is_active: true,
          is_confirmed: true,
          validation_state: 'valid',
          version: 4,
          diagnostics: [],
        }}
        onSave={onSave}
      />
    );

    const legacySection = screen.getByLabelText('Legacy merge semantics');
    expect(within(legacySection).getByText('Read-only')).toBeVisible();
    expect(within(legacySection).getByText(/Left join \(keeps all Payments rows\)/i)).toBeVisible();
    expect(within(legacySection).getByText('Payments filters Cases')).toBeVisible();
    expect(screen.queryByLabelText('Join Behavior')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Filter Direction')).not.toBeInTheDocument();

    await waitFor(() => {
      const previewCall = global.fetch.mock.calls.find(([url]) => url.endsWith('/relationship-key-preview'));
      expect(previewCall).toBeTruthy();
      expect(JSON.parse(previewCall[1].body)).toEqual({
        left_source_id: 'src_payments',
        right_source_id: 'src_cases',
        field_pairs: [{ left_field: 'case_id', right_field: 'case_id' }],
        cardinality: 'many_to_one',
        execution_mode: 'legacy_merge',
        join_behavior: 'left',
        filter_direction: 'left_to_right',
        relationship_id: 'rel_legacy',
      });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save inactive' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    const firstPatch = global.fetch.mock.calls.filter(
      ([url, opts]) => url.endsWith('/relationships/rel_legacy') && opts.method === 'PATCH'
    )[0];
    const firstPatchBody = JSON.parse(firstPatch[1].body);
    expect(firstPatchBody).toEqual({
      version: 4,
      left_source_id: 'src_payments',
      right_source_id: 'src_cases',
      field_pairs: [{ left_field: 'case_id', right_field: 'case_id' }],
      cardinality: 'many_to_one',
      execution_mode: 'legacy_merge',
    });
    expect(firstPatchBody).not.toHaveProperty('join_behavior');
    expect(firstPatchBody).not.toHaveProperty('filter_direction');

    fireEvent.click(screen.getByRole('button', { name: 'Swap source order' }));
    expect(within(legacySection).getByText(/Right join \(keeps all Payments rows\)/i)).toBeVisible();
    expect(within(legacySection).getByText('Payments filters Cases')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Save inactive' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));

    const secondPatch = global.fetch.mock.calls.filter(
      ([url, opts]) => url.endsWith('/relationships/rel_legacy') && opts.method === 'PATCH'
    )[1];
    expect(JSON.parse(secondPatch[1].body)).toEqual({
      version: 5,
      left_source_id: 'src_cases',
      right_source_id: 'src_payments',
      field_pairs: [{ left_field: 'case_id', right_field: 'case_id' }],
      cardinality: 'one_to_many',
      execution_mode: 'legacy_merge',
      join_behavior: 'right',
      filter_direction: 'right_to_left',
    });
  } finally {
    global.fetch = originalFetch;
  }
});

test('preserves key checks and lifecycle actions', async () => {
  const originalFetch = global.fetch;
  global.fetch = jest.fn().mockImplementation((url, options = {}) => {
    if (url.endsWith('/relationship-key-preview')) {
      return Promise.resolve(jsonResponse({ diagnostics: [profile] }));
    }
    if (url.endsWith('/validate')) {
      return Promise.resolve(jsonResponse({
        relationship: {
          relationship_id: 'rel_comp',
          workspace_id: 'model',
          left_source_id: 'products',
          right_source_id: 'stock',
          field_pairs: [
            { left_field: 'sku', right_field: 'sku' },
            { left_field: 'warehouse', right_field: 'warehouse' },
          ],
          cardinality: 'one_to_many',
          execution_mode: 'semantic',
          join_behavior: null,
          filter_direction: 'left_to_right',
          is_active: true,
          is_confirmed: true,
          validation_state: 'valid',
          version: 4,
          diagnostics: [profile],
        },
      }));
    }
    if (url.endsWith('/relationships/rel_comp') && options.method === 'PATCH') {
      const body = JSON.parse(options.body);
      return Promise.resolve(jsonResponse({
        relationship: {
          relationship_id: 'rel_comp',
          workspace_id: 'model',
          left_source_id: body.left_source_id || 'products',
          right_source_id: body.right_source_id || 'stock',
          field_pairs: body.field_pairs || [{ left_field: 'sku', right_field: 'sku' }],
          cardinality: body.cardinality || 'one_to_many',
          execution_mode: 'semantic',
          join_behavior: null,
          filter_direction: 'right_to_left',
          is_active: body.is_active ?? true,
          is_confirmed: true,
          validation_state: 'unvalidated',
          version: 5,
          diagnostics: [],
        },
      }));
    }
    return Promise.resolve(jsonResponse({}));
  });

  const onSave = jest.fn();
  try {
    render(
      <RelationshipInspector
        workspaceId="model"
        sources={sources}
        relationship={{
          relationship_id: 'rel_comp',
          workspace_id: 'model',
          left_source_id: 'products',
          right_source_id: 'stock',
          field_pairs: [{ left_field: 'sku', right_field: 'sku' }],
          cardinality: 'one_to_many',
          execution_mode: 'semantic',
          join_behavior: null,
          filter_direction: 'left_to_right',
          is_active: true,
          is_confirmed: true,
          validation_state: 'valid',
          version: 3,
          diagnostics: [],
        }}
        onSave={onSave}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '+ Add Field Pair' }));
    fireEvent.change(screen.getByLabelText('Left field 2'), { target: { value: 'warehouse' } });
    fireEvent.change(screen.getByLabelText('Right field 2'), { target: { value: 'warehouse' } });

    fireEvent.click(screen.getByRole('button', { name: 'Check keys' }));
    expect(await screen.findByText('Join key results')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Swap source order' }));
    expect(screen.getByLabelText('Cardinality')).toHaveValue('many_to_one');

    fireEvent.click(screen.getByRole('button', { name: 'Save inactive' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    const patchCall = global.fetch.mock.calls.find(
      ([url, opts]) => url.endsWith('/relationships/rel_comp') && opts.method === 'PATCH'
    );
    const patchBody = JSON.parse(patchCall[1].body);
    expect(patchBody).toEqual({
      version: 3,
      left_source_id: 'stock',
      right_source_id: 'products',
      field_pairs: [
        { left_field: 'sku', right_field: 'sku' },
        { left_field: 'warehouse', right_field: 'warehouse' },
      ],
      cardinality: 'many_to_one',
      execution_mode: 'semantic',
    });
    expect(patchBody).not.toHaveProperty('join_behavior');
    expect(patchBody).not.toHaveProperty('filter_direction');

    expect(screen.getByRole('button', { name: 'Check keys' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Validate' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Deactivate' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeVisible();
  } finally {
    global.fetch = originalFetch;
  }
});
test('late activation cannot reopen a dismissed editor', async () => {
  const originalFetch = global.fetch;
  const deferredSave = createDeferred();
  global.fetch = jest.fn().mockImplementation((url) => {
    if (url.endsWith('/relationship-key-preview')) {
      return Promise.resolve(jsonResponse({ diagnostics: [profile] }));
    }
    return deferredSave.promise;
  });

  const onSave = jest.fn();
  const onCancel = jest.fn();
  try {
    render(
      <RelationshipInspector
        workspaceId="ws_court"
        sources={courtSources}
        relationship={{
          _draftId: 'draft_late',
          left_source_id: 'src_payments',
          right_source_id: 'src_cases',
          field_pairs: [{ left_field: 'case_id', right_field: 'case_id' }],
          cardinality: 'many_to_one',
          join_behavior: 'left',
          filter_direction: 'left_to_right',
        }}
        onSave={onSave}
        onCancel={onCancel}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Save and activate' }));
    expect(await screen.findByText('Saving and activating relationship…')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onCancel).toHaveBeenCalledTimes(1);

    deferredSave.resolve(jsonResponse({
      relationship: {
        relationship_id: 'rel_late',
        workspace_id: 'ws_court',
        is_active: true,
        is_confirmed: true,
        validation_state: 'valid',
        version: 1,
        diagnostics: [],
      },
    }, 201));

    await Promise.resolve();
    await Promise.resolve();
    expect(onSave).not.toHaveBeenCalled();
  } finally {
    global.fetch = originalFetch;
  }
});
test('ignores preview for superseded keys', async () => {
  const originalFetch = global.fetch;
  const deferredFirst = createDeferred();
  const deferredSecond = createDeferred();
  let previewCount = 0;

  global.fetch = jest.fn().mockImplementation((url) => {
    if (url.endsWith('/relationship-key-preview')) {
      previewCount += 1;
      return previewCount === 1 ? deferredFirst.promise : deferredSecond.promise;
    }
    return Promise.resolve(jsonResponse({}));
  });

  try {
    render(
      <RelationshipInspector
        workspaceId="model"
        sources={sources}
        relationship={form}
        onSave={jest.fn()}
      />
    );

    fireEvent.change(screen.getByLabelText('Left field 1'), { target: { value: 'warehouse' } });

    deferredSecond.resolve(jsonResponse({
      diagnostics: [
        {
          code: 'relationship_key_profile',
          severity: 'info',
          message: 'Warehouse preview result',
          evidence: {
            left_row_count: 10,
            right_row_count: 10,
            left_unique: true,
            right_unique: true,
            left_missing_rows: 0,
            right_missing_rows: 0,
            left_repeated_rows: 0,
            right_repeated_rows: 0,
            left_unmatched_key_count: 0,
            right_unmatched_key_count: 0,
          },
        },
      ],
    }));

    expect(await screen.findByText('Warehouse preview result')).toBeVisible();

    deferredFirst.resolve(jsonResponse({
      diagnostics: [
        {
          code: 'relationship_key_profile',
          severity: 'info',
          message: 'Stale sku preview result',
          evidence: {
            left_row_count: 3,
            right_row_count: 3,
            left_unique: false,
            right_unique: true,
            left_missing_rows: 0,
            right_missing_rows: 0,
            left_repeated_rows: 2,
            right_repeated_rows: 0,
            left_unmatched_key_count: 0,
            right_unmatched_key_count: 0,
          },
        },
      ],
    }));

    await Promise.resolve();
    await Promise.resolve();

    expect(screen.getByText('Warehouse preview result')).toBeVisible();
    expect(screen.queryByText('Stale sku preview result')).not.toBeInTheDocument();
  } finally {
    global.fetch = originalFetch;
  }
});
test('retains rejected relationship and diagnostics', async () => {
  const originalFetch = global.fetch;
  global.fetch = jest.fn().mockImplementation((url) => {
    if (url.endsWith('/relationship-key-preview')) {
      return Promise.resolve(jsonResponse({ diagnostics: [profile] }));
    }
    return Promise.resolve(jsonResponse({
      error: {
        code: 'relationship_not_activatable',
        message: 'Only a freshly valid relationship can become active.',
        diagnostics: [
          {
            code: 'declared_cardinality_mismatch',
            severity: 'error',
            message: 'Observed key uniqueness does not support the declared cardinality.',
            next_action: 'Correct the cardinality or clean duplicate keys before confirmation.',
          },
        ],
      },
    }, 422));
  });

  const onSave = jest.fn();
  try {
    render(
      <RelationshipInspector
        workspaceId="ws_court"
        sources={courtSources}
        relationship={{
          _draftId: 'draft_422',
          left_source_id: 'src_payments',
          right_source_id: 'src_cases',
          field_pairs: [{ left_field: 'case_id', right_field: 'case_id' }],
          cardinality: 'one_to_one',
          join_behavior: 'left',
          filter_direction: 'left_to_right',
        }}
        onSave={onSave}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Save and activate' }));

    expect(await screen.findByText('Only a freshly valid relationship can become active.')).toBeVisible();
    expect(screen.getByText('Blocking issues')).toBeVisible();
    expect(screen.getByText('Observed key uniqueness does not support the declared cardinality.')).toBeVisible();

    expect(screen.getByLabelText('First source')).toHaveValue('src_payments');
    expect(screen.getByLabelText('Second source')).toHaveValue('src_cases');
    expect(screen.getByLabelText('Left field 1')).toHaveValue('case_id');
    expect(screen.getByLabelText('Cardinality')).toHaveValue('one_to_one');
    expect(onSave).not.toHaveBeenCalled();

    const postCalls = global.fetch.mock.calls.filter(([url]) => url.endsWith('/relationships'));
    expect(postCalls).toHaveLength(1);
  } finally {
    global.fetch = originalFetch;
  }
});
test('refreshes the version without losing edits or duplicating a save', async () => {
  const originalFetch = global.fetch;
  global.fetch = jest.fn().mockImplementation((url, options = {}) => {
    if (url.endsWith('/relationship-key-preview')) {
      return Promise.resolve(jsonResponse({ diagnostics: [profile] }));
    }
    if (url.endsWith('/relationships/rel_conflict') && options.method === 'PATCH') {
      return Promise.resolve(jsonResponse({
        error: {
          code: 'relationship_version_conflict',
          message: "Relationship 'rel_conflict' changed after version 2.",
        },
      }, 409));
    }
    return Promise.resolve(jsonResponse({}));
  });

  const onRefresh = jest.fn().mockResolvedValue({
    relationship_id: 'rel_conflict',
    workspace_id: 'ws_court',
    left_source_id: 'src_case_status',
    right_source_id: 'src_cases',
    field_pairs: [{ left_field: 'case_status_id', right_field: 'case_status_id' }],
    cardinality: 'one_to_one',
    join_behavior: 'left',
    filter_direction: 'left_to_right',
    version: 5,
    validation_state: 'invalid',
    diagnostics: [],
  });
  const onSave = jest.fn();

  try {
    render(
      <RelationshipInspector
        workspaceId="ws_court"
        sources={courtSources}
        relationship={{
          relationship_id: 'rel_conflict',
          workspace_id: 'ws_court',
          left_source_id: 'src_case_status',
          right_source_id: 'src_cases',
          field_pairs: [{ left_field: 'case_status_id', right_field: 'case_status_id' }],
          cardinality: 'one_to_one',
          join_behavior: 'left',
          filter_direction: 'left_to_right',
          is_active: false,
          is_confirmed: false,
          validation_state: 'invalid',
          version: 2,
          diagnostics: [],
        }}
        onSave={onSave}
        onRefresh={onRefresh}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Swap source order' }));
    fireEvent.change(screen.getByLabelText('Cardinality'), { target: { value: 'many_to_one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save and activate' }));

    expect(await screen.findByText(/Refreshed to version 5 while keeping your edits/i)).toBeVisible();
    expect(onRefresh).toHaveBeenCalledWith('rel_conflict');
    expect(onSave).not.toHaveBeenCalled();

    expect(screen.getByLabelText('Cardinality')).toHaveValue('many_to_one');
    expect(screen.getByText('5')).toBeVisible();

    const patchCalls = global.fetch.mock.calls.filter(
      ([url, opts]) => url.endsWith('/relationships/rel_conflict') && opts.method === 'PATCH'
    );
    expect(patchCalls).toHaveLength(1);
  } finally {
    global.fetch = originalFetch;
  }
});
test('ignores responses across workspace changes', async () => {
  const originalFetch = global.fetch;
  const deferredWs1Preview = createDeferred();
  const deferredWs1Save = createDeferred();

  global.fetch = jest.fn().mockImplementation((url) => {
    if (url.includes('/ws_one/relationship-key-preview')) {
      return deferredWs1Preview.promise;
    }
    if (url.includes('/ws_one/relationships')) {
      return deferredWs1Save.promise;
    }
    if (url.includes('/ws_two/relationship-key-preview')) {
      return Promise.resolve(jsonResponse({
        diagnostics: [
          {
            code: 'relationship_key_profile',
            severity: 'info',
            message: 'Workspace two preview',
            evidence: {
              left_row_count: 5,
              right_row_count: 5,
              left_unique: true,
              right_unique: true,
              left_missing_rows: 0,
              right_missing_rows: 0,
              left_repeated_rows: 0,
              right_repeated_rows: 0,
              left_unmatched_key_count: 0,
              right_unmatched_key_count: 0,
            },
          },
        ],
      }));
    }
    return Promise.resolve(jsonResponse({}));
  });

  const onSave = jest.fn();
  try {
    const { rerender } = render(
      <RelationshipInspector
        workspaceId="ws_one"
        sources={courtSources}
        relationship={{
          _draftId: 'draft_ws_one',
          left_source_id: 'src_payments',
          right_source_id: 'src_cases',
          field_pairs: [{ left_field: 'case_id', right_field: 'case_id' }],
          cardinality: 'many_to_one',
          join_behavior: 'left',
          filter_direction: 'left_to_right',
        }}
        onSave={onSave}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Save and activate' }));

    rerender(
      <RelationshipInspector
        workspaceId="ws_two"
        sources={sources}
        relationship={{
          _draftId: 'draft_ws_two',
          left_source_id: 'products',
          right_source_id: 'stock',
          field_pairs: [{ left_field: 'sku', right_field: 'sku' }],
          cardinality: 'one_to_one',
          join_behavior: 'inner',
          filter_direction: 'none',
        }}
        onSave={onSave}
      />
    );

    expect(await screen.findByText('Workspace two preview')).toBeVisible();

    deferredWs1Preview.resolve(jsonResponse({
      diagnostics: [
        {
          code: 'relationship_key_profile',
          severity: 'info',
          message: 'Workspace one late preview',
          evidence: {
            left_row_count: 1,
            right_row_count: 1,
            left_unique: true,
            right_unique: true,
            left_missing_rows: 0,
            right_missing_rows: 0,
            left_repeated_rows: 0,
            right_repeated_rows: 0,
            left_unmatched_key_count: 0,
            right_unmatched_key_count: 0,
          },
        },
      ],
    }));
    deferredWs1Save.resolve(jsonResponse({
      relationship: {
        relationship_id: 'rel_ws_one',
        workspace_id: 'ws_one',
        is_active: true,
        is_confirmed: true,
        validation_state: 'valid',
        version: 1,
        diagnostics: [],
      },
    }, 201));

    await Promise.resolve();
    await Promise.resolve();

    expect(screen.getByText('Workspace two preview')).toBeVisible();
    expect(screen.queryByText('Workspace one late preview')).not.toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  } finally {
    global.fetch = originalFetch;
  }
});
test('prevents concurrent mutations while pending and reconciles uncertain outcomes via refresh', async () => {
  const originalFetch = global.fetch;
  const deferredSave = createDeferred();

  global.fetch = jest.fn().mockImplementation((url) => {
    if (url.endsWith('/relationship-key-preview')) {
      return Promise.resolve(jsonResponse({ diagnostics: [profile] }));
    }
    return deferredSave.promise;
  });

  const reconciledRel = {
    relationship_id: 'rel_reconciled',
    workspace_id: 'ws_court',
    left_source_id: 'src_payments',
    right_source_id: 'src_cases',
    field_pairs: [{ left_field: 'case_id', right_field: 'case_id' }],
    cardinality: 'many_to_one',
    execution_mode: 'semantic',
    join_behavior: null,
    filter_direction: 'right_to_left',
    is_active: true,
    is_confirmed: true,
    validation_state: 'valid',
    version: 1,
    diagnostics: [],
  };
  const onRefresh = jest.fn().mockResolvedValue([reconciledRel]);
  const onSave = jest.fn();

  try {
    render(
      <RelationshipInspector
        workspaceId="ws_court"
        sources={courtSources}
        relationship={{
          _draftId: 'draft_uncertain',
          left_source_id: 'src_payments',
          right_source_id: 'src_cases',
          field_pairs: [{ left_field: 'case_id', right_field: 'case_id' }],
          cardinality: 'many_to_one',
          join_behavior: 'left',
          filter_direction: 'left_to_right',
        }}
        onSave={onSave}
        onRefresh={onRefresh}
      />
    );

    const activateBtn = screen.getByRole('button', { name: 'Save and activate' });
    fireEvent.click(activateBtn);
    fireEvent.click(activateBtn);

    const postCalls = global.fetch.mock.calls.filter(([url]) => url.endsWith('/relationships'));
    expect(postCalls).toHaveLength(1);

    deferredSave.resolve({
      ok: true,
      status: 201,
      json: () => Promise.reject(new SyntaxError('Unexpected token')),
    });

    const reconcileBtn = await screen.findByRole('button', { name: 'Refresh & reconcile' });
    fireEvent.click(reconcileBtn);

    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(reconciledRel));
    expect(global.fetch.mock.calls.filter(([url]) => url.endsWith('/relationships'))).toHaveLength(1);
  } finally {
    global.fetch = originalFetch;
  }
});

test('auto-detects reversed manual cardinality and activates without choosing a join type', async () => {
  const originalFetch = global.fetch;
  global.fetch = jest.fn().mockImplementation((url, options = {}) => {
    if (url.endsWith('/relationship-key-preview')) {
      const body = JSON.parse(options.body);
      expect(body).not.toHaveProperty('join_behavior');
      return Promise.resolve(jsonResponse({
        diagnostics: [
          {
            code: 'semantic_relationship_execution',
            severity: 'info',
            message: 'Keep every Cases row and add Case Status details where available.',
            evidence: {
              retained_unmatched_sides: ['right'],
              filter_direction: 'left_to_right',
            },
          },
          {
            code: 'relationship_key_profile',
            severity: 'info',
            message: 'Profiled reversed status link',
            evidence: {
              left_row_count: 3,
              right_row_count: 10,
              left_unique: true,
              right_unique: false,
              left_missing_rows: 0,
              right_missing_rows: 1,
              left_repeated_rows: 0,
              right_repeated_rows: 9,
              left_unmatched_key_count: 1,
              right_unmatched_key_count: 0,
              left_without_match_rows: 1,
              right_without_match_rows: 0,
              retained_unmatched_sides: ['right'],
              observed_cardinality: 'one_to_many',
              recommended_order: 'swap',
              recommended_cardinality: 'many_to_one',
            },
          },
        ],
      }));
    }
    if (url.endsWith('/relationships') && options.method === 'POST') {
      const body = JSON.parse(options.body);
      return Promise.resolve(jsonResponse({
        relationship: {
          relationship_id: 'rel_auto_reversed',
          workspace_id: 'ws_court',
          ...body,
          cardinality: body.cardinality || 'one_to_many',
          join_behavior: null,
          filter_direction: 'left_to_right',
          validation_state: 'valid',
          version: 1,
          diagnostics: [],
        },
      }, 201));
    }
    return Promise.resolve(jsonResponse({}));
  });

  const onSave = jest.fn();
  try {
    render(
      <RelationshipInspector
        workspaceId="ws_court"
        sources={courtSources}
        relationship={{
          _draftId: 'manual_reversed',
          left_source_id: '',
          right_source_id: '',
          field_pairs: [{ left_field: '', right_field: '' }],
          cardinality: 'many_to_one',
          execution_mode: 'semantic',
          autoDetectCardinality: true,
        }}
        onSave={onSave}
      />
    );

    expect(screen.queryByLabelText('Join Behavior')).not.toBeInTheDocument();
    expect(screen.queryByText(/Which rows to keep/i)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('First source'), { target: { value: 'src_case_status' } });
    fireEvent.change(screen.getByLabelText('Second source'), { target: { value: 'src_cases' } });
    fireEvent.change(screen.getByLabelText('Left field 1'), { target: { value: 'case_status_id' } });
    fireEvent.change(screen.getByLabelText('Right field 1'), { target: { value: 'case_status_id' } });

    await waitFor(() => {
      expect(screen.getByLabelText('Cardinality')).toHaveValue('one_to_many');
    });
    expect(screen.getByText('Keep every Cases row and add Case Status details where available.')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Save and activate' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    const postCall = global.fetch.mock.calls.find(([url, opts]) => url.endsWith('/relationships') && opts.method === 'POST');
    const body = JSON.parse(postCall[1].body);
    expect(body).toEqual({
      left_source_id: 'src_case_status',
      right_source_id: 'src_cases',
      field_pairs: [{ left_field: 'case_status_id', right_field: 'case_status_id' }],
      cardinality: 'one_to_many',
      execution_mode: 'semantic',
      is_active: true,
      is_confirmed: true,
    });
    expect(body).not.toHaveProperty('join_behavior');
  } finally {
    global.fetch = originalFetch;
  }
});
