# @linky/ai-provider

Framework-agnostic multi-protocol AI provider toolkit (`core`, Web Standard client, D1 adapter, Vue 3 UI, contracts). MIT licensed with zero runtime dependencies.

## Install

```bash
bun add @linky/ai-provider@github:Synflux-AI/linky-ai-provider#v0.3.0
```

For Vue 3 UI components, also install optional peer dependencies:

```bash
bun add vue @linky/ui@github:Synflux-AI/linky-ui#v0.7.1
```

## Subpath Exports

| Export | Runtime | Purpose |
| --- | --- | --- |
| `@linky/ai-provider/core` | Browser / Worker / Bun / Node | Protocol constants, presets, DTOs (health fields, fallback routes, usage summary, multimodal parts, stream chunks), `AiFeatureRoutingClient`, `isLikelyNonChatModel`, `classifyModelFamily`, `buildGroupedModelChoices`, `resolveDefaultChoice`, `wrapUntrustedData`, `UNTRUSTED_DATA_GUARD_PROMPT`, HTTP client (`getUsageSummary`) |
| `@linky/ai-provider/server` | Web Standard (`fetch`, `crypto.subtle`) | SSRF guard, HKDF-SHA256 + AES-256-GCM encryption, multimodal 4-protocol `invokeModel`, `invokeJson`, `streamModel` + `createSseResponse`, `AiInvokeError`, `invokeWithFallback`, `normalizedUsage`, `discoverModels`, `testModelKey` |
| `@linky/ai-provider/d1` | Cloudflare D1 / SQLite | Idempotent schema DDL & `ensureAiProviderSchema` upgrade helper, persisted key health checks, fallback route resolution (`resolveTargetsForFeature`), `ai_usage_daily` tracking (`recordUsage`, `getUsageSummary`), Web Standard HTTP router (`GET /usage`) |
| `@linky/ai-provider/vue` | Vue 3.5+ & `@linky/ui/vue` | `<LkAiProviderManager>` (flattened single-key cards, `LkRowActionsMenu`, slide-over `LkDrawer`, smart family-grouped picker, optional usage strip), standalone `<LkAiFeatureRouter>`, and grouped `<LkAiModelSelect>` |
| `@linky/ai-provider/vue.css` | CSS | Flat light workbench styles driven by `--lk-*` design tokens only |
| `@linky/ai-provider/contracts` | Any | Typed REST endpoint, error code, and UI invariant registry (`contracts/README.md`, `contracts/api.md`) |

## Supported Protocols & Presets

- `openai_responses` (`/v1/responses`)
- `anthropic_messages` (`/v1/messages`)
- `gemini_v1beta` (`/v1beta/models/{model}:generateContent` / `:streamGenerateContent?alt=sse`)
- `openai_chat` (`/v1/chat/completions`)

Built-in public presets: `linkyrouter` (`https://api.linkyrouter.ai`), `openai` (`https://api.openai.com`), `anthropic` (`https://api.anthropic.com`), `gemini` (`https://generativelanguage.googleapis.com`), and `custom` (`""`).

## D1 Migration, Fallback Invocation & Streaming

```ts
import {
  ensureAiProviderSchema,
  createD1AiProviderStore,
  handleAiProviderRequest,
} from '@linky/ai-provider/d1'
import {
  createSseResponse,
  invokeJson,
  invokeWithFallback,
  streamModel,
} from '@linky/ai-provider/server'

// Idempotent schema create/upgrade (v0.2 -> v0.3 safe)
await ensureAiProviderSchema(env.DB)

const store = createD1AiProviderStore(env.DB, {
  secret: env.AI_ENCRYPTION_SECRET, // >= 32 chars
})

// Mount REST routes including GET /usage
const aiRes = await handleAiProviderRequest(request, store, {
  basePath: '/api/ai',
  canManage: user.isAdmin,
  actorId: user.id,
})
if (aiRes) return aiRes

// Primary + fallback invocation with transient retry
const targets = await store.resolveTargetsForFeature('summarize', { actorId: user.id })
const result = await invokeWithFallback(targets, {
  systemPrompt: 'Summarize concisely.',
  userPrompt: inputText,
})

// Record daily usage stats
await store.recordUsage({
  feature: 'summarize',
  providerId: result.resolved.providerId,
  modelId: result.resolved.model,
  ok: true,
  latencyMs: result.latencyMs,
  inputTokens: result.normalizedUsage?.inputTokens,
  outputTokens: result.normalizedUsage?.outputTokens,
  cachedTokens: result.normalizedUsage?.cachedTokens,
})

// Structured JSON extraction with validation and retry
const parsed = await invokeJson<{ title: string }>({
  ...result.resolved,
  userPrompt: 'Return {"title":"..."}',
})

// SSE streaming response
const sse = createSseResponse(
  streamModel({
    ...result.resolved,
    userPrompt: inputText,
    signal: request.signal,
  }),
)
```

## Vue 3 Usage

Import `@linky/ui/vue.css` (or `@linky/ui/vue-neutral.css` for custom-brand apps) together with `@linky/ai-provider/vue.css`:

```ts
import { createHttpAiProviderClient } from '@linky/ai-provider/core'
import { LkAiFeatureRouter, LkAiProviderManager } from '@linky/ai-provider/vue'

const client = createHttpAiProviderClient('/api/ai')

// Hub app: full provider + key + routing + optional 7-day usage strip
// h(LkAiProviderManager, { client, canManage: true, showUsage: true, features })

// Spoke product: routing-only card with link back to AI hub
// h(LkAiFeatureRouter, { client, features, manageHref: 'https://ai.example.com' })
```

## Security Guarantees

- Strict SSRF guard on provider URLs and multimodal `image_url` parts (`https://` only by default; rejects userinfo, query, fragment, backslash, shorthand/octal/hex/integer IPv4, private/reserved IPv4 & IPv6, and internal hostnames; `redirect: "manual"` rejects 3xx responses).
- Multimodal `image_base64` MIME allowlist (`image/png`, `image/jpeg`, `image/webp`, `image/gif`).
- Envelope encryption: HKDF-SHA256 (master secret length >= 32) -> AES-256-GCM with 12-byte random IV and `additionalData = keyId`.
- Secret hygiene: public DTOs never include `api_key_enc`, upstream errors (4 KB bounded read) and SSE chunks (with split-chunk holdback) redact `apiKey`, and REST/SSE responses set `Cache-Control: no-store`.

## Development

```bash
bun install
bun run check
```
