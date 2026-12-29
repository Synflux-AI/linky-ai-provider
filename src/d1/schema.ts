import type { D1DatabaseLike } from './store.js'

const AI_PROVIDER_D1_TABLE_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS ai_providers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    preset TEXT NOT NULL CHECK (preset IN ('linkyrouter', 'openai', 'anthropic', 'gemini', 'custom')),
    base_url TEXT NOT NULL,
    visibility TEXT NOT NULL DEFAULT 'team' CHECK (visibility IN ('team', 'private')),
    created_by TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ai_provider_keys (
    id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL REFERENCES ai_providers(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    api_key_enc TEXT NOT NULL,
    api_key_hint TEXT NOT NULL,
    default_protocol TEXT NOT NULL CHECK (default_protocol IN ('openai_responses', 'anthropic_messages', 'gemini_v1beta', 'openai_chat')),
    base_url_override TEXT,
    models_json TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
    default_model_id TEXT,
    last_test_ok INTEGER,
    last_test_model TEXT,
    last_test_latency_ms INTEGER,
    last_test_message TEXT,
    last_tested_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ai_feature_routes (
    feature TEXT PRIMARY KEY,
    key_id TEXT REFERENCES ai_provider_keys(id) ON DELETE SET NULL,
    model_id TEXT,
    fallback_key_id TEXT REFERENCES ai_provider_keys(id) ON DELETE SET NULL,
    fallback_model_id TEXT,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ai_usage_daily (
    date TEXT NOT NULL,
    feature TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    model_id TEXT NOT NULL,
    requests INTEGER NOT NULL DEFAULT 0,
    errors INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cached_tokens INTEGER NOT NULL DEFAULT 0,
    total_latency_ms INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (date, feature, provider_id, model_id)
  )`,
]

const AI_PROVIDER_D1_MIGRATION_ALTERS: readonly string[] = [
  'ALTER TABLE ai_provider_keys ADD COLUMN last_test_ok INTEGER',
  'ALTER TABLE ai_provider_keys ADD COLUMN last_test_model TEXT',
  'ALTER TABLE ai_provider_keys ADD COLUMN last_test_latency_ms INTEGER',
  'ALTER TABLE ai_provider_keys ADD COLUMN last_test_message TEXT',
  'ALTER TABLE ai_provider_keys ADD COLUMN last_tested_at INTEGER',
  'ALTER TABLE ai_feature_routes ADD COLUMN fallback_key_id TEXT REFERENCES ai_provider_keys(id) ON DELETE SET NULL',
  'ALTER TABLE ai_feature_routes ADD COLUMN fallback_model_id TEXT',
  'ALTER TABLE ai_feature_routes ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1))',
]

const AI_PROVIDER_D1_INDEX_STATEMENTS: readonly string[] = [
  'CREATE INDEX IF NOT EXISTS idx_ai_providers_visibility_creator ON ai_providers (visibility, created_by)',
  'CREATE INDEX IF NOT EXISTS idx_ai_provider_keys_provider_id ON ai_provider_keys (provider_id)',
  'CREATE INDEX IF NOT EXISTS idx_ai_provider_keys_default_updated ON ai_provider_keys (is_default DESC, updated_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_ai_feature_routes_key_id ON ai_feature_routes (key_id)',
  'CREATE INDEX IF NOT EXISTS idx_ai_feature_routes_fallback_key_id ON ai_feature_routes (fallback_key_id)',
  'CREATE INDEX IF NOT EXISTS idx_ai_usage_daily_date ON ai_usage_daily (date)',
]

export const AI_PROVIDER_D1_SCHEMA_STATEMENTS: readonly string[] = [
  ...AI_PROVIDER_D1_TABLE_STATEMENTS,
  ...AI_PROVIDER_D1_INDEX_STATEMENTS,
]

export const AI_PROVIDER_D1_SCHEMA_SQL = `${AI_PROVIDER_D1_SCHEMA_STATEMENTS.join(';\n')};\n`

function isDuplicateColumnError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return /duplicate column/i.test(msg)
}

/**
 * Idempotently creates or upgrades D1 schema from v0.2 to v0.3 without table rebuilds.
 * Order is strictly: CREATE TABLE -> ALTER TABLE ADD COLUMN -> CREATE INDEX.
 */
export async function ensureAiProviderSchema(db: D1DatabaseLike): Promise<void> {
  for (const stmt of AI_PROVIDER_D1_TABLE_STATEMENTS) {
    await db.prepare(stmt).run()
  }
  for (const alter of AI_PROVIDER_D1_MIGRATION_ALTERS) {
    try {
      await db.prepare(alter).run()
    } catch (err) {
      if (!isDuplicateColumnError(err)) throw err
    }
  }
  for (const idx of AI_PROVIDER_D1_INDEX_STATEMENTS) {
    await db.prepare(idx).run()
  }
}
