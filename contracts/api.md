# REST API & UI Behavior Contract

All paths below are relative to the host mount prefix (for example `/api/ai`). Every JSON response uses `Content-Type: application/json; charset=utf-8` and `Cache-Control: no-store`.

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
| `GET` | `/providers` | No | `200 { providers: AiProvider[] }` | Filters to `visibility = "team"` or `created_by = actorId`. Keys omit `api_key_enc` and include `last_test_*` persisted health fields. |
| `POST` | `/providers` | Yes | `201 { id, key_id? }` | Validates `name`, `preset`, `visibility`, SSRF-safe `base_url`, and optional `initial_key` (validated and encrypted before insert; deletes provider row if key insert fails). |
| `PATCH` | `/providers/:id` | Yes | `200 { id }` | Partial update; returns `404` when missing or not visible. Switching to `private` requires creator ownership and clears bound primary and fallback global routes. Cross-origin `base_url` change is rejected (`400 VALIDATION_ERROR`) while any child key inherits the provider URL (`base_url_override IS NULL`). |
| `DELETE` | `/providers/:id` | Yes | `200 { ok: true }` | Clears referencing primary and fallback route bindings and cascades deletion to child keys. |
| `POST` | `/providers/:id/keys` | Yes | `201 { id }` | Requires `api_key` (8..4096 printable ASCII chars) and non-empty `models`. Optional `label` picks the first unused `默认密钥` or `密钥 N`. |
| `PATCH` | `/keys/:keyId` | Yes | `200 { id }` | Blank or omitted `api_key` preserves existing encrypted secret; blank `label` preserves existing label. Changing effective origin via `base_url_override` without a fresh `api_key` is rejected (`400 VALIDATION_ERROR`). Removing a routed model clears matching `model_id` / `fallback_model_id`. |
| `DELETE` | `/keys/:keyId` | Yes | `200 { ok: true }` | Clears referencing primary and fallback route bindings and deletes key. |
| `POST` | `/keys/:keyId/test` | Yes | `200 AiTestKeyResult` | Optional body `{ modelId? }`. Runs lightweight probe (`test: true`, 15s timeout) and persists `last_test_*` health columns on `ai_provider_keys`. |
| `POST` | `/models/discover` | Yes | `200 { models: AiModelEntry[] }` | Accepts `{ key_id?, api_key?, base_url?, protocol? }`. Proxies upstream model listing with strict SSRF validation, `redirect: "manual"`, 15s shared timeout deadline, header-only auth, secret redaction, deduplication, sort, and 500-entry cap. |
| `POST` | `/test` | Yes | `200 AiTestKeyResult` | Accepts `{ key_id?, api_key?, base_url?, protocol?, model? }`. Persists `last_test_*` health columns only when `key_id` is set without an unsaved `api_key` and without a cross-origin `base_url` override. |
| `GET` | `/routes` | No | `200 { routes: AiFeatureRoute[] }` | Lists visible feature-to-model routes including `fallback_key_id`, `fallback_model_id`, and `enabled` (never exposes another actor's private key route). |
| `PUT` / `PATCH` | `/routes/:feature` | Yes | `200 AiFeatureRoute` | Body `{ key_id: string \| null, model_id?: string \| null, fallback_key_id?: string \| null, fallback_model_id?: string \| null, enabled?: boolean }`. Validates team-shared keys and model membership for both primary and fallback. |
| `DELETE` | `/routes/:feature` | Yes | `200 { ok: true }` | Removes route so feature falls back to default model. |
| `GET` | `/usage` | No | `200 AiUsageSummary` | Optional query `?days=7` (clamped `1..90`) and `?prefix=`. Returns aggregated `ai_usage_daily` totals scoped to `visibility = "team"` or `created_by = actorId` (private provider usage rows are removed when the private provider is deleted). |

Unmatched paths return `null` from the D1 request handler so host routers can continue matching other routes.

## Error Semantics

Error responses return `{ error: string, code?: AiProviderErrorCode }`:

- `400 VALIDATION_ERROR` — invalid fields, duplicate/empty/excessive (>100) models, model ID >256 chars, invalid protocol, invalid API key format, invalid `days`/`enabled`, fallback model without fallback key, or cross-origin Base URL change/override without supplying a fresh API key.
- `400 INVALID_URL` — URL failed SSRF validation.
- `400 BAD_REQUEST` — malformed JSON body or path segment encoding.
- `403 FORBIDDEN` — mutating or probe endpoint invoked with `canManage: false`.
- `404 NOT_FOUND` — provider, key, or referenced route key missing or outside actor visibility.
- `405` — unsupported HTTP method on a matched route.
- `502 UPSTREAM_ERROR` — upstream model discovery request failed, redirected, or returned malformed data (secret-redacted).
- `500 INTERNAL_ERROR` — unexpected failure (never echoes secrets or upstream response bodies).

## Runtime Invocation Error Diagnosis (`AiInvokeError`)

`invokeModel`, `invokeJson`, `streamModel`, and `invokeWithFallback` throw `AiInvokeError` (`status`, `code`, `retryable`) reading up to 4 KB of upstream error body and redacting `apiKey`:

- `401` / `403` -> `密钥无效或无权限` (`AUTH_ERROR`, non-retryable)
- `402` or quota/billing signals -> `余额不足` (`INSUFFICIENT_QUOTA`, non-retryable)
- `404` or `model_not_found` -> `模型不存在` (`MODEL_NOT_FOUND`, non-retryable)
- `429` -> `触发限流` (`RATE_LIMITED`, retryable)
- `400` -> `参数或协议不匹配` (`BAD_REQUEST`, non-retryable)
- `5xx` / timeout / network -> `retryable: true`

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

## Usage Summary Payload

```json
{
  "days": 7,
  "totalRequests": 42,
  "totalErrors": 2,
  "successRate": 0.9523809523809523,
  "inputTokens": 12400,
  "outputTokens": 3600,
  "cachedTokens": 800,
  "avgLatencyMs": 510,
  "byFeature": [
    {
      "feature": "summarize",
      "requests": 42,
      "errors": 2,
      "inputTokens": 12400,
      "outputTokens": 3600,
      "cachedTokens": 800,
      "avgLatencyMs": 510
    }
  ]
}
```

## UI Behavior Contract (React / Vue / Custom)

- Slide-over `LkDrawer` (`size="detail"`, `mobileFullScreen`) handles create-provider (1-step atomic `initial_key`), create-key, and edit-key workflows with `LinkyRouter` selected by default and monochrome inline brand SVGs.
- Model picker filters out likely non-chat models by default with a `显示全部 (N)` toggle, groups by model family (`Claude`, `OpenAI`, `Gemini`, `DeepSeek`, `Qwen`, `其他`), and supports search + SVG checkmarks.
- Selected model rows support optional display label editing, protocol override, default toggle, per-model quick test, and removal.
- Single-key providers render as one flattened card with host-only URL, masked hint, persisted health badge, and destructive actions inside `LkRowActionsMenu` or the drawer footer.
- `<LkAiFeatureRouter>` works standalone in spoke products (via `AiFeatureRoutingClient` + optional safe `manageHref`) and embedded in `<LkAiProviderManager>`, using provider-grouped `<LkAiModelSelect>` dropdowns with concrete default labels (`跟随默认（<modelLabel>）`), optional fallback slots, and optional enable toggles.
- Visual style stays flat and light: zero emojis, zero pure black (`#000000`), uniform 1px borders, no gradients or glow, no status dots inside badges.
