import { type AiDiscoverModelsInput, type AiFeatureRoute, type AiFeatureRouteInput, type AiModelEntry, type AiProtocol, type AiProvider, type AiProviderInput, type AiProviderKeyInput, type AiTestConnectionInput, type AiTestKeyResult, type AiUsageSummary } from '../core/index.js';
export interface D1QueryResult<T = Record<string, unknown>> {
    results?: T[];
    success?: boolean;
    meta?: Record<string, unknown>;
}
export interface D1PreparedStatementLike {
    bind(...values: unknown[]): D1PreparedStatementLike;
    first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
    all<T = Record<string, unknown>>(): Promise<D1QueryResult<T>>;
    run(): Promise<D1QueryResult>;
}
export interface D1ExecResult {
    count?: number;
    duration?: number;
}
export interface D1DatabaseLike {
    prepare(query: string): D1PreparedStatementLike;
    exec?(query: string): Promise<D1ExecResult>;
}
export interface D1AiProviderStoreOptions {
    secret: string;
    hkdfInfo?: string;
    allowLocal?: boolean;
    allowedHosts?: readonly string[];
}
export interface AiProviderScope {
    actorId?: string;
}
export interface ResolvedAiModel {
    keyId: string;
    providerId: string;
    baseUrl: string;
    apiKey: string;
    model: string;
    protocol: AiProtocol;
}
export interface RecordAiUsageInput {
    feature: string;
    providerId: string;
    modelId: string;
    ok: boolean;
    latencyMs: number;
    inputTokens?: number;
    outputTokens?: number;
    cachedTokens?: number;
    date?: string;
}
export declare class AiProviderError extends Error {
    readonly status: number;
    readonly code: string;
    constructor(status: number, code: string, message: string);
}
export declare function createD1AiProviderStore(db: D1DatabaseLike, options: D1AiProviderStoreOptions): {
    listProviders: (scope?: AiProviderScope) => Promise<AiProvider[]>;
    createProvider: (input: AiProviderInput, scope?: AiProviderScope) => Promise<{
        id: string;
        key_id?: string;
    }>;
    updateProvider: (id: string, input: Partial<AiProviderInput>, scope?: AiProviderScope) => Promise<{
        id: string;
    }>;
    deleteProvider: (id: string, scope?: AiProviderScope) => Promise<{
        ok: true;
    }>;
    createKey: (providerId: string, input: AiProviderKeyInput, scope?: AiProviderScope) => Promise<{
        id: string;
    }>;
    updateKey: (keyId: string, input: Partial<AiProviderKeyInput>, scope?: AiProviderScope) => Promise<{
        id: string;
    }>;
    deleteKey: (keyId: string, scope?: AiProviderScope) => Promise<{
        ok: true;
    }>;
    listRoutes: (scope?: AiProviderScope) => Promise<AiFeatureRoute[]>;
    setRoute: (feature: string, input: AiFeatureRouteInput, scope?: AiProviderScope) => Promise<AiFeatureRoute>;
    deleteRoute: (feature: string) => Promise<{
        ok: true;
    }>;
    resolveModelByKey: (keyId: string, modelId?: string, scope?: AiProviderScope) => Promise<ResolvedAiModel | null>;
    resolveTargetsForFeature: (feature: string, scope?: AiProviderScope) => Promise<ResolvedAiModel[]>;
    resolveModelForFeature: (feature: string, scope?: AiProviderScope) => Promise<ResolvedAiModel | null>;
    discoverModels: (input: AiDiscoverModelsInput, scope?: AiProviderScope, fetcher?: typeof fetch) => Promise<AiModelEntry[]>;
    testConnection: (input: AiTestConnectionInput, scope?: AiProviderScope, fetcher?: typeof fetch) => Promise<AiTestKeyResult>;
    testKey: (keyId: string, modelId?: string, scope?: AiProviderScope, fetcher?: typeof fetch) => Promise<AiTestKeyResult>;
    recordUsage: (entry: RecordAiUsageInput) => Promise<void>;
    getUsageSummary: (days?: number, featurePrefix?: string, scope?: AiProviderScope) => Promise<AiUsageSummary>;
};
export type D1AiProviderStore = ReturnType<typeof createD1AiProviderStore>;
