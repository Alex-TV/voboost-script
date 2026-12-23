/**
 * User management on the local store. Pure JS (store in, result out), reused by the Login
 * broadcast handler and the backup/restore flow. Builds on local-users.js (slots, phones).
 *
 * Every function returns { ok: true, ... } or { ok: false, error: <code> }.
 * The store is the source of truth for the owner flag and names/phones (survives firmware updates);
 * face/voice slots mirror Login's Room DB (current camera/voice hardware state).
 */

import { nextLocalUser, fixDuplicatePhones, phoneForUid } from './local-users.js';

/** Default display name for a new user when none is given */
export const DEFAULT_NAME = 'User';

/** @returns {Object[]} All users, ordered by uid */
export function listUsers(store) {
    return store.listUsers();
}

/**
 * Creates a local user in the next free slot
 * @param {Object} store - MemoryStore / SqliteStore
 * @param {Object} [options] - { name, phone, owner }
 * @returns {{ok: boolean, user?: Object, error?: string}} New user or error "no_free_slot"
 */
export function createUser(store, options = {}) {
    const identity = nextLocalUser(store.listUsers());
    if (!identity) return { ok: false, error: 'no_free_slot' };
    const user = store.saveUser({
        account_id: identity.account_id,
        uid: identity.uid,
        name: options.name || DEFAULT_NAME,
        phone: options.phone || identity.phone,
        is_owner: Boolean(options.owner),
        face_slot: -1,
        voice_slot: -1,
        face_registered: false,
        voice_registered: false,
    });
    if (user.is_owner) demoteOtherOwners(store, user.account_id);
    return { ok: true, user };
}

/**
 * Deletes a user and all its data
 * @param {Object} store - Store
 * @param {string} accountId - Account id
 * @returns {{ok: boolean, error?: string}} Error "unknown" if the user does not exist
 */
export function deleteUser(store, accountId) {
    if (!store.getUser(accountId)) return { ok: false, error: 'unknown' };
    store.deleteUser(accountId);
    return { ok: true };
}

/**
 * Sets or clears the owner flag; a car has one owner, so setting it clears it on the others
 * @param {Object} store - Store
 * @param {string} accountId - Account id
 * @param {boolean} owner - New owner flag
 * @returns {{ok: boolean, user?: Object, error?: string}} Updated user or error "unknown"
 */
export function setOwner(store, accountId, owner) {
    const user = store.getUser(accountId);
    if (!user) return { ok: false, error: 'unknown' };
    if (owner) demoteOtherOwners(store, accountId);
    const saved = store.saveUser({ ...user, is_owner: Boolean(owner) });
    return { ok: true, user: saved };
}

/**
 * Records a user's face/voice slot (as allocated by Login's Room DB)
 * @param {Object} store - Store
 * @param {string} accountId - Account id
 * @param {Object} slots - { face_slot, voice_slot } (omit a field to leave it unchanged)
 * @returns {{ok: boolean, user?: Object, error?: string}} Updated user or error "unknown"
 */
export function setSlots(store, accountId, slots = {}) {
    const user = store.getUser(accountId);
    if (!user) return { ok: false, error: 'unknown' };
    const next = { ...user };
    if (slots.face_slot !== undefined) {
        next.face_slot = slots.face_slot;
        next.face_registered = Number(slots.face_slot) >= 0;
    }
    if (slots.voice_slot !== undefined) {
        next.voice_slot = slots.voice_slot;
        next.voice_registered = Number(slots.voice_slot) >= 0;
    }
    return { ok: true, user: store.saveUser(next) };
}

/**
 * Merges users discovered in Login's Room DB into the store (e.g. first install with existing users).
 * Adds unknown users; for known users refreshes face/voice slots from Room but keeps the store's
 * name/phone/owner (the store is authoritative and survives updates).
 * @param {Object} store - Store
 * @param {Object[]} discovered - Room users: { account_id, uid, name?, phone?, is_owner?, face_slot?, voice_slot? }
 * @returns {{ok: boolean, added: string[], updated: string[]}} Account ids touched
 */
export function importUsers(store, discovered) {
    const added = [];
    const updated = [];
    for (const d of discovered) {
        if (!d || !d.account_id) continue;
        const existing = store.getUser(d.account_id);
        if (!existing) {
            store.saveUser({
                account_id: d.account_id,
                uid: d.uid,
                name: d.name || DEFAULT_NAME,
                phone: d.phone || phoneForUid(d.uid),
                is_owner: Boolean(d.is_owner),
                face_slot: slotOrNone(d.face_slot),
                voice_slot: slotOrNone(d.voice_slot),
                face_registered: slotOrNone(d.face_slot) >= 0,
                voice_registered: slotOrNone(d.voice_slot) >= 0,
            });
            added.push(d.account_id);
        } else {
            const face = slotOrNone(d.face_slot);
            const voice = slotOrNone(d.voice_slot);
            store.saveUser({
                ...existing,
                face_slot: face,
                voice_slot: voice,
                face_registered: face >= 0,
                voice_registered: voice >= 0,
            });
            updated.push(d.account_id);
        }
    }
    ensureUniquePhones(store);
    return { ok: true, added, updated };
}

/**
 * Makes every user's phone unique (password login looks users up by phone)
 * @param {Object} store - Store
 * @returns {string[]} Account ids whose phone changed
 */
export function ensureUniquePhones(store) {
    const changed = fixDuplicatePhones(store.listUsers());
    for (const user of changed) store.saveUser(user);
    return changed.map((u) => u.account_id);
}

function demoteOtherOwners(store, keepAccountId) {
    for (const other of store.listUsers()) {
        if (other.is_owner && other.account_id !== keepAccountId) {
            store.saveUser({ ...other, is_owner: false });
        }
    }
}

function slotOrNone(value) {
    const n = Number(value);
    return value === undefined || value === null || value === '' || Number.isNaN(n) ? -1 : n;
}
