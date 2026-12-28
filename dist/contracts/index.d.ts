export interface AiProviderApiEndpoint {
    readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    readonly path: string;
    readonly requiresManage: boolean;
    readonly summary: string;
    readonly successStatus: number;
}
export declare const AI_PROVIDER_API_ENDPOINTS: readonly AiProviderApiEndpoint[];
export declare const AI_PROVIDER_ERROR_CODES: readonly ['VALIDATION_ERROR', 'INVALID_URL', 'BAD_REQUEST', 'FORBIDDEN', 'NOT_FOUND', 'UPSTREAM_ERROR', 'INTERNAL_ERROR'];
export type AiProviderErrorCode = (typeof AI_PROVIDER_ERROR_CODES)[number];
export declare const AI_PROVIDER_UI_INVARIANTS: readonly string[];
