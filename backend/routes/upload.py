from flask import Blueprint, jsonify, request
from io import BytesIO
import json
from zipfile import BadZipFile, ZipFile

from backend.services.dataset_context import read_dataset_file
from backend.services.data_catalog_lineage import (
    GovernancePolicyError,
    evaluate_dataset_readiness,
    governance_error_payload,
    is_blocked,
    normalize_governance_policy,
)
from backend.services.semantic_model import infer_semantic_model_from_dataframe
from backend.services.workspace_context import WorkspaceContextError, register_managed_upload
from backend.utils.global_state import set_governance_state, set_semantic_model, set_uploaded_df

MAX_EXCEL_ROWS = 50_000
MAX_EXCEL_CELLS = 1_000_000
MAX_EXCEL_BYTES = 32 * 1024 * 1024


def spreadsheet_limit():
    return jsonify(code="spreadsheet_limit", error=(
        "Split the workbook into smaller files. Each workbook must fit in 32 MiB expanded, "
        "with up to 50,000 data rows and 1,000,000 cells on the imported sheet."
    )), 413


upload_bp = Blueprint('upload_bp', __name__, url_prefix='/api')


@upload_bp.route('/upload', methods=['POST'])
def upload_file():
    if 'file' not in request.files:
        return jsonify({'error': 'No file part'}), 400

    file = request.files['file']
    if file.filename == '':
        return jsonify({'error': 'No selected file'}), 400

    try:
        # Read the request body once. Parsing and managed persistence both use
        # these server-received bytes; no client path is accepted or trusted.
        name = file.filename.lower()
        excel = name.endswith((".xlsx", ".xls"))
        file_bytes = file.stream.read(MAX_EXCEL_BYTES + 1 if excel else -1)
        if excel and len(file_bytes) > MAX_EXCEL_BYTES:
            return spreadsheet_limit()
        try:
            if name.endswith(".xlsx"):
                with ZipFile(BytesIO(file_bytes)) as archive:
                    if sum(item.file_size for item in archive.infolist()) > MAX_EXCEL_BYTES:
                        return spreadsheet_limit()
            df = read_dataset_file(BytesIO(file_bytes), filename=file.filename)
        except (BadZipFile, ValueError, KeyError, TypeError, OSError):
            return jsonify(code="invalid_upload", error="Check the file format and header row, then upload again."), 400
        if excel and (len(df.index) > MAX_EXCEL_ROWS or df.size > MAX_EXCEL_CELLS):
            return spreadsheet_limit()
        raw_policy = request.form.get('governance_policy') or request.form.get('governancePolicy')
        policy = normalize_governance_policy(json.loads(raw_policy) if raw_policy else None)
        readiness = evaluate_dataset_readiness(df, policy, operation='upload')
        if is_blocked(readiness):
            return jsonify(governance_error_payload(readiness)), 422

        semantic_model = infer_semantic_model_from_dataframe(df, dataset_name=file.filename, source='upload')

        numeric_summary = df.select_dtypes(include='number').sum().to_dict()
        categorical_summary = (
            df.select_dtypes(exclude='number')
            .apply(lambda x: x.value_counts().to_dict())
            .to_dict()
        )
        data_preview = json.loads(df.head().to_json(orient='records', date_format='iso'))
        full_data = json.loads(df.to_json(orient='records', date_format='iso'))
        workspace_id = request.form.get('workspace_id')
        registered = register_managed_upload(
            file_bytes=file_bytes,
            filename=file.filename,
            dataframe=df,
            semantic_model=semantic_model,
            governance_policy=policy,
            governance_readiness=readiness,
            preview=data_preview,
            workspace_id=workspace_id,
            workspace_version=request.form.get('workspace_version'),
            alias=request.form.get('alias'),
            role=request.form.get('role'),
        )
        semantic_model = registered['source']['semantic_model']

        # Preserve the process-global state only as a compatibility mirror for
        # current single-dataset consumers. Adding a workspace member must not
        # silently select that new source as the active analytical dataset.
        if not workspace_id:
            set_uploaded_df(df)
            set_governance_state(policy, readiness)
            set_semantic_model(semantic_model)

        return jsonify({
            'message': f"File '{file.filename}' uploaded successfully!",
            'data_preview': data_preview,
            'full_data': full_data,
            'numeric_summary': numeric_summary,
            'categorical_summary': categorical_summary,
            'semantic_model': semantic_model,
            'governance_readiness': readiness,
            'source': registered['source'],
            'workspace': registered['workspace'],
            'analysis_context': registered['analysis_context'],
        }), 200

    except (json.JSONDecodeError, GovernancePolicyError):
        return jsonify(code="invalid_policy", error="Check the governance policy fields and JSON."), 400
    except WorkspaceContextError as e:
        status_by_code = {
            'workspace_not_found': 404,
            'source_not_found': 404,
            'workspace_version_conflict': 409,
            'workspace_alias_conflict': 409,
            'workspace_membership_conflict': 409,
            'invalid_source_alias': 400,
            'invalid_workspace_role': 400,
            'invalid_workspace_version': 400,
        }
        return jsonify({
            'error': {'code': e.code, 'message': str(e)}
        }), status_by_code.get(e.code, 400)
    except Exception:
        return jsonify(code="upload_failed", error="Could not process this file. Check the format and available storage."), 500
