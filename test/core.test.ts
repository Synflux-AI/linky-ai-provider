import { describe, expect, it } from 'bun:test'
import {
  AI_PROTOCOL_LABELS,
  AI_PROTOCOL_SHORT_LABELS,
  AI_PROTOCOLS,
  PROVIDER_PRESETS,
  buildModelChoices,
  createHttpAiProviderClient,
  formatModelChoiceValue,
  inferProtocolForModel,
  maskApiKey,
  normalizeBaseUrl,
  parseModelChoiceValue,
  resolveRouteSelection,
  validateModelsInput,
  type AiProvider,
} from '../src/core/index.js'

const sampleProviders: AiProvider[] = [
  {
    id: 'p1',
    name: 'OpenAI',
    preset: 'openai',
    base_url: 'https://api.openai.com',
    visibility: 'team',
    created_by: 'alice',
    created_at: 1,
    updated_at: 1,
    keys: [
      {
        id: 'k1',
        provider_id: 'p1',
        label: 'Primary',
        api_key_hint: 'sk-...1234',
        default_protocol: 'openai_responses',
        base_url_override: null,
        models: [
          { id: 'gpt-4.1', label: 'GPT-4.1' },
          { id: 'claude-sonnet-4-5', label: 'Claude Sonnet', protocol: 'anthropic_messages' },
        ],
        is_default: true,
        default_model_id: 'gpt-4.1',
        created_at: 1,
        updated_at: 1,
      },
    ],
  },
  {
    id: 'p2',
    name: 'Gemini',
    preset: 'gemini',
    base_url: 'https://generativelanguage.googleapis.com',
    visibility: 'private',
    created_by: 'alice',
    created_at: 2,
    updated_at: 2,
    keys: [
      {
        id: 'k2',
        provider_id: 'p2',
        label: 'Backup',
        api_key_hint: 'AIz...9876',
        default_protocol: 'gemini_v1beta',
        base_url_override: null,
        models: [{ id: 'gemini-2.5-flash', label: 'Gemini Flash' }],
        is_default: false,
        default_model_id: 'gemini-2.5-flash',
        created_at: 2,
        updated_at: 2,
      },
    ],
  },
]

describe('core constants and presets', () => {
  it('defines four protocols with labels and public presets', () => {
    expect(AI_PROTOCOLS).toEqual([
      'openai_responses',
      'anthropic_messages',
      'gemini_v1beta',
      'openai_chat',
    ])
    for (const protocol of AI_PROTOCOLS) {
      expect(AI_PROTOCOL_LABELS[protocol].length).toBeGreaterThan(0)
      expect(AI_PROTOCOL_SHORT_LABELS[protocol].length).toBeGreaterThan(0)
    }
    expect(AI_PROTOCOL_SHORT_LABELS).toEqual({
      openai_responses: 'Responses',
      anthropic_messages: 'Messages',
      gemini_v1beta: 'Gemini',
      openai_chat: 'Chat',
    })
    expect(PROVIDER_PRESETS.linkyrouter.baseUrl).toBe('https://api.linkyrouter.ai')
    expect(PROVIDER_PRESETS.openai.baseUrl).toBe('https://api.openai.com')
    expect(PROVIDER_PRESETS.anthropic.baseUrl).toBe('https://api.anthropic.com')
    expect(PROVIDER_PRESETS.gemini.baseUrl).toBe('https://generativelanguage.googleapis.com')
    expect(PROVIDER_PRESETS.custom.baseUrl).toBe('')
  })
})

describe('core helpers', () => {
  it('masks api keys safely without leaking full value', () => {
    expect(maskApiKey('   ')).toBe('')
    expect(maskApiKey('short')).toBe('****')
    expect(maskApiKey('1234567890')).toBe('****90')
    expect(maskApiKey('sk-proj-secret1234')).toBe('sk-...1234')
  })

  it('normalizes base URLs and rejects invalid inputs', () => {
    expect(normalizeBaseUrl('  https://api.openai.com///  ')).toBe('https://api.openai.com')
    expect(normalizeBaseUrl('http://localhost:8787/v1/')).toBe('http://localhost:8787/v1')
    expect(() => normalizeBaseUrl('')).toThrow()
    expect(() => normalizeBaseUrl('ftp://example.com')).toThrow()
    expect(() => normalizeBaseUrl('not-a-url')).toThrow()
  })

  it('validates models list bounds, uniqueness, and optional protocol', () => {
    const valid = validateModelsInput([
      { id: ' gpt-4.1 ', label: ' GPT-4.1 ' },
      { id: 'claude-sonnet', protocol: 'anthropic_messages' },
    ])
    expect(valid).toEqual([
      { id: 'gpt-4.1', label: 'GPT-4.1' },
      { id: 'claude-sonnet', protocol: 'anthropic_messages' },
    ])

    expect(() => validateModelsInput('nope')).toThrow()
    expect(() => validateModelsInput([{ id: '' }])).toThrow()
    expect(() => validateModelsInput([{ id: 'dup' }, { id: 'dup' }])).toThrow()
    expect(() => validateModelsInput([{ id: 'm1', protocol: 'invalid_proto' }])).toThrow()

    const tooMany = Array.from({ length: 101 }, (_, i) => ({ id: `m-${i}` }))
    expect(() => validateModelsInput(tooMany)).toThrow()
  })

  it('infers protocol for common model IDs with org/ stripping, bounded matching, and fallback', () => {
    expect(inferProtocolForModel('claude-sonnet-4-6')).toBe('anthropic_messages')
    expect(inferProtocolForModel('anthropic/claude-opus-4')).toBe('anthropic_messages')
    expect(inferProtocolForModel('anthropic/CLAUDE-3-7-Sonnet')).toBe('anthropic_messages')
    expect(inferProtocolForModel('gemini-2.5-flash')).toBe('gemini_v1beta')
    expect(inferProtocolForModel('google/gemini-2.5-pro')).toBe('gemini_v1beta')
    expect(inferProtocolForModel('gpt-5.2-codex')).toBe('openai_responses')
    expect(inferProtocolForModel('gpt-4.1-mini')).toBe('openai_responses')
    expect(inferProtocolForModel('openai/GPT-5')).toBe('openai_responses')
    expect(inferProtocolForModel('o1')).toBe('openai_responses')
    expect(inferProtocolForModel('o1-mini')).toBe('openai_responses')
    expect(inferProtocolForModel('o3')).toBe('openai_responses')
    expect(inferProtocolForModel('o3-mini')).toBe('openai_responses')
    expect(inferProtocolForModel('o4-mini')).toBe('openai_responses')
    expect(inferProtocolForModel('codex-mini')).toBe('openai_responses')
    expect(inferProtocolForModel('codex-mini-latest')).toBe('openai_responses')

    // Bounded matching rejects false-positive substrings / numeric suffixes
    expect(inferProtocolForModel('o10', 'openai_chat')).toBe('openai_chat')
    expect(inferProtocolForModel('o100', 'openai_chat')).toBe('openai_chat')
    expect(inferProtocolForModel('o365-chat', 'openai_chat')).toBe('openai_chat')
    expect(inferProtocolForModel('o400', 'openai_chat')).toBe('openai_chat')
    expect(inferProtocolForModel('custom-claude-proxy', 'openai_chat')).toBe('openai_chat')
    expect(inferProtocolForModel('my-gemini-clone', 'openai_chat')).toBe('openai_chat')
    expect(inferProtocolForModel('my-codex-model', 'openai_chat')).toBe('openai_chat')

    expect(inferProtocolForModel('deepseek-chat')).toBe('openai_chat')
    expect(inferProtocolForModel('custom-model', 'anthropic_messages')).toBe('anthropic_messages')
    expect(inferProtocolForModel('   ', 'gemini_v1beta')).toBe('gemini_v1beta')
    expect(inferProtocolForModel('org/', 'openai_chat')).toBe('openai_chat')
  })

  it('builds context-aware compact model choice labels for all 4 cardinality cases', () => {
    const baseKey = sampleProviders[0]!.keys[0]!
    const singleP = {
      ...sampleProviders[0]!,
      keys: [{ ...baseKey, models: [{ id: 'gpt-4.1', label: 'GPT-4.1' }] }],
    }
    const c1 = buildModelChoices([singleP])
    expect(c1[0]?.label).toBe('GPT-4.1 · Responses')

    const cMultiP = buildModelChoices([
      singleP,
      { ...sampleProviders[1]!, keys: [sampleProviders[1]!.keys[0]!] },
    ])
    expect(cMultiP.find((c) => c.modelId === 'gpt-4.1')?.label).toBe('GPT-4.1 · OpenAI · Responses')
    expect(cMultiP.find((c) => c.modelId === 'gemini-2.5-flash')?.label).toBe(
      'Gemini Flash · Gemini · Gemini',
    )

    const singlePMultiK = {
      ...sampleProviders[0]!,
      keys: [
        { ...baseKey, id: 'k1', label: 'Main', models: [{ id: 'gpt-4.1', label: 'GPT-4.1' }] },
        {
          ...baseKey,
          id: 'k2',
          label: 'Backup',
          is_default: false,
          models: [{ id: 'claude-sonnet-4-5', label: 'Claude', protocol: 'anthropic_messages' as const }],
        },
      ],
    }
    const cMultiK = buildModelChoices([singlePMultiK])
    expect(cMultiK.find((c) => c.keyId === 'k1')?.label).toBe('GPT-4.1 · Main · Responses')
    expect(cMultiK.find((c) => c.keyId === 'k2')?.label).toBe('Claude · Backup · Messages')

    const cBoth = buildModelChoices([singlePMultiK, sampleProviders[1]!])
    expect(cBoth.find((c) => c.keyId === 'k1')?.label).toBe('GPT-4.1 · OpenAI / Main · Responses')
    expect(cBoth.find((c) => c.keyId === 'k2')?.label).toBe('Claude · OpenAI / Backup · Messages')
    expect(cBoth.find((c) => c.providerId === 'p2')?.label).toBe('Gemini Flash · Gemini · Gemini')
  })

  it('builds sorted model choices and parses choice values', () => {
    const choices = buildModelChoices(sampleProviders)
    expect(choices.length).toBe(3)
    expect(choices[0]?.value).toBe(formatModelChoiceValue('k1', 'gpt-4.1'))
    expect(choices[0]?.isDefault).toBe(true)
    const override = choices.find((c) => c.modelId === 'claude-sonnet-4-5')
    expect(override?.protocol).toBe('anthropic_messages')
    expect(parseModelChoiceValue('k1::gpt-4.1')).toEqual({ keyId: 'k1', modelId: 'gpt-4.1' })
    expect(parseModelChoiceValue('invalid')).toBeNull()
  })

  it('resolves feature routes with key-default and global-default fallback', () => {
    const exact = resolveRouteSelection(
      sampleProviders,
      [{ feature: 'summary', key_id: 'k2', model_id: 'gemini-2.5-flash', updated_at: 1 }],
      'summary',
    )
    expect(exact?.keyId).toBe('k2')
    expect(exact?.modelId).toBe('gemini-2.5-flash')

    const keyFallback = resolveRouteSelection(
      sampleProviders,
      [{ feature: 'summary', key_id: 'k1', model_id: null, updated_at: 1 }],
      'summary',
    )
    expect(keyFallback?.modelId).toBe('gpt-4.1')

    const globalFallback = resolveRouteSelection(
      sampleProviders,
      [{ feature: 'summary', key_id: 'missing', model_id: 'x', updated_at: 1 }],
      'summary',
    )
    expect(globalFallback?.isDefault).toBe(true)
    expect(resolveRouteSelection([], [], 'summary')).toBeNull()
  })

  it('calls REST endpoints via createHttpAiProviderClient', async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = []
    const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ url, method: init?.method ?? 'GET', body })
      if (url.endsWith('/providers') && (!init?.method || init.method === 'GET')) {
        return Response.json({ providers: sampleProviders })
      }
      if (url.endsWith('/providers') && init?.method === 'POST') {
        return Response.json({ id: 'p-new', key_id: 'k-init' }, { status: 201 })
      }
      if (url.endsWith('/routes') && (!init?.method || init.method === 'GET')) {
        return Response.json({ routes: [] })
      }
      if (url.endsWith('/providers/p1/keys')) {
        return Response.json({ id: 'k-new' }, { status: 201 })
      }
      if (url.endsWith('/models/discover')) {
        return Response.json({ models: [{ id: 'gpt-4.1' }] })
      }
      if (url.endsWith('/test')) {
        return Response.json({
          ok: true,
          model: 'gpt-4.1',
          protocol: 'openai_responses',
          latencyMs: 55,
          message: '连接成功',
        })
      }
      return Response.json({ error: 'Boom' }, { status: 400 })
    }) as unknown as typeof fetch

    const client = createHttpAiProviderClient('/api/ai/', fetcher)
    expect((await client.listProviders()).length).toBe(2)
    expect(await client.listRoutes()).toEqual([])
    expect(
      await client.createProvider({
        name: 'LinkyRouter',
        preset: 'linkyrouter',
        base_url: 'https://api.linkyrouter.ai',
        initial_key: {
          api_key: 'sk-init-123456',
          default_protocol: 'openai_responses',
          models: [{ id: 'gpt-4.1' }],
        },
      }),
    ).toEqual({ id: 'p-new', key_id: 'k-init' })
    expect(
      await client.createKey('p1', {
        api_key: 'sk-test-123456',
        default_protocol: 'openai_responses',
        models: [{ id: 'gpt-4.1' }],
      }),
    ).toEqual({ id: 'k-new' })
    expect(
      await client.discoverModels({ base_url: 'https://api.openai.com', api_key: 'sk-disc-1234' }),
    ).toEqual({ models: [{ id: 'gpt-4.1' }] })
    expect(
      await client.testConnection({
        base_url: 'https://api.openai.com',
        api_key: 'sk-test-1234',
        model: 'gpt-4.1',
        protocol: 'openai_responses',
      }),
    ).toMatchObject({ ok: true, model: 'gpt-4.1' })
    await expect(client.deleteKey('k-missing')).rejects.toThrow('Boom')
    expect(calls[0]).toMatchObject({ url: '/api/ai/providers', method: 'GET' })
    expect(calls[2]).toMatchObject({ url: '/api/ai/providers', method: 'POST' })
    expect(calls[3]).toMatchObject({ url: '/api/ai/providers/p1/keys', method: 'POST' })
    expect(calls[4]).toMatchObject({ url: '/api/ai/models/discover', method: 'POST' })
    expect(calls[5]).toMatchObject({ url: '/api/ai/test', method: 'POST' })
  })
})
