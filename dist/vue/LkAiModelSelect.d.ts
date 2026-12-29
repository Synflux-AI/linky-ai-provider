import { type PropType, type VNode } from 'vue';
import type { LkSelectSize } from '@linky/ui/vue';
import { type AiModelChoice, type AiProvider } from '../core/index.js';
export interface LkAiModelSelectProps {
    modelValue?: string | null;
    providers: readonly AiProvider[];
    allowDefault?: boolean;
    defaultLabel?: string;
    allowNone?: boolean;
    noneLabel?: string;
    placeholder?: string;
    size?: LkSelectSize;
    disabled?: boolean;
    block?: boolean;
    teleportTo?: string | false;
}
export declare const LkAiModelSelect: import("vue").DefineComponent<import("vue").ExtractPropTypes<{
    modelValue: {
        type: PropType<string | null>;
        default: null;
    };
    providers: {
        type: PropType<readonly AiProvider[]>;
        required: true;
    };
    allowDefault: {
        type: BooleanConstructor;
        default: boolean;
    };
    defaultLabel: {
        type: StringConstructor;
        default: undefined;
    };
    allowNone: {
        type: BooleanConstructor;
        default: boolean;
    };
    noneLabel: {
        type: StringConstructor;
        default: string;
    };
    placeholder: {
        type: StringConstructor;
        default: string;
    };
    size: {
        type: PropType<LkSelectSize>;
        default: string;
    };
    disabled: {
        type: BooleanConstructor;
        default: boolean;
    };
    block: {
        type: BooleanConstructor;
        default: boolean;
    };
    teleportTo: {
        type: PropType<string | false>;
        default: string;
    };
}>, () => VNode<import("vue").RendererNode, import("vue").RendererElement, {
    [key: string]: any;
}>, {}, {}, {}, import("vue").ComponentOptionsMixin, import("vue").ComponentOptionsMixin, {
    'update:modelValue': (_value: string | null) => true;
    change: (_value: string | null) => true;
    'select-choice': (_choice: AiModelChoice | null) => true;
}, string, import("vue").PublicProps, Readonly<import("vue").ExtractPropTypes<{
    modelValue: {
        type: PropType<string | null>;
        default: null;
    };
    providers: {
        type: PropType<readonly AiProvider[]>;
        required: true;
    };
    allowDefault: {
        type: BooleanConstructor;
        default: boolean;
    };
    defaultLabel: {
        type: StringConstructor;
        default: undefined;
    };
    allowNone: {
        type: BooleanConstructor;
        default: boolean;
    };
    noneLabel: {
        type: StringConstructor;
        default: string;
    };
    placeholder: {
        type: StringConstructor;
        default: string;
    };
    size: {
        type: PropType<LkSelectSize>;
        default: string;
    };
    disabled: {
        type: BooleanConstructor;
        default: boolean;
    };
    block: {
        type: BooleanConstructor;
        default: boolean;
    };
    teleportTo: {
        type: PropType<string | false>;
        default: string;
    };
}>> & Readonly<{
    onChange?: ((_value: string | null) => any) | undefined;
    "onSelect-choice"?: ((_choice: AiModelChoice | null) => any) | undefined;
    "onUpdate:modelValue"?: ((_value: string | null) => any) | undefined;
}>, {
    modelValue: string | null;
    allowDefault: boolean;
    defaultLabel: string;
    allowNone: boolean;
    noneLabel: string;
    placeholder: string;
    size: LkSelectSize;
    disabled: boolean;
    block: boolean;
    teleportTo: string | false;
}, {}, {}, {}, string, import("vue").ComponentProvideOptions, true, {}, any>;
