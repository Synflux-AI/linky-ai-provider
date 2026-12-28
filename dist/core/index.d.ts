export declare const AI_PROTOCOLS: readonly ['openai_responses', 'anthropic_messages', 'gemini_v1beta', 'openai_chat'];
export type AiProtocol = (typeof AI_PROTOCOLS)[number];
export declare const AI_PROTOCOL_LABELS: Readonly<Record<AiProtocol, string>>;
export declare const AI_PROTOCOL_SHORT_LABELS: Readonly<Record<AiProtocol, string>>;
export declare const PROVIDER_PRESET_IDS: readonly ['linkyrouter', 'openai', 'anthropic', 'gemini', 'custom'];
export type ProviderPresetId = (typeof PROVIDER_PRESET_IDS)[number];
export type ProviderVisibility = 'team' | 'private';
export interface AiModelEntry {
    id: string;
    label?: string;
    protocol?: AiProtocol;
}
export interface ProviderPreset {
    id: ProviderPresetId;
    label: string;
    baseUrl: string;
    defaultProtocol: AiProtocol;
    sampleModels: readonly AiModelEntry[];
}
export declare const PROVIDER_PRESETS: Readonly<Record<ProviderPresetId, ProviderPreset>>;
/** Public DTO for a stored provider key; never includes encrypted secret material. */
export interface AiProviderKey {
    id: string;
    provider_id: string;
    label: string;
    api_key_hint: string;
    default_protocol: AiProtocol;
    base_url_override: string | null;
    models: AiModelEntry[];
    is_default: boolean;
    default_model_id: string | null;
    created_at: number;
    updated_at: number;
}
export interface AiProvider {
    id: string;
    name: string;
    preset: ProviderPresetId;
    base_url: string;
    visibility: ProviderVisibility;
    created_by: string;
    created_at: number;
    updated_at: number;
    editable?: boolean;
    keys: AiProviderKey[];
}
export interface AiProviderInput {
    name: string;
    preset?: ProviderPresetId;
    base_url: string;
    visibility?: ProviderVisibility;
    initial_key?: AiProviderKeyInput;
}
export interface AiProviderKeyInput {
    label?: string;
    api_key?: string;
    default_protocol: AiProtocol;
    base_url_override?: string | null;
    models: AiModelEntry[];
    is_default?: boolean;
    default_model_id?: string | null;
}
export interface AiDiscoverModelsInput {
    key_id?: string;
    api_key?: string;
    base_url?: string;
    protocol?: AiProtocol;
}
export interface AiTestConnectionInput {
    key_id?: string;
    api_key?: string;
    base_url?: string;
    protocol?: AiProtocol;
    model?: string;
}
export interface AiFeatureDefinition {
    feature: string;
    label: string;
    description?: string;
}
export interface AiFeatureRoute {
    feature: string;
    key_id: string | null;
    model_id: string | null;
    updated_at: number;
}
export interface AiModelChoice {
    value: string;
    keyId: string;
    providerId: string;
    providerName: string;
    keyLabel: string;
    modelId: string;
    modelLabel: string;
    label: string;
    protocol: AiProtocol;
    isDefault: boolean;
}
export interface AiTestKeyResult {
    ok: boolean;
    model: string;
    protocol: AiProtocol;
    latencyMs: number;
    message: string;
}
export interface AiProviderClient {
    listProviders(): Promise<AiProvider[]>;
    createProvider(input: AiProviderInput): Promise<{
        id: string;
        key_id?: string;
    }>;
    updateProvider(id: string, input: Partial<AiProviderInput>): Promise<{
        id: string;
    }>;
    deleteProvider(id: string): Promise<{
        ok: true;
    }>;
    createKey(providerId: string, input: AiProviderKeyInput): Promise<{
        id: string;
    }>;
    updateKey(keyId: string, input: Partial<AiProviderKeyInput>): Promise<{
        id: string;
    }>;
    deleteKey(keyId: string): Promise<{
        ok: true;
    }>;
    testKey(keyId: string, modelId?: string): Promise<AiTestKeyResult>;
    discoverModels(input: AiDiscoverModelsInput): Promise<{
        models: AiModelEntry[];
    }>;
    testConnection(input: AiTestConnectionInput): Promise<AiTestKeyResult>;
    listRoutes(): Promise<AiFeatureRoute[]>;
    setRoute(feature: string, route: {
        key_id: string | null;
        model_id: string | null;
    }): Promise<AiFeatureRoute>;
}
export declare function inferProtocolForModel(modelId: string, fallback?: AiProtocol): AiProtocol;
export declare function isAiProtocol(value: unknown): value is AiProtocol;
export declare function isProviderPresetId(value: unknown): value is ProviderPresetId;
export declare function isProviderVisibility(value: unknown): value is ProviderVisibility;
export declare function maskApiKey(raw: string): string;
export declare function normalizeBaseUrl(raw: string): string;
export declare function validateModelsInput(input: unknown): AiModelEntry[];
export declare function formatModelChoiceValue(keyId: string, modelId: string): string;
export declare function parseModelChoiceValue(value: string): {
    keyId: string;
    modelId: string;
} | null;
export declare function buildModelChoices(providers: readonly AiProvider[]): AiModelChoice[];
export declare function resolveRouteSelection(providers: readonly AiProvider[], routes: readonly AiFeatureRoute[], feature: string): AiModelChoice | null;
export declare function createHttpAiProviderClient(basePath: string, fetcher?: typeof fetch): AiProviderClient;
