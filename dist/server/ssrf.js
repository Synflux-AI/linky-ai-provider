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
    if (authority.includes('%') || /[^\x20-\x7e]/.test(authority)) {
        return { ok: false, error: '模型地址主机名不允许包含百分号编码或非 ASCII 字符。' };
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
function canonicalizeHost(rawHost) {
    const lower = rawHost.toLowerCase();
    if (!lower)
        return { ok: false, error: '模型地址缺少主机名。' };
    if (lower.includes('%') || /[^\x20-\x7e]/.test(lower)) {
        return { ok: false, error: '模型地址主机名不允许包含百分号编码或非 ASCII 字符。' };
    }
    if (lower.startsWith('[') || lower.includes(':')) {
        return { ok: true, value: { host: lower, isIpv6: true } };
    }
    if (lower.endsWith('..')) {
        return { ok: false, error: '模型地址主机名格式无效。' };
    }
    const stripped = lower.endsWith('.') ? lower.slice(0, -1) : lower;
    if (!stripped)
        return { ok: false, error: '模型地址缺少主机名。' };
    const labels = stripped.split('.');
    for (const label of labels) {
        if (!label || !/^[a-z0-9-]+$/.test(label) || label.startsWith('-') || label.endsWith('-')) {
            return { ok: false, error: '模型地址主机名包含无效或空标签。' };
        }
    }
    return { ok: true, value: { host: stripped, isIpv6: false } };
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
    // RFC 2765 IPv4-translated (::ffff:0:0:0/96)
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0)
        return true;
    if (h0 === 0x0064 && h1 === 0xff9b)
        return true;
    if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0)
        return true;
    // Teredo (2001::/32), Benchmarking (2001:2::/48), ORCHID (2001:10::/28), ORCHIDv2 (2001:20::/28), Documentation (2001:db8::/32)
    if (h0 === 0x2001 &&
        (h1 === 0x0000 ||
            (h1 === 0x0002 && h2 === 0x0000) ||
            (h1 & 0xfff0) === 0x0010 ||
            (h1 & 0xfff0) === 0x0020 ||
            h1 === 0x0db8)) {
        return true;
    }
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
function isBlockedCanonicalHost(canon) {
    if (canon.isIpv6) {
        return isBlockedIpv6(canon.host) ? '不允许访问内网、回环或保留 IPv6 地址。' : null;
    }
    if (isNumericIpv4Like(canon.host)) {
        const octets = parseCanonicalIpv4(canon.host);
        if (!octets || isBlockedIpv4(octets)) {
            return '不允许访问内网、保留或非标准 IPv4 地址。';
        }
        return null;
    }
    if (canon.host === 'localhost' || INTERNAL_SUFFIXES.some((suffix) => canon.host.endsWith(suffix))) {
        return '不允许访问本地或内网域名。';
    }
    if (!canon.host.includes('.')) {
        return '请使用公网完整域名。';
    }
    return null;
}
function isHostAllowed(hostname, allowlist) {
    const hostCanon = canonicalizeHost(hostname);
    if (!hostCanon.ok)
        return false;
    const host = hostCanon.value.host;
    for (const rawEntry of allowlist) {
        const entryRaw = rawEntry.trim();
        if (!entryRaw)
            continue;
        if (entryRaw.startsWith('*.')) {
            const baseCanon = canonicalizeHost(entryRaw.slice(2));
            if (!baseCanon.ok || baseCanon.value.isIpv6)
                continue;
            const suffix = `.${baseCanon.value.host}`;
            if (host.endsWith(suffix) && host.length > suffix.length)
                return true;
        }
        else {
            const entryCanon = canonicalizeHost(entryRaw);
            if (entryCanon.ok && host === entryCanon.value.host)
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
    if (/[\u0000-\u001f\u007f]/.test(trimmed) || /[?#\\\s]/.test(trimmed)) {
        return { ok: false, error: '模型地址不允许包含控制字符、查询参数、片段、反斜杠或空白字符。' };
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
    const rawCanon = canonicalizeHost(authority.host);
    if (!rawCanon.ok)
        return rawCanon;
    const parsedCanon = canonicalizeHost(parsed.hostname);
    if (!parsedCanon.ok)
        return parsedCanon;
    const normalizedUrl = parsed.href.replace(/\/+$/, '');
    if (options.allowLocal &&
        !rawCanon.value.isIpv6 &&
        !parsedCanon.value.isIpv6 &&
        LOCAL_HOSTS.has(rawCanon.value.host) &&
        LOCAL_HOSTS.has(parsedCanon.value.host)) {
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return { ok: false, error: '本地调试地址仅支持 http:// 或 https://。' };
        }
        return { ok: true, url: parsed, normalizedUrl };
    }
    if (parsed.protocol !== 'https:') {
        return { ok: false, error: '模型地址仅支持 https:// 协议。' };
    }
    const blockedError = isBlockedCanonicalHost(rawCanon.value) ?? isBlockedCanonicalHost(parsedCanon.value);
    if (blockedError) {
        return { ok: false, error: blockedError };
    }
    if (options.allowedHosts &&
        options.allowedHosts.length > 0 &&
        (!isHostAllowed(rawCanon.value.host, options.allowedHosts) ||
            !isHostAllowed(parsedCanon.value.host, options.allowedHosts))) {
        return { ok: false, error: '模型域名不在允许的白名单中。' };
    }
    return { ok: true, url: parsed, normalizedUrl };
}
