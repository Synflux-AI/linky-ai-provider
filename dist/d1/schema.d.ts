import type { D1DatabaseLike } from './store.js';
export declare const AI_PROVIDER_D1_SCHEMA_STATEMENTS: readonly string[];
export declare const AI_PROVIDER_D1_SCHEMA_SQL: string;
/**
 * Idempotently creates or upgrades D1 schema from v0.2 to v0.3 without table rebuilds.
 * Order is strictly: CREATE TABLE -> ALTER TABLE ADD COLUMN -> CREATE INDEX.
 */
export declare function ensureAiProviderSchema(db: D1DatabaseLike): Promise<void>;
