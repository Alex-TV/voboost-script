import test from 'ava';
import {
    nextLocalUser,
    phoneForUid,
    findUserByLogin,
    fixDuplicatePhones,
    MAX_LOCAL_USERS,
} from '../lib/local-users.js';

const users = [
    { account_id: 'local_user_001', uid: 1001, phone: '+375440001001' },
    { account_id: 'local_user_003', uid: 1003, phone: '+375440001003' },
];

test('phone is +37544 with 7 digit uid', (t) => {
    t.is(phoneForUid(1001), '+375440001001');
    t.is(phoneForUid(1010), '+375440001010');
});

test('next user takes the first free slot', (t) => {
    t.deepEqual(nextLocalUser(users), {
        account_id: 'local_user_002',
        uid: 1002,
        phone: '+375440001002',
    });
    t.deepEqual(nextLocalUser([]), {
        account_id: 'local_user_001',
        uid: 1001,
        phone: '+375440001001',
    });
});

test('no slot when all are used', (t) => {
    const full = Array.from({ length: MAX_LOCAL_USERS }, (_, i) => ({
        account_id: `local_user_${String(i + 1).padStart(3, '0')}`,
        uid: 1001 + i,
    }));
    t.is(nextLocalUser(full), null);
});

test('find user by phone, digits, account id, uid', (t) => {
    t.is(findUserByLogin(users, '+375440001003').uid, 1003);
    t.is(findUserByLogin(users, '375440001003').uid, 1003);
    t.is(findUserByLogin(users, 'local_user_001').uid, 1001);
    t.is(findUserByLogin(users, '1003').account_id, 'local_user_003');
    t.is(findUserByLogin(users, ''), null);
    t.is(findUserByLogin(users, 'nobody'), null);
});

test('duplicate and empty phones are replaced, first keeps its phone', (t) => {
    const changed = fixDuplicatePhones([
        { account_id: 'a', uid: 1001, phone: '+79000000000' },
        { account_id: 'b', uid: 1002, phone: '+79000000000' },
        { account_id: 'c', uid: 1003, phone: '' },
        { account_id: 'd', uid: 1004, phone: '+375440009999' },
    ]);
    t.deepEqual(
        changed.map((u) => [u.account_id, u.phone]),
        [
            ['b', '+375440001002'],
            ['c', '+375440001003'],
        ]
    );
});
