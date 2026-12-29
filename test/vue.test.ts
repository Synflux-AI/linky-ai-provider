import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { Window } from 'happy-dom'
import { formatUiLintReport, lintUiFiles } from '@linky/ui/core/lint'
import { resetOverlayStack } from '@linky/ui/core/overlay'
import type {
  AiDiscoverModelsInput,
  AiFeatureRoute,
  AiFeatureRouteInput,
  AiModelEntry,
  AiProvider,
  AiProviderClient,
  AiTestConnectionInput,
  AiUsageSummary,
} from '../src/core/index.js'

const domWindow = new Window()
const globals: Record<string, unknown> = {
  window: domWindow,
  document: domWindow.document,
  navigator: domWindow.navigator,
  HTMLElement: domWindow.HTMLElement,
  SVGElement: domWindow.SVGElement,
  Element: domWindow.Element,
  Node: domWindow.Node,
  Event: domWindow.Event,
  MouseEvent: domWindow.MouseEvent,
  PointerEvent: (domWindow as unknown as { PointerEvent?: unknown }).PointerEvent ?? domWindow.MouseEvent,
  KeyboardEvent: domWindow.KeyboardEvent,
  CustomEvent: domWindow.CustomEvent,
  Comment: domWindow.Comment,
  Text: domWindow.Text,
  DocumentFragment: domWindow.DocumentFragment,
  MutationObserver: domWindow.MutationObserver,
}
for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
}

const { createApp, h, nextTick, ref } = await import('vue')
const { LkAiFeatureRouter, LkAiModelSelect, LkAiProviderManager } = await import('../src/vue/index.js')

const unmounts: Array<() => void> = []
function mount(render: () => ReturnType<typeof h>) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const app = createApp({ render })
  app.mount(el)
  unmounts.push(() => app.unmount())
  return el
}

afterEach(() => {
  while (unmounts.length > 0) unmounts.pop()?.()
  document.body.innerHTML = ''
  document.body.style.overflow = ''
  resetOverlayStack()
})

async function flush() {
  await Promise.resolve()
  await nextTick()
  await Promise.resolve()
  await nextTick()
}

function createMemoryClient(initial: AiProvider[], initialRoutes: AiFeatureRoute[] = []) {
  const providers = structuredClone(initial)
  const routes = structuredClone(initialRoutes)
  const calls: string[] = []
  let lastUpdateKeyBody: Record<string, unknown> | null = null
  let lastCreateProviderBody: Record<string, unknown> | null = null
  let lastDiscoverInput: AiDiscoverModelsInput | null = null
  let lastTestConnectionInput: AiTestConnectionInput | null = null
  let lastSetRoute: { feature: string; route: AiFeatureRouteInput } | null = null
  let usageSummary: AiUsageSummary = {
    days: 7,
    totalRequests: 42,
    totalErrors: 2,
    successRate: 40 / 42,
    inputTokens: 1200,
    outputTokens: 300,
    cachedTokens: 100,
    avgLatencyMs: 245,
    byFeature: [],
  }
  let discoveredResult: AiModelEntry[] = [
    { id: 'gpt-4.1', label: 'GPT-4.1' },
    { id: 'claude-sonnet-4-5', label: 'Claude Sonnet', protocol: 'anthropic_messages' },
    { id: 'gemini-2.5-flash', label: 'Gemini Flash', protocol: 'gemini_v1beta' },
    { id: 'text-embedding-3-small', label: 'Embedding Small' },
    { id: 'whisper-1', label: 'Whisper' },
  ]

  const client: AiProviderClient = {
    async listProviders() {
      calls.push('listProviders')
      return structuredClone(providers)
    },
    async createProvider(input) {
      calls.push(`createProvider:${input.name}`)
      lastCreateProviderBody = input as unknown as Record<string, unknown>
      const id = `p-${providers.length + 1}`
      const keys = input.initial_key
        ? [
            {
              id: `k-${providers.length + 1}`,
              provider_id: id,
              label: input.initial_key.label?.trim() || '默认密钥',
              api_key_hint: 'sk-...init',
              default_protocol: input.initial_key.default_protocol,
              base_url_override: input.initial_key.base_url_override ?? null,
              models: input.initial_key.models,
              is_default: Boolean(input.initial_key.is_default),
              default_model_id: input.initial_key.default_model_id ?? input.initial_key.models[0]?.id ?? null,
              created_at: Date.now(),
              updated_at: Date.now(),
            },
          ]
        : []
      providers.push({
        id,
        name: input.name,
        preset: input.preset ?? 'custom',
        base_url: input.base_url,
        visibility: input.visibility ?? 'team',
        created_by: 'admin',
        created_at: Date.now(),
        updated_at: Date.now(),
        editable: true,
        keys,
      })
      return keys[0] ? { id, key_id: keys[0].id } : { id }
    },
    async updateProvider(id, input) {
      calls.push(`updateProvider:${id}`)
      const target = providers.find((p) => p.id === id)
      if (target) Object.assign(target, input)
      return { id }
    },
    async deleteProvider(id) {
      calls.push(`deleteProvider:${id}`)
      const idx = providers.findIndex((p) => p.id === id)
      if (idx !== -1) providers.splice(idx, 1)
      return { ok: true }
    },
    async createKey(providerId, input) {
      calls.push(`createKey:${providerId}`)
      const target = providers.find((p) => p.id === providerId)
      const id = 'k-new'
      const fallbackLabel = (target?.keys.length ?? 0) === 0 ? '默认密钥' : `密钥 ${(target?.keys.length ?? 0) + 1}`
      target?.keys.push({
        id,
        provider_id: providerId,
        label: input.label?.trim() || fallbackLabel,
        api_key_hint: 'sk-...new1',
        default_protocol: input.default_protocol,
        base_url_override: input.base_url_override ?? null,
        models: input.models,
        is_default: Boolean(input.is_default),
        default_model_id: input.default_model_id ?? null,
        created_at: Date.now(),
        updated_at: Date.now(),
      })
      return { id }
    },
    async updateKey(keyId, input) {
      calls.push(`updateKey:${keyId}`)
      lastUpdateKeyBody = input as Record<string, unknown>
      for (const p of providers) {
        const key = p.keys.find((k) => k.id === keyId)
        if (key) {
          key.label = input.label ?? key.label
          if (input.models) key.models = input.models
        }
      }
      return { id: keyId }
    },
    async deleteKey(keyId) {
      calls.push(`deleteKey:${keyId}`)
      for (const p of providers) {
        const idx = p.keys.findIndex((k) => k.id === keyId)
        if (idx !== -1) p.keys.splice(idx, 1)
      }
      return { ok: true }
    },
    async testKey(keyId, modelId) {
      calls.push(`testKey:${keyId}:${modelId ?? ''}`)
      return {
        ok: true,
        model: modelId ?? 'gpt-4.1',
        protocol: 'openai_responses',
        latencyMs: 88,
        message: '连接成功',
      }
    },
    async discoverModels(input) {
      calls.push('discoverModels')
      lastDiscoverInput = input
      return { models: structuredClone(discoveredResult) }
    },
    async testConnection(input) {
      calls.push(`testConnection:${input.model ?? ''}`)
      lastTestConnectionInput = input
      return {
        ok: true,
        model: input.model ?? 'gpt-4.1',
        protocol: input.protocol ?? 'openai_responses',
        latencyMs: 64,
        message: '连接成功',
      }
    },
    async listRoutes() {
      calls.push('listRoutes')
      return structuredClone(routes)
    },
    async setRoute(feature, route) {
      calls.push(`setRoute:${feature}:${route.key_id ?? 'default'}`)
      lastSetRoute = { feature, route: structuredClone(route) }
      const next: AiFeatureRoute = {
        feature,
        key_id: route.key_id,
        model_id: route.model_id,
        fallback_key_id: route.fallback_key_id ?? null,
        fallback_model_id: route.fallback_model_id ?? null,
        enabled: route.enabled ?? true,
        updated_at: Date.now(),
      }
      const idx = routes.findIndex((r) => r.feature === feature)
      if (idx !== -1) routes[idx] = next
      else routes.push(next)
      return next
    },
    async getUsageSummary(days = 7) {
      calls.push(`getUsageSummary:${days}`)
      return { ...usageSummary, days }
    },
  }

  return {
    client,
    calls,
    getLastUpdateKeyBody: () => lastUpdateKeyBody,
    getLastCreateProviderBody: () => lastCreateProviderBody,
    getLastDiscoverInput: () => lastDiscoverInput,
    getLastTestConnectionInput: () => lastTestConnectionInput,
    getLastSetRoute: () => lastSetRoute,
    setDiscoveredResult: (models: AiModelEntry[]) => {
      discoveredResult = models
    },
    setUsageSummary: (summary: AiUsageSummary) => {
      usageSummary = summary
    },
  }
}

const seedProviders: AiProvider[] = [
  {
    id: 'p1',
    name: 'OpenAI',
    preset: 'openai',
    base_url: 'https://api.openai.com',
    visibility: 'team',
    created_by: 'admin',
    created_at: 1,
    updated_at: 1,
    editable: true,
    keys: [
      {
        id: 'k1',
        provider_id: 'p1',
        label: 'Primary',
        api_key_hint: 'sk-...1234',
        default_protocol: 'openai_responses',
        base_url_override: null,
        models: [{ id: 'gpt-4.1', label: 'GPT-4.1' }],
        is_default: true,
        default_model_id: 'gpt-4.1',
        last_test_ok: true,
        last_test_latency_ms: 120,
        last_test_model: 'gpt-4.1',
        last_test_message: '连接成功',
        last_tested_at: 100,
        created_at: 1,
        updated_at: 1,
      },
    ],
  },
]

describe('Vue UI redline lint', () => {
  it('passes @linky/ui/core/lint with zero violations on src/vue/', () => {
    const dir = join(process.cwd(), 'src', 'vue')
    const files = readdirSync(dir)
      .filter((name) => name.endsWith('.ts') || name.endsWith('.css'))
      .map((name) => ({
        filePath: `src/vue/${name}`,
        content: readFileSync(join(dir, name), 'utf8'),
      }))

    const defaultViolations = lintUiFiles(files)
    expect(defaultViolations, formatUiLintReport(defaultViolations)).toEqual([])

    const multiBrandViolations = lintUiFiles(files, { multiBrand: true })
    expect(multiBrandViolations, formatUiLintReport(multiBrandViolations)).toEqual([])
  })
})

describe('LkAiModelSelect', () => {
  it('renders provider-grouped options, concrete default label, and allowNone slot', async () => {
    const selected = ref<string | null>(null)
    const emitted: Array<string | null> = []
    const root = mount(() =>
      h(LkAiModelSelect, {
        modelValue: selected.value,
        providers: seedProviders,
        allowDefault: true,
        teleportTo: false,
        'onUpdate:modelValue': (v: string | null) => {
          selected.value = v
          emitted.push(v)
        },
      }),
    )

    const trigger = root.querySelector('button[role="combobox"]') as HTMLButtonElement
    expect(trigger.textContent).toContain('跟随默认（GPT-4.1）')
    trigger.click()
    await flush()

    const groups = root.querySelectorAll('.lk-ai-select__group-header')
    expect(groups.length).toBe(1)
    expect(groups[0]?.textContent).toContain('OpenAI')

    const options = Array.from(root.querySelectorAll('[role="option"]')) as HTMLElement[]
    expect(options.length).toBe(2)
    expect(options[0]?.textContent).toContain('跟随默认（GPT-4.1）')
    expect(options[1]?.textContent).toContain('GPT-4.1')
    expect(options[1]?.textContent).toContain('Responses')
    options[1]?.click()
    await flush()
    expect(selected.value).toBe('k1::gpt-4.1')

    trigger.click()
    await flush()
    ;(root.querySelectorAll('[role="option"]')[0] as HTMLElement).click()
    await flush()
    expect(selected.value).toBeNull()
    expect(emitted).toEqual(['k1::gpt-4.1', null])

    const noneRoot = mount(() =>
      h(LkAiModelSelect, {
        modelValue: null,
        providers: seedProviders,
        allowNone: true,
        teleportTo: false,
      }),
    )
    expect(noneRoot.querySelector('button[role="combobox"]')?.textContent).toContain('不设备用模型')
  })

  it('shows search input when total choices >= 8 and filters across groups', async () => {
    const manyProviders: AiProvider[] = [
      {
        ...seedProviders[0]!,
        keys: [
          {
            ...seedProviders[0]!.keys[0]!,
            models: Array.from({ length: 8 }, (_, i) => ({
              id: i === 7 ? 'claude-special' : `gpt-model-${i}`,
              label: i === 7 ? 'Claude Special' : `GPT Model ${i}`,
            })),
          },
        ],
      },
    ]
    const root = mount(() =>
      h(LkAiModelSelect, {
        modelValue: null,
        providers: manyProviders,
        allowDefault: true,
        teleportTo: false,
      }),
    )
    ;(root.querySelector('button[role="combobox"]') as HTMLButtonElement).click()
    await flush()

    const search = root.querySelector('[data-field="model-select-search"]') as HTMLInputElement
    expect(search).not.toBeNull()
    search.value = 'special'
    search.dispatchEvent(new Event('input'))
    await flush()

    const options = root.querySelectorAll('[role="option"]')
    expect(options.length).toBe(1)
    expect(options[0]?.textContent).toContain('Claude Special')
  })
})

describe('LkAiFeatureRouter', () => {
  it('works standalone with safe manageHref, fallback dropdown, and enable toggle', async () => {
    const multiModel: AiProvider[] = [
      {
        ...seedProviders[0]!,
        keys: [
          {
            ...seedProviders[0]!.keys[0]!,
            models: [
              { id: 'gpt-4.1', label: 'GPT-4.1' },
              { id: 'claude-sonnet-4-5', label: 'Claude Sonnet', protocol: 'anthropic_messages' },
            ],
          },
        ],
      },
    ]
    const { client, getLastSetRoute } = createMemoryClient(multiModel)
    const root = mount(() =>
      h(LkAiFeatureRouter, {
        client,
        features: [{ feature: 'crm:parse', label: '线索解析', description: '自动提取字段' }],
        showFallback: true,
        showEnableToggle: true,
        manageHref: 'https://ai.example.com/providers',
        teleportTo: false,
      }),
    )
    await flush()

    const link = root.querySelector('[data-action="manage-providers"]') as HTMLAnchorElement
    expect(link).not.toBeNull()
    expect(link.getAttribute('href')).toBe('https://ai.example.com/providers')

    // Select fallback model
    const fallbackCombo = root.querySelector('[data-role="fallback-model"] button[role="combobox"]') as HTMLButtonElement
    expect(fallbackCombo).not.toBeNull()
    fallbackCombo.click()
    await flush()
    const fbOptions = Array.from(root.querySelectorAll('[data-role="fallback-model"] [role="option"]')) as HTMLElement[]
    fbOptions[1]?.click()
    await flush()
    expect(getLastSetRoute()?.route.fallback_key_id).toBe('k1')

    // Toggle route switch off while preserving fallback
    const sw = root.querySelector('[data-role="route-toggle"]') as HTMLElement
    sw.click()
    await flush()
    expect(getLastSetRoute()?.route.enabled).toBe(false)
    expect(getLastSetRoute()?.route.fallback_key_id).toBe('k1')

    // Unsafe javascript: and backslash relative hrefs are suppressed
    for (const badHref of ['javascript:alert(1)', '/\\evil.com', '/foo\\bar']) {
      const unsafeRoot = mount(() =>
        h(LkAiFeatureRouter, {
          providers: multiModel,
          routes: [],
          features: [{ feature: 'x', label: 'X' }],
          manageHref: badHref,
          teleportTo: false,
        }),
      )
      await flush()
      expect(unsafeRoot.querySelector('[data-action="manage-providers"]'), badHref).toBeNull()
    }
  })

  it('hides when zero models and no manageHref, or renders empty state when manageHref is valid', async () => {
    const emptyRoot = mount(() =>
      h(LkAiFeatureRouter, {
        providers: [],
        routes: [],
        features: [{ feature: 'sum', label: '摘要' }],
        teleportTo: false,
      }),
    )
    await flush()
    expect(emptyRoot.querySelector('[data-section="routes"]')).toBeNull()

    const hubLinkRoot = mount(() =>
      h(LkAiFeatureRouter, {
        providers: [],
        routes: [],
        features: [{ feature: 'sum', label: '摘要' }],
        manageHref: '/settings/ai',
        teleportTo: false,
      }),
    )
    await flush()
    expect(hubLinkRoot.querySelector('[data-section="routes"]')).not.toBeNull()
    expect(hubLinkRoot.querySelector('[data-action="manage-providers"]')?.getAttribute('href')).toBe('/settings/ai')
  })
})

describe('LkAiProviderManager', () => {
  it('hides edit/probe controls when canManage is false and renders flattened single-key card', async () => {
    const { client } = createMemoryClient(seedProviders)
    const root = mount(() =>
      h(LkAiProviderManager, {
        client,
        canManage: false,
        features: [{ feature: 'summary', label: '内容摘要' }],
        teleportTo: false,
      }),
    )
    await flush()

    const card = root.querySelector('[data-provider-id="p1"]')
    expect(card?.getAttribute('data-layout')).toBe('flat')
    expect(root.textContent).toContain('OpenAI')
    expect(root.textContent).toContain('api.openai.com')
    expect(root.textContent).toContain('sk-...1234')
    expect(root.querySelector('[data-health-badge="k1"]')?.textContent).toContain('120ms')
    expect(root.querySelector('[data-action="add-provider"]')).toBeNull()
    expect(root.querySelector('[data-action="test-key"]')).toBeNull()
    expect(root.querySelector('[data-action="provider-menu"]')).toBeNull()
    expect(root.querySelector('[data-section="routes"]')).not.toBeNull()
  })

  it('hides feature routes section when zero models exist and shows opt-in usage strip', async () => {
    const { client } = createMemoryClient([])
    const root = mount(() =>
      h(LkAiProviderManager, {
        client,
        canManage: true,
        showUsage: true,
        features: [{ feature: 'summary', label: '内容摘要' }],
        teleportTo: false,
      }),
    )
    await flush()
    expect(root.querySelector('[data-section="routes"]')).toBeNull()
    const usage = root.querySelector('[data-section="usage"]')
    expect(usage).not.toBeNull()
    expect(usage?.textContent).toContain('42')
    expect(usage?.textContent).toContain('245ms')
  })

  it('supports slide-over LkDrawer create flow, smart non-chat filter toggle, family grouping, IME Enter guard, label edit, and quick test', async () => {
    const {
      client,
      calls,
      getLastCreateProviderBody,
      getLastDiscoverInput,
      getLastTestConnectionInput,
    } = createMemoryClient([])
    const root = mount(() =>
      h(LkAiProviderManager, {
        client,
        canManage: true,
        features: [{ feature: 'summary', label: '内容摘要' }],
        teleportTo: false,
      }),
    )
    await flush()

    ;(root.querySelector('[data-action="add-provider"]') as HTMLButtonElement).click()
    await flush()

    // Uses slide-over LkDrawer (detail size)
    expect(root.querySelector('.lk-drawer.lk-drawer--detail')).not.toBeNull()

    // LinkyRouter preset chip selected by default; advanced options collapsed
    const linkyChip = root.querySelector('[data-preset="linkyrouter"]') as HTMLButtonElement
    expect(linkyChip.getAttribute('aria-pressed')).toBe('true')
    const baseUrlInput = root.querySelector('[data-field="provider-base-url"]') as HTMLInputElement
    expect(baseUrlInput.value).toBe('https://api.linkyrouter.ai')
    const advancedDetails = root.querySelector('[data-section="advanced-options"]') as HTMLDetailsElement
    expect(advancedDetails.open).toBe(false)

    // Fill API key and discover models
    const keyInput = root.querySelector('[data-field="api-key"]') as HTMLInputElement
    keyInput.value = 'sk-linky-demo-123456'
    keyInput.dispatchEvent(new Event('input'))
    await flush()

    ;(root.querySelector('[data-action="discover-models"]') as HTMLButtonElement).click()
    await flush()
    expect(getLastDiscoverInput()).toMatchObject({
      api_key: 'sk-linky-demo-123456',
      base_url: 'https://api.linkyrouter.ai',
    })

    // Smart picker filters out non-chat models by default and groups by family
    expect(root.querySelector('[data-picker-model="text-embedding-3-small"]')).toBeNull()
    expect(root.querySelector('[data-picker-model="whisper-1"]')).toBeNull()
    expect(root.querySelector('[data-picker-family="Claude"]')).not.toBeNull()
    expect(root.querySelector('[data-picker-family="OpenAI"]')).not.toBeNull()

    // Toggle to show all reveals non-chat models
    ;(root.querySelector('[data-action="toggle-non-chat"]') as HTMLButtonElement).click()
    await flush()
    expect(root.querySelector('[data-picker-model="text-embedding-3-small"]')).not.toBeNull()

    // Search and select claude-sonnet-4-5
    const searchInput = root.querySelector('[data-field="model-search"]') as HTMLInputElement
    searchInput.value = 'claude'
    searchInput.dispatchEvent(new Event('input'))
    await flush()
    expect(root.querySelectorAll('[data-picker-model]').length).toBe(1)
    ;(root.querySelector('[data-picker-model="claude-sonnet-4-5"]') as HTMLButtonElement).click()
    await flush()
    expect(root.querySelector('[data-model-row="claude-sonnet-4-5"]')).not.toBeNull()

    // Edit display label on selected model row
    const modelLabelInput = root.querySelector('[data-model-row="claude-sonnet-4-5"] [data-field="model-label"]') as HTMLInputElement
    modelLabelInput.value = 'Claude Pro'
    modelLabelInput.dispatchEvent(new Event('input'))
    await flush()

    // Quick add ignores IME composition Enter
    const quickInput = root.querySelector('[data-field="quick-model"]') as HTMLInputElement
    quickInput.value = 'gemini-2.5-pro'
    quickInput.dispatchEvent(new Event('input'))
    await flush()
    const composingEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    Object.defineProperty(composingEvent, 'isComposing', { value: true })
    quickInput.dispatchEvent(composingEvent)
    await flush()
    expect(root.querySelector('[data-model-row="gemini-2.5-pro"]')).toBeNull()

    const ime229Event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    Object.defineProperty(ime229Event, 'keyCode', { value: 229 })
    quickInput.dispatchEvent(ime229Event)
    await flush()
    expect(root.querySelector('[data-model-row="gemini-2.5-pro"]')).toBeNull()

    quickInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flush()
    expect(root.querySelector('[data-model-row="gemini-2.5-pro"]')?.textContent).toContain('Gemini')

    // Per-model quick test icon button
    ;(root.querySelector('[data-model-row="gemini-2.5-pro"] [data-action="test-drawer-model"]') as HTMLButtonElement).click()
    await flush()
    expect(getLastTestConnectionInput()).toMatchObject({
      api_key: 'sk-linky-demo-123456',
      model: 'gemini-2.5-pro',
      protocol: 'gemini_v1beta',
    })
    expect(root.querySelector('[data-notice="dialog-test-result"]')?.textContent).toContain('64ms')

    // Save atomically in 1 request
    ;(root.querySelector('[data-action="dialog-save"]') as HTMLButtonElement).click()
    await flush()
    expect(calls).toContain('createProvider:LinkyRouter')
    expect((getLastCreateProviderBody()?.initial_key as { models: AiModelEntry[] }).models[0]?.label).toBe('Claude Pro')
    expect(root.querySelector('[data-section="routes"]')).not.toBeNull()
  })

  it('supports read-only model tags, drawer edit+delete, stacked multi-key layout, and row menu delete', async () => {
    const multiKeySeed: AiProvider[] = [
      {
        ...seedProviders[0]!,
        keys: [
          {
            ...seedProviders[0]!.keys[0]!,
            models: [
              { id: 'gpt-4.1', label: 'GPT-4.1' },
              { id: 'claude-sonnet-4-5', label: 'Claude Sonnet', protocol: 'anthropic_messages' },
            ],
          },
          {
            ...seedProviders[0]!.keys[0]!,
            id: 'k2',
            label: 'Backup',
            is_default: false,
            last_test_ok: false,
            last_test_message: '密钥无效或无权限 (401)',
            models: [{ id: 'gpt-4.1-mini', label: 'GPT-4.1 Mini' }],
            default_model_id: 'gpt-4.1-mini',
          },
        ],
      },
    ]
    const {
      client,
      calls,
      getLastUpdateKeyBody,
      getLastDiscoverInput,
      getLastTestConnectionInput,
    } = createMemoryClient(multiKeySeed)
    const root = mount(() =>
      h(LkAiProviderManager, {
        client,
        canManage: true,
        features: [{ feature: 'summary', label: '内容摘要' }],
        teleportTo: false,
      }),
    )
    await flush()

    // Multi-key provider renders stacked layout with persisted error notice on k2
    expect(root.querySelector('[data-provider-id="p1"]')?.getAttribute('data-layout')).toBe('stacked')
    expect(root.querySelector('[data-model-tag="claude-sonnet-4-5"]')?.textContent).toContain('Messages')
    expect(root.querySelector('[data-test-result="k2"]')?.textContent).toContain('密钥无效或无权限')

    // Inline delete buttons are NOT shown directly on rows
    expect(root.querySelector('[data-action="delete-key"]')).toBeNull()
    expect(root.querySelector('[data-action="delete-provider"]')).toBeNull()

    // Test key tests default model
    ;(root.querySelector('[data-key-id="k1"] [data-action="test-key"]') as HTMLButtonElement).click()
    await flush()
    expect(calls).toContain('testKey:k1:gpt-4.1')

    // Edit k1 in drawer leaving API key blank preserves secret AND supports discover/test via key_id
    ;(root.querySelector('[data-key-id="k1"] [data-action="edit-key"]') as HTMLButtonElement).click()
    await flush()
    ;(root.querySelector('[data-action="discover-models"]') as HTMLButtonElement).click()
    await flush()
    expect(getLastDiscoverInput()).toMatchObject({ key_id: 'k1' })
    expect('api_key' in (getLastDiscoverInput() ?? {})).toBe(false)

    ;(root.querySelector('[data-action="dialog-test-connection"]') as HTMLButtonElement).click()
    await flush()
    expect(getLastTestConnectionInput()).toMatchObject({ key_id: 'k1', model: 'gpt-4.1' })
    expect('api_key' in (getLastTestConnectionInput() ?? {})).toBe(false)

    const labelInput = root.querySelector('[data-field="key-label"]') as HTMLInputElement
    labelInput.value = 'Primary Updated'
    labelInput.dispatchEvent(new Event('input'))
    await flush()
    ;(root.querySelector('[data-action="dialog-save"]') as HTMLButtonElement).click()
    await flush()
    expect(calls).toContain('updateKey:k1')
    expect('api_key' in (getLastUpdateKeyBody() ?? {})).toBe(false)
    expect(root.textContent).toContain('Primary Updated')

    // Delete k1 via drawer footer danger button + confirm dialog (closes drawer)
    ;(root.querySelector('[data-key-id="k1"] [data-action="edit-key"]') as HTMLButtonElement).click()
    await flush()
    ;(root.querySelector('[data-action="drawer-delete-key"]') as HTMLButtonElement).click()
    await flush()
    const confirmBtn = Array.from(root.querySelectorAll('.lk-dialog__footer button')).find((b) =>
      b.textContent?.includes('确认删除'),
    ) as HTMLButtonElement
    confirmBtn.click()
    await flush()
    expect(calls).toContain('deleteKey:k1')
    expect(root.querySelector('.lk-drawer')).toBeNull()
  })

  it('preserves private visibility when editing provider via LkRowActionsMenu with showVisibility: false', async () => {
    const privateSeed: AiProvider[] = [
      {
        ...seedProviders[0]!,
        id: 'p-priv',
        name: 'Private OpenAI',
        visibility: 'private',
      },
    ]
    const updatedPayloads: Array<Record<string, unknown>> = []
    const { client } = createMemoryClient(privateSeed)
    const origUpdate = client.updateProvider
    client.updateProvider = async (id, input) => {
      updatedPayloads.push(input as Record<string, unknown>)
      return origUpdate(id, input)
    }

    const root = mount(() =>
      h(LkAiProviderManager, {
        client,
        canManage: true,
        showVisibility: false,
        teleportTo: false,
      }),
    )
    await flush()

    // Open provider row actions menu -> edit-provider
    ;(root.querySelector('[data-action="provider-menu"]') as HTMLButtonElement).click()
    await flush()
    const editItem = Array.from(root.querySelectorAll('[role="menuitem"]')).find((el) =>
      el.textContent?.includes('编辑供应商'),
    ) as HTMLButtonElement
    editItem.click()
    await flush()

    const nameInput = root.querySelector('[data-field="edit-provider-name"]') as HTMLInputElement
    nameInput.value = 'Private OpenAI Renamed'
    nameInput.dispatchEvent(new Event('input'))
    await flush()
    const saveBtn = Array.from(root.querySelectorAll('.lk-dialog__footer button')).find((b) =>
      b.textContent?.includes('保存'),
    ) as HTMLButtonElement
    saveBtn.click()
    await flush()

    expect(updatedPayloads.length).toBe(1)
    expect('visibility' in updatedPayloads[0]!).toBe(false)
    expect((await client.listProviders())[0]?.visibility).toBe('private')
  })

  it('guards against stale discoverModels/testConnection on preset switch and drawer close', async () => {
    const { client } = createMemoryClient([])
    let resolveDiscover!: (value: { models: AiModelEntry[] }) => void
    let resolveTest!: (value: {
      ok: boolean
      model: string
      protocol: 'openai_responses'
      latencyMs: number
      message: string
    }) => void
    client.discoverModels = () => new Promise((resolve) => { resolveDiscover = resolve })
    client.testConnection = () => new Promise((resolve) => { resolveTest = resolve })

    const root = mount(() =>
      h(LkAiProviderManager, {
        client,
        canManage: true,
        teleportTo: false,
      }),
    )
    await flush()

    ;(root.querySelector('[data-action="add-provider"]') as HTMLButtonElement).click()
    await flush()

    const keyInput = root.querySelector('[data-field="api-key"]') as HTMLInputElement
    keyInput.value = 'sk-race-test-123456'
    keyInput.dispatchEvent(new Event('input'))
    const quickInput = root.querySelector('[data-field="quick-model"]') as HTMLInputElement
    quickInput.value = 'gpt-4.1'
    quickInput.dispatchEvent(new Event('input'))
    await flush()
    ;(root.querySelector('[data-action="quick-add-model"]') as HTMLButtonElement).click()
    await flush()

    const discoverBtn = root.querySelector('[data-action="discover-models"]') as HTMLButtonElement
    discoverBtn.click()
    await flush()
    expect(discoverBtn.disabled || discoverBtn.getAttribute('aria-busy') === 'true').toBe(true)

    ;(root.querySelector('[data-preset="openai"]') as HTMLButtonElement).click()
    await flush()
    expect(discoverBtn.getAttribute('aria-busy')).not.toBe('true')

    resolveDiscover({ models: [{ id: 'stale-model' }] })
    await flush()
    expect(root.querySelector('[data-panel="model-picker"]')).toBeNull()

    ;(root.querySelector('[data-action="dialog-test-connection"]') as HTMLButtonElement).click()
    await flush()
    ;(root.querySelector('[data-action="dialog-cancel"]') as HTMLButtonElement).click()
    await flush()
    ;(root.querySelector('[data-action="add-provider"]') as HTMLButtonElement).click()
    await flush()

    resolveTest({
      ok: true,
      model: 'gpt-4.1',
      protocol: 'openai_responses',
      latencyMs: 99,
      message: 'stale connection',
    })
    await flush()
    expect(root.querySelector('[data-notice="dialog-test-result"]')).toBeNull()
  })

  it('displays effective key default model when route.model_id is null', async () => {
    const { client } = createMemoryClient(seedProviders, [
      { feature: 'summary', key_id: 'k1', model_id: null, updated_at: 1 },
    ])
    const root = mount(() =>
      h(LkAiProviderManager, {
        client,
        canManage: true,
        features: [{ feature: 'summary', label: '内容摘要' }],
        teleportTo: false,
      }),
    )
    await flush()

    const combo = root.querySelector('[data-feature="summary"] button[role="combobox"]') as HTMLButtonElement
    expect(combo.textContent).toContain('GPT-4.1')
    expect(combo.textContent).toContain('Responses')
    expect(combo.textContent).not.toContain('跟随默认')
  })
})
