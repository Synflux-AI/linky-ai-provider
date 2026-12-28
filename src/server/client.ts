import {
  inferProtocolForModel,
  isAiProtocol,
  type AiModelEntry,
  type AiProtocol,
  type AiTestKeyResult,
} from '../core/index.js'
import { validateProviderUrl } from './ssrf.js'

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface InvokeModelOptions {
  baseUrl: string
  apiKey: string
  model: string
  protocol: AiProtocol
  systemPrompt?: string
  userPrompt?: string
  messages?: readonly ChatMessage[]
  maxTokens?: number
  temperature?: number
  timeoutMs?: number
  fetcher?: typeof fetch
  allowLocal?: boolean
  allowedHosts?: readonly string[]
  test?: boolean
}

export interface InvokeModelResult {
  text: string
  usage?: Record<string, unknown>
  rawStatus: number
}

export interface TestModelKeyOptions {
  baseUrl: string
  apiKey: string
  model: string
  protocol: AiProtocol
  timeoutMs?: number
  fetcher?: typeof fetch
  allowLocal?: boolean
  allowedHosts?: readonly string[]
}

export interface DiscoverModelsOptions {
  baseUrl: string
  apiKey: string
  protocol?: AiProtocol
  timeoutMs?: number
  fetcher?: typeof fetch
  allowLocal?: boolean
  allowedHosts?: readonly string[]
}

function redactSecret(message: string, secret: string): string {
  if (!secret) return message
  return message.split(secret).join('[REDACTED]')
}

function redactApiKey(message: string, rawKey: string): string {
  return redactSecret(redactSecret(message, rawKey), rawKey.trim())
}

function joinParts(parts?: ReadonlyArray<{ text?: string }>): string {
  if (!parts) return ''
  return parts.map((part) => (typeof part.text === 'string' ? part.text : '')).join('')
}

function buildConversation(options: InvokeModelOptions): {
  system: string | undefined
  turns: ChatMessage[]
} {
  const systemParts: string[] = []
  if (options.systemPrompt?.trim()) systemParts.push(options.systemPrompt.trim())

  const turns: ChatMessage[] = []
  if (options.messages && options.messages.length > 0) {
    for (const msg of options.messages) {
      if (msg.role === 'system') {
        if (msg.content.trim()) systemParts.push(msg.content.trim())
      } else {
        turns.push({ role: msg.role, content: msg.content })
      }
    }
  } else if (options.userPrompt !== undefined) {
    turns.push({ role: 'user', content: options.userPrompt })
  }

  if (turns.length === 0) {
    throw new Error('缺少模型输入消息。')
  }

  return {
    system: systemParts.length > 0 ? systemParts.join('\n\n') : undefined,
    turns,
  }
}

export async function invokeModel(options: InvokeModelOptions): Promise<InvokeModelResult> {
  const apiKey = options.apiKey.trim()
  if (!apiKey) throw new Error('API Key 不能为空。')
  const model = options.model.trim()
  if (!model) throw new Error('模型 ID 不能为空。')
  if (!isAiProtocol(options.protocol)) throw new Error('模型协议不受支持。')

  const validated = validateProviderUrl(options.baseUrl, {
    allowLocal: options.allowLocal,
    allowedHosts: options.allowedHosts,
  })
  if (!validated.ok) throw new Error(validated.error)

  const root = validated.normalizedUrl.replace(/\/v1(?:beta)?$/i, '')
  const { system, turns } = buildConversation(options)
  const headers = new Headers({ 'Content-Type': 'application/json' })
  const maxTokens = options.test ? 16 : options.maxTokens

  let path: string
  let body: Record<string, unknown>

  switch (options.protocol) {
    case 'openai_responses': {
      path = '/v1/responses'
      headers.set('Authorization', `Bearer ${apiKey}`)
      const firstTurn = turns[0]
      const input =
        turns.length === 1 && firstTurn?.role === 'user'
          ? firstTurn.content
          : turns.map((turn) => ({ role: turn.role, content: turn.content }))
      body = { model, input }
      if (system) body.instructions = system
      if (maxTokens !== undefined) body.max_output_tokens = maxTokens
      if (options.temperature !== undefined) body.temperature = options.temperature
      break
    }
    case 'anthropic_messages': {
      path = '/v1/messages'
      headers.set('x-api-key', apiKey)
      headers.set('anthropic-version', '2023-06-01')
      body = {
        model,
        max_tokens: maxTokens ?? 4096,
        messages: turns.map((turn) => ({ role: turn.role, content: turn.content })),
      }
      if (system) body.system = system
      if (options.temperature !== undefined) body.temperature = options.temperature
      break
    }
    case 'gemini_v1beta': {
      path = `/v1beta/models/${encodeURIComponent(model)}:generateContent`
      headers.set('x-goog-api-key', apiKey)
      const generationConfig: Record<string, unknown> = {}
      if (maxTokens !== undefined) generationConfig.maxOutputTokens = maxTokens
      if (options.temperature !== undefined) generationConfig.temperature = options.temperature
      body = {
        contents: turns.map((turn) => ({
          role: turn.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: turn.content }],
        })),
      }
      if (system) body.systemInstruction = { parts: [{ text: system }] }
      if (Object.keys(generationConfig).length > 0) body.generationConfig = generationConfig
      break
    }
    case 'openai_chat': {
      path = '/v1/chat/completions'
      headers.set('Authorization', `Bearer ${apiKey}`)
      const messages = system
        ? [{ role: 'system', content: system }, ...turns]
        : turns
      body = { model, messages }
      if (maxTokens !== undefined) body.max_tokens = maxTokens
      if (options.temperature !== undefined) body.temperature = options.temperature
      break
    }
  }

  let response: Response
  try {
    response = await (options.fetcher ?? fetch)(`${root}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeoutMs ?? 60000),
    })
  } catch (err) {
    const detail = err instanceof Error ? redactApiKey(err.message, options.apiKey) : '网络异常'
    throw new Error(`模型请求失败：${detail}`)
  }

  if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`模型请求被重定向拦截 (${response.status})。`)
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`模型请求失败 (${response.status})。`)
  }

  let parsedJson: unknown
  try {
    parsedJson = await response.json()
  } catch {
    throw new Error('模型响应不是合法 JSON。')
  }
  if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
    throw new Error('模型响应格式无效。')
  }
  const data = parsedJson as Record<string, unknown>

  let rawText = ''
  let usage: Record<string, unknown> | undefined

  switch (options.protocol) {
    case 'openai_responses': {
      if (typeof data.output_text === 'string' && data.output_text) {
        rawText = data.output_text
      } else if (Array.isArray(data.output)) {
        const parts = data.output.flatMap((item) => {
          if (!item || typeof item !== 'object') return []
          const record = item as { type?: unknown; content?: unknown }
          if (record.type !== undefined && record.type !== 'message') return []
          if (!Array.isArray(record.content)) return []
          return record.content.filter((part): part is { text?: string } => {
            if (!part || typeof part !== 'object') return false
            const p = part as { type?: unknown }
            return p.type === undefined || p.type === 'output_text'
          })
        })
        rawText = joinParts(parts)
      }
      if (data.usage && typeof data.usage === 'object') {
        usage = data.usage as Record<string, unknown>
      }
      break
    }
    case 'anthropic_messages': {
      if (Array.isArray(data.content)) {
        const parts = data.content.filter((part): part is { text?: string } => {
          if (!part || typeof part !== 'object') return false
          const p = part as { type?: unknown }
          return p.type === undefined || p.type === 'text'
        })
        rawText = joinParts(parts)
      }
      if (data.usage && typeof data.usage === 'object') {
        usage = data.usage as Record<string, unknown>
      }
      break
    }
    case 'gemini_v1beta': {
      const candidates = data.candidates as
        | Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>
        | undefined
      const parts = candidates?.[0]?.content?.parts?.filter((part) => part.thought !== true)
      rawText = joinParts(parts)
      if (data.usageMetadata && typeof data.usageMetadata === 'object') {
        usage = data.usageMetadata as Record<string, unknown>
      }
      break
    }
    case 'openai_chat': {
      const choices = data.choices as Array<{ message?: { content?: string } }> | undefined
      const content = choices?.[0]?.message?.content
      rawText = typeof content === 'string' ? content : ''
      if (data.usage && typeof data.usage === 'object') {
        usage = data.usage as Record<string, unknown>
      }
      break
    }
  }

  const text = rawText.trim()
  if (!text || text.includes(apiKey) || text.includes(options.apiKey)) {
    throw new Error('模型响应内容无效。')
  }

  return usage ? { text, usage, rawStatus: response.status } : { text, rawStatus: response.status }
}

export async function discoverModels(options: DiscoverModelsOptions): Promise<AiModelEntry[]> {
  const apiKey = options.apiKey.trim()
  if (!apiKey) throw new Error('API Key 不能为空。')
  if (options.protocol !== undefined && !isAiProtocol(options.protocol)) {
    throw new Error('模型协议不受支持。')
  }
  const defaultProtocol: AiProtocol = options.protocol ?? 'openai_chat'

  const validated = validateProviderUrl(options.baseUrl, {
    allowLocal: options.allowLocal,
    allowedHosts: options.allowedHosts,
  })
  if (!validated.ok) throw new Error(validated.error)

  const root = validated.normalizedUrl.replace(/\/v1(?:beta)?$/i, '')
  const fetcher = options.fetcher ?? fetch
  const timeoutMs = options.timeoutMs ?? 15000
  const deadline = Date.now() + timeoutMs

  const sendGet = async (url: string, headers: Headers): Promise<Response> => {
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) {
      throw new Error('拉取模型失败：请求超时。')
    }
    try {
      return await fetcher(url, {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(remainingMs),
      })
    } catch (err) {
      const detail = err instanceof Error ? redactApiKey(err.message, options.apiKey) : '网络异常'
      throw new Error(`拉取模型失败：${detail}`)
    }
  }

  let response: Response
  if (defaultProtocol === 'gemini_v1beta') {
    const headers = new Headers({ 'x-goog-api-key': apiKey })
    response = await sendGet(`${root}/v1beta/models`, headers)
  } else if (defaultProtocol === 'anthropic_messages') {
    const headers = new Headers({
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    })
    response = await sendGet(`${root}/v1/models`, headers)
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => {})
      const bearerHeaders = new Headers({ Authorization: `Bearer ${apiKey}` })
      response = await sendGet(`${root}/v1/models`, bearerHeaders)
    }
  } else {
    const headers = new Headers({ Authorization: `Bearer ${apiKey}` })
    response = await sendGet(`${root}/v1/models`, headers)
  }

  if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`拉取模型被重定向拦截 (${response.status})。`)
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`拉取模型失败 (${response.status})。`)
  }

  let parsedJson: unknown
  try {
    parsedJson = await response.json()
  } catch {
    throw new Error('模型列表响应不是合法 JSON。')
  }
  if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
    throw new Error('模型列表响应格式无效。')
  }
  const data = parsedJson as Record<string, unknown>
  const rawList =
    defaultProtocol === 'gemini_v1beta'
      ? Array.isArray(data.models)
        ? data.models
        : []
      : Array.isArray(data.data)
        ? data.data
        : Array.isArray(data.models)
          ? data.models
          : []

  const deduped = new Map<string, AiModelEntry>()
  for (const item of rawList) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    let rawId = ''
    let rawLabel = ''
    if (defaultProtocol === 'gemini_v1beta') {
      const name = typeof record.name === 'string' ? record.name : typeof record.id === 'string' ? record.id : ''
      rawId = name.trim().replace(/^models\//i, '')
      rawLabel = typeof record.displayName === 'string' ? record.displayName : ''
    } else if (defaultProtocol === 'anthropic_messages') {
      rawId = typeof record.id === 'string' ? record.id.trim() : ''
      rawLabel =
        typeof record.display_name === 'string'
          ? record.display_name
          : typeof record.label === 'string'
            ? record.label
            : ''
    } else {
      const id =
        typeof record.id === 'string'
          ? record.id
          : typeof record.name === 'string'
            ? record.name.trim().replace(/^models\//i, '')
            : ''
      rawId = id.trim()
      rawLabel =
        typeof record.display_name === 'string'
          ? record.display_name
          : typeof record.displayName === 'string'
            ? record.displayName
            : ''
    }

    if (
      !rawId ||
      rawId.length > 256 ||
      rawId.includes(apiKey) ||
      rawId.includes(options.apiKey) ||
      deduped.has(rawId)
    ) {
      continue
    }

    const entry: AiModelEntry = { id: rawId }
    const trimmedLabel = rawLabel.trim()
    if (trimmedLabel && !trimmedLabel.includes(apiKey) && !trimmedLabel.includes(options.apiKey)) {
      entry.label = trimmedLabel.slice(0, 128)
    }

    const inferred = inferProtocolForModel(rawId, defaultProtocol)
    if (inferred !== defaultProtocol) entry.protocol = inferred
    deduped.set(rawId, entry)
  }

  return [...deduped.values()].sort((a, b) => a.id.localeCompare(b.id)).slice(0, 500)
}

export async function testModelKey(options: TestModelKeyOptions): Promise<AiTestKeyResult> {
  const start = Date.now()
  try {
    await invokeModel({
      ...options,
      systemPrompt: 'Reply briefly.',
      userPrompt: 'Reply OK',
      test: true,
      timeoutMs: options.timeoutMs ?? 15000,
    })
    return {
      ok: true,
      model: options.model,
      protocol: options.protocol,
      latencyMs: Date.now() - start,
      message: '连接成功',
    }
  } catch (err) {
    const rawMsg = err instanceof Error ? redactApiKey(err.message, options.apiKey) : ''
    return {
      ok: false,
      model: options.model,
      protocol: options.protocol,
      latencyMs: Date.now() - start,
      message: rawMsg ? `连接失败：${rawMsg}` : '连接失败，请检查地址、密钥和协议。',
    }
  }
}
