/**
 * Local user accounts: predictable slots and phone numbers. Pure JS.
 *
 * Slot N (1..MAX_LOCAL_USERS): account id "local_user_00N", uid 1000 + N,
 * phone "+37544" + uid padded to 7 digits (uid 1001 -> +375440001001).
 * Phones must be unique: password login looks the user up by phone.
 */

export const MAX_LOCAL_USERS = 10;
export const UID_BASE = 1000;
export const ACCOUNT_PREFIX = 'local_user_';
export const PHONE_PREFIX = '+37544';
const PHONE_DIGITS = 7;

/** Guest session: Login stores it under account "guest" with uid 0 */
export const GUEST_ACCOUNT_ID = 'guest';
export const GUEST_UID = 0;

/** @returns {string} Account id of slot n */
export function accountIdForSlot(n) {
    return ACCOUNT_PREFIX + String(n).padStart(3, '0');
}

/** @returns {string} Default phone of a uid */
export function phoneForUid(uid) {
    return PHONE_PREFIX + String(uid).padStart(PHONE_DIGITS, '0');
}

/**
 * Next free local user slot
 * @param {Object[]} users - Existing user records
 * @returns {{account_id: string, uid: number, phone: string}|null} New identity or null if all slots are used
 */
export function nextLocalUser(users) {
    const usedIds = new Set(users.map((u) => u.account_id));
    const usedUids = new Set(users.map((u) => u.uid));
    for (let n = 1; n <= MAX_LOCAL_USERS; n++) {
        const accountId = accountIdForSlot(n);
        const uid = UID_BASE + n;
        if (!usedIds.has(accountId) && !usedUids.has(uid)) {
            return { account_id: accountId, uid, phone: phoneForUid(uid) };
        }
    }
    return null;
}

/**
 * Finds a user by login id: phone, account id or uid
 * @param {Object[]} users - User records
 * @param {string} loginId - Login id from a login request
 * @returns {Object|null} User or null
 */
export function findUserByLogin(users, loginId) {
    const id = String(loginId || '').trim();
    if (!id) return null;
    const digits = id.replace(/\D/g, '');
    return (
        users.find((u) => u.phone && u.phone === id) ||
        users.find(
            (u) => digits.length >= PHONE_DIGITS && u.phone && u.phone.replace(/\D/g, '') === digits
        ) ||
        users.find((u) => u.account_id === id) ||
        users.find((u) => String(u.uid) === id) ||
        null
    );
}

/**
 * Gives every user a unique phone: keeps unique existing ones, replaces duplicates and
 * empty ones with the default phone of the uid
 * @param {Object[]} users - User records (not modified)
 * @returns {Object[]} Users whose phone has to change (with the new phone set)
 */
export function fixDuplicatePhones(users) {
    const seen = new Set();
    const changed = [];
    for (const user of [...users].sort((a, b) => a.uid - b.uid)) {
        if (user.phone && !seen.has(user.phone)) {
            seen.add(user.phone);
            continue;
        }
        const phone = phoneForUid(user.uid);
        seen.add(phone);
        changed.push({ ...user, phone });
    }
    return changed;
}
