import { computed, defineComponent, h, onMounted, ref } from 'vue';
import { LkBadge, LkButton, LkConfirmDialog, LkDialog, LkEmpty, LkInput, LkNotice, LkSegmented, LkSelect, LkSwitch, } from '@linky/ui/vue';
import { AI_PROTOCOL_LABELS, AI_PROTOCOLS, formatModelChoiceValue, parseModelChoiceValue, PROVIDER_PRESET_IDS, PROVIDER_PRESETS, } from '../core/index.js';
import { LkAiModelSelect } from './LkAiModelSelect.js';
const INHERIT_PROTOCOL = '__inherit__';
const presetOptions = PROVIDER_PRESET_IDS.map((id) => ({
    value: id,
    label: PROVIDER_PRESETS[id].label,
}));
const protocolOptions = AI_PROTOCOLS.map((id) => ({
    value: id,
    label: AI_PROTOCOL_LABELS[id],
}));
const modelProtocolOptions = [
    { value: INHERIT_PROTOCOL, label: '跟随默认协议' },
    ...protocolOptions,
];
const visibilityOptions = [
    { value: 'team', label: '团队共享' },
    { value: 'private', label: '仅自己' },
];
function errorMessage(err) {
    return err instanceof Error && err.message ? err.message : '操作失败，请稍后重试。';
}
export const LkAiProviderManager = defineComponent({
    name: 'LkAiProviderManager',
    props: {
        client: { type: Object, required: true },
        canManage: { type: Boolean, default: true },
        features: { type: Array, default: () => [] },
        showVisibility: { type: Boolean, default: true },
        teleportTo: { type: [String, Boolean], default: 'body' },
    },
    emits: {
        updated: (_providers) => true,
    },
    setup(props, { emit, expose }) {
        const providers = ref([]);
        const routes = ref([]);
        const loading = ref(false);
        const saving = ref(false);
        const testingKeyId = ref(null);
        const routingFeature = ref(null);
        const notice = ref(null);
        const providerDialogOpen = ref(false);
        const editingProviderId = ref(null);
        const providerPreset = ref('openai');
        const providerName = ref('');
        const providerBaseUrl = ref(PROVIDER_PRESETS.openai.baseUrl);
        const providerVisibility = ref('team');
        const providerError = ref('');
        const keyDialogOpen = ref(false);
        const editingKeyId = ref(null);
        const keyProviderId = ref('');
        const keyLabel = ref('');
        const keySecret = ref('');
        const keyProtocol = ref('openai_responses');
        const keyBaseUrlOverride = ref('');
        const keyIsDefault = ref(false);
        const keyModels = ref([]);
        const keyDefaultModelId = ref(null);
        const keyError = ref('');
        const confirmState = ref(null);
        const confirmLoading = ref(false);
        const hasFeatures = computed(() => Boolean(props.features && props.features.length > 0));
        const canEditProvider = (provider) => props.canManage && provider.editable !== false;
        const routeMap = computed(() => {
            const map = new Map();
            for (const route of routes.value)
                map.set(route.feature, route);
            return map;
        });
        const refresh = async () => {
            loading.value = true;
            try {
                const [nextProviders, nextRoutes] = await Promise.all([
                    props.client.listProviders(),
                    hasFeatures.value ? props.client.listRoutes() : Promise.resolve([]),
                ]);
                providers.value = nextProviders;
                routes.value = nextRoutes;
                emit('updated', nextProviders);
            }
            catch (err) {
                notice.value = { tone: 'err', message: errorMessage(err) };
            }
            finally {
                loading.value = false;
            }
        };
        onMounted(() => {
            void refresh();
        });
        expose({ refresh });
        const openCreateProvider = () => {
            editingProviderId.value = null;
            providerPreset.value = 'openai';
            providerName.value = PROVIDER_PRESETS.openai.label;
            providerBaseUrl.value = PROVIDER_PRESETS.openai.baseUrl;
            providerVisibility.value = 'team';
            providerError.value = '';
            providerDialogOpen.value = true;
        };
        const openEditProvider = (provider) => {
            editingProviderId.value = provider.id;
            providerPreset.value = provider.preset;
            providerName.value = provider.name;
            providerBaseUrl.value = provider.base_url;
            providerVisibility.value = provider.visibility;
            providerError.value = '';
            providerDialogOpen.value = true;
        };
        const onPresetChange = (value) => {
            const next = value;
            const prevPreset = PROVIDER_PRESETS[providerPreset.value];
            providerPreset.value = next;
            const preset = PROVIDER_PRESETS[next];
            if (!editingProviderId.value) {
                providerBaseUrl.value = preset.baseUrl;
                if (!providerName.value.trim() || providerName.value === prevPreset.label) {
                    providerName.value = next === 'custom' ? '' : preset.label;
                }
            }
        };
        const saveProvider = async () => {
            if (!providerName.value.trim()) {
                providerError.value = '请输入供应商名称。';
                return;
            }
            if (!providerBaseUrl.value.trim()) {
                providerError.value = '请输入 Base URL。';
                return;
            }
            saving.value = true;
            providerError.value = '';
            try {
                const basePayload = {
                    name: providerName.value.trim(),
                    preset: providerPreset.value,
                    base_url: providerBaseUrl.value.trim(),
                };
                if (editingProviderId.value) {
                    const updatePayload = props.showVisibility
                        ? { ...basePayload, visibility: providerVisibility.value }
                        : basePayload;
                    await props.client.updateProvider(editingProviderId.value, updatePayload);
                    notice.value = { tone: 'ok', message: '供应商已更新。' };
                }
                else {
                    await props.client.createProvider({
                        ...basePayload,
                        visibility: props.showVisibility ? providerVisibility.value : 'team',
                    });
                    notice.value = { tone: 'ok', message: '供应商已创建。' };
                }
                providerDialogOpen.value = false;
                await refresh();
            }
            catch (err) {
                providerError.value = errorMessage(err);
            }
            finally {
                saving.value = false;
            }
        };
        const openCreateKey = (provider) => {
            const preset = PROVIDER_PRESETS[provider.preset];
            editingKeyId.value = null;
            keyProviderId.value = provider.id;
            keyLabel.value = '';
            keySecret.value = '';
            keyProtocol.value = preset.defaultProtocol;
            keyBaseUrlOverride.value = '';
            keyIsDefault.value = providers.value.every((p) => p.keys.length === 0);
            keyModels.value =
                preset.sampleModels.length > 0
                    ? preset.sampleModels.map((m) => ({
                        id: m.id,
                        label: m.label ?? '',
                        protocol: m.protocol ?? INHERIT_PROTOCOL,
                    }))
                    : [{ id: '', label: '', protocol: INHERIT_PROTOCOL }];
            keyDefaultModelId.value = preset.sampleModels[0]?.id ?? null;
            keyError.value = '';
            keyDialogOpen.value = true;
        };
        const openEditKey = (key) => {
            editingKeyId.value = key.id;
            keyProviderId.value = key.provider_id;
            keyLabel.value = key.label;
            keySecret.value = '';
            keyProtocol.value = key.default_protocol;
            keyBaseUrlOverride.value = key.base_url_override ?? '';
            keyIsDefault.value = key.is_default;
            keyModels.value = key.models.map((m) => ({
                id: m.id,
                label: m.label ?? '',
                protocol: m.protocol ?? INHERIT_PROTOCOL,
            }));
            keyDefaultModelId.value = key.default_model_id ?? key.models[0]?.id ?? null;
            keyError.value = '';
            keyDialogOpen.value = true;
        };
        const addModelDraft = () => {
            keyModels.value.push({ id: '', label: '', protocol: INHERIT_PROTOCOL });
        };
        const removeModelDraft = (index) => {
            const removed = keyModels.value[index];
            keyModels.value.splice(index, 1);
            if (removed && keyDefaultModelId.value === removed.id) {
                keyDefaultModelId.value = keyModels.value[0]?.id.trim() || null;
            }
        };
        const saveKey = async () => {
            if (!keyLabel.value.trim()) {
                keyError.value = '请输入密钥名称。';
                return;
            }
            if (!editingKeyId.value && !keySecret.value.trim()) {
                keyError.value = '请输入 API Key。';
                return;
            }
            const models = [];
            const seen = new Set();
            for (const draft of keyModels.value) {
                const id = draft.id.trim();
                if (!id)
                    continue;
                if (seen.has(id)) {
                    keyError.value = `模型 ID 重复：${id}`;
                    return;
                }
                seen.add(id);
                const entry = { id };
                if (draft.label.trim())
                    entry.label = draft.label.trim();
                if (draft.protocol && draft.protocol !== INHERIT_PROTOCOL) {
                    entry.protocol = draft.protocol;
                }
                models.push(entry);
            }
            if (models.length === 0) {
                keyError.value = '请至少配置一个模型。';
                return;
            }
            const defaultModelId = keyDefaultModelId.value && models.some((m) => m.id === keyDefaultModelId.value)
                ? keyDefaultModelId.value
                : (models[0]?.id ?? null);
            saving.value = true;
            keyError.value = '';
            try {
                const trimmedSecret = keySecret.value.trim();
                const basePayload = {
                    label: keyLabel.value.trim(),
                    default_protocol: keyProtocol.value,
                    base_url_override: keyBaseUrlOverride.value.trim() || null,
                    models,
                    is_default: keyIsDefault.value,
                    default_model_id: defaultModelId,
                };
                if (editingKeyId.value) {
                    await props.client.updateKey(editingKeyId.value, trimmedSecret ? { ...basePayload, api_key: trimmedSecret } : basePayload);
                    notice.value = { tone: 'ok', message: '密钥已更新。' };
                }
                else {
                    await props.client.createKey(keyProviderId.value, {
                        ...basePayload,
                        api_key: trimmedSecret,
                    });
                    notice.value = { tone: 'ok', message: '密钥已添加。' };
                }
                keyDialogOpen.value = false;
                await refresh();
            }
            catch (err) {
                keyError.value = errorMessage(err);
            }
            finally {
                saving.value = false;
            }
        };
        const requestDeleteProvider = (provider) => {
            confirmState.value = {
                kind: 'provider',
                id: provider.id,
                title: '删除供应商',
                message: `确定删除供应商“${provider.name}”及其下全部密钥吗？`,
            };
        };
        const requestDeleteKey = (key) => {
            confirmState.value = {
                kind: 'key',
                id: key.id,
                title: '删除密钥',
                message: `确定删除密钥“${key.label}”吗？`,
            };
        };
        const executeConfirmDelete = async () => {
            const target = confirmState.value;
            if (!target)
                return;
            confirmLoading.value = true;
            try {
                if (target.kind === 'provider') {
                    await props.client.deleteProvider(target.id);
                    notice.value = { tone: 'ok', message: '供应商已删除。' };
                }
                else {
                    await props.client.deleteKey(target.id);
                    notice.value = { tone: 'ok', message: '密钥已删除。' };
                }
                confirmState.value = null;
                await refresh();
            }
            catch (err) {
                notice.value = { tone: 'err', message: errorMessage(err) };
            }
            finally {
                confirmLoading.value = false;
            }
        };
        const handleTestKey = async (key) => {
            testingKeyId.value = key.id;
            try {
                const result = await props.client.testKey(key.id, key.default_model_id ?? key.models[0]?.id);
                const protocolLabel = AI_PROTOCOL_LABELS[result.protocol];
                notice.value = {
                    tone: result.ok ? 'ok' : 'err',
                    title: result.ok ? '连接成功' : '连接失败',
                    message: `${result.model} (${protocolLabel}) · ${result.latencyMs}ms · ${result.message}`,
                };
            }
            catch (err) {
                notice.value = { tone: 'err', title: '连接失败', message: errorMessage(err) };
            }
            finally {
                testingKeyId.value = null;
            }
        };
        const handleRouteChange = async (feature, raw) => {
            routingFeature.value = feature;
            try {
                const parsed = raw ? parseModelChoiceValue(raw) : null;
                await props.client.setRoute(feature, {
                    key_id: parsed?.keyId ?? null,
                    model_id: parsed?.modelId ?? null,
                });
                notice.value = { tone: 'ok', message: '场景路由已保存。' };
                await refresh();
            }
            catch (err) {
                notice.value = { tone: 'err', message: errorMessage(err) };
            }
            finally {
                routingFeature.value = null;
            }
        };
        const renderKeyRow = (provider, key) => {
            const editable = canEditProvider(provider);
            const isTesting = testingKeyId.value === key.id;
            return h('div', { key: key.id, class: 'lk-ai-key', 'data-key-id': key.id }, [
                h('div', { class: 'lk-ai-key__info' }, [
                    h('div', { class: 'lk-ai-key__title-row' }, [
                        h('span', { class: 'lk-ai-key__label' }, key.label),
                        key.is_default ? h(LkBadge, { tone: 'brand' }, () => '默认') : null,
                        h(LkBadge, { tone: 'neutral' }, () => AI_PROTOCOL_LABELS[key.default_protocol]),
                        h('span', { class: 'lk-ai-key__hint' }, key.api_key_hint),
                    ]),
                    h('div', { class: 'lk-ai-key__meta' }, [
                        h('span', `${key.models.length} 个模型`),
                        key.default_model_id ? h('span', `默认模型：${key.default_model_id}`) : null,
                        key.base_url_override ? h('span', { class: 'lk-ai-mono' }, key.base_url_override) : null,
                    ]),
                ]),
                props.canManage
                    ? h('div', { class: 'lk-ai-key__actions' }, [
                        h(LkButton, {
                            size: 'sm',
                            variant: 'secondary',
                            loading: isTesting,
                            'data-action': 'test-key',
                            onClick: () => void handleTestKey(key),
                        }, () => '测试连接'),
                        editable
                            ? h(LkButton, {
                                size: 'sm',
                                variant: 'ghost',
                                'data-action': 'edit-key',
                                onClick: () => openEditKey(key),
                            }, () => '编辑')
                            : null,
                        editable
                            ? h(LkButton, {
                                size: 'sm',
                                variant: 'danger-ghost',
                                'data-action': 'delete-key',
                                onClick: () => requestDeleteKey(key),
                            }, () => '删除')
                            : null,
                    ])
                    : null,
            ]);
        };
        const renderProviderCard = (provider) => {
            const editable = canEditProvider(provider);
            return h('section', { key: provider.id, class: 'lk-ai-card', 'data-provider-id': provider.id }, [
                h('header', { class: 'lk-ai-card__header' }, [
                    h('div', { class: 'lk-ai-card__heading' }, [
                        h('div', { class: 'lk-ai-card__title-row' }, [
                            h('h3', { class: 'lk-ai-card__title' }, provider.name),
                            h(LkBadge, { tone: 'outline' }, () => PROVIDER_PRESETS[provider.preset]?.label ?? provider.preset),
                            props.showVisibility
                                ? h(LkBadge, { tone: 'neutral' }, () => (provider.visibility === 'team' ? '团队共享' : '仅自己'))
                                : null,
                        ]),
                        h('p', { class: 'lk-ai-card__url lk-ai-mono' }, provider.base_url),
                    ]),
                    editable
                        ? h('div', { class: 'lk-ai-card__actions' }, [
                            h(LkButton, {
                                size: 'sm',
                                variant: 'secondary',
                                'data-action': 'add-key',
                                onClick: () => openCreateKey(provider),
                            }, () => '添加密钥'),
                            h(LkButton, {
                                size: 'sm',
                                variant: 'ghost',
                                'data-action': 'edit-provider',
                                onClick: () => openEditProvider(provider),
                            }, () => '编辑'),
                            h(LkButton, {
                                size: 'sm',
                                variant: 'danger-ghost',
                                'data-action': 'delete-provider',
                                onClick: () => requestDeleteProvider(provider),
                            }, () => '删除'),
                        ])
                        : null,
                ]),
                provider.keys.length > 0
                    ? h('div', { class: 'lk-ai-card__keys' }, provider.keys.map((key) => renderKeyRow(provider, key)))
                    : h('div', { class: 'lk-ai-card__empty' }, '尚未配置密钥'),
            ]);
        };
        const renderRoutesSection = () => {
            if (!hasFeatures.value)
                return null;
            return h('section', { class: 'lk-ai-card lk-ai-routes', 'data-section': 'routes' }, [
                h('header', { class: 'lk-ai-card__header' }, [
                    h('div', { class: 'lk-ai-card__heading' }, [
                        h('h3', { class: 'lk-ai-card__title' }, '场景模型路由'),
                        h('p', { class: 'lk-ai-card__desc' }, '为不同业务场景指定默认调用的模型与密钥。'),
                    ]),
                ]),
                h('div', { class: 'lk-ai-routes__list' }, (props.features ?? []).map((feat) => {
                    const route = routeMap.value.get(feat.feature);
                    const value = route?.key_id && route?.model_id
                        ? formatModelChoiceValue(route.key_id, route.model_id)
                        : null;
                    return h('div', { key: feat.feature, class: 'lk-ai-routes__row', 'data-feature': feat.feature }, [
                        h('div', { class: 'lk-ai-routes__meta' }, [
                            h('div', { class: 'lk-ai-routes__label' }, feat.label),
                            feat.description ? h('div', { class: 'lk-ai-routes__desc' }, feat.description) : null,
                        ]),
                        h('div', { class: 'lk-ai-routes__control' }, [
                            h(LkAiModelSelect, {
                                modelValue: value,
                                providers: providers.value,
                                allowDefault: true,
                                disabled: !props.canManage || routingFeature.value === feat.feature,
                                teleportTo: props.teleportTo,
                                onChange: (nextVal) => void handleRouteChange(feat.feature, nextVal),
                            }),
                        ]),
                    ]);
                })),
            ]);
        };
        const renderProviderDialog = () => h(LkDialog, {
            open: providerDialogOpen.value,
            title: editingProviderId.value ? '编辑供应商' : '新增供应商',
            width: '480px',
            busy: saving.value,
            teleportTo: props.teleportTo,
            'onUpdate:open': (open) => { providerDialogOpen.value = open; },
        }, {
            default: () => h('div', { class: 'lk-ai-form' }, [
                providerError.value ? h(LkNotice, { tone: 'err' }, () => providerError.value) : null,
                h('label', { class: 'lk-ai-field' }, [
                    h('span', { class: 'lk-ai-field__label' }, '供应商预设'),
                    h(LkSelect, {
                        modelValue: providerPreset.value,
                        options: presetOptions,
                        block: true,
                        teleportTo: props.teleportTo,
                        'onUpdate:modelValue': onPresetChange,
                    }),
                ]),
                h('label', { class: 'lk-ai-field' }, [
                    h('span', { class: 'lk-ai-field__label' }, '显示名称'),
                    h(LkInput, {
                        modelValue: providerName.value,
                        placeholder: '例如 OpenAI',
                        'onUpdate:modelValue': (v) => { providerName.value = v; },
                    }),
                ]),
                h('label', { class: 'lk-ai-field' }, [
                    h('span', { class: 'lk-ai-field__label' }, 'Base URL'),
                    h(LkInput, {
                        modelValue: providerBaseUrl.value,
                        placeholder: 'https://api.openai.com',
                        'onUpdate:modelValue': (v) => { providerBaseUrl.value = v; },
                    }),
                ]),
                props.showVisibility
                    ? h('div', { class: 'lk-ai-field' }, [
                        h('span', { class: 'lk-ai-field__label' }, '可见范围'),
                        h(LkSegmented, {
                            modelValue: providerVisibility.value,
                            options: visibilityOptions,
                            ariaLabel: '可见范围',
                            'onUpdate:modelValue': (v) => {
                                if (v === 'team' || v === 'private')
                                    providerVisibility.value = v;
                            },
                        }),
                    ])
                    : null,
            ]),
            footer: () => [
                h(LkButton, {
                    variant: 'secondary',
                    disabled: saving.value,
                    onClick: () => { providerDialogOpen.value = false; },
                }, () => '取消'),
                h(LkButton, { variant: 'primary', loading: saving.value, onClick: () => void saveProvider() }, () => '保存'),
            ],
        });
        const renderKeyDialog = () => {
            const defaultModelOptions = keyModels.value
                .map((m) => m.id.trim())
                .filter(Boolean)
                .map((id) => ({ value: id, label: id }));
            return h(LkDialog, {
                open: keyDialogOpen.value,
                title: editingKeyId.value ? '编辑密钥' : '添加密钥',
                width: '600px',
                busy: saving.value,
                teleportTo: props.teleportTo,
                'onUpdate:open': (open) => { keyDialogOpen.value = open; },
            }, {
                default: () => h('div', { class: 'lk-ai-form' }, [
                    keyError.value ? h(LkNotice, { tone: 'err' }, () => keyError.value) : null,
                    h('label', { class: 'lk-ai-field' }, [
                        h('span', { class: 'lk-ai-field__label' }, '密钥名称'),
                        h(LkInput, {
                            modelValue: keyLabel.value,
                            placeholder: '例如 生产主密钥',
                            'onUpdate:modelValue': (v) => { keyLabel.value = v; },
                        }),
                    ]),
                    h('label', { class: 'lk-ai-field' }, [
                        h('span', { class: 'lk-ai-field__label' }, 'API Key'),
                        h(LkInput, {
                            type: 'password',
                            modelValue: keySecret.value,
                            placeholder: editingKeyId.value ? '留空则保留现有密钥' : '请输入 API Key',
                            'onUpdate:modelValue': (v) => { keySecret.value = v; },
                        }),
                    ]),
                    h('div', { class: 'lk-ai-form__row' }, [
                        h('label', { class: 'lk-ai-field' }, [
                            h('span', { class: 'lk-ai-field__label' }, '默认协议'),
                            h(LkSelect, {
                                modelValue: keyProtocol.value,
                                options: protocolOptions,
                                block: true,
                                teleportTo: props.teleportTo,
                                'onUpdate:modelValue': (v) => { keyProtocol.value = v; },
                            }),
                        ]),
                        h('label', { class: 'lk-ai-field' }, [
                            h('span', { class: 'lk-ai-field__label' }, '默认模型'),
                            h(LkSelect, {
                                modelValue: keyDefaultModelId.value,
                                options: defaultModelOptions,
                                placeholder: '请先填写模型 ID',
                                block: true,
                                disabled: defaultModelOptions.length === 0,
                                teleportTo: props.teleportTo,
                                'onUpdate:modelValue': (v) => { keyDefaultModelId.value = v; },
                            }),
                        ]),
                    ]),
                    h('label', { class: 'lk-ai-field' }, [
                        h('span', { class: 'lk-ai-field__label' }, 'Base URL 覆盖（可选）'),
                        h(LkInput, {
                            modelValue: keyBaseUrlOverride.value,
                            placeholder: '留空使用供应商默认地址',
                            'onUpdate:modelValue': (v) => { keyBaseUrlOverride.value = v; },
                        }),
                    ]),
                    h('div', { class: 'lk-ai-switch-row' }, [
                        h('span', { class: 'lk-ai-field__label' }, '设为全局默认密钥'),
                        h(LkSwitch, {
                            modelValue: keyIsDefault.value,
                            label: '设为全局默认密钥',
                            'onUpdate:modelValue': (v) => { keyIsDefault.value = v; },
                        }),
                    ]),
                    h('div', { class: 'lk-ai-models' }, [
                        h('div', { class: 'lk-ai-models__header' }, [
                            h('span', { class: 'lk-ai-field__label' }, '模型列表与协议覆盖'),
                            h(LkButton, { size: 'sm', variant: 'secondary', onClick: addModelDraft }, () => '添加模型'),
                        ]),
                        ...keyModels.value.map((draft, idx) => h('div', { key: `model-${idx}`, class: 'lk-ai-models__row' }, [
                            h(LkInput, {
                                modelValue: draft.id,
                                placeholder: '模型 ID',
                                'onUpdate:modelValue': (v) => { draft.id = v; },
                            }),
                            h(LkInput, {
                                modelValue: draft.label,
                                placeholder: '显示名（可选）',
                                'onUpdate:modelValue': (v) => { draft.label = v; },
                            }),
                            h(LkSelect, {
                                modelValue: draft.protocol,
                                options: modelProtocolOptions,
                                size: 'sm',
                                block: true,
                                teleportTo: props.teleportTo,
                                'onUpdate:modelValue': (v) => { draft.protocol = v; },
                            }),
                            h(LkButton, {
                                size: 'sm',
                                variant: 'danger-ghost',
                                'aria-label': `移除模型 ${draft.id || idx + 1}`,
                                onClick: () => removeModelDraft(idx),
                            }, () => '移除'),
                        ])),
                    ]),
                ]),
                footer: () => [
                    h(LkButton, {
                        variant: 'secondary',
                        disabled: saving.value,
                        onClick: () => { keyDialogOpen.value = false; },
                    }, () => '取消'),
                    h(LkButton, { variant: 'primary', loading: saving.value, onClick: () => void saveKey() }, () => '保存'),
                ],
            });
        };
        return () => h('div', { class: 'lk-ai-manager' }, [
            h('div', { class: 'lk-ai-manager__toolbar' }, [
                h('div', { class: 'lk-ai-manager__heading' }, [
                    h('h2', { class: 'lk-ai-manager__title' }, 'AI 供应商与模型'),
                    h('p', { class: 'lk-ai-manager__subtitle' }, '集中管理多协议模型接口、加密密钥与场景路由。'),
                ]),
                h('div', { class: 'lk-ai-manager__toolbar-actions' }, [
                    h(LkButton, { size: 'sm', variant: 'secondary', loading: loading.value, onClick: () => void refresh() }, () => '刷新'),
                    props.canManage
                        ? h(LkButton, {
                            size: 'sm',
                            variant: 'primary',
                            'data-action': 'add-provider',
                            onClick: openCreateProvider,
                        }, () => '新增供应商')
                        : null,
                ]),
            ]),
            notice.value
                ? h(LkNotice, { tone: notice.value.tone, title: notice.value.title }, () => notice.value.message)
                : null,
            providers.value.length > 0
                ? h('div', { class: 'lk-ai-manager__list' }, providers.value.map(renderProviderCard))
                : h(LkEmpty, {
                    title: '暂无 AI 供应商',
                    description: props.canManage ? '点击右上角“新增供应商”开始配置。' : '请联系管理员配置模型供应商。',
                    dashed: true,
                }, props.canManage
                    ? {
                        action: () => h(LkButton, { variant: 'primary', onClick: openCreateProvider }, () => '新增供应商'),
                    }
                    : undefined),
            renderRoutesSection(),
            renderProviderDialog(),
            renderKeyDialog(),
            h(LkConfirmDialog, {
                open: confirmState.value !== null,
                title: confirmState.value?.title ?? '确认删除',
                message: confirmState.value?.message,
                confirmText: '确认删除',
                danger: true,
                loading: confirmLoading.value,
                teleportTo: props.teleportTo,
                'onUpdate:open': (open) => { if (!open)
                    confirmState.value = null; },
                onConfirm: () => void executeConfirmDelete(),
                onCancel: () => { confirmState.value = null; },
            }),
        ]);
    },
});
