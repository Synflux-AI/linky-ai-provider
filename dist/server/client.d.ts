import { type AiModelEntry, type AiProtocol, type AiTestKeyResult } from '../core/index.js';
export interface ChatMessage {
    role: 'system' | 'user' | 'assistant';
    content: string;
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
    fetcher?: typeof fetch;
    allowLocal?: boolean;
    allowedHosts?: readonly string[];
    test?: boolean;
}
export interface InvokeModelResult {
    text: string;
    usage?: Record<string, unknown>;
    rawStatus: number;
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
export declare function discoverModels(options: DiscoverModelsOptions): Promise<AiModelEntry[]>;
export declare function testModelKey(options: TestModelKeyOptions): Promise<AiTestKeyResult>;
