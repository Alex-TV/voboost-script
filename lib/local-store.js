/**
 * Storage of the local server: users and per-user data synced by the firmware.
 *
 * Two implementations with the same API:
 * - MemoryStore: plain JS, for tests;
 * - SqliteStore: android.database.sqlite through Frida, one DB file shared by all injected
 *   processes (WAL + busy timeout make concurrent writers in different processes safe).
 *
 * User record: { account_id, uid, name, phone, avatar, is_owner, face_slot, voice_slot,
 *                face_registered, voice_registered, created_at }
 * face_slot / voice_slot: ids in Login's Room DB (face_slot = DMS camera slot 1..10), -1 = none
 */

/** DB location; survives app data resets, copied by the backup scripts */
export const STORE_DIR = '/private/configs/voboost/';
export const STORE_PATH = STORE_DIR + 'local-server.db';

const SCHEMA_VERSION = '1';

/**
 * Normalizes a user record: fills defaults, coerces types
 * @param {Object} user - Partial user record (account_id required)
 * @returns {Object} Full user record
 */
export function normalizeUser(user) {
    return {
        account_id: String(user.account_id),
        uid: Number(user.uid) || 0,
        name: user.name || '',
        phone: user.phone || '',
        avatar: user.avatar || '',
        is_owner: Boolean(user.is_owner),
        face_slot: slot(user.face_slot),
        voice_slot: slot(user.voice_slot),
        face_registered: Boolean(user.face_registered),
        voice_registered: Boolean(user.voice_registered),
        created_at: Number(user.created_at) || Date.now(),
    };
}

function slot(value) {
    const n = Number(value);
    return value === undefined || value === null || value === '' || Number.isNaN(n) ? -1 : n;
}

/** In-memory store for tests */
export class MemoryStore {
    constructor() {
        this.users = new Map();
        this.data = new Map();
        this.meta = new Map();
    }

    /** @returns {Object[]} All users ordered by uid */
    listUsers() {
        return [...this.users.values()].map((u) => ({ ...u })).sort((a, b) => a.uid - b.uid);
    }

    /** @returns {Object|null} User by account id */
    getUser(accountId) {
        const user = this.users.get(String(accountId));
        return user ? { ...user } : null;
    }

    /** @returns {Object|null} User by numeric uid */
    getUserByUid(uid) {
        return this.listUsers().find((u) => u.uid === Number(uid)) || null;
    }

    /** Inserts or replaces a user */
    saveUser(user) {
        const full = normalizeUser(user);
        this.users.set(full.account_id, full);
        return { ...full };
    }

    /** Deletes a user with all its data */
    deleteUser(accountId) {
        const id = String(accountId);
        this.users.delete(id);
        for (const key of [...this.data.keys()]) {
            if (key.startsWith(id + '\n')) this.data.delete(key);
        }
    }

    /** @returns {string|null} Stored value */
    getData(accountId, key) {
        const value = this.data.get(`${accountId}\n${key}`);
        return value === undefined ? null : value;
    }

    /** Stores a value; returns true if it changed */
    putData(accountId, key, value) {
        const k = `${accountId}\n${key}`;
        if (this.data.get(k) === value) return false;
        this.data.set(k, value);
        return true;
    }

    getMeta(key) {
        return this.meta.has(key) ? this.meta.get(key) : null;
    }

    setMeta(key, value) {
        this.meta.set(key, String(value));
    }
}

/** SQLite store through Frida (must be used inside Java.perform) */
export class SqliteStore {
    /**
     * @param {string} [path] - DB file path
     */
    constructor(path = STORE_PATH) {
        const File = Java.use('java.io.File');
        const SQLiteDatabase = Java.use('android.database.sqlite.SQLiteDatabase');
        File.$new(path).getParentFile().mkdirs();
        // CREATE_IF_NECESSARY | ENABLE_WRITE_AHEAD_LOGGING
        const flags = 0x10000000 | 0x20000000;
        this.db = SQLiteDatabase.openDatabase
            .overload(
                'java.lang.String',
                'android.database.sqlite.SQLiteDatabase$CursorFactory',
                'int'
            )
            .call(SQLiteDatabase, path, null, flags);
        this.query('PRAGMA busy_timeout=5000');
        this.exec(
            'CREATE TABLE IF NOT EXISTS users (account_id TEXT PRIMARY KEY, uid INTEGER, json TEXT NOT NULL)'
        );
        this.exec(
            'CREATE TABLE IF NOT EXISTS user_data (account_id TEXT NOT NULL, key TEXT NOT NULL, ' +
                'value TEXT, updated_at INTEGER, PRIMARY KEY (account_id, key))'
        );
        this.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');
        if (this.getMeta('schema_version') === null) this.setMeta('schema_version', SCHEMA_VERSION);
    }

    listUsers() {
        return this.query('SELECT json FROM users ORDER BY uid').map((row) => JSON.parse(row[0]));
    }

    getUser(accountId) {
        const rows = this.query('SELECT json FROM users WHERE account_id = ?', [accountId]);
        return rows.length ? JSON.parse(rows[0][0]) : null;
    }

    getUserByUid(uid) {
        const rows = this.query('SELECT json FROM users WHERE uid = ?', [uid]);
        return rows.length ? JSON.parse(rows[0][0]) : null;
    }

    saveUser(user) {
        const full = normalizeUser(user);
        this.exec('INSERT OR REPLACE INTO users (account_id, uid, json) VALUES (?, ?, ?)', [
            full.account_id,
            full.uid,
            JSON.stringify(full),
        ]);
        return full;
    }

    deleteUser(accountId) {
        this.exec('DELETE FROM user_data WHERE account_id = ?', [accountId]);
        this.exec('DELETE FROM users WHERE account_id = ?', [accountId]);
    }

    getData(accountId, key) {
        const rows = this.query('SELECT value FROM user_data WHERE account_id = ? AND key = ?', [
            accountId,
            key,
        ]);
        return rows.length ? rows[0][0] : null;
    }

    putData(accountId, key, value) {
        if (this.getData(accountId, key) === value) return false;
        this.exec(
            'INSERT OR REPLACE INTO user_data (account_id, key, value, updated_at) VALUES (?, ?, ?, ?)',
            [accountId, key, value, Date.now()]
        );
        return true;
    }

    getMeta(key) {
        const rows = this.query('SELECT value FROM meta WHERE key = ?', [key]);
        return rows.length ? rows[0][0] : null;
    }

    setMeta(key, value) {
        this.exec('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', [key, value]);
    }

    /** Executes a statement; all arguments are bound as strings (SQLite applies column affinity) */
    exec(sql, args = []) {
        const values = Java.array(
            'java.lang.Object',
            args.map((a) => (a === null || a === undefined ? null : String(a)))
        );
        this.db.execSQL
            .overload('java.lang.String', '[Ljava.lang.Object;')
            .call(this.db, sql, values);
    }

    /** Runs a query; returns rows as arrays of strings */
    query(sql, args = []) {
        const values = Java.array(
            'java.lang.String',
            args.map((a) => String(a))
        );
        const cursor = this.db.rawQuery
            .overload('java.lang.String', '[Ljava.lang.String;')
            .call(this.db, sql, values);
        const rows = [];
        try {
            const columns = cursor.getColumnCount();
            while (cursor.moveToNext()) {
                const row = [];
                for (let i = 0; i < columns; i++)
                    row.push(cursor.isNull(i) ? null : cursor.getString(i));
                rows.push(row);
            }
        } finally {
            cursor.close();
        }
        return rows;
    }
}
