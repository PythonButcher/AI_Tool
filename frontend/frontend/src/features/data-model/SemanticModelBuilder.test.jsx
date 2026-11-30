import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import axios from 'axios';
import SemanticModelBuilder from './SemanticModelBuilder';
import CanvasContainer from '../../components/layout/CanvasContainer';
import { DataContext } from '../../context/DataContext';
import { WindowProvider } from '../../context/WindowContext';
import { WarehouseProvider } from '../../context/WarehouseContext';

jest.mock('axios', () => ({ get: jest.fn(), post: jest.fn(), delete: jest.fn() }));
jest.mock('../whiteboard/WhiteBoard', () => () => null);
jest.mock('@xyflow/react', () => ({
  ReactFlow: ({ children }) => <div data-testid="react-flow">{children}</div>,
  Controls: () => <div />,
  Background: () => <div />,
  Handle: () => <div />,
  MarkerType: { ArrowClosed: 'arrowclosed' },
  Position: { Left: 'left', Right: 'right' },
  ConnectionMode: { Loose: 'loose' },
  useNodesState: (initial) => [initial, jest.fn(), jest.fn()],
  useEdgesState: (initial) => [initial, jest.fn(), jest.fn()],
}));

const FIELD_LINE = 'field_67458bfdbffc6066cdbca56b0af48189';
const FIELD_REGION = 'field_5a6ec752192eeb6840439cdc805562d7';
const FIELD_SALES = 'field_c5f15f4afebb6fea090c24e4c512e819';
const FIELD_COST = 'field_e47903cfc8991562b807e71d09b39f7a';

const DEPENDENCY_V1 = {
  source_id: 'legacy-orders',
  fingerprint: 'sha256:0a2ef34f6fe38864e92a4c1a21b6f5597c6a4ec9cd92be2ef8666b245887be4c',
  schema_version: 1,
};

const DEPENDENCY_V2 = {
  source_id: 'legacy-orders',
  fingerprint: 'sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
  schema_version: 2,
};

const BASE_COLLECTION = {
  dataset: {
    dataset_id: 'legacy-orders',
    dataset_revision: null,
    name: 'Imported orders',
    kind: 'legacy',
    dependencies: [DEPENDENCY_V1],
  },
  capabilities: {
    mode: 'single_source',
    can_author: true,
    metric_kinds: ['column_aggregation', 'derived_formula', 'count_rows'],
    aggregations: ['sum', 'mean', 'min', 'max', 'count', 'nunique'],
  },
  fields: [
    { field_id: FIELD_LINE, name: 'line_id', position: 0, data_type: 'int64', nullable: false },
    { field_id: FIELD_REGION, name: 'region', position: 1, data_type: 'object', nullable: false },
    { field_id: FIELD_SALES, name: 'sales', position: 2, data_type: 'int64', nullable: false },
    { field_id: FIELD_COST, name: 'cost', position: 3, data_type: 'int64', nullable: false },
  ],
  suggestions: {
    sample_rows: 2,
    key_field_ids: [FIELD_LINE],
    dimensions: [
      { field_id: FIELD_LINE, name: 'line_id' },
      { field_id: FIELD_REGION, name: 'region' },
    ],
    metrics: [
      { metric_id: `metric_${FIELD_SALES}`, name: 'sales', kind: 'column_aggregation', field_id: FIELD_SALES, aggregation: 'sum' },
      { metric_id: `metric_${FIELD_COST}`, name: 'cost', kind: 'column_aggregation', field_id: FIELD_COST, aggregation: 'sum' },
    ],
  },
  models: [],
  dependency_readiness: { status: 'ready', code: null, message: null },
};

const MODEL_MARGINS_REV1 = {
  model_id: 'sm_a1b2c3d4e5f60123456789abcdef0123',
  model_revision: 1,
  saved_at: '2026-11-29T15:45:00Z',
  dataset: BASE_COLLECTION.dataset,
  definition: {
    name: 'Order margins',
    description: '',
    fact: { grain: 'One row per order line', key_field_ids: [FIELD_LINE] },
    dimensions: [{ field_id: FIELD_REGION, name: 'Region', description: '' }],
    metrics: [
      {
        metric_id: 'margin',
        name: 'Margin',
        description: '',
        unit: 'USD',
        owner: '',
        aliases: [],
        kind: 'derived_formula',
        aggregation: 'sum',
        formula: `[${FIELD_SALES}] - [${FIELD_COST}]`,
      },
    ],
  },
};

const MODEL_MARGINS_REV2 = {
  ...MODEL_MARGINS_REV1,
  model_revision: 2,
  saved_at: '2026-11-29T16:00:00Z',
  definition: {
    ...MODEL_MARGINS_REV1.definition,
    name: 'Order margins v2',
    fact: { grain: 'One row per settled order line', key_field_ids: [FIELD_LINE] },
  },
};

const MODEL_VOLUME_REV1 = {
  model_id: 'sm_bbbbbbbbbbbb0123456789abcdef0123',
  model_revision: 1,
  saved_at: '2026-11-29T16:10:00Z',
  dataset: BASE_COLLECTION.dataset,
  definition: {
    name: 'Order volume',
    description: 'Line count tracker',
    fact: { grain: 'One row per line item', key_field_ids: [FIELD_LINE] },
    dimensions: [],
    metrics: [
      {
        metric_id: 'row_count',
        name: 'Order lines',
        description: '',
        unit: '',
        owner: '',
        aliases: [],
        kind: 'count_rows',
        aggregation: 'count',
      },
    ],
  },
};

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

const originalFetch = global.fetch;

beforeEach(() => {
  jest.resetAllMocks();
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(() => {
  global.fetch = originalFetch;
});

function CanvasHarness({ initialDestination = 'data_hub' }) {
  const [dest, setDest] = useState(initialDestination);
  const workspace = {
    workspace_id: 'ws_orders',
    name: 'Orders Workspace',
    version: 1,
    primary_source_id: 'legacy-orders',
    sources: [{ workspace_id: 'ws_orders', source_id: 'legacy-orders', alias: 'Orders', role: 'primary' }],
  };
  const dataCtx = {
    fullData: [],
    activeWorkspace: workspace,
    refreshWorkspace: jest.fn().mockResolvedValue({ workspace }),
    setWorkspaceEnvelope: jest.fn(),
    recordWorkspaceMutationConflict: jest.fn(),
  };

  return (
    <DataContext.Provider value={dataCtx}>
      <WarehouseProvider>
        <WindowProvider>
          <div>
            <button type="button" onClick={() => setDest('data_hub')}>Nav Data Hub</button>
            <button type="button" onClick={() => setDest('data_model')}>Nav Data Model</button>
            <CanvasContainer
              activeDestination={dest}
              onDestinationSelect={setDest}
              onOpenDataHub={() => setDest('data_hub')}
              onOpenDataset={jest.fn()}
              onOpenSourcePanel={jest.fn()}
              previewData={[]}
              pipelineResults={{}}
            />
          </div>
        </WindowProvider>
      </WarehouseProvider>
    </DataContext.Provider>
  );
}

test('Data Hub launches Semantic Model Builder without activating the dataset and preserves Data Hub and Data Model controls', async () => {
  axios.get.mockResolvedValue({
    data: {
      datasets: [
        { dataset_id: 'legacy-orders', source_id: 'legacy-orders', name: 'Imported orders', kind: 'legacy', row_count: 2 },
      ],
    },
  });
  global.fetch = jest.fn(async (url) => {
    if (url.includes('/api/datahub/datasets/legacy-orders/semantic-models')) {
      return jsonResponse(BASE_COLLECTION);
    }
    if (url.includes('/api/data-sources/')) {
      return jsonResponse({ source: { source_id: 'legacy-orders', name: 'orders.csv', schema: [] } });
    }
    if (url.includes('/relationships')) {
      return jsonResponse({ relationships: [] });
    }
    if (url.includes('/business-objects')) {
      return jsonResponse({ business_objects: [] });
    }
    return jsonResponse({});
  });

  render(<CanvasHarness initialDestination="data_hub" />);
  const modelBtn = await screen.findByRole('button', { name: 'Semantic model for Imported orders (legacy-orders)' });
  expect(screen.getByRole('button', { name: 'Open dataset' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Remove' })).toBeVisible();

  fireEvent.click(modelBtn);

  expect(await screen.findByRole('heading', { name: 'Imported orders' })).toBeVisible();
  expect(await screen.findByText('Legacy dataset')).toBeVisible();
  expect(axios.post).not.toHaveBeenCalled();

  // Switch to Relationship canvas and open Business Objects, then enter and leave Semantic Model Builder
  fireEvent.click(screen.getByRole('tab', { name: 'Relationship canvas' }));
  const boButton = await screen.findByRole('button', { name: 'Business Objects' });
  expect(boButton).toBeVisible();
  expect(screen.getByRole('button', { name: 'Create Relationship' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Add Source' })).toBeVisible();
  fireEvent.click(boButton);
  expect(await screen.findByRole('heading', { name: 'Business Objects' })).toBeVisible();

  // Re-enter Semantic Model Builder and leave again — Business Objects panel state remains preserved
  fireEvent.click(screen.getByRole('tab', { name: 'Semantic model builder' }));
  expect(await screen.findByRole('heading', { name: 'Imported orders' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Back to canvas' }));
  expect(screen.getByRole('heading', { name: 'Business Objects' })).toBeVisible();

  // Return to Data Hub and confirm details, Open dataset, and Remove remain accessible
  fireEvent.click(screen.getByRole('button', { name: 'Nav Data Hub' }));
  const detailsBtn = await screen.findByRole('button', { name: 'View details for Imported orders (legacy-orders)' });
  fireEvent.click(detailsBtn);
  expect(within(screen.getByRole('complementary', { name: 'Dataset details' })).getByText('Imported orders')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Open dataset' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Remove' })).toBeEnabled();
});

test('guides the user to choose a dataset when opened without a catalog ID', () => {
  const onChooseDataset = jest.fn();
  const onBackToModel = jest.fn();
  render(<SemanticModelBuilder datasetId={null} onChooseDataset={onChooseDataset} onBackToModel={onBackToModel} />);
  expect(screen.getByRole('heading', { name: 'Semantic Model Builder' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Choose dataset in Data Hub' }));
  expect(onChooseDataset).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Return to Relationship canvas' }));
  expect(onBackToModel).toHaveBeenCalledTimes(1);
});

test('validates diagnostics inline, allows warning-only save, authors two named models, and reopens historical revisions after reload', async () => {
  let savedModels = [];
  const storedByKey = new Map();
  let validateCount = 0;

  global.fetch = jest.fn(async (url, options = {}) => {
    if (url.endsWith('/semantic-models') && (!options.method || options.method === 'GET')) {
      return jsonResponse({ ...BASE_COLLECTION, models: savedModels });
    }
    if (url.endsWith('/validate') && options.method === 'POST') {
      validateCount += 1;
      const body = JSON.parse(options.body);
      if (validateCount === 1) {
        return jsonResponse({
          valid: false,
          normalized_definition: null,
          diagnostics: [{ code: 'unknown_field', severity: 'error', message: 'Choose a field from the selected dataset.', path: '/fact/key_field_ids/0' }],
        });
      }
      return jsonResponse({
        valid: true,
        normalized_definition: body.definition,
        diagnostics: [{ code: 'empty_keys', severity: 'warning', message: 'No key fields selected.', path: '/fact/key_field_ids' }],
      });
    }
    if (url.endsWith('/semantic-models') && options.method === 'POST') {
      const body = JSON.parse(options.body);
      if (body.definition.name === 'Order margins') {
        expect(body.model_id).toBeUndefined();
        expect(body.expected_model_revision).toBeUndefined();
        expect(body.definition.metrics[0].formula).toBe(`[${FIELD_SALES}] - [${FIELD_COST}]`);
        savedModels = [
          { model_id: MODEL_MARGINS_REV1.model_id, latest_revision: 1, name: 'Order margins', saved_at: MODEL_MARGINS_REV1.saved_at },
        ];
        storedByKey.set(`${MODEL_MARGINS_REV1.model_id}:1`, MODEL_MARGINS_REV1);
        return jsonResponse({ model: MODEL_MARGINS_REV1, replayed: false }, 201);
      }
      savedModels = [
        { model_id: MODEL_VOLUME_REV1.model_id, latest_revision: 1, name: 'Order volume', saved_at: MODEL_VOLUME_REV1.saved_at },
        { model_id: MODEL_MARGINS_REV1.model_id, latest_revision: 2, name: 'Order margins v2', saved_at: MODEL_MARGINS_REV2.saved_at },
      ];
      storedByKey.set(`${MODEL_VOLUME_REV1.model_id}:1`, MODEL_VOLUME_REV1);
      storedByKey.set(`${MODEL_MARGINS_REV1.model_id}:2`, MODEL_MARGINS_REV2);
      return jsonResponse({ model: MODEL_VOLUME_REV1, replayed: false }, 201);
    }
    if (url.includes(`/semantic-models/${MODEL_MARGINS_REV1.model_id}?revision=1`)) {
      return jsonResponse({ model: MODEL_MARGINS_REV1, dependency_readiness: { status: 'ready', code: null, message: null } });
    }
    if (url.includes(`/semantic-models/${MODEL_MARGINS_REV1.model_id}`)) {
      const latest = storedByKey.get(`${MODEL_MARGINS_REV1.model_id}:2`) || MODEL_MARGINS_REV1;
      return jsonResponse({ model: latest, dependency_readiness: { status: 'ready', code: null, message: null } });
    }
    if (url.includes(`/semantic-models/${MODEL_VOLUME_REV1.model_id}`)) {
      return jsonResponse({ model: MODEL_VOLUME_REV1, dependency_readiness: { status: 'ready', code: null, message: null } });
    }
    return jsonResponse({}, 404);
  });

  const { unmount } = render(<SemanticModelBuilder datasetId="legacy-orders" />);
  await screen.findByText('Apply suggestions');

  // Apply editable suggestions, then customize into derived formula
  fireEvent.click(screen.getByRole('button', { name: 'Apply suggestions' }));
  fireEvent.change(screen.getByLabelText('Model name'), { target: { value: 'Order margins' } });
  fireEvent.change(screen.getByLabelText('Row grain'), { target: { value: 'One row per order line' } });

  // Remove suggested metrics and add a derived formula metric
  fireEvent.click(screen.getByRole('button', { name: 'Remove metric sales' }));
  fireEvent.click(screen.getByRole('button', { name: 'Remove metric cost' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add metric' }));
  fireEvent.change(screen.getByLabelText('Metric name'), { target: { value: 'Margin' } });
  fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'derived_formula' } });
  fireEvent.change(screen.getByLabelText('Formula (bracketed field IDs)'), { target: { value: `[${FIELD_SALES}] - [${FIELD_COST}]` } });
  expect(screen.getByText('[sales] - [cost]')).toBeVisible();

  // First validation returns inline error without clearing draft
  fireEvent.click(screen.getByRole('button', { name: 'Validate' }));
  expect(await screen.findByText('Choose a field from the selected dataset.')).toBeVisible();
  expect(screen.getByLabelText('Model name')).toHaveValue('Order margins');

  // Second validation returns warning-only valid result and still allows Save
  fireEvent.click(screen.getByRole('button', { name: 'Validate' }));
  expect(await screen.findByText('No key fields selected.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Save model' }));
  expect(await screen.findByText(/Saved "Order margins" as Revision 1/)).toBeVisible();

  // Create a second named model
  fireEvent.click(screen.getByRole('button', { name: 'New model' }));
  fireEvent.change(screen.getByLabelText('Model name'), { target: { value: 'Order volume' } });
  fireEvent.change(screen.getByLabelText('Row grain'), { target: { value: 'One row per line item' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save model' }));
  expect(await screen.findByText(/Saved "Order volume" as Revision 1/)).toBeVisible();

  // Simulate full reload: unmount & remount, reopen both models and an earlier historical revision
  unmount();
  render(<SemanticModelBuilder datasetId="legacy-orders" />);
  const marginsItem = await screen.findByRole('button', { name: /Order margins v2/ });
  expect(screen.getByRole('button', { name: /Order volume/ })).toBeVisible();
  fireEvent.click(marginsItem);
  await waitFor(() => expect(screen.getByLabelText('Model name')).toHaveValue('Order margins v2'));

  // Select historical Revision 1 — stays readable and blocks silent append against revision 2
  fireEvent.change(screen.getByLabelText('Model revision'), { target: { value: '1' } });
  expect(await screen.findByText(/Viewing historical revision 1 of 2/)).toBeVisible();
  expect(screen.getByLabelText('Model name')).toHaveValue('Order margins');
  expect(screen.getByLabelText('Model name')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Save revision' })).toBeDisabled();
});

test('shows dependency drift on reopen and rebinds after deliberate reload and revalidation; keeps missing-source models readable', async () => {
  let reloaded = false;
  const savedRequests = [];

  global.fetch = jest.fn(async (url, options = {}) => {
    if (url.endsWith('/semantic-models') && (!options.method || options.method === 'GET')) {
      return jsonResponse({
        ...BASE_COLLECTION,
        dataset: {
          ...BASE_COLLECTION.dataset,
          dataset_revision: reloaded ? 2 : 1,
          dependencies: [reloaded ? DEPENDENCY_V2 : DEPENDENCY_V1],
        },
        models: [
          { model_id: MODEL_MARGINS_REV1.model_id, latest_revision: 1, name: 'Order margins', saved_at: MODEL_MARGINS_REV1.saved_at },
        ],
      });
    }
    if (url.includes(`/semantic-models/${MODEL_MARGINS_REV1.model_id}`)) {
      return jsonResponse({
        model: { ...MODEL_MARGINS_REV1, dataset: { ...BASE_COLLECTION.dataset, dataset_revision: 1 } },
        dependency_readiness: {
          status: 'changed',
          code: 'semantic_model_dependency_changed',
          message: 'The source content or schema changed. Reload the dataset before saving.',
        },
      });
    }
    if (url.endsWith('/validate') && options.method === 'POST') {
      const body = JSON.parse(options.body);
      expect(body.expected_dataset_revision).toBe(2);
      expect(body.expected_dependency).toEqual(DEPENDENCY_V2);
      return jsonResponse({ valid: true, normalized_definition: body.definition, diagnostics: [] });
    }
    if (url.endsWith('/semantic-models') && options.method === 'POST') {
      const body = JSON.parse(options.body);
      savedRequests.push(body);
      return jsonResponse({ model: { ...MODEL_MARGINS_REV2, dataset: { ...BASE_COLLECTION.dataset, dataset_revision: 2, dependencies: [DEPENDENCY_V2] } }, replayed: false }, 201);
    }
    return jsonResponse({});
  });

  const { rerender } = render(<SemanticModelBuilder datasetId="legacy-orders" />);
  fireEvent.click(await screen.findByRole('button', { name: /Order margins/ }));
  expect(await screen.findByText('Dependency drift detected on reopen')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Save revision' })).toBeDisabled();

  reloaded = true;
  fireEvent.click(screen.getByRole('button', { name: 'Reload dataset & rebind draft' }));
  expect(await screen.findByText('Dataset identity reloaded')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Save revision' })).toBeDisabled();

  fireEvent.click(screen.getByRole('button', { name: 'Validate now' }));
  expect(await screen.findByText(/Definition validated with no issues/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Save revision' }));
  await waitFor(() => expect(savedRequests).toHaveLength(1));
  expect(savedRequests[0].expected_dataset_revision).toBe(2);
  expect(savedRequests[0].expected_dependency).toEqual(DEPENDENCY_V2);

  // Missing source dataset keeps model summary visible and readable while authoring is disabled
  global.fetch = jest.fn(async (url) => {
    if (url.endsWith('/semantic-models')) {
      return jsonResponse({
        dataset: { dataset_id: 'missing-ds', dataset_revision: 1, name: 'Archived orders', kind: 'source', dependencies: [] },
        capabilities: { mode: 'single_source', can_author: false, metric_kinds: [], aggregations: [] },
        fields: [],
        suggestions: { sample_rows: 0, key_field_ids: [], dimensions: [], metrics: [] },
        models: [{ model_id: MODEL_MARGINS_REV1.model_id, latest_revision: 1, name: 'Order margins', saved_at: MODEL_MARGINS_REV1.saved_at }],
        dependency_readiness: {
          status: 'missing',
          code: 'semantic_model_dependency_missing',
          message: 'The dataset source is missing or cannot be read.',
        },
      });
    }
    return jsonResponse({
      model: MODEL_MARGINS_REV1,
      dependency_readiness: { status: 'missing', code: 'semantic_model_dependency_missing', message: 'The dataset source is missing or cannot be read.' },
    });
  });

  rerender(<SemanticModelBuilder datasetId="missing-ds" />);
  expect(await screen.findByText('The dataset source is missing or cannot be read.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /Order margins/ }));
  await waitFor(() => expect(screen.getByLabelText('Model name')).toHaveValue('Order margins'));
  expect(screen.getByRole('button', { name: 'Save revision' })).toBeDisabled();
});

test('Async Mutation — In-Flight Navigation: late save receipt after navigating away cannot hijack or announce success on the new view', async () => {
  const deferredSave = createDeferred();
  axios.get.mockResolvedValue({
    data: { datasets: [{ dataset_id: 'legacy-orders', source_id: 'legacy-orders', name: 'Imported orders', kind: 'legacy' }] },
  });
  global.fetch = jest.fn(async (url, options = {}) => {
    if (url.endsWith('/semantic-models') && options.method === 'POST') return deferredSave.promise;
    if (url.endsWith('/semantic-models')) return jsonResponse(BASE_COLLECTION);
    if (url.includes('/relationships')) return jsonResponse({ relationships: [] });
    return jsonResponse({ source: { source_id: 'legacy-orders', name: 'orders.csv', schema: [] } });
  });

  render(<CanvasHarness initialDestination="data_hub" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Semantic model for Imported orders (legacy-orders)' }));
  await screen.findByLabelText('Model name');
  fireEvent.change(screen.getByLabelText('Model name'), { target: { value: 'Order margins' } });
  fireEvent.change(screen.getByLabelText('Row grain'), { target: { value: 'One row per order line' } });

  fireEvent.click(screen.getByRole('button', { name: 'Save model' }));
  expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();

  // Navigate away while save is in flight
  fireEvent.click(screen.getByRole('button', { name: 'Back to canvas' }));
  expect(await screen.findByRole('button', { name: 'Business Objects' })).toBeVisible();

  // Resolve deferred save late — user remains on Relationship canvas with no false success banner
  await act(async () => {
    deferredSave.resolve(jsonResponse({ model: MODEL_MARGINS_REV1, replayed: false }, 201));
    await Promise.resolve();
  });
  expect(screen.getByRole('button', { name: 'Business Objects' })).toBeVisible();
  expect(screen.queryByText(/Saved "Order margins"/)).not.toBeInTheDocument();
});

test('Async Mutation — Concurrent Edits: submitted snapshot stays fixed, blocks second save while pending, then saves edits against confirmed revision', async () => {
  const firstSave = createDeferred();
  const postBodies = [];

  global.fetch = jest.fn(async (url, options = {}) => {
    if (url.endsWith('/semantic-models') && options.method === 'POST') {
      const parsed = JSON.parse(options.body);
      postBodies.push(parsed);
      if (postBodies.length === 1) return firstSave.promise;
      return jsonResponse({ model: MODEL_MARGINS_REV2, replayed: false }, 201);
    }
    return jsonResponse(BASE_COLLECTION);
  });

  render(<SemanticModelBuilder datasetId="legacy-orders" />);
  await screen.findByLabelText('Model name');
  fireEvent.change(screen.getByLabelText('Model name'), { target: { value: 'Order margins' } });
  fireEvent.change(screen.getByLabelText('Row grain'), { target: { value: 'One row per order line' } });

  const saveBtn = screen.getByRole('button', { name: 'Save model' });
  fireEvent.click(saveBtn);
  fireEvent.click(saveBtn);
  expect(postBodies).toHaveLength(1);
  expect(postBodies[0].definition.name).toBe('Order margins');

  // Edit draft while first save is still pending
  fireEvent.change(screen.getByLabelText('Model name'), { target: { value: 'Order margins v2' } });

  await act(async () => {
    firstSave.resolve(jsonResponse({ model: MODEL_MARGINS_REV1, replayed: false }, 201));
    await Promise.resolve();
  });

  // Newer local edit was preserved and anchored to confirmed revision 1
  expect(screen.getByLabelText('Model name')).toHaveValue('Order margins v2');
  expect(screen.getByRole('button', { name: 'Save revision' })).toBeEnabled();

  fireEvent.click(screen.getByRole('button', { name: 'Save revision' }));
  await waitFor(() => expect(postBodies).toHaveLength(2));
  expect(postBodies[1].model_id).toBe(MODEL_MARGINS_REV1.model_id);
  expect(postBodies[1].expected_model_revision).toBe(1);
  expect(postBodies[1].request_id).not.toBe(postBodies[0].request_id);
  expect(postBodies[1].definition.name).toBe('Order margins v2');
});

test('Async Mutation — Failure Retry: 503 preserves draft with no auto-retry and manual retry reuses exact request_id and handles exact replay receipt', async () => {
  const postBodies = [];
  let collectionReads = 0;

  global.fetch = jest.fn(async (url, options = {}) => {
    if (url.endsWith('/semantic-models') && options.method === 'POST') {
      postBodies.push(JSON.parse(options.body));
      if (postBodies.length === 1) {
        return jsonResponse({ error: { code: 'semantic_model_busy', message: 'The dataset is busy. Try the same request again.' } }, 503);
      }
      return jsonResponse({ model: MODEL_MARGINS_REV1, replayed: true }, 200);
    }
    collectionReads += 1;
    return jsonResponse({
      ...BASE_COLLECTION,
      models: collectionReads > 1
        ? [{ model_id: MODEL_MARGINS_REV1.model_id, latest_revision: 2, name: 'Order margins v2', saved_at: MODEL_MARGINS_REV2.saved_at }]
        : [],
    });
  });

  render(<SemanticModelBuilder datasetId="legacy-orders" />);
  await screen.findByLabelText('Model name');
  fireEvent.change(screen.getByLabelText('Model name'), { target: { value: 'Order margins' } });
  fireEvent.change(screen.getByLabelText('Row grain'), { target: { value: 'One row per order line' } });

  fireEvent.click(screen.getByRole('button', { name: 'Save model' }));
  expect(await screen.findByText('The dataset is busy. Try the same request again.')).toBeVisible();
  expect(postBodies).toHaveLength(1);
  expect(screen.getByLabelText('Model name')).toHaveValue('Order margins');

  // Manual retry uses exact same request_id and payload, and reconciles replay receipt against newer server revision
  fireEvent.click(screen.getAllByRole('button', { name: 'Retry save' })[0]);
  await waitFor(() => expect(postBodies).toHaveLength(2));
  expect(postBodies[1]).toEqual(postBodies[0]);
  expect(await screen.findByText(/Exact replay confirmed: "Order margins" \(Revision 1\)/)).toBeVisible();
  expect(await screen.findByText(/A newer revision \(Revision 2\) exists on the server/)).toBeVisible();
});

test('Async Mutation — Conflict Or Duplicate: 409 preserves edits, blocks stale retry, and refreshes expected version and request ID before saving', async () => {
  const postBodies = [];
  let serverLatest = 1;

  global.fetch = jest.fn(async (url, options = {}) => {
    if (url.endsWith('/semantic-models') && (!options.method || options.method === 'GET')) {
      return jsonResponse({
        ...BASE_COLLECTION,
        models: [{ model_id: MODEL_MARGINS_REV1.model_id, latest_revision: serverLatest, name: 'Order margins', saved_at: MODEL_MARGINS_REV1.saved_at }],
      });
    }
    if (url.includes(`/semantic-models/${MODEL_MARGINS_REV1.model_id}`)) {
      return jsonResponse({
        model: serverLatest === 1 ? MODEL_MARGINS_REV1 : MODEL_MARGINS_REV2,
        dependency_readiness: { status: 'ready', code: null, message: null },
      });
    }
    if (url.endsWith('/semantic-models') && options.method === 'POST') {
      const body = JSON.parse(options.body);
      postBodies.push(body);
      if (postBodies.length === 1) {
        serverLatest = 2;
        return jsonResponse({
          error: {
            code: 'semantic_model_revision_conflict',
            message: 'The model has a newer revision. Reopen it before saving.',
            current_model_revision: 2,
          },
        }, 409);
      }
      return jsonResponse({ model: { ...MODEL_MARGINS_REV2, model_revision: 3, definition: body.definition }, replayed: false }, 201);
    }
    return jsonResponse({});
  });

  render(<SemanticModelBuilder datasetId="legacy-orders" />);
  fireEvent.click(await screen.findByRole('button', { name: /Order margins/ }));
  const saveBtn = await screen.findByRole('button', { name: 'Save revision' });

  fireEvent.change(screen.getByLabelText('Row grain'), { target: { value: 'One row per billed line' } });
  fireEvent.click(saveBtn);
  fireEvent.click(saveBtn);
  expect(postBodies).toHaveLength(1);

  expect(await screen.findByText(/The model has a newer revision/)).toBeVisible();
  expect(screen.getByLabelText('Row grain')).toHaveValue('One row per billed line');
  expect(screen.getByRole('button', { name: 'Save revision' })).toBeDisabled();

  // Deliberately refresh latest server revision while preserving local edits
  fireEvent.click(screen.getByRole('button', { name: 'Refresh latest & keep edits' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save revision' })).toBeEnabled());
  expect(screen.getByLabelText('Row grain')).toHaveValue('One row per billed line');

  fireEvent.click(screen.getByRole('button', { name: 'Save revision' }));
  await waitFor(() => expect(postBodies).toHaveLength(2));
  expect(postBodies[1].expected_model_revision).toBe(2);
  expect(postBodies[1].request_id).not.toBe(postBodies[0].request_id);
  expect(await screen.findByText(/Saved "Order margins" as Revision 3/)).toBeVisible();
});

test('Async Mutation — Identity And Unmount: out-of-order dataset/model responses and post-unmount completions cannot overwrite current view', async () => {
  const datasetADeferred = createDeferred();
  const datasetBDeferred = createDeferred();
  const modelDeferred = createDeferred();

  global.fetch = jest.fn((url) => {
    if (url.includes('/datasets/ds-a/semantic-models')) return datasetADeferred.promise;
    if (url.includes('/datasets/ds-b/semantic-models/sm_model_b')) return modelDeferred.promise;
    if (url.includes('/datasets/ds-b/semantic-models')) return datasetBDeferred.promise;
    return Promise.resolve(jsonResponse({}));
  });

  const { rerender, unmount } = render(<SemanticModelBuilder datasetId="ds-a" datasetName="Dataset A" />);
  rerender(<SemanticModelBuilder datasetId="ds-b" datasetName="Dataset B" />);

  await act(async () => {
    datasetBDeferred.resolve(jsonResponse({
      ...BASE_COLLECTION,
      dataset: { ...BASE_COLLECTION.dataset, dataset_id: 'ds-b', name: 'Dataset B' },
      models: [{ model_id: 'sm_model_b', latest_revision: 1, name: 'Model B', saved_at: '2026-11-29T16:00:00Z' }],
    }));
    await Promise.resolve();
  });
  expect(await screen.findByRole('heading', { name: 'Dataset B' })).toBeVisible();

  // Resolve earlier Dataset A response late — must NOT overwrite Dataset B
  await act(async () => {
    datasetADeferred.resolve(jsonResponse({
      ...BASE_COLLECTION,
      dataset: { ...BASE_COLLECTION.dataset, dataset_id: 'ds-a', name: 'Stale Dataset A' },
    }));
    await Promise.resolve();
  });
  expect(screen.getByRole('heading', { name: 'Dataset B' })).toBeVisible();
  expect(screen.queryByText('Stale Dataset A')).not.toBeInTheDocument();

  // Trigger a model read then unmount before it resolves
  fireEvent.click(screen.getByRole('button', { name: /Model B/ }));
  unmount();
  await act(async () => {
    modelDeferred.resolve(jsonResponse({ model: MODEL_MARGINS_REV1, dependency_readiness: { status: 'ready', code: null, message: null } }));
    await Promise.resolve();
  });
  expect(screen.queryByLabelText('Model name')).not.toBeInTheDocument();
});

test('supports keyboard focus and renders cleanly under both light and dark shared themes', async () => {
  global.fetch = jest.fn(async () => jsonResponse(BASE_COLLECTION));
  document.documentElement.setAttribute('data-theme', 'dark');
  const { rerender } = render(<SemanticModelBuilder datasetId="legacy-orders" />);
  const nameInput = await screen.findByLabelText('Model name');
  nameInput.focus();
  expect(nameInput).toHaveFocus();
  const validateBtn = screen.getByRole('button', { name: 'Validate' });
  validateBtn.focus();
  expect(validateBtn).toHaveFocus();

  document.documentElement.setAttribute('data-theme', 'light');
  rerender(<SemanticModelBuilder datasetId="legacy-orders" />);
  expect(screen.getByRole('heading', { name: 'Imported orders' })).toBeVisible();
  document.documentElement.removeAttribute('data-theme');
});
