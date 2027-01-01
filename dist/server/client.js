import { inferProtocolForModel, isAiProtocol, } from '../core/index.js';
import { validateProviderUrl } from './ssrf.js';
const ALLOWED_IMAGE_MIMES = new Set([
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif',
]);
const ERROR_BODY_MAX_BYTES = 4096;
const JSON_SYSTEM_CONTRACT = 'Return only valid JSON with no markdown fences or extra commentary.';
export class AiInvokeError extends Error {
    status;
    code;
    retryable;
    constructor(status, code, message, retryable = false) {
        super(message);
        this.name = 'AiInvokeError';
        this.status = status;
        this.code = code;
        this.retryable = retryable;
    }
}
function redactSecret(message, secret) {
    if (!secret)
        return message;
    return message.split(secret).join('[REDACTED]');
}
function redactApiKey(message, rawKey) {
    return redactSecret(redactSecret(message, rawKey), rawKey.trim());
}
function joinParts(parts) {
    if (!parts)
        return '';
    return parts.map((part) => (typeof part.text === 'string' ? part.text : '')).join('');
}
function toNonNegInt(value) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
        return undefined;
    return Math.floor(value);
}
function normalizeUsage(protocol, rawUsage) {
    if (!rawUsage)
        return undefined;
    let inputTokens;
    let outputTokens;
    let cachedTokens;
    let totalTokens;
    switch (protocol) {
        case 'openai_responses': {
            inputTokens = toNonNegInt(rawUsage.input_tokens);
            outputTokens = toNonNegInt(rawUsage.output_tokens);
            const details = rawUsage.input_tokens_details;
            if (details && typeof details === 'object') {
                cachedTokens = toNonNegInt(details.cached_tokens);
            }
            totalTokens = toNonNegInt(rawUsage.total_tokens);
            break;
        }
        case 'anthropic_messages': {
            inputTokens = toNonNegInt(rawUsage.input_tokens);
            outputTokens = toNonNegInt(rawUsage.output_tokens);
            cachedTokens = toNonNegInt(rawUsage.cache_read_input_tokens);
            totalTokens = toNonNegInt(rawUsage.total_tokens);
            break;
        }
        case 'gemini_v1beta': {
            inputTokens = toNonNegInt(rawUsage.promptTokenCount);
            outputTokens = toNonNegInt(rawUsage.candidatesTokenCount);
            cachedTokens = toNonNegInt(rawUsage.cachedContentTokenCount);
            totalTokens = toNonNegInt(rawUsage.totalTokenCount);
            break;
        }
        case 'openai_chat': {
            inputTokens = toNonNegInt(rawUsage.prompt_tokens) ?? toNonNegInt(rawUsage.input_tokens);
            outputTokens = toNonNegInt(rawUsage.completion_tokens) ?? toNonNegInt(rawUsage.output_tokens);
            const details = rawUsage.prompt_tokens_details;
            if (details && typeof details === 'object') {
                cachedTokens = toNonNegInt(details.cached_tokens);
            }
            totalTokens = toNonNegInt(rawUsage.total_tokens);
            break;
        }
    }
    if (inputTokens === undefined &&
        outputTokens === undefined &&
        cachedTokens === undefined &&
        totalTokens === undefined) {
        return undefined;
    }
    const normalizedInput = inputTokens ?? 0;
    const normalizedOutput = outputTokens ?? 0;
    const result = {
        inputTokens: normalizedInput,
        outputTokens: normalizedOutput,
        totalTokens: totalTokens ?? normalizedInput + normalizedOutput,
    };
    if (cachedTokens !== undefined) {
        result.cachedTokens = cachedTokens;
    }
    return result;
}
async function readBoundedErrorBody(res, maxBytes = ERROR_BODY_MAX_BYTES) {
    if (!res.body)
        return '';
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
        while (total < maxBytes) {
            const { value, done } = await reader.read();
            if (done || !value)
                break;
            const remaining = maxBytes - total;
            if (value.byteLength > remaining) {
                chunks.push(value.slice(0, remaining));
                total += remaining;
                break;
            }
            chunks.push(value);
            total += value.byteLength;
        }
    }
    catch {
        // Ignore body read errors while diagnosing upstream HTTP failures.
    }
    finally {
        await reader.cancel().catch(() => { });
    }
    if (total === 0)
        return '';
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return new TextDecoder().decode(merged);
}
function extractUpstreamErrorInfo(rawBody, rawApiKey) {
    const trimmed = rawBody.trim();
    if (!trimmed)
        return { message: '', haystack: '' };
    const parts = [];
    let message = '';
    try {
        const parsed = JSON.parse(trimmed);
        const obj = Array.isArray(parsed)
            ? (parsed[0] && typeof parsed[0] === 'object' ? parsed[0] : null)
            : parsed && typeof parsed === 'object'
                ? parsed
                : null;
        if (obj) {
            const errField = obj.error;
            if (errField && typeof errField === 'object' && !Array.isArray(errField)) {
                const errObj = errField;
                if (typeof errObj.message === 'string') {
                    message = errObj.message;
                    parts.push(errObj.message);
                }
                if (typeof errObj.code === 'string' || typeof errObj.code === 'number') {
                    parts.push(String(errObj.code));
                }
                if (typeof errObj.type === 'string')
                    parts.push(errObj.type);
                if (typeof errObj.status === 'string')
                    parts.push(errObj.status);
            }
            else if (typeof errField === 'string') {
                message = errField;
                parts.push(errField);
            }
            if (!message && typeof obj.message === 'string') {
                message = obj.message;
                parts.push(obj.message);
            }
            if (typeof obj.code === 'string' || typeof obj.code === 'number') {
                parts.push(String(obj.code));
            }
            if (typeof obj.type === 'string')
                parts.push(obj.type);
        }
    }
    catch {
        if (!/^<(?:!doctype|html|head|body)\b/i.test(trimmed)) {
            message = trimmed.replace(/\s+/g, ' ');
            parts.push(message);
        }
    }
    const redactedMsg = redactApiKey(message.replace(/\s+/g, ' ').trim(), rawApiKey).slice(0, 200);
    const haystack = redactApiKey(parts.join(' '), rawApiKey).toLowerCase();
    return { message: redactedMsg, haystack };
}
function diagnoseUpstreamError(status, rawBody, rawApiKey) {
    const { message, haystack } = extractUpstreamErrorInfo(rawBody, rawApiKey);
    let code = 'UPSTREAM_ERROR';
    let label = '模型请求失败';
    let retryable = false;
    if (status === 401 || status === 403) {
        code = 'AUTH_ERROR';
        label = '密钥无效或无权限';
    }
    else if (status === 402 ||
        /insufficient_quota|quota_exceeded|billing|insufficient_balance|credit|balance/i.test(haystack)) {
        code = 'INSUFFICIENT_QUOTA';
        label = '余额不足';
    }
    else if (status === 404 ||
        /model_not_found|does not exist|unknown model|invalid model/i.test(haystack)) {
        code = 'MODEL_NOT_FOUND';
        label = '模型不存在';
    }
    else if (status === 429) {
        code = 'RATE_LIMITED';
        label = '触发限流';
        retryable = true;
    }
    else if (status === 400) {
        code = 'BAD_REQUEST';
        label = '参数或协议不匹配';
    }
    else if (status >= 500) {
        code = 'UPSTREAM_5XX';
        label = '上游服务异常';
        retryable = true;
    }
    const fullMessage = message ? `${label} (${status})：${message}` : `${label} (${status})。`;
    return new AiInvokeError(status, code, fullMessage, retryable);
}
function composeAbortSignal(timeoutMs, externalSignal) {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    if (!externalSignal) {
        return { signal: timeoutSignal, cleanup: () => { } };
    }
    if (typeof AbortSignal.any === 'function') {
        return {
            signal: AbortSignal.any([externalSignal, timeoutSignal]),
            cleanup: () => { },
        };
    }
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort(externalSignal.reason);
    const onTimeoutAbort = () => controller.abort(timeoutSignal.reason);
    if (externalSignal.aborted) {
        controller.abort(externalSignal.reason);
    }
    else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    if (timeoutSignal.aborted) {
        controller.abort(timeoutSignal.reason);
    }
    else {
        timeoutSignal.addEventListener('abort', onTimeoutAbort, { once: true });
    }
    return {
        signal: controller.signal,
        cleanup: () => {
            externalSignal.removeEventListener('abort', onExternalAbort);
            timeoutSignal.removeEventListener('abort', onTimeoutAbort);
        },
    };
}
function inferImageMimeFromUrl(url) {
    try {
        const pathname = new URL(url).pathname.toLowerCase();
        if (pathname.endsWith('.png'))
            return 'image/png';
        if (pathname.endsWith('.jpg') || pathname.endsWith('.jpeg'))
            return 'image/jpeg';
        if (pathname.endsWith('.webp'))
            return 'image/webp';
        if (pathname.endsWith('.gif'))
            return 'image/gif';
    }
    catch {
        return undefined;
    }
    return undefined;
}
function validateImageUrl(url) {
    const checked = validateProviderUrl(url);
    if (!checked.ok) {
        throw new AiInvokeError(400, 'INVALID_IMAGE_URL', `图片地址无效：${checked.error}`, false);
    }
    return checked.normalizedUrl;
}
function validateImageBase64(mediaType, data) {
    const normalizedMime = mediaType.trim().toLowerCase();
    if (!ALLOWED_IMAGE_MIMES.has(normalizedMime)) {
        throw new AiInvokeError(400, 'INVALID_IMAGE_MIME', `不支持的图片 MIME 类型：${mediaType || '(empty)'}。`, false);
    }
    const trimmedData = data.trim();
    if (!trimmedData) {
        throw new AiInvokeError(400, 'INVALID_IMAGE_DATA', '图片 Base64 数据不能为空。', false);
    }
    return { mediaType: normalizedMime, data: trimmedData };
}
function buildConversation(options) {
    const systemParts = [];
    if (options.systemPrompt?.trim())
        systemParts.push(options.systemPrompt.trim());
    const turns = [];
    if (options.messages && options.messages.length > 0) {
        for (const msg of options.messages) {
            if (msg.role === 'system') {
                if (typeof msg.content === 'string') {
                    if (msg.content.trim())
                        systemParts.push(msg.content.trim());
                }
                else {
                    if (msg.content.length === 0) {
                        throw new AiInvokeError(400, 'VALIDATION_ERROR', '消息内容不能为空。', false);
                    }
                    const texts = [];
                    for (const part of msg.content) {
                        if (part.type !== 'text') {
                            throw new AiInvokeError(400, 'VALIDATION_ERROR', '系统消息仅支持文本内容。', false);
                        }
                        if (part.text.trim())
                            texts.push(part.text.trim());
                    }
                    if (texts.length > 0)
                        systemParts.push(texts.join('\n'));
                }
            }
            else {
                if (Array.isArray(msg.content) && msg.content.length === 0) {
                    throw new AiInvokeError(400, 'VALIDATION_ERROR', '消息内容不能为空。', false);
                }
                turns.push({ role: msg.role, content: msg.content });
            }
        }
    }
    else if (options.userPrompt !== undefined) {
        turns.push({ role: 'user', content: options.userPrompt });
    }
    if (turns.length === 0) {
        throw new AiInvokeError(400, 'VALIDATION_ERROR', '缺少模型输入消息。', false);
    }
    return {
        system: systemParts.length > 0 ? systemParts.join('\n\n') : undefined,
        turns,
    };
}
function translateOpenAiResponsesParts(role, parts) {
    return parts.map((part) => {
        if (part.type === 'text') {
            return { type: role === 'assistant' ? 'output_text' : 'input_text', text: part.text };
        }
        if (part.type === 'image_url') {
            const checkedUrl = validateImageUrl(part.url);
            const item = { type: 'input_image', image_url: checkedUrl };
            if (part.detail)
                item.detail = part.detail;
            return item;
        }
        const { mediaType, data } = validateImageBase64(part.mediaType, part.data);
        return { type: 'input_image', image_url: `data:${mediaType};base64,${data}` };
    });
}
function translateAnthropicParts(parts) {
    return parts.map((part) => {
        if (part.type === 'text') {
            return { type: 'text', text: part.text };
        }
        if (part.type === 'image_url') {
            const checkedUrl = validateImageUrl(part.url);
            return { type: 'image', source: { type: 'url', url: checkedUrl } };
        }
        const { mediaType, data } = validateImageBase64(part.mediaType, part.data);
        return {
            type: 'image',
            source: { type: 'base64', media_type: mediaType, data },
        };
    });
}
function translateGeminiParts(parts) {
    return parts.map((part) => {
        if (part.type === 'text') {
            return { text: part.text };
        }
        if (part.type === 'image_url') {
            const checkedUrl = validateImageUrl(part.url);
            const mimeType = inferImageMimeFromUrl(checkedUrl);
            return {
                fileData: mimeType ? { fileUri: checkedUrl, mimeType } : { fileUri: checkedUrl },
            };
        }
        const { mediaType, data } = validateImageBase64(part.mediaType, part.data);
        return { inlineData: { mimeType: mediaType, data } };
    });
}
function translateOpenAiChatParts(parts) {
    return parts.map((part) => {
        if (part.type === 'text') {
            return { type: 'text', text: part.text };
        }
        if (part.type === 'image_url') {
            const checkedUrl = validateImageUrl(part.url);
            const imageUrl = { url: checkedUrl };
            if (part.detail)
                imageUrl.detail = part.detail;
            return { type: 'image_url', image_url: imageUrl };
        }
        const { mediaType, data } = validateImageBase64(part.mediaType, part.data);
        return {
            type: 'image_url',
            image_url: { url: `data:${mediaType};base64,${data}` },
        };
    });
}
function prepareProtocolRequest(options, extra) {
    const apiKey = options.apiKey.trim();
    if (!apiKey)
        throw new AiInvokeError(400, 'VALIDATION_ERROR', 'API Key 不能为空。', false);
    const model = options.model.trim();
    if (!model)
        throw new AiInvokeError(400, 'VALIDATION_ERROR', '模型 ID 不能为空。', false);
    if (!isAiProtocol(options.protocol)) {
        throw new AiInvokeError(400, 'VALIDATION_ERROR', '模型协议不受支持。', false);
    }
    const urlOpts = {
        allowLocal: options.allowLocal,
        allowedHosts: options.allowedHosts,
    };
    const validated = validateProviderUrl(options.baseUrl, urlOpts);
    if (!validated.ok)
        throw new AiInvokeError(400, 'INVALID_URL', validated.error, false);
    const root = validated.normalizedUrl.replace(/\/v1(?:beta)?$/i, '');
    const { system: baseSystem, turns } = buildConversation(options);
    const needsJsonContract = Boolean(extra?.json) &&
        (options.protocol === 'anthropic_messages' ||
            options.protocol === 'openai_chat' ||
            (options.protocol === 'openai_responses' && !extra?.jsonSchema));
    const system = needsJsonContract
        ? baseSystem
            ? `${baseSystem}\n\n${JSON_SYSTEM_CONTRACT}`
            : JSON_SYSTEM_CONTRACT
        : baseSystem;
    const headers = new Headers({ 'Content-Type': 'application/json' });
    const maxTokens = options.test ? 16 : options.maxTokens;
    let path;
    let body;
    switch (options.protocol) {
        case 'openai_responses': {
            path = '/v1/responses';
            headers.set('Authorization', `Bearer ${apiKey}`);
            const firstTurn = turns[0];
            const input = turns.length === 1 && firstTurn?.role === 'user' && typeof firstTurn.content === 'string'
                ? firstTurn.content
                : turns.map((turn) => ({
                    role: turn.role,
                    content: typeof turn.content === 'string'
                        ? turn.content
                        : translateOpenAiResponsesParts(turn.role === 'assistant' ? 'assistant' : 'user', turn.content),
                }));
            body = { model, input };
            if (system)
                body.instructions = system;
            if (maxTokens !== undefined)
                body.max_output_tokens = maxTokens;
            if (options.temperature !== undefined)
                body.temperature = options.temperature;
            if (extra?.json) {
                body.text = {
                    format: extra.jsonSchema
                        ? {
                            type: 'json_schema',
                            name: extra.jsonSchema.name,
                            schema: extra.jsonSchema.schema,
                            strict: extra.jsonSchema.strict ?? true,
                        }
                        : { type: 'json_object' },
                };
            }
            if (extra?.stream)
                body.stream = true;
            break;
        }
        case 'anthropic_messages': {
            path = '/v1/messages';
            headers.set('x-api-key', apiKey);
            headers.set('anthropic-version', '2023-06-01');
            body = {
                model,
                max_tokens: maxTokens ?? 4096,
                messages: turns.map((turn) => ({
                    role: turn.role,
                    content: typeof turn.content === 'string'
                        ? turn.content
                        : translateAnthropicParts(turn.content),
                })),
            };
            if (system)
                body.system = system;
            if (options.temperature !== undefined)
                body.temperature = options.temperature;
            if (extra?.stream)
                body.stream = true;
            break;
        }
        case 'gemini_v1beta': {
            const method = extra?.stream ? ':streamGenerateContent?alt=sse' : ':generateContent';
            path = `/v1beta/models/${encodeURIComponent(model)}${method}`;
            headers.set('x-goog-api-key', apiKey);
            const generationConfig = {};
            if (maxTokens !== undefined)
                generationConfig.maxOutputTokens = maxTokens;
            if (options.temperature !== undefined)
                generationConfig.temperature = options.temperature;
            if (extra?.json)
                generationConfig.responseMimeType = 'application/json';
            body = {
                contents: turns.map((turn) => ({
                    role: turn.role === 'assistant' ? 'model' : 'user',
                    parts: typeof turn.content === 'string'
                        ? [{ text: turn.content }]
                        : translateGeminiParts(turn.content),
                })),
            };
            if (system)
                body.systemInstruction = { parts: [{ text: system }] };
            if (Object.keys(generationConfig).length > 0)
                body.generationConfig = generationConfig;
            break;
        }
        case 'openai_chat': {
            path = '/v1/chat/completions';
            headers.set('Authorization', `Bearer ${apiKey}`);
            const translatedTurns = turns.map((turn) => ({
                role: turn.role,
                content: typeof turn.content === 'string'
                    ? turn.content
                    : translateOpenAiChatParts(turn.content),
            }));
            const messages = system
                ? [{ role: 'system', content: system }, ...translatedTurns]
                : translatedTurns;
            body = { model, messages };
            if (maxTokens !== undefined)
                body.max_tokens = maxTokens;
            if (options.temperature !== undefined)
                body.temperature = options.temperature;
            if (extra?.json)
                body.response_format = { type: 'json_object' };
            if (extra?.stream) {
                body.stream = true;
                body.stream_options = { include_usage: true };
            }
            break;
        }
    }
    return { url: `${root}${path}`, headers, body, apiKey };
}
async function performModelFetch(prepared, options) {
    const timeoutMs = options.timeoutMs ?? 60000;
    const { signal, cleanup } = composeAbortSignal(timeoutMs, options.signal);
    let response;
    try {
        response = await (options.fetcher ?? fetch)(prepared.url, {
            method: 'POST',
            headers: prepared.headers,
            body: JSON.stringify(prepared.body),
            redirect: 'manual',
            signal,
        });
    }
    catch (err) {
        cleanup();
        if (options.signal?.aborted) {
            throw new AiInvokeError(0, 'ABORTED', '请求已取消。', false);
        }
        const detail = err instanceof Error ? redactApiKey(err.message, options.apiKey) : '网络异常';
        if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
            throw new AiInvokeError(0, 'TIMEOUT', `模型请求超时：${detail}`, true);
        }
        throw new AiInvokeError(0, 'NETWORK_ERROR', `模型请求失败：${detail}`, true);
    }
    cleanup();
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
        await response.body?.cancel().catch(() => { });
        throw new AiInvokeError(response.status, 'REDIRECT_BLOCKED', `模型请求被重定向拦截 (${response.status})。`, false);
    }
    if (!response.ok) {
        const errBody = await readBoundedErrorBody(response);
        throw diagnoseUpstreamError(response.status, errBody, options.apiKey);
    }
    return response;
}
async function executeInvoke(options, extra) {
    const prepared = prepareProtocolRequest(options, extra);
    const response = await performModelFetch(prepared, options);
    let parsedJson;
    try {
        parsedJson = await response.json();
    }
    catch {
        throw new AiInvokeError(response.status, 'INVALID_RESPONSE', '模型响应不是合法 JSON。', false);
    }
    if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
        throw new AiInvokeError(response.status, 'INVALID_RESPONSE', '模型响应格式无效。', false);
    }
    const data = parsedJson;
    let rawText = '';
    let usage;
    switch (options.protocol) {
        case 'openai_responses': {
            if (typeof data.output_text === 'string' && data.output_text) {
                rawText = data.output_text;
            }
            else if (Array.isArray(data.output)) {
                const parts = data.output.flatMap((item) => {
                    if (!item || typeof item !== 'object')
                        return [];
                    const record = item;
                    if (record.type !== undefined && record.type !== 'message')
                        return [];
                    if (!Array.isArray(record.content))
                        return [];
                    return record.content.filter((part) => {
                        if (!part || typeof part !== 'object')
                            return false;
                        const p = part;
                        return p.type === undefined || p.type === 'output_text';
                    });
                });
                rawText = joinParts(parts);
            }
            if (data.usage && typeof data.usage === 'object') {
                usage = data.usage;
            }
            break;
        }
        case 'anthropic_messages': {
            if (Array.isArray(data.content)) {
                const parts = data.content.filter((part) => {
                    if (!part || typeof part !== 'object')
                        return false;
                    const p = part;
                    return p.type === undefined || p.type === 'text';
                });
                rawText = joinParts(parts);
            }
            if (data.usage && typeof data.usage === 'object') {
                usage = data.usage;
            }
            break;
        }
        case 'gemini_v1beta': {
            const candidates = data.candidates;
            const parts = candidates?.[0]?.content?.parts?.filter((part) => part.thought !== true);
            rawText = joinParts(parts);
            if (data.usageMetadata && typeof data.usageMetadata === 'object') {
                usage = data.usageMetadata;
            }
            break;
        }
        case 'openai_chat': {
            const choices = data.choices;
            const content = choices?.[0]?.message?.content;
            rawText = typeof content === 'string' ? content : '';
            if (data.usage && typeof data.usage === 'object') {
                usage = data.usage;
            }
            break;
        }
    }
    const text = rawText.trim();
    if (!text || text.includes(prepared.apiKey) || text.includes(options.apiKey)) {
        throw new AiInvokeError(response.status, 'INVALID_RESPONSE', '模型响应内容无效。', false);
    }
    const normalizedUsage = normalizeUsage(options.protocol, usage);
    const result = { text, rawStatus: response.status };
    if (usage)
        result.usage = usage;
    if (normalizedUsage)
        result.normalizedUsage = normalizedUsage;
    return result;
}
export async function invokeModel(options) {
    return executeInvoke(options);
}
function findBalancedJsonSpan(text, startIdx) {
    const opener = text[startIdx];
    if (opener !== '{' && opener !== '[')
        return null;
    const closer = opener === '{' ? '}' : ']';
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = startIdx; i < text.length; i += 1) {
        const ch = text[i];
        if (inString) {
            if (escaped) {
                escaped = false;
            }
            else if (ch === '\\') {
                escaped = true;
            }
            else if (ch === '"') {
                inString = false;
            }
            continue;
        }
        if (ch === '"') {
            inString = true;
        }
        else if (ch === opener) {
            depth += 1;
        }
        else if (ch === closer) {
            depth -= 1;
            if (depth === 0)
                return text.slice(startIdx, i + 1);
        }
    }
    return null;
}
function extractJsonFromText(text) {
    const trimmed = text.trim();
    if (!trimmed)
        throw new Error('响应为空。');
    try {
        return JSON.parse(trimmed);
    }
    catch {
        // Fall through to fenced and balanced extraction.
    }
    const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
    let match;
    while ((match = fenceRe.exec(trimmed)) !== null) {
        const candidate = match[1]?.trim();
        if (!candidate)
            continue;
        try {
            return JSON.parse(candidate);
        }
        catch {
            // Keep scanning other fenced blocks.
        }
    }
    for (let i = 0; i < trimmed.length; i += 1) {
        const ch = trimmed[i];
        if (ch !== '{' && ch !== '[')
            continue;
        const span = findBalancedJsonSpan(trimmed, i);
        if (!span)
            continue;
        try {
            return JSON.parse(span);
        }
        catch {
            // Try next opening brace/bracket.
        }
    }
    throw new Error('未能从模型响应中解析出合法 JSON。');
}
export async function invokeJson(options) {
    const maxRetries = Math.max(0, options.maxFormatRetries ?? 1);
    const baseMessages = options.messages && options.messages.length > 0
        ? [...options.messages]
        : options.userPrompt !== undefined
            ? [{ role: 'user', content: options.userPrompt }]
            : [];
    let currentMessages = baseMessages;
    let lastError;
    let lastRawStatus = 0;
    const emitAttempt = (event) => {
        try {
            options.onAttempt?.(event);
        }
        catch {
            // Telemetry callbacks must never break inference.
        }
    };
    for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
        const attemptStart = Date.now();
        let result;
        try {
            result = await executeInvoke({
                ...options,
                userPrompt: undefined,
                messages: currentMessages,
            }, { json: true, jsonSchema: options.jsonSchema });
        }
        catch (err) {
            emitAttempt({
                model: options.model,
                protocol: options.protocol,
                attempt,
                ok: false,
                latencyMs: Date.now() - attemptStart,
                errorCode: err instanceof AiInvokeError ? err.code : 'UNKNOWN_ERROR',
            });
            throw err;
        }
        lastRawStatus = result.rawStatus;
        try {
            const parsed = extractJsonFromText(result.text);
            const data = options.validate ? options.validate(parsed) : parsed;
            emitAttempt({
                model: options.model,
                protocol: options.protocol,
                attempt,
                ok: true,
                latencyMs: Date.now() - attemptStart,
                ...(result.normalizedUsage ? { usage: result.normalizedUsage } : {}),
            });
            const out = {
                data,
                text: result.text,
                rawStatus: result.rawStatus,
                attempts: attempt,
            };
            if (result.usage)
                out.usage = result.usage;
            if (result.normalizedUsage)
                out.normalizedUsage = result.normalizedUsage;
            return out;
        }
        catch (err) {
            lastError = err;
            emitAttempt({
                model: options.model,
                protocol: options.protocol,
                attempt,
                ok: false,
                latencyMs: Date.now() - attemptStart,
                ...(result.normalizedUsage ? { usage: result.normalizedUsage } : {}),
                errorCode: 'INVALID_JSON',
            });
            if (attempt <= maxRetries) {
                const reason = err instanceof Error ? redactApiKey(err.message, options.apiKey).slice(0, 200) : '格式错误';
                currentMessages = [
                    ...currentMessages,
                    { role: 'assistant', content: result.text },
                    {
                        role: 'user',
                        content: `Your previous response could not be parsed or validated as required JSON (${reason}). Reply with strictly valid JSON only.`,
                    },
                ];
            }
        }
    }
    const detail = lastError instanceof Error ? redactApiKey(lastError.message, options.apiKey) : 'JSON 格式无效';
    throw new AiInvokeError(lastRawStatus, 'INVALID_JSON', `JSON 输出解析或校验失败：${detail}`, false);
}
function longestSecretPrefixSuffix(text, secrets) {
    let maxLen = 0;
    for (const secret of secrets) {
        const limit = Math.min(text.length, secret.length - 1);
        for (let len = limit; len > maxLen; len -= 1) {
            if (text.endsWith(secret.slice(0, len))) {
                maxLen = len;
                break;
            }
        }
    }
    return maxLen;
}
function createStreamingRedactor(rawKey) {
    const unique = new Set();
    if (rawKey)
        unique.add(rawKey);
    const trimmed = rawKey.trim();
    if (trimmed)
        unique.add(trimmed);
    const secrets = [...unique].sort((a, b) => b.length - a.length);
    let pending = '';
    const replaceAll = (input) => {
        let out = input;
        for (const secret of secrets) {
            if (out.includes(secret))
                out = out.split(secret).join('[REDACTED]');
        }
        return out;
    };
    return {
        push(chunk) {
            if (!chunk)
                return '';
            pending = replaceAll(pending + chunk);
            const holdLen = secrets.length > 0 ? longestSecretPrefixSuffix(pending, secrets) : 0;
            const emitEnd = pending.length - holdLen;
            if (emitEnd <= 0)
                return '';
            const emitted = pending.slice(0, emitEnd);
            pending = pending.slice(emitEnd);
            return emitted;
        },
        flush() {
            if (!pending)
                return '';
            const out = replaceAll(pending);
            pending = '';
            return out;
        },
    };
}
export async function* streamModel(options) {
    const prepared = prepareProtocolRequest(options, { stream: true });
    const timeoutMs = options.timeoutMs ?? 60000;
    const { signal, cleanup } = composeAbortSignal(timeoutMs, options.signal);
    let response;
    try {
        response = await (options.fetcher ?? fetch)(prepared.url, {
            method: 'POST',
            headers: prepared.headers,
            body: JSON.stringify(prepared.body),
            redirect: 'manual',
            signal,
        });
    }
    catch (err) {
        cleanup();
        if (options.signal?.aborted) {
            throw new AiInvokeError(0, 'ABORTED', '请求已取消。', false);
        }
        const detail = err instanceof Error ? redactApiKey(err.message, options.apiKey) : '网络异常';
        if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
            throw new AiInvokeError(0, 'TIMEOUT', `模型请求超时：${detail}`, true);
        }
        throw new AiInvokeError(0, 'NETWORK_ERROR', `模型请求失败：${detail}`, true);
    }
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
        cleanup();
        await response.body?.cancel().catch(() => { });
        throw new AiInvokeError(response.status, 'REDIRECT_BLOCKED', `模型请求被重定向拦截 (${response.status})。`, false);
    }
    if (!response.ok) {
        cleanup();
        const errBody = await readBoundedErrorBody(response);
        throw diagnoseUpstreamError(response.status, errBody, options.apiKey);
    }
    if (!response.body) {
        cleanup();
        throw new AiInvokeError(response.status, 'INVALID_RESPONSE', '模型流式响应体为空。', false);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const redactor = createStreamingRedactor(options.apiKey);
    let sseBuffer = '';
    let fullText = '';
    let lastUsage;
    const anthropicUsage = {};
    const processEventBlock = (rawBlock) => {
        const dataLines = [];
        for (const line of rawBlock.split('\n')) {
            if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trimStart());
            }
        }
        if (dataLines.length === 0)
            return { textDelta: '' };
        const payload = dataLines.join('\n').trim();
        if (!payload || payload === '[DONE]')
            return { textDelta: '' };
        let evt;
        try {
            const parsed = JSON.parse(payload);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
                return { textDelta: '' };
            evt = parsed;
        }
        catch {
            return { textDelta: '' };
        }
        let textDelta = '';
        let usage;
        switch (options.protocol) {
            case 'openai_responses': {
                if (evt.type === 'response.output_text.delta' && typeof evt.delta === 'string') {
                    textDelta = evt.delta;
                }
                const respObj = evt.response && typeof evt.response === 'object'
                    ? evt.response
                    : undefined;
                const rawUsage = respObj?.usage && typeof respObj.usage === 'object'
                    ? respObj.usage
                    : evt.usage && typeof evt.usage === 'object'
                        ? evt.usage
                        : undefined;
                usage = normalizeUsage(options.protocol, rawUsage);
                break;
            }
            case 'anthropic_messages': {
                if (evt.type === 'content_block_delta') {
                    const delta = evt.delta && typeof evt.delta === 'object'
                        ? evt.delta
                        : undefined;
                    if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
                        textDelta = delta.text;
                    }
                }
                else if (evt.type === 'message_start') {
                    const message = evt.message && typeof evt.message === 'object'
                        ? evt.message
                        : undefined;
                    if (message?.usage && typeof message.usage === 'object') {
                        Object.assign(anthropicUsage, message.usage);
                        usage = normalizeUsage(options.protocol, anthropicUsage);
                    }
                }
                else if (evt.type === 'message_delta') {
                    if (evt.usage && typeof evt.usage === 'object') {
                        Object.assign(anthropicUsage, evt.usage);
                        usage = normalizeUsage(options.protocol, anthropicUsage);
                    }
                }
                break;
            }
            case 'gemini_v1beta': {
                const candidates = evt.candidates;
                const parts = candidates?.[0]?.content?.parts?.filter((part) => part.thought !== true);
                textDelta = joinParts(parts);
                if (evt.usageMetadata && typeof evt.usageMetadata === 'object') {
                    usage = normalizeUsage(options.protocol, evt.usageMetadata);
                }
                break;
            }
            case 'openai_chat': {
                const choices = evt.choices;
                const content = choices?.[0]?.delta?.content;
                if (typeof content === 'string')
                    textDelta = content;
                if (evt.usage && typeof evt.usage === 'object') {
                    usage = normalizeUsage(options.protocol, evt.usage);
                }
                break;
            }
        }
        return usage ? { textDelta, usage } : { textDelta };
    };
    try {
        while (true) {
            let chunk;
            try {
                chunk = await reader.read();
            }
            catch (err) {
                if (options.signal?.aborted) {
                    throw new AiInvokeError(0, 'ABORTED', '请求已取消。', false);
                }
                const detail = err instanceof Error ? redactApiKey(err.message, options.apiKey) : '流读取异常';
                if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
                    throw new AiInvokeError(0, 'TIMEOUT', `模型流式响应超时：${detail}`, true);
                }
                throw new AiInvokeError(0, 'NETWORK_ERROR', `模型流式响应中断：${detail}`, true);
            }
            if (chunk.done)
                break;
            if (!chunk.value)
                continue;
            sseBuffer = (sseBuffer + decoder.decode(chunk.value, { stream: true })).replace(/\r\n/g, '\n');
            let boundaryIdx = sseBuffer.indexOf('\n\n');
            while (boundaryIdx !== -1) {
                const rawBlock = sseBuffer.slice(0, boundaryIdx);
                sseBuffer = sseBuffer.slice(boundaryIdx + 2);
                const parsed = processEventBlock(rawBlock);
                if (parsed.textDelta) {
                    const safeText = redactor.push(parsed.textDelta);
                    if (safeText) {
                        fullText += safeText;
                        yield { type: 'delta', text: safeText };
                    }
                }
                if (parsed.usage) {
                    lastUsage = parsed.usage;
                    yield { type: 'usage', usage: parsed.usage };
                }
                boundaryIdx = sseBuffer.indexOf('\n\n');
            }
        }
        sseBuffer = (sseBuffer + decoder.decode()).replace(/\r\n/g, '\n');
        const tail = sseBuffer.trim();
        if (tail) {
            const parsed = processEventBlock(tail);
            if (parsed.textDelta) {
                const safeText = redactor.push(parsed.textDelta);
                if (safeText) {
                    fullText += safeText;
                    yield { type: 'delta', text: safeText };
                }
            }
            if (parsed.usage) {
                lastUsage = parsed.usage;
                yield { type: 'usage', usage: parsed.usage };
            }
        }
        const flushed = redactor.flush();
        if (flushed) {
            fullText += flushed;
            yield { type: 'delta', text: flushed };
        }
        const doneChunk = lastUsage
            ? { type: 'done', text: fullText, usage: lastUsage }
            : { type: 'done', text: fullText };
        yield doneChunk;
    }
    finally {
        cleanup();
        await reader.cancel().catch(() => { });
    }
}
export function createSseResponse(stream) {
    const encoder = new TextEncoder();
    const body = new ReadableStream({
        async start(controller) {
            try {
                for await (const chunk of stream) {
                    controller.enqueue(encoder.encode(`event: ${chunk.type}\ndata: ${JSON.stringify(chunk)}\n\n`));
                }
                controller.close();
            }
            catch (err) {
                const payload = err instanceof AiInvokeError
                    ? { type: 'error', message: err.message, code: err.code, retryable: err.retryable }
                    : {
                        type: 'error',
                        message: err instanceof Error ? err.message : '流式响应异常。',
                    };
                controller.enqueue(encoder.encode(`event: error\ndata: ${JSON.stringify(payload)}\n\n`));
                controller.close();
            }
        },
        async cancel() {
            await stream.return?.(undefined).catch(() => { });
        },
    });
    return new Response(body, {
        status: 200,
        headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-store',
            Connection: 'keep-alive',
        },
    });
}
export async function invokeWithFallback(targets, options) {
    if (targets.length === 0) {
        throw new AiInvokeError(0, 'NO_TARGET', '没有可用的模型调用目标。', false);
    }
    const start = Date.now();
    const shouldRetryTransient = options.retryTransient !== false;
    const retryDelayMs = Math.max(0, options.retryDelayMs ?? 250);
    const { retryTransient: _rt, retryDelayMs: _rd, onAttempt, ...invokeOpts } = options;
    const emitAttempt = (event) => {
        try {
            onAttempt?.(event);
        }
        catch {
            // Telemetry callbacks must never break inference.
        }
    };
    let lastError;
    for (let idx = 0; idx < targets.length; idx += 1) {
        const target = targets[idx];
        const maxAttempts = shouldRetryTransient ? 2 : 1;
        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
            const attemptStart = Date.now();
            try {
                const result = await invokeModel({
                    ...invokeOpts,
                    baseUrl: target.baseUrl,
                    apiKey: target.apiKey,
                    model: target.model,
                    protocol: target.protocol,
                });
                emitAttempt({
                    target,
                    model: target.model,
                    protocol: target.protocol,
                    attempt,
                    ok: true,
                    latencyMs: Date.now() - attemptStart,
                    ...(result.normalizedUsage ? { usage: result.normalizedUsage } : {}),
                });
                return {
                    ...result,
                    resolved: target,
                    usedFallback: idx > 0,
                    latencyMs: Date.now() - start,
                };
            }
            catch (err) {
                emitAttempt({
                    target,
                    model: target.model,
                    protocol: target.protocol,
                    attempt,
                    ok: false,
                    latencyMs: Date.now() - attemptStart,
                    errorCode: err instanceof AiInvokeError ? err.code : 'UNKNOWN_ERROR',
                });
                if (options.signal?.aborted)
                    throw err;
                lastError = err;
                const isRetryable = err instanceof AiInvokeError && err.retryable;
                if (isRetryable && attempt < maxAttempts) {
                    if (retryDelayMs > 0) {
                        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
                    }
                    continue;
                }
                break;
            }
        }
    }
    throw lastError;
}
export async function discoverModels(options) {
    const apiKey = options.apiKey.trim();
    if (!apiKey)
        throw new Error('API Key 不能为空。');
    if (options.protocol !== undefined && !isAiProtocol(options.protocol)) {
        throw new Error('模型协议不受支持。');
    }
    const defaultProtocol = options.protocol ?? 'openai_chat';
    const validated = validateProviderUrl(options.baseUrl, {
        allowLocal: options.allowLocal,
        allowedHosts: options.allowedHosts,
    });
    if (!validated.ok)
        throw new Error(validated.error);
    const root = validated.normalizedUrl.replace(/\/v1(?:beta)?$/i, '');
    const fetcher = options.fetcher ?? fetch;
    const timeoutMs = options.timeoutMs ?? 15000;
    const deadline = Date.now() + timeoutMs;
    const sendGet = async (url, headers) => {
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) {
            throw new Error('拉取模型失败：请求超时。');
        }
        try {
            return await fetcher(url, {
                method: 'GET',
                headers,
                redirect: 'manual',
                signal: AbortSignal.timeout(remainingMs),
            });
        }
        catch (err) {
            const detail = err instanceof Error ? redactApiKey(err.message, options.apiKey) : '网络异常';
            throw new Error(`拉取模型失败：${detail}`);
        }
    };
    let response;
    if (defaultProtocol === 'gemini_v1beta') {
        const headers = new Headers({ 'x-goog-api-key': apiKey });
        response = await sendGet(`${root}/v1beta/models`, headers);
    }
    else if (defaultProtocol === 'anthropic_messages') {
        const headers = new Headers({
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
        });
        response = await sendGet(`${root}/v1/models`, headers);
        if (response.status === 401 || response.status === 403) {
            await response.body?.cancel().catch(() => { });
            const bearerHeaders = new Headers({ Authorization: `Bearer ${apiKey}` });
            response = await sendGet(`${root}/v1/models`, bearerHeaders);
        }
    }
    else {
        const headers = new Headers({ Authorization: `Bearer ${apiKey}` });
        response = await sendGet(`${root}/v1/models`, headers);
    }
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
        await response.body?.cancel().catch(() => { });
        throw new Error(`拉取模型被重定向拦截 (${response.status})。`);
    }
    if (!response.ok) {
        await response.body?.cancel().catch(() => { });
        throw new Error(`拉取模型失败 (${response.status})。`);
    }
    let parsedJson;
    try {
        parsedJson = await response.json();
    }
    catch {
        throw new Error('模型列表响应不是合法 JSON。');
    }
    if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
        throw new Error('模型列表响应格式无效。');
    }
    const data = parsedJson;
    const rawList = defaultProtocol === 'gemini_v1beta'
        ? Array.isArray(data.models)
            ? data.models
            : []
        : Array.isArray(data.data)
            ? data.data
            : Array.isArray(data.models)
                ? data.models
                : [];
    const deduped = new Map();
    for (const item of rawList) {
        if (!item || typeof item !== 'object' || Array.isArray(item))
            continue;
        const record = item;
        let rawId = '';
        let rawLabel = '';
        if (defaultProtocol === 'gemini_v1beta') {
            const name = typeof record.name === 'string' ? record.name : typeof record.id === 'string' ? record.id : '';
            rawId = name.trim().replace(/^models\//i, '');
            rawLabel = typeof record.displayName === 'string' ? record.displayName : '';
        }
        else if (defaultProtocol === 'anthropic_messages') {
            rawId = typeof record.id === 'string' ? record.id.trim() : '';
            rawLabel =
                typeof record.display_name === 'string'
                    ? record.display_name
                    : typeof record.label === 'string'
                        ? record.label
                        : '';
        }
        else {
            const id = typeof record.id === 'string'
                ? record.id
                : typeof record.name === 'string'
                    ? record.name.trim().replace(/^models\//i, '')
                    : '';
            rawId = id.trim();
            rawLabel =
                typeof record.display_name === 'string'
                    ? record.display_name
                    : typeof record.displayName === 'string'
                        ? record.displayName
                        : '';
        }
        if (!rawId ||
            rawId.length > 256 ||
            rawId.includes(apiKey) ||
            rawId.includes(options.apiKey) ||
            deduped.has(rawId)) {
            continue;
        }
        const entry = { id: rawId };
        const trimmedLabel = rawLabel.trim();
        if (trimmedLabel && !trimmedLabel.includes(apiKey) && !trimmedLabel.includes(options.apiKey)) {
            entry.label = trimmedLabel.slice(0, 128);
        }
        const inferred = inferProtocolForModel(rawId, defaultProtocol);
        if (inferred !== defaultProtocol)
            entry.protocol = inferred;
        deduped.set(rawId, entry);
    }
    return [...deduped.values()].sort((a, b) => a.id.localeCompare(b.id)).slice(0, 500);
}
export async function testModelKey(options) {
    const start = Date.now();
    try {
        await invokeModel({
            ...options,
            systemPrompt: 'Reply briefly.',
            userPrompt: 'Reply OK',
            test: true,
            timeoutMs: options.timeoutMs ?? 15000,
        });
        return {
            ok: true,
            model: options.model,
            protocol: options.protocol,
            latencyMs: Date.now() - start,
            message: '连接成功',
        };
    }
    catch (err) {
        const rawMsg = err instanceof Error ? redactApiKey(err.message, options.apiKey) : '';
        return {
            ok: false,
            model: options.model,
            protocol: options.protocol,
            latencyMs: Date.now() - start,
            message: rawMsg || '连接失败，请检查地址、密钥和协议。',
        };
    }
}
