/**
 * Login process (com.qinggan.app.login): local user data management.
 *
 * This part keeps the local store in sync with Login's Room DB and lets users be managed from a PC
 * over adb broadcasts. It does NOT perform login itself; the TSP REST API is answered by the shared
 * local server (lib/okhttp-local-server.js) and the login wiring is handled separately.
 *
 * Broadcasts (adb shell am broadcast -a <action> ...):
 *   ru.voboost.CREATE_USER   [--es name N] [--es phone P] [--ez owner true]
 *   ru.voboost.DELETE_USER   --es account_id A
 *   ru.voboost.SET_OWNER     --es account_id A [--ez owner true]
 *   ru.voboost.LIST_USERS
 */

import { Logger } from '../lib/logger.js';
import { INFO, DEBUG, ERROR } from './user-mod-log.js';
import { runAgent, getAndroidContext, registerClassSafe } from '../lib/utils.js';
import { installLocalServer, getLocalStore } from '../lib/okhttp-local-server.js';
import { installLoginGates } from '../lib/login-gates.js';
import { installPasswordlessSwitch } from '../lib/login-switch.js';
import {
    createUser,
    deleteUser,
    setOwner,
    setSlots,
    importUsers,
    listUsers,
} from '../lib/local-user-manager.js';

export const AGENT_META = {
    id: 'user',
    process: 'com.qinggan.app.launcher',
    boot: false,
};

const logger = new Logger('user-mod');

const CLS = {
    USER_DB_MANAGER: 'com.qinggan.app.common.UserDbManager',
};

const ACTIONS = {
    CREATE: 'ru.voboost.CREATE_USER',
    DELETE: 'ru.voboost.DELETE_USER',
    SET_OWNER: 'ru.voboost.SET_OWNER',
    LIST: 'ru.voboost.LIST_USERS',
};

/** Room stores soundId 0 for "no voice print"; the store uses -1 for "none" */
const ROOM_NO_VOICE = 0;

let context = null;
let store = null;

function userDb() {
    return Java.use(CLS.USER_DB_MANAGER).getInstance(context);
}

/** Reads non-guest users from Login's Room DB as plain objects */
function readRoomUsers() {
    const out = [];
    const list = userDb().getAllUsers();
    const size = list.size();
    for (let i = 0; i < size; i++) {
        const bean = list.get(i);
        const accountId = bean.getAccountId();
        if (!accountId || bean.isGuest() || accountId === '0' || accountId === 'guest') continue;
        const soundId = bean.getSoundId();
        out.push({
            account_id: accountId,
            uid: bean.getUserid(),
            name: bean.getName(),
            phone: bean.getNumber(),
            is_owner: bean.isOwner(),
            face_slot: bean.getFaceId(),
            voice_slot: soundId === ROOM_NO_VOICE ? -1 : soundId,
        });
        logger.debug(`${DEBUG.ROOM_USER} ${accountId}`);
    }
    return out;
}

function importFromRoom() {
    try {
        const users = readRoomUsers();
        const res = importUsers(store, users);
        logger.info(`${INFO.IMPORTED} +${res.added.length} ~${res.updated.length}`);
    } catch (e) {
        logger.error(`${ERROR.IMPORT} ${e.message}`);
    }
}

/** Mirrors face/voice slot and owner changes from Room into the store (e.g. after enrollment) */
function mirrorRoomWrites() {
    try {
        const UserDbManager = Java.use(CLS.USER_DB_MANAGER);
        const mirror = function (accountInfo) {
            try {
                const accountId = accountInfo.getAccountId();
                if (!accountId || accountId === '0' || accountId === 'guest') return;
                if (!store.getUser(accountId)) return;
                const soundId = accountInfo.getSoundId();
                setSlots(store, accountId, {
                    face_slot: accountInfo.getFaceId(),
                    voice_slot: soundId === ROOM_NO_VOICE ? -1 : soundId,
                });
                setOwner(store, accountId, accountInfo.isOwner());
                logger.info(`${INFO.SLOTS_MIRRORED} ${accountId}`);
            } catch (e) {
                logger.error(`${ERROR.MIRROR} ${e.message}`);
            }
        };
        for (const name of ['modifyUserInfo', 'modifyUserInfoWithRefreshTime']) {
            UserDbManager[name].implementation = function (accountInfo) {
                const result = this[name](accountInfo);
                mirror(accountInfo);
                return result;
            };
        }
    } catch (e) {
        logger.error(`${ERROR.MIRROR} ${e.message}`);
    }
}

// --- Broadcast handling ---

function onCreate(intent) {
    const res = createUser(store, {
        name: strExtra(intent, 'name'),
        phone: strExtra(intent, 'phone'),
        owner: intent.getBooleanExtra('owner', false),
    });
    if (res.ok) logger.info(`${INFO.USER_CREATED} ${res.user.account_id} ${res.user.phone}`);
    else logger.error(`${ERROR.CREATE_FAILED} ${res.error}`);
}

function onDelete(intent) {
    const accountId = strExtra(intent, 'account_id');
    const res = deleteUser(store, accountId);
    if (res.ok) logger.info(`${INFO.USER_DELETED} ${accountId}`);
    else logger.error(`${ERROR.DELETE_FAILED} ${accountId} ${res.error}`);
}

function onSetOwner(intent) {
    const accountId = strExtra(intent, 'account_id');
    const res = setOwner(store, accountId, intent.getBooleanExtra('owner', true));
    if (res.ok) logger.info(`${INFO.OWNER_SET} ${accountId}`);
    else logger.error(`${ERROR.OWNER_FAILED} ${accountId} ${res.error}`);
}

function onList() {
    for (const user of listUsers(store)) {
        logger.info(
            `${INFO.USER_LISTED} ${user.account_id} uid=${user.uid} phone=${user.phone} owner=${user.is_owner} face=${user.face_slot} voice=${user.voice_slot}`
        );
    }
}

function strExtra(intent, name) {
    const value = intent.getStringExtra(name);
    return value === null ? undefined : value;
}

function registerReceiver() {
    try {
        const handlers = {
            [ACTIONS.CREATE]: onCreate,
            [ACTIONS.DELETE]: onDelete,
            [ACTIONS.SET_OWNER]: onSetOwner,
            [ACTIONS.LIST]: onList,
        };
        const Receiver = registerClassSafe(
            {
                name: 'ru.voboost.UserManagementReceiver',
                superClass: Java.use('android.content.BroadcastReceiver'),
                methods: {
                    onReceive(ctx, intent) {
                        const action = intent.getAction();
                        const handler = handlers[action];
                        if (handler) {
                            try {
                                handler(intent);
                            } catch (e) {
                                logger.error(`${ERROR.RECEIVER} ${action} ${e.message}`);
                            }
                        }
                    },
                },
            },
            'android.content.BroadcastReceiver',
            logger
        );

        const IntentFilter = Java.use('android.content.IntentFilter');
        const filter = IntentFilter.$new();
        for (const action of Object.values(ACTIONS)) filter.addAction(action);
        context.registerReceiver(Receiver.$new(), filter);
        logger.info(INFO.RECEIVER_READY);
    } catch (e) {
        logger.error(`${ERROR.RECEIVER} ${e.message}`);
    }
}

function main() {
    logger.info(INFO.STARTING);

    context = getAndroidContext(logger);
    if (!context) {
        logger.error(ERROR.NO_CONTEXT);
        return;
    }

    installLocalServer();
    logger.info(INFO.SERVER_READY);

    // Readiness gates (TSP connect, network checks, cookie); not authentication
    installLoginGates(context);
    // Account tap: run the stock Tencent password login with a dummy password
    // (local server answers /base/user/pwdLoginWithTencent by phone)
    installPasswordlessSwitch(context);

    store = getLocalStore();
    if (!store) {
        logger.error(ERROR.NO_STORE);
        return;
    }

    importFromRoom();
    mirrorRoomWrites();
    registerReceiver();

    logger.info(INFO.STARTED);
}

runAgent(main);
