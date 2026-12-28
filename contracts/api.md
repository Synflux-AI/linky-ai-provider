# REST API & UI Behavior Contract

All paths below are relative to the host mount prefix (for example `/api/ai`). Every response uses `Content-Type: application/json; charset=utf-8` and `Cache-Control: no-store`.

## Protocols & Presets

- `protocol`: `"openai_responses"` | `"anthropic_messages"` | `"gemini_v1beta"` | `"openai_chat"`
- `preset`: `"linkyrouter"` | `"openai"` | `"anthropic"` | `"gemini"` | `"custom"`
  - `linkyrouter` -> `https://api.linkyrouter.ai`
  - `openai` -> `https://api.openai.com`
  - `anthropic` -> `https://api.anthropic.com`
  - `gemini` -> `https://generativelanguage.googleapis.com`
  - `custom` -> `""`
- `visibility`: `"team"` | `"private"`

## Endpoints

| Method | Path | Manage Required | Success | Notes |
| --- | --- | --- | --- | --- |
| `GET` | `/providers` | No | `200 { providers: AiProvider[] }` | Filters to `visibility = "team"` or `created_by = actorId`. Keys omit `api_key_enc`. |
| `POST` | `/providers` | Yes | `201 { id, key_id? }` | Validates `name`, `preset`, `visibility`, SSRF-safe `base_url`, and optional `initial_key` (validated and encrypted before insert; deletes provider row if key insert fails). |
| `PATCH` | `/providers/:id` | Yes | `200 { id }` | Partial update; returns `404` when missing or not visible. Switching to `private` requires creator ownership and clears bound global routes. Cross-origin `base_url` change is rejected (`400 VALIDATION_ERROR`) while any child key inherits the provider URL (`base_url_override IS NULL`). |
| `DELETE` | `/providers/:id` | Yes | `200 { ok: true }` | Clears referencing route `key_id`/`model_id` and cascades deletion to child keys. |
| `POST` | `/providers/:id/keys` | Yes | `201 { id }` | Requires `api_key` (8..4096 printable ASCII chars) and non-empty `models`. Optional `label` picks the first unused `默认密钥` or `密钥 N`. |
| `PATCH` | `/keys/:keyId` | Yes | `200 { id }` | Blank or omitted `api_key` preserves existing encrypted secret; blank `label` preserves existing label. Changing effective origin via `base_url_override` without a fresh `api_key` is rejected (`400 VALIDATION_ERROR`). Removing a routed model clears that route's `model_id`. |
| `DELETE` | `/keys/:keyId` | Yes | `200 { ok: true }` | Clears referencing route `key_id`/`model_id` and deletes key. |
| `POST` | `/keys/:keyId/test` | Yes | `200 AiTestKeyResult` | Optional body `{ modelId? }`. Runs lightweight probe (`test: true`, 15s timeout). |
| `POST` | `/models/discover` | Yes | `200 { models: AiModelEntry[] }` | Accepts `{ key_id?, api_key?, base_url?, protocol? }`. Proxies upstream model listing with strict SSRF validation, `redirect: "manual"`, 15s shared timeout deadline, header-only auth, secret redaction, deduplication, sort, and 500-entry cap. Foreign private `key_id` returns `404`; cross-origin `base_url` override with `key_id` and no fresh `api_key` returns `400 VALIDATION_ERROR`. |
| `POST` | `/test` | Yes | `200 AiTestKeyResult` | Accepts `{ key_id?, api_key?, base_url?, protocol?, model? }`. Supports unsaved credentials or saved `key_id` with same-origin overrides (still SSRF-validated). Foreign private `key_id` returns `404`; cross-origin `base_url` override with `key_id` and no fresh `api_key` returns `400 VALIDATION_ERROR`; `model` length must be `<= 256`. |
| `GET` | `/routes` | No | `200 { routes: AiFeatureRoute[] }` | Lists feature-to-model routing rows visible to the caller (never exposes another actor's private key route). |
| `PUT` / `PATCH` | `/routes/:feature` | Yes | `200 AiFeatureRoute` | Body `{ key_id: string \| null, model_id?: string \| null }`. Validates team-shared key and model membership. |
| `DELETE` | `/routes/:feature` | Yes | `200 { ok: true }` | Removes route so feature falls back to default model. |

Unmatched paths return `null` from the D1 request handler so host routers can continue matching other routes.

## Error Semantics

Error responses return `{ error: string, code?: AiProviderErrorCode }`:

- `400 VALIDATION_ERROR` — invalid fields, duplicate/empty/excessive (>100) models, model ID >256 chars, invalid protocol, invalid API key format, or cross-origin Base URL change/override without supplying a fresh API key.
- `400 INVALID_URL` — URL failed SSRF validation.
- `400 BAD_REQUEST` — malformed JSON body or path segment encoding.
- `403 FORBIDDEN` — mutating or probe endpoint invoked with `canManage: false`.
- `404 NOT_FOUND` — provider, key, or referenced route key missing or outside actor visibility.
- `405` — unsupported HTTP method on a matched route.
- `502 UPSTREAM_ERROR` — upstream model discovery request failed, redirected, or returned malformed data (secret-redacted).
- `500 INTERNAL_ERROR` — unexpected failure (never echoes secrets or upstream response bodies).

## Connection Test Payload

```json
{
  "ok": true,
  "model": "gpt-4.1",
  "protocol": "openai_responses",
  "latencyMs": 142,
  "message": "连接成功"
}
```

## UI Behavior Contract (React / Vue / Custom)

- 1-step add provider flow displays horizontal preset chips (`LinkyRouter` selected by default) and creates provider + `initial_key` atomically.
- Model input supports quick Enter-to-add (ignoring IME composition), inline server-proxied `拉取模型` searchable picker, and automatic protocol inference (`inferProtocolForModel`) that remains overridable per model.
- Low-frequency fields (optional key label defaulting to `默认密钥`, default protocol, Base URL override, visibility, global default toggle) sit inside a collapsed-by-default `高级选项` section.
- Key editing never pre-fills the stored secret; empty input keeps the stored secret intact and still allows `拉取模型` and `测试连接` via `key_id`.
- Provider cards list each key's configured models as selectable chips; clicking a chip selects the test target and renders the test result inline beneath that key row.
- Destructive deletions require explicit confirmation dialog.
- Feature routing hides when zero models exist across all providers, uses context-aware compact labels (`buildModelChoices`), and uses `allowDefault` so unmapped features fall back to the active default key/model.
- Visual style stays flat and light: zero emojis, zero pure black (`#000000`), uniform 1px borders, no gradients or glow.
