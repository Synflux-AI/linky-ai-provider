import { describe, expect, it } from 'bun:test'
import {
  AiInvokeError,
  createSseResponse,
  decryptApiKey,
  discoverModels,
  encryptApiKey,
  invokeJson,
  invokeModel,
  invokeWithFallback,
  streamModel,
  testModelKey,
  validateProviderUrl,
} from '../src/server/index.js'

const STRONG_SECRET = 'this-is-a-strong-test-secret-key-at-least-32-chars'

describe('SSRF guard (validateProviderUrl)', () => {
  it('accepts public https endpoints and enforces allowlist', () => {
    const ok = validateProviderUrl('https://api.openai.com/v1/')
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.normalizedUrl).toBe('https://api.openai.com/v1')

    expect(
      validateProviderUrl('https://api.openai.com', { allowedHosts: ['api.openai.com'] }).ok,
    ).toBe(true)
    expect(
      validateProviderUrl('https://sub.openai.com', { allowedHosts: ['*.openai.com'] }).ok,
    ).toBe(true)
    expect(
      validateProviderUrl('https://evil.example.com', { allowedHosts: ['*.openai.com'] }).ok,
    ).toBe(false)
  })

  it('allows http localhost / 127.0.0.1 only when allowLocal is true', () => {
    expect(validateProviderUrl('http://localhost:8787').ok).toBe(false)
    expect(validateProviderUrl('http://127.0.0.1:8787').ok).toBe(false)
    expect(validateProviderUrl('http://localhost:8787', { allowLocal: true }).ok).toBe(true)
    expect(validateProviderUrl('http://127.0.0.1:8787/v1', { allowLocal: true }).ok).toBe(true)
    expect(validateProviderUrl('http://example.com', { allowLocal: true }).ok).toBe(false)
    expect(validateProviderUrl('http://127.1:8787', { allowLocal: true }).ok).toBe(false)
  })

  const blockedUrls = [
    'http://api.openai.com',
    'https://user:pass@api.openai.com',
    'https://api.openai.com?token=abc',
    'https://api.openai.com#frag',
    'https://api.openai.com\\evil',
    'https://127.0.0.1',
    'https://127.1',
    'https://10.0.0.1',
    'https://10.1',
    'https://0177.0.0.1',
    'https://0x7f.0.0.1',
    'https://0x7f000001',
    'https://2130706433',
    'https://100.64.0.1',
    'https://169.254.169.254/latest/meta-data',
    'https://172.16.0.1',
    'https://192.168.1.1',
    'https://0.0.0.0',
    'https://224.0.0.1',
    'https://[::1]',
    'https://[::]',
    'https://[fc00::1]',
    'https://[fd12:3456::1]',
    'https://[fe80::1]',
    'https://[fe80::1%25en0]',
    'https://[::ffff:127.0.0.1]',
    'https://[::ffff:169.254.169.254]',
    'https://[::ffff:0:127.0.0.1]',
    'https://[::ffff:0:169.254.169.254]',
    'https://[2001:2::1]',
    'https://[2001:10::1]',
    'https://[2001:20::1]',
    'https://[2001:db8::1]',
    'https://%31%36%39.254.169.254/latest/meta-data',
    'https://%31%32%37.0.0.1',
    'https://%31%32%37.%31',
    'https://10.0.0.%31',
    'https://１２７.０.０.１',
    'https://①②⑦.0.0.1',
    'https://127.0.0.1。',
    'https://127.0.0.1\u0000',
    'https://foo.%6c%6f%63%61%6c',
    'https://db.%69%6e%74%65%72%6e%61%6c',
    'https://evil.internal..',
    'https://localhost..',
    'https://127.0.0.1..',
    'https://.openai.com',
    'https://localhost',
    'https://service.local',
    'https://db.internal',
    'https://intranet',
  ]

  it('blocks all SSRF vectors', () => {
    for (const url of blockedUrls) {
      expect(validateProviderUrl(url).ok, `expected blocked: ${url}`).toBe(false)
    }
    expect(
      validateProviderUrl('https://api.openai.com..', { allowedHosts: ['api.openai.com'] }).ok,
    ).toBe(false)
    expect(
      validateProviderUrl('https://api.openai.com.', { allowedHosts: ['api.openai.com'] }).ok,
    ).toBe(true)
    expect(validateProviderUrl('https://[2001:4860:4860::8888]').ok).toBe(true)
  })
})

describe('AES-256-GCM key encryption', () => {
  it('round-trips plaintext and rejects tampered AAD or ciphertext', async () => {
    const encrypted = await encryptApiKey(STRONG_SECRET, 'key-1', 'sk-super-secret-value')
    expect(encrypted).not.toContain('sk-super-secret-value')
    expect(await decryptApiKey(STRONG_SECRET, 'key-1', encrypted)).toBe('sk-super-secret-value')

    const encrypted2 = await encryptApiKey(STRONG_SECRET, 'key-1', 'sk-super-secret-value')
    expect(encrypted2).not.toBe(encrypted)

    await expect(decryptApiKey(STRONG_SECRET, 'key-2', encrypted)).rejects.toThrow()
    await expect(decryptApiKey('another-strong-secret-key-with-32-plus-chars', 'key-1', encrypted)).rejects.toThrow()
    await expect(decryptApiKey(STRONG_SECRET, 'key-1', 'not-valid-b64!!!')).rejects.toThrow()
  })

  it('rejects short master secret', async () => {
    await expect(encryptApiKey('too-short', 'key-1', 'sk-test-123456')).rejects.toThrow()
    await expect(decryptApiKey('too-short', 'key-1', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')).rejects.toThrow()
  })
})

describe('invokeModel and testModelKey', () => {
  it('supports all 4 protocols, strips trailing /v1 or /v1beta, and sends multi-turn messages', async () => {
    const captured: Array<{ url: string; headers: Headers; body: Record<string, unknown>; redirect?: RequestRedirect }> = []
    const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      captured.push({ url, headers, body, redirect: init?.redirect })

      if (url.endsWith('/v1/responses')) {
        return Response.json({ output_text: 'resp-ok', usage: { total_tokens: 10 } })
      }
      if (url.endsWith('/v1/messages')) {
        return Response.json({ content: [{ text: 'anth-ok' }], usage: { input_tokens: 4 } })
      }
      if (url.includes('/v1beta/models/')) {
        return Response.json({
          candidates: [{ content: { parts: [{ text: 'gem-ok' }] } }],
          usageMetadata: { totalTokenCount: 8 },
        })
      }
      return Response.json({
        choices: [{ message: { content: 'chat-ok' } }],
        usage: { total_tokens: 12 },
      })
    }) as unknown as typeof fetch

    const r1 = await invokeModel({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test-openai',
      model: 'gpt-4.1',
      protocol: 'openai_responses',
      systemPrompt: 'sys',
      userPrompt: 'hi',
      maxTokens: 128,
      temperature: 0.2,
      fetcher,
    })
    expect(r1).toEqual({
      text: 'resp-ok',
      usage: { total_tokens: 10 },
      normalizedUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 10 },
      rawStatus: 200,
    })

    const r2 = await invokeModel({
      baseUrl: 'https://api.anthropic.com/v1/',
      apiKey: 'sk-test-anth',
      model: 'claude-sonnet-4-5',
      protocol: 'anthropic_messages',
      systemPrompt: 'sys',
      messages: [
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'hi' },
        { role: 'user', content: 'next' },
      ],
      fetcher,
    })
    expect(r2.text).toBe('anth-ok')

    const r3 = await invokeModel({
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'AIzaTestKey123',
      model: 'gemini-2.5-flash',
      protocol: 'gemini_v1beta',
      systemPrompt: 'sys',
      messages: [
        { role: 'user', content: 'q1' },
        { role: 'assistant', content: 'a1' },
      ],
      fetcher,
    })
    expect(r3.text).toBe('gem-ok')

    const r4 = await invokeModel({
      baseUrl: 'https://api.openai.com',
      apiKey: 'sk-test-chat',
      model: 'gpt-4.1-mini',
      protocol: 'openai_chat',
      systemPrompt: 'sys',
      userPrompt: 'ping',
      fetcher,
    })
    expect(r4.text).toBe('chat-ok')

    expect(captured[0]?.url).toBe('https://api.openai.com/v1/responses')
    expect(captured[0]?.headers.get('authorization')).toBe('Bearer sk-test-openai')
    expect(captured[0]?.redirect).toBe('manual')
    expect(captured[1]?.url).toBe('https://api.anthropic.com/v1/messages')
    expect(captured[1]?.headers.get('x-api-key')).toBe('sk-test-anth')
    expect(captured[1]?.headers.get('anthropic-version')).toBe('2023-06-01')
    expect(captured[2]?.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent')
    expect(captured[2]?.headers.get('x-goog-api-key')).toBe('AIzaTestKey123')
    expect((captured[2]?.body.contents as Array<{ role: string }>)[1]?.role).toBe('model')
    expect(captured[3]?.url).toBe('https://api.openai.com/v1/chat/completions')
  })

  it('rejects 3xx redirects and guards against api key leakage', async () => {
    const redirectFetch = (async () =>
      new Response(null, { status: 302, headers: { Location: 'https://evil.example.com' } })) as unknown as typeof fetch

    await expect(
      invokeModel({
        baseUrl: 'https://api.openai.com',
        apiKey: 'sk-secret-redirect-check',
        model: 'gpt-4.1',
        protocol: 'openai_responses',
        userPrompt: 'hi',
        fetcher: redirectFetch,
      }),
    ).rejects.toThrow(/302/)

    const leakFetch = (async () =>
      Response.json({ output_text: 'echo sk-secret-do-not-leak' })) as unknown as typeof fetch

    await expect(
      invokeModel({
        baseUrl: 'https://api.openai.com',
        apiKey: 'sk-secret-do-not-leak',
        model: 'gpt-4.1',
        protocol: 'openai_responses',
        userPrompt: 'hi',
        fetcher: leakFetch,
      }),
    ).rejects.toThrow()

    const throwKeyFetch = (async () => {
      throw new Error('upstream failed for sk-secret-throw-leak')
    }) as unknown as typeof fetch

    const probe = await testModelKey({
      baseUrl: 'https://api.openai.com',
      apiKey: 'sk-secret-throw-leak',
      model: 'gpt-4.1',
      protocol: 'openai_responses',
      fetcher: throwKeyFetch,
    })
    expect(probe.ok).toBe(false)
    expect(probe.message).not.toContain('sk-secret-throw-leak')
    expect(probe.message).toContain('[REDACTED]')
  })

  it('returns structured result from testModelKey on success', async () => {
    const okFetch = (async () => Response.json({ output_text: 'OK' })) as unknown as typeof fetch
    const res = await testModelKey({
      baseUrl: 'https://api.openai.com',
      apiKey: 'sk-test-probe-key',
      model: 'gpt-4.1-mini',
      protocol: 'openai_responses',
      fetcher: okFetch,
    })
    expect(res.ok).toBe(true)
    expect(res.model).toBe('gpt-4.1-mini')
    expect(res.protocol).toBe('openai_responses')
    expect(res.latencyMs).toBeGreaterThanOrEqual(0)
    expect(res.message).toBe('连接成功')
  })

  it('handles opaqueredirect, primitive JSON, reasoning traces, and padded apiKey redaction', async () => {
    const opaqueRedirectFetch = (async () => ({
      type: 'opaqueredirect',
      status: 0,
      ok: false,
      body: null,
    })) as unknown as typeof fetch
    await expect(
      invokeModel({
        baseUrl: 'https://api.openai.com',
        apiKey: 'sk-opaque-test',
        model: 'gpt-4.1',
        protocol: 'openai_responses',
        userPrompt: 'hi',
        fetcher: opaqueRedirectFetch,
      }),
    ).rejects.toThrow(/重定向/)

    for (const badBody of ['null', '123', '"hello"', '[]']) {
      const badJsonFetch = (async () =>
        new Response(badBody, { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch
      await expect(
        invokeModel({
          baseUrl: 'https://api.openai.com',
          apiKey: 'sk-bad-json',
          model: 'gpt-4.1',
          protocol: 'openai_chat',
          userPrompt: 'hi',
          fetcher: badJsonFetch,
        }),
      ).rejects.toThrow('模型响应格式无效。')
    }

    const reasoningRespFetch = (async () =>
      Response.json({
        output: [
          { type: 'reasoning', content: [{ type: 'summary_text', text: 'internal thought' }] },
          {
            type: 'message',
            content: [
              { type: 'reasoning', text: 'hidden' },
              { type: 'output_text', text: 'final answer' },
            ],
          },
        ],
      })) as unknown as typeof fetch
    const respResult = await invokeModel({
      baseUrl: 'https://api.openai.com',
      apiKey: 'sk-resp-reasoning',
      model: 'gpt-4.1',
      protocol: 'openai_responses',
      userPrompt: 'hi',
      fetcher: reasoningRespFetch,
    })
    expect(respResult.text).toBe('final answer')

    const geminiThoughtFetch = (async () =>
      Response.json({
        candidates: [
          {
            content: {
              parts: [
                { text: 'chain of thought', thought: true },
                { text: 'visible reply' },
              ],
            },
          },
        ],
      })) as unknown as typeof fetch
    const gemResult = await invokeModel({
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiKey: 'AIzaTestThoughtKey',
      model: 'gemini-2.5-flash',
      protocol: 'gemini_v1beta',
      userPrompt: 'hi',
      fetcher: geminiThoughtFetch,
    })
    expect(gemResult.text).toBe('visible reply')

    const paddedKeyFetch = (async () => {
      throw new Error('upstream rejected sk-padded-secret')
    }) as unknown as typeof fetch
    const paddedProbe = await testModelKey({
      baseUrl: 'https://api.openai.com',
      apiKey: '  sk-padded-secret  ',
      model: 'gpt-4.1',
      protocol: 'openai_responses',
      fetcher: paddedKeyFetch,
    })
    expect(paddedProbe.ok).toBe(false)
    expect(paddedProbe.message).not.toContain('sk-padded-secret')
    expect(paddedProbe.message).toContain('[REDACTED]')
  })
})

describe('discoverModels', () => {
  it('fetches OpenAI data[] & models[] fallback, deduplicates, filters, sorts, caps at 500, and infers differing protocol only', async () => {
    const captured: Array<{ url: string; auth: string | null; redirect?: RequestRedirect }> = []
    const openaiFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      captured.push({ url: String(input), auth: headers.get('authorization'), redirect: init?.redirect })
      return Response.json({
        data: [
          { id: 'gpt-4.1' },
          { id: 'gpt-4.1' },
          { id: '' },
          { id: 'x'.repeat(257) },
          { id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet' },
          { id: 'gemini-2.5-flash' },
          { id: 'deepseek-chat' },
        ],
      })
    }) as unknown as typeof fetch

    const models = await discoverModels({
      baseUrl: 'https://api.openai.com/v1/',
      apiKey: 'sk-disc-openai',
      protocol: 'openai_responses',
      fetcher: openaiFetch,
    })
    expect(captured[0]).toEqual({
      url: 'https://api.openai.com/v1/models',
      auth: 'Bearer sk-disc-openai',
      redirect: 'manual',
    })
    expect(models).toEqual([
      { id: 'claude-sonnet-4-5', label: 'Claude Sonnet', protocol: 'anthropic_messages' },
      { id: 'deepseek-chat' },
      { id: 'gemini-2.5-flash', protocol: 'gemini_v1beta' },
      { id: 'gpt-4.1' },
    ])

    // models[] fallback + 500 cap
    const manyFetch = (async () =>
      Response.json({
        models: Array.from({ length: 520 }, (_, i) => ({
          id: `model-${String(i).padStart(4, '0')}`,
        })),
      })) as unknown as typeof fetch
    const capped = await discoverModels({
      baseUrl: 'https://api.openai.com',
      apiKey: 'sk-disc-cap',
      protocol: 'openai_chat',
      fetcher: manyFetch,
    })
    expect(capped.length).toBe(500)
    expect(capped[0]?.id).toBe('model-0000')
    expect(capped[499]?.id).toBe('model-0499')
  })

  it('supports Anthropic x-api-key header and retries once with Bearer on 401/403', async () => {
    const attempts: Array<{ xApiKey: string | null; version: string | null; auth: string | null }> = []
    const fallbackFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      attempts.push({
        xApiKey: headers.get('x-api-key'),
        version: headers.get('anthropic-version'),
        auth: headers.get('authorization'),
      })
      if (attempts.length === 1) {
        return new Response('unauthorized', { status: 401 })
      }
      return Response.json({
        data: [
          { id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5' },
          { id: 'gpt-4.1' },
        ],
      })
    }) as unknown as typeof fetch

    const res = await discoverModels({
      baseUrl: 'https://api.linkyrouter.ai/v1',
      apiKey: 'sk-agg-1234',
      protocol: 'anthropic_messages',
      fetcher: fallbackFetch,
    })
    expect(attempts).toEqual([
      { xApiKey: 'sk-agg-1234', version: '2023-06-01', auth: null },
      { xApiKey: null, version: null, auth: 'Bearer sk-agg-1234' },
    ])
    expect(res).toEqual([
      { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
      { id: 'gpt-4.1', protocol: 'openai_responses' },
    ])

    // 403 also retries once with Bearer
    let count403 = 0
    const forbiddenRetry = (async () => {
      count403 += 1
      if (count403 === 1) return new Response('forbidden', { status: 403 })
      return new Response('still forbidden', { status: 403 })
    }) as unknown as typeof fetch
    await expect(
      discoverModels({
        baseUrl: 'https://api.anthropic.com',
        apiKey: 'sk-anth-403',
        protocol: 'anthropic_messages',
        fetcher: forbiddenRetry,
      }),
    ).rejects.toThrow(/403/)
    expect(count403).toBe(2)
  })

  it('supports Gemini v1beta with header auth only and strips models/ prefix', async () => {
    let seenUrl = ''
    const seenHeaderRef = { value: null as string | null }
    const geminiFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(input)
      seenHeaderRef.value = new Headers(init?.headers).get('x-goog-api-key')
      return Response.json({
        models: [
          { name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro' },
          { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' },
        ],
      })
    }) as unknown as typeof fetch

    const res = await discoverModels({
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'AIzaSecretNeverInUrl',
      protocol: 'gemini_v1beta',
      fetcher: geminiFetch,
    })
    expect(seenUrl).toBe('https://generativelanguage.googleapis.com/v1beta/models')
    expect(seenUrl).not.toContain('AIzaSecretNeverInUrl')
    expect(seenHeaderRef.value).toBe('AIzaSecretNeverInUrl')
    expect(res).toEqual([
      { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
    ])
  })

  it('enforces SSRF, redirect rejection, null JSON guard, and padded secret redaction', async () => {
    await expect(
      discoverModels({
        baseUrl: 'http://169.254.169.254',
        apiKey: 'sk-ssrf-blocked',
        protocol: 'openai_chat',
      }),
    ).rejects.toThrow()

    const redirectFetch = (async () =>
      new Response(null, { status: 302, headers: { Location: 'https://evil.example.com' } })) as unknown as typeof fetch
    await expect(
      discoverModels({
        baseUrl: 'https://api.openai.com',
        apiKey: 'sk-redir-check',
        protocol: 'openai_chat',
        fetcher: redirectFetch,
      }),
    ).rejects.toThrow(/302/)

    const opaqueFetch = (async () => ({
      type: 'opaqueredirect',
      status: 0,
      ok: false,
      body: null,
    })) as unknown as typeof fetch
    await expect(
      discoverModels({
        baseUrl: 'https://api.openai.com',
        apiKey: 'sk-opaque-check',
        protocol: 'openai_chat',
        fetcher: opaqueFetch,
      }),
    ).rejects.toThrow(/重定向/)

    for (const badBody of ['null', '123', '"text"', '[]', 'not-json']) {
      const badFetch = (async () =>
        new Response(badBody, { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch
      await expect(
        discoverModels({
          baseUrl: 'https://api.openai.com',
          apiKey: 'sk-bad-json',
          protocol: 'openai_chat',
          fetcher: badFetch,
        }),
      ).rejects.toThrow()
    }

    const leakErrFetch = (async () => {
      throw new Error('upstream boom for sk-padded-disc-secret')
    }) as unknown as typeof fetch
    await expect(
      discoverModels({
        baseUrl: 'https://api.openai.com',
        apiKey: '  sk-padded-disc-secret  ',
        protocol: 'openai_chat',
        fetcher: leakErrFetch,
      }),
    ).rejects.toThrow(/\[REDACTED\]/)
    try {
      await discoverModels({
        baseUrl: 'https://api.openai.com',
        apiKey: '  sk-padded-disc-secret  ',
        protocol: 'openai_chat',
        fetcher: leakErrFetch,
      })
    } catch (err) {
      expect(String(err)).not.toContain('sk-padded-disc-secret')
    }

    // Pre-slice secret-leak check with >128-char API key echoed inside displayName
    const longKey = `sk-test-${'a'.repeat(140)}`
    const longLeakFetch = (async () =>
      Response.json({
        models: [
          { name: 'models/gemini-2.5-pro', displayName: `prefix ${longKey} suffix` },
          { name: 'models/gemini-2.5-flash', displayName: 'Clean Label' },
        ],
      })) as unknown as typeof fetch
    const longLeakResult = await discoverModels({
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiKey: longKey,
      protocol: 'gemini_v1beta',
      fetcher: longLeakFetch,
    })
    expect(longLeakResult).toEqual([
      { id: 'gemini-2.5-flash', label: 'Clean Label' },
      { id: 'gemini-2.5-pro' },
    ])

    // Shared timeout deadline across Anthropic 401/403 Bearer retry
    let retryCalls = 0
    const slow401Fetch = (async () => {
      retryCalls += 1
      await new Promise((resolve) => setTimeout(resolve, 60))
      return new Response('unauthorized', { status: 401 })
    }) as unknown as typeof fetch
    await expect(
      discoverModels({
        baseUrl: 'https://api.anthropic.com',
        apiKey: 'sk-anth-timeout',
        protocol: 'anthropic_messages',
        timeoutMs: 30,
        fetcher: slow401Fetch,
      }),
    ).rejects.toThrow(/超时/)
    expect(retryCalls).toBe(1)

    // Raw-before-trimmed redaction order in invokeModel
    const rawPaddedInvokeFetch = (async () => {
      throw new Error('upstream rejected   sk-padded-invoke-key   verbatim')
    }) as unknown as typeof fetch
    try {
      await invokeModel({
        baseUrl: 'https://api.openai.com',
        apiKey: '  sk-padded-invoke-key  ',
        model: 'gpt-4.1',
        protocol: 'openai_responses',
        userPrompt: 'hi',
        fetcher: rawPaddedInvokeFetch,
      })
      throw new Error('should have thrown')
    } catch (err) {
      const msg = String(err)
      expect(msg).not.toContain('sk-padded-invoke-key')
      expect(msg).toContain('rejected [REDACTED] verbatim')
    }
  })
})

describe('v0.3 server runtime primitives', () => {
  it('translates multimodal parts across all 4 protocols and enforces URL SSRF and MIME allowlist', async () => {
    const captured: Array<{ protocol: string; body: Record<string, unknown> }> = []
    const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      captured.push({ protocol: url, body })
      if (url.endsWith('/v1/responses')) {
        return Response.json({
          output_text: 'ok',
          usage: { input_tokens: 10, output_tokens: 5, input_tokens_details: { cached_tokens: 3 }, total_tokens: 15 },
        })
      }
      if (url.endsWith('/v1/messages')) {
        return Response.json({
          content: [{ type: 'text', text: 'ok' }],
          usage: { input_tokens: 12, output_tokens: 6, cache_read_input_tokens: 4 },
        })
      }
      if (url.includes('/v1beta/models/')) {
        return Response.json({
          candidates: [{ content: { parts: [{ text: 'ok' }] } }],
          usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 8, cachedContentTokenCount: 5, totalTokenCount: 28 },
        })
      }
      return Response.json({
        choices: [{ message: { content: 'ok' } }],
        usage: { prompt_tokens: 14, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 2 }, total_tokens: 21 },
      })
    }) as unknown as typeof fetch

    const multimodalMessages = [
      {
        role: 'user' as const,
        content: [
          { type: 'text' as const, text: 'describe' },
          { type: 'image_url' as const, url: 'https://cdn.example.com/pic.png', detail: 'high' as const },
          { type: 'image_base64' as const, mediaType: 'image/webp', data: 'QUJD' },
        ],
      },
    ]

    const r1 = await invokeModel({ baseUrl: 'https://api.openai.com', apiKey: 'sk-mm-1234', model: 'gpt-4.1', protocol: 'openai_responses', messages: multimodalMessages, fetcher })
    const r2 = await invokeModel({ baseUrl: 'https://api.anthropic.com', apiKey: 'sk-mm-1234', model: 'claude-sonnet-4-5', protocol: 'anthropic_messages', messages: multimodalMessages, fetcher })
    const r3 = await invokeModel({ baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'AIzaMM1234', model: 'gemini-2.5-flash', protocol: 'gemini_v1beta', messages: multimodalMessages, fetcher })
    const r4 = await invokeModel({ baseUrl: 'https://api.openai.com', apiKey: 'sk-mm-1234', model: 'gpt-4o', protocol: 'openai_chat', messages: multimodalMessages, fetcher })

    expect(r1.normalizedUsage).toEqual({ inputTokens: 10, outputTokens: 5, cachedTokens: 3, totalTokens: 15 })
    expect(r2.normalizedUsage).toEqual({ inputTokens: 12, outputTokens: 6, cachedTokens: 4, totalTokens: 18 })
    expect(r3.normalizedUsage).toEqual({ inputTokens: 20, outputTokens: 8, cachedTokens: 5, totalTokens: 28 })
    expect(r4.normalizedUsage).toEqual({ inputTokens: 14, outputTokens: 7, cachedTokens: 2, totalTokens: 21 })

    const respInput = captured[0]!.body.input as Array<{ content: Array<Record<string, unknown>> }>
    expect(respInput[0]!.content[0]).toEqual({ type: 'input_text', text: 'describe' })
    expect(respInput[0]!.content[1]).toEqual({ type: 'input_image', image_url: 'https://cdn.example.com/pic.png', detail: 'high' })
    expect(respInput[0]!.content[2]).toEqual({ type: 'input_image', image_url: 'data:image/webp;base64,QUJD' })

    const anthMsgs = captured[1]!.body.messages as Array<{ content: Array<Record<string, unknown>> }>
    expect(anthMsgs[0]!.content[1]).toEqual({ type: 'image', source: { type: 'url', url: 'https://cdn.example.com/pic.png' } })
    expect(anthMsgs[0]!.content[2]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/webp', data: 'QUJD' } })

    const gemContents = captured[2]!.body.contents as Array<{ parts: Array<Record<string, unknown>> }>
    expect(gemContents[0]!.parts[1]).toEqual({ fileData: { fileUri: 'https://cdn.example.com/pic.png', mimeType: 'image/png' } })
    expect(gemContents[0]!.parts[2]).toEqual({ inlineData: { mimeType: 'image/webp', data: 'QUJD' } })

    const chatMsgs = captured[3]!.body.messages as Array<{ content: Array<Record<string, unknown>> }>
    expect(chatMsgs[0]!.content[1]).toEqual({ type: 'image_url', image_url: { url: 'https://cdn.example.com/pic.png', detail: 'high' } })
    expect(chatMsgs[0]!.content[2]).toEqual({ type: 'image_url', image_url: { url: 'data:image/webp;base64,QUJD' } })

    // SSRF and MIME rejections
    await expect(
      invokeModel({
        baseUrl: 'https://api.openai.com',
        apiKey: 'sk-mm-1234',
        model: 'gpt-4o',
        protocol: 'openai_chat',
        messages: [{ role: 'user', content: [{ type: 'image_url', url: 'http://169.254.169.254/latest' }] }],
        fetcher,
      }),
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_IMAGE_URL' })

    await expect(
      invokeModel({
        baseUrl: 'https://api.openai.com',
        apiKey: 'sk-mm-1234',
        model: 'gpt-4o',
        protocol: 'openai_chat',
        messages: [{ role: 'user', content: [{ type: 'image_base64', mediaType: 'image/svg+xml', data: 'PHN2Zz4=' }] }],
        fetcher,
      }),
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_IMAGE_MIME' })
  })

  it('diagnoses upstream errors into AiInvokeError with 4KB truncation and secret redaction', async () => {
    const secret = 'sk-err-diag-secret-999'
    const cases: Array<{ status: number; body: string; expectedText: string; retryable: boolean; code: string }> = [
      { status: 401, body: JSON.stringify({ error: { message: `bad key ${secret}` } }), expectedText: '密钥无效或无权限', retryable: false, code: 'AUTH_ERROR' },
      { status: 429, body: JSON.stringify({ error: { code: 'insufficient_quota', message: 'You exceeded your current quota' } }), expectedText: '余额不足', retryable: false, code: 'INSUFFICIENT_QUOTA' },
      { status: 402, body: JSON.stringify({ message: 'payment required' }), expectedText: '余额不足', retryable: false, code: 'INSUFFICIENT_QUOTA' },
      { status: 404, body: JSON.stringify({ error: { code: 'model_not_found', message: 'no such model' } }), expectedText: '模型不存在', retryable: false, code: 'MODEL_NOT_FOUND' },
      { status: 429, body: JSON.stringify({ error: { message: 'rate limit exceeded' } }), expectedText: '触发限流', retryable: true, code: 'RATE_LIMITED' },
      { status: 400, body: JSON.stringify({ error: { message: 'invalid parameter' } }), expectedText: '参数或协议不匹配', retryable: false, code: 'BAD_REQUEST' },
      { status: 503, body: 'x'.repeat(10_000), expectedText: '上游服务异常', retryable: true, code: 'UPSTREAM_5XX' },
    ]

    for (const c of cases) {
      let caught: unknown
      try {
        await invokeModel({
          baseUrl: 'https://api.openai.com',
          apiKey: secret,
          model: 'gpt-4.1',
          protocol: 'openai_responses',
          userPrompt: 'hi',
          fetcher: (async () => new Response(c.body, { status: c.status })) as unknown as typeof fetch,
        })
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(AiInvokeError)
      const invErr = caught as AiInvokeError
      expect(invErr.status).toBe(c.status)
      expect(invErr.code).toBe(c.code)
      expect(invErr.retryable).toBe(c.retryable)
      expect(invErr.message).toContain(c.expectedText)
      expect(invErr.message).not.toContain(secret)
      expect(invErr.message.length).toBeLessThan(300)
    }

    const probe = await testModelKey({
      baseUrl: 'https://api.openai.com',
      apiKey: secret,
      model: 'gpt-4.1',
      protocol: 'openai_responses',
      fetcher: (async () =>
        new Response(JSON.stringify({ error: { message: `denied ${secret}` } }), { status: 401 })) as unknown as typeof fetch,
    })
    expect(probe.ok).toBe(false)
    expect(probe.message).toContain('密钥无效或无权限')
    expect(probe.message).not.toContain(secret)
  })

  it('supports invokeJson native formatting, fenced extraction, validation, and format retry', async () => {
    const bodies: Array<{ url: string; body: Record<string, unknown> }> = []
    let callCount = 0
    const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      callCount += 1
      const url = String(input)
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      bodies.push({ url, body })
      if (url.endsWith('/v1/responses')) {
        if (callCount === 1) return Response.json({ output_text: 'not valid json yet' })
        return Response.json({ output_text: '```json\n{"name":"Alice","age":30}\n```' })
      }
      if (url.endsWith('/v1/chat/completions')) {
        return Response.json({ choices: [{ message: { content: 'Result: {"ok":true} done.' } }] })
      }
      if (url.includes('/v1beta/models/')) {
        return Response.json({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] })
      }
      return Response.json({ content: [{ text: '{"ok":true}' }] })
    }) as unknown as typeof fetch

    const resResp = await invokeJson({
      baseUrl: 'https://api.openai.com',
      apiKey: 'sk-json-1234',
      model: 'gpt-4.1',
      protocol: 'openai_responses',
      userPrompt: 'extract',
      jsonSchema: { name: 'person', schema: { type: 'object' } },
      validate: (parsed) => {
        const obj = parsed as { name?: unknown; age?: unknown }
        if (typeof obj.name !== 'string' || typeof obj.age !== 'number') throw new Error('bad shape')
        return { name: obj.name, age: obj.age }
      },
      fetcher,
    })
    expect(resResp.attempts).toBe(2)
    expect(resResp.data).toEqual({ name: 'Alice', age: 30 })
    expect((bodies[0]!.body.text as { format: { type: string } }).format.type).toBe('json_schema')

    await invokeJson({ baseUrl: 'https://api.openai.com', apiKey: 'sk-json-1234', model: 'gpt-4o', protocol: 'openai_chat', userPrompt: 'hi', fetcher })
    expect(bodies[2]!.body.response_format).toEqual({ type: 'json_object' })

    await invokeJson({ baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'AIzaJson1234', model: 'gemini-2.5-flash', protocol: 'gemini_v1beta', userPrompt: 'hi', fetcher })
    expect((bodies[3]!.body.generationConfig as { responseMimeType: string }).responseMimeType).toBe('application/json')

    await invokeJson({ baseUrl: 'https://api.anthropic.com', apiKey: 'sk-json-1234', model: 'claude-sonnet-4-5', protocol: 'anthropic_messages', userPrompt: 'hi', fetcher })
    expect(String(bodies[4]!.body.system)).toContain('JSON')
  })

  it('streams SSE across all 4 protocols with chunk splits, Anthropic usage merge, secret redaction, and createSseResponse', async () => {
    const encoder = new TextEncoder()
    const makeChunkedStream = (parts: string[]) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const part of parts) controller.enqueue(encoder.encode(part))
          controller.close()
        },
      })

    const secret = 'sk-stream-secret-xyz'
    const respStream = streamModel({
      baseUrl: 'https://api.openai.com',
      apiKey: secret,
      model: 'gpt-4.1',
      protocol: 'openai_responses',
      userPrompt: 'hi',
      fetcher: (async () =>
        new Response(
          makeChunkedStream([
            'data: {"type":"response.output_text.delta","delta":"Hello sk-str',
            'eam-secret-xyz!"}\n\n',
            'data: {"type":"response.completed","response":{"usage":{"input_tokens":3,"output_tokens":4,"total_tokens":7}}}\n\n',
          ]),
          { status: 200 },
        )) as unknown as typeof fetch,
    })
    const respChunks = []
    for await (const chunk of respStream) respChunks.push(chunk)
    const respDone = respChunks.find((c) => c.type === 'done')
    expect(respDone).toEqual({
      type: 'done',
      text: 'Hello [REDACTED]!',
      usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
    })

    const anthStream = streamModel({
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'sk-anth-stream',
      model: 'claude-sonnet-4-5',
      protocol: 'anthropic_messages',
      userPrompt: 'hi',
      fetcher: (async () =>
        new Response(
          makeChunkedStream([
            'data: {"type":"message_start","message":{"usage":{"input_tokens":10,"cache_read_input_tokens":2}}}\n\n',
            'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi "}}\n\n',
            'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"there"}}\n\n',
            'data: {"type":"message_delta","usage":{"output_tokens":5}}\n\n',
          ]),
          { status: 200 },
        )) as unknown as typeof fetch,
    })
    const anthChunks = []
    for await (const chunk of anthStream) anthChunks.push(chunk)
    expect(anthChunks[anthChunks.length - 1]).toEqual({
      type: 'done',
      text: 'Hi there',
      usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 2, totalTokens: 15 },
    })

    let gemUrl = ''
    const gemStream = streamModel({
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiKey: 'AIzaGemStream',
      model: 'gemini-2.5-flash',
      protocol: 'gemini_v1beta',
      userPrompt: 'hi',
      fetcher: (async (input: string | URL | Request) => {
        gemUrl = String(input)
        return new Response(
          makeChunkedStream([
            'data: {"candidates":[{"content":{"parts":[{"text":"thought","thought":true},{"text":"Gem"}]}}]}\n\n',
            'data: {"candidates":[{"content":{"parts":[{"text":"OK"}]}}],"usageMetadata":{"promptTokenCount":4,"candidatesTokenCount":2,"totalTokenCount":6}}\n\n',
          ]),
          { status: 200 },
        )
      }) as unknown as typeof fetch,
    })
    const gemChunks = []
    for await (const chunk of gemStream) gemChunks.push(chunk)
    expect(gemUrl).toContain(':streamGenerateContent?alt=sse')
    expect(gemChunks[gemChunks.length - 1]).toEqual({
      type: 'done',
      text: 'GemOK',
      usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 },
    })

    const chatStream = streamModel({
      baseUrl: 'https://api.openai.com',
      apiKey: 'sk-chat-stream',
      model: 'gpt-4o',
      protocol: 'openai_chat',
      userPrompt: 'hi',
      fetcher: (async () =>
        new Response(
          makeChunkedStream([
            'data: {"choices":[{"delta":{"content":"A"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"B"}}],"usage":{"prompt_tokens":2,"completion_tokens":2,"total_tokens":4}}\n\n',
            'data: [DONE]\n\n',
          ]),
          { status: 200 },
        )) as unknown as typeof fetch,
    })
    const sseResponse = createSseResponse(chatStream)
    expect(sseResponse.headers.get('content-type')).toBe('text/event-stream; charset=utf-8')
    expect(sseResponse.headers.get('cache-control')).toBe('no-store')
    const sseText = await sseResponse.text()
    expect(sseText).toContain('event: delta')
    expect(sseText).toContain('event: done')
    expect(sseText).toContain('"text":"AB"')

    // Redirect rejected in streamModel
    const redirStream = streamModel({
      baseUrl: 'https://api.openai.com',
      apiKey: 'sk-redir-stream',
      model: 'gpt-4o',
      protocol: 'openai_chat',
      userPrompt: 'hi',
      fetcher: (async () => new Response(null, { status: 302 })) as unknown as typeof fetch,
    })
    await expect(redirStream.next()).rejects.toMatchObject({ status: 302, code: 'REDIRECT_BLOCKED' })

    // Caller AbortSignal cancels streamModel
    const ac = new AbortController()
    ac.abort()
    const abortedStream = streamModel({
      baseUrl: 'https://api.openai.com',
      apiKey: 'sk-abort-stream',
      model: 'gpt-4o',
      protocol: 'openai_chat',
      userPrompt: 'hi',
      signal: ac.signal,
      fetcher: (async (_u: string | URL | Request, init?: RequestInit) => {
        if (init?.signal?.aborted) throw new Error('aborted')
        return new Response('')
      }) as unknown as typeof fetch,
    })
    await expect(abortedStream.next()).rejects.toMatchObject({ code: 'ABORTED', retryable: false })
  })

  it('retries once on transient error and falls back to secondary target in invokeWithFallback', async () => {
    const attempts: string[] = []
    const targets = [
      { baseUrl: 'https://api.openai.com', apiKey: 'sk-p1', model: 'gpt-4.1', protocol: 'openai_responses' as const },
      { baseUrl: 'https://api.anthropic.com', apiKey: 'sk-p2', model: 'claude-sonnet-4-5', protocol: 'anthropic_messages' as const },
    ]
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input)
      attempts.push(url)
      if (url.includes('/v1/responses')) {
        return new Response(JSON.stringify({ error: { message: 'server busy' } }), { status: 503 })
      }
      return Response.json({ content: [{ text: 'from fallback' }] })
    }) as unknown as typeof fetch

    const res = await invokeWithFallback(targets, {
      userPrompt: 'hi',
      retryDelayMs: 0,
      fetcher,
    })
    expect(attempts).toEqual([
      'https://api.openai.com/v1/responses',
      'https://api.openai.com/v1/responses',
      'https://api.anthropic.com/v1/messages',
    ])
    expect(res.usedFallback).toBe(true)
    expect(res.resolved.model).toBe('claude-sonnet-4-5')
    expect(res.text).toBe('from fallback')

    // Non-retryable 401 skips retry and moves straight to fallback
    const authAttempts: string[] = []
    const authRes = await invokeWithFallback(targets, {
      userPrompt: 'hi',
      retryDelayMs: 0,
      fetcher: (async (input: string | URL | Request) => {
        const url = String(input)
        authAttempts.push(url)
        if (url.includes('/v1/responses')) {
          return new Response(JSON.stringify({ error: { message: 'unauthorized' } }), { status: 401 })
        }
        return Response.json({ content: [{ text: 'fallback after 401' }] })
      }) as unknown as typeof fetch,
    })
    expect(authAttempts).toEqual([
      'https://api.openai.com/v1/responses',
      'https://api.anthropic.com/v1/messages',
    ])
    expect(authRes.usedFallback).toBe(true)
  })

  it('isolates image_url SSRF/allowlist, redacts before 200-char truncate, adds OpenAI JSON contract, handles split CRLF SSE, and aborts fallback immediately', async () => {
    // 1. validateImageUrl ignores provider allowLocal and allowedHosts
    await expect(
      invokeModel({
        baseUrl: 'http://localhost:8787',
        allowLocal: true,
        apiKey: 'sk-local-img-123',
        model: 'gpt-4o',
        protocol: 'openai_chat',
        messages: [{ role: 'user', content: [{ type: 'image_url', url: 'http://localhost:8787/a.png' }] }],
        fetcher: (async () => Response.json({ choices: [{ message: { content: 'ok' } }] })) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_IMAGE_URL' })

    const allowedCdnRes = await invokeModel({
      baseUrl: 'https://api.openai.com',
      allowedHosts: ['api.openai.com'],
      apiKey: 'sk-cdn-img-123',
      model: 'gpt-4o',
      protocol: 'openai_chat',
      messages: [{ role: 'user', content: [{ type: 'image_url', url: 'https://cdn.example.com/pic.png' }] }],
      fetcher: (async () => Response.json({ choices: [{ message: { content: 'cdn-ok' } }] })) as unknown as typeof fetch,
    })
    expect(allowedCdnRes.text).toBe('cdn-ok')

    // 2. Plain-text error redacts apiKey spanning across the 200-char truncation boundary
    const boundarySecret = 'sk-boundary-secret-token-987654'
    const rawBody = `${'a'.repeat(190)}${boundarySecret} trailing`
    let caughtErr: unknown
    try {
      await invokeModel({
        baseUrl: 'https://api.openai.com',
        apiKey: boundarySecret,
        model: 'gpt-4.1',
        protocol: 'openai_responses',
        userPrompt: 'hi',
        fetcher: (async () => new Response(rawBody, { status: 500 })) as unknown as typeof fetch,
      })
    } catch (err) {
      caughtErr = err
    }
    expect(caughtErr).toBeInstanceOf(AiInvokeError)
    expect((caughtErr as AiInvokeError).message).not.toContain('sk-boundary')
    expect((caughtErr as AiInvokeError).message).toContain('[REDACTED]')

    const probe = await testModelKey({
      baseUrl: 'https://api.openai.com',
      apiKey: boundarySecret,
      model: 'gpt-4.1',
      protocol: 'openai_responses',
      fetcher: (async () => new Response(rawBody, { status: 500 })) as unknown as typeof fetch,
    })
    expect(probe.ok).toBe(false)
    expect(probe.message).not.toContain('sk-boundary')
    expect(probe.message).toContain('[REDACTED]')

    // 3. invokeJson appends JSON system contract for openai_chat & openai_responses without jsonSchema
    const jsonBodies: Array<{ url: string; body: Record<string, unknown> }> = []
    const jsonFetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      jsonBodies.push({ url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> })
      if (url.endsWith('/v1/chat/completions')) {
        return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] })
      }
      return Response.json({ output_text: '{"ok":true}' })
    }) as unknown as typeof fetch

    await invokeJson({
      baseUrl: 'https://api.openai.com',
      apiKey: 'sk-json-zh',
      model: 'gpt-4o',
      protocol: 'openai_chat',
      userPrompt: '提取联系人姓名和邮箱',
      fetcher: jsonFetcher,
    })
    const chatSys = (jsonBodies[0]!.body.messages as Array<{ role: string; content: string }>)[0]!
    expect(chatSys.role).toBe('system')
    expect(chatSys.content.toLowerCase()).toContain('json')

    await invokeJson({
      baseUrl: 'https://api.openai.com',
      apiKey: 'sk-json-zh',
      model: 'gpt-4.1',
      protocol: 'openai_responses',
      userPrompt: '提取联系人姓名和邮箱',
      fetcher: jsonFetcher,
    })
    expect(String(jsonBodies[1]!.body.instructions).toLowerCase()).toContain('json')

    await invokeJson({
      baseUrl: 'https://api.openai.com',
      apiKey: 'sk-json-zh',
      model: 'gpt-4.1',
      protocol: 'openai_responses',
      userPrompt: '提取联系人姓名和邮箱',
      jsonSchema: { name: 'contact', schema: { type: 'object' } },
      fetcher: jsonFetcher,
    })
    expect(jsonBodies[2]!.body.instructions).toBeUndefined()

    // 4. streamModel preserves events when CRLF delimiter is split across chunks
    const encoder = new TextEncoder()
    const crlfStream = streamModel({
      baseUrl: 'https://api.openai.com',
      apiKey: 'sk-crlf-stream',
      model: 'gpt-4o',
      protocol: 'openai_chat',
      userPrompt: 'hi',
      fetcher: (async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"A"}}]}\r'))
              controller.enqueue(encoder.encode('\n\r'))
              controller.enqueue(encoder.encode('\ndata: {"choices":[{"delta":{"content":"B"}}]}\r\n\r\n'))
              controller.close()
            },
          }),
          { status: 200 },
        )) as unknown as typeof fetch,
    })
    const crlfChunks = []
    for await (const chunk of crlfStream) crlfChunks.push(chunk)
    expect(crlfChunks[crlfChunks.length - 1]).toEqual({ type: 'done', text: 'AB' })

    // 5. invokeWithFallback stops immediately when caller signal is aborted
    const ac = new AbortController()
    let calls = 0
    const abortTargets = [
      { baseUrl: 'https://api.openai.com', apiKey: 'sk-p1', model: 'gpt-4.1', protocol: 'openai_responses' as const },
      { baseUrl: 'https://api.anthropic.com', apiKey: 'sk-p2', model: 'claude-sonnet-4-5', protocol: 'anthropic_messages' as const },
    ]
    await expect(
      invokeWithFallback(abortTargets, {
        userPrompt: 'hi',
        signal: ac.signal,
        retryDelayMs: 0,
        fetcher: (async () => {
          calls += 1
          ac.abort()
          throw new Error('aborted during fetch')
        }) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: 'ABORTED', retryable: false })
    expect(calls).toBe(1)
  })
})

describe('onAttempt telemetry callbacks', () => {
  it('invokeJson reports tokens and status for every attempt including INVALID_JSON and transport errors', async () => {
    const events: Array<{ model: string; attempt: number; ok: boolean; errorCode?: string; input?: number; output?: number }> = []
    let callCount = 0
    const mockFetcher = Object.assign(
      async () => {
        callCount += 1
        if (callCount === 1) {
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: 'not json at all' } }],
              usage: { prompt_tokens: 100, completion_tokens: 10 },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"ok":true}' } }],
            usage: { prompt_tokens: 120, completion_tokens: 15 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      },
      { preconnect: () => {} },
    ) as typeof fetch

    const res = await invokeJson({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test-key',
      model: 'gpt-demo',
      protocol: 'openai_chat',
      userPrompt: 'hi',
      maxFormatRetries: 1,
      fetcher: mockFetcher,
      onAttempt: (evt) => {
        events.push({
          model: evt.model,
          attempt: evt.attempt,
          ok: evt.ok,
          errorCode: evt.errorCode,
          input: evt.usage?.inputTokens,
          output: evt.usage?.outputTokens,
        })
      },
    })

    expect(res.data).toEqual({ ok: true })
    expect(events).toEqual([
      { model: 'gpt-demo', attempt: 1, ok: false, errorCode: 'INVALID_JSON', input: 100, output: 10 },
      { model: 'gpt-demo', attempt: 2, ok: true, errorCode: undefined, input: 120, output: 15 },
    ])

    const errEvents: Array<{ ok: boolean; errorCode?: string }> = []
    await expect(
      invokeJson({
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-test-key',
        model: 'gpt-demo',
        protocol: 'openai_chat',
        userPrompt: 'hi',
        fetcher: Object.assign(async () => new Response('boom', { status: 500 }), { preconnect: () => {} }) as typeof fetch,
        onAttempt: (evt) => {
          errEvents.push({ ok: evt.ok, errorCode: evt.errorCode })
        },
      }),
    ).rejects.toThrow()
    expect(errEvents).toHaveLength(1)
    expect(errEvents[0]?.ok).toBe(false)
  })

  it('invokeWithFallback reports primary failure and fallback success', async () => {
    const events: Array<{ model: string; ok: boolean; errorCode?: string; input?: number }> = []
    const mockFetcher = Object.assign(
      async (_url: string | URL | Request, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string }
        if (body.model === 'primary-model') {
          return new Response('bad auth', { status: 401 })
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'fallback ok' } }],
            usage: { prompt_tokens: 50, completion_tokens: 5 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      },
      { preconnect: () => {} },
    ) as typeof fetch

    const res = await invokeWithFallback(
      [
        { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-primary', model: 'primary-model', protocol: 'openai_chat' },
        { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-fallback', model: 'fallback-model', protocol: 'openai_chat' },
      ],
      {
        userPrompt: 'ping',
        retryDelayMs: 0,
        fetcher: mockFetcher,
        onAttempt: (evt) => {
          events.push({
            model: evt.target.model,
            ok: evt.ok,
            errorCode: evt.errorCode,
            input: evt.usage?.inputTokens,
          })
        },
      },
    )

    expect(res.usedFallback).toBe(true)
    expect(res.text).toBe('fallback ok')
    expect(events).toEqual([
      { model: 'primary-model', ok: false, errorCode: 'AUTH_ERROR', input: undefined },
      { model: 'fallback-model', ok: true, errorCode: undefined, input: 50 },
    ])
  })
})
