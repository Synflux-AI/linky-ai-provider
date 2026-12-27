export interface ValidateProviderUrlOptions {
    allowLocal?: boolean;
    allowedHosts?: readonly string[];
}
export type ProviderUrlValidationResult = {
    ok: true;
    url: URL;
    normalizedUrl: string;
} | {
    ok: false;
    error: string;
};
export declare function validateProviderUrl(raw: string, options?: ValidateProviderUrlOptions): ProviderUrlValidationResult;
