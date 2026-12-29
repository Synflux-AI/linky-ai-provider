export interface AiProviderApiEndpoint {
  readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  readonly path: string
  readonly requiresManage: boolean
  readonly summary: string
  readonly successStatus: number
}

export const AI_PROVIDER_API_ENDPOINTS: readonly AiProviderApiEndpoint[] = [
  { method: 'GET', path: '/providers', requiresManage: false, summary: 'List visible providers and masked keys with persisted health fields.', successStatus: 200 },
  { method: 'POST', path: '/providers', requiresManage: true, summary: 'Create a provider with optional atomic initial_key.', successStatus: 201 },
  { method: 'PATCH', path: '/providers/:id', requiresManage: true, summary: 'Update a provider.', successStatus: 200 },
  { method: 'DELETE', path: '/providers/:id', requiresManage: true, summary: 'Delete a provider and cascade its keys and route bindings.', successStatus: 200 },
  { method: 'POST', path: '/providers/:id/keys', requiresManage: true, summary: 'Create an encrypted key under a provider (optional label).', successStatus: 201 },
  { method: 'PATCH', path: '/keys/:keyId', requiresManage: true, summary: 'Update a key (blank api_key preserves secret; cleans removed routed models).', successStatus: 200 },
  { method: 'DELETE', path: '/keys/:keyId', requiresManage: true, summary: 'Delete a key and clear referencing primary and fallback routes.', successStatus: 200 },
  { method: 'POST', path: '/keys/:keyId/test', requiresManage: true, summary: 'Probe connectivity for a saved key, persist last_test_* health, and return latency.', successStatus: 200 },
  { method: 'POST', path: '/models/discover', requiresManage: true, summary: 'Discover upstream models via SSRF-safe server proxy.', successStatus: 200 },
  { method: 'POST', path: '/test', requiresManage: true, summary: 'Test connectivity with unsaved credentials or saved key_id overrides (persists health only for unchanged saved key origin without unsaved api_key).', successStatus: 200 },
  { method: 'GET', path: '/routes', requiresManage: false, summary: 'List visible feature-to-model routes including fallback and enabled fields.', successStatus: 200 },
  { method: 'PUT', path: '/routes/:feature', requiresManage: true, summary: 'Upsert a feature route with optional fallback_key_id, fallback_model_id, and enabled.', successStatus: 200 },
  { method: 'DELETE', path: '/routes/:feature', requiresManage: true, summary: 'Delete a feature route.', successStatus: 200 },
  { method: 'GET', path: '/usage', requiresManage: false, summary: 'Return aggregated daily AI usage stats (optional days=1..90, prefix).', successStatus: 200 },
] as const

export const AI_PROVIDER_ERROR_CODES = [
  'VALIDATION_ERROR',
  'INVALID_URL',
  'BAD_REQUEST',
  'FORBIDDEN',
  'NOT_FOUND',
  'UPSTREAM_ERROR',
  'INTERNAL_ERROR',
] as const

export type AiProviderErrorCode = (typeof AI_PROVIDER_ERROR_CODES)[number]

export const AI_PROVIDER_UI_INVARIANTS: readonly string[] = [
  'Never display or return encrypted secret material (api_key_enc); only display masked api_key_hint.',
  'Creating or editing keys uses a slide-over LkDrawer (detail size, mobile full-screen) with LinkyRouter selected by default and optional key label.',
  'Leaving api_key blank during key edit must preserve the existing stored secret while still allowing model discovery and connection tests via key_id.',
  'Read-only users (canManage=false) may view providers, routes, and usage summaries but must not see or trigger mutating or probe actions.',
  'Single-key providers render as one flattened card with host-only URL, persisted health badge, and destructive actions tucked inside LkRowActionsMenu or drawer footer.',
  'Model picker filters out likely non-chat models by default with a toggle to show all, groups models by family, and supports per-model display label edits and quick tests.',
  'Standalone LkAiFeatureRouter renders provider-grouped LkAiModelSelect dropdowns with concrete default labels, optional fallback slots, and safe manageHref validation.',
  'Connection tests return structured ok, model, protocol, latencyMs, and secret-redacted diagnostic message, rendered inline.',
  'Flat light UI style: zero emojis, zero pure black, uniform 1px borders, no gradients or glow, no status dots inside badges.',
] as const
