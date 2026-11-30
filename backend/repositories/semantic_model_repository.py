"""Store immutable semantic model revisions and their retry receipts."""

import json
from sqlite3 import Connection


def list_models(conn: Connection, dataset_id: str) -> list[dict]:
    rows = conn.execute(
        '''
        SELECT revision.body_json
        FROM semantic_model_revisions revision
        JOIN (
            SELECT model_id, MAX(model_revision) latest
            FROM semantic_model_revisions
            WHERE dataset_id = ?
            GROUP BY model_id
        ) model ON model.model_id = revision.model_id AND model.latest = revision.model_revision
        WHERE revision.dataset_id = ?
        ''', (dataset_id, dataset_id),
    )
    models = []
    for row in rows:
        model = json.loads(row['body_json'])
        models.append({
            'model_id': model['model_id'],
            'latest_revision': model['model_revision'],
            'name': model['definition']['name'],
            'saved_at': model['saved_at'],
        })
    return sorted(models, key=lambda model: (model['saved_at'], model['model_id']), reverse=True)


def get_model(conn: Connection, dataset_id: str, model_id: str, revision: int | None) -> dict | None:
    if revision is None:
        row = conn.execute(
            '''
            SELECT body_json FROM semantic_model_revisions
            WHERE dataset_id = ? AND model_id = ?
            ORDER BY model_revision DESC LIMIT 1
            ''', (dataset_id, model_id),
        ).fetchone()
    else:
        row = conn.execute(
            'SELECT body_json FROM semantic_model_revisions WHERE dataset_id = ? AND model_id = ? AND model_revision = ?',
            (dataset_id, model_id, revision),
        ).fetchone()
    return json.loads(row['body_json']) if row else None


def get_retry(conn: Connection, dataset_id: str, request_id: str) -> tuple[str, dict] | None:
    row = conn.execute(
        '''
        SELECT operation.request_hash, revision.body_json
        FROM semantic_model_operations operation
        JOIN semantic_model_revisions revision USING (dataset_id, model_id, model_revision)
        WHERE operation.dataset_id = ? AND operation.request_id = ?
        ''', (dataset_id, request_id),
    ).fetchone()
    return (row['request_hash'], json.loads(row['body_json'])) if row else None


def store_model(conn: Connection, model: dict, request_id: str, request_hash: str) -> None:
    dataset = model['dataset']
    dataset_id = dataset['dataset_id']
    legacy = dataset['dataset_revision'] is None
    key = (dataset_id, model['model_id'], model['model_revision'])
    conn.execute(
        '''
        INSERT INTO semantic_model_revisions
            (dataset_id, model_id, model_revision, saved_dataset_id, legacy_source_id, body_json)
        VALUES (?, ?, ?, ?, ?, ?)
        ''', (*key, None if legacy else dataset_id, dataset_id if legacy else None, json.dumps(model)),
    )
    conn.execute(
        '''
        INSERT INTO semantic_model_operations
            (dataset_id, model_id, model_revision, request_id, request_hash)
        VALUES (?, ?, ?, ?, ?)
        ''', (*key, request_id, request_hash),
    )
