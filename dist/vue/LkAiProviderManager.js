import { computed, defineComponent, h, onMounted, ref } from 'vue';
import { LkBadge, LkButton, LkConfirmDialog, LkDialog, LkDrawer, LkEmpty, LkInput, LkNotice, LkRowActionsMenu, LkSegmented, LkSelect, LkSwitch, } from '@linky/ui/vue';
import { AI_PROTOCOL_LABELS, AI_PROTOCOL_SHORT_LABELS, AI_PROTOCOLS, classifyModelFamily, inferProtocolForModel, isLikelyNonChatModel, PROVIDER_PRESET_IDS, PROVIDER_PRESETS, } from '../core/index.js';
import { renderAlertIcon, renderCheckIcon, renderChevronRightIcon, renderPlugIcon, renderProviderIcon, renderTrashIcon, } from './icons.js';
import { LkAiFeatureRouter } from './LkAiFeatureRouter.js';
const PRESET_CHIP_LABELS = {
    linkyrouter: 'LinkyRouter',
    openai: 'OpenAI',
    anthropic: 'Anthropic',
    gemini: 'Google Gemini',
    custom: '自定义',
};
const FAMILY_ORDER = [
    'Claude',
    'OpenAI',
    'Gemini',
    'DeepSeek',
    'Qwen',
    '其他',
];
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
function formatHostOnly(rawUrl) {
    try {
        return new URL(rawUrl).host || rawUrl;
    }
    catch {
        return rawUrl;
    }
}
function formatTokens(count) {
    if (count >= 1_000_000)
        return `${(count / 1_000_000).toFixed(1)}M`;
    if (count >= 1_000)
        return `${(count / 1_000).toFixed(1)}k`;
    return String(count);
}
export const LkAiProviderManager = defineComponent({
    name: 'LkAiProviderManager',
    props: {
        client: { type: Object, required: true },
        canManage: { type: Boolean, default: true },
        features: { type: Array, default: () => [] },
        showVisibility: { type: Boolean, default: true },
        showUsage: { type: Boolean, default: false },
        routesFirst: { type: Boolean, default: true },
        showFallback: { type: Boolean, default: true },
        showEnableToggle: { type: Boolean, default: false },
        teleportTo: { type: [String, Boolean], default: 'body' },
    },
    emits: {
        updated: (_providers) => true,
    },
    setup(props, { emit, expose }) {
        const providers = ref([]);
        const routes = ref([]);
        const usageSummary = ref(null);
        const loading = ref(false);
        const saving = ref(false);
        const discovering = ref(false);
        const dialogTesting = ref(false);
        const testingDrawerModelId = ref(null);
        const testingKeySeqs = ref({});
        const routingFeature = ref(null);
        const notice = ref(null);
        let formSessionSeq = 0;
        let discoverSeq = 0;
        let dialogTestSeq = 0;
        let keyTestSeqCounter = 0;
        const keyTestSeqByKey = new Map();
        const keyTestResults = ref({});
        // Edit-provider dialog (lightweight)
        const editProviderDialogOpen = ref(false);
        const editingProviderId = ref(null);
        const providerPreset = ref('linkyrouter');
        const providerName = ref('');
        const providerBaseUrl = ref(PROVIDER_PRESETS.linkyrouter.baseUrl);
        const providerVisibility = ref('team');
        const providerError = ref('');
        // Slide-over LkDrawer for create-provider / create-key / edit-key
        const formDrawerOpen = ref(false);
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
        const hideNonChatModels = ref(true);
        const dialogTestResult = ref(null);
        const formError = ref('');
        const confirmState = ref(null);
        const confirmLoading = ref(false);
        const hasFeatures = computed(() => Boolean(props.features && props.features.length > 0));
        const hasAnyModels = computed(() => providers.value.some((p) => p.keys.some((k) => k.models.length > 0)));
        const canEditProvider = (provider) => props.canManage && provider.editable !== false;
        const nonChatCount = computed(() => discoveredModels.value.filter((m) => isLikelyNonChatModel(m.id)).length);
        const filteredDiscoveredModels = computed(() => {
            const q = pickerSearch.value.trim().toLowerCase();
            return discoveredModels.value.filter((m) => {
                if (hideNonChatModels.value && isLikelyNonChatModel(m.id))
                    return false;
                if (!q)
                    return true;
                return m.id.toLowerCase().includes(q) || (m.label?.toLowerCase().includes(q) ?? false);
            });
        });
        const groupedDiscoveredModels = computed(() => {
            const buckets = new Map();
            for (const family of FAMILY_ORDER)
                buckets.set(family, []);
            for (const model of filteredDiscoveredModels.value) {
                const family = classifyModelFamily(model.id);
                buckets.get(family).push(model);
            }
            return FAMILY_ORDER.map((family) => ({
                family,
                models: buckets.get(family) ?? [],
            })).filter((g) => g.models.length > 0);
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
            testingDrawerModelId.value = null;
        };
        const closeFormDrawer = () => {
            invalidateFormSession();
            formDrawerOpen.value = false;
        };
        const invalidateKeyTests = (keyIds) => {
            if (keyIds.length === 0)
                return;
            const nextResults = { ...keyTestResults.value };
            const nextTesting = { ...testingKeySeqs.value };
            for (const id of keyIds) {
                keyTestSeqByKey.set(id, ++keyTestSeqCounter);
                delete nextResults[id];
                delete nextTesting[id];
            }
            keyTestResults.value = nextResults;
            testingKeySeqs.value = nextTesting;
        };
        const resetFormTransientState = () => {
            invalidateFormSession();
            quickModelInput.value = '';
            discoveredModels.value = [];
            pickerOpen.value = false;
            pickerSearch.value = '';
            hideNonChatModels.value = true;
            dialogTestResult.value = null;
            formError.value = '';
        };
        const refresh = async () => {
            loading.value = true;
            try {
                const shouldFetchUsage = props.showUsage && typeof props.client.getUsageSummary === 'function';
                const [nextProviders, nextRoutes, nextUsage] = await Promise.all([
                    props.client.listProviders(),
                    hasFeatures.value ? props.client.listRoutes() : Promise.resolve([]),
                    shouldFetchUsage
                        ? props.client.getUsageSummary(7).catch(() => null)
                        : Promise.resolve(null),
                ]);
                providers.value = nextProviders;
                routes.value = nextRoutes;
                if (shouldFetchUsage)
                    usageSummary.value = nextUsage;
                const liveKeyIds = new Set(nextProviders.flatMap((p) => p.keys.map((k) => k.id)));
                const staleIds = new Set();
                for (const id of Object.keys(keyTestResults.value)) {
                    if (!liveKeyIds.has(id))
                        staleIds.add(id);
                }
                for (const id of Object.keys(testingKeySeqs.value)) {
                    if (!liveKeyIds.has(id))
                        staleIds.add(id);
                }
                if (staleIds.size > 0)
                    invalidateKeyTests([...staleIds]);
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
                hideNonChatModels.value = true;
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
            formDrawerOpen.value = true;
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
            formDrawerOpen.value = true;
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
            formDrawerOpen.value = true;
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
                if (session !== formSessionSeq || reqSeq !== discoverSeq || !formDrawerOpen.value)
                    return;
                discoveredModels.value = res.models;
                pickerOpen.value = true;
                pickerSearch.value = '';
                hideNonChatModels.value = true;
            }
            catch (err) {
                if (session !== formSessionSeq || reqSeq !== discoverSeq || !formDrawerOpen.value)
                    return;
                formError.value = errorMessage(err);
            }
            finally {
                if (session === formSessionSeq && reqSeq === discoverSeq) {
                    discovering.value = false;
                }
            }
        };
        const handleDrawerTestConnection = async (targetModelOverride) => {
            const targetDraft = targetModelOverride ??
                keyModels.value.find((m) => m.id === keyDefaultModelId.value) ??
                keyModels.value[0];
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
            testingDrawerModelId.value = targetModelOverride ? targetModelOverride.id : null;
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
                if (session !== formSessionSeq || reqSeq !== dialogTestSeq || !formDrawerOpen.value)
                    return;
                dialogTestResult.value = result;
            }
            catch (err) {
                if (session !== formSessionSeq || reqSeq !== dialogTestSeq || !formDrawerOpen.value)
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
                    testingDrawerModelId.value = null;
                }
            }
        };
        const saveFormDrawer = async () => {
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
                    invalidateKeyTests([editingKeyId.value]);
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
                closeFormDrawer();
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
        const requestDeleteKey = (key, closeDrawerAfter = false) => {
            confirmState.value = {
                kind: 'key',
                id: key.id,
                title: '删除密钥',
                message: `确定删除密钥“${key.label}”吗？`,
                closeDrawerAfter,
            };
        };
        const requestDeleteEditingKey = () => {
            if (!editingKeyId.value)
                return;
            const key = providers.value
                .flatMap((p) => p.keys)
                .find((k) => k.id === editingKeyId.value);
            confirmState.value = {
                kind: 'key',
                id: editingKeyId.value,
                title: '删除密钥',
                message: `确定删除密钥“${key?.label ?? '当前密钥'}”吗？`,
                closeDrawerAfter: true,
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
                    invalidateKeyTests(childKeyIds);
                    notice.value = { tone: 'ok', message: '供应商已删除。' };
                }
                else {
                    await props.client.deleteKey(target.id);
                    invalidateKeyTests([target.id]);
                    notice.value = { tone: 'ok', message: '密钥已删除。' };
                }
                const shouldCloseDrawer = target.closeDrawerAfter;
                confirmState.value = null;
                if (shouldCloseDrawer)
                    closeFormDrawer();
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
            const targetModelId = key.default_model_id ?? key.models[0]?.id;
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
        const handleRouteChange = async (payload) => {
            routingFeature.value = payload.feature;
            try {
                await props.client.setRoute(payload.feature, payload.route);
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
        const getHealthBadge = (key) => {
            const fresh = keyTestResults.value[key.id];
            if (fresh) {
                return fresh.ok
                    ? { tone: 'ok', text: `已连通 · ${fresh.latencyMs}ms` }
                    : { tone: 'err', text: '连接异常' };
            }
            if (key.last_test_ok === true) {
                return {
                    tone: 'ok',
                    text: key.last_test_latency_ms !== null && key.last_test_latency_ms !== undefined
                        ? `已连通 · ${key.last_test_latency_ms}ms`
                        : '已连通',
                };
            }
            if (key.last_test_ok === false) {
                return { tone: 'err', text: '连接异常' };
            }
            return null;
        };
        const getInlineResult = (key) => {
            const fresh = keyTestResults.value[key.id];
            if (fresh)
                return fresh;
            if (key.last_test_ok === false && key.last_test_message) {
                return {
                    ok: false,
                    model: key.last_test_model ?? '',
                    protocol: key.default_protocol,
                    latencyMs: key.last_test_latency_ms ?? 0,
                    message: key.last_test_message,
                };
            }
            return null;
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
            }, [renderProviderIcon(id, 15), h('span', PRESET_CHIP_LABELS[id])]);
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
        const renderModelTags = (key) => {
            if (key.models.length === 0)
                return null;
            const defaultModelId = key.default_model_id ?? key.models[0]?.id ?? null;
            return h('div', { class: 'lk-ai-key__models', 'aria-label': `${key.label} 模型列表` }, key.models.map((model) => {
                const isDefaultModel = model.id === defaultModelId;
                const protoOverride = model.protocol && model.protocol !== key.default_protocol
                    ? AI_PROTOCOL_SHORT_LABELS[model.protocol]
                    : null;
                const hasLabel = Boolean(model.label && model.label.trim());
                return h('span', {
                    key: model.id,
                    class: 'lk-ai-model-tag',
                    'data-model-tag': model.id,
                }, [
                    h('span', { class: hasLabel ? undefined : 'lk-ai-mono' }, model.label?.trim() || model.id),
                    protoOverride
                        ? h('span', { class: 'lk-ai-model-tag__proto' }, protoOverride)
                        : null,
                    isDefaultModel
                        ? h('span', { class: 'lk-ai-model-tag__default' }, '默认')
                        : null,
                ]);
            }));
        };
        const renderUsageStrip = () => {
            if (!props.showUsage || !usageSummary.value)
                return null;
            const s = usageSummary.value;
            const ratePct = Math.round(s.successRate * 1000) / 10;
            const totalTokens = s.inputTokens + s.outputTokens;
            return h('div', { class: 'lk-ai-usage-strip', 'data-section': 'usage' }, [
                h('span', { class: 'lk-ai-usage-strip__item' }, [
                    h('span', { class: 'lk-ai-usage-strip__label' }, `近 ${s.days} 天调用`),
                    h('strong', { class: 'lk-ai-usage-strip__value' }, String(s.totalRequests)),
                ]),
                h('span', { class: 'lk-ai-usage-strip__sep', 'aria-hidden': 'true' }),
                h('span', { class: 'lk-ai-usage-strip__item' }, [
                    h('span', { class: 'lk-ai-usage-strip__label' }, '成功率'),
                    h('strong', { class: 'lk-ai-usage-strip__value' }, `${ratePct}%`),
                ]),
                h('span', { class: 'lk-ai-usage-strip__sep', 'aria-hidden': 'true' }),
                h('span', { class: 'lk-ai-usage-strip__item' }, [
                    h('span', { class: 'lk-ai-usage-strip__label' }, '平均延迟'),
                    h('strong', { class: 'lk-ai-usage-strip__value' }, `${s.avgLatencyMs}ms`),
                ]),
                h('span', { class: 'lk-ai-usage-strip__sep', 'aria-hidden': 'true' }),
                h('span', { class: 'lk-ai-usage-strip__item' }, [
                    h('span', { class: 'lk-ai-usage-strip__label' }, 'Tokens'),
                    h('strong', { class: 'lk-ai-usage-strip__value' }, formatTokens(totalTokens)),
                ]),
            ]);
        };
        const renderKeyRow = (provider, key) => {
            const editable = canEditProvider(provider);
            const isTesting = testingKeySeqs.value[key.id] !== undefined;
            const health = getHealthBadge(key);
            const inlineResult = getInlineResult(key);
            const keyMenuItems = [
                { key: 'delete-key', label: '删除密钥', danger: true },
            ];
            return h('div', { key: key.id, class: 'lk-ai-key', 'data-key-id': key.id }, [
                h('div', { class: 'lk-ai-key__main' }, [
                    h('div', { class: 'lk-ai-key__info' }, [
                        h('div', { class: 'lk-ai-key__title-row' }, [
                            h('span', { class: 'lk-ai-key__label' }, key.label),
                            key.is_default ? h(LkBadge, { tone: 'brand' }, () => '默认') : null,
                            h('span', { class: 'lk-ai-key__hint' }, key.api_key_hint),
                            key.base_url_override
                                ? h('span', { class: 'lk-ai-key__override lk-ai-mono' }, formatHostOnly(key.base_url_override))
                                : null,
                            health
                                ? h(LkBadge, { tone: health.tone, 'data-health-badge': key.id }, () => [
                                    health.tone === 'ok' ? renderCheckIcon(12) : renderAlertIcon(12),
                                    ' ',
                                    health.text,
                                ])
                                : null,
                        ]),
                        renderModelTags(key),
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
                                ? h(LkRowActionsMenu, {
                                    items: keyMenuItems,
                                    label: `${key.label} 更多操作`,
                                    teleportTo: props.teleportTo,
                                    'data-action': 'key-menu',
                                    onSelect: (actionKey) => {
                                        if (actionKey === 'delete-key')
                                            requestDeleteKey(key);
                                    },
                                })
                                : null,
                        ])
                        : null,
                ]),
                inlineResult
                    ? renderTestNotice(inlineResult, {
                        class: 'lk-ai-key__test-result',
                        'data-test-result': key.id,
                    })
                    : null,
            ]);
        };
        const renderFlatSingleKeyCard = (provider, key) => {
            const editable = canEditProvider(provider);
            const isTesting = testingKeySeqs.value[key.id] !== undefined;
            const health = getHealthBadge(key);
            const inlineResult = getInlineResult(key);
            const host = formatHostOnly(key.base_url_override || provider.base_url);
            const menuItems = [
                { key: 'add-key', label: '添加新密钥' },
                { key: 'edit-provider', label: '编辑供应商' },
                { key: 'delete-provider', label: '删除供应商', danger: true, dividerBefore: true },
            ];
            return h('section', {
                key: provider.id,
                class: 'lk-ai-card lk-ai-card--flat',
                'data-provider-id': provider.id,
                'data-key-id': key.id,
                'data-layout': 'flat',
            }, [
                h('div', { class: 'lk-ai-card__flat-top' }, [
                    h('div', { class: 'lk-ai-card__identity' }, [
                        h('span', { class: 'lk-ai-provider-icon', 'aria-hidden': 'true' }, [
                            renderProviderIcon(provider.preset, 16),
                        ]),
                        h('h3', { class: 'lk-ai-card__title' }, provider.name),
                        h('span', { class: 'lk-ai-card__host lk-ai-mono' }, host),
                        h('span', { class: 'lk-ai-key__hint' }, key.api_key_hint),
                        key.is_default ? h(LkBadge, { tone: 'brand' }, () => '默认') : null,
                        props.showVisibility && provider.visibility === 'private'
                            ? h(LkBadge, { tone: 'neutral' }, () => '仅自己')
                            : null,
                        health
                            ? h(LkBadge, { tone: health.tone, 'data-health-badge': key.id }, () => [
                                health.tone === 'ok' ? renderCheckIcon(12) : renderAlertIcon(12),
                                ' ',
                                health.text,
                            ])
                            : null,
                    ]),
                    props.canManage
                        ? h('div', { class: 'lk-ai-card__actions' }, [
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
                                ? h(LkRowActionsMenu, {
                                    items: menuItems,
                                    label: `${provider.name} 更多操作`,
                                    teleportTo: props.teleportTo,
                                    'data-action': 'provider-menu',
                                    onSelect: (actionKey) => {
                                        if (actionKey === 'add-key')
                                            openCreateKey(provider);
                                        else if (actionKey === 'edit-provider')
                                            openEditProvider(provider);
                                        else if (actionKey === 'delete-provider')
                                            requestDeleteProvider(provider);
                                    },
                                })
                                : null,
                        ])
                        : null,
                ]),
                key.models.length > 0
                    ? h('div', { class: 'lk-ai-card__flat-models' }, [renderModelTags(key)])
                    : null,
                inlineResult
                    ? h('div', { class: 'lk-ai-card__flat-result' }, [
                        renderTestNotice(inlineResult, {
                            class: 'lk-ai-key__test-result',
                            'data-test-result': key.id,
                        }),
                    ])
                    : null,
            ]);
        };
        const renderProviderCard = (provider) => {
            if (provider.keys.length === 1) {
                return renderFlatSingleKeyCard(provider, provider.keys[0]);
            }
            const editable = canEditProvider(provider);
            const menuItems = [
                { key: 'edit-provider', label: '编辑供应商' },
                { key: 'delete-provider', label: '删除供应商', danger: true, dividerBefore: true },
            ];
            return h('section', {
                key: provider.id,
                class: 'lk-ai-card',
                'data-provider-id': provider.id,
                'data-layout': 'stacked',
            }, [
                h('header', { class: 'lk-ai-card__header' }, [
                    h('div', { class: 'lk-ai-card__identity' }, [
                        h('span', { class: 'lk-ai-provider-icon', 'aria-hidden': 'true' }, [
                            renderProviderIcon(provider.preset, 16),
                        ]),
                        h('h3', { class: 'lk-ai-card__title' }, provider.name),
                        h('span', { class: 'lk-ai-card__host lk-ai-mono' }, formatHostOnly(provider.base_url)),
                        props.showVisibility && provider.visibility === 'private'
                            ? h(LkBadge, { tone: 'neutral' }, () => '仅自己')
                            : null,
                    ]),
                    editable
                        ? h('div', { class: 'lk-ai-card__actions' }, [
                            h(LkButton, {
                                size: 'sm',
                                variant: 'secondary',
                                'data-action': 'add-key',
                                onClick: () => openCreateKey(provider),
                            }, () => '添加密钥'),
                            h(LkRowActionsMenu, {
                                items: menuItems,
                                label: `${provider.name} 更多操作`,
                                teleportTo: props.teleportTo,
                                'data-action': 'provider-menu',
                                onSelect: (actionKey) => {
                                    if (actionKey === 'edit-provider')
                                        openEditProvider(provider);
                                    else if (actionKey === 'delete-provider')
                                        requestDeleteProvider(provider);
                                },
                            }),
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
            return h(LkAiFeatureRouter, {
                providers: providers.value,
                routes: routes.value,
                features: props.features ?? [],
                canManage: props.canManage,
                showFallback: props.showFallback,
                showEnableToggle: props.showEnableToggle,
                busyFeature: routingFeature.value,
                teleportTo: props.teleportTo,
                onChange: (payload) => void handleRouteChange(payload),
            });
        };
        const renderEditProviderDialog = () => h(LkDialog, {
            open: editProviderDialogOpen.value,
            title: '编辑供应商',
            width: '460px',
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
        const renderPickerPanel = () => {
            if (!pickerOpen.value)
                return null;
            const groups = groupedDiscoveredModels.value;
            return h('div', { class: 'lk-ai-picker', 'data-panel': 'model-picker' }, [
                h('div', { class: 'lk-ai-picker__header' }, [
                    h('div', { class: 'lk-ai-picker__search' }, [
                        h(LkInput, {
                            modelValue: pickerSearch.value,
                            placeholder: '搜索模型 ID...',
                            'data-field': 'model-search',
                            'onUpdate:modelValue': (v) => { pickerSearch.value = v; },
                        }),
                    ]),
                    nonChatCount.value > 0
                        ? h(LkButton, {
                            size: 'sm',
                            variant: 'ghost',
                            'data-action': 'toggle-non-chat',
                            onClick: () => {
                                hideNonChatModels.value = !hideNonChatModels.value;
                            },
                        }, () => hideNonChatModels.value
                            ? `显示全部 (${discoveredModels.value.length})`
                            : '仅看对话模型')
                        : null,
                    h('span', { class: 'lk-ai-picker__count' }, `已选 ${selectedDiscoveredCount.value} / ${discoveredModels.value.length}`),
                    h(LkButton, {
                        size: 'sm',
                        variant: 'ghost',
                        'data-action': 'close-picker',
                        onClick: () => { pickerOpen.value = false; },
                    }, () => '收起'),
                ]),
                groups.length > 0
                    ? h('div', { class: 'lk-ai-picker__list' }, groups.map((group) => h('div', { key: group.family, class: 'lk-ai-picker__group', 'data-picker-family': group.family }, [
                        h('div', { class: 'lk-ai-picker__group-header' }, [
                            h('span', group.family),
                            h('span', { class: 'lk-ai-picker__group-count' }, String(group.models.length)),
                        ]),
                        ...group.models.map((model) => {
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
                                    selected ? renderCheckIcon(14) : null,
                                ]),
                            ]);
                        }),
                    ])))
                    : h('div', { class: 'lk-ai-picker__empty' }, discoveredModels.value.length === 0
                        ? '未发现可用模型，请手动输入模型 ID 添加。'
                        : '无匹配模型。'),
            ]);
        };
        const renderFormDrawer = () => {
            const isCreateProvider = formMode.value === 'create-provider';
            const isEditKey = formMode.value === 'edit-key';
            const title = isCreateProvider ? '新增供应商' : isEditKey ? '编辑密钥' : '添加密钥';
            const defaultModelId = keyDefaultModelId.value ?? keyModels.value[0]?.id ?? null;
            return h(LkDrawer, {
                open: formDrawerOpen.value,
                title,
                size: 'detail',
                mobileFullScreen: true,
                busy: saving.value,
                teleportTo: props.teleportTo,
                'onUpdate:open': (open) => {
                    if (!open)
                        closeFormDrawer();
                    else
                        formDrawerOpen.value = true;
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
                                disablePasswordManagers: true,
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
                        renderPickerPanel(),
                        keyModels.value.length > 0
                            ? h('div', { class: 'lk-ai-model-list' }, keyModels.value.map((draft, idx) => {
                                const isDefault = draft.id === defaultModelId;
                                const isRowTesting = testingDrawerModelId.value === draft.id;
                                return h('div', { key: draft.id, class: 'lk-ai-model-row', 'data-model-row': draft.id }, [
                                    h('div', { class: 'lk-ai-model-row__main' }, [
                                        h('span', { class: 'lk-ai-model-row__id lk-ai-mono' }, draft.id),
                                        h('div', { class: 'lk-ai-model-row__label' }, [
                                            h(LkInput, {
                                                modelValue: draft.label,
                                                placeholder: '显示名称（选填）',
                                                'data-field': 'model-label',
                                                'onUpdate:modelValue': (v) => { draft.label = v; },
                                            }),
                                        ]),
                                    ]),
                                    h('div', { class: 'lk-ai-model-row__actions' }, [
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
                                            variant: 'ghost',
                                            icon: true,
                                            loading: isRowTesting,
                                            disabled: saving.value || discovering.value || dialogTesting.value,
                                            'aria-label': `测试模型 ${draft.id}`,
                                            'data-action': 'test-drawer-model',
                                            onClick: () => void handleDrawerTestConnection(draft),
                                        }, () => renderPlugIcon(14)),
                                        h(LkButton, {
                                            size: 'sm',
                                            variant: 'danger-ghost',
                                            icon: true,
                                            'data-action': 'remove-model',
                                            'aria-label': `移除模型 ${draft.id}`,
                                            onClick: () => removeModelDraft(idx),
                                        }, () => renderTrashIcon(14)),
                                    ]),
                                ]);
                            }))
                            : h('div', { class: 'lk-ai-models__empty' }, '尚未添加模型，可在上方输入模型 ID 或点击「拉取模型」。'),
                    ]),
                    h('details', { class: 'lk-ai-advanced', 'data-section': 'advanced-options' }, [
                        h('summary', { class: 'lk-ai-advanced__summary' }, [
                            renderChevronRightIcon(14, 'lk-ai-advanced__chevron'),
                            '高级选项',
                        ]),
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
                footer: () => h('div', { class: 'lk-ai-drawer-footer' }, [
                    h('div', { class: 'lk-ai-drawer-footer__left' }, [
                        isEditKey
                            ? h(LkButton, {
                                variant: 'danger-ghost',
                                disabled: saving.value,
                                'data-action': 'drawer-delete-key',
                                onClick: requestDeleteEditingKey,
                            }, () => '删除')
                            : null,
                    ]),
                    h('div', { class: 'lk-ai-drawer-footer__right' }, [
                        h(LkButton, {
                            variant: 'secondary',
                            loading: dialogTesting.value && !testingDrawerModelId.value,
                            disabled: saving.value || discovering.value,
                            'data-action': 'dialog-test-connection',
                            onClick: () => void handleDrawerTestConnection(),
                        }, () => '测试连接'),
                        h(LkButton, {
                            variant: 'secondary',
                            disabled: saving.value,
                            'data-action': 'dialog-cancel',
                            onClick: closeFormDrawer,
                        }, () => '取消'),
                        h(LkButton, {
                            variant: 'primary',
                            loading: saving.value,
                            'data-action': 'dialog-save',
                            onClick: () => void saveFormDrawer(),
                        }, () => '保存'),
                    ]),
                ]),
            });
        };
        return () => {
            const routesNode = renderRoutesSection();
            const listNode = providers.value.length > 0
                ? h('div', { class: 'lk-ai-manager__list' }, providers.value.map(renderProviderCard))
                : h(LkEmpty, {
                    title: '暂无 AI 供应商',
                    description: props.canManage ? '点击右上角“新增供应商”开始配置。' : '请联系管理员配置模型供应商。',
                    dashed: true,
                }, props.canManage
                    ? {
                        action: () => h(LkButton, { variant: 'primary', onClick: openCreateProvider }, () => '新增供应商'),
                    }
                    : undefined);
            return h('div', { class: 'lk-ai-manager' }, [
                h('div', { class: 'lk-ai-manager__toolbar' }, [
                    h('h2', { class: 'lk-ai-manager__title' }, 'AI 供应商与模型'),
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
                renderUsageStrip(),
                notice.value
                    ? h(LkNotice, { tone: notice.value.tone, title: notice.value.title }, () => notice.value.message)
                    : null,
                props.routesFirst ? routesNode : null,
                listNode,
                !props.routesFirst ? routesNode : null,
                renderEditProviderDialog(),
                renderFormDrawer(),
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
        };
    },
});
