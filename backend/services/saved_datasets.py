"""Save and open identity-scoped working datasets through Data Hub."""

from contextlib import closing
from hashlib import sha256
import json
from uuid import uuid4

from backend.db.backend_db import get_db_connection
from backend.repositories import saved_dataset_repository as repository
from backend.repositories.source_workspace_repository import (
    get_source,
    get_source_private_locator,
    get_workspace,
    serialize_source,
)
from backend.services.business_objects import list_business_objects
from backend.services.data_catalog_lineage import evaluate_dataset_readiness, is_blocked
from backend.services.dataset_context import safe_json_records
from backend.services.relationship_execution import (
    RelationshipExecutionError,
    execute_analysis_context,
    resolve_active_model_analysis_context,
)
from backend.services.semantic_model import infer_semantic_model_from_dataframe
from backend.services.source_relationships import relationship_source_fingerprints
from backend.services.workspace_context import (
    WorkspaceContextError,
    _source_alias,
    _utc_now,
    build_analysis_context,
    dataframe_schema,
    register_managed_derived_source,
    register_managed_upload,
)
from backend.services.workspace_preparation import (
    build_workspace_capabilities,
    evaluate_refine_dependencies,
    get_workspace_capabilities,
    member_identity,
    parse_qualified_table_name,
    prepare_snapshot_source,
    serialize_preview_records,
)


class SavedDatasetError(ValueError):
    def __init__(self, code, message, status=409, **details):
        super().__init__(message)
        self.code = code
        self.status = status
        self.details = details


class _ConcurrentSaveReplay(Exception):
    def __init__(self, receipt):
        self.receipt = receipt


def _single_source(source, timestamp):
    source_id = source['source_id']
    return {
        'primary_source_id': source_id,
        'workspace_kind': 'general',
        'memberships': [{
            'source_id': source_id, 'alias': _source_alias(source['name']), 'role': 'primary',
            'position': None, 'added_at': timestamp,
        }],
        'relationships': [], 'objects': [],
        'scope': {'source_ids': [source_id], 'relationship_ids': []},
    }


def _request(payload):
    required = {'request_id', 'name', 'kind', 'workspace_id', 'workspace_version', 'source_id'}
    optional = {'dataset_id', 'expected_revision', 'analysis_context', 'steps', 'source_fingerprint'}
    if not isinstance(payload, dict) or not required <= payload.keys() or payload.keys() - required - optional:
        raise SavedDatasetError('invalid_save_request', 'Supply the dataset name, kind, request ID, and workspace and source identities.', 400)
    for key, limit in {'name': 160, 'request_id': 128, 'workspace_id': 128, 'source_id': 256}.items():
        value = payload[key]
        if not isinstance(value, str) or not value.strip() or len(value.strip()) > limit:
            raise SavedDatasetError('invalid_save_request', f'{key} must contain between 1 and {limit} characters.', 400)
    normalized = {**payload, 'name': payload['name'].strip(), 'request_id': payload['request_id'].strip()}
    if payload['kind'] not in ('current', 'source', 'model', 'refined') or type(payload['workspace_version']) is not int or payload['workspace_version'] < 1:
        raise SavedDatasetError('invalid_save_request', 'Supply a supported save kind and a positive workspace version.', 400)
    if {'dataset_id', 'expected_revision'} & payload.keys():
        dataset_id, revision = payload.get('dataset_id'), payload.get('expected_revision')
        if not isinstance(dataset_id, str) or not dataset_id or type(revision) is not int or revision < 1:
            raise SavedDatasetError('invalid_save_request', 'Updates require a saved dataset ID and a positive expected revision.', 400)
    if 'analysis_context' in payload and (payload['kind'] not in ('current', 'model') or not isinstance(payload['analysis_context'], dict)):
        raise SavedDatasetError('invalid_save_request', 'An explicit analysis context is supported for a model save.', 400)
    if payload['kind'] == 'refined':
        if not isinstance(payload.get('steps'), list) or not payload['steps'] or not isinstance(payload.get('source_fingerprint'), str):
            raise SavedDatasetError('invalid_save_request', 'A refined save requires applied steps and their preview source fingerprint.', 400)
    elif 'steps' in payload or 'source_fingerprint' in payload:
        raise SavedDatasetError('invalid_save_request', 'Transformation steps and their source fingerprint are for refined saves.', 400)
    return normalized


def _refine_request(payload, *, require_steps: bool, require_request_id: bool):
    required = {'workspace_id', 'workspace_version', 'source_id', 'steps'}
    optional = set()
    if require_request_id:
        required.add('request_id')
        optional.update({'source_fingerprint', 'analysis_context'})
    if not isinstance(payload, dict) or not required <= payload.keys() or payload.keys() - required - optional:
        message = (
            'Supply workspace ID, version, source ID, transformation steps, and a request ID.'
            if require_request_id
            else 'Supply workspace ID, version, source ID, and transformation steps.'
        )
        raise SavedDatasetError('invalid_refine_request', message, 400)

    limits = {'workspace_id': 128, 'source_id': 256}
    if require_request_id:
        limits['request_id'] = 128
    normalized = dict(payload)
    for key, limit in limits.items():
        value = payload[key]
        if not isinstance(value, str) or not value.strip() or len(value.strip()) > limit:
            raise SavedDatasetError('invalid_refine_request', f'{key} must contain between 1 and {limit} characters.', 400)
        normalized[key] = value.strip()
    if type(payload['workspace_version']) is not int or payload['workspace_version'] < 1:
        raise SavedDatasetError('invalid_refine_request', 'Supply a positive workspace version.', 400)
    steps = payload.get('steps')
    if not isinstance(steps, list) or (require_steps and not steps):
        message = 'Apply requires at least one transformation step.' if require_steps else 'Supply an ordered list of transformation steps.'
        raise SavedDatasetError('invalid_refine_request', message, 400)
    if 'source_fingerprint' in payload and not isinstance(payload['source_fingerprint'], str):
        raise SavedDatasetError('invalid_refine_request', 'source_fingerprint must be a string.', 400)
    if 'analysis_context' in payload and not isinstance(payload['analysis_context'], dict):
        raise SavedDatasetError('invalid_refine_request', 'analysis_context must be a JSON object.', 400)
    return normalized


def _retry(conn, request_id, request_hash):
    existing = repository.get_receipt(conn, request_id)
    if existing is None:
        return None
    if existing['request_hash'] != request_hash:
        raise SavedDatasetError('save_request_reused', 'Use a new request ID for a different save.')
    return json.loads(existing['receipt_json'])


def _current_revision(conn, request):
    if 'dataset_id' not in request:
        return None
    record = repository.get_saved_dataset(conn, request['dataset_id'])
    if record is None:
        raise SavedDatasetError('saved_dataset_not_found', 'The saved dataset was removed.', 404)
    if record['revision'] != request['expected_revision']:
        raise SavedDatasetError('saved_dataset_revision_conflict', 'This dataset was saved again. Reopen it or save a named copy.', current_revision=record['revision'])
    return record


def _working_workspace(conn, request, *, require_primary: bool = True):
    workspace = get_workspace(request['workspace_id'], connection=conn)
    if workspace is None:
        raise SavedDatasetError('workspace_not_found', 'The working dataset could not be found.', 404)
    if workspace['version'] != request['workspace_version']:
        raise SavedDatasetError('workspace_version_conflict', 'Reload the working dataset before saving again.')
    if require_primary:
        if workspace['primary_source_id'] != request['source_id']:
            raise SavedDatasetError('workspace_version_conflict', 'Reload the working dataset before saving again.')
    else:
        member_ids = {member['source_id'] for member in workspace['sources']}
        if request['source_id'] not in member_ids:
            raise SavedDatasetError(
                'source_not_in_workspace',
                f"Source '{request['source_id']}' is not a member of workspace '{workspace['workspace_id']}'.",
            )
    return workspace


def _dependency_error(exc):
    return SavedDatasetError('saved_dataset_dependency_changed', str(exc), source_id=exc.source_id)


def _verify_dependencies(conn, definition):
    try:
        repository.verify_dependencies(conn, definition['dependencies'])
    except repository.DatasetDependencyError as exc:
        raise _dependency_error(exc) from exc


def _capture(conn, workspace, kind):
    if kind == 'model':
        definition = repository.capture_model(conn, workspace)
    else:
        source = get_source(workspace['primary_source_id'], connection=conn)
        definition = _single_source(source, workspace['created_at'])
        definition['workspace_kind'] = workspace.get('workspace_kind', 'general')
    try:
        definition['dependencies'] = {
            member['source_id']: repository.source_dependency(conn, member['source_id'])
            for member in definition['memberships']
        }
    except repository.DatasetDependencyError as exc:
        raise _dependency_error(exc) from exc
    # A working copy may refer to inputs pinned by an earlier save.
    pinned = repository.activation_dependencies(conn, workspace['workspace_id']) or {}
    if any(pinned[source_id] != version for source_id, version in definition['dependencies'].items() if source_id in pinned):
        raise SavedDatasetError('saved_dataset_dependency_changed', 'A pinned source changed. Start with its current source from Data Hub.')
    return definition


def _has_relationships(conn, workspace_id):
    return conn.execute('SELECT 1 FROM workspace_relationships WHERE workspace_id = ? LIMIT 1', (workspace_id,)).fetchone() is not None


def _has_model(conn, workspace):
    return (len(workspace['sources']) > 1 or _has_relationships(conn, workspace['workspace_id']) or conn.execute(
        'SELECT 1 FROM workspace_business_objects WHERE workspace_id = ? LIMIT 1', (workspace['workspace_id'],),
    ).fetchone() is not None)


def _execute(context):
    try:
        return execute_analysis_context(context)
    except RelationshipExecutionError as exc:
        if exc.code == 'multi_source_governance_blocked':
            blocking = next(item['readiness'] for item in exc.diagnostics if item['readiness']['status'] == 'blocked')
            raise SavedDatasetError(exc.code, str(exc), 422, governance_readiness={
                'schema_version': 'multi_source_governance_v1', 'status': 'blocked', 'severity': 'critical',
                'next_action': blocking['next_action'], 'sources': exc.diagnostics,
            }) from exc
        raise SavedDatasetError(exc.code, str(exc), diagnostics=exc.diagnostics) from exc


def _model_scope(request, workspace):
    context = request.get('analysis_context')
    if context is None:
        try:
            context = resolve_active_model_analysis_context(workspace['workspace_id'])
        except RelationshipExecutionError as exc:
            raise SavedDatasetError(exc.code, str(exc), diagnostics=exc.diagnostics) from exc
    if context.get('workspace_id') != workspace['workspace_id'] or context.get('workspace_version') != workspace['version']:
        raise SavedDatasetError('workspace_version_conflict', 'The analysis selection belongs to a different workspace revision.')
    invalid_objects = [item['object_id'] for item in list_business_objects(workspace['workspace_id']) if item['configuration_error']]
    if invalid_objects:
        raise SavedDatasetError('saved_dataset_object_conflict', 'Repair the changed Business Object references before saving this model.', object_ids=invalid_objects)
    return _execute(context)


def _commit_revision(conn, request, request_hash, definition, kind, restored=None):
    current = _current_revision(conn, request)
    timestamp = _utc_now()
    workspace, relationship_ids, object_ids = restored or repository.restore_workspace(conn, request['name'], definition, timestamp)
    activation = {'relationship_ids': relationship_ids, 'object_ids': object_ids}
    return repository.store_revision(conn, {
        'dataset_id': current['dataset_id'] if current else f'saved_{uuid4().hex}',
        'name': request['name'], 'kind': kind, 'revision': current['revision'] + 1 if current else 1,
        'workspace_id': workspace['workspace_id'], 'definition': {**definition, 'activation': activation},
        'created_at': current['created_at'] if current else timestamp, 'updated_at': timestamp,
    }, request['request_id'], request_hash)


def _refine_input(conn, workspace):
    if len(workspace['sources']) != 1 or _has_relationships(conn, workspace['workspace_id']):
        raise SavedDatasetError('preparation_relationships_unsupported', 'Refine requires a working dataset with one source and no relationships.')
    source = get_source(workspace['primary_source_id'], connection=conn)
    definition = _capture(conn, workspace, 'source')
    return source, definition['dependencies'][source['source_id']], repository.capture_objects(conn, workspace['workspace_id'])


def _refine_target(conn, workspace, source_id):
    """Resolve an eligible workspace member and capture the full model snapshot."""
    capabilities = build_workspace_capabilities(conn, workspace)
    member = next((item for item in workspace['sources'] if item['source_id'] == source_id), None)
    member_cap = next((item for item in capabilities['refine_members'] if item['source_id'] == source_id), None)
    if member is None or member_cap is None:
        raise SavedDatasetError(
            'source_not_in_workspace',
            f"Source '{source_id}' is not a member of workspace '{workspace['workspace_id']}'.",
        )
    if not member_cap['eligible']:
        code = member_cap['unavailable_code'] or 'preparation_relationships_unsupported'
        status = 422 if code == 'governance_blocked' else 409
        raise SavedDatasetError(
            code,
            member_cap['unavailable_reason'] or 'This source is unavailable for Power Query preparation.',
            status=status,
        )
    is_multi_table = len(workspace['sources']) > 1 or _has_relationships(conn, workspace['workspace_id'])
    capture_kind = 'model' if is_multi_table else 'source'
    definition = _capture(conn, workspace, capture_kind)
    source = get_source(source_id, connection=conn)
    if source is None:
        raise SavedDatasetError('source_not_found', f"Source '{source_id}' was not found.", 404)
    dependency = definition['dependencies'][source_id]
    objects = definition['objects'] if is_multi_table else repository.capture_objects(conn, workspace['workspace_id'])
    return member, source, dependency, definition, objects, is_multi_table


def _raise_dependency_conflict(dependency_impact):
    broken_relationships = [item['relationship_id'] for item in dependency_impact['relationships'] if item['blocking']]
    broken_objects = [item['object_id'] for item in dependency_impact['business_objects'] if item['blocking']]
    broken_metrics = [item['metric_id'] for item in dependency_impact['metrics'] if item['blocking']]
    if broken_relationships:
        code = 'refine_relationship_conflict'
    elif broken_objects:
        code = 'refine_business_object_conflict'
    elif broken_metrics:
        code = 'refine_metric_conflict'
    else:
        code = 'refine_dependency_conflict'
    messages = [item['message'] for item in dependency_impact['errors'] if item.get('message')]
    summary = ' '.join(messages) if messages else 'These steps conflict with configured model dependencies.'
    raise SavedDatasetError(
        code,
        summary,
        409,
        relationship_ids=broken_relationships,
        object_ids=broken_objects,
        metric_ids=broken_metrics,
        dependencies=dependency_impact['errors'],
        dependency_impact=dependency_impact,
    )


def _prepare_target(
    request,
    workspace,
    source,
    objects,
    *,
    is_multi_table: bool,
    encode_result: bool,
    enforce_dependencies: bool,
):
    try:
        cleaned, encoded, input_row_count, original_frame = prepare_snapshot_source(
            source, request['steps'], encode_result=encode_result,
        )
    except WorkspaceContextError as exc:
        status = 409 if exc.code == 'source_unavailable' else 400
        raise SavedDatasetError(exc.code, str(exc), status) from exc

    input_readiness = evaluate_dataset_readiness(original_frame, source['governance_policy'], operation='manual_cleaning')
    if is_blocked(input_readiness):
        raise SavedDatasetError(
            'governance_blocked',
            'Refine violates the source governance policy.',
            422,
            governance_readiness=input_readiness,
        )
    if cleaned.empty or not len(cleaned.columns):
        raise SavedDatasetError('empty_cleaning_result', 'Adjust the steps so the result contains rows and columns.', 400)
    readiness = evaluate_dataset_readiness(cleaned, source['governance_policy'], operation='manual_cleaning')
    if is_blocked(readiness):
        raise SavedDatasetError('governance_blocked', 'Refine violates the source governance policy.', 422, governance_readiness=readiness)

    dependency_impact, evaluated_by_id = evaluate_refine_dependencies(
        workspace, source, cleaned, original_frame=original_frame,
    )
    if not is_multi_table:
        # Preserve single-source compatibility check for Business Objects referencing relationships or removed fields.
        unsupported_objects = [item['object_id'] for item in objects if (
            item['source_id'] != source['source_id']
            or item['record_key_field'] not in cleaned.columns
            or (item['display_field'] is not None and item['display_field'] not in cleaned.columns)
            or json.loads(item['relationship_ids_json'])
        )]
        if unsupported_objects:
            raise SavedDatasetError(
                'refine_business_object_conflict',
                'These steps would invalidate a Business Object. Keep its configured fields before saving.',
                object_ids=unsupported_objects,
            )
    if enforce_dependencies and dependency_impact['blocking']:
        _raise_dependency_conflict(dependency_impact)

    preview = serialize_preview_records(cleaned, source_kind=source.get('source_kind'))
    return cleaned, encoded, readiness, preview, input_row_count, dependency_impact, evaluated_by_id


def _prepare_refined(request, workspace, source, objects):
    cleaned, encoded, readiness, preview, _, _, _ = _prepare_target(
        request,
        workspace,
        source,
        objects,
        is_multi_table=False,
        encode_result=True,
        enforce_dependencies=True,
    )
    return cleaned, encoded, readiness, preview


def preview_refine(payload: object) -> dict:
    request = _refine_request(payload, require_steps=False, require_request_id=False)
    with closing(get_db_connection()) as conn, conn:
        conn.execute('BEGIN')
        workspace = _working_workspace(conn, request, require_primary=False)
        member, source, dependency, definition, objects, is_multi_table = _refine_target(
            conn, workspace, request['source_id'],
        )
    cleaned, _, readiness, preview, input_row_count, dependency_impact, _ = _prepare_target(
        request,
        workspace,
        source,
        objects,
        is_multi_table=is_multi_table,
        encode_result=bool(request['steps']),
        enforce_dependencies=not is_multi_table,
    )
    with closing(get_db_connection()) as conn, conn:
        conn.execute('BEGIN')
        current = _working_workspace(conn, request, require_primary=False)
        current_target = _refine_target(conn, current, request['source_id'])
        if (current_target[1], current_target[2], current_target[3], current_target[4]) != (source, dependency, definition, objects):
            raise SavedDatasetError('workspace_version_conflict', 'The source changed during preview. Try again.')
    return {
        'workspace_id': workspace['workspace_id'],
        'workspace_version': workspace['version'],
        'target': member_identity(member, source),
        'preview': preview,
        'row_count': len(cleaned),
        'input_row_count': input_row_count,
        'schema': dataframe_schema(cleaned),
        'source_fingerprint': dependency['fingerprint'],
        'governance_readiness': readiness,
        'dependency_impact': dependency_impact,
    }


def _register_refined(request, workspace, source, dependency, objects, publish):
    if 'source_fingerprint' in request and request['source_fingerprint'] != dependency['fingerprint']:
        raise SavedDatasetError('saved_dataset_dependency_changed', 'The source changed after preview. Apply the steps again before saving.')
    cleaned, encoded, readiness, preview = _prepare_refined(request, workspace, source, objects)
    semantic_model = infer_semantic_model_from_dataframe(
        cleaned, source='manual_cleaning', existing_model=source['semantic_model'], preserve_user_metrics=True,
    )
    receipt = None

    def register_revision(conn, derived, derived_workspace):
        nonlocal receipt
        current = _working_workspace(conn, request)
        if _refine_input(conn, current) != (source, dependency, objects):
            raise SavedDatasetError('workspace_version_conflict', 'The source changed while refining. Apply the steps again.')
        lineage = {'parent_source_id': source['source_id'], 'parent_content_fingerprint': dependency['fingerprint'],
                   'parent_schema_version': dependency['schema_version']}
        conn.execute(
            'INSERT INTO saved_dataset_derivations (source_id, lineage_json, recipe_json) VALUES (?, ?, ?)',
            (derived['source_id'], json.dumps(lineage), json.dumps(request['steps'])),
        )
        definition = _capture(conn, derived_workspace, 'source')
        definition['objects'] = [{**item, 'source_id': derived['source_id']} for item in objects]
        object_ids = repository.restore_objects(conn, derived_workspace['workspace_id'], definition['objects'], {})
        conn.execute('INSERT INTO dataset_activation_workspaces VALUES (?, ?)', (
            derived_workspace['workspace_id'], json.dumps(definition['dependencies']),
        ))
        receipt = publish(conn, {**definition, 'lineage': lineage, 'shape': list(cleaned.shape)}, (derived_workspace, {}, object_ids))

    try:
        register_managed_upload(
            file_bytes=encoded, filename='prepared.table.json', dataframe=cleaned, semantic_model=semantic_model,
            governance_policy=readiness['policy'], governance_readiness=readiness, preview=preview,
            before_commit=register_revision,
        )
    except _ConcurrentSaveReplay as replay:
        return replay.receipt, True
    return receipt, False


def _save_refined(request, request_hash, workspace, source, dependency, objects):
    def publish(conn, definition, restored):
        if (previous := _retry(conn, request['request_id'], request_hash)) is not None:
            raise _ConcurrentSaveReplay(previous)
        return _commit_revision(conn, request, request_hash, definition, 'refined', restored)

    return _register_refined(request, workspace, source, dependency, objects, publish)


def _carry_forward_postgres_fks(conn, source, cleaned_columns):
    if source.get('source_kind') != 'sql':
        return None
    locator = get_source_private_locator(source['source_id'], connection=conn) or {}
    foreign_keys = locator.get('postgres_foreign_keys') or []
    valid = [
        fk for fk in foreign_keys
        if all(pair.get('left_field') in cleaned_columns for pair in fk.get('field_pairs') or [])
    ]
    return valid or None


def _validate_submitted_analysis_context(context, workspace, definition):
    if context is None:
        return
    if (
        context.get('workspace_id') != workspace['workspace_id']
        or context.get('workspace_version') != workspace['version']
        or context.get('primary_source_id') != workspace['primary_source_id']
    ):
        raise SavedDatasetError('workspace_version_conflict', 'The analysis selection belongs to a different workspace revision.')
    member_ids = {member['source_id'] for member in definition['memberships']}
    rel_ids = {rel['relationship_id'] for rel in definition['relationships']}
    source_ids = context.get('source_ids')
    relationship_ids = context.get('relationship_ids', [])
    if (
        not isinstance(source_ids, list)
        or not source_ids
        or not set(source_ids).issubset(member_ids)
        or not isinstance(relationship_ids, list)
        or not set(relationship_ids).issubset(rel_ids)
    ):
        raise SavedDatasetError('invalid_refine_request', 'The submitted analysis_context references unknown workspace members or relationships.', 400)


def _remap_working_model_transaction(
    conn,
    *,
    request,
    request_hash,
    workspace,
    source,
    dependency,
    definition,
    objects,
    is_multi_table,
    derived_source,
    evaluated_by_id,
    dependency_impact,
    previous_operation,
):
    if (previous := previous_operation(conn)) is not None:
        raise _ConcurrentSaveReplay(previous)
    current = _working_workspace(conn, request, require_primary=False)
    current_target = _refine_target(conn, current, request['source_id'])
    if current_target[2] != dependency:
        raise SavedDatasetError('saved_dataset_dependency_changed', 'The source changed while refining. Apply the steps again.')
    if (current_target[1], current_target[3], current_target[4]) != (source, definition, objects):
        raise SavedDatasetError('workspace_version_conflict', 'The workspace changed while refining. Apply the steps again.')

    timestamp = _utc_now()
    new_workspace_id = f'ws_{uuid4().hex}'
    target_source_id = source['source_id']
    new_source_id = derived_source['source_id']
    source_id_map = {
        member['source_id']: (new_source_id if member['source_id'] == target_source_id else member['source_id'])
        for member in definition['memberships']
    }
    new_primary_id = source_id_map[definition['primary_source_id']]
    workspace_kind = definition.get('workspace_kind', workspace.get('workspace_kind', 'general'))

    conn.execute(
        '''
        INSERT INTO data_workspaces (workspace_id, name, version, primary_source_id, created_at, updated_at, workspace_kind)
        VALUES (?, ?, 1, ?, ?, ?, ?)
        ''',
        (new_workspace_id, workspace['name'], new_primary_id, timestamp, timestamp, workspace_kind),
    )
    conn.executemany(
        '''
        INSERT INTO workspace_sources (workspace_id, source_id, alias, role, position_json, added_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ''',
        [
            (
                new_workspace_id,
                source_id_map[member['source_id']],
                member['alias'],
                member['role'],
                json.dumps(member['position']) if member['position'] is not None else None,
                member['added_at'],
            )
            for member in definition['memberships']
        ],
    )

    rel_id_map = {}
    for rel in definition['relationships']:
        old_rel_id = rel['relationship_id']
        new_rel_id = f'rel_{uuid4().hex}'
        rel_id_map[old_rel_id] = new_rel_id
        new_left_id = source_id_map[rel['left_source_id']]
        new_right_id = source_id_map[rel['right_source_id']]

        row_params = {
            'execution_mode': 'legacy_merge',
            **rel,
            'relationship_id': new_rel_id,
            'workspace_id': new_workspace_id,
            'left_source_id': new_left_id,
            'right_source_id': new_right_id,
        }
        if old_rel_id in evaluated_by_id and (rel.get('validated_at') or rel.get('is_active')):
            ev = evaluated_by_id[old_rel_id]
            left_src = derived_source if new_left_id == new_source_id else get_source(new_left_id, connection=conn)
            right_src = derived_source if new_right_id == new_source_id else get_source(new_right_id, connection=conn)
            row_params['validation_state'] = ev['validation_state']
            row_params['diagnostics_json'] = json.dumps(ev['diagnostics'])
            row_params['source_fingerprints_json'] = json.dumps(relationship_source_fingerprints(left_src, right_src))
            row_params['validated_at'] = timestamp
            row_params['updated_at'] = timestamp

        conn.execute(
            '''
            INSERT INTO workspace_relationships (
                relationship_id, workspace_id, left_source_id, right_source_id, field_pairs_json,
                cardinality, join_behavior, filter_direction, is_active, is_suggested, is_confirmed,
                validation_state, diagnostics_json, source_fingerprints_json, version, created_at,
                updated_at, validated_at, execution_mode
            ) VALUES (
                :relationship_id, :workspace_id, :left_source_id, :right_source_id, :field_pairs_json,
                :cardinality, :join_behavior, :filter_direction, :is_active, :is_suggested, :is_confirmed,
                :validation_state, :diagnostics_json, :source_fingerprints_json, :version, :created_at,
                :updated_at, :validated_at, :execution_mode
            )
            ''',
            row_params,
        )

    remapped_objects = [
        {**item, 'source_id': source_id_map[item['source_id']]}
        for item in objects
    ]
    obj_id_map = repository.restore_objects(conn, new_workspace_id, remapped_objects, rel_id_map)

    lineage = {
        'parent_source_id': target_source_id,
        'parent_content_fingerprint': dependency['fingerprint'],
        'parent_schema_version': dependency['schema_version'],
    }
    conn.execute(
        'INSERT INTO saved_dataset_derivations (source_id, lineage_json, recipe_json) VALUES (?, ?, ?)',
        (new_source_id, json.dumps(lineage), json.dumps(request['steps'])),
    )

    new_dependencies = {
        source_id_map[sid]: (
            {'fingerprint': derived_source['content_fingerprint'], 'schema_version': derived_source['schema_version']}
            if sid == target_source_id
            else ver
        )
        for sid, ver in definition['dependencies'].items()
    }
    conn.execute(
        'INSERT INTO dataset_activation_workspaces VALUES (?, ?)',
        (new_workspace_id, json.dumps(new_dependencies)),
    )

    submitted_context = request.get('analysis_context')
    remapped_context = None
    if submitted_context is not None:
        new_workspace = get_workspace(new_workspace_id, connection=conn)
        remapped_context = build_analysis_context(
            new_workspace,
            [source_id_map[sid] for sid in submitted_context['source_ids']],
            [rel_id_map[rid] for rid in submitted_context.get('relationship_ids', [])],
        )

    metadata = {
        'replaced_source_id': target_source_id,
        'prepared_source_id': new_source_id,
        'identity_map': {
            'source_ids': source_id_map,
            'relationship_ids': rel_id_map,
            'object_ids': obj_id_map,
        },
        'derivation': {
            **lineage,
            'derived_source_id': new_source_id,
            'recipe': request['steps'],
        },
        'dependency_impact': dependency_impact,
        'remapped_analysis_context': remapped_context,
    }
    conn.execute(
        'INSERT INTO workspace_refine_operations (request_id, request_hash, workspace_id, metadata_json) VALUES (?, ?, ?, ?)',
        (request['request_id'], request_hash, new_workspace_id, json.dumps(metadata)),
    )
    return new_workspace_id, metadata


def apply_refine(payload: object) -> dict:
    request = _refine_request(payload, require_steps=True, require_request_id=True)
    request_hash = _request_hash(request)

    def previous_operation(conn):
        row = conn.execute(
            'SELECT request_hash, workspace_id, metadata_json FROM workspace_refine_operations WHERE request_id = ?',
            (request['request_id'],),
        ).fetchone()
        if row is None:
            return None
        if row['request_hash'] != request_hash:
            raise SavedDatasetError('save_request_reused', 'Use a new request ID for a different Refine operation.')
        metadata = json.loads(row['metadata_json']) if row['metadata_json'] else {}
        return row['workspace_id'], metadata

    with closing(get_db_connection()) as conn, conn:
        conn.execute('BEGIN')
        previous = previous_operation(conn)
        if previous is None:
            workspace = _working_workspace(conn, request, require_primary=False)
            member, source, dependency, definition, objects, is_multi_table = _refine_target(
                conn, workspace, request['source_id'],
            )
            _validate_submitted_analysis_context(request.get('analysis_context'), workspace, definition)
            if 'source_fingerprint' in request and request['source_fingerprint'] != dependency['fingerprint']:
                raise SavedDatasetError('saved_dataset_dependency_changed', 'The source changed after preview. Apply the steps again before saving.')
            postgres_fks = _carry_forward_postgres_fks(conn, source, {field['name'] for field in source['schema']})

    replayed = previous is not None
    if previous is None:
        cleaned, encoded, readiness, preview, _, dependency_impact, evaluated_by_id = _prepare_target(
            request,
            workspace,
            source,
            objects,
            is_multi_table=is_multi_table,
            encode_result=True,
            enforce_dependencies=True,
        )
        _, table_name = parse_qualified_table_name(source)
        is_sql = source.get('source_kind') == 'sql'
        semantic_model = infer_semantic_model_from_dataframe(
            cleaned,
            dataset_name=table_name if is_sql else None,
            source='manual_cleaning',
            existing_model=source['semantic_model'],
            preserve_user_metrics=True,
        )
        cleaned_columns = {str(col) for col in cleaned.columns}
        valid_fks = (
            [
                fk for fk in postgres_fks
                if all(pair.get('left_field') in cleaned_columns for pair in fk.get('field_pairs') or [])
            ]
            if postgres_fks
            else None
        )

        def on_transaction(conn, derived_source):
            return _remap_working_model_transaction(
                conn,
                request=request,
                request_hash=request_hash,
                workspace=workspace,
                source=source,
                dependency=dependency,
                definition=definition,
                objects=objects,
                is_multi_table=is_multi_table,
                derived_source=derived_source,
                evaluated_by_id=evaluated_by_id,
                dependency_impact=dependency_impact,
                previous_operation=previous_operation,
            )

        try:
            workspace_id, metadata = register_managed_derived_source(
                file_bytes=encoded,
                filename=f'{table_name}.table.json' if is_sql else 'prepared.table.json',
                dataframe=cleaned,
                semantic_model=semantic_model,
                governance_policy=readiness['policy'],
                governance_readiness=readiness,
                preview=preview,
                source_kind='sql' if is_sql else 'upload',
                name=source['name'] if is_sql else 'prepared.table.json',
                postgres_foreign_keys=valid_fks,
                on_transaction=on_transaction,
            )
        except _ConcurrentSaveReplay as replay:
            workspace_id, metadata = replay.receipt
            replayed = True
        except WorkspaceContextError as exc:
            raise SavedDatasetError(exc.code, str(exc)) from exc
    else:
        workspace_id, metadata = previous

    new_workspace = get_workspace(workspace_id)
    if new_workspace is None or new_workspace['version'] != 1:
        raise SavedDatasetError('workspace_version_conflict', 'The refined workspace changed. Continue with its current data.')
    primary_source = get_source(new_workspace['primary_source_id'])
    sources = [get_source(item['source_id']) for item in new_workspace['sources']]
    remapped_context = metadata.get('remapped_analysis_context')
    if remapped_context is not None:
        context = remapped_context
    else:
        try:
            context = resolve_active_model_analysis_context(workspace_id)
        except RelationshipExecutionError as exc:
            raise SavedDatasetError(exc.code, str(exc), diagnostics=exc.diagnostics) from exc
    bundle = _execute(context)
    prepared_source_id = metadata.get('prepared_source_id', primary_source['source_id'])
    prepared_source = get_source(prepared_source_id) or primary_source
    capabilities = get_workspace_capabilities(workspace_id)
    return {
        **_workbench_envelope(new_workspace, primary_source, bundle, include_full=True),
        'sources': sources,
        'capabilities': capabilities,
        'prepared_source_id': prepared_source_id,
        'replaced_source_id': metadata.get('replaced_source_id'),
        'prepared_source': prepared_source,
        'identity_map': metadata.get('identity_map'),
        'derivation': metadata.get('derivation'),
        'dependency_impact': metadata.get('dependency_impact'),
        'replayed': replayed,
    }


def _request_hash(request):
    return sha256(json.dumps(request, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def _model_lineage(conn, definition):
    prepared_sources = []
    for member in definition['memberships']:
        row = conn.execute(
            'SELECT lineage_json, recipe_json FROM saved_dataset_derivations WHERE source_id = ?',
            (member['source_id'],),
        ).fetchone()
        if row is None:
            continue
        entry = json.loads(row['lineage_json'])
        member_source = get_source(member['source_id'], connection=conn)
        prepared_sources.append({
            'source_id': member['source_id'],
            'derived_source_id': member['source_id'],
            'alias': member['alias'],
            'name': member_source['name'] if member_source else member['alias'],
            'parent_source_id': entry['parent_source_id'],
            'parent_content_fingerprint': entry['parent_content_fingerprint'],
            'parent_schema_version': entry['parent_schema_version'],
            'recipe': json.loads(row['recipe_json']) if row['recipe_json'] else [],
        })
    return {'prepared_sources': prepared_sources} if prepared_sources else None


def save_dataset(payload: object) -> tuple[dict, bool]:
    request = _request(payload)
    request_hash = _request_hash(request)
    with closing(get_db_connection()) as conn, conn:
        conn.execute('BEGIN')
        if (receipt := _retry(conn, request['request_id'], request_hash)) is not None:
            return receipt, True
        _current_revision(conn, request)
        workspace = _working_workspace(conn, request)
        kind = request['kind']
        if kind == 'current':
            kind = 'model' if _has_model(conn, workspace) else 'source'
        if kind == 'refined':
            source, dependency, objects = _refine_input(conn, workspace)
        else:
            if kind == 'source' and _has_model(conn, workspace):
                raise SavedDatasetError('model_save_required', 'Save the working data as a model to preserve its configuration.')
            definition = _capture(conn, workspace, kind)

    if kind == 'refined':
        return _save_refined(request, request_hash, workspace, source, dependency, objects)
    if kind == 'model':
        bundle = _model_scope(request, workspace)
    else:
        bundle = _execute(build_analysis_context(workspace, [request['source_id']]))
    context = bundle['analysis_context']
    scope = {key: context[key] for key in ('source_ids', 'relationship_ids')}

    with closing(get_db_connection()) as conn, conn:
        conn.execute('BEGIN IMMEDIATE')
        if (receipt := _retry(conn, request['request_id'], request_hash)) is not None:
            return receipt, True
        current_workspace = _working_workspace(conn, request)
        if kind == 'source' and _has_model(conn, current_workspace):
            raise SavedDatasetError('model_save_required', 'The work gained model configuration while saving. Save it as a model.')
        if _capture(conn, current_workspace, kind) != definition:
            raise SavedDatasetError('workspace_version_conflict', 'The working configuration changed while saving. Reload it and try again.')
        if kind == 'model':
            lineage = _model_lineage(conn, definition)
        else:
            lineage_row = conn.execute('SELECT lineage_json FROM saved_dataset_derivations WHERE source_id = ?', (request['source_id'],)).fetchone()
            lineage = json.loads(lineage_row['lineage_json']) if lineage_row else None
            kind = 'refined' if lineage else kind
        return _commit_revision(conn, request, request_hash, {
            **definition, 'scope': scope, 'lineage': lineage, 'shape': list(bundle['dataframe'].shape),
        }, kind), False


def list_datasets() -> list[dict]:
    """Keep named records distinct from their compatible catalog sources."""
    with closing(get_db_connection()) as conn, conn:
        conn.execute('BEGIN')
        named = []
        for row in conn.execute('SELECT * FROM saved_datasets ORDER BY updated_at DESC, dataset_id'):
            record = dict(row)
            record['definition'] = json.loads(record.pop('definition_json'))
            named.append(repository.public_record(record))
        legacy = [
            {'dataset_id': row['id'], 'kind': 'legacy', 'revision': None, **serialize_source(row)}
            for row in repository.list_legacy_catalog_sources(conn)
        ]
    return named + legacy


def delete_saved_dataset(dataset_id: str) -> None:
    with closing(get_db_connection()) as conn, conn:
        if not conn.execute('DELETE FROM saved_datasets WHERE dataset_id = ?', (dataset_id,)).rowcount:
            raise SavedDatasetError('saved_dataset_not_found', 'Saved dataset not found.', 404)


def _recover_original_activation(conn, record, workspace):
    definition = record['definition']
    activation = definition['activation']
    # Older layout reopens left an untouched replacement. Restore the original
    # only when the saved revision identifies it and no replacement state is lost.
    if (workspace is None or workspace['version'] != 1 or workspace['created_at'] <= record['updated_at']
            or activation['object_ids'] or activation['relationship_ids']
            or repository.capture_objects(conn, workspace['workspace_id'])
            or not repository.workspace_matches_saved_model(conn, workspace, definition, {})):
        return None
    original = repository.find_original_activation_with_objects(conn, record)
    if original is None or not repository.workspace_matches_saved_model(conn, original, definition, {}):
        return None
    conn.execute('UPDATE saved_datasets SET workspace_id = ? WHERE dataset_id = ?', (
        original['workspace_id'], record['dataset_id'],
    ))
    return original


def _open_named(conn, record):
    definition = record['definition']
    _verify_dependencies(conn, definition)
    workspace = get_workspace(record['workspace_id'], connection=conn)
    activation = definition['activation']
    workspace = _recover_original_activation(conn, record, workspace) or workspace
    if workspace is not None and workspace['version'] != 1 and not repository.workspace_matches_saved_model(
        conn, workspace, definition, activation['relationship_ids'],
    ):
        workspace = None
    if workspace is not None and activation['object_ids']:
        object_ids = {row['object_id'] for row in conn.execute(
            'SELECT object_id FROM workspace_business_objects WHERE workspace_id = ?', (workspace['workspace_id'],),
        )}
        if not set(activation['object_ids'].values()).issubset(object_ids):
            workspace = None
    if workspace is None:
        workspace, relationships, objects = repository.restore_workspace(conn, record['name'], definition, _utc_now())
        activation = {'relationship_ids': relationships, 'object_ids': objects}
        definition = {**definition, 'activation': activation}
        conn.execute('UPDATE saved_datasets SET workspace_id = ?, definition_json = ? WHERE dataset_id = ?', (
            workspace['workspace_id'], json.dumps(definition), record['dataset_id'],
        ))
    scope = definition['scope']
    context = build_analysis_context(workspace, scope['source_ids'], [
        activation['relationship_ids'][relationship_id] for relationship_id in scope['relationship_ids']
    ])
    return repository.public_record(record), workspace, context, activation


def _open_legacy(conn, dataset_id):
    rows = repository.list_legacy_catalog_sources(conn, dataset_id)
    if not rows:
        raise SavedDatasetError('saved_dataset_not_found', 'Dataset not found in Data Hub.', 404)
    source = serialize_source(rows[0])
    candidates = conn.execute('''
        SELECT workspace.workspace_id FROM data_workspaces workspace
        JOIN workspace_sources member ON member.workspace_id = workspace.workspace_id AND member.source_id = ?
        LEFT JOIN dataset_activation_workspaces activation ON activation.workspace_id = workspace.workspace_id
        WHERE workspace.primary_source_id = ? AND activation.workspace_id IS NULL
          AND (? <> 'sql' OR workspace.workspace_kind <> 'postgres')
        ORDER BY workspace.workspace_id
    ''', (dataset_id, dataset_id, source['source_kind'])).fetchall()
    if len(candidates) > 1:
        raise SavedDatasetError('ambiguous_dataset_workspace', 'This source is primary in multiple workspaces. Save the intended working dataset by name.')
    if candidates:
        workspace = get_workspace(candidates[0]['workspace_id'], connection=conn)
        context = None  # Resolve the current active relationship scope after releasing the write lock.
    else:
        existing = conn.execute('''
            SELECT workspace.workspace_id FROM data_workspaces workspace
            JOIN dataset_activation_workspaces activation ON activation.workspace_id = workspace.workspace_id
            WHERE workspace.primary_source_id = ? AND activation.dependencies_json IS NULL
        ''', (dataset_id,)).fetchone()
        if existing:
            workspace = get_workspace(existing['workspace_id'], connection=conn)
            context = None
        else:
            workspace, _, _ = repository.restore_workspace(conn, source['name'], _single_source(source, _utc_now()), _utc_now())
            context = build_analysis_context(workspace, [dataset_id])
    record = {
        'dataset_id': dataset_id, 'name': source['name'], 'kind': 'legacy', 'revision': None,
        'primary_source_id': dataset_id, 'source_kind': source['source_kind'],
    }
    return record, workspace, context, None


def open_dataset(dataset_id: str, *, offset: int = 0, limit: int = 100, expected_revision: int | None = None, include_full: bool = True) -> dict:
    with closing(get_db_connection()) as conn, conn:
        conn.execute('BEGIN IMMEDIATE')
        saved = repository.get_saved_dataset(conn, dataset_id)
        if expected_revision is not None and (saved is None or saved['revision'] != expected_revision):
            raise SavedDatasetError('saved_dataset_revision_conflict', 'The saved dataset changed. Reopen it to inspect the latest revision.')
        record, workspace, context, identity_map = _open_named(conn, saved) if saved else _open_legacy(conn, dataset_id)
    if context is None:
        try:
            context = resolve_active_model_analysis_context(workspace['workspace_id'])
        except RelationshipExecutionError as exc:
            raise SavedDatasetError(exc.code, str(exc), diagnostics=exc.diagnostics) from exc
    bundle = _execute(context)
    source = get_source(workspace['primary_source_id'])
    if source is None or workspace != get_workspace(workspace['workspace_id']):
        raise SavedDatasetError('workspace_version_conflict', 'The workspace changed while opening. Try again.')
    with closing(get_db_connection()) as conn:
        if saved:
            current = repository.get_saved_dataset(conn, dataset_id)
            if not current or current['revision'] != record['revision'] or current['workspace_id'] != workspace['workspace_id']:
                raise SavedDatasetError('saved_dataset_revision_conflict', 'The saved dataset changed while opening. Try again.')
        capabilities = build_workspace_capabilities(conn, workspace)
        sources = [get_source(member['source_id'], connection=conn) for member in workspace['sources']]
    return {
        **_workbench_envelope(workspace, source, bundle, offset=offset, limit=limit, include_full=include_full),
        'dataset': record,
        'sources': sources,
        'capabilities': capabilities,
        'identity_map': identity_map,
    }


def _workbench_envelope(workspace, source, bundle, *, offset=0, limit=100, include_full=False):
    dataframe = bundle['dataframe']
    preview_frame = dataframe.iloc[offset:offset + limit]
    sql_snapshot = source['source_kind'] == 'sql'
    preview = safe_json_records(preview_frame) if sql_snapshot else json.loads(preview_frame.to_json(orient='records', date_format='iso'))
    envelope = {
        'workspace': workspace, 'source': source, 'analysis_context': bundle['analysis_context'],
        'analysis_lineage': bundle['analysis_lineage'], 'governance_readiness': bundle['governance_readiness'],
        'semantic_model': bundle['semantic_model'], 'schema': dataframe_schema(dataframe),
        'preview': preview, 'data_preview': preview,
        'row_count': len(dataframe), 'offset': offset, 'has_more': offset + limit < len(dataframe),
    }
    if include_full:
        envelope['full_data'] = safe_json_records(dataframe) if sql_snapshot else json.loads(dataframe.to_json(orient='records', date_format='iso'))
    return envelope
