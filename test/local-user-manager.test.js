import test from 'ava';
import { MemoryStore } from '../lib/local-store.js';
import {
    listUsers,
    createUser,
    deleteUser,
    setOwner,
    setSlots,
    importUsers,
    ensureUniquePhones,
    DEFAULT_NAME,
} from '../lib/local-user-manager.js';

test('create fills slot, uid, phone and defaults', (t) => {
    const store = new MemoryStore();
    const res = createUser(store, {});
    t.true(res.ok);
    t.is(res.user.account_id, 'local_user_001');
    t.is(res.user.uid, 1001);
    t.is(res.user.phone, '+375440001001');
    t.is(res.user.name, DEFAULT_NAME);
    t.is(res.user.face_slot, -1);
    t.false(res.user.is_owner);
});

test('create uses given name, phone, owner', (t) => {
    const store = new MemoryStore();
    const res = createUser(store, { name: 'Anna', phone: '+375291234567', owner: true });
    t.is(res.user.name, 'Anna');
    t.is(res.user.phone, '+375291234567');
    t.true(res.user.is_owner);
});

test('create takes consecutive free slots', (t) => {
    const store = new MemoryStore();
    createUser(store);
    const second = createUser(store);
    t.is(second.user.account_id, 'local_user_002');
    t.is(listUsers(store).length, 2);
});

test('create fails when all slots used', (t) => {
    const store = new MemoryStore();
    for (let i = 0; i < 10; i++) createUser(store);
    const res = createUser(store);
    t.false(res.ok);
    t.is(res.error, 'no_free_slot');
});

test('delete removes user and data, frees the slot', (t) => {
    const store = new MemoryStore();
    createUser(store); // 001
    store.putData('local_user_001', 'userSetting/x/y', 'v');
    t.true(deleteUser(store, 'local_user_001').ok);
    t.is(store.getData('local_user_001', 'userSetting/x/y'), null);
    t.is(createUser(store).user.account_id, 'local_user_001');
});

test('delete unknown fails', (t) => {
    t.is(deleteUser(new MemoryStore(), 'ghost').error, 'unknown');
});

test('setOwner enforces a single owner', (t) => {
    const store = new MemoryStore();
    const a = createUser(store, { owner: true }).user;
    const b = createUser(store).user;
    setOwner(store, b.account_id, true);
    t.false(store.getUser(a.account_id).is_owner);
    t.true(store.getUser(b.account_id).is_owner);
});

test('setOwner clear and unknown', (t) => {
    const store = new MemoryStore();
    const a = createUser(store, { owner: true }).user;
    t.true(setOwner(store, a.account_id, false).ok);
    t.false(store.getUser(a.account_id).is_owner);
    t.is(setOwner(store, 'ghost', true).error, 'unknown');
});

test('setSlots records face/voice and registered flags', (t) => {
    const store = new MemoryStore();
    const u = createUser(store).user;
    setSlots(store, u.account_id, { face_slot: 3 });
    t.is(store.getUser(u.account_id).face_slot, 3);
    t.true(store.getUser(u.account_id).face_registered);
    setSlots(store, u.account_id, { face_slot: -1, voice_slot: 2 });
    t.false(store.getUser(u.account_id).face_registered);
    t.is(store.getUser(u.account_id).voice_slot, 2);
    t.true(store.getUser(u.account_id).voice_registered);
});

test('import adds new users and keeps store owner/name, refreshes slots', (t) => {
    const store = new MemoryStore();
    createUser(store, { name: 'Keep', owner: true }); // local_user_001
    const res = importUsers(store, [
        {
            account_id: 'local_user_001',
            uid: 1001,
            name: 'FromRoom',
            is_owner: false,
            face_slot: 5,
        },
        { account_id: 'local_user_002', uid: 1002, name: 'New', face_slot: 7, voice_slot: 1 },
    ]);
    t.deepEqual(res.added, ['local_user_002']);
    t.deepEqual(res.updated, ['local_user_001']);
    const kept = store.getUser('local_user_001');
    t.is(kept.name, 'Keep'); // store name kept
    t.true(kept.is_owner); // store owner kept
    t.is(kept.face_slot, 5); // slot refreshed from room
    const added = store.getUser('local_user_002');
    t.is(added.name, 'New');
    t.is(added.phone, '+375440001002');
    t.is(added.voice_slot, 1);
});

test('import ignores entries without account id', (t) => {
    const store = new MemoryStore();
    const res = importUsers(store, [null, { uid: 5 }, { account_id: 'local_user_001', uid: 1001 }]);
    t.deepEqual(res.added, ['local_user_001']);
});

test('ensureUniquePhones fixes duplicates', (t) => {
    const store = new MemoryStore();
    store.saveUser({ account_id: 'a', uid: 1001, phone: '+111' });
    store.saveUser({ account_id: 'b', uid: 1002, phone: '+111' });
    const changed = ensureUniquePhones(store);
    t.deepEqual(changed, ['b']);
    t.is(store.getUser('b').phone, '+375440001002');
});
