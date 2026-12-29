import {
  inferProtocolForModel,
  isAiProtocol,
  isProviderPresetId,
  isProviderVisibility,
  maskApiKey,
  validateModelsInput,
  type AiDiscoverModelsInput,
  type AiFeatureRoute,
  type AiFeatureRouteInput,
  type AiModelEntry,
  type AiProtocol,
  type AiProvider,
  type AiProviderInput,
  type AiProviderKey,
  type AiProviderKeyInput,
  type AiTestConnectionInput,
  type AiTestKeyResult,
  type AiUsageFeatureStats,
  type AiUsageSummary,
  type ProviderPresetId,
  type ProviderVisibility,
} from '../core/index.js'
import { decryptApiKey, encryptApiKey } from '../server/crypto.js'
import { discoverModels as serverDiscoverModels, testModelKey } from '../server/client.js'
import { validateProviderUrl } from '../server/ssrf.js'

export interface D1QueryResult<T = Record<string, unknown>> {
  results?: T[]
  success?: boolean
  meta?: Record<string, unknown>
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>
  all<T = Record<string, unknown>>(): Promise<D1QueryResult<T>>
  run(): Promise<D1QueryResult>
}

export interface D1ExecResult {
  count?: number
  duration?: number
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike
  exec?(query: string): Promise<D1ExecResult>
}

export interface D1AiProviderStoreOptions {
  secret: string
  hkdfInfo?: string
  allowLocal?: boolean
  allowedHosts?: readonly string[]
}

export interface AiProviderScope {
  actorId?: string
}

export interface ResolvedAiModel {
  keyId: string
  providerId: string
  baseUrl: string
  apiKey: string
  model: string
  protocol: AiProtocol
}

export interface RecordAiUsageInput {
  feature: string
  providerId: string
  modelId: string
  ok: boolean
  latencyMs: number
  inputTokens?: number
  outputTokens?: number
  cachedTokens?: number
  date?: string
}

export class AiProviderError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'AiProviderError'
    this.status = status
    this.code = code
  }
}

interface ProviderRow {
  id: string
  name: string
  preset: ProviderPresetId
  base_url: string
  visibility: ProviderVisibility
  created_by: string
  created_at: number
  updated_at: number
}

interface KeyRow {
  id: string
  provider_id: string
  label: string
  api_key_enc: string
  api_key_hint: string
  default_protocol: AiProtocol
  base_url_override: string | null
  models_json: string
  is_default: number
  default_model_id: string | null
  last_test_ok?: number | null
  last_test_model?: string | null
  last_test_latency_ms?: number | null
  last_test_message?: string | null
  last_tested_at?: number | null
  created_at: number
  updated_at: number
}

type PublicKeyRow = Omit<KeyRow, 'api_key_enc'>

interface KeyJoinRow extends KeyRow {
  provider_base_url: string
  provider_visibility: ProviderVisibility
  provider_created_by: string
}

interface RouteRow {
  feature: string
  key_id: string | null
  model_id: string | null
  fallback_key_id?: string | null
  fallback_model_id?: string | null
  enabled?: number | null
  updated_at: number
}

interface UsageAggregateRow {
  feature: string
  requests: number | null
  errors: number | null
  input_tokens: number | null
  output_tokens: number | null
  cached_tokens: number | null
  total_latency_ms: number | null
}

function requiredText(value: unknown, label: string, maxLen = 128): string {
  if (typeof value !== 'string') {
    throw new AiProviderError(400, 'VALIDATION_ERROR', `${label}必须是字符串。`)
  }
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLen) {
    throw new AiProviderError(400, 'VALIDATION_ERROR', `${label}不能为空且长度不能超过 ${maxLen}。`)
  }
  return trimmed
}

function parseModelsJson(raw: string): AiModelEntry[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? (parsed as AiModelEntry[]) : []
  } catch {
    return []
  }
}

function toPublicKey(row: PublicKeyRow): AiProviderKey {
  return {
    id: row.id,
    provider_id: row.provider_id,
    label: row.label,
    api_key_hint: row.api_key_hint,
    default_protocol: row.default_protocol,
    base_url_override: row.base_url_override,
    models: parseModelsJson(row.models_json),
    is_default: row.is_default === 1,
    default_model_id: row.default_model_id,
    last_test_ok:
      row.last_test_ok === null || row.last_test_ok === undefined ? null : row.last_test_ok === 1,
    last_test_model: row.last_test_model ?? null,
    last_test_latency_ms: row.last_test_latency_ms ?? null,
    last_test_message: row.last_test_message ?? null,
    last_tested_at: row.last_tested_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }
}

function toPublicRoute(row: RouteRow): AiFeatureRoute {
  return {
    feature: row.feature,
    key_id: row.key_id,
    model_id: row.model_id,
    fallback_key_id: row.fallback_key_id ?? null,
    fallback_model_id: row.fallback_model_id ?? null,
    enabled: row.enabled !== 0,
    updated_at: row.updated_at,
  }
}

function redactSecretMessage(message: string, rawApiKey?: string): string {
  let out = message
  if (rawApiKey) {
    out = out.split(rawApiKey).join('[REDACTED]')
    const trimmed = rawApiKey.trim()
    if (trimmed) out = out.split(trimmed).join('[REDACTED]')
  }
  return out.slice(0, 500)
}

function utcDateString(offsetDays = 0): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10)
}

function clampNonNegInt(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0
  return Math.floor(value)
}

function isVisibleTo(row: { visibility: string; created_by: string }, scope?: AiProviderScope): boolean {
  if (row.visibility === 'team') return true
  return Boolean(scope?.actorId && row.created_by === scope.actorId)
}

function pickModelFromList(models: readonly AiModelEntry[], modelId: string | undefined, defaultModelId: string | null): AiModelEntry | null {
  const target = modelId ?? defaultModelId ?? models[0]?.id
  if (!target) return null
  return models.find((item) => item.id === target) ?? null
}

export function createD1AiProviderStore(db: D1DatabaseLike, options: D1AiProviderStoreOptions) {
  const validateUrl = (raw: string): string => {
    const checked = validateProviderUrl(raw, {
      allowLocal: options.allowLocal,
      allowedHosts: options.allowedHosts,
    })
    if (!checked.ok) {
      throw new AiProviderError(400, 'INVALID_URL', checked.error)
    }
    return checked.normalizedUrl
  }

  const parseOptionalUrlOverride = (value: unknown): string | null => {
    if (value === undefined || value === null) return null
    if (typeof value !== 'string') {
      throw new AiProviderError(400, 'VALIDATION_ERROR', '覆盖地址必须是字符串。')
    }
    const trimmed = value.trim()
    if (!trimmed) return null
    return validateUrl(requiredText(trimmed, '覆盖地址', 2048))
  }

  const parseRequiredModels = (value: unknown): AiModelEntry[] => {
    let models: AiModelEntry[]
    try {
      models = validateModelsInput(value)
    } catch (err) {
      throw new AiProviderError(400, 'VALIDATION_ERROR', err instanceof Error ? err.message : '模型列表无效。')
    }
    if (models.length === 0) {
      throw new AiProviderError(400, 'VALIDATION_ERROR', '请至少配置一个模型。')
    }
    return models
  }

  const getVisibleProvider = async (id: string, scope?: AiProviderScope): Promise<ProviderRow | null> => {
    const row = await db
      .prepare('SELECT id, name, preset, base_url, visibility, created_by, created_at, updated_at FROM ai_providers WHERE id = ?1')
      .bind(id)
      .first<ProviderRow>()
    if (!row || !isVisibleTo(row, scope)) return null
    return row
  }

  const clearDefaultInScope = async (provider: ProviderRow, excludeKeyId: string): Promise<void> => {
    if (provider.visibility === 'team') {
      await db
        .prepare(
          `UPDATE ai_provider_keys SET is_default = 0
           WHERE id != ?1 AND provider_id IN (SELECT id FROM ai_providers WHERE visibility = 'team')`,
        )
        .bind(excludeKeyId)
        .run()
    } else {
      await db
        .prepare(
          `UPDATE ai_provider_keys SET is_default = 0
           WHERE id != ?1 AND provider_id IN (SELECT id FROM ai_providers WHERE visibility = 'private' AND created_by = ?2)`,
        )
        .bind(excludeKeyId, provider.created_by)
        .run()
    }
  }

  const listProviders = async (scope?: AiProviderScope): Promise<AiProvider[]> => {
    const providerQuery = scope?.actorId
      ? db
          .prepare(
            `SELECT id, name, preset, base_url, visibility, created_by, created_at, updated_at
             FROM ai_providers WHERE visibility = 'team' OR created_by = ?1
             ORDER BY created_at ASC, id ASC`,
          )
          .bind(scope.actorId)
      : db.prepare(
          `SELECT id, name, preset, base_url, visibility, created_by, created_at, updated_at
           FROM ai_providers WHERE visibility = 'team'
           ORDER BY created_at ASC, id ASC`,
        )

    const keyQuery = scope?.actorId
      ? db
          .prepare(
            `SELECT k.id, k.provider_id, k.label, k.api_key_hint, k.default_protocol,
                    k.base_url_override, k.models_json, k.is_default, k.default_model_id,
                    k.last_test_ok, k.last_test_model, k.last_test_latency_ms, k.last_test_message, k.last_tested_at,
                    k.created_at, k.updated_at
             FROM ai_provider_keys k
             INNER JOIN ai_providers p ON p.id = k.provider_id
             WHERE p.visibility = 'team' OR p.created_by = ?1
             ORDER BY k.created_at ASC, k.id ASC`,
          )
          .bind(scope.actorId)
      : db.prepare(
          `SELECT k.id, k.provider_id, k.label, k.api_key_hint, k.default_protocol,
                  k.base_url_override, k.models_json, k.is_default, k.default_model_id,
                  k.last_test_ok, k.last_test_model, k.last_test_latency_ms, k.last_test_message, k.last_tested_at,
                  k.created_at, k.updated_at
           FROM ai_provider_keys k
           INNER JOIN ai_providers p ON p.id = k.provider_id
           WHERE p.visibility = 'team'
           ORDER BY k.created_at ASC, k.id ASC`,
        )

    const [pRes, kRes] = await Promise.all([providerQuery.all<ProviderRow>(), keyQuery.all<PublicKeyRow>()])
    const groups = new Map<string, AiProvider>()
    for (const row of pRes.results ?? []) {
      groups.set(row.id, {
        ...row,
        editable: row.visibility === 'team' || Boolean(scope?.actorId && row.created_by === scope.actorId),
        keys: [],
      })
    }
    for (const keyRow of kRes.results ?? []) {
      const parent = groups.get(keyRow.provider_id)
      if (parent) parent.keys.push(toPublicKey(keyRow))
    }
    return [...groups.values()]
  }

  const validateKeyPayload = (input: AiProviderKeyInput, defaultLabel: string) => {
    let label = defaultLabel
    if (input.label !== undefined && input.label !== null) {
      if (typeof input.label !== 'string') {
        throw new AiProviderError(400, 'VALIDATION_ERROR', '密钥名称必须是字符串。')
      }
      const trimmedLabel = input.label.trim()
      if (trimmedLabel.length > 128) {
        throw new AiProviderError(400, 'VALIDATION_ERROR', '密钥名称不能超过 128 个字符。')
      }
      if (trimmedLabel) label = trimmedLabel
    }
    if (!isAiProtocol(input.default_protocol)) {
      throw new AiProviderError(400, 'VALIDATION_ERROR', '默认协议无效。')
    }
    const rawKey = typeof input.api_key === 'string' ? input.api_key.trim() : ''
    if (!rawKey || !/^[!-~]{8,4096}$/.test(rawKey)) {
      throw new AiProviderError(400, 'VALIDATION_ERROR', 'API Key 格式无效（需 8~4096 个可见 ASCII 字符）。')
    }
    const models = parseRequiredModels(input.models)
    const defaultModelId = input.default_model_id ?? models[0]?.id ?? null
    if (defaultModelId !== null && !models.some((item) => item.id === defaultModelId)) {
      throw new AiProviderError(400, 'VALIDATION_ERROR', '默认模型必须存在于模型列表中。')
    }
    const baseUrlOverride = parseOptionalUrlOverride(input.base_url_override)
    const isDefault = input.is_default === true ? 1 : 0
    return {
      label,
      defaultProtocol: input.default_protocol,
      rawKey,
      models,
      defaultModelId,
      baseUrlOverride,
      isDefault,
    }
  }

  const createProvider = async (
    input: AiProviderInput,
    scope?: AiProviderScope,
  ): Promise<{ id: string; key_id?: string }> => {
    const name = requiredText(input.name, '供应商名称')
    const preset = input.preset ?? 'custom'
    if (!isProviderPresetId(preset)) {
      throw new AiProviderError(400, 'VALIDATION_ERROR', '供应商预设无效。')
    }
    const visibility = input.visibility ?? 'team'
    if (!isProviderVisibility(visibility)) {
      throw new AiProviderError(400, 'VALIDATION_ERROR', '可见性配置无效。')
    }
    const actorId = scope?.actorId?.trim() || ''
    if (visibility === 'private' && !actorId) {
      throw new AiProviderError(400, 'VALIDATION_ERROR', '创建私有供应商必须提供操作者身份。')
    }
    const baseUrl = validateUrl(requiredText(input.base_url, 'Base URL', 2048))

    let preparedKey: {
      id: string
      label: string
      encrypted: string
      hint: string
      defaultProtocol: AiProtocol
      baseUrlOverride: string | null
      models: AiModelEntry[]
      isDefault: number
      defaultModelId: string | null
    } | null = null

    if (input.initial_key !== undefined && input.initial_key !== null) {
      if (typeof input.initial_key !== 'object' || Array.isArray(input.initial_key)) {
        throw new AiProviderError(400, 'VALIDATION_ERROR', '初始密钥格式无效。')
      }
      const validatedKey = validateKeyPayload(input.initial_key, '默认密钥')
      const keyId = crypto.randomUUID()
      const encrypted = await encryptApiKey(options.secret, keyId, validatedKey.rawKey, options.hkdfInfo)
      preparedKey = {
        id: keyId,
        label: validatedKey.label,
        encrypted,
        hint: maskApiKey(validatedKey.rawKey),
        defaultProtocol: validatedKey.defaultProtocol,
        baseUrlOverride: validatedKey.baseUrlOverride,
        models: validatedKey.models,
        isDefault: validatedKey.isDefault,
        defaultModelId: validatedKey.defaultModelId,
      }
    }

    const id = crypto.randomUUID()
    const now = Date.now()
    const createdBy = actorId || 'system'
    await db
      .prepare(
        `INSERT INTO ai_providers (id, name, preset, base_url, visibility, created_by, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
      )
      .bind(id, name, preset, baseUrl, visibility, createdBy, now, now)
      .run()

    if (preparedKey) {
      try {
        await db
          .prepare(
            `INSERT INTO ai_provider_keys (
              id, provider_id, label, api_key_enc, api_key_hint, default_protocol,
              base_url_override, models_json, is_default, default_model_id, created_at, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
          )
          .bind(
            preparedKey.id,
            id,
            preparedKey.label,
            preparedKey.encrypted,
            preparedKey.hint,
            preparedKey.defaultProtocol,
            preparedKey.baseUrlOverride,
            JSON.stringify(preparedKey.models),
            preparedKey.isDefault,
            preparedKey.defaultModelId,
            now,
            now,
          )
          .run()
        if (preparedKey.isDefault === 1) {
          await clearDefaultInScope(
            {
              id,
              name,
              preset,
              base_url: baseUrl,
              visibility,
              created_by: createdBy,
              created_at: now,
              updated_at: now,
            },
            preparedKey.id,
          )
        }
      } catch (err) {
        await db.prepare('DELETE FROM ai_provider_keys WHERE id = ?1').bind(preparedKey.id).run().catch(() => {})
        await db.prepare('DELETE FROM ai_providers WHERE id = ?1').bind(id).run().catch(() => {})
        throw err
      }
      return { id, key_id: preparedKey.id }
    }

    return { id }
  }

  const updateProvider = async (
    id: string,
    input: Partial<AiProviderInput>,
    scope?: AiProviderScope,
  ): Promise<{ id: string }> => {
    const existing = await getVisibleProvider(id, scope)
    if (!existing) throw new AiProviderError(404, 'NOT_FOUND', '供应商不存在或无权访问。')

    const name = input.name !== undefined ? requiredText(input.name, '供应商名称') : existing.name
    const preset = input.preset ?? existing.preset
    if (!isProviderPresetId(preset)) {
      throw new AiProviderError(400, 'VALIDATION_ERROR', '供应商预设无效。')
    }
    const visibility = input.visibility ?? existing.visibility
    if (!isProviderVisibility(visibility)) {
      throw new AiProviderError(400, 'VALIDATION_ERROR', '可见性配置无效。')
    }
    const actorId = scope?.actorId?.trim() || ''
    if (visibility === 'private') {
      if (!actorId) {
        throw new AiProviderError(400, 'VALIDATION_ERROR', '私有供应商必须提供操作者身份。')
      }
      if (existing.visibility !== 'private' && existing.created_by !== actorId) {
        throw new AiProviderError(403, 'FORBIDDEN', '仅创建者可将供应商切换为私有。')
      }
    }
    const baseUrl =
      input.base_url !== undefined ? validateUrl(requiredText(input.base_url, 'Base URL', 2048)) : existing.base_url
    if (new URL(baseUrl).origin !== new URL(existing.base_url).origin) {
      const inheritingKey = await db
        .prepare('SELECT id FROM ai_provider_keys WHERE provider_id = ?1 AND base_url_override IS NULL LIMIT 1')
        .bind(id)
        .first<{ id: string }>()
      if (inheritingKey) {
        throw new AiProviderError(
          400,
          'VALIDATION_ERROR',
          '存在继承该供应商 Base URL 的密钥；跨源修改地址前请先删除或为这些密钥重新配置地址与 API Key。',
        )
      }
    }
    const now = Date.now()
    await db
      .prepare(
        `UPDATE ai_providers SET name = ?1, preset = ?2, base_url = ?3, visibility = ?4, updated_at = ?5 WHERE id = ?6`,
      )
      .bind(name, preset, baseUrl, visibility, now, id)
      .run()

    if (visibility !== existing.visibility) {
      if (existing.visibility === 'team' && visibility === 'private') {
        await db
          .prepare(
            `UPDATE ai_feature_routes
             SET key_id = NULL, model_id = NULL, updated_at = ?1
             WHERE key_id IN (SELECT id FROM ai_provider_keys WHERE provider_id = ?2)`,
          )
          .bind(now, id)
          .run()
        await db
          .prepare(
            `UPDATE ai_feature_routes
             SET fallback_key_id = NULL, fallback_model_id = NULL, updated_at = ?1
             WHERE fallback_key_id IN (SELECT id FROM ai_provider_keys WHERE provider_id = ?2)`,
          )
          .bind(now, id)
          .run()
      }
      const defaultKey = await db
        .prepare(
          `SELECT id FROM ai_provider_keys
           WHERE provider_id = ?1 AND is_default = 1
           ORDER BY updated_at DESC, id ASC LIMIT 1`,
        )
        .bind(id)
        .first<{ id: string }>()
      if (defaultKey) {
        await clearDefaultInScope({ ...existing, visibility }, defaultKey.id)
      }
    }
    return { id }
  }

  const deleteProvider = async (id: string, scope?: AiProviderScope): Promise<{ ok: true }> => {
    const existing = await getVisibleProvider(id, scope)
    if (!existing) throw new AiProviderError(404, 'NOT_FOUND', '供应商不存在或无权访问。')
    const now = Date.now()
    await db
      .prepare(
        `UPDATE ai_feature_routes
         SET key_id = NULL, model_id = NULL, updated_at = ?1
         WHERE key_id IN (SELECT id FROM ai_provider_keys WHERE provider_id = ?2)`,
      )
      .bind(now, id)
      .run()
    await db
      .prepare(
        `UPDATE ai_feature_routes
         SET fallback_key_id = NULL, fallback_model_id = NULL, updated_at = ?1
         WHERE fallback_key_id IN (SELECT id FROM ai_provider_keys WHERE provider_id = ?2)`,
      )
      .bind(now, id)
      .run()
    if (existing.visibility === 'private') {
      await db.prepare('DELETE FROM ai_usage_daily WHERE provider_id = ?1').bind(id).run()
    }
    await db.prepare('DELETE FROM ai_providers WHERE id = ?1').bind(id).run()
    return { ok: true }
  }

  const createKey = async (
    providerId: string,
    input: AiProviderKeyInput,
    scope?: AiProviderScope,
  ): Promise<{ id: string }> => {
    const provider = await getVisibleProvider(providerId, scope)
    if (!provider) throw new AiProviderError(404, 'NOT_FOUND', '供应商不存在或无权访问。')

    let defaultLabel = '默认密钥'
    if (typeof input.label !== 'string' || !input.label.trim()) {
      const existingRows = await db
        .prepare('SELECT label FROM ai_provider_keys WHERE provider_id = ?1')
        .bind(providerId)
        .all<{ label: string }>()
      const usedLabels = new Set((existingRows.results ?? []).map((row) => row.label))
      if (usedLabels.has('默认密钥')) {
        let index = 2
        while (usedLabels.has(`密钥 ${index}`)) {
          index += 1
        }
        defaultLabel = `密钥 ${index}`
      }
    }

    const validated = validateKeyPayload(input, defaultLabel)
    const id = crypto.randomUUID()
    const encrypted = await encryptApiKey(options.secret, id, validated.rawKey, options.hkdfInfo)
    const hint = maskApiKey(validated.rawKey)
    const now = Date.now()

    await db
      .prepare(
        `INSERT INTO ai_provider_keys (
          id, provider_id, label, api_key_enc, api_key_hint, default_protocol,
          base_url_override, models_json, is_default, default_model_id, created_at, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
      )
      .bind(
        id,
        providerId,
        validated.label,
        encrypted,
        hint,
        validated.defaultProtocol,
        validated.baseUrlOverride,
        JSON.stringify(validated.models),
        validated.isDefault,
        validated.defaultModelId,
        now,
        now,
      )
      .run()

    if (validated.isDefault === 1) await clearDefaultInScope(provider, id)
    return { id }
  }

  const getVisibleKey = async (keyId: string, scope?: AiProviderScope): Promise<KeyJoinRow | null> => {
    const row = await db
      .prepare(
        `SELECT k.id, k.provider_id, k.label, k.api_key_enc, k.api_key_hint, k.default_protocol,
                k.base_url_override, k.models_json, k.is_default, k.default_model_id, k.last_test_model,
                k.created_at, k.updated_at,
                p.base_url AS provider_base_url, p.visibility AS provider_visibility, p.created_by AS provider_created_by
         FROM ai_provider_keys k
         INNER JOIN ai_providers p ON p.id = k.provider_id
         WHERE k.id = ?1`,
      )
      .bind(keyId)
      .first<KeyJoinRow>()
    if (!row || !isVisibleTo({ visibility: row.provider_visibility, created_by: row.provider_created_by }, scope)) {
      return null
    }
    return row
  }

  const updateKey = async (
    keyId: string,
    input: Partial<AiProviderKeyInput>,
    scope?: AiProviderScope,
  ): Promise<{ id: string }> => {
    const existing = await getVisibleKey(keyId, scope)
    if (!existing) throw new AiProviderError(404, 'NOT_FOUND', '密钥不存在或无权访问。')

    let label = existing.label
    if (input.label !== undefined && input.label !== null) {
      if (typeof input.label !== 'string') {
        throw new AiProviderError(400, 'VALIDATION_ERROR', '密钥名称必须是字符串。')
      }
      const trimmedLabel = input.label.trim()
      if (trimmedLabel.length > 128) {
        throw new AiProviderError(400, 'VALIDATION_ERROR', '密钥名称不能超过 128 个字符。')
      }
      if (trimmedLabel) label = trimmedLabel
    }
    const defaultProtocol = input.default_protocol ?? existing.default_protocol
    if (!isAiProtocol(defaultProtocol)) {
      throw new AiProviderError(400, 'VALIDATION_ERROR', '默认协议无效。')
    }

    let models = parseModelsJson(existing.models_json)
    if (input.models !== undefined) {
      models = parseRequiredModels(input.models)
    }

    const defaultModelId =
      input.default_model_id !== undefined
        ? input.default_model_id || null
        : existing.default_model_id && models.some((item) => item.id === existing.default_model_id)
          ? existing.default_model_id
          : (models[0]?.id ?? null)
    if (defaultModelId !== null && !models.some((item) => item.id === defaultModelId)) {
      throw new AiProviderError(400, 'VALIDATION_ERROR', '默认模型必须存在于模型列表中。')
    }

    const baseUrlOverride =
      input.base_url_override !== undefined
        ? parseOptionalUrlOverride(input.base_url_override)
        : existing.base_url_override

    const rawKey = typeof input.api_key === 'string' ? input.api_key.trim() : ''
    const oldEffectiveUrl = existing.base_url_override || existing.provider_base_url
    const newEffectiveUrl = baseUrlOverride || existing.provider_base_url
    if (!rawKey && new URL(newEffectiveUrl).origin !== new URL(oldEffectiveUrl).origin) {
      throw new AiProviderError(
        400,
        'VALIDATION_ERROR',
        '修改为跨源 Base URL 覆盖时必须重新提供 API Key。',
      )
    }

    let apiKeyEnc = existing.api_key_enc
    let apiKeyHint = existing.api_key_hint
    if (rawKey) {
      if (!/^[!-~]{8,4096}$/.test(rawKey)) {
        throw new AiProviderError(400, 'VALIDATION_ERROR', 'API Key 格式无效（需 8~4096 个可见 ASCII 字符）。')
      }
      apiKeyEnc = await encryptApiKey(options.secret, keyId, rawKey, options.hkdfInfo)
      apiKeyHint = maskApiKey(rawKey)
    }

    const isDefault = input.is_default !== undefined ? (input.is_default ? 1 : 0) : existing.is_default
    const shouldResetHealth =
      Boolean(rawKey) ||
      baseUrlOverride !== existing.base_url_override ||
      defaultProtocol !== existing.default_protocol ||
      (input.models !== undefined &&
        Boolean(existing.last_test_model) &&
        !models.some((item) => item.id === existing.last_test_model))
    const now = Date.now()
    const updateSql = shouldResetHealth
      ? `UPDATE ai_provider_keys
         SET label = ?1, api_key_enc = ?2, api_key_hint = ?3, default_protocol = ?4,
             base_url_override = ?5, models_json = ?6, is_default = ?7, default_model_id = ?8, updated_at = ?9,
             last_test_ok = NULL, last_test_model = NULL, last_test_latency_ms = NULL,
             last_test_message = NULL, last_tested_at = NULL
         WHERE id = ?10`
      : `UPDATE ai_provider_keys
         SET label = ?1, api_key_enc = ?2, api_key_hint = ?3, default_protocol = ?4,
             base_url_override = ?5, models_json = ?6, is_default = ?7, default_model_id = ?8, updated_at = ?9
         WHERE id = ?10`
    await db
      .prepare(updateSql)
      .bind(
        label,
        apiKeyEnc,
        apiKeyHint,
        defaultProtocol,
        baseUrlOverride,
        JSON.stringify(models),
        isDefault,
        defaultModelId,
        now,
        keyId,
      )
      .run()

    if (input.models !== undefined) {
      const modelIds = new Set(models.map((item) => item.id))
      const boundRoutes = await db
        .prepare('SELECT feature, model_id FROM ai_feature_routes WHERE key_id = ?1 AND model_id IS NOT NULL')
        .bind(keyId)
        .all<{ feature: string; model_id: string }>()
      for (const route of boundRoutes.results ?? []) {
        if (!modelIds.has(route.model_id)) {
          await db
            .prepare('UPDATE ai_feature_routes SET model_id = NULL, updated_at = ?1 WHERE feature = ?2')
            .bind(now, route.feature)
            .run()
        }
      }
      const boundFallbackRoutes = await db
        .prepare(
          'SELECT feature, fallback_model_id FROM ai_feature_routes WHERE fallback_key_id = ?1 AND fallback_model_id IS NOT NULL',
        )
        .bind(keyId)
        .all<{ feature: string; fallback_model_id: string }>()
      for (const route of boundFallbackRoutes.results ?? []) {
        if (!modelIds.has(route.fallback_model_id)) {
          await db
            .prepare(
              'UPDATE ai_feature_routes SET fallback_model_id = NULL, updated_at = ?1 WHERE feature = ?2',
            )
            .bind(now, route.feature)
            .run()
        }
      }
    }

    if (isDefault === 1) {
      await clearDefaultInScope(
        {
          id: existing.provider_id,
          name: '',
          preset: 'custom',
          base_url: existing.provider_base_url,
          visibility: existing.provider_visibility,
          created_by: existing.provider_created_by,
          created_at: 0,
          updated_at: 0,
        },
        keyId,
      )
    }
    return { id: keyId }
  }

  const deleteKey = async (keyId: string, scope?: AiProviderScope): Promise<{ ok: true }> => {
    const existing = await getVisibleKey(keyId, scope)
    if (!existing) throw new AiProviderError(404, 'NOT_FOUND', '密钥不存在或无权访问。')
    const now = Date.now()
    await db
      .prepare('UPDATE ai_feature_routes SET key_id = NULL, model_id = NULL, updated_at = ?1 WHERE key_id = ?2')
      .bind(now, keyId)
      .run()
    await db
      .prepare(
        'UPDATE ai_feature_routes SET fallback_key_id = NULL, fallback_model_id = NULL, updated_at = ?1 WHERE fallback_key_id = ?2',
      )
      .bind(now, keyId)
      .run()
    await db.prepare('DELETE FROM ai_provider_keys WHERE id = ?1').bind(keyId).run()
    return { ok: true }
  }

  const listRoutes = async (scope?: AiProviderScope): Promise<AiFeatureRoute[]> => {
    const query = scope?.actorId
      ? db
          .prepare(
            `SELECT r.feature, r.key_id, r.model_id, r.fallback_key_id, r.fallback_model_id, r.enabled, r.updated_at
             FROM ai_feature_routes r
             LEFT JOIN ai_provider_keys k ON k.id = r.key_id
             LEFT JOIN ai_providers p ON p.id = k.provider_id
             LEFT JOIN ai_provider_keys fk ON fk.id = r.fallback_key_id
             LEFT JOIN ai_providers fp ON fp.id = fk.provider_id
             WHERE (r.key_id IS NULL OR p.visibility = 'team' OR p.created_by = ?1)
               AND (r.fallback_key_id IS NULL OR fp.visibility = 'team' OR fp.created_by = ?1)
             ORDER BY r.feature ASC`,
          )
          .bind(scope.actorId)
      : db.prepare(
          `SELECT r.feature, r.key_id, r.model_id, r.fallback_key_id, r.fallback_model_id, r.enabled, r.updated_at
           FROM ai_feature_routes r
           LEFT JOIN ai_provider_keys k ON k.id = r.key_id
           LEFT JOIN ai_providers p ON p.id = k.provider_id
           LEFT JOIN ai_provider_keys fk ON fk.id = r.fallback_key_id
           LEFT JOIN ai_providers fp ON fp.id = fk.provider_id
           WHERE (r.key_id IS NULL OR p.visibility = 'team')
             AND (r.fallback_key_id IS NULL OR fp.visibility = 'team')
           ORDER BY r.feature ASC`,
        )
    const res = await query.all<RouteRow>()
    return (res.results ?? []).map(toPublicRoute)
  }

  const setRoute = async (
    feature: string,
    input: AiFeatureRouteInput,
    scope?: AiProviderScope,
  ): Promise<AiFeatureRoute> => {
    const cleanFeature = requiredText(feature, '场景标识', 128)
    const keyId = input.key_id ? requiredText(input.key_id, '密钥 ID', 128) : null
    const modelId = input.model_id ? requiredText(input.model_id, '模型 ID', 256) : null
    const fallbackKeyId = input.fallback_key_id
      ? requiredText(input.fallback_key_id, '备用密钥 ID', 128)
      : null
    const fallbackModelId = input.fallback_model_id
      ? requiredText(input.fallback_model_id, '备用模型 ID', 256)
      : null

    if (input.enabled !== undefined && typeof input.enabled !== 'boolean') {
      throw new AiProviderError(400, 'VALIDATION_ERROR', 'enabled 必须是布尔值。')
    }
    const enabled = input.enabled ?? true

    if (keyId) {
      const key = await getVisibleKey(keyId, scope)
      if (!key) throw new AiProviderError(404, 'NOT_FOUND', '路由引用的密钥不存在或无权访问。')
      if (key.provider_visibility !== 'team') {
        throw new AiProviderError(400, 'VALIDATION_ERROR', '全局场景路由仅支持绑定团队共享密钥。')
      }
      if (modelId && !parseModelsJson(key.models_json).some((item) => item.id === modelId)) {
        throw new AiProviderError(400, 'VALIDATION_ERROR', '路由引用的模型不在该密钥的模型列表中。')
      }
    } else if (modelId) {
      throw new AiProviderError(400, 'VALIDATION_ERROR', '未指定密钥时不能单独指定模型。')
    }

    if (fallbackKeyId) {
      const fbKey = await getVisibleKey(fallbackKeyId, scope)
      if (!fbKey) throw new AiProviderError(404, 'NOT_FOUND', '备用路由引用的密钥不存在或无权访问。')
      if (fbKey.provider_visibility !== 'team') {
        throw new AiProviderError(400, 'VALIDATION_ERROR', '备用场景路由仅支持绑定团队共享密钥。')
      }
      if (
        fallbackModelId &&
        !parseModelsJson(fbKey.models_json).some((item) => item.id === fallbackModelId)
      ) {
        throw new AiProviderError(400, 'VALIDATION_ERROR', '备用路由引用的模型不在该密钥的模型列表中。')
      }
    } else if (fallbackModelId) {
      throw new AiProviderError(400, 'VALIDATION_ERROR', '未指定备用密钥时不能单独指定备用模型。')
    }

    const updatedAt = Date.now()
    await db
      .prepare(
        `INSERT INTO ai_feature_routes (
          feature, key_id, model_id, fallback_key_id, fallback_model_id, enabled, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(feature) DO UPDATE SET
           key_id = excluded.key_id,
           model_id = excluded.model_id,
           fallback_key_id = excluded.fallback_key_id,
           fallback_model_id = excluded.fallback_model_id,
           enabled = excluded.enabled,
           updated_at = excluded.updated_at`,
      )
      .bind(cleanFeature, keyId, modelId, fallbackKeyId, fallbackModelId, enabled ? 1 : 0, updatedAt)
      .run()
    return {
      feature: cleanFeature,
      key_id: keyId,
      model_id: modelId,
      fallback_key_id: fallbackKeyId,
      fallback_model_id: fallbackModelId,
      enabled,
      updated_at: updatedAt,
    }
  }

  const deleteRoute = async (feature: string): Promise<{ ok: true }> => {
    const cleanFeature = requiredText(feature, '场景标识', 128)
    await db.prepare('DELETE FROM ai_feature_routes WHERE feature = ?1').bind(cleanFeature).run()
    return { ok: true }
  }

  const resolveFromRow = async (row: KeyJoinRow, modelId?: string): Promise<ResolvedAiModel | null> => {
    const models = parseModelsJson(row.models_json)
    const model = pickModelFromList(models, modelId, row.default_model_id)
    if (!model) return null
    const apiKey = await decryptApiKey(options.secret, row.id, row.api_key_enc, options.hkdfInfo)
    return {
      keyId: row.id,
      providerId: row.provider_id,
      baseUrl: row.base_url_override || row.provider_base_url,
      apiKey,
      model: model.id,
      protocol: model.protocol ?? row.default_protocol,
    }
  }

  const resolveModelByKey = async (
    keyId: string,
    modelId?: string,
    scope?: AiProviderScope,
  ): Promise<ResolvedAiModel | null> => {
    const row = await getVisibleKey(keyId, scope)
    if (!row) return null
    return resolveFromRow(row, modelId)
  }

  const resolveDefaultModel = async (scope?: AiProviderScope): Promise<ResolvedAiModel | null> => {
    const query = scope?.actorId
      ? db
          .prepare(
            `SELECT k.id, k.provider_id, k.label, k.api_key_enc, k.api_key_hint, k.default_protocol,
                    k.base_url_override, k.models_json, k.is_default, k.default_model_id, k.created_at, k.updated_at,
                    p.base_url AS provider_base_url, p.visibility AS provider_visibility, p.created_by AS provider_created_by
             FROM ai_provider_keys k
             INNER JOIN ai_providers p ON p.id = k.provider_id
             WHERE p.visibility = 'team' OR p.created_by = ?1
             ORDER BY k.is_default DESC, k.updated_at DESC, k.id ASC`,
          )
          .bind(scope.actorId)
      : db.prepare(
          `SELECT k.id, k.provider_id, k.label, k.api_key_enc, k.api_key_hint, k.default_protocol,
                  k.base_url_override, k.models_json, k.is_default, k.default_model_id, k.created_at, k.updated_at,
                  p.base_url AS provider_base_url, p.visibility AS provider_visibility, p.created_by AS provider_created_by
           FROM ai_provider_keys k
           INNER JOIN ai_providers p ON p.id = k.provider_id
           WHERE p.visibility = 'team'
           ORDER BY k.is_default DESC, k.updated_at DESC, k.id ASC`,
        )
    const rows = (await query.all<KeyJoinRow>()).results ?? []
    for (const row of rows) {
      const resolved = await resolveFromRow(row)
      if (resolved) return resolved
    }
    return null
  }

  const resolveTargetsForFeature = async (
    feature: string,
    scope?: AiProviderScope,
  ): Promise<ResolvedAiModel[]> => {
    const route = await db
      .prepare(
        `SELECT feature, key_id, model_id, fallback_key_id, fallback_model_id, enabled, updated_at
         FROM ai_feature_routes WHERE feature = ?1`,
      )
      .bind(feature)
      .first<RouteRow>()
    if (route && route.enabled === 0) return []

    const targets: ResolvedAiModel[] = []
    const seen = new Set<string>()
    const pushUnique = (item: ResolvedAiModel | null) => {
      if (!item) return
      const key = `${item.keyId}::${item.model}`
      if (seen.has(key)) return
      seen.add(key)
      targets.push(item)
    }

    let primary: ResolvedAiModel | null = null
    if (route?.key_id) {
      primary = await resolveModelByKey(route.key_id, route.model_id ?? undefined, scope)
      if (!primary) primary = await resolveModelByKey(route.key_id, undefined, scope)
    }
    if (!primary) {
      primary = await resolveDefaultModel(scope)
    }
    pushUnique(primary)

    if (route?.fallback_key_id) {
      let fallback = await resolveModelByKey(
        route.fallback_key_id,
        route.fallback_model_id ?? undefined,
        scope,
      )
      if (!fallback) fallback = await resolveModelByKey(route.fallback_key_id, undefined, scope)
      pushUnique(fallback)
    }

    return targets
  }

  const resolveModelForFeature = async (
    feature: string,
    scope?: AiProviderScope,
  ): Promise<ResolvedAiModel | null> => {
    const targets = await resolveTargetsForFeature(feature, scope)
    return targets[0] ?? null
  }

  const persistKeyTestResult = async (
    keyId: string,
    result: AiTestKeyResult,
    rawApiKey?: string,
  ): Promise<void> => {
    const safeMessage = redactSecretMessage(result.message, rawApiKey)
    await db
      .prepare(
        `UPDATE ai_provider_keys
         SET last_test_ok = ?1, last_test_model = ?2, last_test_latency_ms = ?3,
             last_test_message = ?4, last_tested_at = ?5
         WHERE id = ?6`,
      )
      .bind(
        result.ok ? 1 : 0,
        result.model || null,
        clampNonNegInt(result.latencyMs),
        safeMessage,
        Date.now(),
        keyId,
      )
      .run()
  }

  const resolveAdhocTarget = async (
    input: { key_id?: unknown; api_key?: unknown; base_url?: unknown; protocol?: unknown },
    scope?: AiProviderScope,
  ): Promise<{
    row: KeyJoinRow | null
    apiKey: string
    baseUrl: string
    protocol?: AiProtocol
    hasUnsavedApiKey: boolean
    storedEffectiveBaseUrl?: string
  }> => {
    const readOptStr = (value: unknown, fieldLabel: string): string => {
      if (value === undefined || value === null) return ''
      if (typeof value !== 'string') {
        throw new AiProviderError(400, 'VALIDATION_ERROR', `${fieldLabel}必须是字符串。`)
      }
      return value.trim()
    }
    const keyId = readOptStr(input.key_id, '密钥 ID')
    const rawApiKey = readOptStr(input.api_key, 'API Key')
    const rawBaseUrl = readOptStr(input.base_url, 'Base URL')

    let explicitProtocol: AiProtocol | undefined
    if (input.protocol !== undefined && input.protocol !== null && input.protocol !== '') {
      if (!isAiProtocol(input.protocol)) {
        throw new AiProviderError(400, 'VALIDATION_ERROR', '协议无效。')
      }
      explicitProtocol = input.protocol
    }

    if (rawApiKey && !/^[!-~]{8,4096}$/.test(rawApiKey)) {
      throw new AiProviderError(400, 'VALIDATION_ERROR', 'API Key 格式无效（需 8~4096 个可见 ASCII 字符）。')
    }

    if (keyId) {
      const row = await getVisibleKey(keyId, scope)
      if (!row) throw new AiProviderError(404, 'NOT_FOUND', '密钥不存在或无权访问。')
      const apiKey = rawApiKey || (await decryptApiKey(options.secret, row.id, row.api_key_enc, options.hkdfInfo))
      const storedEffectiveBaseUrl = row.base_url_override || row.provider_base_url
      const baseUrl = validateUrl(
        requiredText(rawBaseUrl || storedEffectiveBaseUrl, 'Base URL', 2048),
      )
      if (!rawApiKey && rawBaseUrl && new URL(baseUrl).origin !== new URL(storedEffectiveBaseUrl).origin) {
        throw new AiProviderError(
          400,
          'VALIDATION_ERROR',
          '未重新提供 API Key 时，不允许将已保存密钥用于跨源 Base URL。',
        )
      }
      return {
        row,
        apiKey,
        baseUrl,
        protocol: explicitProtocol,
        hasUnsavedApiKey: Boolean(rawApiKey),
        storedEffectiveBaseUrl,
      }
    }

    if (!rawApiKey) {
      throw new AiProviderError(400, 'VALIDATION_ERROR', '请提供 API Key 或已保存的密钥 ID。')
    }
    const baseUrl = validateUrl(requiredText(rawBaseUrl, 'Base URL', 2048))
    return {
      row: null,
      apiKey: rawApiKey,
      baseUrl,
      protocol: explicitProtocol,
      hasUnsavedApiKey: true,
    }
  }

  const discoverModels = async (
    input: AiDiscoverModelsInput,
    scope?: AiProviderScope,
    fetcher?: typeof fetch,
  ): Promise<AiModelEntry[]> => {
    const target = await resolveAdhocTarget(input, scope)
    const protocol = target.protocol ?? target.row?.default_protocol ?? 'openai_chat'
    try {
      return await serverDiscoverModels({
        baseUrl: target.baseUrl,
        apiKey: target.apiKey,
        protocol,
        allowLocal: options.allowLocal,
        allowedHosts: options.allowedHosts,
        fetcher,
      })
    } catch (err) {
      if (err instanceof AiProviderError) throw err
      throw new AiProviderError(502, 'UPSTREAM_ERROR', err instanceof Error ? err.message : '拉取模型失败。')
    }
  }

  const testConnection = async (
    input: AiTestConnectionInput,
    scope?: AiProviderScope,
    fetcher?: typeof fetch,
  ): Promise<AiTestKeyResult> => {
    if (input.model !== undefined && input.model !== null && typeof input.model !== 'string') {
      throw new AiProviderError(400, 'VALIDATION_ERROR', '模型 ID 必须是字符串。')
    }
    const requestedModel = typeof input.model === 'string' ? input.model.trim() : ''
    if (requestedModel.length > 256) {
      throw new AiProviderError(400, 'VALIDATION_ERROR', '模型 ID 长度不能超过 256。')
    }
    const target = await resolveAdhocTarget(input, scope)

    let model = requestedModel
    let protocol: AiProtocol
    if (target.row) {
      const models = parseModelsJson(target.row.models_json)
      if (model) {
        const stored = models.find((item) => item.id === model)
        protocol = target.protocol ?? stored?.protocol ?? target.row.default_protocol
      } else {
        const picked = pickModelFromList(models, undefined, target.row.default_model_id)
        if (!picked) {
          throw new AiProviderError(400, 'VALIDATION_ERROR', '请指定要测试的模型 ID。')
        }
        model = picked.id
        protocol = target.protocol ?? picked.protocol ?? target.row.default_protocol
      }
    } else {
      model = requiredText(input.model, '模型 ID', 256)
      protocol = target.protocol ?? inferProtocolForModel(model, 'openai_chat')
    }

    const result = await testModelKey({
      baseUrl: target.baseUrl,
      apiKey: target.apiKey,
      model,
      protocol,
      allowLocal: options.allowLocal,
      allowedHosts: options.allowedHosts,
      fetcher,
    })

    if (
      target.row &&
      !target.hasUnsavedApiKey &&
      target.storedEffectiveBaseUrl &&
      new URL(target.baseUrl).origin === new URL(target.storedEffectiveBaseUrl).origin
    ) {
      await persistKeyTestResult(target.row.id, result, target.apiKey)
    }

    return result
  }

  const testKey = async (
    keyId: string,
    modelId?: string,
    scope?: AiProviderScope,
    fetcher?: typeof fetch,
  ): Promise<AiTestKeyResult> => {
    const resolved = await resolveModelByKey(keyId, modelId, scope)
    if (!resolved) throw new AiProviderError(404, 'NOT_FOUND', '密钥或模型不存在。')
    const result = await testModelKey({
      baseUrl: resolved.baseUrl,
      apiKey: resolved.apiKey,
      model: resolved.model,
      protocol: resolved.protocol,
      allowLocal: options.allowLocal,
      allowedHosts: options.allowedHosts,
      fetcher,
    })
    await persistKeyTestResult(resolved.keyId, result, resolved.apiKey)
    return result
  }

  const recordUsage = async (entry: RecordAiUsageInput): Promise<void> => {
    const date =
      entry.date && /^\d{4}-\d{2}-\d{2}$/.test(entry.date) ? entry.date : utcDateString(0)
    const feature = requiredText(entry.feature, '场景标识', 128)
    const providerId = requiredText(entry.providerId, '供应商 ID', 128)
    const modelId = requiredText(entry.modelId, '模型 ID', 256)
    const errors = entry.ok ? 0 : 1
    const inputTokens = clampNonNegInt(entry.inputTokens)
    const outputTokens = clampNonNegInt(entry.outputTokens)
    const cachedTokens = clampNonNegInt(entry.cachedTokens)
    const latencyMs = clampNonNegInt(entry.latencyMs)

    await db
      .prepare(
        `INSERT INTO ai_usage_daily (
          date, feature, provider_id, model_id, requests, errors,
          input_tokens, output_tokens, cached_tokens, total_latency_ms
        ) VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(date, feature, provider_id, model_id) DO UPDATE SET
           requests = requests + 1,
           errors = errors + excluded.errors,
           input_tokens = input_tokens + excluded.input_tokens,
           output_tokens = output_tokens + excluded.output_tokens,
           cached_tokens = cached_tokens + excluded.cached_tokens,
           total_latency_ms = total_latency_ms + excluded.total_latency_ms`,
      )
      .bind(date, feature, providerId, modelId, errors, inputTokens, outputTokens, cachedTokens, latencyMs)
      .run()
  }

  const getUsageSummary = async (
    days = 7,
    featurePrefix?: string,
    scope?: AiProviderScope,
  ): Promise<AiUsageSummary> => {
    const clampedDays = Math.min(90, Math.max(1, Math.floor(Number.isFinite(days) ? days : 7)))
    const startDate = utcDateString(-(clampedDays - 1))
    const trimmedPrefix = featurePrefix?.trim()
    const conditions = ['u.date >= ?1']
    const bindings: unknown[] = [startDate]
    if (trimmedPrefix) {
      conditions.push(`u.feature LIKE ?${bindings.length + 1} ESCAPE '\\'`)
      bindings.push(`${trimmedPrefix.replace(/[\\%_]/g, '\\$&')}%`)
    }
    if (scope?.actorId) {
      conditions.push(
        `(p.id IS NULL OR p.visibility = 'team' OR p.created_by = ?${bindings.length + 1})`,
      )
      bindings.push(scope.actorId)
    } else {
      conditions.push(`(p.id IS NULL OR p.visibility = 'team')`)
    }

    const query = db
      .prepare(
        `SELECT u.feature,
                SUM(u.requests) AS requests,
                SUM(u.errors) AS errors,
                SUM(u.input_tokens) AS input_tokens,
                SUM(u.output_tokens) AS output_tokens,
                SUM(u.cached_tokens) AS cached_tokens,
                SUM(u.total_latency_ms) AS total_latency_ms
         FROM ai_usage_daily u
         LEFT JOIN ai_providers p ON p.id = u.provider_id
         WHERE ${conditions.join(' AND ')}
         GROUP BY u.feature`,
      )
      .bind(...bindings)

    const rows = (await query.all<UsageAggregateRow>()).results ?? []
    let totalRequests = 0
    let totalErrors = 0
    let inputTokens = 0
    let outputTokens = 0
    let cachedTokens = 0
    let totalLatencyMs = 0

    const byFeature: AiUsageFeatureStats[] = rows.map((row) => {
      const requests = clampNonNegInt(row.requests ?? 0)
      const errors = clampNonNegInt(row.errors ?? 0)
      const inT = clampNonNegInt(row.input_tokens ?? 0)
      const outT = clampNonNegInt(row.output_tokens ?? 0)
      const cacheT = clampNonNegInt(row.cached_tokens ?? 0)
      const latMs = clampNonNegInt(row.total_latency_ms ?? 0)
      totalRequests += requests
      totalErrors += errors
      inputTokens += inT
      outputTokens += outT
      cachedTokens += cacheT
      totalLatencyMs += latMs
      return {
        feature: row.feature,
        requests,
        errors,
        inputTokens: inT,
        outputTokens: outT,
        cachedTokens: cacheT,
        avgLatencyMs: requests > 0 ? Math.round(latMs / requests) : 0,
      }
    })

    byFeature.sort((a, b) => b.requests - a.requests || a.feature.localeCompare(b.feature))

    return {
      days: clampedDays,
      totalRequests,
      totalErrors,
      successRate: totalRequests > 0 ? (totalRequests - totalErrors) / totalRequests : 0,
      inputTokens,
      outputTokens,
      cachedTokens,
      avgLatencyMs: totalRequests > 0 ? Math.round(totalLatencyMs / totalRequests) : 0,
      byFeature,
    }
  }

  return {
    listProviders,
    createProvider,
    updateProvider,
    deleteProvider,
    createKey,
    updateKey,
    deleteKey,
    listRoutes,
    setRoute,
    deleteRoute,
    resolveModelByKey,
    resolveTargetsForFeature,
    resolveModelForFeature,
    discoverModels,
    testConnection,
    testKey,
    recordUsage,
    getUsageSummary,
  }
}

export type D1AiProviderStore = ReturnType<typeof createD1AiProviderStore>
