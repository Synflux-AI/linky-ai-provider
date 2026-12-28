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

  it('supports atomic createProvider initial_key with rollback and optional key label defaults', async () => {
    const { db, sqlite } = createSqliteD1Shim()
    await db.exec!(AI_PROVIDER_D1_SCHEMA_SQL)
    const store = createD1AiProviderStore(db, { secret: TEST_SECRET })

    // Invalid initial_key leaves 0 provider rows
    await expect(
      store.createProvider(
        {
          name: 'Broken',
          preset: 'linkyrouter',
          base_url: 'https://api.linkyrouter.ai',
          initial_key: {
            api_key: 'short',
            default_protocol: 'openai_responses',
            models: [{ id: 'gpt-4.1' }],
          },
        },
        { actorId: 'alice' },
      ),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' })
    expect((await store.listProviders({ actorId: 'alice' })).length).toBe(0)

    await expect(
      store.createProvider(
        {
          name: 'NoModels',
          preset: 'linkyrouter',
          base_url: 'https://api.linkyrouter.ai',
          initial_key: {
            api_key: 'sk-valid-key-123456',
            default_protocol: 'openai_responses',
            models: [],
          },
        },
        { actorId: 'alice' },
      ),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' })
    expect((await store.listProviders({ actorId: 'alice' })).length).toBe(0)

    // Simulated DB failure on key insert rolls back provider row
    const flakyDb: D1DatabaseLike = {
      prepare(query: string) {
        const base = db.prepare(query)
        if (query.includes('INSERT INTO ai_provider_keys')) {
          const failing: D1PreparedStatementLike = {
            bind() { return failing },
            first: () => Promise.reject(new Error('disk full')),
            all: () => Promise.reject(new Error('disk full')),
            run: () => Promise.reject(new Error('disk full')),
          }
          return failing
        }
        return base
      },
    }
    const flakyStore = createD1AiProviderStore(flakyDb, { secret: TEST_SECRET })
    await expect(
      flakyStore.createProvider(
        {
          name: 'RollbackMe',
          preset: 'openai',
          base_url: 'https://api.openai.com',
          initial_key: {
            api_key: 'sk-valid-rollback-123',
            default_protocol: 'openai_responses',
            models: [{ id: 'gpt-4.1' }],
          },
        },
        { actorId: 'alice' },
      ),
    ).rejects.toThrow('disk full')
    expect((await store.listProviders({ actorId: 'alice' })).length).toBe(0)

    // Atomic success with omitted label -> '默认密钥'
    const created = await store.createProvider(
      {
        name: 'LinkyRouter',
        preset: 'linkyrouter',
        base_url: 'https://api.linkyrouter.ai',
        initial_key: {
          api_key: 'sk-atomic-key-123456',
          default_protocol: 'openai_responses',
          models: [{ id: 'gpt-4.1' }],
          is_default: true,
        },
      },
      { actorId: 'alice' },
    )
    expect(created.id.length).toBeGreaterThan(0)
    expect(created.key_id?.length).toBeGreaterThan(0)

    // Second key with omitted label -> '密钥 2'
    await store.createKey(
      created.id,
      {
        api_key: 'sk-second-key-123456',
        default_protocol: 'openai_responses',
        models: [{ id: 'gpt-4.1-mini' }],
      },
      { actorId: 'alice' },
    )
    const listed = await store.listProviders({ actorId: 'alice' })
    expect(listed[0]?.keys.map((k) => k.label)).toEqual(['默认密钥', '密钥 2'])

    sqlite.close()
  })

  it('enforces authz, private isolation, and SSRF on POST /models/discover and POST /test', async () => {
    const { db, sqlite } = createSqliteD1Shim()
    await db.exec!(AI_PROVIDER_D1_SCHEMA_SQL)
    const store = createD1AiProviderStore(db, { secret: TEST_SECRET })

    const { id: privProviderId, key_id: privKeyId } = await store.createProvider(
      {
        name: 'Alice Priv',
        preset: 'linkyrouter',
        base_url: 'https://api.linkyrouter.ai',
        visibility: 'private',
        initial_key: {
          api_key: 'sk-alice-priv-discover-1',
          default_protocol: 'openai_responses',
          models: [{ id: 'gpt-4.1' }],
          is_default: true,
        },
      },
      { actorId: 'alice' },
    )
    expect(privProviderId).toBeTruthy()
    expect(privKeyId).toBeTruthy()

    // Non-manager gets 403 on both routes
    const discForbidden = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/models/discover', {
        method: 'POST',
        body: JSON.stringify({ api_key: 'sk-raw-123456', base_url: 'https://api.openai.com' }),
      }),
      store,
      { canManage: false, actorId: 'bob', basePath: '/api/ai' },
    )
    expect(discForbidden?.status).toBe(403)
    expect(discForbidden?.headers.get('cache-control')).toBe('no-store')

    const testForbidden = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/test', {
        method: 'POST',
        body: JSON.stringify({ api_key: 'sk-raw-123456', base_url: 'https://api.openai.com', model: 'gpt-4.1' }),
      }),
      store,
      { canManage: false, actorId: 'bob', basePath: '/api/ai' },
    )
    expect(testForbidden?.status).toBe(403)
    expect(testForbidden?.headers.get('cache-control')).toBe('no-store')

    // Foreign private key_id returns 404 for Bob
    const discForeign = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/models/discover', {
        method: 'POST',
        body: JSON.stringify({ key_id: privKeyId }),
      }),
      store,
      { canManage: true, actorId: 'bob', basePath: '/api/ai' },
    )
    expect(discForeign?.status).toBe(404)

    const testForeign = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/test', {
        method: 'POST',
        body: JSON.stringify({ key_id: privKeyId }),
      }),
      store,
      { canManage: true, actorId: 'bob', basePath: '/api/ai' },
    )
    expect(testForeign?.status).toBe(404)

    // Raw unsaved credentials work without persisting & enforce SSRF
    const rawSsrf = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/models/discover', {
        method: 'POST',
        body: JSON.stringify({ api_key: 'sk-raw-123456', base_url: 'http://127.0.0.1:8787' }),
      }),
      store,
      { canManage: true, actorId: 'bob', basePath: '/api/ai' },
    )
    expect(rawSsrf?.status).toBe(400)

    const rawDisc = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/models/discover', {
        method: 'POST',
        body: JSON.stringify({
          api_key: 'sk-unsaved-123456',
          base_url: 'https://api.openai.com',
          protocol: 'openai_responses',
        }),
      }),
      store,
      {
        canManage: true,
        actorId: 'bob',
        basePath: '/api/ai',
        fetcher: (async () => Response.json({ data: [{ id: 'gpt-4.1' }] })) as unknown as typeof fetch,
      },
    )
    expect(rawDisc?.status).toBe(200)
    expect(rawDisc?.headers.get('cache-control')).toBe('no-store')
    expect(await rawDisc!.json()).toEqual({ models: [{ id: 'gpt-4.1' }] })
    expect((await store.listProviders({ actorId: 'bob' })).length).toBe(0)

    // Owner can discover and test with saved key_id without raw api_key using same-origin path override
    const captured = { url: '', auth: null as string | null }
    const ownerDisc = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/models/discover', {
        method: 'POST',
        body: JSON.stringify({
          key_id: privKeyId,
          base_url: 'https://api.linkyrouter.ai/v1',
          protocol: 'openai_responses',
        }),
      }),
      store,
      {
        canManage: true,
        actorId: 'alice',
        basePath: '/api/ai',
        fetcher: (async (input: string | URL | Request, init?: RequestInit) => {
          captured.url = String(input)
          captured.auth = new Headers(init?.headers).get('authorization')
          return Response.json({ data: [{ id: 'claude-sonnet-4-5' }] })
        }) as unknown as typeof fetch,
      },
    )
    expect(ownerDisc?.status).toBe(200)
    expect(captured.url).toBe('https://api.linkyrouter.ai/v1/models')
    expect(captured.auth).toBe('Bearer sk-alice-priv-discover-1')

    // Cross-origin override without raw api_key is blocked on discoverModels & testConnection
    const discCrossOrigin = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/models/discover', {
        method: 'POST',
        body: JSON.stringify({
          key_id: privKeyId,
          base_url: 'https://api.openai.com',
          protocol: 'openai_responses',
        }),
      }),
      store,
      { canManage: true, actorId: 'alice', basePath: '/api/ai' },
    )
    expect(discCrossOrigin?.status).toBe(400)
    expect(await discCrossOrigin!.json()).toMatchObject({ code: 'VALIDATION_ERROR' })

    const testCrossOrigin = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/test', {
        method: 'POST',
        body: JSON.stringify({
          key_id: privKeyId,
          base_url: 'https://api.anthropic.com',
          protocol: 'anthropic_messages',
          model: 'claude-sonnet-4-5',
        }),
      }),
      store,
      { canManage: true, actorId: 'alice', basePath: '/api/ai' },
    )
    expect(testCrossOrigin?.status).toBe(400)
    expect(await testCrossOrigin!.json()).toMatchObject({ code: 'VALIDATION_ERROR' })

    // Cross-origin override succeeds when explicit raw api_key is provided
    const discCrossWithKey = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/models/discover', {
        method: 'POST',
        body: JSON.stringify({
          key_id: privKeyId,
          api_key: 'sk-fresh-cross-origin-1',
          base_url: 'https://api.openai.com',
          protocol: 'openai_responses',
        }),
      }),
      store,
      {
        canManage: true,
        actorId: 'alice',
        basePath: '/api/ai',
        fetcher: (async (_input: string | URL | Request, init?: RequestInit) => {
          expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk-fresh-cross-origin-1')
          return Response.json({ data: [{ id: 'gpt-4.1' }] })
        }) as unknown as typeof fetch,
      },
    )
    expect(discCrossWithKey?.status).toBe(200)

    const ownerBadOverride = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/test', {
        method: 'POST',
        body: JSON.stringify({ key_id: privKeyId, base_url: 'http://169.254.169.254' }),
      }),
      store,
      { canManage: true, actorId: 'alice', basePath: '/api/ai' },
    )
    expect(ownerBadOverride?.status).toBe(400)

    const ownerTest = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/test', {
        method: 'POST',
        body: JSON.stringify({
          key_id: privKeyId,
          base_url: 'https://api.linkyrouter.ai/v1',
          protocol: 'anthropic_messages',
          model: 'claude-sonnet-4-5',
        }),
      }),
      store,
      {
        canManage: true,
        actorId: 'alice',
        basePath: '/api/ai',
        fetcher: (async (input: string | URL | Request, init?: RequestInit) => {
          expect(String(input)).toBe('https://api.linkyrouter.ai/v1/messages')
          expect(new Headers(init?.headers).get('x-api-key')).toBe('sk-alice-priv-discover-1')
          return Response.json({ content: [{ text: 'OK' }] })
        }) as unknown as typeof fetch,
      },
    )
    expect(ownerTest?.status).toBe(200)
    expect(ownerTest?.headers.get('cache-control')).toBe('no-store')
    expect(await ownerTest!.json()).toMatchObject({
      ok: true,
      model: 'claude-sonnet-4-5',
      protocol: 'anthropic_messages',
    })

    // Cross-origin override on updateKey without api_key fails; with api_key succeeds
    await expect(
      store.updateKey(privKeyId!, { base_url_override: 'https://api.openai.com' }, { actorId: 'alice' }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' })

    // Cross-origin updateProvider rejected while a child key inherits provider base_url
    await expect(
      store.updateProvider(privProviderId, { base_url: 'https://api.openai.com' }, { actorId: 'alice' }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' })

    // Same-origin updateProvider path change succeeds even with inheriting child key
    await expect(
      store.updateProvider(privProviderId, { base_url: 'https://api.linkyrouter.ai/v1' }, { actorId: 'alice' }),
    ).resolves.toEqual({ id: privProviderId })

    // Re-keying with cross-origin override succeeds, then updateProvider cross-origin succeeds (no inheriting key left)
    await expect(
      store.updateKey(
        privKeyId!,
        { base_url_override: 'https://api.anthropic.com', api_key: 'sk-rekeyed-cross-origin-1' },
        { actorId: 'alice' },
      ),
    ).resolves.toEqual({ id: privKeyId! })
    await expect(
      store.updateProvider(privProviderId, { base_url: 'https://api.openai.com' }, { actorId: 'alice' }),
    ).resolves.toEqual({ id: privProviderId })

    // P2 hardening: non-ASCII / space raw api_key and >256-char model with key_id return 400 VALIDATION_ERROR
    for (const badKey of ['sk-has space-123', 'sk-中文密钥-1234', 'short']) {
      const badKeyRes = await handleAiProviderRequest(
        new Request('https://app.example.com/api/ai/models/discover', {
          method: 'POST',
          body: JSON.stringify({ api_key: badKey, base_url: 'https://api.openai.com' }),
        }),
        store,
        { canManage: true, actorId: 'alice', basePath: '/api/ai' },
      )
      expect(badKeyRes?.status).toBe(400)
      expect(await badKeyRes!.json()).toMatchObject({ code: 'VALIDATION_ERROR' })
    }

    const longModelRes = await handleAiProviderRequest(
      new Request('https://app.example.com/api/ai/test', {
        method: 'POST',
        body: JSON.stringify({ key_id: privKeyId, model: 'm'.repeat(257) }),
      }),
      store,
      { canManage: true, actorId: 'alice', basePath: '/api/ai' },
    )
    expect(longModelRes?.status).toBe(400)
    expect(await longModelRes!.json()).toMatchObject({ code: 'VALIDATION_ERROR' })

    sqlite.close()
  })

  it('picks first unused default key label after deletions and cleans up key row when FK is off', async () => {
    const { db, sqlite } = createSqliteD1Shim()
    sqlite.exec('PRAGMA foreign_keys = OFF;')
    await db.exec!(AI_PROVIDER_D1_SCHEMA_SQL)
    const store = createD1AiProviderStore(db, { secret: TEST_SECRET })

    // Rollback deletes both ai_provider_keys and ai_providers even when foreign_keys = OFF
    const failingDefaultDb: D1DatabaseLike = {
      prepare(query: string) {
        if (query.startsWith('UPDATE ai_provider_keys SET is_default = 0')) {
          const failing: D1PreparedStatementLike = {
            bind() { return failing },
            first: () => Promise.reject(new Error('update failed')),
            all: () => Promise.reject(new Error('update failed')),
            run: () => Promise.reject(new Error('update failed')),
          }
          return failing
        }
        return db.prepare(query)
      },
    }
    const failingStore = createD1AiProviderStore(failingDefaultDb, { secret: TEST_SECRET })
    await expect(
      failingStore.createProvider(
        {
          name: 'FkOffRollback',
          preset: 'openai',
          base_url: 'https://api.openai.com',
          initial_key: {
            api_key: 'sk-fk-off-rollback-123',
            default_protocol: 'openai_responses',
            models: [{ id: 'gpt-4.1' }],
            is_default: true,
          },
        },
        { actorId: 'alice' },
      ),
    ).rejects.toThrow('update failed')
    expect(sqlite.query('SELECT COUNT(*) AS c FROM ai_providers').get()).toEqual({ c: 0 })
    expect(sqlite.query('SELECT COUNT(*) AS c FROM ai_provider_keys').get()).toEqual({ c: 0 })

    // First unused default label avoids duplicates after deleting middle or first key
    const { id: pId } = await store.createProvider(
      { name: 'OpenAI', preset: 'openai', base_url: 'https://api.openai.com' },
      { actorId: 'alice' },
    )
    const k1 = await store.createKey(
      pId,
      { api_key: 'sk-label-test-0001', default_protocol: 'openai_responses', models: [{ id: 'gpt-4.1' }] },
      { actorId: 'alice' },
    )
    const k2 = await store.createKey(
      pId,
      { api_key: 'sk-label-test-0002', default_protocol: 'openai_responses', models: [{ id: 'gpt-4.1' }] },
      { actorId: 'alice' },
    )
    await store.createKey(
      pId,
      { api_key: 'sk-label-test-0003', default_protocol: 'openai_responses', models: [{ id: 'gpt-4.1' }] },
      { actorId: 'alice' },
    )
    await store.deleteKey(k2.id, { actorId: 'alice' })
    await store.createKey(
      pId,
      { api_key: 'sk-label-test-0004', default_protocol: 'openai_responses', models: [{ id: 'gpt-4.1' }] },
      { actorId: 'alice' },
    )
    await store.deleteKey(k1.id, { actorId: 'alice' })
    await store.createKey(
      pId,
      { api_key: 'sk-label-test-0005', default_protocol: 'openai_responses', models: [{ id: 'gpt-4.1' }] },
      { actorId: 'alice' },
    )
    const labels = (await store.listProviders({ actorId: 'alice' }))[0]!.keys.map((k) => k.label).sort()
    expect(labels).toEqual(['密钥 2', '密钥 3', '默认密钥'])

    sqlite.close()
  })
})
