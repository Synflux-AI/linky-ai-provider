import { describe, expect, it } from 'bun:test'
import {
  decryptApiKey,
  encryptApiKey,
  invokeModel,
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
    expect(r1).toEqual({ text: 'resp-ok', usage: { total_tokens: 10 }, rawStatus: 200 })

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
