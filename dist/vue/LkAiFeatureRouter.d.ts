import { type PropType } from 'vue';
import { type AiFeatureDefinition, type AiFeatureRoute, type AiFeatureRouteInput, type AiFeatureRoutingClient, type AiProvider } from '../core/index.js';
export interface LkAiFeatureRouterProps {
    client?: AiFeatureRoutingClient;
    providers?: readonly AiProvider[];
    routes?: readonly AiFeatureRoute[];
    features: readonly AiFeatureDefinition[];
    canManage?: boolean;
    showFallback?: boolean;
    showEnableToggle?: boolean;
    manageHref?: string;
    manageLabel?: string;
    title?: string;
    busyFeature?: string | null;
    teleportTo?: string | false;
}
export declare const LkAiFeatureRouter: import("vue").DefineComponent<import("vue").ExtractPropTypes<{
    client: {
        type: PropType<AiFeatureRoutingClient>;
        default: undefined;
    };
    providers: {
        type: PropType<readonly AiProvider[]>;
        default: undefined;
    };
    routes: {
        type: PropType<readonly AiFeatureRoute[]>;
        default: undefined;
    };
    features: {
        type: PropType<readonly AiFeatureDefinition[]>;
        required: true;
    };
    canManage: {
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
    manageHref: {
        type: StringConstructor;
        default: undefined;
    };
    manageLabel: {
        type: StringConstructor;
        default: string;
    };
    title: {
        type: StringConstructor;
        default: string;
    };
    busyFeature: {
        type: PropType<string | null>;
        default: null;
    };
    teleportTo: {
        type: PropType<string | false>;
        default: string;
    };
}>, () => import("vue").VNode<import("vue").RendererNode, import("vue").RendererElement, {
    [key: string]: any;
}> | null, {}, {}, {}, import("vue").ComponentOptionsMixin, import("vue").ComponentOptionsMixin, {
    change: (_payload: {
        feature: string;
        route: AiFeatureRouteInput;
    }) => true;
    updated: (_routes: AiFeatureRoute[]) => true;
    error: (_message: string) => true;
}, string, import("vue").PublicProps, Readonly<import("vue").ExtractPropTypes<{
    client: {
        type: PropType<AiFeatureRoutingClient>;
        default: undefined;
    };
    providers: {
        type: PropType<readonly AiProvider[]>;
        default: undefined;
    };
    routes: {
        type: PropType<readonly AiFeatureRoute[]>;
        default: undefined;
    };
    features: {
        type: PropType<readonly AiFeatureDefinition[]>;
        required: true;
    };
    canManage: {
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
    manageHref: {
        type: StringConstructor;
        default: undefined;
    };
    manageLabel: {
        type: StringConstructor;
        default: string;
    };
    title: {
        type: StringConstructor;
        default: string;
    };
    busyFeature: {
        type: PropType<string | null>;
        default: null;
    };
    teleportTo: {
        type: PropType<string | false>;
        default: string;
    };
}>> & Readonly<{
    onChange?: ((_payload: {
        feature: string;
        route: AiFeatureRouteInput;
    }) => any) | undefined;
    onError?: ((_message: string) => any) | undefined;
    onUpdated?: ((_routes: AiFeatureRoute[]) => any) | undefined;
}>, {
    client: AiFeatureRoutingClient;
    providers: readonly AiProvider[];
    routes: readonly AiFeatureRoute[];
    canManage: boolean;
    showFallback: boolean;
    showEnableToggle: boolean;
    manageHref: string;
    manageLabel: string;
    title: string;
    busyFeature: string | null;
    teleportTo: string | false;
}, {}, {}, {}, string, import("vue").ComponentProvideOptions, true, {}, any>;
