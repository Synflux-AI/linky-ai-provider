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

    // Cascade delete provider -> clears both key_id & model_id on route
    await store.deleteProvider(providerId, { actorId: 'alice' })
    const routeRow = sqlite.query('SELECT key_id, model_id FROM ai_feature_routes WHERE feature = ?').get('summarize') as {
      key_id: string | null
      model_id: string | null
    }
    expect(routeRow).toEqual({ key_id: null, model_id: null })
    sqlite.close()
  })

  it('blocks private keys in global routes, hides pre-seeded private routes, and cleans orphaned model_id', async () => {
    const { db, sqlite } = createSqliteD1Shim()
    await db.exec!(AI_PROVIDER_D1_SCHEMA_SQL)
    const store = createD1AiProviderStore(db, { secret: TEST_SECRET })

    // Private provider requires actorId
    await expect(
      store.createProvider({ name: 'Anon Priv', preset: 'openai', base_url: 'https://api.openai.com', visibility: 'private' }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' })

    const { id: teamProviderId } = await store.createProvider(
      { name: 'Team OpenAI', preset: 'openai', base_url: 'https://api.openai.com', visibility: 'team' },
      { actorId: 'alice' },
    )
    const { id: teamKeyId } = await store.createKey(
      teamProviderId,
      {
        label: 'Team Key',
        api_key: 'sk-team-key-1234',
        default_protocol: 'openai_responses',
        models: [{ id: 'gpt-4.1' }, { id: 'gpt-4.1-mini' }],
        is_default: true,
        default_model_id: 'gpt-4.1',
      },
      { actorId: 'alice' },
    )

    const { id: privProviderId } = await store.createProvider(
      { name: 'Alice Priv', preset: 'anthropic', base_url: 'https://api.anthropic.com', visibility: 'private' },
      { actorId: 'alice' },
    )
    const { id: privKeyId } = await store.createKey(
      privProviderId,
      {
        label: 'Alice Key',
        api_key: 'sk-alice-priv-5678',
        default_protocol: 'anthropic_messages',
        models: [{ id: 'claude-sonnet-4-5' }],
        is_default: true,
        default_model_id: 'claude-sonnet-4-5',
      },
      { actorId: 'alice' },
    )

    // Cannot bind private key to global route
    await expect(
      store.setRoute('secret_feature', { key_id: privKeyId, model_id: 'claude-sonnet-4-5' }, { actorId: 'alice' }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' })

    // Pre-seed private key route directly in DB; Bob must never see it
    sqlite
      .query('INSERT INTO ai_feature_routes (feature, key_id, model_id, updated_at) VALUES (?, ?, ?, ?)')
      .run('secret_feature', privKeyId, 'claude-sonnet-4-5', Date.now())
    const bobRoutes = await store.listRoutes({ actorId: 'bob' })
    expect(bobRoutes.some((r) => r.feature === 'secret_feature')).toBe(false)
    const bobHttpRoutes = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/routes'),
      store,
      { canManage: false, actorId: 'bob', basePath: '/api/ai' },
    )
    expect(await bobHttpRoutes!.text()).not.toContain('secret_feature')

    // updateKey removing routed model clears model_id while preserving key_id
    await store.setRoute('draft', { key_id: teamKeyId, model_id: 'gpt-4.1-mini' }, { actorId: 'alice' })
    await store.updateKey(
      teamKeyId,
      { models: [{ id: 'gpt-4.1' }], default_model_id: 'gpt-4.1' },
      { actorId: 'alice' },
    )
    const afterModelRemoval = sqlite
      .query('SELECT key_id, model_id FROM ai_feature_routes WHERE feature = ?')
      .get('draft') as { key_id: string | null; model_id: string | null }
    expect(afterModelRemoval).toEqual({ key_id: teamKeyId, model_id: null })

    // deleteKey clears both key_id and model_id
    await store.setRoute('draft', { key_id: teamKeyId, model_id: 'gpt-4.1' }, { actorId: 'alice' })
    await store.deleteKey(teamKeyId, { actorId: 'alice' })
    const afterDeleteKey = sqlite
      .query('SELECT key_id, model_id FROM ai_feature_routes WHERE feature = ?')
      .get('draft') as { key_id: string | null; model_id: string | null }
    expect(afterDeleteKey).toEqual({ key_id: null, model_id: null })

    // Empty models and non-string base_url_override rejected
    await expect(
      store.createKey(
        teamProviderId,
        {
          label: 'Empty',
          api_key: 'sk-empty-models-1',
          default_protocol: 'openai_responses',
          models: [],
        },
        { actorId: 'alice' },
      ),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' })
    await expect(
      store.createKey(
        teamProviderId,
        {
          label: 'BadOverride',
          api_key: 'sk-bad-override-1',
          default_protocol: 'openai_responses',
          models: [{ id: 'gpt-4.1' }],
          base_url_override: 123 as unknown as string,
        },
        { actorId: 'alice' },
      ),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' })

    // Visibility ownership & default-key scope guards
    await expect(
      store.updateProvider(teamProviderId, { visibility: 'private' }, { actorId: 'bob' }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' })
    await expect(
      store.updateProvider(teamProviderId, { visibility: 'private' }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' })

    const { id: secondTeamKeyId } = await store.createKey(
      teamProviderId,
      {
        label: 'Team Default',
        api_key: 'sk-team-def-9999',
        default_protocol: 'openai_responses',
        models: [{ id: 'gpt-4.1' }],
        is_default: true,
        default_model_id: 'gpt-4.1',
      },
      { actorId: 'alice' },
    )
    await store.setRoute('summary', { key_id: secondTeamKeyId, model_id: 'gpt-4.1' }, { actorId: 'alice' })

    // Switching private -> team clears existing team default
    await store.updateProvider(privProviderId, { visibility: 'team' }, { actorId: 'alice' })
    const teamDefaults = sqlite
      .query(
        `SELECT k.id FROM ai_provider_keys k
         INNER JOIN ai_providers p ON p.id = k.provider_id
         WHERE p.visibility = 'team' AND k.is_default = 1`,
      )
      .all() as Array<{ id: string }>
    expect(teamDefaults).toEqual([{ id: privKeyId }])

    // Switching team -> private clears bound global route
    await store.updateKey(secondTeamKeyId, { is_default: true }, { actorId: 'alice' })
    await store.updateProvider(teamProviderId, { visibility: 'private' }, { actorId: 'alice' })
    const summaryAfterSwitch = sqlite
      .query('SELECT key_id, model_id FROM ai_feature_routes WHERE feature = ?')
      .get('summary') as { key_id: string | null; model_id: string | null }
    expect(summaryAfterSwitch).toEqual({ key_id: null, model_id: null })

    // Non-string key_id/model_id on PUT /routes/:feature returns 400
    const badRouteReq = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/routes/draft', {
        method: 'PUT',
        body: JSON.stringify({ key_id: 42 }),
      }),
      store,
      { canManage: true, actorId: 'alice', basePath: '/api/ai' },
    )
    expect(badRouteReq?.status).toBe(400)
    const badModelIdReq = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/routes/draft', {
        method: 'PUT',
        body: JSON.stringify({ key_id: null, model_id: { bad: true } }),
      }),
      store,
      { canManage: true, actorId: 'alice', basePath: '/api/ai' },
    )
    expect(badModelIdReq?.status).toBe(400)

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
