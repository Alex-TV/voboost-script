/**
 * JWT helpers of the local server. Pure JS (works in Frida and Node).
 * Tokens are unsigned: the head unit never verifies signatures, it only decodes
 * the payload (URL-safe Base64) and checks `exp`.
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Token lifetime: seconds since epoch far in the future, never expires */
export const TOKEN_EXPIRY = 9999999999;

/**
 * Encodes a string to URL-safe Base64 without padding (UTF-8)
 * @param {string} text - Text to encode
 * @returns {string} Encoded text
 */
export function base64UrlEncode(text) {
    const bytes = utf8Encode(text);
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
        const n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
        out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63];
        if (i + 1 < bytes.length) out += ALPHABET[(n >> 6) & 63];
        if (i + 2 < bytes.length) out += ALPHABET[n & 63];
    }
    return out;
}

/**
 * Decodes URL-safe or standard Base64 (padding optional) to a UTF-8 string
 * @param {string} text - Encoded text
 * @returns {string} Decoded text
 */
export function base64UrlDecode(text) {
    const clean = text.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const bytes = [];
    for (let i = 0; i < clean.length; i += 4) {
        const c = [0, 1, 2, 3].map((k) =>
            i + k < clean.length ? ALPHABET.indexOf(clean[i + k]) : -1
        );
        if (c[0] < 0 || c[1] < 0) throw new Error('Invalid Base64');
        const n = (c[0] << 18) | (c[1] << 12) | (Math.max(c[2], 0) << 6) | Math.max(c[3], 0);
        bytes.push((n >> 16) & 255);
        if (c[2] >= 0) bytes.push((n >> 8) & 255);
        if (c[3] >= 0) bytes.push(n & 255);
    }
    return utf8Decode(bytes);
}

/**
 * Creates an unsigned JWT for a payload
 * @param {Object} payload - Token payload
 * @returns {string} JWT string
 */
export function createToken(payload) {
    const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    return `${header}.${base64UrlEncode(JSON.stringify(payload))}.local`;
}

/**
 * Decodes a JWT payload; accepts a raw token or an Authorization header value ("Bearer <token>")
 * @param {string} value - Token or header value
 * @returns {Object|null} Payload or null if not a JWT
 */
export function decodeToken(value) {
    if (!value) return null;
    const token = String(value).trim().split(/\s+/).pop();
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    try {
        return JSON.parse(base64UrlDecode(parts[1]));
    } catch {
        return null;
    }
}

/**
 * Issues access and refresh tokens for a user, payload format as issued by the TSP server
 * (TokenUserInfo: uid int, aid string, exp seconds)
 * @param {number} uid - Numeric user id
 * @param {string} aid - Account id
 * @param {number} [now] - Current time in ms (for jti/rti)
 * @returns {{accessToken: string, refreshToken: string}} Tokens
 */
export function issueTokens(uid, aid, now = Date.now()) {
    const base = {
        exp: TOKEN_EXPIRY,
        uid: Number(uid),
        aid: String(aid),
        lid: 'pateo',
        lty: 1,
        did: '0000000000000000',
        dty: 0,
        rti: `refresh-${now}`,
    };
    return {
        accessToken: createToken({ ...base, jti: `jwt-${now}` }),
        refreshToken: createToken({ ...base, jti: `refresh-jwt-${now}` }),
    };
}

function utf8Encode(text) {
    const bytes = [];
    for (const ch of String(text)) {
        let c = ch.codePointAt(0);
        if (c < 0x80) {
            bytes.push(c);
        } else if (c < 0x800) {
            bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
        } else if (c < 0x10000) {
            bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
        } else {
            bytes.push(
                0xf0 | (c >> 18),
                0x80 | ((c >> 12) & 63),
                0x80 | ((c >> 6) & 63),
                0x80 | (c & 63)
            );
        }
    }
    return bytes;
}

function utf8Decode(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; ) {
        const b = bytes[i];
        let c;
        if (b < 0x80) {
            c = b;
            i += 1;
        } else if (b < 0xe0) {
            c = ((b & 31) << 6) | (bytes[i + 1] & 63);
            i += 2;
        } else if (b < 0xf0) {
            c = ((b & 15) << 12) | ((bytes[i + 1] & 63) << 6) | (bytes[i + 2] & 63);
            i += 3;
        } else {
            c =
                ((b & 7) << 18) |
                ((bytes[i + 1] & 63) << 12) |
                ((bytes[i + 2] & 63) << 6) |
                (bytes[i + 3] & 63);
            i += 4;
        }
        out += String.fromCodePoint(c);
    }
    return out;
}
