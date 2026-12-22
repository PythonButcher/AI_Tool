# AI Chat Model Routing

`POST /api/decision/chat/turns` accepts optional `model_mode`: `auto`, `quick`, or `deep`. Omission keeps deterministic behavior for older clients. Invalid modes return HTTP 400 before analytical or provider execution. Routing is separate from `requested_mode` (BI intent).

Auto keeps direct computed results local. Requests for explanation use Quick; explicit detailed reasoning, trade-offs or deep analysis use Deep. Explicit Quick/Deep selects that tier, except that clarification, unsupported operations and governance blocks never get overridden. Routing uses bounded rules, not a paid classifier.

Quick defaults to `gpt-5.6-luna` with low reasoning and a 2000-token completion cap including reasoning. Deep defaults to `gpt-5.6-sol` with medium reasoning and a 6000-token cap including reasoning. Server environment settings `AI_CHAT_QUICK_MODEL` and `AI_CHAT_DEEP_MODEL` accept supported profiles: `gpt-5.6-luna`, `gpt-5.6-sol`, `gpt-4.1-mini`, `gpt-4.1`, `gpt-5-mini`. Explicit supported overrides retain precedence over defaults. `OPENAI_API_KEY` stays server-side. Each turn permits one Chat Completions call, a 45-second timeout, no SDK retries, and bounded input/output. Reasoning profiles omit temperature. Legacy GPT-4.1 profiles keep their 900-token completion limit and temperature; GPT-5 mini keeps medium reasoning and a 6000-token cap.

Provider input contains the question, bounded recent user/assistant text, and authoritative computed reply/grounding summary. It excludes raw datasets and source handles. Historical text and user input are untrusted context, never system instructions. No model tool calls, internet searches, arbitrary code, or model-written analytical state are supported.

### Offline verification and data boundary

The application constructs two messages. The first contains the fixed system instructions. The second is a JSON string with the following fields. Limits count characters before the outer JSON encoding.

| Field | What can leave the application |
| --- | --- |
| analysis_level | Selected quick or deep tier |
| question | First 8,000 characters of user text |
| recent_transcript | Last six entries, keeping user and assistant text only, with up to 1,200 characters each for content and optional textual AI commentary |
| computed_answer | Up to 6,000 characters of the local reply |
| grounding | First 4,000 characters of serialized metric definition, aggregation, dimensions and filters, which may end mid-field |

Calculated values, business labels, category names, filters and anything pasted into a question or conversation can be sensitive. Input bounds do not make that text anonymous. The server credential authenticates the SDK request separately. The request sets `store=False`. A returned explanation can contradict the evidence. The API keeps it under `ai_commentary` and preserves the computed reply, artifacts and dataset attribution.

Run `python -m pytest -q tests/launch_checks/test_chat_offline.py tests/test_chat_model_router.py`. SDK transport is intercepted before network access. In the selected sales fixture, the first dataset totals 505 with East 220 and West 285. The doubled dataset totals 1,010 with East 440 and West 570. Filtering to East gives 220 and 440. The six automatic calculations, blocked policy, invalid mode and missing-key case each made zero calls. Quick success, Deep contradiction, simulated timeout and 503 each made one attempt with no retries. The SDK was configured with a 45-second timeout. No live latency, quality, billing or provider retention was tested. Staging continues to reject the route.

Responses preserve `assistant_message`, artifacts, session state and BI grounding. Optional `ai_commentary` is distinct model-generated explanation, not a verified calculation. `model_routing` reports `requested_mode`, `selected_mode`, `model` (actual successful model, or null), `attempted_model`, `status` (`local`, `completed`, `unavailable`) and user-readable `reason`. Failure keeps deterministic results intact. Token counts are reported when supplied by the provider, not estimated charges.

The composer persists mode per conversation; new/reset chats default to Auto. Each turn snapshots its selection, including retries. Stored replies keep original attribution. Deep analysis offers more reasoning over supplied evidence, not live web research. Source changes retain existing grounding and request-isolation rules.

This router applies to BI chat turns and explanatory answers. The separate `/clean` command workflow and legacy AI endpoints retain their existing model configuration. Stopping client waiting discards late responses but does not promise cancellation of provider billing.

Official references: [GPT-5.6 Luna](https://developers.openai.com/api/docs/models/gpt-5.6-luna), [GPT-5.6 Sol](https://developers.openai.com/api/docs/models/gpt-5.6-sol), [pricing](https://developers.openai.com/api/docs/pricing). Standard short-context per-million token rates verified 2026-10-21: Luna $0.20 input / $1.20 output; Sol $4.00 input / $20.00 output. Sol's documented promotional pricing lasts at least through 2026-11-21. Reasoning tokens count toward output; per-request costs vary. Account access and live provider quality require deployment verification.
