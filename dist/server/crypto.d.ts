export declare function encryptApiKey(secret: string, keyId: string, plaintext: string, hkdfInfo?: string): Promise<string>;
export declare function decryptApiKey(secret: string, keyId: string, ciphertext: string, hkdfInfo?: string): Promise<string>;
