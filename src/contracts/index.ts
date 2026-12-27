export interface AiProviderApiEndpoint {
  readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  readonly path: string
  readonly requiresManage: boolean
  readonly summary: string
  readonly successStatus: number
}

export const AI_PROVIDER_API_ENDPOINTS: readonly AiProviderApiEndpoint[] = [
  { method: 'GET', path: '/providers', requiresManage: false, summary: 'List visible providers and masked keys.', successStatus: 200 },
  { method: 'POST', path: '/providers', requiresManage: true, summary: 'Create a provider.', successStatus: 201 },
  { method: 'PATCH', path: '/providers/:id', requiresManage: true, summary: 'Update a provider.', successStatus: 200 },
  { method: 'DELETE', path: '/providers/:id', requiresManage: true, summary: 'Delete a provider and cascade its keys.', successStatus: 200 },
  { method: 'POST', path: '/providers/:id/keys', requiresManage: true, summary: 'Create an encrypted key under a provider.', successStatus: 201 },
  { method: 'PATCH', path: '/keys/:keyId', requiresManage: true, summary: 'Update a key (blank api_key preserves secret).', successStatus: 200 },
  { method: 'DELETE', path: '/keys/:keyId', requiresManage: true, summary: 'Delete a key.', successStatus: 200 },
  { method: 'POST', path: '/keys/:keyId/test', requiresManage: true, summary: 'Probe connectivity and return latency.', successStatus: 200 },
  { method: 'GET', path: '/routes', requiresManage: false, summary: 'List feature-to-model routes.', successStatus: 200 },
  { method: 'PUT', path: '/routes/:feature', requiresManage: true, summary: 'Upsert a feature route.', successStatus: 200 },
  { method: 'DELETE', path: '/routes/:feature', requiresManage: true, summary: 'Delete a feature route.', successStatus: 200 },
] as const

export const AI_PROVIDER_ERROR_CODES = [
  'VALIDATION_ERROR',
  'INVALID_URL',
  'BAD_REQUEST',
  'FORBIDDEN',
  'NOT_FOUND',
  'INTERNAL_ERROR',
] as const

export type AiProviderErrorCode = (typeof AI_PROVIDER_ERROR_CODES)[number]

export const AI_PROVIDER_UI_INVARIANTS: readonly string[] = [
  'Never display or return encrypted secret material (api_key_enc); only display masked api_key_hint.',
  'Leaving api_key blank during key edit must preserve the existing stored secret.',
  'Read-only users (canManage=false) may view providers and routes but must not see or trigger mutating or probe actions.',
  'Connection tests return structured ok, model, protocol, latencyMs, and secret-redacted message.',
  'Flat light UI style: no system emojis, no pure black, no thick single-side accent borders, no gradients or glow.',
] as const
