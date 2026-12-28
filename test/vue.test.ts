import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { Window } from 'happy-dom'
import { formatUiLintReport, lintUiFiles } from '@linky/ui/core/lint'
import { resetOverlayStack } from '@linky/ui/core/overlay'
import type {
  AiDiscoverModelsInput,
  AiFeatureRoute,
  AiModelEntry,
  AiProvider,
  AiProviderClient,
  AiTestConnectionInput,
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
const { LkAiModelSelect, LkAiProviderManager } = await import('../src/vue/index.js')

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

function createMemoryClient(initial: AiProvider[]) {
  const providers = structuredClone(initial)
  const routes: AiFeatureRoute[] = []
  const calls: string[] = []
  let lastUpdateKeyBody: Record<string, unknown> | null = null
  let lastCreateProviderBody: Record<string, unknown> | null = null
  let lastDiscoverInput: AiDiscoverModelsInput | null = null
  let lastTestConnectionInput: AiTestConnectionInput | null = null
  let discoveredResult: AiModelEntry[] = [
    { id: 'gpt-4.1', label: 'GPT-4.1' },
    { id: 'claude-sonnet-4-5', label: 'Claude Sonnet', protocol: 'anthropic_messages' },
    { id: 'gemini-2.5-flash', label: 'Gemini Flash', protocol: 'gemini_v1beta' },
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
      const id = `k-new`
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
      const next: AiFeatureRoute = { feature, key_id: route.key_id, model_id: route.model_id, updated_at: Date.now() }
      const idx = routes.findIndex((r) => r.feature === feature)
      if (idx !== -1) routes[idx] = next
      else routes.push(next)
      return next
    },
  }

  return {
    client,
    calls,
    getLastUpdateKeyBody: () => lastUpdateKeyBody,
    getLastCreateProviderBody: () => lastCreateProviderBody,
    getLastDiscoverInput: () => lastDiscoverInput,
    getLastTestConnectionInput: () => lastTestConnectionInput,
    setDiscoveredResult: (models: AiModelEntry[]) => {
      discoveredResult = models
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
  it('renders model choices with optional default sentinel', async () => {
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
    trigger.click()
    await flush()

    const options = Array.from(root.querySelectorAll('[role="option"]')) as HTMLElement[]
    expect(options.length).toBe(2)
    expect(options[0]?.textContent).toContain('跟随全局默认模型')
    expect(options[1]?.textContent).toContain('GPT-4.1 · Responses')
    options[1]?.click()
    await flush()
    expect(selected.value).toBe('k1::gpt-4.1')

    trigger.click()
    await flush()
    ;(root.querySelectorAll('[role="option"]')[0] as HTMLElement).click()
    await flush()
    expect(selected.value).toBeNull()
    expect(emitted).toEqual(['k1::gpt-4.1', null])
  })
})

describe('LkAiProviderManager', () => {
  it('hides edit controls when canManage is false', async () => {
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

    expect(root.textContent).toContain('OpenAI')
    expect(root.textContent).toContain('sk-...1234')
    expect(root.querySelector('[data-action="add-provider"]')).toBeNull()
    expect(root.querySelector('[data-action="test-key"]')).toBeNull()
    expect(root.querySelector('[data-section="routes"]')).not.toBeNull()
  })

  it('hides feature routes section when zero models exist', async () => {
    const { client } = createMemoryClient([])
    const root = mount(() =>
      h(LkAiProviderManager, {
        client,
        canManage: true,
        features: [{ feature: 'summary', label: '内容摘要' }],
        teleportTo: false,
      }),
    )
    await flush()
    expect(root.querySelector('[data-section="routes"]')).toBeNull()
  })

  it('supports 1-step add provider+key flow, preset chips, IME Enter guard, model discovery picker, and in-dialog test', async () => {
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

    // LinkyRouter preset chip selected by default; advanced options collapsed; no stale sample models
    const linkyChip = root.querySelector('[data-preset="linkyrouter"]') as HTMLButtonElement
    expect(linkyChip.getAttribute('aria-pressed')).toBe('true')
    const baseUrlInput = root.querySelector('[data-field="provider-base-url"]') as HTMLInputElement
    expect(baseUrlInput.value).toBe('https://api.linkyrouter.ai')
    const advancedDetails = root.querySelector('[data-section="advanced-options"]') as HTMLDetailsElement
    expect(advancedDetails.open).toBe(false)
    expect(root.querySelectorAll('[data-model-row]').length).toBe(0)

    // Switch preset chip to Anthropic and back to LinkyRouter
    ;(root.querySelector('[data-preset="anthropic"]') as HTMLButtonElement).click()
    await flush()
    expect(baseUrlInput.value).toBe('https://api.anthropic.com')
    linkyChip.click()
    await flush()
    expect(baseUrlInput.value).toBe('https://api.linkyrouter.ai')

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
    expect(root.querySelector('[data-panel="model-picker"]')).not.toBeNull()

    // Search and select a discovered model
    const searchInput = root.querySelector('[data-field="model-search"]') as HTMLInputElement
    searchInput.value = 'claude'
    searchInput.dispatchEvent(new Event('input'))
    await flush()
    expect(root.querySelectorAll('[data-picker-model]').length).toBe(1)
    ;(root.querySelector('[data-picker-model="claude-sonnet-4-5"]') as HTMLButtonElement).click()
    await flush()
    expect(root.querySelector('[data-model-row="claude-sonnet-4-5"]')).not.toBeNull()

    // Quick add ignores IME composition Enter (isComposing and keyCode 229)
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

    // Normal Enter adds model with auto-inferred protocol
    quickInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flush()
    const gemRow = root.querySelector('[data-model-row="gemini-2.5-pro"]') as HTMLElement
    expect(gemRow).not.toBeNull()
    expect(gemRow.textContent).toContain('Gemini')

    // In-dialog testConnection renders inline notice
    ;(root.querySelector('[data-action="dialog-test-connection"]') as HTMLButtonElement).click()
    await flush()
    expect(getLastTestConnectionInput()).toMatchObject({
      api_key: 'sk-linky-demo-123456',
      base_url: 'https://api.linkyrouter.ai',
      model: 'claude-sonnet-4-5',
      protocol: 'anthropic_messages',
    })
    const dialogNotice = root.querySelector('[data-notice="dialog-test-result"]')
    expect(dialogNotice?.textContent).toContain('64ms')
    expect(dialogNotice?.textContent).toContain('连接成功')

    // Save atomically in 1 request (createProvider with initial_key)
    ;(root.querySelector('[data-action="dialog-save"]') as HTMLButtonElement).click()
    await flush()
    expect(calls).toContain('createProvider:LinkyRouter')
    const payload = getLastCreateProviderBody()
    expect(payload?.initial_key).toBeTruthy()
    expect(root.querySelector('[data-section="routes"]')).not.toBeNull()
  })

  it('supports card model chips, inline per-key test result, blank-secret key edit with key_id discover/test, delete confirm, and routing', async () => {
    const multiModelSeed: AiProvider[] = [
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
    const {
      client,
      calls,
      getLastUpdateKeyBody,
      getLastDiscoverInput,
      getLastTestConnectionInput,
    } = createMemoryClient(multiModelSeed)
    const root = mount(() =>
      h(LkAiProviderManager, {
        client,
        canManage: true,
        features: [{ feature: 'summary', label: '内容摘要', description: '邮件自动摘要' }],
        teleportTo: false,
      }),
    )
    await flush()

    // Click model chip to select specific test target; result renders inline under that key row
    const claudeChip = root.querySelector('[data-model-chip="claude-sonnet-4-5"]') as HTMLButtonElement
    expect(claudeChip).not.toBeNull()
    expect(claudeChip.textContent).toContain('Messages')
    claudeChip.click()
    await flush()
    ;(root.querySelector('[data-action="test-key"]') as HTMLButtonElement).click()
    await flush()
    expect(calls).toContain('testKey:k1:claude-sonnet-4-5')
    const inlineResult = root.querySelector('[data-test-result="k1"]')
    expect(inlineResult?.textContent).toContain('claude-sonnet-4-5')
    expect(inlineResult?.textContent).toContain('88ms')
    expect(inlineResult?.textContent).toContain('连接成功')

    // Edit key leaving API key blank preserves secret AND supports discover/test via key_id
    ;(root.querySelector('[data-action="edit-key"]') as HTMLButtonElement).click()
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

    // Feature route selection
    const routeCombo = root.querySelector('[data-feature="summary"] button[role="combobox"]') as HTMLButtonElement
    routeCombo.click()
    await flush()
    const routeOptions = Array.from(root.querySelectorAll('[data-feature="summary"] [role="option"]')) as HTMLElement[]
    routeOptions[1]?.click()
    await flush()
    expect(calls).toContain('setRoute:summary:k1')

    // Delete key with confirm dialog
    ;(root.querySelector('[data-action="delete-key"]') as HTMLButtonElement).click()
    await flush()
    const confirmBtn = Array.from(root.querySelectorAll('.lk-dialog__footer button')).find((b) =>
      b.textContent?.includes('确认删除'),
    ) as HTMLButtonElement
    confirmBtn.click()
    await flush()
    expect(calls).toContain('deleteKey:k1')
  })

  it('preserves private visibility when editing provider with showVisibility: false', async () => {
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

    ;(root.querySelector('[data-action="edit-provider"]') as HTMLButtonElement).click()
    await flush()
    const nameInput = root.querySelector('.lk-dialog input') as HTMLInputElement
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

  it('guards against stale discoverModels/testConnection on preset switch and dialog close', async () => {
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

    // Start in-flight discoverModels, then switch preset -> loading resets and stale result ignored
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

    // Start in-flight testConnection, close dialog, reopen -> stale result never shows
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

  it('isolates concurrent per-key testKey states and ignores completions after delete', async () => {
    const twoKeySeed: AiProvider[] = [
      {
        ...seedProviders[0]!,
        keys: [
          seedProviders[0]!.keys[0]!,
          {
            ...seedProviders[0]!.keys[0]!,
            id: 'k2',
            label: 'Backup',
            is_default: false,
            models: [{ id: 'gpt-4.1-mini', label: 'GPT-4.1 Mini' }],
            default_model_id: 'gpt-4.1-mini',
          },
        ],
      },
    ]
    const { client } = createMemoryClient(twoKeySeed)
    const resolvers = new Map<string, (value: {
      ok: boolean
      model: string
      protocol: 'openai_responses'
      latencyMs: number
      message: string
    }) => void>()
    client.testKey = (keyId) => new Promise((resolve) => { resolvers.set(keyId, resolve) })

    const root = mount(() =>
      h(LkAiProviderManager, {
        client,
        canManage: true,
        teleportTo: false,
      }),
    )
    await flush()

    const k1TestBtn = root.querySelector('[data-key-id="k1"] [data-action="test-key"]') as HTMLButtonElement
    const k2TestBtn = root.querySelector('[data-key-id="k2"] [data-action="test-key"]') as HTMLButtonElement
    k1TestBtn.click()
    k2TestBtn.click()
    await flush()

    expect(k1TestBtn.getAttribute('aria-busy')).toBe('true')
    expect(k2TestBtn.getAttribute('aria-busy')).toBe('true')

    // k2 finishes first while k1 stays loading
    resolvers.get('k2')!({
      ok: true,
      model: 'gpt-4.1-mini',
      protocol: 'openai_responses',
      latencyMs: 22,
      message: '连接成功',
    })
    await flush()
    expect(k2TestBtn.getAttribute('aria-busy')).not.toBe('true')
    expect(k1TestBtn.getAttribute('aria-busy')).toBe('true')
    expect(root.querySelector('[data-test-result="k2"]')?.textContent).toContain('22ms')
    expect(root.querySelector('[data-test-result="k1"]')).toBeNull()

    // Delete k1 while its test is still in flight; resolving stale promise must not populate result
    ;(root.querySelector('[data-key-id="k1"] [data-action="delete-key"]') as HTMLButtonElement).click()
    await flush()
    const confirmBtn = Array.from(root.querySelectorAll('.lk-dialog__footer button')).find((b) =>
      b.textContent?.includes('确认删除'),
    ) as HTMLButtonElement
    confirmBtn.click()
    await flush()

    resolvers.get('k1')!({
      ok: true,
      model: 'gpt-4.1',
      protocol: 'openai_responses',
      latencyMs: 77,
      message: 'stale k1',
    })
    await flush()
    expect(root.querySelector('[data-test-result="k1"]')).toBeNull()
  })

  it('displays effective key default model when route.model_id is null', async () => {
    const { client } = createMemoryClient(seedProviders)
    client.listRoutes = async () => [
      { feature: 'summary', key_id: 'k1', model_id: null, updated_at: 1 },
    ]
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
    expect(combo.textContent).toContain('GPT-4.1 · Responses')
    expect(combo.textContent).not.toContain('跟随全局默认模型')
  })
})
