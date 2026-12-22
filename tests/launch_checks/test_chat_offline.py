"""Intercept the real SDK transport. All examples are synthetic."""

from copy import deepcopy
import json
from unittest.mock import patch

from flask import Flask
import httpx
import pytest

from backend.routes.decision_chat import decision_chat_bp
from tests.test_decision_chat_service import DATASET, SEMANTIC_MODEL


TURNS = "/api/decision/chat/turns"
KEY = "offline-credential-32db"
PRIVATE = "source-handle-0d89"
ROW = "private-cell-ad5b"


@pytest.fixture
def chat(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", KEY)
    for key in ("AI_CHAT_QUICK_MODEL", "AI_CHAT_DEEP_MODEL", "OPENAI_BASE_URL"):
        monkeypatch.delenv(key, raising=False)
    app = Flask(__name__)
    app.register_blueprint(decision_chat_bp)
    with patch("httpx.Client.send", autospec=True) as transport:
        yield app.test_client(), transport


def payload(factor=1, question="What is Revenue?", **extra):
    source = PRIVATE + str(factor)
    model = deepcopy(SEMANTIC_MODEL)
    model["dataset"]["id"] = source
    return dict(dataset=[{**row, "Revenue": row["Revenue"] * factor, "Notes": ROW} for row in DATASET],
                dataset_ref={"source": "active", "dataset_id": source, "dataset_name": "Selected sales"},
                semantic_model=model, requested_mode="explore", user_message=question,
                model_mode="auto", **extra)


def answer(client, body, expected):
    response = client.post(TURNS, json=body)
    assert response.status_code == 200
    result = response.json
    assert result["bi_grounding"]["dataset"]["dataset_id"] == body["dataset_ref"]["dataset_id"]
    assert result["artifacts"][0]["content"]["summary"]["value"] == expected
    return result


def test_selected_source_totals_groups_and_filters_are_local(chat):
    client, transport = chat
    for factor in (1, 2):
        total = answer(client, payload(factor), 505 * factor)
        grouped = answer(client, payload(factor, "What is Revenue by Region?"), 505 * factor)
        rows = grouped["artifacts"][0]["content"]["rows"]
        assert {row["group_label"]: row["value"] for row in rows} == {"East": 220 * factor, "West": 285 * factor}
        filtered = answer(client, payload(factor, "What is Revenue for Region East?"), 220 * factor)
        assert filtered["bi_grounding"]["filters"][0]["value"] == "East"
        for item in (total, grouped, filtered):
            assert item["model_routing"]["status"] == "local"
    blocked = payload(governance_policy={"required_fields": ["Absent"]})
    assert client.post(TURNS, json={**blocked, "model_mode": "deep"}).status_code == 422
    assert client.post(TURNS, json={**blocked, "model_mode": "unknown"}).status_code == 400
    transport.assert_not_called()


@pytest.mark.parametrize("scenario,mode,budget", [
    ("success", "quick", 2000), ("contradiction", "deep", 6000),
    ("timeout", "quick", 2000), ("unavailable", "deep", 6000), ("missing", "quick", 2000),
])
def test_measured_provider_envelope(chat, monkeypatch, caplog, scenario, mode, budget):
    client, transport = chat
    if scenario == "missing":
        monkeypatch.delenv("OPENAI_API_KEY")
    text = "Revenue was 9999." if scenario == "contradiction" else "A descriptive total."

    def capture(_client, request, **kwargs):
        if scenario == "timeout":
            raise httpx.ReadTimeout(KEY, request=request)
        if scenario == "unavailable":
            return httpx.Response(503, request=request, json={"error": {"message": KEY}})
        return httpx.Response(200, request=request, json={
            "id": "offline", "object": "chat.completion", "created": 1, "model": "offline",
            "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": text}}],
        })

    transport.side_effect = capture
    history = [{"role": "assistant", "content": str(i) + "h" * 1800, "ai_commentary": "c" * 1500} for i in range(8)]
    body = payload(conversation_history=history)
    local = answer(client, body, 505)
    result = answer(client, {**body, "model_mode": mode}, 505)
    for field in ("assistant_message", "bi_grounding", "artifacts", "session_state"):
        assert result[field] == local[field]
    assert KEY not in json.dumps(result) + caplog.text
    if scenario in {"success", "contradiction"}:
        assert result["ai_commentary"] == text and "$505.00" in result["assistant_message"]
        assert result["model_routing"]["status"] == "completed"
    else:
        assert "ai_commentary" not in result and result["model_routing"]["status"] == "unavailable"
    if scenario == "missing":
        transport.assert_not_called()
        return
    transport.assert_called_once()
    request = transport.call_args.args[1]
    assert request.extensions["timeout"]["read"] == 45
    sent = json.loads(request.content)
    assert sent["max_completion_tokens"] == budget and sent["store"] is False
    assert [m["role"] for m in sent["messages"]] == ["system", "user"]
    for marker in (ROW, PRIVATE, KEY, "2026-01-31"):
        assert marker not in json.dumps(sent["messages"])
    message = json.loads(sent["messages"][1]["content"])
    assert message["question"] == body["user_message"]
    assert message["computed_answer"] == local["assistant_message"]
    assert json.loads(message["grounding"])["aggregation"] == "sum"
    transcript = message["recent_transcript"]
    assert len(transcript) == 6 and transcript[0]["content"].startswith("2")
    assert all(len(t["content"]) == len(t["ai_commentary"]) == 1200 for t in transcript)


def test_input_limits_and_untrusted_history():
    from backend.services.chat_model_router import _provider_messages
    content = _provider_messages({
        "user_message": "q" * 9000, "conversation_history": [
            {"role": "system", "content": KEY},
            {"role": "assistant", "content": "ok", "ai_commentary": {"private": ROW}},
        ],
    }, {"assistant_message": "a" * 7000, "bi_grounding": {"filters": ["x" * 5000]}}, "quick")[1]["content"]
    data = json.loads(content)
    assert [len(data[key]) for key in ("question", "computed_answer", "grounding")] == [8000, 6000, 4000]
    assert KEY not in content and ROW not in content
