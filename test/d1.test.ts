import { Database } from 'bun:sqlite'
import { describe, expect, it } from 'bun:test'
import {
  AI_PROVIDER_D1_SCHEMA_SQL,
  createD1AiProviderStore,
  handleAiProviderRequest,
  type D1DatabaseLike,
  type D1PreparedStatementLike,
} from '../src/d1/index.js'

const TEST_SECRET = 'd1-store-test-master-secret-key-at-least-32-bytes'

function createSqliteD1Shim(): { db: D1DatabaseLike; sqlite: Database } {
  const sqlite = new Database(':memory:')
  sqlite.exec('PRAGMA foreign_keys = ON;')

  const makeStatement = (sql: string, params: unknown[] = []): D1PreparedStatementLike => ({
    bind(...values: unknown[]) {
      return makeStatement(sql, values)
    },
    async first<T = Record<string, unknown>>(colName?: string) {
      const row = sqlite.query(sql).get(...(params as never[])) as Record<string, unknown> | null
      if (!row) return null
      if (colName) return (row[colName] ?? null) as T | null
      return row as T
    },
    async all<T = Record<string, unknown>>() {
      const results = sqlite.query(sql).all(...(params as never[])) as T[]
      return { results, success: true }
    },
    async run() {
      sqlite.query(sql).run(...(params as never[]))
      return { success: true }
    },
  })

  return {
    sqlite,
    db: {
      prepare(query: string) {
        return makeStatement(query)
      },
      async exec(query: string) {
        sqlite.exec(query)
        return { count: 1, duration: 0 }
      },
    },
  }
}

describe('D1 schema and store', () => {
  it('applies schema idempotently, supports CRUD, preserves blank secret, and never exposes api_key_enc', async () => {
    const { db, sqlite } = createSqliteD1Shim()
    await db.exec!(AI_PROVIDER_D1_SCHEMA_SQL)
    await db.exec!(AI_PROVIDER_D1_SCHEMA_SQL)

    const store = createD1AiProviderStore(db, { secret: TEST_SECRET })
    const { id: providerId } = await store.createProvider(
      { name: 'OpenAI', preset: 'openai', base_url: 'https://api.openai.com', visibility: 'team' },
      { actorId: 'alice' },
    )
    const { id: keyId } = await store.createKey(
      providerId,
      {
        label: 'Primary',
        api_key: 'sk-initial-secret-1234',
        default_protocol: 'openai_responses',
        models: [
          { id: 'gpt-4.1', label: 'GPT-4.1' },
          { id: 'claude-sonnet-4-5', protocol: 'anthropic_messages' },
        ],
        is_default: true,
        default_model_id: 'gpt-4.1',
      },
      { actorId: 'alice' },
    )

    const providers = await store.listProviders({ actorId: 'bob' })
    expect(providers.length).toBe(1)
    const pubKey = providers[0]?.keys[0] as unknown as Record<string, unknown>
    expect(pubKey.api_key_hint).toBe('sk-...1234')
    expect('api_key_enc' in pubKey).toBe(false)

    // Blank api_key preserves existing encrypted secret
    await store.updateKey(keyId, { label: 'Primary Renamed', api_key: '' }, { actorId: 'alice' })
    const resolvedAfterBlank = await store.resolveModelByKey(keyId, 'claude-sonnet-4-5', { actorId: 'bob' })
    expect(resolvedAfterBlank?.apiKey).toBe('sk-initial-secret-1234')
    expect(resolvedAfterBlank?.protocol).toBe('anthropic_messages')

    // Feature routing
    await store.setRoute('summarize', { key_id: keyId, model_id: 'gpt-4.1' }, { actorId: 'alice' })
    const routed = await store.resolveModelForFeature('summarize', { actorId: 'bob' })
    expect(routed?.model).toBe('gpt-4.1')

    // Private visibility isolation
    const { id: privId } = await store.createProvider(
      { name: 'Alice Private', preset: 'anthropic', base_url: 'https://api.anthropic.com', visibility: 'private' },
      { actorId: 'alice' },
    )
    expect((await store.listProviders({ actorId: 'bob' })).map((p) => p.id)).toEqual([providerId])
    expect((await store.listProviders({ actorId: 'alice' })).map((p) => p.id)).toEqual([providerId, privId])

    // Probe testKey
    const probe = await store.testKey(
      keyId,
      'gpt-4.1',
      { actorId: 'bob' },
      (async () => Response.json({ output_text: 'OK' })) as unknown as typeof fetch,
    )
    expect(probe.ok).toBe(true)

    // Cascade delete provider -> removes keys & nulls route
    await store.deleteProvider(providerId, { actorId: 'alice' })
    const routeRow = sqlite.query('SELECT key_id FROM ai_feature_routes WHERE feature = ?').get('summarize') as {
      key_id: string | null
    }
    expect(routeRow.key_id).toBeNull()
    sqlite.close()
  })
})

describe('handleAiProviderRequest', () => {
  it('enforces canManage, returns Cache-Control: no-store, and returns null on unmatched routes', async () => {
    const { db, sqlite } = createSqliteD1Shim()
    await db.exec!(AI_PROVIDER_D1_SCHEMA_SQL)
    const store = createD1AiProviderStore(db, { secret: TEST_SECRET })

    const unmatched = await handleAiProviderRequest(
      new Request('https://app.example.com/api/other'),
      store,
      { canManage: true, basePath: '/api/ai' },
    )
    expect(unmatched).toBeNull()

    const forbidden = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/providers', {
        method: 'POST',
        body: JSON.stringify({ name: 'OpenAI', preset: 'openai', base_url: 'https://api.openai.com' }),
      }),
      store,
      { canManage: false, actorId: 'viewer', basePath: '/api/ai' },
    )
    expect(forbidden?.status).toBe(403)
    expect(forbidden?.headers.get('cache-control')).toBe('no-store')

    const created = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/providers', {
        method: 'POST',
        body: JSON.stringify({ name: 'OpenAI', preset: 'openai', base_url: 'https://api.openai.com' }),
      }),
      store,
      { canManage: true, actorId: 'admin', basePath: '/api/ai' },
    )
    expect(created?.status).toBe(201)
    expect(created?.headers.get('cache-control')).toBe('no-store')
    const { id: providerId } = (await created!.json()) as { id: string }

    const createKeyRes = await handleAiProviderRequest(
      new Request(`https://app.example.com/api/ai/providers/${providerId}/keys`, {
        method: 'POST',
        body: JSON.stringify({
          label: 'Main',
          api_key: 'sk-http-test-9999',
          default_protocol: 'openai_responses',
          models: [{ id: 'gpt-4.1' }],
        }),
      }),
      store,
      { canManage: true, actorId: 'admin', basePath: '/api/ai' },
    )
    expect(createKeyRes?.status).toBe(201)
    const { id: keyId } = (await createKeyRes!.json()) as { id: string }

    const testRes = await handleAiProviderRequest(
      new Request(`https://app.example.com/api/ai/keys/${keyId}/test`, {
        method: 'POST',
        body: JSON.stringify({ modelId: 'gpt-4.1' }),
      }),
      store,
      {
        canManage: true,
        actorId: 'admin',
        basePath: '/api/ai',
        fetcher: (async () => Response.json({ output_text: 'OK' })) as unknown as typeof fetch,
      },
    )
    expect(testRes?.status).toBe(200)
    const probeJson = (await testRes!.json()) as { ok: boolean }
    expect(probeJson.ok).toBe(true)

    const listRes = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/providers'),
      store,
      { canManage: false, actorId: 'viewer', basePath: '/api/ai' },
    )
    expect(listRes?.status).toBe(200)
    expect(listRes?.headers.get('cache-control')).toBe('no-store')
    const listText = await listRes!.text()
    expect(listText).not.toContain('api_key_enc')
    expect(listText).not.toContain('sk-http-test-9999')

    const putRoute = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/routes/draft', {
        method: 'PUT',
        body: JSON.stringify({ key_id: keyId, model_id: 'gpt-4.1' }),
      }),
      store,
      { canManage: true, actorId: 'admin', basePath: '/api/ai' },
    )
    expect(putRoute?.status).toBe(200)

    const badUrl = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/providers', {
        method: 'POST',
        body: JSON.stringify({ name: 'Bad', preset: 'custom', base_url: 'http://169.254.169.254' }),
      }),
      store,
      { canManage: true, actorId: 'admin', basePath: '/api/ai' },
    )
    expect(badUrl?.status).toBe(400)

    sqlite.close()
  })
})
