import { AiProviderError } from './store.js';
function jsonResponse(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
        },
    });
}
function decodeSegment(raw) {
    try {
        return decodeURIComponent(raw);
    }
    catch {
        throw new AiProviderError(400, 'BAD_REQUEST', '路径参数编码无效。');
    }
}
async function readJsonBody(req) {
    try {
        const data = await req.json();
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
            throw new AiProviderError(400, 'BAD_REQUEST', '请求体必须是 JSON 对象。');
        }
        return data;
    }
    catch (err) {
        if (err instanceof AiProviderError)
            throw err;
        throw new AiProviderError(400, 'BAD_REQUEST', '请求体不是合法 JSON。');
    }
}
async function readOptionalJsonBody(req) {
    const text = await req.text();
    if (!text.trim())
        return {};
    try {
        const data = JSON.parse(text);
        if (!data || typeof data !== 'object' || Array.isArray(data))
            return {};
        return data;
    }
    catch {
        throw new AiProviderError(400, 'BAD_REQUEST', '请求体不是合法 JSON。');
    }
}
function optionalStringField(value, fieldName) {
    if (value === undefined || value === null)
        return null;
    if (typeof value !== 'string') {
        throw new AiProviderError(400, 'VALIDATION_ERROR', `${fieldName} 必须是字符串或 null。`);
    }
    const trimmed = value.trim();
    return trimmed || null;
}
function optionalBooleanField(value, fieldName) {
    if (value === undefined)
        return undefined;
    if (typeof value !== 'boolean') {
        throw new AiProviderError(400, 'VALIDATION_ERROR', `${fieldName} 必须是布尔值。`);
    }
    return value;
}
function requireManage(ctx) {
    if (!ctx.canManage) {
        throw new AiProviderError(403, 'FORBIDDEN', '无权执行此操作。');
    }
}
export async function handleAiProviderRequest(req, store, ctx) {
    const url = new URL(req.url);
    const basePath = (ctx.basePath ?? '').replace(/\/+$/, '');
    let path = url.pathname;
    if (basePath) {
        if (path !== basePath && !path.startsWith(`${basePath}/`))
            return null;
        path = path.slice(basePath.length) || '/';
    }
    if (path.length > 1)
        path = path.replace(/\/+$/, '');
    const method = req.method.toUpperCase();
    const scope = ctx.actorId ? { actorId: ctx.actorId } : undefined;
    try {
        if (path === '/providers') {
            if (method === 'GET') {
                const providers = await store.listProviders(scope);
                return jsonResponse({ providers });
            }
            if (method === 'POST') {
                requireManage(ctx);
                const body = await readJsonBody(req);
                return jsonResponse(await store.createProvider(body, scope), 201);
            }
            return jsonResponse({ error: '不支持的请求方法。' }, 405);
        }
        const providerMatch = /^\/providers\/([^/]+)$/.exec(path);
        if (providerMatch?.[1]) {
            const id = decodeSegment(providerMatch[1]);
            if (method === 'PATCH') {
                requireManage(ctx);
                const body = await readJsonBody(req);
                return jsonResponse(await store.updateProvider(id, body, scope));
            }
            if (method === 'DELETE') {
                requireManage(ctx);
                return jsonResponse(await store.deleteProvider(id, scope));
            }
            return jsonResponse({ error: '不支持的请求方法。' }, 405);
        }
        const providerKeysMatch = /^\/providers\/([^/]+)\/keys$/.exec(path);
        if (providerKeysMatch?.[1]) {
            if (method !== 'POST')
                return jsonResponse({ error: '不支持的请求方法。' }, 405);
            requireManage(ctx);
            const providerId = decodeSegment(providerKeysMatch[1]);
            const body = await readJsonBody(req);
            return jsonResponse(await store.createKey(providerId, body, scope), 201);
        }
        const keyTestMatch = /^\/keys\/([^/]+)\/test$/.exec(path);
        if (keyTestMatch?.[1]) {
            if (method !== 'POST')
                return jsonResponse({ error: '不支持的请求方法。' }, 405);
            requireManage(ctx);
            const keyId = decodeSegment(keyTestMatch[1]);
            const body = await readOptionalJsonBody(req);
            const modelId = optionalStringField(body.modelId, 'modelId') ?? undefined;
            return jsonResponse(await store.testKey(keyId, modelId, scope, ctx.fetcher));
        }
        const keyMatch = /^\/keys\/([^/]+)$/.exec(path);
        if (keyMatch?.[1]) {
            const keyId = decodeSegment(keyMatch[1]);
            if (method === 'PATCH') {
                requireManage(ctx);
                const body = await readJsonBody(req);
                return jsonResponse(await store.updateKey(keyId, body, scope));
            }
            if (method === 'DELETE') {
                requireManage(ctx);
                return jsonResponse(await store.deleteKey(keyId, scope));
            }
            return jsonResponse({ error: '不支持的请求方法。' }, 405);
        }
        if (path === '/models/discover') {
            if (method !== 'POST')
                return jsonResponse({ error: '不支持的请求方法。' }, 405);
            requireManage(ctx);
            const body = await readJsonBody(req);
            const models = await store.discoverModels(body, scope, ctx.fetcher);
            return jsonResponse({ models });
        }
        if (path === '/test') {
            if (method !== 'POST')
                return jsonResponse({ error: '不支持的请求方法。' }, 405);
            requireManage(ctx);
            const body = await readJsonBody(req);
            return jsonResponse(await store.testConnection(body, scope, ctx.fetcher));
        }
        if (path === '/routes') {
            if (method !== 'GET')
                return jsonResponse({ error: '不支持的请求方法。' }, 405);
            const routes = await store.listRoutes(scope);
            return jsonResponse({ routes });
        }
        const routeMatch = /^\/routes\/([^/]+)$/.exec(path);
        if (routeMatch?.[1]) {
            const feature = decodeSegment(routeMatch[1]);
            if (method === 'PUT' || method === 'PATCH') {
                requireManage(ctx);
                const body = await readJsonBody(req);
                const keyId = optionalStringField(body.key_id, 'key_id');
                const modelId = optionalStringField(body.model_id, 'model_id');
                const fallbackKeyId = body.fallback_key_id !== undefined
                    ? optionalStringField(body.fallback_key_id, 'fallback_key_id')
                    : undefined;
                const fallbackModelId = body.fallback_model_id !== undefined
                    ? optionalStringField(body.fallback_model_id, 'fallback_model_id')
                    : undefined;
                const enabled = optionalBooleanField(body.enabled, 'enabled');
                return jsonResponse(await store.setRoute(feature, {
                    key_id: keyId,
                    model_id: modelId,
                    ...(fallbackKeyId !== undefined ? { fallback_key_id: fallbackKeyId } : {}),
                    ...(fallbackModelId !== undefined ? { fallback_model_id: fallbackModelId } : {}),
                    ...(enabled !== undefined ? { enabled } : {}),
                }, scope));
            }
            if (method === 'DELETE') {
                requireManage(ctx);
                return jsonResponse(await store.deleteRoute(feature));
            }
            return jsonResponse({ error: '不支持的请求方法。' }, 405);
        }
        if (path === '/usage') {
            if (method !== 'GET')
                return jsonResponse({ error: '不支持的请求方法。' }, 405);
            const rawDays = url.searchParams.get('days');
            let days = 7;
            if (rawDays !== null && rawDays.trim() !== '') {
                const parsed = Number(rawDays);
                if (!Number.isFinite(parsed)) {
                    throw new AiProviderError(400, 'VALIDATION_ERROR', 'days 参数必须是数字。');
                }
                days = Math.min(90, Math.max(1, Math.floor(parsed)));
            }
            const prefix = url.searchParams.get('prefix')?.trim() || undefined;
            return jsonResponse(await store.getUsageSummary(days, prefix, scope));
        }
        return null;
    }
    catch (err) {
        if (err instanceof AiProviderError) {
            return jsonResponse({ error: err.message, code: err.code }, err.status);
        }
        return jsonResponse({ error: '服务内部错误。', code: 'INTERNAL_ERROR' }, 500);
    }
}
