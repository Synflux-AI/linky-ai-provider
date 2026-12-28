# @linky/ai-provider

Framework-agnostic multi-protocol AI provider toolkit (`core`, Web Standard client, D1 adapter, Vue 3 UI, contracts). MIT licensed with zero runtime dependencies.

## Install

```bash
bun add @linky/ai-provider@github:Synflux-AI/linky-ai-provider#v0.2.0
```

For Vue 3 UI components, also install optional peer dependencies:

```bash
bun add vue @linky/ui@github:Synflux-AI/linky-ui#v0.6.0
```

## Subpath Exports

| Export | Runtime | Purpose |
| --- | --- | --- |
| `@linky/ai-provider/core` | Browser / Worker / Bun / Node | Protocol constants (`AI_PROTOCOL_SHORT_LABELS`), `inferProtocolForModel`, presets, public DTO types (`initial_key`, optional key `label`), key masking, model validation, compact choice & route helpers, HTTP client (`discoverModels`, `testConnection`) |
| `@linky/ai-provider/server` | Web Standard (`fetch`, `crypto.subtle`) | SSRF URL validator, HKDF-SHA256 + AES-256-GCM key encryption, 4-protocol `invokeModel`, `discoverModels`, & `testModelKey` |
| `@linky/ai-provider/d1` | Cloudflare D1 / SQLite | Idempotent schema DDL, structural D1 store CRUD (atomic `initial_key`, `discoverModels`, `testConnection`), visibility scoping, route resolution, Web Standard HTTP router (`POST /models/discover`, `POST /test`) |
| `@linky/ai-provider/vue` | Vue 3.5+ & `@linky/ui/vue` | `<LkAiProviderManager>` (1-step create, preset chips, quick add, searchable model picker, inline test results) and `<LkAiModelSelect>` |
| `@linky/ai-provider/vue.css` | CSS | Flat light workbench styles driven by `--lk-*` design tokens |
| `@linky/ai-provider/contracts` | Any | Typed REST endpoint, error code, and UI invariant registry (`contracts/README.md`, `contracts/api.md`) |

## Supported Protocols & Presets

- `openai_responses` (`/v1/responses`)
- `anthropic_messages` (`/v1/messages`)
- `gemini_v1beta` (`/v1beta/models/{model}:generateContent`)
- `openai_chat` (`/v1/chat/completions`)

Built-in public presets: `linkyrouter` (`https://api.linkyrouter.ai`), `openai` (`https://api.openai.com`), `anthropic` (`https://api.anthropic.com`), `gemini` (`https://generativelanguage.googleapis.com`), and `custom` (`""`).

## D1 Migration & Worker Mount

Apply `AI_PROVIDER_D1_SCHEMA_SQL` during migration, then mount `handleAiProviderRequest` inside your Worker router (unmatched paths return `null`):

```ts
import {
  AI_PROVIDER_D1_SCHEMA_SQL,
  createD1AiProviderStore,
  handleAiProviderRequest,
} from '@linky/ai-provider/d1'
import { invokeModel } from '@linky/ai-provider/server'

// Migration (idempotent)
await env.DB.exec(AI_PROVIDER_D1_SCHEMA_SQL)

const store = createD1AiProviderStore(env.DB, {
  secret: env.AI_ENCRYPTION_SECRET, // >= 32 chars
})

// Inside fetch handler
const aiRes = await handleAiProviderRequest(request, store, {
  basePath: '/api/ai',
  canManage: user.isAdmin,
  actorId: user.id,
})
if (aiRes) return aiRes

// Calling a routed feature model
const resolved = await store.resolveModelForFeature('summarize', { actorId: user.id })
if (resolved) {
  const { text } = await invokeModel({
    baseUrl: resolved.baseUrl,
    apiKey: resolved.apiKey,
    model: resolved.model,
    protocol: resolved.protocol,
    systemPrompt: 'Summarize concisely.',
    userPrompt: inputText,
  })
}
```

## Vue 3 Usage

Import `@linky/ui/vue.css` (or `@linky/ui/vue-neutral.css` for custom-brand apps) together with `@linky/ai-provider/vue.css`, then mount `<LkAiProviderManager>`:

```ts
import { createHttpAiProviderClient } from '@linky/ai-provider/core'
import { LkAiProviderManager } from '@linky/ai-provider/vue'

const client = createHttpAiProviderClient('/api/ai')
// h(LkAiProviderManager, { client, canManage: true, features: [{ feature: 'summarize', label: '内容摘要' }] })
```

## Security Guarantees

- Strict SSRF guard: `https://` only by default; rejects userinfo, query, fragment, backslash, shorthand/octal/hex/integer IPv4, private/reserved IPv4 & IPv6, and single-label/internal hostnames; `redirect: "manual"` rejects 3xx responses.
- Envelope encryption: HKDF-SHA256 (requires master secret length >= 32) -> AES-256-GCM with 12-byte random IV and `additionalData = keyId`.
- Secret hygiene: public DTOs never include `api_key_enc`, upstream errors and responses never echo `apiKey`, and REST responses set `Cache-Control: no-store`.

## Development

```bash
bun install
bun run check
```
