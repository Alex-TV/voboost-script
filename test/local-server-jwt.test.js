import test from 'ava';
import { Buffer } from 'node:buffer';
import {
    base64UrlEncode,
    base64UrlDecode,
    createToken,
    decodeToken,
    issueTokens,
    TOKEN_EXPIRY,
} from '../lib/local-server-jwt.js';

test('base64url round trip with unicode', (t) => {
    const text = '{"name":"Анна","emoji":"\u{1F697}"}';
    t.is(base64UrlDecode(base64UrlEncode(text)), text);
});

test('base64url matches Node encoder', (t) => {
    for (const text of ['', 'a', 'ab', 'abc', 'abcd', '{"uid":1001}', 'русский текст']) {
        t.is(base64UrlEncode(text), Buffer.from(text, 'utf8').toString('base64url'));
    }
});

test('decodes standard base64 with padding', (t) => {
    t.is(base64UrlDecode(Buffer.from('hello?>').toString('base64')), 'hello?>');
});

test('token payload decodes from raw token and Bearer header', (t) => {
    const token = createToken({ uid: 1001, aid: 'local_user_001' });
    t.is(decodeToken(token).aid, 'local_user_001');
    t.is(decodeToken(`Bearer ${token}`).uid, 1001);
});

test('decodeToken rejects garbage', (t) => {
    t.is(decodeToken(''), null);
    t.is(decodeToken('abc'), null);
    t.is(decodeToken('a.%%%.c'), null);
});

test('issued tokens carry firmware TokenUserInfo fields', (t) => {
    const { accessToken, refreshToken } = issueTokens('1002', 'local_user_002', 123);
    const access = decodeToken(accessToken);
    const refresh = decodeToken(refreshToken);
    t.is(access.uid, 1002);
    t.is(access.aid, 'local_user_002');
    t.is(access.exp, TOKEN_EXPIRY);
    t.is(access.jti, 'jwt-123');
    t.is(refresh.jti, 'refresh-jwt-123');
    t.is(accessToken.split('.').length, 3);
});
