import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { Window } from 'happy-dom'
import { formatUiLintReport, lintUiFiles } from '@linky/ui/core/lint'
import { resetOverlayStack } from '@linky/ui/core/overlay'
import type { AiFeatureRoute, AiProvider, AiProviderClient } from '../src/core/index.js'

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

  const client: AiProviderClient = {
    async listProviders() {
      calls.push('listProviders')
      return structuredClone(providers)
    },
    async createProvider(input) {
      calls.push(`createProvider:${input.name}`)
      const id = `p-${providers.length + 1}`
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
        keys: [],
      })
      return { id }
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
      target?.keys.push({
        id,
        provider_id: providerId,
        label: input.label,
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
      calls.push(`testKey:${keyId}`)
      return {
        ok: true,
        model: modelId ?? 'gpt-4.1',
        protocol: 'openai_responses',
        latencyMs: 88,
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

  return { client, calls, getLastUpdateKeyBody: () => lastUpdateKeyBody }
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

  it('supports test connection, blank-secret key edit, confirm delete, and feature routing', async () => {
    const { client, calls, getLastUpdateKeyBody } = createMemoryClient(seedProviders)
    const root = mount(() =>
      h(LkAiProviderManager, {
        client,
        canManage: true,
        features: [{ feature: 'summary', label: '内容摘要', description: '邮件自动摘要' }],
        teleportTo: false,
      }),
    )
    await flush()

    // Test connection
    ;(root.querySelector('[data-action="test-key"]') as HTMLButtonElement).click()
    await flush()
    expect(calls).toContain('testKey:k1')
    expect(root.textContent).toContain('88ms')
    expect(root.textContent).toContain('连接成功')

    // Edit key leaving API key blank preserves secret
    ;(root.querySelector('[data-action="edit-key"]') as HTMLButtonElement).click()
    await flush()
    const inputs = Array.from(root.querySelectorAll('.lk-dialog input')) as HTMLInputElement[]
    inputs[0]!.value = 'Primary Updated'
    inputs[0]!.dispatchEvent(new Event('input'))
    await flush()
    const dialogButtons = Array.from(root.querySelectorAll('.lk-dialog__footer button')) as HTMLButtonElement[]
    dialogButtons[1]!.click()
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
})
