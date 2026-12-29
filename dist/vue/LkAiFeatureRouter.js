import { computed, defineComponent, h, onMounted, ref } from 'vue';
import { LkNotice, LkSwitch } from '@linky/ui/vue';
import { buildModelChoices, formatModelChoiceValue, parseModelChoiceValue, } from '../core/index.js';
import { renderExternalLinkIcon } from './icons.js';
import { LkAiModelSelect } from './LkAiModelSelect.js';
function getSafeManageHref(raw) {
    if (!raw)
        return null;
    const trimmed = raw.trim();
    if (!trimmed || /[\u0000-\u001f\u007f\s]/.test(trimmed))
        return null;
    if (trimmed.startsWith('/') &&
        !trimmed.startsWith('//') &&
        !trimmed.startsWith('/\\') &&
        !trimmed.includes('\\')) {
        return { href: trimmed, external: false };
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
            return { href: parsed.href, external: true };
        }
    }
    catch {
        return null;
    }
    return null;
}
function errorMessage(err) {
    return err instanceof Error && err.message ? err.message : '保存路由失败，请稍后重试。';
}
export const LkAiFeatureRouter = defineComponent({
    name: 'LkAiFeatureRouter',
    props: {
        client: { type: Object, default: undefined },
        providers: { type: Array, default: undefined },
        routes: { type: Array, default: undefined },
        features: { type: Array, required: true },
        canManage: { type: Boolean, default: true },
        showFallback: { type: Boolean, default: true },
        showEnableToggle: { type: Boolean, default: false },
        manageHref: { type: String, default: undefined },
        manageLabel: { type: String, default: '前往 AI 中心管理供应商' },
        title: { type: String, default: '场景模型路由' },
        busyFeature: { type: String, default: null },
        teleportTo: { type: [String, Boolean], default: 'body' },
    },
    emits: {
        change: (_payload) => true,
        updated: (_routes) => true,
        error: (_message) => true,
    },
    setup(props, { emit, expose }) {
        const internalProviders = ref([]);
        const internalRoutes = ref([]);
        const internalBusyFeature = ref(null);
        const statusNotice = ref(null);
        const isControlled = computed(() => props.providers !== undefined);
        const activeProviders = computed(() => isControlled.value ? (props.providers ?? []) : internalProviders.value);
        const activeRoutes = computed(() => isControlled.value ? (props.routes ?? []) : internalRoutes.value);
        const choices = computed(() => buildModelChoices(activeProviders.value));
        const hasAnyModels = computed(() => choices.value.length > 0);
        const safeManageLink = computed(() => getSafeManageHref(props.manageHref));
        const routeMap = computed(() => {
            const map = new Map();
            for (const route of activeRoutes.value)
                map.set(route.feature, route);
            return map;
        });
        const refresh = async () => {
            if (isControlled.value || !props.client)
                return;
            try {
                const [nextProviders, nextRoutes] = await Promise.all([
                    props.client.listProviders(),
                    props.client.listRoutes(),
                ]);
                internalProviders.value = nextProviders;
                internalRoutes.value = nextRoutes;
                statusNotice.value = null;
            }
            catch (err) {
                const msg = errorMessage(err);
                statusNotice.value = { tone: 'err', message: msg };
                emit('error', msg);
            }
        };
        onMounted(() => {
            if (!isControlled.value && props.client) {
                void refresh();
            }
        });
        expose({ refresh });
        const resolveChoiceValue = (keyId, modelId) => {
            if (!keyId)
                return null;
            const boundKey = activeProviders.value
                .flatMap((p) => p.keys)
                .find((k) => k.id === keyId);
            const effectiveModelId = modelId ?? boundKey?.default_model_id ?? boundKey?.models[0]?.id ?? null;
            return effectiveModelId ? formatModelChoiceValue(keyId, effectiveModelId) : null;
        };
        const commitRoute = async (feature, nextRoute) => {
            emit('change', { feature, route: nextRoute });
            if (isControlled.value || !props.client)
                return;
            internalBusyFeature.value = feature;
            statusNotice.value = null;
            try {
                const saved = await props.client.setRoute(feature, nextRoute);
                const copy = [...internalRoutes.value];
                const idx = copy.findIndex((r) => r.feature === feature);
                if (idx >= 0)
                    copy[idx] = saved;
                else
                    copy.push(saved);
                internalRoutes.value = copy;
                statusNotice.value = { tone: 'ok', message: '场景路由已保存。' };
                emit('updated', copy);
            }
            catch (err) {
                const msg = errorMessage(err);
                statusNotice.value = { tone: 'err', message: msg };
                emit('error', msg);
            }
            finally {
                internalBusyFeature.value = null;
            }
        };
        const buildNextPayload = (feature, patch) => {
            const existing = routeMap.value.get(feature);
            const base = {
                key_id: existing?.key_id ?? null,
                model_id: existing?.model_id ?? null,
                ...(props.showFallback
                    ? {
                        fallback_key_id: existing?.fallback_key_id ?? null,
                        fallback_model_id: existing?.fallback_model_id ?? null,
                    }
                    : existing?.fallback_key_id !== undefined
                        ? {
                            fallback_key_id: existing.fallback_key_id ?? null,
                            fallback_model_id: existing.fallback_model_id ?? null,
                        }
                        : {}),
                ...(props.showEnableToggle
                    ? { enabled: existing?.enabled ?? true }
                    : existing?.enabled !== undefined
                        ? { enabled: existing.enabled }
                        : {}),
            };
            return { ...base, ...patch };
        };
        return () => {
            if (!props.features || props.features.length === 0)
                return null;
            if (!hasAnyModels.value && !safeManageLink.value)
                return null;
            const headerLink = safeManageLink.value
                ? h('a', {
                    class: 'lk-ai-manage-link',
                    href: safeManageLink.value.href,
                    'data-action': 'manage-providers',
                    ...(safeManageLink.value.external
                        ? { target: '_blank', rel: 'noopener noreferrer' }
                        : {}),
                }, [props.manageLabel, renderExternalLinkIcon(13)])
                : null;
            return h('section', { class: 'lk-ai-card lk-ai-routes', 'data-section': 'routes' }, [
                h('header', { class: 'lk-ai-card__header lk-ai-routes__header' }, [
                    h('h3', { class: 'lk-ai-card__title' }, props.title),
                    headerLink,
                ]),
                statusNotice.value
                    ? h('div', { class: 'lk-ai-routes__notice' }, [
                        h(LkNotice, { tone: statusNotice.value.tone }, () => statusNotice.value.message),
                    ])
                    : null,
                hasAnyModels.value
                    ? h('div', { class: 'lk-ai-routes__list' }, props.features.map((feat) => {
                        const route = routeMap.value.get(feat.feature);
                        const isEnabled = route?.enabled ?? true;
                        const isBusy = props.busyFeature === feat.feature || internalBusyFeature.value === feat.feature;
                        const primaryValue = resolveChoiceValue(route?.key_id, route?.model_id);
                        const fallbackValue = resolveChoiceValue(route?.fallback_key_id, route?.fallback_model_id);
                        const showFallbackSelect = props.showFallback && choices.value.length >= 2;
                        return h('div', {
                            key: feat.feature,
                            class: ['lk-ai-routes__row', !isEnabled && 'lk-ai-routes__row--disabled'],
                            'data-feature': feat.feature,
                        }, [
                            h('div', { class: 'lk-ai-routes__meta' }, [
                                props.showEnableToggle
                                    ? h(LkSwitch, {
                                        modelValue: isEnabled,
                                        disabled: !props.canManage || isBusy,
                                        label: feat.label,
                                        'data-role': 'route-toggle',
                                        'onUpdate:modelValue': (nextEnabled) => void commitRoute(feat.feature, buildNextPayload(feat.feature, { enabled: nextEnabled })),
                                    })
                                    : null,
                                h('div', { class: 'lk-ai-routes__text' }, [
                                    h('div', { class: 'lk-ai-routes__label' }, feat.label),
                                    feat.description
                                        ? h('div', { class: 'lk-ai-routes__desc' }, feat.description)
                                        : null,
                                ]),
                            ]),
                            h('div', { class: 'lk-ai-routes__controls' }, [
                                h('div', { class: 'lk-ai-routes__control' }, [
                                    h(LkAiModelSelect, {
                                        modelValue: primaryValue,
                                        providers: activeProviders.value,
                                        allowDefault: true,
                                        disabled: !props.canManage || isBusy || !isEnabled,
                                        teleportTo: props.teleportTo,
                                        'data-role': 'primary-model',
                                        onChange: (nextVal) => {
                                            const parsed = nextVal ? parseModelChoiceValue(nextVal) : null;
                                            void commitRoute(feat.feature, buildNextPayload(feat.feature, {
                                                key_id: parsed?.keyId ?? null,
                                                model_id: parsed?.modelId ?? null,
                                            }));
                                        },
                                    }),
                                ]),
                                showFallbackSelect
                                    ? h('div', { class: 'lk-ai-routes__control lk-ai-routes__control--fallback' }, [
                                        h(LkAiModelSelect, {
                                            modelValue: fallbackValue,
                                            providers: activeProviders.value,
                                            allowNone: true,
                                            noneLabel: '不设备用模型',
                                            disabled: !props.canManage || isBusy || !isEnabled,
                                            teleportTo: props.teleportTo,
                                            'data-role': 'fallback-model',
                                            onChange: (nextVal) => {
                                                const parsed = nextVal ? parseModelChoiceValue(nextVal) : null;
                                                void commitRoute(feat.feature, buildNextPayload(feat.feature, {
                                                    fallback_key_id: parsed?.keyId ?? null,
                                                    fallback_model_id: parsed?.modelId ?? null,
                                                }));
                                            },
                                        }),
                                    ])
                                    : null,
                            ]),
                        ]);
                    }))
                    : h('div', { class: 'lk-ai-card__empty' }, '尚未配置可用模型，请前往 AI 中心添加供应商与密钥。'),
            ]);
        };
    },
});
