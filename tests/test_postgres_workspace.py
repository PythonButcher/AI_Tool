"""Verify projected PostgreSQL snapshots through the governed HTTP workflow."""

from io import BytesIO
import os
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from uuid import uuid4

from flask import Flask
import psycopg
from psycopg import sql

from backend.db import backend_db
from backend.repositories import source_workspace_repository
from backend.routes.datahub_routes import datahub_bp
from backend.routes.data_workspaces import data_workspaces_bp
from backend.routes.decision_chat import decision_chat_bp
from backend.routes.ml_studio import ml_studio_bp
from backend.routes.semantic_metrics import semantic_metrics_bp
from backend.routes.source_relationships import source_relationships_bp
from backend.routes.sql_fetch import sql_fetch_bp
from backend.routes.upload import upload_bp
from backend.services import postgres_workspace, workspace_context
from backend.services.dataset_context import load_datahub_dataset
from backend.services.metric_resolver import MetricResolver
from backend.services.relationship_execution import execute_analysis_context, resolve_active_model_analysis_context


def app_client(storage=None):
    app = Flask(__name__)
    app.config['TESTING'] = True
    if storage is not None:
        app.config.update(ML_STUDIO_DATABASE_PATH=storage / 'ml.sqlite', ML_STUDIO_ARTIFACT_ROOT=storage / 'artifacts')
        app.register_blueprint(ml_studio_bp)
    for blueprint in (sql_fetch_bp, datahub_bp, data_workspaces_bp, decision_chat_bp,
                      semantic_metrics_bp, source_relationships_bp, upload_bp):
        app.register_blueprint(blueprint)
    return app.test_client()


class PostgresRequestTests(unittest.TestCase):
    def test_invalid_selection_and_preview_limit_are_rejected_before_connecting(self):
        client = app_client()
        with patch.object(psycopg, 'connect', side_effect=AssertionError('Unexpected connection')):
            response = client.post('/api/postgres/workspaces', json={
                'name': 'Orders', 'tables': [{'schema': 'public', 'table': 'orders', 'columns': ['id', 'id']}],
            })
            self.assertEqual(response.status_code, 400)
            self.assertEqual(response.json['error']['code'], 'invalid_postgres_request')
            self.assertEqual(client.post('/api/preview', json={'table': 'orders', 'limit': None}).status_code, 400)

    def test_connection_failures_are_redacted(self):
        with patch.object(psycopg, 'connect', side_effect=psycopg.OperationalError('secret detail')):
            response = app_client().post('/api/postgres/databases', json={
                'host': '127.0.0.1', 'user': 'fixture', 'password': 'secret detail',
            })
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json['error']['code'], 'postgres_connect_failed')
        self.assertNotIn('secret detail', response.get_data(as_text=True))


@unittest.skipUnless(os.getenv('AI_TOOL_DISPOSABLE_PG_PORT'), 'Requires an explicitly disposable loopback PostgreSQL cluster')
class PostgresWorkspaceIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        port = int(os.environ['AI_TOOL_DISPOSABLE_PG_PORT'])
        token = uuid4().hex
        database, reader = f'pg_review_{token}', f'fixture_reader_{token}'
        admin = {'host': '127.0.0.1', 'port': port, 'dbname': 'postgres', 'user': 'pgfixture', 'connect_timeout': 5}
        with psycopg.connect(**admin, autocommit=True) as conn:
            conn.execute(sql.SQL('CREATE DATABASE {}').format(sql.Identifier(database)))
            conn.execute(sql.SQL('CREATE ROLE {} LOGIN').format(sql.Identifier(reader)))
            conn.execute(sql.SQL('ALTER ROLE {} SET default_transaction_read_only = on').format(sql.Identifier(reader)))
        with psycopg.connect(**{**admin, 'dbname': database}) as conn:
            conn.execute('CREATE SCHEMA sales')
            conn.execute('CREATE TABLE sales.orders (id bigint, customer_id bigint, revenue numeric(12, 2), internal_note text, paid boolean, ordered_at timestamptz)')
            conn.execute("""INSERT INTO sales.orders VALUES
                (9223372036854775806, 1, 10, 'private', true, '2026-01-01 12:00+00'),
                (2, 2, 25, 'private', null, null), (3, null, 40, 'private', false, null)""")
            conn.execute('CREATE TABLE sales."Customer List" (id bigint, segment text)')
            conn.execute("INSERT INTO sales.\"Customer List\" VALUES (1,'Retail'), (2,'Enterprise')")
            conn.execute('CREATE TABLE sales.unrelated (revenue integer)')
            conn.execute('INSERT INTO sales.unrelated VALUES (9000)')
            conn.execute('CREATE TABLE sales.hidden (id int)')
            conn.execute(sql.SQL('GRANT USAGE ON SCHEMA sales TO {}').format(sql.Identifier(reader)))
            conn.execute(sql.SQL('GRANT SELECT (id, customer_id, revenue, paid, ordered_at) ON sales.orders TO {}').format(sql.Identifier(reader)))
            conn.execute(sql.SQL('GRANT SELECT ON sales."Customer List", sales.unrelated TO {}').format(sql.Identifier(reader)))
            conn.execute('CREATE TABLE public.case_status (case_status_id integer PRIMARY KEY, status_name text UNIQUE)')
            conn.execute('''CREATE TABLE public.cases (
                case_id integer PRIMARY KEY, case_status_id integer REFERENCES public.case_status,
                UNIQUE (case_status_id, case_id))''')
            conn.execute('''CREATE TABLE public.payments (
                payment_id integer PRIMARY KEY, case_id integer REFERENCES public.cases,
                payment_amount numeric(12, 2) NOT NULL)''')
            conn.execute('''CREATE TABLE public.status_history (
                history_case integer, history_status integer,
                FOREIGN KEY (history_status, history_case) REFERENCES public.cases (case_status_id, case_id))''')
            conn.execute("INSERT INTO public.case_status VALUES (1, 'Open'), (2, 'Closed'), (3, 'Archived')")
            conn.execute("INSERT INTO public.cases SELECT id, 1 + (id % 2) FROM generate_series(1, 2484) id")
            conn.execute("INSERT INTO public.cases VALUES (2485, NULL)")
            conn.execute("INSERT INTO public.payments VALUES (1, 1, 10.25), (2, 1, 19.75), (3, 2, 35), (4, 3, 20), (5, 2485, 15.50), (6, NULL, 9.50)")
            conn.execute("INSERT INTO public.status_history VALUES (1, 2), (2, 1)")
            conn.execute(sql.SQL('GRANT SELECT ON ALL TABLES IN SCHEMA public TO {}').format(sql.Identifier(reader)))
        cls.settings = {'host': admin['host'], 'port': port, 'dbname': database, 'user': reader, 'sslmode': 'disable'}

    def setUp(self):
        tmp = self.enterContext(TemporaryDirectory())
        self.enterContext(patch.object(backend_db, 'DB_PATH', str(Path(tmp) / 'catalog.sqlite')))
        self.enterContext(patch.object(backend_db, '_SCHEMA_READY', False))
        self.storage = Path(tmp) / 'snapshots'
        self.app_storage = Path(tmp)
        self.enterContext(patch.object(workspace_context, 'MANAGED_UPLOAD_ROOT', self.storage))
        self.enterContext(patch.object(postgres_workspace, 'set_uploaded_df'))
        self.enterContext(patch.object(postgres_workspace, 'set_semantic_model'))
        self.enterContext(patch.object(postgres_workspace, 'set_governance_state'))
        self.enterContext(patch('backend.services.chat_model_router._create_client', side_effect=AssertionError('Unexpected model call')))
        self.client = app_client(self.app_storage)
        self.orders = {'schema': 'sales', 'table': 'orders'}
        self.customers = {'schema': 'sales', 'table': 'Customer List'}
        self.payload = {
            'connection': self.settings,
            'name': 'Sales model',
            'tables': [self.customers, {**self.orders, 'columns': ['id', 'customer_id', 'revenue', 'paid', 'ordered_at']}],
            'primary': self.orders,
        }

    def request(self, method, url, status=200, **kwargs):
        response = self.client.open(url, method=method, **kwargs)
        self.assertEqual(response.status_code, status, response.json)
        return response.json

    def chat(self, workspace_id, message, expected):
        body = self.request('POST', '/api/decision/chat/turns', json={
            'user_message': message, 'workspace_id': workspace_id, 'model_mode': 'auto', 'requested_mode': 'explore',
            'dataset': [{'revenue': 9999}],
        })
        self.assertEqual(body['model_routing']['selected_mode'], 'local')
        self.assertIsNone(body['model_routing']['attempted_model'])
        answer = next(artifact for artifact in body['artifacts'] if artifact['type'] == 'answer')
        self.assertEqual(answer['content']['summary']['value'], expected)
        return body, answer

    def test_delete_saved_model_by_id_preserves_other_models_and_snapshots(self):
        first = self.request('POST', '/api/postgres/workspaces', 201, json=self.payload)
        second = self.request('POST', '/api/postgres/workspaces', 201, json=self.payload)
        upload = self.request('POST', '/api/upload', data={'file': (BytesIO(b'id,total\n1,10\n'), 'manual.csv')})
        first_id = first['workspace']['workspace_id']
        second_id = second['workspace']['workspace_id']
        upload_id = upload['workspace']['workspace_id']
        path = f'/api/postgres/workspaces/{first_id}'

        with patch.object(psycopg, 'connect', side_effect=AssertionError('Unexpected PostgreSQL connection')):
            self.assertEqual(self.client.delete(path).status_code, 204)
            self.assertEqual(self.client.delete(path).status_code, 204)
            self.assertEqual(self.request('POST', f'{path}/open', 404)['error']['code'], 'postgres_workspace_not_found')
            self.assertEqual(self.request('DELETE', f'/api/postgres/workspaces/{upload_id}', 404)['error']['code'],
                             'postgres_workspace_not_found')
            self.assertEqual(self.request('DELETE', '/api/postgres/workspaces/absent', 404)['error']['code'],
                             'postgres_workspace_not_found')
            listed = self.request('GET', '/api/postgres/workspaces')['workspaces']
            self.assertEqual([model['workspace_id'] for model in listed], [second_id])
            self.assertEqual(self.request('POST', f'/api/postgres/workspaces/{second_id}/open')['full_data'], second['full_data'])

        self.assertEqual(source_workspace_repository.get_workspace(first_id), first['workspace'])
        self.assertIsNotNone(source_workspace_repository.get_workspace(upload_id))
        self.assertEqual(len(load_datahub_dataset(first['source']['source_id'])['dataframe']), len(first['full_data']))

    def test_discover_import_relationship_and_reopen_without_connection(self):
        catalog = self.request('POST', '/api/postgres/databases', json=self.settings)
        self.assertIn(self.settings['dbname'], catalog['databases'])
        tables = self.request('POST', '/api/postgres/tables', json=self.settings)['tables']
        tables = [item for item in tables if item['schema'] == 'sales']
        self.assertEqual({item['table'] for item in tables}, {'orders', 'Customer List', 'unrelated'})
        orders_metadata = next(item for item in tables if item['table'] == 'orders')
        self.assertEqual([item['name'] for item in orders_metadata['columns']], ['id', 'customer_id', 'revenue', 'paid', 'ordered_at'])
        old = self.request('POST', '/api/upload', data={'file': (BytesIO(b'id,revenue\n1,1000\n'), 'old.csv')})
        saved = self.request('POST', '/api/postgres/workspaces', 201, json=self.payload)
        workspace, primary = saved['workspace'], saved['source']
        workspace_id, left_id, right_id = workspace['workspace_id'], primary['source_id'], saved['sources'][1]['source_id']
        self.assertNotEqual(workspace_id, old['workspace']['workspace_id'])
        self.assertEqual(workspace['primary_source_id'], left_id)
        self.assertEqual([item['source_kind'] for item in saved['sources']], ['sql', 'sql'])
        self.assertEqual(primary['semantic_model']['dataset']['id'], left_id)
        self.assertEqual(saved['full_data'][0]['id'], '9223372036854775806')
        self.assertEqual(load_datahub_dataset(left_id)['dataframe'].iloc[0]['id'], 9223372036854775806)
        self.assertIsNone(saved['full_data'][1]['paid'])
        self.assertIn('2026-01-01T12:00:00', saved['full_data'][0]['ordered_at'])
        self.assertEqual(saved['analysis_context']['source_ids'], [left_id])
        self.assertEqual(saved['analysis_context']['workspace_version'], workspace['version'])
        self.assertNotIn('internal_note', str(saved))
        self.assertNotIn(self.settings['user'], str(saved))
        self.assertNotIn('private_path', str(saved))
        self.assertEqual(len(list(self.storage.glob('*.table.json'))), 2)

        with psycopg.connect(**self.settings) as conn:
            inner = conn.execute('SELECT sum(revenue) FROM sales.orders o JOIN sales."Customer List" c ON o.customer_id = c.id').fetchone()[0]
            left = conn.execute('SELECT sum(revenue) FROM sales.orders o LEFT JOIN sales."Customer List" c ON o.customer_id = c.id').fetchone()[0]
            retail = conn.execute('SELECT sum(revenue) FROM sales.orders o JOIN sales."Customer List" c ON o.customer_id = c.id WHERE c.segment = %s', ('Retail',)).fetchone()[0]
        self.assertEqual((inner, left, retail), (35, 75, 10))

        # From this point all operations must resolve the saved snapshots.
        with patch.object(psycopg, 'connect', side_effect=AssertionError('Snapshot reconnected')):
            current, _ = self.chat(workspace_id, 'Show total revenue', 75)
            self.assertEqual(current['analysis_context']['relationship_ids'], [])
            base = f'/api/data-workspaces/{workspace_id}/relationships'
            relation = self.request('POST', base, 201, json={
                'left_source_id': left_id, 'right_source_id': right_id,
                'field_pairs': [{'left_field': 'customer_id', 'right_field': 'id'}],
                'cardinality': 'many_to_one', 'join_behavior': 'inner',
            })['relationship']
            path = f'{base}/{relation["relationship_id"]}'
            validated = self.request('POST', f'{path}/validate')['relationship']
            self.assertEqual(validated['validation_state'], 'valid')
            self.assertFalse(validated['is_active'])
            active = self.request('PATCH', path, json={
                'version': validated['version'], 'is_confirmed': True, 'is_active': True,
            })['relationship']
            self.assertTrue(active['is_active'])
            self.chat(workspace_id, 'Show total revenue', inner)
            updated = self.request('PATCH', path, json={'version': active['version'], 'join_behavior': 'left'})['relationship']
            active = self.request('PATCH', path, json={
                'version': updated['version'], 'is_confirmed': True, 'is_active': True,
            })['relationship']
            self.chat(workspace_id, 'Show total revenue', left)

            self.client = app_client(self.app_storage)
            self.assertEqual([item['workspace_id'] for item in self.request('GET', '/api/postgres/workspaces')['workspaces']], [workspace_id])
            reopened = self.request('POST', f'/api/postgres/workspaces/{workspace_id}/open')
            self.assertEqual(reopened['workspace']['workspace_id'], workspace_id)
            self.assertGreater(reopened['workspace']['version'], workspace['version'])
            self.assertEqual(reopened['full_data'], saved['full_data'])
            self.assertEqual(self.request('GET', '/api/datahub/list'), [])
            self.assertEqual(self.request('GET', '/api/datahub/datasets'), {'datasets': []})
            rows = self.request('POST', '/api/datahub/fetch_rows', json={'dataset_ids': [right_id]})['datasets'][right_id]['data']
            self.assertEqual({row['segment'] for row in rows}, {'Retail', 'Enterprise'})
            turn, answer = self.chat(workspace_id, 'Show total revenue for Retail segment', retail)
            self.assertEqual(turn['analysis_context']['source_ids'], [left_id, right_id])
            self.assertEqual(turn['analysis_context']['workspace_version'], reopened['workspace']['version'])
            self.assertEqual(turn['analysis_context']['relationship_ids'], [active['relationship_id']])
            lineage = turn['analysis_lineage']
            self.assertEqual(lineage, answer['analysis_lineage'])
            self.assertEqual(lineage['relationships'][0]['source_fingerprints'], active['source_fingerprints'])
            self.assertEqual(answer['content']['filters'][0]['value'], 'Retail')
            metric = self.request('POST', '/api/semantic-metrics/resolve', json={
                'dataset_ref': {'source': 'datahub', 'dataset_id': left_id},
                'metric_id': next(item['id'] for item in primary['semantic_model']['metrics']
                                  if item['expression'].get('column') == 'revenue'),
            })
            self.assertEqual(metric['summary']['value'], left)
            ml_input = {key: turn['analysis_context'][key] for key in
                        ('workspace_id', 'workspace_version', 'source_ids', 'relationship_ids')}
            ml_snapshot = self.request('POST', '/api/ml-studio/v1/snapshots', 201, json=ml_input)['snapshot']
            self.assertEqual(ml_snapshot['source_ids'], [left_id, right_id])
            self.assertEqual(ml_snapshot['relationship_ids'], [active['relationship_id']])
            self.assertEqual(self.request('POST', '/api/datahub/register', 409, json={'id': left_id, 'name': 'Overwrite', 'path': 'wrong.csv'})['error'],
                             'A managed PostgreSQL source cannot be overwritten through path registration.')

    def test_court_relationship_workflow_matches_postgres_after_reopen(self):
        self._assert_court_workflow('payments')

    def test_court_workflow_matches_postgres_with_status_as_primary(self):
        self._assert_court_workflow('case_status')

    def test_court_import_infers_cases_even_when_the_picker_prefills_status(self):
        cases = {'schema': 'public', 'table': 'cases'}
        status = {'schema': 'public', 'table': 'case_status'}
        imported = self.request('POST', '/api/postgres/workspaces', 201, json={
            'connection': self.settings, 'name': 'Court cases', 'tables': [status, cases], 'primary': status,
        })

        workspace_id = imported['workspace']['workspace_id']
        reopened = self.request('POST', f'/api/postgres/workspaces/{workspace_id}/open')
        for model in (imported, reopened):
            self.assertEqual(model['source']['name'], 'public.cases')
            self.assertEqual(model['workspace']['primary_source_id'], model['source']['source_id'])
            self.assertEqual(model['analysis_context']['primary_source_id'], model['source']['source_id'])
            self.assertEqual(
                [(member['alias'], member['role']) for member in model['workspace']['sources']],
                [('cases', 'primary'), ('case_status', 'lookup')],
            )
            self.assertEqual(len(model['full_data']), 2485)

    def test_automatic_primary_uses_lookup_paths_before_row_count_or_selection_order(self):
        cases = {'schema': 'public', 'table': 'cases', 'columns': ['case_id']}
        payments = {'schema': 'public', 'table': 'payments', 'columns': ['payment_id', 'payment_amount']}
        for tables in ([cases, payments], [payments, cases]):
            with self.subTest(tables=tables):
                imported = self.request('POST', '/api/postgres/workspaces', 201, json={
                    'connection': self.settings, 'name': 'Payment activity', 'tables': tables,
                })
                self.assertEqual(imported['source']['name'], 'public.payments')
                self.assertEqual(len(imported['full_data']), 6)
                workspace_id = imported['workspace']['workspace_id']
                self.assertEqual(self.request('POST', f'/api/data-workspaces/{workspace_id}/relationship-candidates')['candidates'], [])

    def _assert_court_workflow(self, primary_table):
        payments, cases, status = [
            {'schema': 'public', 'table': name} for name in ('payments', 'cases', 'case_status')
        ]
        tables = [payments, status, cases] if primary_table == 'case_status' else [status, payments, cases]
        imported = self.request('POST', '/api/postgres/workspaces', 201, json={
            'connection': self.settings, 'name': 'court_cms',
            'tables': tables, 'primary': {'schema': 'public', 'table': primary_table},
        })
        sources = {item['name']: item['source_id'] for item in imported['sources']}
        payment_id, case_id, status_id = [sources[f'public.{item["table"]}'] for item in (payments, cases, status)]
        workspace_id = imported['workspace']['workspace_id']
        base = f'/api/data-workspaces/{workspace_id}'
        rels = f'{base}/relationships'
        with psycopg.connect(**self.settings) as connection:
            expected_by_status = {
                status_name: (float(total), int(row_count))
                for status_name, total, row_count in connection.execute('''
                    SELECT status_name, sum(payment_amount), count(*)
                    FROM payments LEFT JOIN cases USING (case_id)
                    LEFT JOIN case_status USING (case_status_id)
                    GROUP BY status_name
                ''')
            }
            expected_rows, expected_total, expected_closed = connection.execute('''
                SELECT count(*), sum(payment_amount),
                    sum(payment_amount) FILTER (WHERE status_name = 'Closed')
                FROM payments LEFT JOIN cases USING (case_id)
                LEFT JOIN case_status USING (case_status_id)
            ''').fetchone()
        self.assertEqual(expected_by_status, {'Open': (35.0, 1), 'Closed': (50.0, 3), None: (25.0, 2)})
        self.assertEqual((int(expected_rows), float(expected_total), float(expected_closed)), (6, 110.0, 50.0))

        with patch.object(psycopg, 'connect', side_effect=AssertionError('Snapshot reconnected')):
            candidates = self.request('POST', f'{base}/relationship-candidates')['candidates']
            self.assertEqual(len(candidates), 2)
            links = {item['left_source_id']: item for item in candidates}
            self.assertEqual(links[payment_id]['right_source_id'], case_id)
            self.assertEqual(links[case_id]['right_source_id'], status_id)
            for candidate in candidates:
                self.assertEqual(candidate['evidence']['kind'], 'postgres_foreign_key')
                self.assertEqual(candidate['cardinality'], 'many_to_one')
                self.assertEqual(candidate['execution_mode'], 'semantic')
                self.assertNotIn('join_behavior', candidate)
                self.assertFalse(candidate['is_active'])
                self.assertTrue(candidate['confirmation_required'])
            confirmation = {'is_active': True, 'is_confirmed': True}
            payment_link = self.request('POST', rels, 201, json={**links[payment_id], **confirmation})['relationship']
            self.assertEqual(payment_link['version'], 1)
            self.assertEqual(payment_link['validation_state'], 'valid')
            coverage = next(item for item in payment_link['diagnostics'] if item['code'] == 'relationship_unmatched_keys')
            self.assertEqual(coverage['severity'], 'info')
            self.assertEqual(coverage['evidence']['left_without_match_rows'], 0)
            self.assertEqual(coverage['evidence']['right_without_match_rows'], 2481)
            self.assertEqual(coverage['evidence']['retained_unmatched_sides'], ['left'])

            reversed_selection = {
                'left_source_id': status_id, 'right_source_id': case_id,
                'field_pairs': [{'left_field': 'case_status_id', 'right_field': 'case_status_id'}],
                'cardinality': 'one_to_one',
            }
            reversed_draft = self.request('POST', rels, 201, json=reversed_selection)['relationship']
            preview = self.request('POST', f'{base}/relationship-key-preview', json=reversed_selection)
            profile = next(item['evidence'] for item in preview['diagnostics'] if item['code'] == 'relationship_key_profile')
            self.assertEqual(profile['observed_cardinality'], 'one_to_many')
            self.assertEqual(profile['recommended_order'], 'swap')
            self.assertEqual(profile['recommended_cardinality'], 'many_to_one')
            status_link_id = reversed_draft['relationship_id']
            status_link = self.request('PATCH', f'{rels}/{status_link_id}', json={
                **reversed_selection, **confirmation, 'version': reversed_draft['version'],
                'cardinality': profile['observed_cardinality'],
            })['relationship']
            self.assertEqual(status_link['relationship_id'], status_link_id)
            self.assertEqual(status_link['version'], reversed_draft['version'] + 1)
            self.assertTrue(status_link['is_active'])
            self.assertEqual(status_link['left_source_id'], status_id)
            self.assertEqual(status_link['filter_direction'], 'left_to_right')

            self.client = app_client(self.app_storage)
            reopened = self.request('POST', f'/api/postgres/workspaces/{workspace_id}/open')
            primary_id = sources[f'public.{primary_table}']
            self.assertEqual(reopened['workspace']['primary_source_id'], primary_id)
            refreshed = self.request('POST', f'{base}/relationship-candidates')['candidates']
            saved_ids = {payment_id: payment_link['relationship_id'], case_id: status_link_id}
            # The proposal stays stable while its saved identity follows activation,
            # including the relationship saved with reversed endpoints.
            self.assertEqual(refreshed, [
                {**item, 'existing_relationship_id': saved_ids[item['left_source_id']]}
                for item in candidates
            ])

            answer_turn = self.request('POST', '/api/decision/chat/turns', json={
                'workspace_id': workspace_id, 'model_mode': 'auto',
                'user_message': 'total payments by status',
            })
            self.assertEqual(answer_turn['model_routing']['selected_mode'], 'local')
            answer = next((item['content'] for item in answer_turn['artifacts'] if item['type'] == 'answer'), None)
            self.assertIsNotNone(answer, answer_turn['assistant_message'])
            self.assertEqual(float(answer['summary']['value']), float(expected_total))
            self.assertEqual(int(answer['summary']['row_count']), int(expected_rows))
            actual_by_status = {
                row['group']['case_status.status_name']: (float(row['value']), int(row['row_count']))
                for row in answer['rows']
            }
            self.assertEqual(actual_by_status, expected_by_status)
            blank_row = next(row for row in answer['rows'] if row['group']['case_status.status_name'] is None)
            self.assertEqual(blank_row['group_label'], '(Blank)')

            turn = self.request('POST', '/api/decision/chat/turns', json={
                'workspace_id': workspace_id, 'model_mode': 'auto',
                'user_message': 'Show total payment amount by status as a bar chart',
            })
            self.assertEqual(turn['model_routing']['selected_mode'], 'local')
            chart = next((item['content'] for item in turn['artifacts'] if item['type'] == 'chart'), None)
            self.assertIsNotNone(chart, turn['assistant_message'])
            chart_data = chart['chartData']
            expected_chart = {('(Blank)' if key is None else key): total for key, (total, _) in expected_by_status.items()}
            self.assertEqual(dict(zip(chart_data['labels'], chart_data['datasets'][0]['data'])), expected_chart)
            self.assertEqual(chart['fieldsUsed']['category'], 'case_status.status_name')
            lineage = turn['analysis_lineage']
            self.assertEqual(lineage['primary_source_id'], primary_id)
            self.assertEqual(lineage['primary_grain']['source_id'], payment_id)
            expected_order = [primary_id] + [i for i in (status_id, payment_id, case_id) if i != primary_id]
            self.assertEqual([row['source_id'] for row in lineage['sources']], expected_order)
            self.assertEqual([row['relationship_id'] for row in lineage['relationships']],
                             [payment_link['relationship_id'], status_link_id])
            self.assertTrue(all(row['execution_mode'] == 'semantic' for row in lineage['relationships']))
            self.assertEqual(lineage['observed_fanout']['result_row_count'], expected_rows)
            bundle = execute_analysis_context(resolve_active_model_analysis_context(workspace_id))
            frame = bundle['dataframe']
            self.assertEqual(frame['payments.payment_amount'].sum(), expected_total)
            metric = next(item for item in bundle['semantic_model']['metrics']
                          if item['field'] == 'payments.payment_amount')
            filtered = MetricResolver.resolve(
                metric_id=metric['id'], dataset=frame.to_dict(orient='records'),
                semantic_model=bundle['semantic_model'],
                filters=[{'field': 'case_status.status_name', 'operator': 'eq', 'value': 'Closed'}],
            )
            self.assertEqual(filtered['summary']['value'], expected_closed)

    def test_foreign_key_candidate_requires_every_projected_column(self):
        saved = self.request('POST', '/api/postgres/workspaces', 201, json={
            'connection': self.settings, 'name': 'Projected court model',
            'tables': [
                {'schema': 'public', 'table': 'payments', 'columns': ['payment_id', 'payment_amount']},
                {'schema': 'public', 'table': 'cases'},
            ],
            'primary_mode': 'manual',
            'primary': {'schema': 'public', 'table': 'payments'},
        })
        workspace_id = saved['workspace']['workspace_id']
        candidates = self.request('POST', f'/api/data-workspaces/{workspace_id}/relationship-candidates')
        self.assertEqual(candidates['candidates'], [])

    def test_composite_foreign_key_preserves_order_and_requires_complete_projection(self):
        history = {'schema': 'public', 'table': 'status_history'}
        cases = {'schema': 'public', 'table': 'cases'}
        payload = {'connection': self.settings, 'name': 'Status history', 'primary_mode': 'manual', 'primary': history}
        complete = self.request('POST', '/api/postgres/workspaces', 201, json={
            **payload, 'tables': [history, cases],
        })['workspace']['workspace_id']
        candidate, = self.request('POST', f'/api/data-workspaces/{complete}/relationship-candidates')['candidates']
        self.assertEqual(candidate['field_pairs'], [
            {'left_field': 'history_status', 'right_field': 'case_status_id'},
            {'left_field': 'history_case', 'right_field': 'case_id'},
        ])
        incomplete = self.request('POST', '/api/postgres/workspaces', 201, json={
            **payload, 'tables': [history, {**cases, 'columns': ['case_id']}],
        })['workspace']['workspace_id']
        self.assertEqual(self.request('POST', f'/api/data-workspaces/{incomplete}/relationship-candidates')['candidates'], [])

    def test_denied_or_oversized_import_never_publishes_partial_sources(self):
        bad = {**self.payload, 'tables': [self.orders, {**self.customers, 'columns': ['unknown']}]}
        self.assertEqual(self.request('POST', '/api/postgres/workspaces', 422, json=bad)['error']['code'],
                         'postgres_selection_unavailable')
        with patch.object(postgres_workspace, 'MAX_ROWS', 3):
            self.assertEqual(self.request('POST', '/api/postgres/workspaces', 422, json=self.payload)['error']['code'],
                             'postgres_snapshot_limit')
        self.assertEqual(self.request('GET', '/api/data-sources')['sources'], [])
        self.assertEqual(self.request('GET', '/api/postgres/workspaces')['workspaces'], [])
        self.assertFalse(self.storage.exists())

    def test_catalog_failure_rolls_back_all_rows_and_snapshot_files(self):
        insert = source_workspace_repository._insert_membership

        def fail_lookup(connection, membership):
            if membership['role'] == 'lookup':
                raise sqlite3.IntegrityError('Simulated lookup insert failure')
            insert(connection, membership)

        with patch.object(source_workspace_repository, '_insert_membership', side_effect=fail_lookup):
            body = self.request('POST', '/api/postgres/workspaces', 500, json=self.payload)
        self.assertEqual(body['error']['code'], 'postgres_storage_unavailable')
        self.assertEqual(self.request('GET', '/api/data-sources')['sources'], [])
        self.assertEqual(self.request('GET', '/api/postgres/workspaces')['workspaces'], [])
        self.assertEqual(list(self.storage.iterdir()), [])
