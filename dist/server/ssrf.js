const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);
const INTERNAL_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.lan', '.localdomain'];
function extractRawAuthorityHost(raw) {
    const schemeMatch = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.exec(raw);
    if (!schemeMatch) {
        return { ok: false, error: 'URL 格式无效，缺少协议头。' };
    }
    const afterScheme = raw.slice(schemeMatch[0].length);
    const pathIdx = afterScheme.indexOf('/');
    const authority = pathIdx === -1 ? afterScheme : afterScheme.slice(0, pathIdx);
    if (!authority) {
        return { ok: false, error: 'URL 缺少主机名。' };
    }
    if (authority.includes('@')) {
        return { ok: true, host: '', hasUserinfo: true };
    }
    if (authority.startsWith('[')) {
        const closeIdx = authority.indexOf(']');
        if (closeIdx === -1)
            return { ok: false, error: 'IPv6 地址格式无效。' };
        const rest = authority.slice(closeIdx + 1);
        if (rest && !/^:\d+$/.test(rest))
            return { ok: false, error: '端口格式无效。' };
        return { ok: true, host: authority.slice(0, closeIdx + 1).toLowerCase(), hasUserinfo: false };
    }
    const colonIdx = authority.indexOf(':');
    if (colonIdx !== -1) {
        const port = authority.slice(colonIdx + 1);
        if (!/^\d+$/.test(port))
            return { ok: false, error: '端口格式无效。' };
        return { ok: true, host: authority.slice(0, colonIdx).toLowerCase(), hasUserinfo: false };
    }
    return { ok: true, host: authority.toLowerCase(), hasUserinfo: false };
}
function isNumericIpv4Like(host) {
    const parts = host.split('.');
    if (parts.length < 1 || parts.length > 4)
        return false;
    return parts.every((part) => /^(?:0x[0-9a-f]+|\d+)$/i.test(part));
}
function parseCanonicalIpv4(host) {
    const parts = host.split('.');
    if (parts.length !== 4)
        return null;
    const octets = [];
    for (const part of parts) {
        if (!/^(?:0|[1-9]\d{0,2})$/.test(part))
            return null;
        const value = Number(part);
        if (!Number.isInteger(value) || value < 0 || value > 255)
            return null;
        octets.push(value);
    }
    return octets;
}
function isBlockedIpv4(octets) {
    const a = octets[0] ?? 0;
    const b = octets[1] ?? 0;
    const c = octets[2] ?? 0;
    if (a === 0)
        return true;
    if (a === 10)
        return true;
    if (a === 100 && b >= 64 && b <= 127)
        return true;
    if (a === 127)
        return true;
    if (a === 169 && b === 254)
        return true;
    if (a === 172 && b >= 16 && b <= 31)
        return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2))
        return true;
    if (a === 192 && b === 168)
        return true;
    if (a === 198 && (b === 18 || b === 19))
        return true;
    if (a === 198 && b === 51 && c === 100)
        return true;
    if (a === 203 && b === 0 && c === 113)
        return true;
    if (a >= 224)
        return true;
    return false;
}
function parseIpv6Hextets(rawHost) {
    const host = rawHost.replace(/^\[|\]$/g, '').toLowerCase();
    if (!host.includes(':') || host.includes('%'))
        return null;
    let expanded = host;
    const lastColon = expanded.lastIndexOf(':');
    const tail = expanded.slice(lastColon + 1);
    if (tail.includes('.')) {
        const v4 = parseCanonicalIpv4(tail);
        if (!v4)
            return null;
        const hi = (((v4[0] ?? 0) << 8) | (v4[1] ?? 0)).toString(16);
        const lo = (((v4[2] ?? 0) << 8) | (v4[3] ?? 0)).toString(16);
        expanded = `${expanded.slice(0, lastColon + 1)}${hi}:${lo}`;
    }
    const halves = expanded.split('::');
    if (halves.length > 2)
        return null;
    const parseGroup = (part) => {
        if (!part)
            return [];
        const out = [];
        for (const group of part.split(':')) {
            if (!/^[0-9a-f]{1,4}$/.test(group))
                return null;
            out.push(Number.parseInt(group, 16));
        }
        return out;
    };
    if (halves.length === 1) {
        const full = parseGroup(halves[0] ?? '');
        return full && full.length === 8 ? full : null;
    }
    const left = parseGroup(halves[0] ?? '');
    const right = parseGroup(halves[1] ?? '');
    if (!left || !right)
        return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1)
        return null;
    return [...left, ...new Array(missing).fill(0), ...right];
}
function isBlockedIpv6(host) {
    const h = parseIpv6Hextets(host);
    if (!h)
        return true;
    const h0 = h[0] ?? 0;
    const h1 = h[1] ?? 0;
    const h2 = h[2] ?? 0;
    const h3 = h[3] ?? 0;
    const h4 = h[4] ?? 0;
    const h5 = h[5] ?? 0;
    const zeroPrefix5 = h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0;
    if (zeroPrefix5 && (h5 === 0 || h5 === 0xffff))
        return true;
    if (h0 === 0x0064 && h1 === 0xff9b)
        return true;
    if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0)
        return true;
    if (h0 === 0x2001 && (h1 === 0x0000 || h1 === 0x0db8))
        return true;
    if (h0 === 0x2002)
        return true;
    if ((h0 & 0xfe00) === 0xfc00)
        return true;
    if ((h0 & 0xffc0) === 0xfe80 || (h0 & 0xffc0) === 0xfec0)
        return true;
    if ((h0 & 0xff00) === 0xff00)
        return true;
    return false;
}
function isHostAllowed(hostname, allowlist) {
    const host = hostname.toLowerCase().replace(/\.$/, '');
    for (const rawEntry of allowlist) {
        const entry = rawEntry.trim().toLowerCase().replace(/\.$/, '');
        if (!entry)
            continue;
        if (entry.startsWith('*.')) {
            const suffix = entry.slice(1);
            if (host.endsWith(suffix) && host.length > suffix.length)
                return true;
        }
        else if (host === entry) {
            return true;
        }
    }
    return false;
}
export function validateProviderUrl(raw, options = {}) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 2048) {
        return { ok: false, error: '模型地址无效。' };
    }
    if (/[?#\\\s]/.test(trimmed)) {
        return { ok: false, error: '模型地址不允许包含查询参数、片段、反斜杠或空白字符。' };
    }
    const authority = extractRawAuthorityHost(trimmed);
    if (!authority.ok)
        return authority;
    if (authority.hasUserinfo) {
        return { ok: false, error: '模型地址不允许包含内嵌认证信息。' };
    }
    let parsed;
    try {
        parsed = new URL(trimmed);
    }
    catch {
        return { ok: false, error: '模型地址格式不正确。' };
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
        return { ok: false, error: '模型地址包含不允许的组成部分。' };
    }
    const rawHost = authority.host.replace(/\.$/, '');
    if (!rawHost) {
        return { ok: false, error: '模型地址缺少主机名。' };
    }
    const normalizedUrl = parsed.href.replace(/\/+$/, '');
    if (options.allowLocal && LOCAL_HOSTS.has(rawHost)) {
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return { ok: false, error: '本地调试地址仅支持 http:// 或 https://。' };
        }
        return { ok: true, url: parsed, normalizedUrl };
    }
    if (parsed.protocol !== 'https:') {
        return { ok: false, error: '模型地址仅支持 https:// 协议。' };
    }
    if (rawHost.startsWith('[') || rawHost.includes(':') || parsed.hostname.includes(':')) {
        if (isBlockedIpv6(rawHost) || isBlockedIpv6(parsed.hostname)) {
            return { ok: false, error: '不允许访问内网、回环或保留 IPv6 地址。' };
        }
    }
    else if (isNumericIpv4Like(rawHost)) {
        const octets = parseCanonicalIpv4(rawHost);
        if (!octets || isBlockedIpv4(octets)) {
            return { ok: false, error: '不允许访问内网、保留或非标准 IPv4 地址。' };
        }
    }
    else {
        if (rawHost === 'localhost' || INTERNAL_SUFFIXES.some((suffix) => rawHost.endsWith(suffix))) {
            return { ok: false, error: '不允许访问本地或内网域名。' };
        }
        if (!rawHost.includes('.')) {
            return { ok: false, error: '请使用公网完整域名。' };
        }
    }
    if (options.allowedHosts && options.allowedHosts.length > 0 && !isHostAllowed(rawHost, options.allowedHosts)) {
        return { ok: false, error: '模型域名不在允许的白名单中。' };
    }
    return { ok: true, url: parsed, normalizedUrl };
}
