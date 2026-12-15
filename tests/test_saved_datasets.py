"""Exercise the saved working dataset contract through the real routes and database."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timedelta
from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys

from flask import Flask
import pandas as pd
import pytest

from backend.db import backend_db
from backend.repositories import saved_dataset_repository
from backend.repositories.source_workspace_repository import get_source_private_locator, get_workspace
from backend.routes.analysis import analysis_bp
from backend.routes.analytics import analytics_bp
from backend.routes.datahub_routes import datahub_bp
from backend.routes.data_workspaces import data_workspaces_bp
from backend.routes.upload import upload_bp
from backend.services import business_objects, source_relationships, workspace_context
from backend.services.data_catalog_lineage import evaluate_dataset_readiness
from backend.services.dataset_context import safe_json_records
from backend.services.relationship_execution import execute_analysis_context
from backend.services.semantic_model import infer_semantic_model_from_dataframe


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.setattr(backend_db, 'DB_PATH', str(tmp_path / 'saved.db'))
    monkeypatch.setattr(backend_db, '_SCHEMA_READY', False)
    monkeypatch.setattr(workspace_context, 'MANAGED_UPLOAD_ROOT', tmp_path / 'managed')
    app = Flask(__name__)
    for blueprint in (analysis_bp, analytics_bp, datahub_bp, data_workspaces_bp, upload_bp):
        app.register_blueprint(blueprint)
    return app


def upload(client, csv, name='orders.csv'):
    response = client.post('/api/upload', data={'file': (BytesIO(csv), name)})
    assert response.status_code == 200, response.get_json()
    return response.get_json()


def save_request(workspace, request_id, **fields):
    return {
        'request_id': request_id, 'name': 'Quarterly data', 'kind': 'source',
        'workspace_id': workspace['workspace_id'], 'workspace_version': workspace['version'],
        'source_id': workspace['primary_source_id'], **fields,
    }


def save(client, **payload):
    response = client.post('/api/datahub/saved-datasets', json=payload)
    assert response.status_code in (200, 201), response.get_json()
    return response.get_json()['dataset']


def reopen(client, dataset_id, **options):
    response = client.post(f'/api/datahub/datasets/{dataset_id}/open', json=options)
    assert response.status_code == 200, response.get_json()
    return response.get_json()


def reopen_in_new_process(dataset_id, **options):
    result = subprocess.run([sys.executable, '-c', '''
import json
import sys
from flask import Flask
from backend.db import backend_db
from backend.routes.datahub_routes import datahub_bp

backend_db.DB_PATH, dataset_id, options = sys.argv[1:]
app = Flask(__name__)
app.register_blueprint(datahub_bp)
response = app.test_client().post(f'/api/datahub/datasets/{dataset_id}/open', json=json.loads(options))
assert response.status_code == 200, response.get_json()
print(json.dumps(response.get_json()))
''', backend_db.DB_PATH, dataset_id, json.dumps(options)], capture_output=True, text=True, timeout=30)
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def test_postgres_snapshots_enter_data_hub_only_after_an_explicit_save(app):
    client = app.test_client()
    uploaded = upload(client, b'id,units\n1,3\n')
    key = 9223372036854775806
    dataframe = pd.DataFrame({'id': [key], 'units': [4]})
    imported = workspace_context.register_managed_postgres_workspace(name='Orders', snapshots=[{
        'table': 'orders',
        'name': 'public.orders',
        'dataframe': dataframe,
        'file_bytes': dataframe.to_json(orient='table', index=False).encode(),
        'readiness': evaluate_dataset_readiness(dataframe, None, operation='postgres_snapshot'),
        'preview': safe_json_records(dataframe),
        'semantic_model': infer_semantic_model_from_dataframe(dataframe, dataset_name='orders', source='postgres_snapshot'),
    }])
    source_id = imported['source']['source_id']
    assert client.get('/api/datahub/datasets').get_json() == {'datasets': []}
    assert client.get('/api/datahub/list').get_json() == []
    assert client.post(f'/api/datahub/datasets/{source_id}/open').status_code == 404
    assert client.get(f'/api/data-sources/{source_id}').status_code == 200

    named = save(client, **save_request(imported['workspace'], 'save-postgres-orders', kind='current'))
    datasets = client.get('/api/datahub/datasets').get_json()['datasets']
    assert datasets == [named]
    assert client.get('/api/datahub/list').get_json() == []
    opened = reopen(client, named['dataset_id'])
    assert opened['full_data'] == [{'id': str(key), 'units': 4}]
    assert opened['analysis_context']['source_ids'] == [source_id]

    model_path = f'/api/datahub/datasets/{source_id}/semantic-models'
    authoring = client.get(model_path).get_json()
    key_field = next(field['field_id'] for field in authoring['fields'] if field['name'] == 'id')
    response = client.post(model_path, json={
        'request_id': 'save-postgres-semantic-model',
        'expected_dataset_revision': None,
        'expected_dependency': authoring['dataset']['dependencies'][0],
        'definition': {
            'name': 'Orders model', 'fact': {'grain': 'One row per order', 'key_field_ids': [key_field]},
            'dimensions': [], 'metrics': [],
        },
    })
    assert response.status_code == 201, response.get_json()
    assert {item['dataset_id'] for item in client.get('/api/datahub/datasets').get_json()['datasets']} == {
        named['dataset_id'], source_id,
    }
    legacy = client.get('/api/datahub/list').get_json()
    assert [item['id'] for item in legacy] == [source_id]
    assert 'path' not in legacy[0]
    opened = reopen(client, source_id)
    assert opened['full_data'] == [{'id': str(key), 'units': 4}]
    assert opened['analysis_context']['source_ids'] == [source_id]
    assert opened['workspace']['workspace_id'] != imported['workspace']['workspace_id']
    assert client.post(f"/api/datahub/datasets/{uploaded['source']['source_id']}/open").status_code == 404
    assert client.post('/api/datahub/register', json={'id': source_id, 'name': 'Replace', 'path': 'other.csv'}).status_code == 409
    registered = client.post('/api/datahub/register', json={'id': 'legacy', 'name': 'Legacy file', 'path': 'other.csv'})
    assert registered.status_code == 201, registered.get_json()
    assert {item['id'] for item in client.get('/api/datahub/list').get_json()} == {'legacy', source_id}


def test_named_upload_reuses_bytes_and_reopens_all_pages_with_distinct_ids(app):
    client = app.test_client()
    raw = b'id,units\n' + b''.join(f'{index},{index * 3}\n'.encode() for index in range(1, 232))
    uploaded = upload(client, raw)
    workspace = uploaded['workspace']
    assert client.get('/api/datahub/datasets').get_json() == {'datasets': []}
    assert client.get('/api/datahub/list').get_json() == []
    assert client.post(f"/api/datahub/datasets/{uploaded['source']['source_id']}/open").status_code == 404
    first = save(client, **save_request(workspace, 'initial', kind='current'))
    second = save(client, **save_request(workspace, 'copy'))
    assert first['name'] == second['name']
    assert first['dataset_id'] != second['dataset_id']
    assert list(workspace_context.MANAGED_UPLOAD_ROOT.iterdir())[0].read_bytes() == raw
    assert len(list(workspace_context.MANAGED_UPLOAD_ROOT.iterdir())) == 1
    assert get_workspace(workspace['workspace_id']) == workspace

    names = client.get('/api/datahub/datasets').get_json()['datasets']
    assert len(names) == 2
    assert {item['dataset_id'] for item in names if item['name'] == first['name']} == {first['dataset_id'], second['dataset_id']}
    opened = reopen_in_new_process(first['dataset_id'], limit=200)
    last = reopen(client, first['dataset_id'], offset=200, expected_revision=1)
    assert opened['workspace']['workspace_id'] == last['workspace']['workspace_id']
    assert opened['analysis_context']['source_ids'] == [uploaded['source']['source_id']]
    assert opened['row_count'] == 231
    assert opened['has_more'] and not last['has_more']
    rows = opened['preview'] + last['preview']
    assert [row['units'] for row in rows] == [index * 3 for index in range(1, 232)]
    assert opened['capabilities']['refine']
    full = reopen(client, first['dataset_id'])
    assert full['full_data'] == rows


def test_definition_survives_named_dataset_reopen_without_another_save(app):
    client = app.test_client()
    uploaded = upload(client, b'order_id,total\n1,5\n')
    saved = save(client, **save_request(uploaded['workspace'], 'save-orders', kind='current'))
    copy = save(client, **save_request(uploaded['workspace'], 'copy-orders', kind='current'))
    opened = reopen(client, saved['dataset_id'])
    workspace_id = opened['workspace']['workspace_id']
    path = f'/api/data-workspaces/{workspace_id}/business-objects'
    response = client.post(path, json={
        'display_name': 'Order', 'source_id': uploaded['source']['source_id'],
        'record_key_field': 'order_id', 'relationship_ids': [],
    })
    assert response.status_code == 201, response.get_json()
    definition = response.get_json()['business_object']

    moved = client.patch(f"/api/data-workspaces/{workspace_id}/sources/{uploaded['source']['source_id']}/position", json={
        'version': opened['workspace']['version'], 'position': {'x': 120, 'y': 90},
    })
    assert moved.status_code == 200, moved.get_json()
    moved_workspace = moved.get_json()['workspace']
    assert moved_workspace['version'] > opened['workspace']['version']

    refreshed = reopen_in_new_process(saved['dataset_id'], expected_revision=saved['revision'])
    assert refreshed['dataset'] == saved
    assert refreshed['workspace'] == moved_workspace
    assert refreshed['analysis_context'] == {**opened['analysis_context'], 'workspace_version': moved_workspace['version']}
    assert refreshed['identity_map'] == opened['identity_map']
    assert refreshed['capabilities']['save_kind'] == 'model'
    refreshed_path = f"/api/data-workspaces/{refreshed['workspace']['workspace_id']}/business-objects"
    assert client.get(refreshed_path).get_json() == {'business_objects': [definition]}
    assert client.get(f"{refreshed_path}/{definition['object_id']}").get_json() == {
        'business_object': definition,
    }
    assert execute_analysis_context(refreshed['analysis_context'])['dataframe']['total'].tolist() == [5]

    copy_workspace = reopen(client, copy['dataset_id'])['workspace']['workspace_id']
    assert copy_workspace != workspace_id
    assert client.get(f'/api/data-workspaces/{copy_workspace}/business-objects').get_json() == {
        'business_objects': [],
    }


def test_named_dataset_recovers_definitions_from_its_original_layout_workspace(app):
    client = app.test_client()
    uploaded = upload(client, b'order_id,total\n1,5\n')
    saved = save(client, **save_request(uploaded['workspace'], 'save-orders'))
    copy = save(client, **save_request(uploaded['workspace'], 'copy-orders'))
    original = reopen(client, saved['dataset_id'])['workspace']
    original_id = original['workspace_id']
    source_id = original['primary_source_id']
    response = client.post(f'/api/data-workspaces/{original_id}/business-objects', json={
        'display_name': 'Order', 'source_id': source_id,
        'record_key_field': 'order_id', 'relationship_ids': [],
    })
    assert response.status_code == 201, response.get_json()
    definition = response.get_json()['business_object']
    moved = client.patch(f'/api/data-workspaces/{original_id}/sources/{source_id}/position', json={
        'version': original['version'], 'position': {'x': 120, 'y': 90},
    })
    assert moved.status_code == 200, moved.get_json()

    # Reproduce the replacement left behind by the old version-based reopen.
    with closing(backend_db.get_db_connection()) as conn, conn:
        record = saved_dataset_repository.get_saved_dataset(conn, saved['dataset_id'])
        replaced_at = datetime.fromisoformat(record['updated_at'].replace('Z', '+00:00')) + timedelta(seconds=1)
        replacement, _, _ = saved_dataset_repository.restore_workspace(
            conn, record['name'], record['definition'], replaced_at.isoformat().replace('+00:00', 'Z'),
        )
        conn.execute('UPDATE saved_datasets SET workspace_id = ? WHERE dataset_id = ?', (
            replacement['workspace_id'], saved['dataset_id'],
        ))

    restored = reopen_in_new_process(saved['dataset_id'], expected_revision=saved['revision'])
    assert restored['dataset'] == saved
    assert restored['workspace'] == moved.get_json()['workspace']
    assert reopen(client, saved['dataset_id'])['workspace'] == restored['workspace']
    assert client.get(f'/api/data-workspaces/{original_id}/business-objects').get_json() == {
        'business_objects': [definition],
    }
    assert get_workspace(replacement['workspace_id']) == replacement
    copy_id = reopen(client, copy['dataset_id'])['workspace']['workspace_id']
    assert client.get(f'/api/data-workspaces/{copy_id}/business-objects').get_json() == {'business_objects': []}


def test_named_dataset_still_restores_its_snapshot_after_membership_changes(app):
    client = app.test_client()
    uploaded = upload(client, b'order_id,total\n1,5\n')
    other = upload(client, b'customer_id,name\n1,Ada\n', 'customers.csv')
    saved = save(client, **save_request(uploaded['workspace'], 'save-orders'))
    opened = reopen(client, saved['dataset_id'])['workspace']
    workspace_id = opened['workspace_id']
    definition = business_objects.create_business_object(workspace_id, {
        'display_name': 'Order', 'source_id': opened['primary_source_id'],
        'record_key_field': 'order_id', 'relationship_ids': [],
    })
    added = workspace_context.add_source_to_workspace(
        workspace_id=workspace_id, source_id=other['source']['source_id'], version=opened['version'],
    )
    assert len(added['workspace']['sources']) == 2

    restored = reopen(client, saved['dataset_id'])
    assert restored['dataset'] == saved
    assert restored['workspace']['workspace_id'] != workspace_id
    assert [member['source_id'] for member in restored['workspace']['sources']] == [opened['primary_source_id']]
    assert reopen(client, saved['dataset_id'])['workspace'] == restored['workspace']
    assert get_workspace(workspace_id) == added['workspace']
    assert business_objects.list_business_objects(workspace_id) == [definition]


def test_retry_and_competing_updates_preserve_saved_revisions(app):
    client = app.test_client()
    uploaded = upload(client, b'id,units\n1,5\n')
    payload = save_request(uploaded['workspace'], 'initial')
    first = save(client, **payload)
    active = reopen(client, first['dataset_id'])
    update = save_request(active['workspace'], 'update', dataset_id=first['dataset_id'], expected_revision=1)
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda key: app.test_client().post('/api/datahub/saved-datasets', json={
            **update, 'request_id': key,
        }), ['update', 'competing-update']))
    assert sorted(response.status_code for response in responses) == [201, 409]
    confirmed = next(response.get_json()['dataset'] for response in responses if response.status_code == 201)
    assert confirmed['revision'] == 2
    assert save(client, **payload) == first
    bad_retry = client.post('/api/datahub/saved-datasets', json={**payload, 'name': 'Different'})
    assert bad_retry.get_json()['error']['code'] == 'save_request_reused'
    assert reopen(client, first['dataset_id'])['dataset'] == confirmed
    # The old Analytics context still resolves after a newer revision is committed.
    assert execute_analysis_context(active['analysis_context'])['dataframe']['units'].tolist() == [5]


def test_semantic_model_restores_mode_and_primary_grain(app):
    client = app.test_client()
    orders = upload(client, b'order_id,buyer,total\n1,10,12\n2,10,8\n3,99,3\n')
    customers = upload(client, b'customer_id,name\n10,Ada\n20,Lin\n', 'customers.csv')
    primary, lookup = orders['source']['source_id'], customers['source']['source_id']
    workspace_id = orders['workspace']['workspace_id']
    workspace_context.add_source_to_workspace(workspace_id=workspace_id, source_id=lookup, version=1)
    link = source_relationships.create_relationship(workspace_id, {
        'left_source_id': lookup, 'right_source_id': primary,
        'field_pairs': [{'left_field': 'customer_id', 'right_field': 'buyer'}],
        'cardinality': 'one_to_many', 'is_active': True, 'is_confirmed': True,
    })
    saved = save(client, **save_request(get_workspace(workspace_id), 'semantic-model', kind='current'))
    opened = reopen_in_new_process(saved['dataset_id'])
    assert opened['row_count'] == 3
    assert opened['analysis_lineage']['source_ids'] == [primary, lookup]
    restored, = opened['analysis_lineage']['relationships']
    assert restored['relationship_id'] == opened['identity_map']['relationship_ids'][link['relationship_id']]
    assert restored['execution_mode'] == 'semantic'
    assert restored['join_behavior'] is None
    assert restored['filter_direction'] == 'left_to_right'
    assert reopen(client, saved['dataset_id'])['workspace'] == opened['workspace']


def test_related_model_restores_selected_scope_relationship_and_object(app):
    client = app.test_client()
    customers = upload(client, b'customer_id,name\n1,Ada\n2,Lin\n', 'customers.csv')
    orders = upload(client, b'buyer,total\n1,12\n1,8\n2,3\n')
    left, right = customers['source']['source_id'], orders['source']['source_id']
    workspace_id = customers['workspace']['workspace_id']
    workspace_context.add_source_to_workspace(workspace_id=workspace_id, source_id=right, version=1)
    relationship = source_relationships.create_relationship(workspace_id, {
        'left_source_id': left, 'right_source_id': right,
        'field_pairs': [{'left_field': 'customer_id', 'right_field': 'buyer'}],
        'cardinality': 'one_to_many', 'join_behavior': 'left', 'filter_direction': 'left_to_right',
    })
    relationship_id = relationship['relationship_id']
    source_relationships.validate_relationship(workspace_id, relationship_id)
    source_relationships.update_relationship(workspace_id, relationship_id, {'is_confirmed': True, 'is_active': True})
    object_payload = {'display_name': 'Customer', 'source_id': left, 'record_key_field': 'customer_id',
                      'display_field': 'name', 'relationship_ids': [relationship_id]}
    item = business_objects.create_business_object(workspace_id, object_payload)
    workspace = get_workspace(workspace_id)
    saved = save(client, **save_request(workspace, 'model', kind='current'))
    assert saved['kind'] == 'model'
    # Reproduce a pre-migration catalog and a definition serialized without a mode.
    with closing(backend_db.get_db_connection()) as conn, conn:
        definition = saved_dataset_repository.get_saved_dataset(conn, saved['dataset_id'])['definition']
        del definition['relationships'][0]['execution_mode']
        conn.execute('UPDATE saved_datasets SET definition_json = ? WHERE dataset_id = ?',
                     (json.dumps(definition), saved['dataset_id']))
        conn.execute('ALTER TABLE workspace_relationships DROP COLUMN execution_mode')
    backend_db._SCHEMA_READY = False
    activated = reopen(client, saved['dataset_id'])
    restarted = reopen_in_new_process(saved['dataset_id'])
    for field in ('workspace', 'analysis_context', 'analysis_lineage', 'identity_map', 'preview', 'schema'):
        assert restarted[field] == activated[field]

    context = activated['analysis_context']
    active_relationship = activated['identity_map']['relationship_ids'][relationship_id]
    assert context['source_ids'] == [left, right]
    assert context['relationship_ids'] == [active_relationship]
    assert activated['analysis_lineage']['source_ids'] == [left, right]
    assert activated['row_count'] == 3
    assert not activated['capabilities']['refine']
    loaded = business_objects.list_business_objects(context['workspace_id'])
    assert [obj['object_id'] for obj in loaded] == [activated['identity_map']['object_ids'][item['object_id']]]
    assert loaded[0]['relationship_ids'] == [active_relationship]
    assert loaded[0]['configuration_error'] is None
    relationship = source_relationships.get_relationship(context['workspace_id'], active_relationship)
    assert relationship['field_pairs'] == [{'left_field': 'customer_id', 'right_field': 'buyer'}]
    assert relationship['execution_mode'] == 'legacy_merge'
    assert relationship['join_behavior'] == 'left'
    assert execute_analysis_context(context)['dataframe']['orders.total'].tolist() == [12, 8, 3]
    analysis = client.post('/api/analytics/query', json={
        'source': {'kind': 'workspace', 'analysis_context': context},
        'query': {'measures': [{'id': 'value', 'field': 'orders.total', 'aggregation': 'sum'}]},
    })
    assert analysis.status_code == 200, analysis.get_json()
    assert analysis.get_json()['summary'] == {'value': 23}
    assert analysis.get_json()['analysis_lineage']['relationship_ids'] == [active_relationship]
    overview = client.post('/api/numbers', json={'analysis_context': context})
    assert overview.status_code == 200, overview.get_json()
    assert overview.get_json()['numeric_summary']['orders.total'] == 23

    edited = business_objects.create_business_object(context['workspace_id'], {
        **object_payload, 'display_name': 'Buyer', 'relationship_ids': [active_relationship],
    })
    reopened = reopen(client, saved['dataset_id'])
    assert reopened['workspace'] == activated['workspace']
    assert reopened['dataset'] == saved
    assert reopened['identity_map'] == activated['identity_map']
    assert business_objects.list_business_objects(context['workspace_id']) == [loaded[0], edited]
    moved = client.patch(f"/api/data-workspaces/{context['workspace_id']}/sources/{right}/position", json={
        'version': context['workspace_version'], 'position': {'x': 200, 'y': 100},
    })
    assert moved.status_code == 200, moved.get_json()
    reopened = reopen(client, saved['dataset_id'])
    assert reopened['workspace'] == moved.get_json()['workspace']
    assert reopened['identity_map'] == activated['identity_map']
    context = {**context, 'workspace_version': reopened['workspace']['version']}
    assert reopened['analysis_context'] == context
    assert business_objects.list_business_objects(context['workspace_id']) == [loaded[0], edited]
    updated = save(client, **save_request(
        get_workspace(context['workspace_id']), 'update-model', kind='model', dataset_id=saved['dataset_id'],
        expected_revision=1, analysis_context=context,
    ))
    latest = reopen(client, updated['dataset_id'])
    assert latest['dataset']['revision'] == 2
    assert edited['object_id'] in latest['identity_map']['object_ids']
    assert latest['analysis_context']['source_ids'] == [left, right]
    assert get_workspace(workspace_id) == workspace
    assert execute_analysis_context(context)['dataframe']['orders.total'].tolist() == [12, 8, 3]

    Path(get_source_private_locator(right)['path']).write_bytes(b'buyer,total\n1,99\n')
    failure = client.post(f"/api/datahub/datasets/{saved['dataset_id']}/open", json={})
    assert failure.status_code == 409
    assert failure.get_json()['error']['code'] == 'saved_dataset_dependency_changed'
    stale_analysis = client.post('/api/analytics/query', json={
        'source': {'kind': 'workspace', 'analysis_context': context}, 'query': {},
    })
    assert stale_analysis.status_code == 400
    assert stale_analysis.get_json()['code'] == 'saved_dataset_dependency_changed'


def test_legacy_activation_is_compatible_and_missing_bytes_are_reported(app, tmp_path):
    client = app.test_client()
    registered_file = tmp_path / 'manual.csv'
    registered_file.write_bytes(b'id,value\n1,5\n')
    registered = client.post('/api/datahub/register', json={'id': 'manual', 'name': 'Manual', 'path': str(registered_file)})
    assert registered.status_code == 201, registered.get_json()
    opened = reopen(client, 'manual')
    assert opened['analysis_context']['source_ids'] == ['manual']
    assert reopen(client, 'manual')['workspace'] == opened['workspace']
    registered_file.unlink()
    refusal = client.post('/api/datahub/datasets/manual/open')
    assert refusal.status_code == 409
    assert refusal.get_json()['error']['code'] == 'source_unavailable'


def test_legacy_multiple_primary_candidates_and_blocked_access_are_explicit(app, tmp_path):
    client = app.test_client()
    upload_data = upload(client, b'id,units\n1,5\n')
    managed_id = upload_data['source']['source_id']
    path = tmp_path / 'ambiguous.csv'
    path.write_bytes(b'id,units\n1,5\n')
    source_id = 'ambiguous'
    assert client.post('/api/datahub/register', json={'id': source_id, 'name': 'Ambiguous', 'path': str(path)}).status_code == 201
    with closing(backend_db.get_db_connection()) as conn, conn:
        conn.executemany('''
            INSERT INTO data_workspaces (workspace_id, name, version, primary_source_id, created_at, updated_at)
            VALUES (?, 'Alternate', 1, ?, 'time', 'time')
        ''', [('ws_first', source_id), ('ws_second', source_id)])
        conn.executemany('''
            INSERT INTO workspace_sources (workspace_id, source_id, alias, role, added_at)
            VALUES (?, ?, 'alternate', 'primary', 'time')
        ''', [('ws_first', source_id), ('ws_second', source_id)])
    ambiguous = client.post(f'/api/datahub/datasets/{source_id}/open')
    assert ambiguous.status_code == 409
    assert ambiguous.get_json()['error']['code'] == 'ambiguous_dataset_workspace'
    assert client.post('/api/datahub/register', json={'id': managed_id, 'name': 'Replacement', 'path': 'missing.csv'}).status_code == 409

    blocked_path = tmp_path / 'blocked.csv'
    blocked_path.write_bytes(b'id,value\n1,5\n')
    response = client.post('/api/datahub/register', json={
        'id': 'blocked', 'name': 'Blocked', 'path': str(blocked_path), 'governance_policy': {'required_fields': ['missing']},
    })
    assert response.status_code == 201
    blocked = client.post('/api/datahub/datasets/blocked/open')
    assert blocked.status_code == 422
    assert blocked.get_json()['governance_readiness']['status'] == 'blocked'
    assert set(blocked.get_json()) == {'error', 'governance_readiness'}


def test_failed_save_rolls_back_workspace_and_receipt(app):
    client = app.test_client()
    uploaded = upload(client, b'id,units\n1,5\n')
    with closing(backend_db.get_db_connection()) as conn, conn:
        conn.execute('''
            CREATE TRIGGER refuse_save AFTER INSERT ON saved_dataset_operations
            BEGIN SELECT RAISE(FAIL, 'test write failure'); END
        ''')
    payload = save_request(uploaded['workspace'], 'failed-save')
    response = client.post('/api/datahub/saved-datasets', json=payload)
    assert response.status_code == 500, response.get_json()
    with closing(backend_db.get_db_connection()) as conn, conn:
        assert conn.execute('SELECT COUNT(*) FROM dataset_activation_workspaces').fetchone()[0] == 0
        assert conn.execute('SELECT COUNT(*) FROM saved_datasets').fetchone()[0] == 0
        conn.execute('DROP TRIGGER refuse_save')
    assert save(client, **payload)['revision'] == 1


def test_refine_save_updates_named_upload_with_all_rows_lineage_and_applicable_object(app):
    client = app.test_client()
    raw = b'id,units\n' + b''.join(f'{index},{index * 3}\n'.encode() for index in range(1, 232))
    uploaded = upload(client, raw)
    original_source = uploaded['source']
    saved = save(client, **save_request(uploaded['workspace'], 'initial'))
    opened = reopen(client, saved['dataset_id'])
    original_analysis = opened['analysis_context']
    active_workspace = opened['workspace']
    object_record = business_objects.create_business_object(active_workspace['workspace_id'], {
        'display_name': 'Item', 'source_id': original_source['source_id'], 'record_key_field': 'id', 'relationship_ids': [],
    })
    steps = [
        {'type': 'rename_columns', 'params': {'mappings': {'units': 'quantity'}}},
        {'type': 'filter_rows', 'params': {'conditions': [{'column': 'id', 'operator': 'gte', 'value': '25'}]}},
    ]
    preview_payload = {'workspace_id': active_workspace['workspace_id'], 'workspace_version': active_workspace['version'],
                       'source_id': original_source['source_id'], 'steps': steps}
    rejected = client.post('/api/datahub/refine-preview', json={**preview_payload, 'steps': [
        {'type': 'remove_columns', 'params': {'columns': ['id']}},
    ]})
    assert rejected.get_json()['error']['object_ids'] == [object_record['object_id']]
    preview = client.post('/api/datahub/refine-preview', json=preview_payload)
    assert preview.status_code == 200, preview.get_json()
    assert preview.get_json()['row_count'] == 207
    assert len(preview.get_json()['preview']) == 100
    assert len(list(workspace_context.MANAGED_UPLOAD_ROOT.iterdir())) == 1


    updated_request = save_request(active_workspace, 'refined-update', kind='refined', steps=steps,
                                   source_fingerprint=preview.get_json()['source_fingerprint'],
                                   dataset_id=saved['dataset_id'], expected_revision=1)
    updated = save(client, **updated_request)
    assert save(client, **updated_request) == updated
    assert updated['kind'] == 'refined'
    assert updated['revision'] == 2
    assert updated['lineage'] == {'parent_source_id': original_source['source_id'],
                                   'parent_content_fingerprint': original_source['content_fingerprint'],
                                   'parent_schema_version': original_source['schema_version']}
    assert updated['primary_source_id'] != original_source['source_id']
    assert len(list(workspace_context.MANAGED_UPLOAD_ROOT.iterdir())) == 2

    latest = reopen_in_new_process(saved['dataset_id'], limit=200)
    tail = reopen(app.test_client(), saved['dataset_id'], offset=200, expected_revision=2)
    rows = latest['preview'] + tail['preview']
    assert rows == [{'id': index, 'quantity': index * 3} for index in range(25, 232)]
    assert latest['row_count'] == 207
    assert latest['analysis_context']['source_ids'] == [updated['primary_source_id']]
    assert latest['identity_map']['object_ids'][object_record['object_id']]
    restored = business_objects.list_business_objects(latest['workspace']['workspace_id'])
    assert restored[0]['source_id'] == updated['primary_source_id']
    assert restored[0]['configuration_error'] is None
    assert execute_analysis_context(original_analysis)['dataframe']['units'].tolist() == [index * 3 for index in range(1, 232)]
    assert Path(get_source_private_locator(original_source['source_id'])['path']).read_bytes() == raw


def test_working_refine_stays_private_until_explicit_save_and_reopens_in_full(app):
    client = app.test_client()
    raw = b'id,units\n' + b''.join(f'{index},{index * 3}\n'.encode() for index in range(1, 232))
    uploaded = upload(client, raw)
    workspace = uploaded['workspace']
    apply_request = {
        'workspace_id': workspace['workspace_id'], 'workspace_version': workspace['version'],
        'source_id': workspace['primary_source_id'], 'request_id': 'refine-draft',
        'steps': [{'type': 'rename_columns', 'params': {'mappings': {'units': 'quantity'}}}],
    }
    applied = client.post('/api/datahub/refine-working', json=apply_request)
    assert applied.status_code == 200, applied.get_json()
    edit = applied.get_json()
    assert len(edit['full_data']) == 231
    assert edit['full_data'][-1] == {'id': 231, 'quantity': 693}
    assert client.post('/api/datahub/refine-working', json=apply_request).get_json()['workspace'] == edit['workspace']
    assert client.get('/api/datahub/datasets').get_json() == {'datasets': []}
    saved = save(client, **save_request(edit['workspace'], 'save-refined-draft', kind='current'))
    assert saved['kind'] == 'refined'
    assert saved['lineage']['parent_source_id'] == workspace['primary_source_id']
    assert reopen_in_new_process(saved['dataset_id'])['full_data'] == edit['full_data']
    assert client.delete('/api/datahub').get_json() == {'deleted_count': 1}
    assert client.get('/api/datahub/datasets').get_json() == {'datasets': []}
    assert execute_analysis_context(edit['analysis_context'])['dataframe']['quantity'].tolist()[-1] == 693


def test_refined_save_rolls_back_file_and_catalog_record_and_detects_preview_drift(app, tmp_path):
    client = app.test_client()
    path = tmp_path / 'manual.csv'
    path.write_bytes(b'id,value\n1,5\n')
    client.post('/api/datahub/register', json={'id': 'manual', 'name': 'Manual', 'path': str(path)})
    workspace = reopen(client, 'manual')['workspace']
    steps = [{'type': 'rename_columns', 'params': {'mappings': {'value': 'units'}}}]
    preview = client.post('/api/datahub/refine-preview', json={
        'workspace_id': workspace['workspace_id'], 'workspace_version': workspace['version'], 'source_id': 'manual', 'steps': steps,
    }).get_json()
    payload = save_request(workspace, 'refined', kind='refined', steps=steps, source_fingerprint=preview['source_fingerprint'])
    path.write_bytes(b'id,value\n1,6\n')
    stale = client.post('/api/datahub/saved-datasets', json=payload)
    assert stale.status_code == 409
    assert stale.get_json()['error']['code'] == 'saved_dataset_dependency_changed'
    path.write_bytes(b'id,value\n1,5\n')
    with closing(backend_db.get_db_connection()) as conn, conn:
        conn.execute('''
            CREATE TRIGGER refuse_refine AFTER INSERT ON saved_dataset_operations
            BEGIN SELECT RAISE(FAIL, 'test write failure'); END
        ''')
    assert client.post('/api/datahub/saved-datasets', json=payload).status_code == 500
    assert not list(workspace_context.MANAGED_UPLOAD_ROOT.iterdir())
    with closing(backend_db.get_db_connection()) as conn, conn:
        assert conn.execute('SELECT COUNT(*) FROM datahub_datasets').fetchone()[0] == 1
        assert conn.execute('SELECT COUNT(*) FROM saved_datasets').fetchone()[0] == 0
        assert conn.execute('SELECT COUNT(*) FROM saved_dataset_derivations').fetchone()[0] == 0
        conn.execute('DROP TRIGGER refuse_refine')
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: app.test_client().post('/api/datahub/saved-datasets', json=payload), range(2)))
    assert sorted(response.status_code for response in responses) == [200, 201]
    assert responses[0].get_json()['dataset'] == responses[1].get_json()['dataset']
    assert len(list(workspace_context.MANAGED_UPLOAD_ROOT.iterdir())) == 1
