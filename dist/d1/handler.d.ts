import { type D1AiProviderStore } from './store.js';
export interface AiProviderRequestContext {
    canManage: boolean;
    actorId?: string;
    basePath?: string;
    fetcher?: typeof fetch;
}
export declare function handleAiProviderRequest(req: Request, store: D1AiProviderStore, ctx: AiProviderRequestContext): Promise<Response | null>;
