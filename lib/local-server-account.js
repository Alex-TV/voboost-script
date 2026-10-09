/**
 * Current account of the head unit as written by Login to /private/configs/token/accountInfo.
 * Format (AccountInfoBean): "...%<number>%<isOwner 0|1>%<accountId>%<userid>", or "guest".
 */

export const ACCOUNT_INFO_PATH = '/private/configs/token/accountInfo';

const SEPARATOR = '%';
const MIN_PARTS = 5;

/**
 * Parses accountInfo file content
 * @param {string|null} text - File content
 * @returns {{guest: boolean, accountId: string|null, uid: number|null, isOwner: boolean, number: string|null}}
 */
export function parseAccountInfo(text) {
    const value = (text || '').trim();
    const parts = value.split(SEPARATOR);
    if (!value || value === 'guest' || parts.length < MIN_PARTS) {
        return { guest: true, accountId: null, uid: null, isOwner: false, number: null };
    }
    const n = parts.length;
    const uid = Number.parseInt(parts[n - 1], 10);
    return {
        guest: false,
        accountId: parts[n - 2] || null,
        uid: Number.isNaN(uid) ? null : uid,
        isOwner: parts[n - 3] === '1',
        number: parts[n - 4] || null,
    };
}
