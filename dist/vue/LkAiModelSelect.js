import { computed, defineComponent, h, mergeProps, nextTick, onBeforeUnmount, ref, Teleport, watch, } from 'vue';
import { getFloatingZIndex, isImeComposing, subscribeOverlayOpen, } from '@linky/ui/core/overlay';
import { computePopoverPosition, measureNaturalHeight, } from '@linky/ui/core/position';
import { AI_PROTOCOL_SHORT_LABELS, buildGroupedModelChoices, buildModelChoices, parseModelChoiceValue, resolveDefaultChoice, } from '../core/index.js';
import { renderCheckIcon, renderChevronDownIcon, renderProviderIcon, renderSearchIcon } from './icons.js';
const DEFAULT_SENTINEL = '__default__';
const NONE_SENTINEL = '__none__';
const SEARCH_THRESHOLD = 8;
let selectSeq = 0;
function resolveEl(target) {
    if (!target)
        return null;
    if (target instanceof HTMLElement)
        return target;
    const el = target.$el;
    return el instanceof HTMLElement ? el : null;
}
function splitAttrs(attrs) {
    const hostAttrs = {};
    const triggerAttrs = {};
    for (const [key, value] of Object.entries(attrs)) {
        if (key === 'class' || key === 'style' || key === 'data-role') {
            hostAttrs[key] = value;
        }
        else {
            triggerAttrs[key] = value;
        }
    }
    return { hostAttrs, triggerAttrs };
}
export const LkAiModelSelect = defineComponent({
    name: 'LkAiModelSelect',
    inheritAttrs: false,
    props: {
        modelValue: { type: String, default: null },
        providers: { type: Array, required: true },
        allowDefault: { type: Boolean, default: false },
        defaultLabel: { type: String, default: undefined },
        allowNone: { type: Boolean, default: false },
        noneLabel: { type: String, default: '不设备用模型' },
        placeholder: { type: String, default: '选择模型' },
        size: { type: String, default: 'sm' },
        disabled: { type: Boolean, default: false },
        block: { type: Boolean, default: true },
        teleportTo: { type: [String, Boolean], default: 'body' },
    },
    emits: {
        'update:modelValue': (_value) => true,
        change: (_value) => true,
        'select-choice': (_choice) => true,
    },
    setup(props, { attrs, emit }) {
        const listboxId = `lk-ai-select-${++selectSeq}`;
        const open = ref(false);
        const activeIndex = ref(-1);
        const searchQuery = ref('');
        const triggerRef = ref(null);
        const panelRef = ref(null);
        const searchRef = ref(null);
        const panelStyle = ref({});
        const allChoices = computed(() => buildModelChoices(props.providers));
        const allGroups = computed(() => buildGroupedModelChoices(props.providers));
        const defaultChoice = computed(() => resolveDefaultChoice(props.providers));
        const effectiveDefaultLabel = computed(() => {
            if (props.defaultLabel && props.defaultLabel.trim())
                return props.defaultLabel.trim();
            if (defaultChoice.value)
                return `跟随默认（${defaultChoice.value.modelLabel}）`;
            return '跟随默认';
        });
        const showSearch = computed(() => allChoices.value.length >= SEARCH_THRESHOLD);
        const filteredGroups = computed(() => {
            const q = searchQuery.value.trim().toLowerCase();
            if (!q)
                return allGroups.value;
            return allGroups.value
                .map((group) => {
                const matchedChoices = group.choices.filter((choice) => {
                    const proto = AI_PROTOCOL_SHORT_LABELS[choice.protocol].toLowerCase();
                    return (choice.modelLabel.toLowerCase().includes(q) ||
                        choice.modelId.toLowerCase().includes(q) ||
                        choice.providerName.toLowerCase().includes(q) ||
                        choice.keyLabel.toLowerCase().includes(q) ||
                        proto.includes(q));
                });
                return matchedChoices.length > 0 ? { ...group, choices: matchedChoices } : null;
            })
                .filter((g) => g !== null);
        });
        const flatOptions = computed(() => {
            const list = [];
            const hasQuery = searchQuery.value.trim().length > 0;
            if (!hasQuery) {
                if (props.allowDefault) {
                    list.push({ kind: 'default', value: DEFAULT_SENTINEL, label: effectiveDefaultLabel.value });
                }
                else if (props.allowNone) {
                    list.push({ kind: 'none', value: NONE_SENTINEL, label: props.noneLabel });
                }
            }
            for (const group of filteredGroups.value) {
                for (const choice of group.choices) {
                    list.push({ kind: 'choice', value: choice.value, choice, label: choice.modelLabel });
                }
            }
            return list;
        });
        const selectedChoice = computed(() => {
            if (!props.modelValue)
                return null;
            return allChoices.value.find((c) => c.value === props.modelValue) ?? null;
        });
        const currentOptionValue = computed(() => {
            if (props.modelValue)
                return props.modelValue;
            if (props.allowDefault)
                return DEFAULT_SENTINEL;
            if (props.allowNone)
                return NONE_SENTINEL;
            return null;
        });
        const isDisabled = computed(() => props.disabled || (!props.allowDefault && !props.allowNone && allChoices.value.length === 0));
        const updatePosition = () => {
            if (!open.value || !triggerRef.value || typeof window === 'undefined')
                return;
            const anchor = triggerRef.value.getBoundingClientRect();
            const panelWidth = Math.max(anchor.width, 240);
            const panelHeight = measureNaturalHeight(panelRef.value, 280);
            const pos = computePopoverPosition(anchor, { width: panelWidth, height: panelHeight }, { width: window.innerWidth, height: window.innerHeight }, { placement: 'bottom-start', offset: 4, padding: 8 });
            panelStyle.value = {
                position: 'fixed',
                top: `${pos.top}px`,
                left: `${pos.left}px`,
                minWidth: `${Math.round(anchor.width)}px`,
                maxWidth: `min(420px, calc(100vw - 16px))`,
                maxHeight: `${Math.max(160, pos.maxHeight)}px`,
                zIndex: String(getFloatingZIndex(100)),
            };
        };
        const close = (restoreFocus = false) => {
            if (!open.value)
                return;
            open.value = false;
            activeIndex.value = -1;
            searchQuery.value = '';
            if (restoreFocus)
                triggerRef.value?.focus();
        };
        const openMenu = (initialDir = 'first') => {
            if (isDisabled.value)
                return;
            open.value = true;
            const currentIdx = flatOptions.value.findIndex((o) => o.value === currentOptionValue.value);
            if (currentIdx >= 0) {
                activeIndex.value = currentIdx;
            }
            else if (flatOptions.value.length > 0) {
                activeIndex.value = initialDir === 'last' ? flatOptions.value.length - 1 : 0;
            }
            else {
                activeIndex.value = -1;
            }
            void nextTick(() => {
                updatePosition();
                if (showSearch.value)
                    searchRef.value?.focus();
            });
        };
        const toggle = () => {
            if (open.value)
                close(false);
            else
                openMenu('first');
        };
        const selectEntry = (entry) => {
            if (entry.kind === 'default' || entry.kind === 'none') {
                close(true);
                emit('update:modelValue', null);
                emit('change', null);
                emit('select-choice', null);
                return;
            }
            const parsed = parseModelChoiceValue(entry.value);
            const matched = entry.choice ?? (parsed ? allChoices.value.find((c) => c.value === entry.value) ?? null : null);
            close(true);
            emit('update:modelValue', entry.value);
            emit('change', entry.value);
            emit('select-choice', matched);
        };
        const onOutsidePointer = (event) => {
            if (!open.value)
                return;
            const target = event.target;
            if (!target)
                return;
            if (triggerRef.value?.contains(target) || panelRef.value?.contains(target))
                return;
            close(false);
        };
        const onDocKeydown = (event) => {
            if (!open.value)
                return;
            if (event.key === 'Escape' && !isImeComposing(event)) {
                event.preventDefault();
                event.stopPropagation();
                close(true);
            }
        };
        let unsubscribeOverlay = null;
        watch(open, (isOpen) => {
            if (typeof document === 'undefined')
                return;
            if (isOpen) {
                document.addEventListener('pointerdown', onOutsidePointer, true);
                document.addEventListener('keydown', onDocKeydown, true);
                window.addEventListener('resize', updatePosition);
                window.addEventListener('scroll', updatePosition, true);
                unsubscribeOverlay = subscribeOverlayOpen(() => close(false));
            }
            else {
                document.removeEventListener('pointerdown', onOutsidePointer, true);
                document.removeEventListener('keydown', onDocKeydown, true);
                window.removeEventListener('resize', updatePosition);
                window.removeEventListener('scroll', updatePosition, true);
                unsubscribeOverlay?.();
                unsubscribeOverlay = null;
            }
        });
        watch(isDisabled, (disabled) => {
            if (disabled && open.value)
                close(false);
        });
        watch(searchQuery, () => {
            activeIndex.value = flatOptions.value.length > 0 ? 0 : -1;
            void nextTick(updatePosition);
        });
        onBeforeUnmount(() => {
            if (typeof document !== 'undefined') {
                document.removeEventListener('pointerdown', onOutsidePointer, true);
                document.removeEventListener('keydown', onDocKeydown, true);
                window.removeEventListener('resize', updatePosition);
                window.removeEventListener('scroll', updatePosition, true);
            }
            unsubscribeOverlay?.();
            unsubscribeOverlay = null;
        });
        const onKeydown = (event) => {
            if (isDisabled.value || isImeComposing(event))
                return;
            const count = flatOptions.value.length;
            if (event.key === 'ArrowDown') {
                event.preventDefault();
                if (!open.value)
                    openMenu('first');
                else if (count > 0)
                    activeIndex.value = (activeIndex.value + 1) % count;
            }
            else if (event.key === 'ArrowUp') {
                event.preventDefault();
                if (!open.value)
                    openMenu('last');
                else if (count > 0)
                    activeIndex.value = (activeIndex.value - 1 + count) % count;
            }
            else if (event.key === 'Home' && open.value && count > 0) {
                event.preventDefault();
                activeIndex.value = 0;
            }
            else if (event.key === 'End' && open.value && count > 0) {
                event.preventDefault();
                activeIndex.value = count - 1;
            }
            else if (event.key === 'Enter') {
                event.preventDefault();
                if (!open.value) {
                    openMenu('first');
                }
                else {
                    const active = flatOptions.value[activeIndex.value];
                    if (active)
                        selectEntry(active);
                }
            }
            else if (event.key === ' ' && event.target !== searchRef.value) {
                event.preventDefault();
                if (!open.value)
                    openMenu('first');
                else {
                    const active = flatOptions.value[activeIndex.value];
                    if (active)
                        selectEntry(active);
                }
            }
            else if (event.key === 'Tab' && open.value) {
                close(false);
            }
        };
        const renderTriggerLabel = () => {
            if (selectedChoice.value) {
                return h('span', { class: 'lk-ai-select__trigger-content' }, [
                    h('span', { class: 'lk-ai-select__trigger-name' }, selectedChoice.value.modelLabel),
                    ' ',
                    h('span', { class: 'lk-ai-select__trigger-proto' }, AI_PROTOCOL_SHORT_LABELS[selectedChoice.value.protocol]),
                ]);
            }
            if (!props.modelValue && props.allowDefault) {
                return h('span', { class: 'lk-select__label' }, effectiveDefaultLabel.value);
            }
            if (!props.modelValue && props.allowNone) {
                return h('span', { class: 'lk-select__label lk-select__placeholder' }, props.noneLabel);
            }
            return h('span', { class: 'lk-select__label lk-select__placeholder' }, props.placeholder);
        };
        const renderOptionRow = (entry, idx) => {
            const isSelected = currentOptionValue.value !== null && entry.value === currentOptionValue.value;
            const isActive = idx === activeIndex.value;
            if (entry.kind === 'choice' && entry.choice) {
                const choice = entry.choice;
                return h('div', {
                    key: entry.value,
                    id: `${listboxId}-opt-${idx}`,
                    role: 'option',
                    'aria-selected': String(isSelected),
                    class: [
                        'lk-option lk-ai-select__option',
                        isActive && 'lk-option--active',
                        isSelected && 'lk-option--selected',
                    ],
                    onMousedown: (e) => e.preventDefault(),
                    onMouseenter: () => {
                        activeIndex.value = idx;
                    },
                    onClick: () => selectEntry(entry),
                }, [
                    h('span', { class: 'lk-ai-select__option-main' }, [
                        h('span', { class: 'lk-ai-select__option-label' }, choice.modelLabel),
                        choice.isDefault
                            ? h('span', { class: 'lk-ai-select__option-default' }, '默认')
                            : null,
                    ]),
                    ' ',
                    h('span', { class: 'lk-ai-select__option-meta' }, [
                        h('span', { class: 'lk-ai-select__option-proto' }, AI_PROTOCOL_SHORT_LABELS[choice.protocol]),
                        isSelected ? renderCheckIcon(14) : null,
                    ]),
                ]);
            }
            return h('div', {
                key: entry.value,
                id: `${listboxId}-opt-${idx}`,
                role: 'option',
                'aria-selected': String(isSelected),
                class: [
                    'lk-option lk-ai-select__option lk-ai-select__option--sentinel',
                    isActive && 'lk-option--active',
                    isSelected && 'lk-option--selected',
                ],
                onMousedown: (e) => e.preventDefault(),
                onMouseenter: () => {
                    activeIndex.value = idx;
                },
                onClick: () => selectEntry(entry),
            }, [
                h('span', { class: 'lk-ai-select__option-label' }, entry.label),
                isSelected ? renderCheckIcon(14) : null,
            ]);
        };
        return () => {
            const { hostAttrs, triggerAttrs } = splitAttrs(attrs);
            const activeEntry = activeIndex.value >= 0 ? flatOptions.value[activeIndex.value] : undefined;
            const activeDescendant = open.value && activeEntry ? `${listboxId}-opt-${activeIndex.value}` : undefined;
            const trigger = h('button', mergeProps(triggerAttrs, {
                ref: (el) => {
                    triggerRef.value = resolveEl(el);
                },
                type: 'button',
                role: 'combobox',
                'aria-haspopup': 'listbox',
                'aria-expanded': String(open.value),
                'aria-controls': open.value ? listboxId : undefined,
                'aria-activedescendant': activeDescendant,
                disabled: isDisabled.value,
                class: ['lk-select lk-ai-select__trigger', props.size === 'sm' && 'lk-select--sm'],
                onClick: toggle,
                onKeydown,
            }), [
                renderTriggerLabel(),
                h('span', { class: 'lk-select__caret', 'aria-hidden': 'true' }, [renderChevronDownIcon(14)]),
            ]);
            let panelNode = null;
            if (open.value) {
                let flatIdx = 0;
                const hasQuery = searchQuery.value.trim().length > 0;
                const children = [];
                if (showSearch.value) {
                    children.push(h('div', { class: 'lk-ai-select__search' }, [
                        h('span', { class: 'lk-ai-select__search-icon', 'aria-hidden': 'true' }, [
                            renderSearchIcon(14),
                        ]),
                        h('input', {
                            ref: (el) => {
                                const node = resolveEl(el);
                                searchRef.value = node && node.tagName === 'INPUT' ? node : null;
                            },
                            type: 'text',
                            value: searchQuery.value,
                            placeholder: '搜索模型...',
                            class: 'lk-ai-select__search-input',
                            'data-field': 'model-select-search',
                            onInput: (e) => {
                                searchQuery.value = e.target.value;
                            },
                            onKeydown,
                        }),
                    ]));
                }
                const listChildren = [];
                if (!hasQuery && (props.allowDefault || props.allowNone)) {
                    const entry = flatOptions.value[flatIdx];
                    if (entry) {
                        listChildren.push(renderOptionRow(entry, flatIdx));
                        flatIdx += 1;
                    }
                }
                for (const group of filteredGroups.value) {
                    const groupRows = [];
                    for (const choice of group.choices) {
                        const entry = {
                            kind: 'choice',
                            value: choice.value,
                            choice,
                            label: choice.modelLabel,
                        };
                        groupRows.push(renderOptionRow(entry, flatIdx));
                        flatIdx += 1;
                    }
                    listChildren.push(h('div', { key: group.groupKey, class: 'lk-ai-select__group', role: 'group', 'aria-label': group.label }, [
                        h('div', { class: 'lk-ai-select__group-header' }, [
                            renderProviderIcon(group.preset, 14),
                            h('span', { class: 'lk-ai-select__group-title' }, group.label),
                        ]),
                        ...groupRows,
                    ]));
                }
                if (filteredGroups.value.length === 0 && hasQuery) {
                    listChildren.push(h('div', { class: 'lk-ai-select__empty' }, '无匹配模型'));
                }
                children.push(h('div', { class: 'lk-ai-select__list' }, listChildren));
                const panel = h('div', {
                    ref: (el) => {
                        panelRef.value = resolveEl(el);
                    },
                    id: listboxId,
                    role: 'listbox',
                    tabindex: -1,
                    class: 'lk-popover lk-ai-select__panel',
                    style: panelStyle.value,
                    onKeydown,
                }, children);
                panelNode =
                    typeof props.teleportTo === 'string'
                        ? h(Teleport, { to: props.teleportTo }, [panel])
                        : panel;
            }
            return h('span', mergeProps(hostAttrs, {
                class: ['lk-select-host lk-ai-select', props.block && 'lk-select-host--block'],
            }), [trigger, panelNode]);
        };
    },
});
