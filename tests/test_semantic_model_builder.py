"""Verify the dataset-scoped semantic model contract with durable fixtures."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from copy import deepcopy
from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys

from flask import Flask
import pytest

from backend.db import backend_db
from backend.repositories.saved_dataset_repository import source_dependency
from backend.repositories.source_workspace_repository import get_source_private_locator
from backend.routes.datahub_routes import datahub_bp
from backend.routes.upload import upload_bp
from backend.services import semantic_model_builder, workspace_context
from backend.utils import global_state


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.setattr(backend_db, 'DB_PATH', str(tmp_path / 'semantic-models.db'))
    monkeypatch.setattr(backend_db, '_SCHEMA_READY', False)
    monkeypatch.setattr(workspace_context, 'MANAGED_UPLOAD_ROOT', tmp_path / 'managed')
    for setter in ('set_uploaded_df', 'set_semantic_model', 'set_governance_state'):
        monkeypatch.setattr(f'backend.routes.upload.{setter}', lambda *args: None)
    app = Flask(__name__)
    app.register_blueprint(datahub_bp)
    app.register_blueprint(upload_bp)
    return app


def _body(response, status=200):
    assert response.status_code == status, response.get_json()
    return response.get_json()


def _path(dataset_id):
    return f'/api/datahub/datasets/{dataset_id}/semantic-models'


def _upload(client, **multipart):
    return _body(client.post('/api/upload', data={
        'file': (BytesIO(b'line_id,region,sales,cost\n1,North,12,4\n2,South,22,8\n'), 'orders.csv'),
        **multipart,
    }))['workspace']


def _save_dataset(client, workspace, request_id, **overrides):
    return _body(client.post('/api/datahub/saved-datasets', json={
        'request_id': request_id, 'name': 'Orders', 'kind': 'source',
        'workspace_id': workspace['workspace_id'], 'workspace_version': workspace['version'],
        'source_id': workspace['primary_source_id'], **overrides,
    }), 201)['dataset']


def _legacy(client, tmp_path, dataset_id, **overrides):
    path = tmp_path / f'{dataset_id}.csv'
    path.write_bytes(b'line_id,region,sales,cost\n1,North,12,4\n2,South,22,8\n')
    _body(client.post('/api/datahub/register', json={
        'id': dataset_id, 'name': 'Imported orders', 'path': str(path), **overrides,
    }), 201)
    return path


def _intent(collection, name='Order margins', **overrides):
    fields = {field['name']: field['field_id'] for field in collection['fields']}
    return {
        'expected_dataset_revision': collection['dataset']['dataset_revision'],
        'expected_dependency': collection['dataset']['dependencies'][0],
        'definition': {
            'name': name, 'fact': {'grain': 'One row per order line', 'key_field_ids': [fields['line_id']]},
            'dimensions': [{'field_id': fields['region'], 'name': 'Region'}],
            'metrics': [
                {'metric_id': 'sales', 'name': 'Sales', 'kind': 'column_aggregation',
                 'field_id': fields['sales'], 'aggregation': 'average', 'unit': 'USD', 'owner': 'Finance'},
                {'metric_id': 'margin', 'name': 'Margin', 'kind': 'derived_formula',
                 'formula': f"[{fields['sales']}] - [{fields['cost']}]", 'aggregation': 'sum'},
                {'metric_id': 'lines', 'name': 'Lines', 'kind': 'count_rows', 'aggregation': 'count'},
            ],
        }, **overrides,
    }


def _state():
    with closing(backend_db.get_db_connection()) as conn:
        tables = ('datahub_datasets', 'data_workspaces', 'saved_datasets', 'semantic_model_revisions', 'semantic_model_operations')
        return {table: [tuple(row) for row in conn.execute(f'SELECT * FROM {table} ORDER BY rowid')] for table in tables}


def test_validate_save_reopen_versions_after_restart_and_keep_other_state(app, monkeypatch):
    client = app.test_client()
    workspace = _upload(client)
    dataset = _save_dataset(client, workspace, 'dataset')
    path = _path(dataset['dataset_id'])
    collection = _body(client.get(path))
    assert collection['dataset']['dataset_revision'] == 1
    assert collection['dataset']['dependencies'][0]['source_id'] == workspace['primary_source_id']
    assert collection['models'] == []
    assert collection['capabilities'] == {
        'mode': 'single_source', 'can_author': True,
        'metric_kinds': ['column_aggregation', 'derived_formula', 'count_rows'],
        'aggregations': ['sum', 'mean', 'min', 'max', 'count', 'nunique'],
    }
    assert all({'field_id', 'name', 'position', 'data_type', 'nullable'} == field.keys() for field in collection['fields'])
    assert collection['suggestions']['sample_rows'] == 2
    assert collection['suggestions']['key_field_ids']
    assert collection['suggestions']['metrics']
    assert 'North' not in json.dumps(collection)
    before = _state()
    active_model = {'id': 'simultaneous-workspace-model'}
    monkeypatch.setattr(global_state, 'semantic_model', active_model)

    intent = _intent(collection, '  Order margins  ')
    validation = _body(client.post(f'{path}/validate', json=intent))
    assert validation['valid'] and validation['diagnostics'] == []
    assert validation['normalized_definition']['name'] == 'Order margins'
    assert validation['normalized_definition']['metrics'][0]['aggregation'] == 'mean'
    assert _state() == before

    first_request = dict(intent, request_id='create-a')
    first = _body(client.post(path, json=first_request), 201)
    model_id = first['model']['model_id']
    assert first['model']['definition'] == validation['normalized_definition']
    assert first['model']['model_revision'] == 1 and first['replayed'] is False
    other = _body(client.post(path, json=_intent(collection, ' Regional KPIs ', request_id='create-b')), 201)['model']
    assert model_id != other['model_id']
    append_request = _intent(
        collection, 'Profit and margins', model_id=model_id, expected_model_revision=1, request_id='append-a',
    )
    second = _body(client.post(path, json=append_request), 201)['model']
    assert second['model_id'] == model_id and second['model_revision'] == 2
    assert _body(client.post(path, json=first_request)) == {'model': first['model'], 'replayed': True}
    assert _body(client.post(path, json=append_request)) == {'model': second, 'replayed': True}
    assert _body(client.post(path, json=dict(first_request, definition=second['definition'])), 409)['error']['code'] == 'semantic_model_request_conflict'
    assert _body(client.post(path, json=dict(append_request, request_id='stale')), 409)['error']['current_model_revision'] == 2
    listing = _body(client.get(path))
    assert {model['model_id']: model['latest_revision'] for model in listing['models']} == {model_id: 2, other['model_id']: 1}
    assert listing['fields'] == collection['fields']
    assert _body(client.get(f'{path}/{model_id}'))['model'] == second
    assert _body(client.get(f'{path}/{model_id}?revision=3'), 404)['error']['code'] == 'semantic_model_not_found'

    result = subprocess.run([sys.executable, '-c', '''
import sys
from flask import Flask
from backend.db import backend_db
from backend.routes.datahub_routes import datahub_bp

backend_db.DB_PATH, url = sys.argv[1:]
app = Flask(__name__)
app.register_blueprint(datahub_bp)
reply = app.test_client().get(url)
assert reply.status_code == 200, reply.get_json()
print(reply.get_data(as_text=True))
''', backend_db.DB_PATH, f'{path}/{model_id}?revision=1'], capture_output=True, text=True, timeout=30)
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == {
        'model': first['model'], 'dependency_readiness': {'status': 'ready', 'code': None, 'message': None},
    }
    after = _state()
    assert all(after[table] == before[table] for table in ('datahub_datasets', 'data_workspaces', 'saved_datasets'))
    assert global_state.get_semantic_model() is active_model


def test_definition_diagnostics_match_save_without_echoing_values(app):
    client = app.test_client()
    dataset = _save_dataset(client, _upload(client), 'dataset')
    path = _path(dataset['dataset_id'])
    collection = _body(client.get(path))
    intent = _intent(collection)
    definition = intent['definition']
    definition['fact']['key_field_ids'] = ['private-value']
    definition['metrics'][0]['field_id'] = definition['dimensions'][0]['field_id']
    formula = definition['metrics'][1]['formula']
    definition['metrics'][1]['formula'] = f'{formula} + danger("private-value")'
    before = _state()
    validated = _body(client.post(f'{path}/validate', json=intent))
    assert not validated['valid'] and validated['normalized_definition'] is None
    assert {(issue['code'], issue['path']) for issue in validated['diagnostics']} == {
        ('unknown_field', '/fact/key_field_ids/0'),
        ('metric_measure_not_numeric', '/metrics/0/field_id'),
        ('invalid_formula', '/metrics/1/formula'),
    }
    error = _body(client.post(path, json=dict(intent, request_id='invalid')), 422)['error']
    assert error['diagnostics'] == validated['diagnostics']
    assert 'private-value' not in json.dumps(error)
    assert _state() == before

    for invalid_formula in (
        f'{formula} + "text"', f'{formula} + v0', f'{formula} // 3', f'{formula} + 1e999', f'{formula} + [ ]',
    ):
        invalid = _intent(collection)
        invalid['definition']['metrics'][1]['formula'] = invalid_formula
        check = _body(client.post(f'{path}/validate', json=invalid))
        assert check['diagnostics'][0]['code'] == 'invalid_formula'

    clean = _intent(collection)
    clean['definition']['fact']['key_field_ids'] = []
    accepted = _body(client.post(f'{path}/validate', json=clean))
    assert accepted['valid'] and accepted['diagnostics'][0]['code'] == 'fact_key_not_declared'


def test_distinguishes_dataset_revisions_and_scopes_model_lookup(app):
    client = app.test_client()
    workspace = _upload(client)
    dataset = _save_dataset(client, workspace, 'first')
    other = _save_dataset(client, workspace, 'another', name='Other catalog record')
    original, other_path = _path(dataset['dataset_id']), _path(other['dataset_id'])
    collection = _body(client.get(original))
    original_intent = _intent(collection, request_id='save')
    model = _body(client.post(original, json=original_intent), 201)['model']
    assert _body(client.get(other_path))['models'] == []
    assert _body(client.get(f"{other_path}/{model['model_id']}"), 404)['error']['code'] == 'semantic_model_not_found'
    conflicting = _intent(_body(client.get(other_path)), request_id='save', model_id=model['model_id'], expected_model_revision=1)
    assert _body(client.post(other_path, json=conflicting), 404)['error']['code'] == 'semantic_model_not_found'

    _save_dataset(client, workspace, 'update', dataset_id=dataset['dataset_id'], expected_revision=1)
    stale = dict(original_intent, request_id='new-save')
    assert _body(client.post(original, json=stale), 409)['error']['current_dataset_revision'] == 2
    assert _body(client.post(original, json=original_intent)) == {'model': model, 'replayed': True}
    assert _body(client.get(f"{original}/{model['model_id']}"))['dependency_readiness']['status'] == 'changed'
    new = _intent(
        _body(client.get(original)), request_id='rebind', model_id=model['model_id'], expected_model_revision=1,
    )
    rebound = _body(client.post(original, json=new), 201)['model']
    assert rebound['model_revision'] == 2 and rebound['dataset']['dataset_revision'] == 2
    assert _body(client.get(f"{original}/{model['model_id']}?revision=1"))['model'] == model
    assert _body(client.get(f"{original}/{model['model_id']}"))['dependency_readiness']['status'] == 'ready'


def test_legacy_fingerprint_drift_missing_and_dataset_deletion(app, tmp_path):
    client = app.test_client()
    file = _legacy(client, tmp_path, 'legacy-orders')
    path = _path('legacy-orders')
    collection = _body(client.get(path))
    assert collection['dataset']['dataset_revision'] is None
    assert collection['dataset']['kind'] == 'legacy'
    intent = _intent(collection, request_id='legacy-save')
    first = _body(client.post(path, json=intent), 201)['model']
    model_path = f"{path}/{first['model_id']}"
    file.write_bytes(file.read_bytes().replace(b'North', b'East'))
    assert _body(client.get(model_path))['dependency_readiness']['status'] == 'changed'
    assert _body(client.post(path, json=dict(intent, request_id='stale-legacy')), 409)['error']['code'] == 'semantic_model_dependency_changed'
    assert _body(client.get(path))['dataset']['dependencies'] != collection['dataset']['dependencies']
    file.unlink()
    missing = _body(client.get(path))
    assert missing['fields'] == [] and missing['models'][0]['model_id'] == first['model_id']
    assert missing['dependency_readiness']['status'] == 'missing'
    assert _body(client.get(model_path))['dependency_readiness']['status'] == 'missing'
    assert _body(client.post(path, json=dict(intent, request_id='missing-legacy')), 409)['error']['code'] == 'semantic_model_dependency_missing'
    assert str(file) not in json.dumps(missing)

    assert client.delete('/api/datahub/legacy-orders').status_code == 200
    assert _body(client.get(path), 404)['error']['code'] == 'semantic_model_dataset_not_found'
    _legacy(client, tmp_path, 'legacy-orders')
    assert _body(client.get(path))['models'] == []


def test_named_pinned_source_does_not_accept_changed_managed_bytes(app):
    client = app.test_client()
    workspace = _upload(client)
    assert _body(client.get(_path(workspace['primary_source_id'])), 404)['error']['code'] == 'semantic_model_dataset_not_found'
    dataset = _save_dataset(client, workspace, 'dataset')
    path = _path(dataset['dataset_id'])
    intent = _intent(_body(client.get(path)), request_id='save')
    model = _body(client.post(path, json=intent), 201)['model']
    source = Path(get_source_private_locator(workspace['primary_source_id'])['path'])
    source.write_bytes(source.read_bytes().replace(b'North', b'East'))
    assert _body(client.get(path))['dependency_readiness']['status'] == 'changed'
    assert _body(client.get(f"{path}/{model['model_id']}"))['dependency_readiness']['status'] == 'changed'
    source.unlink()
    assert _body(client.get(path))['dependency_readiness']['status'] == 'missing'


def test_reports_unsupported_multisource_and_governance_block(app, tmp_path):
    client = app.test_client()
    workspace = _upload(client)
    supported = _save_dataset(client, workspace, 'supported')
    workspace = _upload(
        client, workspace_id=workspace['workspace_id'], workspace_version=str(workspace['version']), alias='secondary',
    )
    multiple = _save_dataset(client, workspace, 'multiple', kind='model', name='Multiple source collection')
    path = _path(multiple['dataset_id'])
    readiness = _body(client.get(path))
    assert readiness['dependency_readiness']['status'] == 'unsupported'
    assert not readiness['capabilities']['can_author']
    intent = _intent(_body(client.get(_path(supported['dataset_id']))))
    assert _body(client.post(f'{path}/validate', json=intent), 422)['error']['code'] == 'semantic_model_dataset_unsupported'

    _legacy(client, tmp_path, 'governed', governance_policy={'required_fields': ['private-column']})
    blocked_path = _path('governed')
    blocked = _body(client.get(blocked_path))
    assert blocked['dependency_readiness']['status'] == 'blocked'
    assert 'private-column' not in json.dumps(blocked)
    assert _body(client.post(f'{blocked_path}/validate', json=dict(intent, expected_dataset_revision=None)), 409)['error']['code'] == 'semantic_model_dependency_changed'
    # Binding the source identity correctly lets the governance result surface.
    with closing(backend_db.get_db_connection()) as conn:
        dependency = {'source_id': 'governed', **source_dependency(conn, 'governed')}
    blocked_intent = dict(intent, expected_dataset_revision=None, expected_dependency=dependency)
    assert _body(client.post(f'{blocked_path}/validate', json=blocked_intent), 422)['error']['code'] == 'semantic_model_governance_blocked'


def test_save_rolls_back_revision_when_receipt_fails_and_allows_retry(app):
    client = app.test_client()
    dataset = _save_dataset(client, _upload(client), 'dataset')
    path = _path(dataset['dataset_id'])
    intent = _intent(_body(client.get(path)), request_id='save')
    before = _state()
    with closing(backend_db.get_db_connection()) as conn, conn:
        conn.execute("""
            CREATE TRIGGER fail_semantic_receipt BEFORE INSERT ON semantic_model_operations
            BEGIN SELECT RAISE(ABORT, 'private write failure'); END
        """)
    failure = _body(client.post(path, json=intent), 500)
    assert failure['error']['code'] == 'semantic_model_unavailable'
    assert 'private write failure' not in json.dumps(failure)
    assert _state() == before
    with closing(backend_db.get_db_connection()) as conn, conn:
        conn.execute('DROP TRIGGER fail_semantic_receipt')
    assert _body(client.post(path, json=intent), 201)['model']['model_revision'] == 1


def test_save_rechecks_dependency_after_definition_validation(app, tmp_path, monkeypatch):
    client = app.test_client()
    file = _legacy(client, tmp_path, 'dataset')
    path = _path('dataset')
    intent = _intent(_body(client.get(path)), request_id='save')
    before = _state()
    validate = semantic_model_builder._DefinitionValidator.validate

    def change_file_after_validation(validator, definition):
        result = validate(validator, definition)
        file.write_bytes(file.read_bytes().replace(b'North', b'East'))
        return result

    monkeypatch.setattr(semantic_model_builder._DefinitionValidator, 'validate', change_file_after_validation)
    failure = _body(client.post(path, json=intent), 409)
    assert failure['error']['code'] == 'semantic_model_dependency_changed'
    assert _state() == before


def test_concurrent_retry_is_exact_and_competing_appends_do_not_overwrite(app):
    client = app.test_client()
    dataset = _save_dataset(client, _upload(client), 'dataset')
    path = _path(dataset['dataset_id'])
    collection = _body(client.get(path))
    intent = _intent(collection, request_id='same')

    def send(body):
        response = app.test_client().post(path, json=body)
        return response.status_code, response.get_json()

    with ThreadPoolExecutor(max_workers=2) as tasks:
        replies = sorted(tasks.map(send, [intent, deepcopy(intent)]))
        assert [status for status, _ in replies] == [200, 201]
        assert replies[0][1]['model'] == replies[1][1]['model']
        model_id = replies[0][1]['model']['model_id']
        appends = [
            _intent(collection, name, request_id=name, model_id=model_id, expected_model_revision=1)
            for name in ('First proposal', 'Second proposal')
        ]
        replies = sorted(tasks.map(send, appends))
    assert [status for status, _ in replies] == [201, 409]
    assert replies[0][1]['model']['model_revision'] == 2
    assert replies[1][1]['error']['current_model_revision'] == 2


def test_malformed_requests_and_revision_parameters_return_safe_errors(app, tmp_path):
    client = app.test_client()
    _legacy(client, tmp_path, 'dataset')
    path = _path('dataset')
    valid = _intent(_body(client.get(path)), request_id='save')
    model = _body(client.post(path, json=valid), 201)['model']
    model_path = f"{path}/{model['model_id']}"
    for revision in ('0', 'false', '1.0', '999999999999999999999999', '1&revision=2'):
        assert _body(client.get(f'{model_path}?revision={revision}'), 400)['error']['code'] == 'invalid_semantic_model_revision'
    for payload in ({}, dict(valid, expected_dataset_revision=True), dict(valid, expected_dependency={}),
                    dict(valid, model_id=model['model_id']), dict(valid, request_id='  ')):
        assert _body(client.post(path, json=payload), 400)['error']['code'] == 'invalid_semantic_model_request'
    assert _body(client.post(path, data='invalid', content_type='application/json'), 400)['error']['code'] == 'invalid_semantic_model_request'
