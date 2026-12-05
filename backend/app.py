import sys
import os
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), '..')))

from flask import Flask, jsonify
from pathlib import Path
from werkzeug.exceptions import RequestEntityTooLarge
from flask_cors import CORS
from backend.routes.upload import upload_bp
from backend.routes.api_fetch import api_fetch_bp
from backend.routes.analysis import analysis_bp
from backend.routes.cleaning import cleaning_bp
from backend.routes.manual_cleaning import manual_cleaning_bp
from backend.routes.export import export_bp
from backend.routes.sql_fetch import sql_fetch_bp
from backend.services.ai_storyboard_gemini import ai_storyboard_gemini
from backend.services.ai_storyboard_openai import ai_storyboard_openai
from backend.services.ai_logic import ai_bp
from backend.services.ai_logic_gemini import ai_gemini_bp
from backend.routes.nlp_routes import nlp_bp
from backend.routes.raw_data import raw_data_bp
from backend.routes.autopilot import autopilot_bp
from backend.routes.datahub_routes import datahub_bp
from backend.routes.data_workspaces import data_workspaces_bp
from backend.routes.source_relationships import source_relationships_bp
from backend.routes.ml_prep import ml_prep_bp
from backend.routes.ml_studio import get_ml_studio_service, ml_studio_bp
from backend.routes.automl import automl_bp
from backend.routes.semantic_model import semantic_model_bp
from backend.routes.semantic_metrics import semantic_metrics_bp
from backend.routes.analytics import analytics_bp
from backend.routes.decision_chat import decision_chat_bp
from backend.routes.workflows import workflow_bp
from backend.services.workflow_run_repository import recover_incomplete_runs


sys.path.append(os.path.abspath(os.path.join(os.path.dirname(__file__), '..')))


def create_app(config=None):
    """Create the primary BI backend with optional compatibility registration."""
    app = Flask(__name__)
    if isinstance(config, dict):
        app.config.update(config)

    compatibility_env = str(
        os.getenv("ENABLE_DECISION_INTELLIGENCE_COMPATIBILITY", "")
    ).strip().lower()
    compatibility_enabled = bool(
        app.config.get("ENABLE_DECISION_INTELLIGENCE_COMPATIBILITY", False)
        or compatibility_env in {"1", "true", "yes", "on"}
    )
    app.config["ENABLE_DECISION_INTELLIGENCE_COMPATIBILITY"] = compatibility_enabled

    # Limit uploads to 100 MB (adjust as needed)
    app.config['MAX_CONTENT_LENGTH'] = 100 * 1024 * 1024

    # Apply CORS globally
    CORS(app, resources={r"/*": {"origins": "http://localhost:3000"}})

    # Register blueprints
    app.register_blueprint(upload_bp)
    app.register_blueprint(analysis_bp)
    app.register_blueprint(cleaning_bp)
    app.register_blueprint(manual_cleaning_bp)
    app.register_blueprint(export_bp)
    app.register_blueprint(ai_bp)
    app.register_blueprint(nlp_bp)
    app.register_blueprint(api_fetch_bp)
    app.register_blueprint(ai_gemini_bp)
    app.register_blueprint(sql_fetch_bp)
    app.register_blueprint(ai_storyboard_gemini)
    app.register_blueprint(ai_storyboard_openai)
    app.register_blueprint(raw_data_bp)
    app.register_blueprint(autopilot_bp)
    app.register_blueprint(datahub_bp)
    app.register_blueprint(data_workspaces_bp)
    app.register_blueprint(source_relationships_bp)
    app.register_blueprint(ml_prep_bp)
    app.register_blueprint(ml_studio_bp)
    app.register_blueprint(automl_bp)
    app.register_blueprint(semantic_model_bp)
    app.register_blueprint(semantic_metrics_bp)
    app.register_blueprint(analytics_bp)
    if os.getenv("DATASTREAM_REPORT_APPROVALS"):
        from backend.devstream_reports import register_devstream_reports

        register_devstream_reports(
            app, Path(os.environ["DATASTREAM_ACCOUNT_SETTINGS"]), Path(os.environ["DATASTREAM_REPORT_APPROVALS"]),
            int(os.environ["DATASTREAM_PUBLISHING_PORT"]), int(os.environ["DATASTREAM_PORTAL_UI_PORT"]),
        )
    app.register_blueprint(decision_chat_bp)
    if compatibility_enabled:
        # Importing the compatibility blueprint loads legacy workspaces,
        # assets, graphs, scenarios, and recommendation services. Keep that
        # import behind an explicit runtime boundary so primary BI startup and
        # ordinary AI Chat requests do not load those pipelines.
        from backend.routes.decision import decision_bp

        app.register_blueprint(decision_bp)
    app.register_blueprint(workflow_bp)

    # Mark any non-terminal workflow runs from a previous process as
    # interrupted.  A restart must not pretend an unfinished run completed.
    with app.app_context():
        interrupted = recover_incomplete_runs()
        if interrupted:
            print(f"Workflow recovery: marked {len(interrupted)} in-progress run(s) as interrupted.")
        if not app.config.get("TESTING", False):
            ml_interrupted = get_ml_studio_service().recover_incomplete_runs()
            if ml_interrupted:
                print(f"ML Studio recovery: marked {len(ml_interrupted)} in-progress run(s) as interrupted.")

    @app.route('/', methods=['GET'])
    def home():
        return 'Welcome to the AI Data Visualization Tool Backend!'

    print('ai_logic.py LOADED AND ACTIVE')

    @app.errorhandler(RequestEntityTooLarge)
    def handle_file_too_large(e):
        return jsonify({
            'error': 'File too large',
            'message': f"Maximum upload size is {app.config['MAX_CONTENT_LENGTH'] // (1024 * 1024)} MB",
        }), 413

    return app


if __name__ == '__main__':
    app = create_app()
    app.run(debug=True)

