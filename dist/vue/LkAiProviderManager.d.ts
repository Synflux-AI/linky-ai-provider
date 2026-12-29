import { type PropType, type VNode } from 'vue';
import { type AiFeatureDefinition, type AiProvider, type AiProviderClient } from '../core/index.js';
export interface LkAiProviderManagerProps {
    client: AiProviderClient;
    canManage?: boolean;
    features?: readonly AiFeatureDefinition[];
    showVisibility?: boolean;
    showUsage?: boolean;
    routesFirst?: boolean;
    showFallback?: boolean;
    showEnableToggle?: boolean;
    teleportTo?: string | false;
}
export declare const LkAiProviderManager: import("vue").DefineComponent<import("vue").ExtractPropTypes<{
    client: {
        type: PropType<AiProviderClient>;
        required: true;
    };
    canManage: {
        type: BooleanConstructor;
        default: boolean;
    };
    features: {
        type: PropType<readonly AiFeatureDefinition[]>;
        default: () => never[];
    };
    showVisibility: {
        type: BooleanConstructor;
        default: boolean;
    };
    showUsage: {
        type: BooleanConstructor;
        default: boolean;
    };
    routesFirst: {
        type: BooleanConstructor;
        default: boolean;
    };
    showFallback: {
        type: BooleanConstructor;
        default: boolean;
    };
    showEnableToggle: {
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
    updated: (_providers: AiProvider[]) => true;
}, string, import("vue").PublicProps, Readonly<import("vue").ExtractPropTypes<{
    client: {
        type: PropType<AiProviderClient>;
        required: true;
    };
    canManage: {
        type: BooleanConstructor;
        default: boolean;
    };
    features: {
        type: PropType<readonly AiFeatureDefinition[]>;
        default: () => never[];
    };
    showVisibility: {
        type: BooleanConstructor;
        default: boolean;
    };
    showUsage: {
        type: BooleanConstructor;
        default: boolean;
    };
    routesFirst: {
        type: BooleanConstructor;
        default: boolean;
    };
    showFallback: {
        type: BooleanConstructor;
        default: boolean;
    };
    showEnableToggle: {
        type: BooleanConstructor;
        default: boolean;
    };
    teleportTo: {
        type: PropType<string | false>;
        default: string;
    };
}>> & Readonly<{
    onUpdated?: ((_providers: AiProvider[]) => any) | undefined;
}>, {
    canManage: boolean;
    features: readonly AiFeatureDefinition[];
    showVisibility: boolean;
    showUsage: boolean;
    routesFirst: boolean;
    showFallback: boolean;
    showEnableToggle: boolean;
    teleportTo: string | false;
}, {}, {}, {}, string, import("vue").ComponentProvideOptions, true, {}, any>;
