export const AI_PROVIDER_D1_SCHEMA_STATEMENTS: readonly string[] = [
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
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ai_feature_routes (
    feature TEXT PRIMARY KEY,
    key_id TEXT REFERENCES ai_provider_keys(id) ON DELETE SET NULL,
    model_id TEXT,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ai_providers_visibility_creator ON ai_providers (visibility, created_by)`,
  `CREATE INDEX IF NOT EXISTS idx_ai_provider_keys_provider_id ON ai_provider_keys (provider_id)`,
  `CREATE INDEX IF NOT EXISTS idx_ai_provider_keys_default_updated ON ai_provider_keys (is_default DESC, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_ai_feature_routes_key_id ON ai_feature_routes (key_id)`,
]

export const AI_PROVIDER_D1_SCHEMA_SQL = `${AI_PROVIDER_D1_SCHEMA_STATEMENTS.join(';\n')};\n`
