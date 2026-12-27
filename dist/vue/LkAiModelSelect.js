import { computed, defineComponent, h } from 'vue';
import { LkSelect } from '@linky/ui/vue';
import { buildModelChoices, parseModelChoiceValue, } from '../core/index.js';
const DEFAULT_SENTINEL = '__default__';
export const LkAiModelSelect = defineComponent({
    name: 'LkAiModelSelect',
    props: {
        modelValue: { type: String, default: null },
        providers: { type: Array, required: true },
        allowDefault: { type: Boolean, default: false },
        defaultLabel: { type: String, default: '跟随全局默认模型' },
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
    setup(props, { emit }) {
        const choices = computed(() => buildModelChoices(props.providers));
        const options = computed(() => {
            const list = choices.value.map((choice) => ({
                value: choice.value,
                label: choice.isDefault ? `${choice.label} · 默认` : choice.label,
            }));
            if (props.allowDefault) {
                return [{ value: DEFAULT_SENTINEL, label: props.defaultLabel }, ...list];
            }
            return list;
        });
        const selectedValue = computed(() => {
            if (props.modelValue)
                return props.modelValue;
            return props.allowDefault ? DEFAULT_SENTINEL : null;
        });
        const onSelect = (raw) => {
            if (props.allowDefault && raw === DEFAULT_SENTINEL) {
                emit('update:modelValue', null);
                emit('change', null);
                emit('select-choice', null);
                return;
            }
            const parsed = parseModelChoiceValue(raw);
            const matched = parsed ? choices.value.find((item) => item.value === raw) ?? null : null;
            emit('update:modelValue', raw);
            emit('change', raw);
            emit('select-choice', matched);
        };
        return () => h(LkSelect, {
            modelValue: selectedValue.value,
            options: options.value,
            placeholder: props.placeholder,
            size: props.size,
            disabled: props.disabled || (!props.allowDefault && choices.value.length === 0),
            block: props.block,
            teleportTo: props.teleportTo,
            'onUpdate:modelValue': onSelect,
        });
    },
});
