import test from 'ava';
import { parseAccountInfo } from '../lib/local-server-account.js';

test('parses local user account info', (t) => {
    const info = parseAccountInfo('Owner%avatar%+79000000001%1%local_user_001%1001');
    t.false(info.guest);
    t.is(info.accountId, 'local_user_001');
    t.is(info.uid, 1001);
    t.true(info.isOwner);
    t.is(info.number, '+79000000001');
});

test('guest and empty content', (t) => {
    t.true(parseAccountInfo('guest').guest);
    t.true(parseAccountInfo('').guest);
    t.true(parseAccountInfo(null).guest);
    t.is(parseAccountInfo('guest').accountId, null);
});

test('too few parts is treated as guest', (t) => {
    t.true(parseAccountInfo('a%b%c').guest);
});

test('non numeric uid gives null uid', (t) => {
    t.is(parseAccountInfo('n%a%p%0%acc%x').uid, null);
});
