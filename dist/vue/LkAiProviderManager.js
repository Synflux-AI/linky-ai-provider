import { computed, defineComponent, h, onMounted, ref } from 'vue';
import { LkBadge, LkButton, LkConfirmDialog, LkDialog, LkEmpty, LkInput, LkNotice, LkSegmented, LkSelect, LkSwitch, } from '@linky/ui/vue';
import { AI_PROTOCOL_LABELS, AI_PROTOCOL_SHORT_LABELS, AI_PROTOCOLS, formatModelChoiceValue, inferProtocolForModel, parseModelChoiceValue, PROVIDER_PRESET_IDS, PROVIDER_PRESETS, } from '../core/index.js';
import { LkAiModelSelect } from './LkAiModelSelect.js';
const PRESET_CHIP_LABELS = {
    linkyrouter: 'LinkyRouter',
    openai: 'OpenAI',
    anthropic: 'Anthropic',
    gemini: 'Google Gemini',
    custom: '自定义',
};
const protocolOptions = AI_PROTOCOLS.map((id) => ({
    value: id,
    label: AI_PROTOCOL_LABELS[id],
}));
const shortProtocolOptions = AI_PROTOCOLS.map((id) => ({
    value: id,
    label: AI_PROTOCOL_SHORT_LABELS[id],
}));
const visibilityOptions = [
    { value: 'team', label: '团队共享' },
    { value: 'private', label: '仅自己' },
];
function errorMessage(err) {
    return err instanceof Error && err.message ? err.message : '操作失败，请稍后重试。';
}
function renderChevronIcon() {
    return h('svg', {
        class: 'lk-ai-advanced__chevron',
        width: 14,
        height: 14,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
    }, [
        h('path', {
            d: 'M6 4l4 4-4 4',
            stroke: 'currentColor',
            'stroke-width': 1.5,
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
        }),
    ]);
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
        const discovering = ref(false);
        const dialogTesting = ref(false);
        const testingKeySeqs = ref({});
        const routingFeature = ref(null);
        const notice = ref(null);
        let formSessionSeq = 0;
        let discoverSeq = 0;
        let dialogTestSeq = 0;
        let keyTestSeqCounter = 0;
        const keyTestSeqByKey = new Map();
        const selectedTestModelByKey = ref({});
        const keyTestResults = ref({});
        // Edit-provider dialog (lightweight)
        const editProviderDialogOpen = ref(false);
        const editingProviderId = ref(null);
        const providerPreset = ref('linkyrouter');
        const providerName = ref('');
        const providerBaseUrl = ref(PROVIDER_PRESETS.linkyrouter.baseUrl);
        const providerVisibility = ref('team');
        const providerError = ref('');
        // Unified 1-step create-provider / create-key / edit-key dialog
        const formDialogOpen = ref(false);
        const formMode = ref('create-provider');
        const formProviderId = ref('');
        const editingKeyId = ref(null);
        const keyLabel = ref('');
        const keySecret = ref('');
        const keyProtocol = ref(PROVIDER_PRESETS.linkyrouter.defaultProtocol);
        const keyBaseUrlOverride = ref('');
        const keyIsDefault = ref(false);
        const keyModels = ref([]);
        const keyDefaultModelId = ref(null);
        const quickModelInput = ref('');
        const discoveredModels = ref([]);
        const pickerOpen = ref(false);
        const pickerSearch = ref('');
        const dialogTestResult = ref(null);
        const formError = ref('');
        const confirmState = ref(null);
        const confirmLoading = ref(false);
        const hasFeatures = computed(() => Boolean(props.features && props.features.length > 0));
        const hasAnyModels = computed(() => providers.value.some((p) => p.keys.some((k) => k.models.length > 0)));
        const canEditProvider = (provider) => props.canManage && provider.editable !== false;
        const routeMap = computed(() => {
            const map = new Map();
            for (const route of routes.value)
                map.set(route.feature, route);
            return map;
        });
        const filteredDiscoveredModels = computed(() => {
            const q = pickerSearch.value.trim().toLowerCase();
            if (!q)
                return discoveredModels.value;
            return discoveredModels.value.filter((m) => m.id.toLowerCase().includes(q) || (m.label?.toLowerCase().includes(q) ?? false));
        });
        const selectedModelIdSet = computed(() => new Set(keyModels.value.map((m) => m.id)));
        const selectedDiscoveredCount = computed(() => {
            let count = 0;
            const selected = selectedModelIdSet.value;
            for (const model of discoveredModels.value) {
                if (selected.has(model.id))
                    count += 1;
            }
            return count;
        });
        const getActiveTestModelId = (key) => {
            const selected = selectedTestModelByKey.value[key.id];
            if (selected && key.models.some((m) => m.id === selected))
                return selected;
            return key.default_model_id ?? key.models[0]?.id;
        };
        const getEffectiveBaseUrl = () => {
            if (formMode.value === 'create-provider')
                return providerBaseUrl.value.trim();
            const override = keyBaseUrlOverride.value.trim();
            if (override)
                return override;
            const parent = providers.value.find((p) => p.id === formProviderId.value);
            return parent?.base_url ?? '';
        };
        const invalidateFormSession = () => {
            formSessionSeq += 1;
            discovering.value = false;
            dialogTesting.value = false;
        };
        const closeFormDialog = () => {
            invalidateFormSession();
            formDialogOpen.value = false;
        };
        const invalidateKeyTests = (keyIds, clearSelection) => {
            if (keyIds.length === 0)
                return;
            const nextResults = { ...keyTestResults.value };
            const nextTesting = { ...testingKeySeqs.value };
            const nextSelected = clearSelection ? { ...selectedTestModelByKey.value } : null;
            for (const id of keyIds) {
                keyTestSeqByKey.set(id, ++keyTestSeqCounter);
                delete nextResults[id];
                delete nextTesting[id];
                if (nextSelected)
                    delete nextSelected[id];
            }
            keyTestResults.value = nextResults;
            testingKeySeqs.value = nextTesting;
            if (nextSelected)
                selectedTestModelByKey.value = nextSelected;
        };
        const resetFormTransientState = () => {
            invalidateFormSession();
            quickModelInput.value = '';
            discoveredModels.value = [];
            pickerOpen.value = false;
            pickerSearch.value = '';
            dialogTestResult.value = null;
            formError.value = '';
        };
        const refresh = async () => {
            loading.value = true;
            try {
                const [nextProviders, nextRoutes] = await Promise.all([
                    props.client.listProviders(),
                    hasFeatures.value ? props.client.listRoutes() : Promise.resolve([]),
                ]);
                providers.value = nextProviders;
                routes.value = nextRoutes;
                const liveKeyIds = new Set(nextProviders.flatMap((p) => p.keys.map((k) => k.id)));
                const staleIds = new Set();
                for (const id of Object.keys(keyTestResults.value)) {
                    if (!liveKeyIds.has(id))
                        staleIds.add(id);
                }
                for (const id of Object.keys(selectedTestModelByKey.value)) {
                    if (!liveKeyIds.has(id))
                        staleIds.add(id);
                }
                for (const id of Object.keys(testingKeySeqs.value)) {
                    if (!liveKeyIds.has(id))
                        staleIds.add(id);
                }
                if (staleIds.size > 0)
                    invalidateKeyTests([...staleIds], true);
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
        const selectPreset = (presetId, mode) => {
            const preset = PROVIDER_PRESETS[presetId];
            const prevPreset = PROVIDER_PRESETS[providerPreset.value];
            providerPreset.value = presetId;
            if (mode === 'create-provider') {
                invalidateFormSession();
                providerBaseUrl.value = preset.baseUrl;
                providerName.value = presetId === 'custom' ? '' : preset.label;
                keyProtocol.value = preset.defaultProtocol;
                discoveredModels.value = [];
                pickerOpen.value = false;
                pickerSearch.value = '';
                dialogTestResult.value = null;
                formError.value = '';
            }
            else {
                if (!providerName.value.trim() || providerName.value === prevPreset.label) {
                    providerName.value = presetId === 'custom' ? '' : preset.label;
                }
                providerError.value = '';
            }
        };
        const openCreateProvider = () => {
            const preset = PROVIDER_PRESETS.linkyrouter;
            formMode.value = 'create-provider';
            formProviderId.value = '';
            editingKeyId.value = null;
            providerPreset.value = 'linkyrouter';
            providerName.value = preset.label;
            providerBaseUrl.value = preset.baseUrl;
            providerVisibility.value = 'team';
            keyLabel.value = '';
            keySecret.value = '';
            keyProtocol.value = preset.defaultProtocol;
            keyBaseUrlOverride.value = '';
            keyIsDefault.value = providers.value.every((p) => p.keys.length === 0);
            keyModels.value = [];
            keyDefaultModelId.value = null;
            resetFormTransientState();
            formDialogOpen.value = true;
        };
        const openEditProvider = (provider) => {
            editingProviderId.value = provider.id;
            providerPreset.value = provider.preset;
            providerName.value = provider.name;
            providerBaseUrl.value = provider.base_url;
            providerVisibility.value = provider.visibility;
            providerError.value = '';
            editProviderDialogOpen.value = true;
        };
        const saveEditProvider = async () => {
            if (!editingProviderId.value)
                return;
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
                const updatePayload = props.showVisibility
                    ? { ...basePayload, visibility: providerVisibility.value }
                    : basePayload;
                await props.client.updateProvider(editingProviderId.value, updatePayload);
                notice.value = { tone: 'ok', message: '供应商已更新。' };
                editProviderDialogOpen.value = false;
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
            formMode.value = 'create-key';
            formProviderId.value = provider.id;
            editingKeyId.value = null;
            keyLabel.value = '';
            keySecret.value = '';
            keyProtocol.value = preset.defaultProtocol;
            keyBaseUrlOverride.value = '';
            keyIsDefault.value = providers.value.every((p) => p.keys.length === 0);
            keyModels.value = [];
            keyDefaultModelId.value = null;
            resetFormTransientState();
            formDialogOpen.value = true;
        };
        const openEditKey = (key) => {
            formMode.value = 'edit-key';
            formProviderId.value = key.provider_id;
            editingKeyId.value = key.id;
            keyLabel.value = key.label;
            keySecret.value = '';
            keyProtocol.value = key.default_protocol;
            keyBaseUrlOverride.value = key.base_url_override ?? '';
            keyIsDefault.value = key.is_default;
            keyModels.value = key.models.map((m) => ({
                id: m.id,
                label: m.label ?? '',
                protocol: m.protocol ?? key.default_protocol,
            }));
            keyDefaultModelId.value = key.default_model_id ?? key.models[0]?.id ?? null;
            resetFormTransientState();
            formDialogOpen.value = true;
        };
        const addQuickModel = () => {
            const id = quickModelInput.value.trim();
            if (!id)
                return;
            if (keyModels.value.some((m) => m.id === id)) {
                formError.value = `模型 ID 重复：${id}`;
                return;
            }
            keyModels.value.push({
                id,
                label: '',
                protocol: inferProtocolForModel(id, keyProtocol.value),
            });
            if (!keyDefaultModelId.value)
                keyDefaultModelId.value = id;
            quickModelInput.value = '';
            formError.value = '';
        };
        const onQuickModelKeydown = (e) => {
            if (e.isComposing || e.keyCode === 229)
                return;
            if (e.key === 'Enter') {
                e.preventDefault();
                addQuickModel();
            }
        };
        const removeModelDraft = (index) => {
            const removed = keyModels.value[index];
            keyModels.value.splice(index, 1);
            if (removed && keyDefaultModelId.value === removed.id) {
                keyDefaultModelId.value = keyModels.value[0]?.id ?? null;
            }
        };
        const toggleDiscoveredModel = (model) => {
            const existingIdx = keyModels.value.findIndex((m) => m.id === model.id);
            if (existingIdx !== -1) {
                removeModelDraft(existingIdx);
                return;
            }
            keyModels.value.push({
                id: model.id,
                label: model.label ?? '',
                protocol: model.protocol ?? inferProtocolForModel(model.id, keyProtocol.value),
            });
            if (!keyDefaultModelId.value)
                keyDefaultModelId.value = model.id;
            formError.value = '';
        };
        const handleDiscoverModels = async () => {
            const effectiveBaseUrl = getEffectiveBaseUrl();
            const trimmedSecret = keySecret.value.trim();
            const isEditKey = formMode.value === 'edit-key' && Boolean(editingKeyId.value);
            if (!isEditKey) {
                if (!effectiveBaseUrl) {
                    formError.value = '请先填写 Base URL。';
                    return;
                }
                if (!trimmedSecret) {
                    formError.value = '请先输入 API Key。';
                    return;
                }
            }
            const session = formSessionSeq;
            const reqSeq = ++discoverSeq;
            discovering.value = true;
            formError.value = '';
            try {
                const res = await props.client.discoverModels(isEditKey
                    ? {
                        key_id: editingKeyId.value,
                        ...(trimmedSecret ? { api_key: trimmedSecret } : {}),
                        ...(effectiveBaseUrl ? { base_url: effectiveBaseUrl } : {}),
                        protocol: keyProtocol.value,
                    }
                    : {
                        api_key: trimmedSecret,
                        base_url: effectiveBaseUrl,
                        protocol: keyProtocol.value,
                    });
                if (session !== formSessionSeq || reqSeq !== discoverSeq || !formDialogOpen.value)
                    return;
                discoveredModels.value = res.models;
                pickerOpen.value = true;
                pickerSearch.value = '';
            }
            catch (err) {
                if (session !== formSessionSeq || reqSeq !== discoverSeq || !formDialogOpen.value)
                    return;
                formError.value = errorMessage(err);
            }
            finally {
                if (session === formSessionSeq && reqSeq === discoverSeq) {
                    discovering.value = false;
                }
            }
        };
        const handleDialogTestConnection = async () => {
            const targetDraft = keyModels.value.find((m) => m.id === keyDefaultModelId.value) ?? keyModels.value[0];
            if (!targetDraft) {
                formError.value = '请先添加至少一个模型后再测试连接。';
                return;
            }
            const effectiveBaseUrl = getEffectiveBaseUrl();
            const trimmedSecret = keySecret.value.trim();
            const isEditKey = formMode.value === 'edit-key' && Boolean(editingKeyId.value);
            if (!isEditKey) {
                if (!effectiveBaseUrl) {
                    formError.value = '请先填写 Base URL。';
                    return;
                }
                if (!trimmedSecret) {
                    formError.value = '请先输入 API Key。';
                    return;
                }
            }
            const targetProtocol = targetDraft.protocol || keyProtocol.value;
            const session = formSessionSeq;
            const reqSeq = ++dialogTestSeq;
            dialogTesting.value = true;
            formError.value = '';
            try {
                const result = await props.client.testConnection(isEditKey
                    ? {
                        key_id: editingKeyId.value,
                        ...(trimmedSecret ? { api_key: trimmedSecret } : {}),
                        ...(effectiveBaseUrl ? { base_url: effectiveBaseUrl } : {}),
                        protocol: targetProtocol,
                        model: targetDraft.id,
                    }
                    : {
                        api_key: trimmedSecret,
                        base_url: effectiveBaseUrl,
                        protocol: targetProtocol,
                        model: targetDraft.id,
                    });
                if (session !== formSessionSeq || reqSeq !== dialogTestSeq || !formDialogOpen.value)
                    return;
                dialogTestResult.value = result;
            }
            catch (err) {
                if (session !== formSessionSeq || reqSeq !== dialogTestSeq || !formDialogOpen.value)
                    return;
                dialogTestResult.value = {
                    ok: false,
                    model: targetDraft.id,
                    protocol: targetProtocol,
                    latencyMs: 0,
                    message: errorMessage(err),
                };
            }
            finally {
                if (session === formSessionSeq && reqSeq === dialogTestSeq) {
                    dialogTesting.value = false;
                }
            }
        };
        const saveFormDialog = async () => {
            const isCreateProvider = formMode.value === 'create-provider';
            const isEditKey = formMode.value === 'edit-key';
            if (isCreateProvider) {
                if (!providerBaseUrl.value.trim()) {
                    formError.value = '请输入 Base URL。';
                    return;
                }
                if (!providerName.value.trim()) {
                    formError.value = '请输入供应商名称。';
                    return;
                }
            }
            const trimmedSecret = keySecret.value.trim();
            if (!isEditKey && !trimmedSecret) {
                formError.value = '请输入 API Key。';
                return;
            }
            const models = [];
            const seen = new Set();
            for (const draft of keyModels.value) {
                const id = draft.id.trim();
                if (!id)
                    continue;
                if (seen.has(id)) {
                    formError.value = `模型 ID 重复：${id}`;
                    return;
                }
                seen.add(id);
                const entry = { id };
                if (draft.label.trim())
                    entry.label = draft.label.trim();
                if (draft.protocol && draft.protocol !== keyProtocol.value) {
                    entry.protocol = draft.protocol;
                }
                models.push(entry);
            }
            if (models.length === 0) {
                formError.value = '请至少添加一个模型。';
                return;
            }
            const defaultModelId = keyDefaultModelId.value && models.some((m) => m.id === keyDefaultModelId.value)
                ? keyDefaultModelId.value
                : (models[0]?.id ?? null);
            const trimmedLabel = keyLabel.value.trim();
            saving.value = true;
            formError.value = '';
            try {
                if (isCreateProvider) {
                    await props.client.createProvider({
                        name: providerName.value.trim(),
                        preset: providerPreset.value,
                        base_url: providerBaseUrl.value.trim(),
                        visibility: props.showVisibility ? providerVisibility.value : 'team',
                        initial_key: {
                            ...(trimmedLabel ? { label: trimmedLabel } : {}),
                            api_key: trimmedSecret,
                            default_protocol: keyProtocol.value,
                            models,
                            is_default: keyIsDefault.value,
                            default_model_id: defaultModelId,
                        },
                    });
                    notice.value = { tone: 'ok', message: '供应商与密钥已创建。' };
                }
                else if (isEditKey && editingKeyId.value) {
                    const payload = {
                        ...(trimmedLabel ? { label: trimmedLabel } : {}),
                        ...(trimmedSecret ? { api_key: trimmedSecret } : {}),
                        default_protocol: keyProtocol.value,
                        base_url_override: keyBaseUrlOverride.value.trim() || null,
                        models,
                        is_default: keyIsDefault.value,
                        default_model_id: defaultModelId,
                    };
                    await props.client.updateKey(editingKeyId.value, payload);
                    invalidateKeyTests([editingKeyId.value], false);
                    notice.value = { tone: 'ok', message: '密钥已更新。' };
                }
                else {
                    await props.client.createKey(formProviderId.value, {
                        ...(trimmedLabel ? { label: trimmedLabel } : {}),
                        api_key: trimmedSecret,
                        default_protocol: keyProtocol.value,
                        base_url_override: keyBaseUrlOverride.value.trim() || null,
                        models,
                        is_default: keyIsDefault.value,
                        default_model_id: defaultModelId,
                    });
                    notice.value = { tone: 'ok', message: '密钥已添加。' };
                }
                closeFormDialog();
                await refresh();
            }
            catch (err) {
                formError.value = errorMessage(err);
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
                    const childKeyIds = providers.value.find((p) => p.id === target.id)?.keys.map((k) => k.id) ?? [];
                    await props.client.deleteProvider(target.id);
                    invalidateKeyTests(childKeyIds, true);
                    notice.value = { tone: 'ok', message: '供应商已删除。' };
                }
                else {
                    await props.client.deleteKey(target.id);
                    invalidateKeyTests([target.id], true);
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
            const targetModelId = getActiveTestModelId(key);
            const reqSeq = ++keyTestSeqCounter;
            keyTestSeqByKey.set(key.id, reqSeq);
            testingKeySeqs.value = { ...testingKeySeqs.value, [key.id]: reqSeq };
            try {
                const result = await props.client.testKey(key.id, targetModelId);
                const keyStillExists = providers.value.some((p) => p.keys.some((k) => k.id === key.id));
                if (keyTestSeqByKey.get(key.id) !== reqSeq || !keyStillExists)
                    return;
                keyTestResults.value = { ...keyTestResults.value, [key.id]: result };
            }
            catch (err) {
                const keyStillExists = providers.value.some((p) => p.keys.some((k) => k.id === key.id));
                if (keyTestSeqByKey.get(key.id) !== reqSeq || !keyStillExists)
                    return;
                const targetEntry = key.models.find((m) => m.id === targetModelId);
                keyTestResults.value = {
                    ...keyTestResults.value,
                    [key.id]: {
                        ok: false,
                        model: targetModelId ?? '',
                        protocol: targetEntry?.protocol ?? key.default_protocol,
                        latencyMs: 0,
                        message: errorMessage(err),
                    },
                };
            }
            finally {
                if (testingKeySeqs.value[key.id] === reqSeq) {
                    const nextTesting = { ...testingKeySeqs.value };
                    delete nextTesting[key.id];
                    testingKeySeqs.value = nextTesting;
                }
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
        const renderPresetBar = (mode) => h('div', { class: 'lk-ai-preset-bar', role: 'group', 'aria-label': '供应商预设' }, PROVIDER_PRESET_IDS.map((id) => {
            const active = providerPreset.value === id;
            return h('button', {
                key: id,
                type: 'button',
                class: ['lk-ai-preset-chip', active && 'lk-ai-preset-chip--active'],
                'data-preset': id,
                'aria-pressed': active ? 'true' : 'false',
                onClick: () => selectPreset(id, mode),
            }, PRESET_CHIP_LABELS[id]);
        }));
        const renderTestNotice = (result, dataAttr) => {
            const protocolLabel = AI_PROTOCOL_SHORT_LABELS[result.protocol] ?? result.protocol;
            const summary = result.model
                ? `${result.model} (${protocolLabel}) · ${result.latencyMs}ms · ${result.message}`
                : `${result.latencyMs}ms · ${result.message}`;
            return h('div', dataAttr, [
                h(LkNotice, {
                    tone: result.ok ? 'ok' : 'err',
                    title: result.ok ? '连接成功' : '连接失败',
                }, () => summary),
            ]);
        };
        const renderKeyRow = (provider, key) => {
            const editable = canEditProvider(provider);
            const isTesting = testingKeySeqs.value[key.id] !== undefined;
            const activeTestModel = getActiveTestModelId(key);
            const defaultModelId = key.default_model_id ?? key.models[0]?.id ?? null;
            const testResult = keyTestResults.value[key.id];
            return h('div', { key: key.id, class: 'lk-ai-key', 'data-key-id': key.id }, [
                h('div', { class: 'lk-ai-key__main' }, [
                    h('div', { class: 'lk-ai-key__info' }, [
                        h('div', { class: 'lk-ai-key__title-row' }, [
                            h('span', { class: 'lk-ai-key__label' }, key.label),
                            key.is_default ? h(LkBadge, { tone: 'brand' }, () => '默认') : null,
                            h(LkBadge, { tone: 'neutral' }, () => AI_PROTOCOL_SHORT_LABELS[key.default_protocol]),
                            h('span', { class: 'lk-ai-key__hint' }, key.api_key_hint),
                            key.base_url_override
                                ? h('span', { class: 'lk-ai-key__override lk-ai-mono' }, key.base_url_override)
                                : null,
                        ]),
                        key.models.length > 0
                            ? h('div', { class: 'lk-ai-key__models', role: 'group', 'aria-label': `${key.label} 模型列表` }, key.models.map((model) => {
                                const isSelected = activeTestModel === model.id;
                                const isDefaultModel = model.id === defaultModelId;
                                const protoOverride = model.protocol && model.protocol !== key.default_protocol
                                    ? AI_PROTOCOL_SHORT_LABELS[model.protocol]
                                    : null;
                                return h('button', {
                                    key: model.id,
                                    type: 'button',
                                    class: ['lk-ai-model-chip', isSelected && 'lk-ai-model-chip--selected'],
                                    'data-model-chip': model.id,
                                    'aria-pressed': isSelected ? 'true' : 'false',
                                    onClick: () => {
                                        selectedTestModelByKey.value = {
                                            ...selectedTestModelByKey.value,
                                            [key.id]: model.id,
                                        };
                                    },
                                }, [
                                    h('span', { class: 'lk-ai-mono' }, model.id),
                                    protoOverride
                                        ? h('span', { class: 'lk-ai-model-chip__proto' }, protoOverride)
                                        : null,
                                    isDefaultModel
                                        ? h('span', { class: 'lk-ai-model-chip__default' }, '默认')
                                        : null,
                                ]);
                            }))
                            : null,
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
                ]),
                testResult
                    ? renderTestNotice(testResult, {
                        class: 'lk-ai-key__test-result',
                        'data-test-result': key.id,
                    })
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
                            h(LkBadge, { tone: 'outline' }, () => PRESET_CHIP_LABELS[provider.preset] ?? provider.preset),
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
            if (!hasFeatures.value || !hasAnyModels.value)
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
                    let value = null;
                    if (route?.key_id) {
                        const boundKey = providers.value
                            .flatMap((p) => p.keys)
                            .find((k) => k.id === route.key_id);
                        const effectiveModelId = route.model_id ?? boundKey?.default_model_id ?? boundKey?.models[0]?.id ?? null;
                        if (effectiveModelId) {
                            value = formatModelChoiceValue(route.key_id, effectiveModelId);
                        }
                    }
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
        const renderEditProviderDialog = () => h(LkDialog, {
            open: editProviderDialogOpen.value,
            title: '编辑供应商',
            width: '480px',
            busy: saving.value,
            teleportTo: props.teleportTo,
            'onUpdate:open': (open) => { editProviderDialogOpen.value = open; },
        }, {
            default: () => h('div', { class: 'lk-ai-form' }, [
                providerError.value ? h(LkNotice, { tone: 'err' }, () => providerError.value) : null,
                renderPresetBar('edit-provider'),
                h('label', { class: 'lk-ai-field' }, [
                    h('span', { class: 'lk-ai-field__label' }, '显示名称'),
                    h(LkInput, {
                        modelValue: providerName.value,
                        placeholder: '例如 OpenAI',
                        'data-field': 'edit-provider-name',
                        'onUpdate:modelValue': (v) => { providerName.value = v; },
                    }),
                ]),
                h('label', { class: 'lk-ai-field' }, [
                    h('span', { class: 'lk-ai-field__label' }, 'Base URL'),
                    h(LkInput, {
                        modelValue: providerBaseUrl.value,
                        placeholder: 'https://api.openai.com',
                        'data-field': 'edit-provider-base-url',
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
                    onClick: () => { editProviderDialogOpen.value = false; },
                }, () => '取消'),
                h(LkButton, { variant: 'primary', loading: saving.value, onClick: () => void saveEditProvider() }, () => '保存'),
            ],
        });
        const renderFormDialog = () => {
            const isCreateProvider = formMode.value === 'create-provider';
            const isEditKey = formMode.value === 'edit-key';
            const title = isCreateProvider ? '新增供应商' : isEditKey ? '编辑密钥' : '添加密钥';
            const defaultModelId = keyDefaultModelId.value ?? keyModels.value[0]?.id ?? null;
            return h(LkDialog, {
                open: formDialogOpen.value,
                title,
                width: '600px',
                busy: saving.value,
                teleportTo: props.teleportTo,
                'onUpdate:open': (open) => {
                    if (!open)
                        closeFormDialog();
                    else
                        formDialogOpen.value = true;
                },
            }, {
                default: () => h('div', { class: 'lk-ai-form' }, [
                    formError.value ? h(LkNotice, { tone: 'err' }, () => formError.value) : null,
                    isCreateProvider ? renderPresetBar('create-provider') : null,
                    isCreateProvider
                        ? h('div', { class: 'lk-ai-form__row' }, [
                            h('label', { class: 'lk-ai-field' }, [
                                h('span', { class: 'lk-ai-field__label' }, 'Base URL'),
                                h(LkInput, {
                                    modelValue: providerBaseUrl.value,
                                    placeholder: 'https://api.linkyrouter.ai',
                                    'data-field': 'provider-base-url',
                                    'onUpdate:modelValue': (v) => { providerBaseUrl.value = v; },
                                }),
                            ]),
                            h('label', { class: 'lk-ai-field' }, [
                                h('span', { class: 'lk-ai-field__label' }, '显示名称'),
                                h(LkInput, {
                                    modelValue: providerName.value,
                                    placeholder: '例如 LinkyRouter',
                                    'data-field': 'provider-name',
                                    'onUpdate:modelValue': (v) => { providerName.value = v; },
                                }),
                            ]),
                        ])
                        : null,
                    h('div', { class: 'lk-ai-field' }, [
                        h('span', { class: 'lk-ai-field__label' }, 'API Key'),
                        h('div', { class: 'lk-ai-input-action' }, [
                            h(LkInput, {
                                type: 'password',
                                modelValue: keySecret.value,
                                placeholder: isEditKey ? '留空则保留现有密钥' : '请输入 API Key',
                                'data-field': 'api-key',
                                'onUpdate:modelValue': (v) => { keySecret.value = v; },
                            }),
                            h(LkButton, {
                                size: 'sm',
                                variant: 'secondary',
                                loading: discovering.value,
                                disabled: saving.value || dialogTesting.value,
                                'data-action': 'discover-models',
                                onClick: () => void handleDiscoverModels(),
                            }, () => '拉取模型'),
                        ]),
                    ]),
                    h('div', { class: 'lk-ai-models' }, [
                        h('span', { class: 'lk-ai-field__label' }, '模型列表'),
                        h('div', { class: 'lk-ai-quick-add' }, [
                            h(LkInput, {
                                modelValue: quickModelInput.value,
                                placeholder: '输入模型 ID，回车添加',
                                'data-field': 'quick-model',
                                'onUpdate:modelValue': (v) => { quickModelInput.value = v; },
                                onKeydown: onQuickModelKeydown,
                            }),
                            h(LkButton, {
                                size: 'sm',
                                variant: 'secondary',
                                'data-action': 'quick-add-model',
                                onClick: addQuickModel,
                            }, () => '添加'),
                        ]),
                        pickerOpen.value
                            ? h('div', { class: 'lk-ai-picker', 'data-panel': 'model-picker' }, [
                                h('div', { class: 'lk-ai-picker__header' }, [
                                    h('div', { class: 'lk-ai-picker__search' }, [
                                        h(LkInput, {
                                            modelValue: pickerSearch.value,
                                            placeholder: '搜索模型 ID...',
                                            'data-field': 'model-search',
                                            'onUpdate:modelValue': (v) => { pickerSearch.value = v; },
                                        }),
                                    ]),
                                    h('span', { class: 'lk-ai-picker__count' }, `已选 ${selectedDiscoveredCount.value} / ${discoveredModels.value.length}`),
                                    h(LkButton, {
                                        size: 'sm',
                                        variant: 'ghost',
                                        'data-action': 'close-picker',
                                        onClick: () => { pickerOpen.value = false; },
                                    }, () => '收起'),
                                ]),
                                filteredDiscoveredModels.value.length > 0
                                    ? h('div', { class: 'lk-ai-picker__list' }, filteredDiscoveredModels.value.map((model) => {
                                        const selected = selectedModelIdSet.value.has(model.id);
                                        const inferredProto = model.protocol ?? inferProtocolForModel(model.id, keyProtocol.value);
                                        return h('button', {
                                            key: model.id,
                                            type: 'button',
                                            class: ['lk-ai-picker__item', selected && 'lk-ai-picker__item--selected'],
                                            'data-picker-model': model.id,
                                            'aria-pressed': selected ? 'true' : 'false',
                                            onClick: () => toggleDiscoveredModel(model),
                                        }, [
                                            h('span', { class: 'lk-ai-picker__item-main' }, [
                                                h('span', { class: 'lk-ai-mono' }, model.id),
                                                model.label && model.label !== model.id
                                                    ? h('span', { class: 'lk-ai-picker__item-label' }, model.label)
                                                    : null,
                                            ]),
                                            h('span', { class: 'lk-ai-picker__item-meta' }, [
                                                h('span', { class: 'lk-ai-picker__item-proto' }, AI_PROTOCOL_SHORT_LABELS[inferredProto]),
                                                h('span', { class: 'lk-ai-picker__item-state' }, selected ? '已选' : '选择'),
                                            ]),
                                        ]);
                                    }))
                                    : h('div', { class: 'lk-ai-picker__empty' }, discoveredModels.value.length === 0
                                        ? '未发现可用模型，请手动输入模型 ID 添加。'
                                        : '无匹配模型。'),
                            ])
                            : null,
                        keyModels.value.length > 0
                            ? h('div', { class: 'lk-ai-model-list' }, keyModels.value.map((draft, idx) => {
                                const isDefault = draft.id === defaultModelId;
                                return h('div', { key: draft.id, class: 'lk-ai-model-row', 'data-model-row': draft.id }, [
                                    h('span', { class: 'lk-ai-model-row__id lk-ai-mono' }, draft.id),
                                    h('div', { class: 'lk-ai-model-row__proto' }, [
                                        h(LkSelect, {
                                            modelValue: draft.protocol,
                                            options: shortProtocolOptions,
                                            size: 'sm',
                                            block: true,
                                            teleportTo: props.teleportTo,
                                            'onUpdate:modelValue': (v) => {
                                                draft.protocol = v;
                                            },
                                        }),
                                    ]),
                                    h('button', {
                                        type: 'button',
                                        class: ['lk-ai-chip-btn', isDefault && 'lk-ai-chip-btn--active'],
                                        'data-action': 'set-default-model',
                                        'aria-pressed': isDefault ? 'true' : 'false',
                                        onClick: () => { keyDefaultModelId.value = draft.id; },
                                    }, isDefault ? '默认' : '设为默认'),
                                    h(LkButton, {
                                        size: 'sm',
                                        variant: 'danger-ghost',
                                        'data-action': 'remove-model',
                                        'aria-label': `移除模型 ${draft.id}`,
                                        onClick: () => removeModelDraft(idx),
                                    }, () => '移除'),
                                ]);
                            }))
                            : h('div', { class: 'lk-ai-models__empty' }, '尚未添加模型，可在上方输入模型 ID 或点击「拉取模型」。'),
                    ]),
                    h('details', { class: 'lk-ai-advanced', 'data-section': 'advanced-options' }, [
                        h('summary', { class: 'lk-ai-advanced__summary' }, [renderChevronIcon(), '高级选项']),
                        h('div', { class: 'lk-ai-advanced__body' }, [
                            h('label', { class: 'lk-ai-field' }, [
                                h('span', { class: 'lk-ai-field__label' }, isEditKey ? '密钥名称（选填）' : '密钥名称（选填，留空默认「默认密钥」）'),
                                h(LkInput, {
                                    modelValue: keyLabel.value,
                                    placeholder: isEditKey ? '留空保留原名称' : '默认密钥',
                                    'data-field': 'key-label',
                                    'onUpdate:modelValue': (v) => { keyLabel.value = v; },
                                }),
                            ]),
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
                            isCreateProvider && props.showVisibility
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
                            !isCreateProvider
                                ? h('label', { class: 'lk-ai-field' }, [
                                    h('span', { class: 'lk-ai-field__label' }, 'Base URL 覆盖（选填）'),
                                    h(LkInput, {
                                        modelValue: keyBaseUrlOverride.value,
                                        placeholder: '留空使用供应商默认地址',
                                        'data-field': 'base-url-override',
                                        'onUpdate:modelValue': (v) => { keyBaseUrlOverride.value = v; },
                                    }),
                                ])
                                : null,
                            h('div', { class: 'lk-ai-switch-row' }, [
                                h('span', { class: 'lk-ai-field__label' }, '设为全局默认密钥'),
                                h(LkSwitch, {
                                    modelValue: keyIsDefault.value,
                                    label: '设为全局默认密钥',
                                    'onUpdate:modelValue': (v) => { keyIsDefault.value = v; },
                                }),
                            ]),
                        ]),
                    ]),
                    dialogTestResult.value
                        ? renderTestNotice(dialogTestResult.value, { 'data-notice': 'dialog-test-result' })
                        : null,
                ]),
                footer: () => h('div', { class: 'lk-ai-dialog-footer' }, [
                    h(LkButton, {
                        variant: 'secondary',
                        loading: dialogTesting.value,
                        disabled: saving.value || discovering.value,
                        'data-action': 'dialog-test-connection',
                        onClick: () => void handleDialogTestConnection(),
                    }, () => '测试连接'),
                    h('div', { class: 'lk-ai-dialog-footer__right' }, [
                        h(LkButton, {
                            variant: 'secondary',
                            disabled: saving.value,
                            'data-action': 'dialog-cancel',
                            onClick: closeFormDialog,
                        }, () => '取消'),
                        h(LkButton, {
                            variant: 'primary',
                            loading: saving.value,
                            'data-action': 'dialog-save',
                            onClick: () => void saveFormDialog(),
                        }, () => '保存'),
                    ]),
                ]),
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
            renderEditProviderDialog(),
            renderFormDialog(),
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
