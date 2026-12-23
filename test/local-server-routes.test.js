import test from 'ava';
import { handleRequest, userSettingKey, LOCAL_COOKIE } from '../lib/local-server-routes.js';
import { issueTokens, decodeToken } from '../lib/local-server-jwt.js';
import { MemoryStore } from '../lib/local-store.js';

function setup() {
    const store = new MemoryStore();
    store.saveUser({
        account_id: 'local_user_001',
        uid: 1001,
        name: 'Owner',
        phone: '+79000000001',
        is_owner: true,
    });
    store.saveUser({
        account_id: 'local_user_002',
        uid: 1002,
        name: 'Wife',
        phone: '+79000000002',
    });
    return store;
}

function auth(accountId, uid) {
    return { authorization: `Bearer ${issueTokens(uid, accountId).accessToken}` };
}

function call(store, method, path, { headers = {}, body = null, options = {} } = {}) {
    return handleRequest(
        { method, path, headers, body: body && JSON.stringify(body) },
        store,
        options
    );
}

test('unknown route returns null', (t) => {
    t.is(call(setup(), 'GET', '/some/other/api'), null);
});

test('user setting save and load per account', (t) => {
    const store = setup();
    const save = call(store, 'PUT', '/user/userSetting/save', {
        headers: auth('local_user_002', 1002),
        body: { content: '{"drivingMode":2}', deviceType: 'DongfengH97', type: 'vehicleSettings' },
    });
    t.is(save.body.statusCode, '0');
    t.is(
        store.getData('local_user_002', userSettingKey('DongfengH97', 'vehicleSettings')),
        '{"drivingMode":2}'
    );

    const load = call(store, 'GET', '/user/userSetting/DongfengH97/vehicleSettings', {
        headers: auth('local_user_002', 1002),
    });
    t.deepEqual(load.body.data, [
        {
            content: '{"drivingMode":2}',
            deviceType: 'DongfengH97',
            type: 'vehicleSettings',
            sid: 0,
        },
    ]);

    const other = call(store, 'GET', '/user/userSetting/DongfengH97/vehicleSettings', {
        headers: auth('local_user_001', 1001),
    });
    t.deepEqual(other.body.data, []);
    t.is(other.body.statusCode, '0');
});

test('user setting uses fallback account when no token', (t) => {
    const store = setup();
    call(store, 'PUT', '/user/userSetting/save', {
        body: {
            content: '[{"beanName":"SeatMirrorCloudBean"}]',
            deviceType: 'SeatActivity',
            type: '8',
        },
        options: { fallbackAccountId: 'local_user_001' },
    });
    t.truthy(store.getData('local_user_001', userSettingKey('SeatActivity', '8')));
});

test('user setting save without account fails', (t) => {
    const res = call(setup(), 'PUT', '/user/userSetting/save', {
        body: { content: 'x', deviceType: 'SeatActivity', type: '8' },
    });
    t.is(res.body.statusCode, '1');
});

test('getUserInfo returns AccountBean data with uid as sid', (t) => {
    const res = call(setup(), 'GET', '/base/user/getUserInfo', {
        headers: auth('local_user_002', 1002),
    });
    t.is(res.body.statusCode, '0');
    t.is(res.body.data.userAccount.accountId, 'local_user_002');
    t.is(res.body.data.userAccount.sid, 1002);
    t.is(res.body.data.userProfile.mobilePhone, '+79000000002');
    t.deepEqual(res.body.data.userAtribute[0], {
        attributeCode: 'nickname',
        attributeValue: 'Wife',
        userSid: 1002,
    });
});

test('nickname update is stored', (t) => {
    const store = setup();
    call(store, 'PUT', '/base/user/userUpdate', {
        headers: auth('local_user_002', 1002),
        body: { userAtribute: [{ attributeCode: 'nickname', attributeValue: 'Анна' }] },
    });
    t.is(store.getUser('local_user_002').name, 'Анна');
});

test('owner check answers statusCode 0 only for owner', (t) => {
    const store = setup();
    const owner = call(store, 'GET', '/account/accountBind/findBindDeviceListByOwner/VIN123', {
        headers: auth('local_user_001', 1001),
    });
    t.is(owner.body.statusCode, '0');
    t.is(owner.body.data[0].deviceId, 'VIN123');
    const member = call(store, 'GET', '/account/accountBind/findBindDeviceListByOwner/VIN123', {
        headers: auth('local_user_002', 1002),
    });
    t.not(member.body.statusCode, '0');
});

test('bind user list contains all local users with relationship', (t) => {
    const res = call(setup(), 'GET', '/account/accountBind/v2/findBindUserList/PDSN/2', {
        headers: auth('local_user_002', 1002),
    });
    t.is(res.body.data.count, '2');
    t.false(res.body.data.carOwner);
    t.deepEqual(
        res.body.data.userInfos.map((u) => [u.userAccountId, u.relationShip]),
        [
            ['local_user_001', 1],
            ['local_user_002', 2],
        ]
    );
});

test('face enroll, login, delete', (t) => {
    const store = setup();
    const headers = auth('local_user_002', 1002);
    const face = {
        eigenvalue: 'local_user_002FACEID',
        loginType: '18',
        deviceType: 'hu',
        deviceId: 'VIN',
    };

    t.is(
        call(store, 'POST', '/base/user/saveEigenvalueAccountWithTencent', { headers, body: face })
            .body.statusCode,
        '0'
    );
    t.is(
        call(store, 'POST', '/base/user/saveTencetnEigenvalueAccount', { headers, body: face }).body
            .statusCode,
        '0'
    );
    t.true(store.getUser('local_user_002').face_registered);

    // Face login comes without a token of that user
    const login = call(store, 'POST', '/base/user/eigenvalueLoginWithTencent', { body: face });
    t.is(login.body.statusCode, '0');
    t.is(login.body.data.cookie, LOCAL_COOKIE);
    t.is(login.body.data.userInfo.aid, 'local_user_002');
    t.is(decodeToken(login.body.data['access-token']).uid, 1002);
    t.is(decodeToken(login.body.data['refresh-token']).aid, 'local_user_002');

    call(store, 'POST', '/base/user/deleteTencetnEigenvalueAccount', { headers, body: face });
    t.false(store.getUser('local_user_002').face_registered);
});

test('voice login uses account id as eigenvalue', (t) => {
    const res = call(setup(), 'POST', '/base/user/eigenvalueLoginWithTencent', {
        body: { eigenvalue: 'local_user_001', loginType: '11' },
    });
    t.is(res.body.data.userInfo.uid, 1001);
});

test('login for unknown account fails', (t) => {
    const res = call(setup(), 'POST', '/base/user/eigenvalueLoginWithTencent', {
        body: { eigenvalue: 'ghostFACEID', loginType: '18' },
    });
    t.is(res.body.statusCode, '1');
});

test('token status is always valid', (t) => {
    t.is(call(setup(), 'GET', '/auth/getTokenStatus').body.data.tokenStatus, '1');
    t.is(
        call(setup(), 'POST', '/base/user/getTencentTokenStatus', { body: {} }).body.data
            .tokenStatus,
        '1'
    );
});

test('refresh token issues tokens for the account in the refresh token', (t) => {
    const refresh = issueTokens(1002, 'local_user_002').refreshToken;
    const res = call(setup(), 'GET', '/auth/token', { headers: { authorization: refresh } });
    t.is(res.body.statusCode, '0');
    t.is(decodeToken(res.body.data['access-token']).aid, 'local_user_002');
    t.is(res.body.data.cookie, undefined);
});

test('form-urlencoded bodies are parsed', (t) => {
    const store = setup();
    const res = handleRequest(
        {
            method: 'POST',
            path: '/base/user/eigenvalueLoginWithTencent',
            headers: {},
            body: 'eigenvalue=local_user_001&loginType=11',
        },
        store
    );
    t.is(res.body.data.userInfo.aid, 'local_user_001');
});

test('tencent password login finds user by phone, ignores password', (t) => {
    const res = call(setup(), 'POST', '/base/user/pwdLoginWithTencent', {
        body: {
            deviceType: 'hu',
            deviceId: 'VIN',
            phone: '+79000000002',
            encryptPassword: 'anything',
        },
    });
    t.is(res.body.statusCode, '0');
    t.is(res.body.data.userInfo.aid, 'local_user_002');
    t.is(res.body.data.cookie, LOCAL_COOKIE);
});

test('password login for unknown phone fails', (t) => {
    const res = call(setup(), 'POST', '/base/user/pwdLoginWithTencent', {
        body: { phone: '+70000000000' },
    });
    t.is(res.body.statusCode, '1');
});

test('userLogin form: guest gets uid 0 tokens, user by phone', (t) => {
    const store = setup();
    const guest = handleRequest(
        {
            method: 'POST',
            path: '/auth/userLogin',
            headers: {},
            body: 'loginId=guest&password=123456&loginType=1',
        },
        store
    );
    t.is(decodeToken(guest.body.data['access-token']).uid, 0);
    t.is(decodeToken(guest.body.data['access-token']).aid, 'guest');
    const user = handleRequest(
        {
            method: 'POST',
            path: '/auth/userLogin',
            headers: {},
            body: 'loginId=%2B79000000001&password=x&loginType=1',
        },
        store
    );
    t.is(decodeToken(user.body.data['refresh-token']).aid, 'local_user_001');
    t.is(user.body.data.cookie, undefined);
});
