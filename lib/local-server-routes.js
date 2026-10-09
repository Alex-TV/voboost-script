/**
 * REST routes of the local server: answers the TSP cloud requests of the firmware
 * from the local store, in the same JSON format as the real server.
 *
 * Pure JS (no Java): request in, response out, so it is unit tested in Node.
 * The user of a request is identified like on the real server: by the JWT in the
 * Authorization header (aid), falling back to options.fallbackAccountId (current account
 * of the head unit) for clients that send no token. Requests without a known route return
 * null and go on as usual.
 *
 * Request:  { method, path, query: {name: value}, headers: {lowercase-name: value}, body: string }
 * Response: { code: number, body: Object }
 */

import { decodeToken, issueTokens } from './local-server-jwt.js';
import { findUserByLogin, GUEST_ACCOUNT_ID, GUEST_UID } from './local-users.js';

/** Login types used in eigenvalue requests (ServiceConstants.LoginType) */
export const LOGIN_TYPE_FACE = '18';
export const LOGIN_TYPE_VOICE = '11';

/** Suffix of face eigenvalue ids: accountId + "FACEID" (H97RecordFaceView) */
const FACE_SUFFIX = 'FACEID';

/** Cookie value handed out on login; the firmware only checks that it is not empty */
export const LOCAL_COOKIE = 'voboost-local';

const RELATION_OWNER = 1;
const RELATION_MEMBER = 2;

/**
 * Store key of a user setting group
 * @param {string} deviceType - e.g. "DongfengH97", "SeatActivity"
 * @param {string} type - e.g. "vehicleSettings", "8"
 * @returns {string} Key
 */
export function userSettingKey(deviceType, type) {
    return `userSetting/${deviceType}/${type}`;
}

const ROUTES = [
    // User settings (VehicleSetting via TSP, DataCenter blob via UserSettingTracking)
    ['PUT', /^\/user\/userSetting\/save$/, saveUserSetting],
    ['GET', /^\/user\/userSetting\/([^/]+)\/([^/]+)$/, getUserSetting],
    // Per-vehicle device attributes (camera privacy bit): accepted, nothing to return later
    ['POST', /^\/device\/atributes\/addOrEditList$/, ok],
    // Account
    ['GET', /^\/base\/user\/getUserInfo$/, getUserInfo],
    ['PUT', /^\/base\/user\/(userUpdate|update)$/, updateUserInfo],
    [
        'GET',
        /^\/account\/accountBind\/findBindDeviceListByOwner\/([^/]+)$/,
        findBindDeviceListByOwner,
    ],
    [
        'GET',
        /^\/account\/accountBind\/v2\/(findBindUserList|findAllBindUserList)\/([^/]+)\/([^/]+)$/,
        findBindUserList,
    ],
    // Face / voice
    [
        'POST',
        /^\/base\/user\/(saveEigenvalueAccount|saveEigenvalueAccountWithTencent|saveTencetnEigenvalueAccount)$/,
        saveEigenvalue,
    ],
    ['POST', /^\/base\/user\/deleteTencetnEigenvalueAccount$/, deleteEigenvalue],
    ['POST', /^\/base\/user\/eigenvalueLoginWithTencent$/, eigenvalueLogin],
    // Password / token / session (passwords are not checked: the account list is local)
    ['POST', /^\/base\/user\/pwdLoginWithTencent$/, passwordLogin],
    ['POST', /^\/auth\/userLogin$/, userLogin],
    ['POST', /^\/base\/user\/verifyTencentPassword$/, ok],
    ['POST', /^\/base\/user\/getTencentTokenStatus$/, tokenStatus],
    ['GET', /^\/auth\/getTokenStatus$/, tokenStatus],
    ['GET', /^\/auth\/token$/, refreshToken],
    ['POST', /^\/base\/user\/tencentLoginOut$/, ok],
];

/**
 * Handles a request
 * @param {Object} request - Request (see module doc)
 * @param {Object} store - MemoryStore / SqliteStore
 * @param {Object} [options] - { now: ms, fallbackAccountId: string }
 * @returns {{code: number, body: Object}|null} Response, or null if the route is unknown
 */
export function handleRequest(request, store, options = {}) {
    const method = String(request.method || 'GET').toUpperCase();
    for (const [routeMethod, pattern, handler] of ROUTES) {
        if (routeMethod !== method) continue;
        const match = pattern.exec(request.path || '');
        if (match) {
            const ctx = {
                request,
                store,
                match,
                now: options.now || Date.now(),
                body: parseBody(request.body),
                accountId: requestAccountId(request) || options.fallbackAccountId || null,
            };
            return handler(ctx);
        }
    }
    return null;
}

/** Account id of the request: from the Authorization JWT (aid) */
export function requestAccountId(request) {
    const headers = request.headers || {};
    const payload = decodeToken(headers.authorization);
    return payload && payload.aid ? String(payload.aid) : null;
}

/**
 * Login result for a user, as TencentLoginResult / AuthLoginResponseItem data
 * @param {Object} user - User record
 * @param {number} now - Current time in ms
 * @returns {Object} data object
 */
export function loginData(user, now) {
    const tokens = issueTokens(user.uid, user.account_id, now);
    return {
        'access-token': tokens.accessToken,
        'refresh-token': tokens.refreshToken,
        cookie: LOCAL_COOKIE,
        userInfo: {
            aid: user.account_id,
            uid: user.uid,
            mobilePhone: user.phone,
            nickName: user.name,
            userName: user.name,
            avatar: user.avatar || null,
        },
    };
}

// --- Handlers ---

function ok() {
    return success();
}

function saveUserSetting(ctx) {
    const accountId = ctx.accountId;
    const { content, deviceType, type } = ctx.body || {};
    if (!accountId || !deviceType || type === undefined)
        return failure('No account or setting type');
    ctx.store.putData(
        accountId,
        userSettingKey(deviceType, type),
        content === undefined ? null : content
    );
    return success();
}

function getUserSetting(ctx) {
    const accountId = ctx.accountId;
    const [, deviceType, type] = ctx.match;
    const content = accountId
        ? ctx.store.getData(accountId, userSettingKey(deviceType, type))
        : null;
    // Empty list = nothing stored: clients fall back to their local caches
    const data = content === null ? [] : [{ content, deviceType, type, sid: 0 }];
    return success({ data });
}

function getUserInfo(ctx) {
    const user = currentUser(ctx);
    if (!user) return failure('Unknown user');
    return success({ data: accountData(user, ctx.now) });
}

function updateUserInfo(ctx) {
    const user = currentUser(ctx);
    if (!user) return failure('Unknown user');
    const attributes = (ctx.body && ctx.body.userAtribute) || [];
    for (const attr of attributes) {
        if (attr.attributeCode === 'nickname') user.name = attr.attributeValue || '';
        if (attr.attributeCode === 'avatar') user.avatar = attr.attributeValue || '';
    }
    const profile = ctx.body && ctx.body.userProfile;
    if (profile && profile.mobilePhone) user.phone = profile.mobilePhone;
    const saved = ctx.store.saveUser(user);
    return success({ data: accountData(saved, ctx.now) });
}

function findBindDeviceListByOwner(ctx) {
    const user = currentUser(ctx);
    // Owner is recognized by statusCode "0" (LoginService), anything else keeps the flag unset
    if (!user || !user.is_owner)
        return { code: 200, body: { statusCode: '1', statusMessage: 'not owner', data: [] } };
    return success({ data: [{ deviceId: ctx.match[1], deviceName: null }] });
}

function findBindUserList(ctx) {
    const current = currentUser(ctx);
    const users = ctx.store.listUsers();
    return success({
        data: {
            carOwner: Boolean(current && current.is_owner),
            count: String(users.length),
            userInfos: users.map((u) => ({
                userAccountId: u.account_id,
                nickname: u.name,
                userName: u.name,
                mobilePhone: u.phone,
                avatar: u.avatar,
                relationShip: u.is_owner ? RELATION_OWNER : RELATION_MEMBER,
            })),
        },
    });
}

function saveEigenvalue(ctx) {
    const target = eigenvalueTarget(ctx);
    if (!target) return failure('Unknown eigenvalue');
    const { user, kind } = target;
    if (kind === 'face') user.face_registered = true;
    else user.voice_registered = true;
    ctx.store.saveUser(user);
    return success();
}

function deleteEigenvalue(ctx) {
    const target = eigenvalueTarget(ctx);
    if (!target) return success();
    const { user, kind } = target;
    if (kind === 'face') {
        user.face_registered = false;
        user.face_slot = -1;
    } else {
        user.voice_registered = false;
    }
    ctx.store.saveUser(user);
    return success();
}

function eigenvalueLogin(ctx) {
    // The face was already matched by the cluster camera (DMS) and mapped to the account
    // by Login's own DB, so a known account is enough to issue tokens
    const target = eigenvalueTarget(ctx);
    if (!target) return failure('Unknown eigenvalue');
    return success({ data: loginData(target.user, ctx.now) });
}

function passwordLogin(ctx) {
    // Tencent password login: body {deviceType, deviceId, phone, encryptPassword}
    const user = findUserByLogin(ctx.store.listUsers(), ctx.body && ctx.body.phone);
    if (!user) return failure('Unknown account');
    return success({ data: loginData(user, ctx.now) });
}

function userLogin(ctx) {
    // Form: loginId, password, loginType, ts, deviceId, deviceType, sign, verificationCode.
    // Response is AuthLoginResponseItem (no cookie)
    const loginId = ctx.body && ctx.body.loginId;
    const user =
        loginId === GUEST_ACCOUNT_ID
            ? { account_id: GUEST_ACCOUNT_ID, uid: GUEST_UID, name: GUEST_ACCOUNT_ID, phone: '' }
            : findUserByLogin(ctx.store.listUsers(), loginId);
    if (!user) return failure('Unknown account');
    const data = loginData(user, ctx.now);
    delete data.cookie;
    return success({ data });
}

function tokenStatus() {
    return success({ data: { tokenStatus: '1' } });
}

function refreshToken(ctx) {
    // GET /auth/token with "Authorization: <refresh token>": the account comes from that token only
    const accountId = requestAccountId(ctx.request);
    const user = accountId ? ctx.store.getUser(accountId) : null;
    if (!user) return failure('Unknown user');
    const data = loginData(user, ctx.now);
    delete data.cookie;
    return success({ data });
}

// --- Helpers ---

function success(fields = {}) {
    return { code: 200, body: { statusCode: '0', statusMessage: 'local', ...fields } };
}

function failure(message) {
    return { code: 200, body: { statusCode: '1', statusMessage: message } };
}

function currentUser(ctx) {
    return ctx.accountId ? ctx.store.getUser(ctx.accountId) : null;
}

/** Resolves {user, kind} of an eigenvalue request body {eigenvalue, loginType} */
function eigenvalueTarget(ctx) {
    const body = ctx.body || {};
    const value = body.eigenvalue ? String(body.eigenvalue) : '';
    const kind = String(body.loginType) === LOGIN_TYPE_VOICE ? 'voice' : 'face';
    let accountId = value;
    if (kind === 'face' && value.endsWith(FACE_SUFFIX))
        accountId = value.slice(0, -FACE_SUFFIX.length);
    const user = (accountId && ctx.store.getUser(accountId)) || currentUser(ctx);
    return user ? { user, kind } : null;
}

function accountData(user, now) {
    return {
        userAccount: {
            accountId: user.account_id,
            accountStatus: 1,
            accountType: 0,
            sid: user.uid,
            createDate: user.created_at,
            updateDate: now,
            delFlag: 0,
            version: 1,
        },
        userProfile: {
            userName: user.name,
            mobilePhone: user.phone,
            sid: user.uid,
            userAccountSid: user.uid,
            createDate: user.created_at,
            updateDate: now,
        },
        userAtribute: [
            { attributeCode: 'nickname', attributeValue: user.name, userSid: user.uid },
            { attributeCode: 'avatar', attributeValue: user.avatar || '', userSid: user.uid },
        ],
    };
}

/** Parses a JSON or form-urlencoded body; returns null if empty */
function parseBody(body) {
    if (!body) return null;
    const text = String(body).trim();
    if (text.startsWith('{') || text.startsWith('[')) {
        try {
            return JSON.parse(text);
        } catch {
            return null;
        }
    }
    const out = {};
    for (const pair of text.split('&')) {
        const [k, v = ''] = pair.split('=');
        if (k) out[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, ' '));
    }
    return out;
}
