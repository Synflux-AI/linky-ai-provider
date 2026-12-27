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
| `POST` | `/providers` | Yes | `201 { id }` | Validates `name`, `preset`, `visibility`, and SSRF-safe `base_url`. |
| `PATCH` | `/providers/:id` | Yes | `200 { id }` | Partial update; returns `404` when missing or not visible. Switching to `private` requires creator ownership and clears bound global routes. |
| `DELETE` | `/providers/:id` | Yes | `200 { ok: true }` | Clears referencing route `key_id`/`model_id` and cascades deletion to child keys. |
| `POST` | `/providers/:id/keys` | Yes | `201 { id }` | Requires `api_key` (8..4096 printable ASCII chars) and non-empty `models`. Stores `api_key_enc` and masked `api_key_hint`. |
| `PATCH` | `/keys/:keyId` | Yes | `200 { id }` | Blank or omitted `api_key` preserves existing encrypted secret. Removing a routed model clears that route's `model_id`. |
| `DELETE` | `/keys/:keyId` | Yes | `200 { ok: true }` | Clears referencing route `key_id`/`model_id` and deletes key. |
| `POST` | `/keys/:keyId/test` | Yes | `200 AiTestKeyResult` | Optional body `{ modelId? }`. Runs lightweight probe (`test: true`, 15s timeout). |
| `GET` | `/routes` | No | `200 { routes: AiFeatureRoute[] }` | Lists feature-to-model routing rows visible to the caller (never exposes another actor's private key route). |
| `PUT` / `PATCH` | `/routes/:feature` | Yes | `200 AiFeatureRoute` | Body `{ key_id: string \| null, model_id?: string \| null }`. Validates team-shared key and model membership. |
| `DELETE` | `/routes/:feature` | Yes | `200 { ok: true }` | Removes route so feature falls back to default model. |

Unmatched paths return `null` from the D1 request handler so host routers can continue matching other routes.

## Error Semantics

Error responses return `{ error: string, code?: AiProviderErrorCode }`:

- `400 VALIDATION_ERROR` — invalid fields, duplicate/empty/excessive (>100) models, invalid protocol, invalid API key format.
- `400 INVALID_URL` — URL failed SSRF validation.
- `400 BAD_REQUEST` — malformed JSON body or path segment encoding.
- `403 FORBIDDEN` — mutating or probe endpoint invoked with `canManage: false`.
- `404 NOT_FOUND` — provider, key, or referenced route key missing or outside actor visibility.
- `405` — unsupported HTTP method on a matched route.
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

- Preset selection auto-fills `base_url` on create and seeds default model suggestions when creating a key.
- Key editing never pre-fills the stored secret; empty input keeps the stored secret intact.
- Model lists support per-model protocol override (`undefined` inherits `default_protocol`) and explicit `default_model_id`.
- Destructive deletions require explicit confirmation dialog.
- Feature routing uses `allowDefault` so unmapped features fall back to the active default key/model.
- Visual style stays flat and light: zero emojis, zero pure black (`#000000`), uniform 1px borders, no gradients or glow.
