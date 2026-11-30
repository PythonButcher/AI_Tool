"""Validate and version named models without activating a working dataset."""

from contextlib import closing
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
from sqlite3 import Connection
from uuid import uuid4

import pandas as pd

from backend.db.backend_db import get_db_connection
from backend.repositories import saved_dataset_repository, semantic_model_repository
from backend.repositories.source_workspace_repository import get_source, get_source_private_locator
from backend.services.data_catalog_lineage import GovernancePolicyError, evaluate_dataset_readiness, is_blocked
from backend.services.dataset_context import read_dataset_file
from backend.services.metric_resolver import MetricResolutionError, MetricResolver
from backend.services.semantic_model import extract_formula_columns, infer_semantic_model_from_dataframe
from backend.services.workspace_context import _utc_now, dataframe_schema


MAX_FIELDS = 250
MAX_METRICS = 100
SUGGESTION_SAMPLE_ROWS = 200
MAX_REVISION = 2**53 - 1
METRIC_KINDS = ('column_aggregation', 'derived_formula', 'count_rows')
AGGREGATIONS = ('sum', 'mean', 'min', 'max', 'count', 'nunique')
NUMERIC_AGGREGATIONS = frozenset(('sum', 'mean', 'min', 'max'))
READINESS = {
    'ready': (None, None),
    'missing': ('semantic_model_dependency_missing', 'The dataset source is missing or cannot be read.'),
    'changed': ('semantic_model_dependency_changed', 'The source content or schema changed. Reload the dataset before saving.'),
    'unsupported': ('semantic_model_dataset_unsupported', 'Choose a dataset backed by one source without saved relationships.'),
    'blocked': ('semantic_model_governance_blocked', 'The source governance policy blocks semantic model authoring.'),
}
SUPPORTED_SOURCE_SUFFIXES = {'.csv', '.xls', '.xlsx', '.json', '.geojson'}
EMPTY_SUGGESTIONS = {'sample_rows': 0, 'key_field_ids': [], 'dimensions': [], 'metrics': []}


class SemanticModelError(ValueError):
    def __init__(self, code: str, message: str, status: int, **details):
        super().__init__(message)
        self.code = code
        self.status = status
        self.details = details


def _readiness(status: str, message: str | None = None) -> dict:
    code, default_message = READINESS[status]
    return {'status': status, 'code': code, 'message': message or default_message}


def _dataset(conn: Connection, dataset_id: str) -> tuple[dict, str | None, dict | None]:
    record = saved_dataset_repository.get_saved_dataset(conn, dataset_id)
    if record:
        definition = record['definition']
        dataset = {
            'dataset_id': dataset_id, 'dataset_revision': record['revision'],
            'name': record['name'], 'kind': record['kind'], 'dependencies': [],
        }
        source_id = definition['primary_source_id']
        if ([item['source_id'] for item in definition['memberships']] != [source_id]
                or definition['relationships']
                or definition['scope'] != {'source_ids': [source_id], 'relationship_ids': []}):
            return dataset, None, None
        return dataset, source_id, definition['dependencies'][source_id]

    source = get_source(dataset_id, connection=conn)
    if source is None or (source['locator_kind'] == 'managed_file' and source['source_kind'] != 'sql'):
        raise SemanticModelError('semantic_model_dataset_not_found', 'Dataset not found in Data Hub.', 404)
    return {
        'dataset_id': dataset_id, 'dataset_revision': None,
        'name': source['name'], 'kind': 'legacy', 'dependencies': [],
    }, dataset_id, None


def _source_context(
    conn: Connection, source_id: str | None, pinned: dict | None, *, expected: dict | None = None,
) -> tuple[dict, dict | None, pd.DataFrame | None]:
    if source_id is None:
        return _readiness('unsupported'), None, None
    source = get_source(source_id, connection=conn)
    if source is None:
        return _readiness('missing'), None, None
    locator = get_source_private_locator(source_id, connection=conn)
    path = Path(locator['path'].strip('"').strip("'"))
    try:
        content = path.read_bytes()
    except (OSError, ValueError):
        return _readiness('missing'), None, None

    fingerprint = f'sha256:{sha256(content).hexdigest()}'
    version = {'fingerprint': fingerprint, 'schema_version': source['schema_version']}
    dependency = {'source_id': source_id, **version}
    if ((pinned is not None and pinned != version)
            or (source['content_fingerprint'] and source['content_fingerprint'] != fingerprint)
            or (expected is not None and expected != dependency)):
        return _readiness('changed'), None, None
    if path.suffix.lower() not in SUPPORTED_SOURCE_SUFFIXES:
        return _readiness('unsupported', 'The source must use a supported tabular file format.'), None, None

    try:
        # Parse exactly the bytes whose fingerprint is attached to the revision.
        frame = read_dataset_file(BytesIO(content), filename=path.name)
    except Exception:
        # Each supported reader has its own exceptions, which may include locators or values.
        return _readiness('missing', 'The dataset source could not be parsed as a supported table.'), None, None
    names = [str(column) for column in frame.columns]
    if len(names) > MAX_FIELDS or len(set(names)) != len(names) or any(not name.strip() for name in names):
        return _readiness('unsupported', f'Use a table with at most {MAX_FIELDS} distinct, nonempty field names.'), None, None
    frame.columns = names
    try:
        policy_readiness = evaluate_dataset_readiness(frame, source['governance_policy'], operation='semantic_model_authoring')
    except (GovernancePolicyError, TypeError, ValueError):
        return _readiness('blocked', 'The source governance policy could not be evaluated.'), None, None
    if is_blocked(policy_readiness):
        return _readiness('blocked'), None, None
    return _readiness('ready'), dependency, frame


def _field_ids(source_id: str, frame: pd.DataFrame) -> dict[str, str]:
    return {
        f"field_{sha256(json.dumps([source_id, name]).encode()).hexdigest()[:32]}": name
        for name in frame.columns
    }


def _authoring_fields(frame: pd.DataFrame, field_ids: dict[str, str]) -> list[dict]:
    schema = dataframe_schema(frame)
    return [{'field_id': field_id, **field} for field_id, field in zip(field_ids, schema, strict=True)]


def _suggestions(sample: pd.DataFrame, field_ids: dict[str, str]) -> dict:
    try:
        inferred = infer_semantic_model_from_dataframe(sample, source='semantic_model_builder')
    except (TypeError, ValueError):
        # Some nested legacy fields cannot be profiled. Manual authoring still
        # has the measured schema and validates against the actual source.
        return EMPTY_SUGGESTIONS
    by_name = {name: field_id for field_id, name in field_ids.items()}
    metrics = []
    for metric in inferred['metrics'][:MAX_METRICS]:
        field_id = by_name.get(metric['field'])
        aggregation = MetricResolver.normalize_aggregation(metric['default_aggregation'] or '')
        if field_id and aggregation:
            metrics.append({
                'metric_id': f'metric_{field_id}', 'name': metric['label'], 'kind': 'column_aggregation',
                'field_id': field_id, 'aggregation': aggregation,
            })
    return {
        'sample_rows': len(sample),
        'key_field_ids': [by_name[name] for name in inferred['entities'][0]['key_candidates']],
        'dimensions': [{'field_id': by_name[item['field']], 'name': item['label']} for item in inferred['dimensions']],
        'metrics': metrics,
    }


def list_models(dataset_id: str) -> dict:
    with closing(get_db_connection()) as conn, conn:
        conn.execute('BEGIN')
        dataset, source_id, pinned = _dataset(conn, dataset_id)
        readiness, dependency, frame = _source_context(conn, source_id, pinned)
        models = semantic_model_repository.list_models(conn, dataset_id)
    fields, suggestions = [], EMPTY_SUGGESTIONS
    if frame is not None:
        dataset['dependencies'] = [dependency]
        field_ids = _field_ids(source_id, frame)
        fields = _authoring_fields(frame, field_ids)
        suggestions = _suggestions(frame.head(SUGGESTION_SAMPLE_ROWS), field_ids)
    return {
        'dataset': dataset, 'capabilities': {
            'mode': 'single_source', 'can_author': frame is not None,
            'metric_kinds': METRIC_KINDS, 'aggregations': AGGREGATIONS,
        },
        'fields': fields, 'suggestions': suggestions, 'models': models, 'dependency_readiness': readiness,
    }


def revision_number(value: object) -> bool:
    return type(value) is int and 1 <= value <= MAX_REVISION


def _model_not_found() -> SemanticModelError:
    return SemanticModelError('semantic_model_not_found', 'Model revision not found for this dataset.', 404)


def read_model(dataset_id: str, model_id: str, revision: int | None) -> dict:
    with closing(get_db_connection()) as conn, conn:
        conn.execute('BEGIN')
        dataset, source_id, pinned = _dataset(conn, dataset_id)
        model = semantic_model_repository.get_model(conn, dataset_id, model_id, revision)
        if model is None:
            raise _model_not_found()
        if model['dataset']['dataset_revision'] != dataset['dataset_revision']:
            readiness = _readiness('changed', 'This model was saved against another dataset revision.')
        else:
            readiness, _, _ = _source_context(conn, source_id, pinned, expected=model['dataset']['dependencies'][0])
    return {'model': model, 'dependency_readiness': readiness}


def _parse_request(payload: object, *, save: bool) -> dict:
    required = {'expected_dataset_revision', 'expected_dependency', 'definition'}
    optional = set()
    if save:
        required.add('request_id')
        optional.update(('model_id', 'expected_model_revision'))
    invalid = SemanticModelError('invalid_semantic_model_request', 'Supply a definition and the expected dataset and source identity.', 400)
    if not isinstance(payload, dict) or not required <= payload.keys() or payload.keys() - (required | optional):
        raise invalid
    revision, dependency = payload['expected_dataset_revision'], payload['expected_dependency']
    if revision is not None and not revision_number(revision):
        raise invalid
    if (not isinstance(dependency, dict) or dependency.keys() != {'source_id', 'fingerprint', 'schema_version'}
            or not isinstance(dependency['source_id'], str) or not dependency['source_id']
            or not isinstance(dependency['fingerprint'], str) or not re.fullmatch(r'sha256:[0-9a-f]{64}', dependency['fingerprint'])
            or not revision_number(dependency['schema_version'])):
        raise invalid
    if save:
        request_id = payload['request_id']
        if (not isinstance(request_id, str) or not request_id.strip() or len(request_id) > 128
                or not request_id.isprintable()):
            raise SemanticModelError('invalid_semantic_model_request', 'Supply a nonempty request ID of at most 128 characters.', 400)
        if optional & payload.keys() and (
            not optional <= payload.keys() or not isinstance(payload['model_id'], str)
            or not re.fullmatch(r'sm_[0-9a-f]{32}', payload['model_id'])
            or not revision_number(payload['expected_model_revision'])
        ):
            raise SemanticModelError('invalid_semantic_model_request', 'To append, supply a model ID and a positive expected model revision.', 400)
    return payload


def _validation_input(conn: Connection, target: tuple[dict, str | None, dict | None], payload: dict) -> pd.DataFrame:
    dataset, source_id, pinned = target
    if dataset['dataset_revision'] != payload['expected_dataset_revision']:
        raise SemanticModelError(
            'semantic_model_dataset_revision_conflict', 'The dataset revision changed. Reload the dataset.', 409,
            current_dataset_revision=dataset['dataset_revision'],
        )
    readiness, dependency, frame = _source_context(conn, source_id, pinned, expected=payload['expected_dependency'])
    if frame is None:
        status = 422 if readiness['status'] in {'unsupported', 'blocked'} else 409
        raise SemanticModelError(readiness['code'], readiness['message'], status)
    dataset['dependencies'] = [dependency]
    return frame


class _DefinitionValidator:
    def __init__(self, frame: pd.DataFrame, field_ids: dict[str, str]):
        self.frame = frame
        self.fields = field_ids
        self.diagnostics: list[dict] = []
        self.numeric_fields: dict[str, bool] = {}

    def report(self, code: str, path: str, message: str, severity: str = 'error') -> None:
        self.diagnostics.append({'code': code, 'severity': severity, 'message': message, 'path': path})

    def shape(self, value: object, path: str, required: set[str], optional: set[str]) -> bool:
        if isinstance(value, dict) and required <= value.keys() <= required | optional:
            return True
        self.report('invalid_shape', path, 'Supply the required properties and use only supported properties.')
        return False

    def text(self, value: object, path: str, limit: int, *, optional: bool = False) -> str:
        if isinstance(value, str) and len(value.strip()) <= limit and (optional or value.strip()):
            return value.strip()
        self.report('invalid_text', path, f'Supply text of at most {limit} characters.')
        return ''

    def items(self, value: object, path: str, limit: int) -> list:
        if isinstance(value, list) and len(value) <= limit:
            return value
        self.report('invalid_list', path, f'Supply a list with at most {limit} entries.')
        return []

    def field(self, value: object, path: str) -> str | None:
        if isinstance(value, str) and value in self.fields:
            return value
        self.report('unknown_field', path, 'Choose a field from the selected dataset.')
        return None

    def distinct(self, value: str | None, seen: set[str], code: str, path: str, message: str) -> None:
        if value:
            if value in seen:
                self.report(code, path, message)
            seen.add(value)

    def fact(self, value: object) -> dict:
        path = '/fact'
        if not self.shape(value, path, {'grain', 'key_field_ids'}, set()):
            return {}
        keys, seen = [], set()
        for i, item in enumerate(self.items(value['key_field_ids'], f'{path}/key_field_ids', MAX_FIELDS)):
            item_path = f'{path}/key_field_ids/{i}'
            key = self.field(item, item_path)
            self.distinct(key, seen, 'duplicate_field', item_path, 'Choose each key field once.')
            keys.append(key)
        if value['key_field_ids'] == []:
            self.report('fact_key_not_declared', f'{path}/key_field_ids', 'No fact key is declared.', 'warning')
        return {'grain': self.text(value['grain'], f'{path}/grain', 160), 'key_field_ids': keys}

    def dimensions(self, value: object) -> list[dict]:
        normalized, seen = [], set()
        for i, item in enumerate(self.items(value, '/dimensions', MAX_FIELDS)):
            path = f'/dimensions/{i}'
            if not self.shape(item, path, {'field_id', 'name'}, {'description'}):
                continue
            field_id = self.field(item['field_id'], f'{path}/field_id')
            self.distinct(field_id, seen, 'duplicate_field', f'{path}/field_id', 'Define one dimension per field.')
            normalized.append({
                'field_id': field_id, 'name': self.text(item['name'], f'{path}/name', 120),
                **self.metadata(item, path, {'description': 1000}),
            })
        return normalized

    def metadata(self, item: dict, path: str, limits: dict[str, int]) -> dict:
        return {
            key: self.text(item.get(key, ''), f'{path}/{key}', limit, optional=True)
            for key, limit in limits.items()
        }

    def metrics(self, value: object) -> list[dict]:
        normalized, ids, names = [], set(), set()
        required = {'metric_id', 'name', 'kind', 'aggregation'}
        metadata_limits = {'description': 1000, 'unit': 80, 'owner': 120}
        for i, item in enumerate(self.items(value, '/metrics', MAX_METRICS)):
            path = f'/metrics/{i}'
            if not self.shape(item, path, required, {*metadata_limits, 'aliases', 'field_id', 'formula'}):
                continue
            metric_id = item['metric_id']
            if not isinstance(metric_id, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,79}', metric_id):
                self.report('invalid_metric_id', f'{path}/metric_id', 'Use 1 to 80 letters, digits, underscores or hyphens for the metric ID.')
                metric_id = None
            name = self.text(item['name'], f'{path}/name', 120)
            self.distinct(metric_id, ids, 'duplicate_metric_id', f'{path}/metric_id', 'Give each metric a distinct ID.')
            self.distinct(name.casefold(), names, 'duplicate_metric_name', f'{path}/name', 'Give each metric a distinct name.')
            aliases = [
                self.text(alias, f'{path}/aliases/{j}', 120)
                for j, alias in enumerate(self.items(item.get('aliases', []), f'{path}/aliases', 25))
            ]
            normalized.append({
                'metric_id': metric_id, 'name': name, 'aliases': aliases,
                **self.metadata(item, path, metadata_limits), **self.expression(item, path),
            })
        return normalized

    def expression(self, item: dict, path: str) -> dict:
        kind = item['kind']
        if kind not in METRIC_KINDS:
            self.report('unsupported_metric_kind', f'{path}/kind', 'Choose a supported metric kind.')
            return {}
        expected_fields = {'column_aggregation': {'field_id'}, 'derived_formula': {'formula'}, 'count_rows': set()}
        if item.keys() & {'field_id', 'formula'} != expected_fields[kind]:
            self.report('invalid_metric_input', path, 'Supply the source field or formula required by this metric kind.')
            return {}
        aggregation = item['aggregation']
        aggregation = MetricResolver.normalize_aggregation(aggregation.strip()) if isinstance(aggregation, str) else None
        if aggregation is None or (kind == 'count_rows' and aggregation != 'count'):
            self.report('unsupported_aggregation', f'{path}/aggregation', 'Choose an aggregation supported by this metric kind.')
        normalized = {'kind': kind, 'aggregation': aggregation}
        if kind == 'column_aggregation':
            field_path = f'{path}/field_id'
            field_id = self.field(item['field_id'], field_path)
            self.check_numeric(field_id, aggregation, field_path)
            normalized['field_id'] = field_id
        if kind == 'derived_formula':
            formula_path = f'{path}/formula'
            formula = self.text(item['formula'], formula_path, 1024)
            normalized['formula'] = formula
            if formula:
                self.check_formula(formula, aggregation, formula_path)
        return normalized

    def check_formula(self, formula: str, aggregation: str | None, path: str) -> None:
        try:
            MetricResolver.validate_formula(formula)
        except MetricResolutionError:
            self.report('invalid_formula', path, 'Use arithmetic with numeric constants and bracketed field IDs.')
            return
        for reference in extract_formula_columns(formula):
            field_id = self.field(reference, path)
            self.check_numeric(field_id, aggregation, path)

    def check_numeric(self, field_id: str | None, aggregation: str | None, path: str) -> None:
        if field_id is None or aggregation not in NUMERIC_AGGREGATIONS:
            return
        if field_id not in self.numeric_fields:
            self.numeric_fields[field_id] = bool(
                pd.to_numeric(self.frame[self.fields[field_id]], errors='coerce').notna().any()
            )
        if not self.numeric_fields[field_id]:
            self.report('metric_measure_not_numeric', path, 'The selected aggregation requires a field with usable numeric values.')

    def validate(self, value: object) -> dict:
        definition = None
        if self.shape(value, '/', {'name', 'fact', 'dimensions', 'metrics'}, {'description'}):
            definition = {
                'name': self.text(value['name'], '/name', 120), **self.metadata(value, '', {'description': 1000}),
                'fact': self.fact(value['fact']), 'dimensions': self.dimensions(value['dimensions']),
                'metrics': self.metrics(value['metrics']),
            }
        valid = not any(diagnostic['severity'] == 'error' for diagnostic in self.diagnostics)
        return {'valid': valid, 'normalized_definition': definition if valid else None, 'diagnostics': self.diagnostics}


def validate_model(dataset_id: str, body: object) -> dict:
    payload = _parse_request(body, save=False)
    with closing(get_db_connection()) as conn, conn:
        conn.execute('BEGIN')
        target = _dataset(conn, dataset_id)
        frame = _validation_input(conn, target, payload)
        return _DefinitionValidator(frame, _field_ids(target[1], frame)).validate(payload['definition'])


def _next_revision(conn: Connection, dataset_id: str, payload: dict) -> tuple[str, int]:
    if 'model_id' not in payload:
        return f'sm_{uuid4().hex}', 1
    model = semantic_model_repository.get_model(conn, dataset_id, payload['model_id'], None)
    if model is None:
        raise _model_not_found()
    revision = model['model_revision']
    if revision != payload['expected_model_revision']:
        raise SemanticModelError(
            'semantic_model_revision_conflict', 'The model has a newer revision. Reopen it before saving.', 409,
            current_model_revision=revision,
        )
    return model['model_id'], revision + 1


def save_model(dataset_id: str, body: object) -> tuple[dict, bool]:
    payload = _parse_request(body, save=True)
    try:
        intent = json.dumps(payload, sort_keys=True, separators=(',', ':'), allow_nan=False)
    except (RecursionError, ValueError) as exc:
        raise SemanticModelError('invalid_semantic_model_request', 'Supply a valid JSON model request.', 400) from exc
    request_hash = sha256(intent.encode()).hexdigest()

    with closing(get_db_connection()) as conn, conn:
        conn.execute('BEGIN IMMEDIATE')
        target = _dataset(conn, dataset_id)
        dataset, source_id, _ = target
        retry = semantic_model_repository.get_retry(conn, dataset_id, payload['request_id'])
        if retry:
            prior_hash, model = retry
            if request_hash != prior_hash:
                raise SemanticModelError('semantic_model_request_conflict', 'This request ID belongs to a different save.', 409)
            return model, True

        model_id, revision = _next_revision(conn, dataset_id, payload)
        frame = _validation_input(conn, target, payload)
        result = _DefinitionValidator(frame, _field_ids(source_id, frame)).validate(payload['definition'])
        if not result['valid']:
            raise SemanticModelError(
                'invalid_semantic_model_definition', 'Correct the semantic model validation errors before saving.',
                422, diagnostics=result['diagnostics'],
            )
        try:
            observed = saved_dataset_repository.source_dependency(conn, source_id)
        except saved_dataset_repository.DatasetDependencyError as exc:
            readiness = _readiness('changed')
            raise SemanticModelError(readiness['code'], readiness['message'], 409) from exc
        if {'source_id': source_id, **observed} != dataset['dependencies'][0]:
            readiness = _readiness('changed')
            raise SemanticModelError(readiness['code'], readiness['message'], 409)
        model = {
            'model_id': model_id, 'model_revision': revision, 'dataset': dataset,
            'definition': result['normalized_definition'], 'saved_at': _utc_now(),
        }
        semantic_model_repository.store_model(conn, model, payload['request_id'], request_hash)
        return model, False
