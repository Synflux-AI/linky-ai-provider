import { type AiContentPart, type AiModelEntry, type AiProtocol, type AiStreamChunk, type AiTestKeyResult, type NormalizedAiUsage } from '../core/index.js';
export declare class AiInvokeError extends Error {
    readonly status: number;
    readonly code: string;
    readonly retryable: boolean;
    constructor(status: number, code: string, message: string, retryable?: boolean);
}
export interface ChatMessage {
    role: 'system' | 'user' | 'assistant';
    content: string | readonly AiContentPart[];
}
export interface InvokeModelOptions {
    baseUrl: string;
    apiKey: string;
    model: string;
    protocol: AiProtocol;
    systemPrompt?: string;
    userPrompt?: string;
    messages?: readonly ChatMessage[];
    maxTokens?: number;
    temperature?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
    fetcher?: typeof fetch;
    allowLocal?: boolean;
    allowedHosts?: readonly string[];
    test?: boolean;
}
export interface InvokeModelResult {
    text: string;
    usage?: Record<string, unknown>;
    normalizedUsage?: NormalizedAiUsage;
    rawStatus: number;
}
export interface InvokeJsonSchema {
    name: string;
    schema: Record<string, unknown>;
    strict?: boolean;
}
export interface AiAttemptEvent {
    model: string;
    protocol: AiProtocol;
    attempt: number;
    ok: boolean;
    latencyMs: number;
    usage?: NormalizedAiUsage;
    errorCode?: string;
}
export interface InvokeJsonOptions<T = unknown> extends InvokeModelOptions {
    jsonSchema?: InvokeJsonSchema;
    validate?: (parsed: unknown) => T;
    maxFormatRetries?: number;
    onAttempt?: (event: AiAttemptEvent) => void;
}
export interface InvokeJsonResult<T = unknown> {
    data: T;
    text: string;
    usage?: Record<string, unknown>;
    normalizedUsage?: NormalizedAiUsage;
    rawStatus: number;
    attempts: number;
}
export interface StreamModelOptions extends InvokeModelOptions {
}
export interface FallbackModelTarget {
    baseUrl: string;
    apiKey: string;
    model: string;
    protocol: AiProtocol;
}
export interface InvokeWithFallbackOptions<T extends FallbackModelTarget = FallbackModelTarget> extends Omit<InvokeModelOptions, 'baseUrl' | 'apiKey' | 'model' | 'protocol'> {
    retryTransient?: boolean;
    retryDelayMs?: number;
    onAttempt?: (event: AiAttemptEvent & {
        target: T;
    }) => void;
}
export interface InvokeWithFallbackResult<T extends FallbackModelTarget = FallbackModelTarget> extends InvokeModelResult {
    resolved: T;
    usedFallback: boolean;
    latencyMs: number;
}
export interface TestModelKeyOptions {
    baseUrl: string;
    apiKey: string;
    model: string;
    protocol: AiProtocol;
    timeoutMs?: number;
    fetcher?: typeof fetch;
    allowLocal?: boolean;
    allowedHosts?: readonly string[];
}
export interface DiscoverModelsOptions {
    baseUrl: string;
    apiKey: string;
    protocol?: AiProtocol;
    timeoutMs?: number;
    fetcher?: typeof fetch;
    allowLocal?: boolean;
    allowedHosts?: readonly string[];
}
export declare function invokeModel(options: InvokeModelOptions): Promise<InvokeModelResult>;
export declare function invokeJson<T = unknown>(options: InvokeJsonOptions<T>): Promise<InvokeJsonResult<T>>;
export declare function streamModel(options: StreamModelOptions): AsyncGenerator<AiStreamChunk>;
export declare function createSseResponse(stream: AsyncGenerator<AiStreamChunk>): Response;
export declare function invokeWithFallback<T extends FallbackModelTarget>(targets: readonly T[], options: InvokeWithFallbackOptions<T>): Promise<InvokeWithFallbackResult<T>>;
export declare function discoverModels(options: DiscoverModelsOptions): Promise<AiModelEntry[]>;
export declare function testModelKey(options: TestModelKeyOptions): Promise<AiTestKeyResult>;
