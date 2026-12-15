import json
import sqlite3
from threading import Lock


DB_PATH = 'backend/db/database.db'
_SCHEMA_LOCK = Lock()
_SCHEMA_READY = False


def _ensure_schema(conn):
    # Foreign-key enforcement is connection-local in SQLite. Enabling it here
    # protects workspace membership without changing callers of this module.
    conn.execute('PRAGMA foreign_keys = ON')
    conn.execute(
        '''
        CREATE TABLE IF NOT EXISTS datahub_datasets (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            path TEXT NOT NULL,
            uploadedAt TEXT,
            numRows INTEGER DEFAULT 0,
            numCols INTEGER DEFAULT 0,
            schema_json TEXT,
            preview_json TEXT,
            semantic_model_json TEXT,
            governance_policy_json TEXT,
            governance_readiness_json TEXT
        )
        '''
    )

    existing_columns = {
        row[1]
        for row in conn.execute('PRAGMA table_info(datahub_datasets)').fetchall()
    }
    if 'semantic_model_json' not in existing_columns:
        conn.execute('ALTER TABLE datahub_datasets ADD COLUMN semantic_model_json TEXT')
    if 'governance_policy_json' not in existing_columns:
        conn.execute('ALTER TABLE datahub_datasets ADD COLUMN governance_policy_json TEXT')
    if 'governance_readiness_json' not in existing_columns:
        conn.execute('ALTER TABLE datahub_datasets ADD COLUMN governance_readiness_json TEXT')
    source_columns = {
        'source_kind': "TEXT NOT NULL DEFAULT 'catalog'",
        'locator_kind': "TEXT NOT NULL DEFAULT 'legacy_path'",
        'locator_json': 'TEXT',
        'content_fingerprint': 'TEXT',
        'schema_version': 'INTEGER NOT NULL DEFAULT 1',
        'created_at': 'TEXT',
        'updated_at': 'TEXT',
    }
    for column_name, column_definition in source_columns.items():
        if column_name not in existing_columns:
            conn.execute(
                f'ALTER TABLE datahub_datasets ADD COLUMN {column_name} {column_definition}'
            )

    conn.execute(
        '''
        CREATE TABLE IF NOT EXISTS data_workspaces (
            workspace_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            version INTEGER NOT NULL DEFAULT 1,
            primary_source_id TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            workspace_kind TEXT NOT NULL DEFAULT 'general',
            postgres_model_deleted INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY (primary_source_id) REFERENCES datahub_datasets(id) ON DELETE SET NULL
        )
        '''
    )
    workspace_columns = {row[1] for row in conn.execute('PRAGMA table_info(data_workspaces)')}
    if 'workspace_kind' not in workspace_columns:
        conn.execute("ALTER TABLE data_workspaces ADD COLUMN workspace_kind TEXT NOT NULL DEFAULT 'general'")
    if 'postgres_model_deleted' not in workspace_columns:
        conn.execute('ALTER TABLE data_workspaces ADD COLUMN postgres_model_deleted INTEGER NOT NULL DEFAULT 0')
    conn.execute(
        '''
        CREATE TABLE IF NOT EXISTS workspace_sources (
            workspace_id TEXT NOT NULL,
            source_id TEXT NOT NULL,
            alias TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('primary', 'lookup', 'context')),
            position_json TEXT,
            added_at TEXT NOT NULL,
            PRIMARY KEY (workspace_id, source_id),
            UNIQUE (workspace_id, alias),
            FOREIGN KEY (workspace_id) REFERENCES data_workspaces(workspace_id) ON DELETE CASCADE,
            FOREIGN KEY (source_id) REFERENCES datahub_datasets(id) ON DELETE CASCADE
        )
        '''
    )
    conn.execute(
        '''
        CREATE INDEX IF NOT EXISTS idx_workspace_sources_source_id
        ON workspace_sources (source_id)
        '''
    )
    conn.execute(
        '''
        CREATE TABLE IF NOT EXISTS workspace_relationships (
            relationship_id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL,
            left_source_id TEXT NOT NULL,
            right_source_id TEXT NOT NULL,
            field_pairs_json TEXT NOT NULL,
            cardinality TEXT NOT NULL CHECK (
                cardinality IN ('one_to_one', 'one_to_many', 'many_to_one', 'many_to_many')
            ),
            join_behavior TEXT NOT NULL CHECK (
                join_behavior IN ('inner', 'left', 'right', 'full')
            ),
            execution_mode TEXT NOT NULL DEFAULT 'legacy_merge' CHECK (
                execution_mode IN ('legacy_merge', 'semantic')
            ),
            filter_direction TEXT NOT NULL CHECK (
                filter_direction IN ('none', 'left_to_right', 'right_to_left', 'both')
            ),
            is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
            is_suggested INTEGER NOT NULL DEFAULT 0 CHECK (is_suggested IN (0, 1)),
            is_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (is_confirmed IN (0, 1)),
            validation_state TEXT NOT NULL CHECK (
                validation_state IN ('unvalidated', 'valid', 'invalid', 'stale', 'blocked')
            ),
            diagnostics_json TEXT NOT NULL DEFAULT '[]',
            source_fingerprints_json TEXT NOT NULL DEFAULT '{}',
            version INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            validated_at TEXT,
            FOREIGN KEY (workspace_id) REFERENCES data_workspaces(workspace_id) ON DELETE CASCADE,
            FOREIGN KEY (left_source_id) REFERENCES datahub_datasets(id) ON DELETE CASCADE,
            FOREIGN KEY (right_source_id) REFERENCES datahub_datasets(id) ON DELETE CASCADE,
            CHECK (left_source_id <> right_source_id),
            CHECK (is_active = 0 OR (is_confirmed = 1 AND validation_state = 'valid'))
        )
        '''
    )
    relationship_columns = {row[1] for row in conn.execute('PRAGMA table_info(workspace_relationships)')}
    if 'execution_mode' not in relationship_columns:
        conn.execute("""
            ALTER TABLE workspace_relationships ADD COLUMN execution_mode
            TEXT NOT NULL DEFAULT 'legacy_merge' CHECK (execution_mode IN ('legacy_merge', 'semantic'))
        """)
    conn.execute(
        '''
        CREATE INDEX IF NOT EXISTS idx_workspace_relationships_workspace
        ON workspace_relationships (workspace_id, created_at, relationship_id)
        '''
    )
    conn.execute(
        '''
        CREATE INDEX IF NOT EXISTS idx_workspace_relationships_sources
        ON workspace_relationships (left_source_id, right_source_id)
        '''
    )

    # Keep broken references visible in saved definitions after catalog or model edits.
    conn.execute(
        '''
        CREATE TABLE IF NOT EXISTS workspace_business_objects (
            object_id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL,
            display_name TEXT NOT NULL,
            source_id TEXT NOT NULL,
            record_key_field TEXT NOT NULL,
            display_field TEXT,
            relationship_ids_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY (workspace_id) REFERENCES data_workspaces(workspace_id) ON DELETE CASCADE
        )
        '''
    )
    conn.execute(
        '''
        CREATE INDEX IF NOT EXISTS idx_workspace_business_objects_workspace
        ON workspace_business_objects (workspace_id, created_at, object_id)
        '''
    )

    conn.execute(
        '''
        CREATE TABLE IF NOT EXISTS decision_assets (
            asset_id TEXT PRIMARY KEY,
            schema_version TEXT NOT NULL,
            title TEXT NOT NULL,
            created_at TEXT NOT NULL,
            decision_output_json TEXT NOT NULL,
            graph_state_json TEXT,
            dataset_label TEXT NOT NULL,
            readiness_state TEXT NOT NULL,
            truth_boundary TEXT NOT NULL,
            archived_at TEXT
        )
        '''
    )
    decision_asset_columns = {
        row[1]
        for row in conn.execute('PRAGMA table_info(decision_assets)').fetchall()
    }
    if 'archived_at' not in decision_asset_columns:
        conn.execute('ALTER TABLE decision_assets ADD COLUMN archived_at TEXT')
    conn.execute(
        '''
        CREATE INDEX IF NOT EXISTS idx_decision_assets_created_at
        ON decision_assets (created_at DESC)
        '''
    )

    conn.execute('''
        CREATE TABLE IF NOT EXISTS workspace_preparation_commits (
            preparation_id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL,
            receipt_json TEXT NOT NULL,
            FOREIGN KEY (workspace_id) REFERENCES data_workspaces(workspace_id) ON DELETE CASCADE
        )
    ''')
    conn.execute('''
        CREATE TABLE IF NOT EXISTS saved_datasets (
            dataset_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            kind TEXT NOT NULL CHECK (kind IN ('source', 'model', 'refined')),
            revision INTEGER NOT NULL CHECK (revision > 0),
            workspace_id TEXT NOT NULL,
            definition_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
    ''')
    conn.execute('''
        CREATE TABLE IF NOT EXISTS saved_dataset_operations (
            request_id TEXT PRIMARY KEY,
            request_hash TEXT NOT NULL,
            dataset_id TEXT NOT NULL REFERENCES saved_datasets(dataset_id) ON DELETE CASCADE,
            receipt_json TEXT NOT NULL
        )
    ''')
    conn.execute('''
        CREATE TABLE IF NOT EXISTS dataset_activation_workspaces (
            workspace_id TEXT PRIMARY KEY REFERENCES data_workspaces(workspace_id) ON DELETE CASCADE,
            dependencies_json TEXT
        )
    ''')
    conn.execute('''
        CREATE TABLE IF NOT EXISTS saved_dataset_derivations (
            source_id TEXT PRIMARY KEY REFERENCES datahub_datasets(id) ON DELETE CASCADE,
            lineage_json TEXT NOT NULL,
            recipe_json TEXT
        )
    ''')
    derivation_columns = {row[1] for row in conn.execute('PRAGMA table_info(saved_dataset_derivations)')}
    if 'recipe_json' not in derivation_columns:
        conn.execute('ALTER TABLE saved_dataset_derivations ADD COLUMN recipe_json TEXT')
    conn.execute('''
        CREATE TABLE IF NOT EXISTS workspace_refine_operations (
            request_id TEXT PRIMARY KEY,
            request_hash TEXT NOT NULL,
            workspace_id TEXT NOT NULL REFERENCES data_workspaces(workspace_id) ON DELETE CASCADE,
            metadata_json TEXT
        )
    ''')
    refine_op_columns = {row[1] for row in conn.execute('PRAGMA table_info(workspace_refine_operations)')}
    if 'metadata_json' not in refine_op_columns:
        conn.execute('ALTER TABLE workspace_refine_operations ADD COLUMN metadata_json TEXT')
    conn.execute('''
        CREATE TABLE IF NOT EXISTS semantic_model_revisions (
            dataset_id TEXT NOT NULL,
            model_id TEXT NOT NULL,
            model_revision INTEGER NOT NULL CHECK (model_revision > 0),
            saved_dataset_id TEXT REFERENCES saved_datasets(dataset_id) ON DELETE CASCADE,
            legacy_source_id TEXT REFERENCES datahub_datasets(id) ON DELETE CASCADE,
            body_json TEXT NOT NULL,
            PRIMARY KEY (dataset_id, model_id, model_revision),
            CHECK (
                (saved_dataset_id IS NOT NULL AND saved_dataset_id = dataset_id AND legacy_source_id IS NULL)
                OR (legacy_source_id IS NOT NULL AND legacy_source_id = dataset_id AND saved_dataset_id IS NULL)
            )
        )
    ''')
    conn.execute('CREATE INDEX IF NOT EXISTS idx_semantic_models_saved_dataset ON semantic_model_revisions(saved_dataset_id)')
    conn.execute('CREATE INDEX IF NOT EXISTS idx_semantic_models_legacy_source ON semantic_model_revisions(legacy_source_id)')
    conn.execute('''
        CREATE TABLE IF NOT EXISTS semantic_model_operations (
            dataset_id TEXT NOT NULL,
            request_id TEXT NOT NULL,
            request_hash TEXT NOT NULL,
            model_id TEXT NOT NULL,
            model_revision INTEGER NOT NULL,
            PRIMARY KEY (dataset_id, request_id),
            FOREIGN KEY (dataset_id, model_id, model_revision)
                REFERENCES semantic_model_revisions(dataset_id, model_id, model_revision) ON DELETE CASCADE
        )
    ''')
    conn.execute('''
        CREATE INDEX IF NOT EXISTS idx_semantic_model_operation_revision
        ON semantic_model_operations(dataset_id, model_id, model_revision)
    ''')
    conn.commit()


def get_db_connection():
    global _SCHEMA_READY

    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute('PRAGMA foreign_keys = ON')

    if not _SCHEMA_READY:
        with _SCHEMA_LOCK:
            if not _SCHEMA_READY:
                _ensure_schema(conn)
                _SCHEMA_READY = True

    return conn


def get_dataset_record(dataset_id):
    if not dataset_id:
        return None

    conn = get_db_connection()
    try:
        row = conn.execute(
            'SELECT * FROM datahub_datasets WHERE id = ?',
            (dataset_id,),
        ).fetchone()
        return row
    finally:
        conn.close()


def update_dataset_semantic_model(dataset_id, semantic_model):
    if not dataset_id:
        return False

    conn = get_db_connection()
    try:
        cursor = conn.cursor()
        cursor.execute(
            'UPDATE datahub_datasets SET semantic_model_json = ? WHERE id = ?',
            (json.dumps(semantic_model) if semantic_model is not None else None, dataset_id),
        )
        conn.commit()
        return cursor.rowcount > 0
    finally:
        conn.close()
