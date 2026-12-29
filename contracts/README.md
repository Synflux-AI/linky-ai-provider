# @linky/ai-provider Contracts

Cross-stack API, security, and UI contracts for `@linky/ai-provider` v0.3.0. Use these specs when implementing compatible React UIs or Go/Node backends alongside the built-in Cloudflare D1 and Vue 3 adapters.

## Files

- [`api.md`](./api.md) — REST endpoints, JSON shapes, error semantics, SSRF/encryption guarantees, usage stats, and UI invariants.
- `@linky/ai-provider/contracts` — Typed registry (`AI_PROVIDER_API_ENDPOINTS`, `AI_PROVIDER_ERROR_CODES`, `AI_PROVIDER_UI_INVARIANTS`).

## Core Invariants

1. **Zero Secret Leakage** — Responses and UI DTOs expose only `api_key_hint`. `api_key_enc` stays strictly server-side, and `apiKey` values are redacted from upstream errors, streaming chunks (including split chunks), persisted health messages, and output validation.
2. **Strict SSRF Guard** — Provider URLs and multimodal `image_url` inputs must use `https://` with canonical public IP/hostname rules (no userinfo, query, fragment, backslash, shorthand/octal/hex IPv4, private/reserved CIDRs, or internal suffixes). Local HTTP is opt-in only via `allowLocal: true` for `localhost` / `127.0.0.1`.
3. **Envelope Encryption** — Keys are encrypted with HKDF-SHA256 (master secret length >= 32) -> AES-256-GCM using a 12-byte random IV and `additionalData = keyId`.
4. **No-Store Responses** — Every REST and SSE endpoint responds with `Cache-Control: no-store`.
5. **Idempotent Schema Upgrades** — `ensureAiProviderSchema` upgrades v0.2 D1 databases cleanly via `CREATE TABLE IF NOT EXISTS` -> `ALTER TABLE ADD COLUMN` -> `CREATE INDEX IF NOT EXISTS` with zero table rebuilds.
