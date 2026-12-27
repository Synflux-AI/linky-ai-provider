import { describe, expect, it } from 'bun:test'
import {
  AI_PROTOCOL_LABELS,
  AI_PROTOCOLS,
  PROVIDER_PRESETS,
  buildModelChoices,
  createHttpAiProviderClient,
  formatModelChoiceValue,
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
    }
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
    const calls: Array<{ url: string; method: string }> = []
    const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method ?? 'GET' })
      if (String(input).endsWith('/providers') && (!init?.method || init.method === 'GET')) {
        return Response.json({ providers: sampleProviders })
      }
      if (String(input).endsWith('/routes') && (!init?.method || init.method === 'GET')) {
        return Response.json({ routes: [] })
      }
      if (String(input).endsWith('/providers/p1/keys')) {
        return Response.json({ id: 'k-new' }, { status: 201 })
      }
      return Response.json({ error: 'Boom' }, { status: 400 })
    }) as unknown as typeof fetch

    const client = createHttpAiProviderClient('/api/ai/', fetcher)
    expect((await client.listProviders()).length).toBe(2)
    expect(await client.listRoutes()).toEqual([])
    expect(
      await client.createKey('p1', {
        label: 'Test',
        api_key: 'sk-test-123456',
        default_protocol: 'openai_responses',
        models: [{ id: 'gpt-4.1' }],
      }),
    ).toEqual({ id: 'k-new' })
    await expect(client.deleteKey('k-missing')).rejects.toThrow('Boom')
    expect(calls[0]).toEqual({ url: '/api/ai/providers', method: 'GET' })
    expect(calls[2]).toEqual({ url: '/api/ai/providers/p1/keys', method: 'POST' })
  })
})
