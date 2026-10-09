import { Logger } from '../lib/logger.js';
import { INFO, DEBUG, ERROR } from './user-mod-log.js';

import {
    DEFAULT_USER_FILE,
    USER_CONFIG_DIR,
    MAX_ACCOUNTS_INCLUDING_GUEST,
    FACE_ID_SUFFIX,
    VEHICLE_SETTINGS_TYPE,
    runAgent,
    saveUserConfig,
    loadUserConfig,
    initDefaultUser,
    getAndroidContext,
    generateAuthTokens,
    parseJWTToken,
    scheduleOnMainThreadSafe,
    formatLocalAccountId,
    uidForSlot,
    slotFromAccountId,
    isLocalAccountId,
    coerceUserUid,
    findNextFreeSlot,
    ensureUserSettings,
    setVehicleSettings,
    setDeviceSetting,
    isAccessTokenExpired,
} from '../lib/utils.js';

const BROADCAST_CREATE_USER = 'ru.voboost.CREATE_USER';
const BROADCAST_DELETE_USER = 'ru.voboost.DELETE_USER';
const BROADCAST_RESTORE_USERS = 'ru.voboost.RESTORE_USERS';
const BROADCAST_LIST_USERS = 'ru.voboost.LIST_USERS';
const DEFAULT_PASSWORD = '000000';
const DEFAULT_AVATAR =
    'https://img.dsmp.voyah.com.cn/img/wechat-miniprogram/defaultUserLogo.png';
const GUEST_UID = 0;
const GUEST_AID = '0';

const logger = new Logger('user-mod');

let defaultUserData = null;
let broadcastReceiver = null;
let Response = null;
let RestResponse = null;
let TspManager = null;
let UserDbManager = null;
let LoginServiceInterfaceImpl = null;
let AccountInfoBean = null;
let RestError = null;
let AfterLoginUtil = null;
let LoginService = null;
let RefreshTokenUtils = null;
let LoginTokenSaveUtil = null;
let TencentLoginResult = null;
let TencentDataBean = null;
let TencenUserInfoBean = null;
let AuthLoginResponseItem = null;
let UserInfo = null;
let Data = null;
let context = null;

function createRestPair(body) {
    const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
    const mockHeaders = HeadersBuilder.$new().build();
    const mockResponse = Response.success(body, mockHeaders);
    return RestResponse.$new(mockResponse);
}

function createBaseBeanSuccess() {
    const BaseBean = Java.use('com.qinggan.tsp.models.BaseBean');
    const bean = BaseBean.$new();
    bean.setStatusCode('0');
    bean.setStatusMessage('ok');
    return bean;
}

function failCallback(callback, message) {
    try {
        const error = RestError.$new();
        error.setMessage(message || 'error');
        callback.failure(error);
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'failCallback: ' + e.message);
    }
}

function initializeDefaultUser() {
    try {
        defaultUserData = initDefaultUser(logger);
        if (defaultUserData) {
            logger.debug(DEBUG.DEFAULT_USER_LOADED + JSON.stringify(defaultUserData));
            logger.info(INFO.DEFAULT_USER_INIT);
        } else {
            logger.error(ERROR.DEFAULT_USER_LOAD_FAILED + DEFAULT_USER_FILE);
        }
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + e.message);
        logger.error(e.stack);
    }
}

function generateNextUserId() {
    const slot = findNextFreeSlot(logger);
    if (slot === null) {
        logger.error(ERROR.SLOTS_FULL);
        return null;
    }
    const userId = formatLocalAccountId(slot);
    logger.debug(DEBUG.SLOT_ALLOCATED + userId);
    return userId;
}

function checkUserInRoomDb(accountId) {
    try {
        const result = UserDbManager.getInstance(context).getAccountByAccountId(accountId);
        const exists = result !== null && result !== undefined;
        logger.debug(
            exists ? DEBUG.ROOM_DB_USER_FOUND + accountId : DEBUG.ROOM_DB_USER_NOT_FOUND + accountId
        );
        return exists;
    } catch (e) {
        logger.error(ERROR.ROOM_DB_CHECK_FAILED + 'checkUserInRoomDb: ' + e.message);
        return false;
    }
}

function deleteUserFromRoomDb(accountId) {
    try {
        UserDbManager.getInstance(context).delUserByAid(accountId);
        logger.debug(DEBUG.USER_DELETED_FROM_DB + accountId);
        return true;
    } catch (e) {
        logger.error(ERROR.ROOM_DB_CHECK_FAILED + 'deleteUserFromRoomDb: ' + e.message);
        return false;
    }
}

function getCurrentAccountId() {
    try {
        const currentAccount = UserDbManager.getInstance(context).getCurrentAccount();
        if (currentAccount) {
            const accountId = currentAccount.getAccountId();
            logger.debug(DEBUG.CURRENT_ACCOUNT + accountId);
            return accountId;
        }
        return null;
    } catch (e) {
        logger.error(ERROR.ROOM_DB_CHECK_FAILED + 'getCurrentAccountId: ' + e.message);
        return null;
    }
}

function createFakeAuthLoginResponseItem(userData) {
    try {
        const uid = coerceUserUid(userData.user_id, userData.account_id);
        const aid = userData.account_id || 'unknown';
        const tokens = generateAuthTokens(uid, aid);

        if (!tokens.access_token || !tokens.refresh_token) {
            logger.error(ERROR.TOKEN_GENERATION_FAILED + 'empty tokens');
            return null;
        }

        const authItem = AuthLoginResponseItem.$new();
        authItem.errorCode.value = 0;
        authItem.errorMsg.value = 'success';
        authItem.httpCode.value = 200;

        const userInfo = UserInfo.$new();
        userInfo.setUid(uid);
        userInfo.setMobilePhone(userData.number || '+79000000000');
        userInfo.setNickName(userData.name || 'User');
        userInfo.setUserName(userData.name || 'User');
        userInfo.setAvatar(userData.icon_path || DEFAULT_AVATAR);

        const data = Data.$new();
        data.setAccesstoken(tokens.access_token);
        data.setRefreshtoken(tokens.refresh_token);
        data.setUserInfo(userInfo);
        authItem.setData(data);

        logger.debug(DEBUG.ACCOUNT_INFO_GENERATED + 'AuthLoginResponseItem for ' + aid);
        return authItem;
    } catch (e) {
        logger.error(ERROR.ACCOUNT_INFO_FAILED + 'createFakeAuthLoginResponseItem: ' + e.message);
        logger.error(e.stack);
        return null;
    }
}

function createTencentLoginResult(userData, phoneFallback) {
    const uid = coerceUserUid(userData.user_id, userData.account_id);
    const aid = userData.account_id || formatLocalAccountId(1);
    const tokens = generateAuthTokens(uid, aid);

    const result = TencentLoginResult.$new();
    result.setStatusCode('0');
    result.setStatusMessage('success');

    const data = TencentDataBean.$new();
    data.setAccesstoken(tokens.access_token);
    data.setRefreshtoken(tokens.refresh_token);
    data.setCookie(userData.cookie || 'local_cookie_' + Date.now());

    const userInfo = TencenUserInfoBean.$new();
    userInfo.setUid(uid);
    userInfo.setMobilePhone(userData.number || phoneFallback || '+79000000000');
    userInfo.setAid(aid);
    userInfo.setNickName(userData.name || 'User');
    userInfo.setUserName(userData.name || 'User');
    userInfo.setAvatar(userData.icon_path || DEFAULT_AVATAR);

    data.setUserInfo(userInfo);
    result.setData(data);
    return result;
}

function buildUserDataForSlot(slot, overrides) {
    const base = defaultUserData
        ? JSON.parse(JSON.stringify(defaultUserData))
        : {
              face_id: -1,
              sound_id: 0,
              name: 'User',
              number: '+79000000000',
              icon_path: DEFAULT_AVATAR,
              is_owner: false,
              settings: { vehicleSettings: {}, device_settings: {} },
          };

    const accountId = formatLocalAccountId(slot);
    const uid = uidForSlot(slot);
    const tokens = generateAuthTokens(uid, accountId);

    const userData = Object.assign(base, overrides || {}, {
        user_id: uid,
        account_id: accountId,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        cookie: (overrides && overrides.cookie) || 'local_cookie_' + accountId,
        updated_at: new Date().toISOString(),
        created_at: (overrides && overrides.created_at) || new Date().toISOString(),
    });
    ensureUserSettings(userData);
    return userData;
}

function createUser(requestedUserId, filePath, token) {
    try {
        let slot = null;
        let userId = requestedUserId || null;

        if (userId) {
            slot = slotFromAccountId(userId);
            if (!slot) {
                logger.error(ERROR.USER_CREATE_FAILED + 'invalid user id: ' + userId);
                return null;
            }
        } else {
            slot = findNextFreeSlot(logger);
            if (slot === null) {
                logger.info(INFO.SLOTS_FULL);
                return null;
            }
            userId = formatLocalAccountId(slot);
        }

        let userData = null;
        if (filePath) {
            const FileInputStream = Java.use('java.io.FileInputStream');
            const InputStreamReader = Java.use('java.io.InputStreamReader');
            const BufferedReader = Java.use('java.io.BufferedReader');
            const fis = FileInputStream.$new(filePath);
            const reader = BufferedReader.$new(InputStreamReader.$new(fis));
            let line;
            let content = '';
            while ((line = reader.readLine()) !== null) {
                content += line + '\n';
            }
            reader.close();
            if (content.endsWith('\n')) {
                content = content.slice(0, -1);
            }
            userData = JSON.parse(content);
            logger.info(INFO.USER_CREATED_FROM_FILE + userId);
        } else {
            userData = buildUserDataForSlot(slot, null);
            logger.debug(DEBUG.USER_CREATED_DEFAULT);
        }

        userData.user_id = uidForSlot(slot);
        userData.account_id = userId;
        userData.updated_at = new Date().toISOString();
        ensureUserSettings(userData);

        if (token) {
            userData.access_token = token;
        }
        if (!userData.access_token || !userData.refresh_token) {
            const tokens = generateAuthTokens(userData.user_id, userData.account_id);
            userData.access_token = tokens.access_token;
            userData.refresh_token = tokens.refresh_token;
        }

        saveUserConfig(userId, userData, logger);
        logger.info(INFO.USER_CREATED + userId);

        const authLoginResponseItem = createFakeAuthLoginResponseItem(userData);
        if (!authLoginResponseItem) {
            return null;
        }

        try {
            const accounts = UserDbManager.getInstance(context).getAllUsers();
            if (accounts && listSize(accounts) >= MAX_ACCOUNTS_INCLUDING_GUEST) {
                logger.info(INFO.SLOTS_FULL);
                return null;
            }

            const accountInfo = AfterLoginUtil.createOrUpdateLocalAccountLock(
                context,
                authLoginResponseItem,
                false,
                true
            );
            logger.info(INFO.DIRECT_ACCOUNT_CREATION + userId);

            if (accountInfo) {
                AfterLoginUtil.loginSuccess(context, accountInfo);
                logger.info(INFO.LOGIN_SUCCESS + userId);
                try {
                    TspManager.getInstance(context).setGlobalToken(authLoginResponseItem);
                    AfterLoginUtil.saveLoginData(context, authLoginResponseItem, false);
                } catch (e) {
                    logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'setGlobalToken: ' + e.message);
                }
            }
        } catch (e) {
            logger.error(ERROR.DIRECT_CALL_FAILED + e.message);
            logger.error(e.stack);
        }

        return userId;
    } catch (e) {
        logger.error(ERROR.USER_CREATE_FAILED + e.message);
        logger.error(e.stack);
        return null;
    }
}

function deleteUser(userId) {
    try {
        if (!isLocalAccountId(userId)) {
            logger.error(ERROR.USER_DELETE_FAILED + 'invalid id: ' + userId);
            return false;
        }
        deleteUserFromRoomDb(userId);
        const javaFile = Java.use('java.io.File');
        const file = javaFile.$new(USER_CONFIG_DIR + userId + '.json');
        if (file.exists()) {
            file.delete();
            logger.info(INFO.USER_DELETED + userId);
            return true;
        }
        logger.error(ERROR.USER_DELETE_FAILED + 'file not found');
        return false;
    } catch (e) {
        logger.error(ERROR.USER_DELETE_FAILED + e.message);
        return false;
    }
}

function restoreUsers() {
    try {
        const javaFile = Java.use('java.io.File');
        const dir = javaFile.$new(USER_CONFIG_DIR);
        const restored = [];

        if (!dir.exists()) {
            logger.debug(DEBUG.USER_LIST_EMPTY);
            return restored;
        }

        const files = dir.listFiles();
        for (let i = 0; i < files.length; i++) {
            const file = files[i];
            const fileName = file.getName();
            const match = fileName.match(/^local_user_(\d+)\.json$/);
            if (!match || file.isDirectory()) {
                continue;
            }

            const userId = fileName.slice(0, -5);
            let userData = loadUserConfig(userId, logger);
            if (!userData) {
                logger.error(ERROR.USER_FILE_LOAD_FAILED + userId);
                continue;
            }

            const slot = slotFromAccountId(userId);
            userData.user_id = coerceUserUid(userData.user_id, userId);
            if (slot) {
                userData.user_id = uidForSlot(slot);
            }
            userData.account_id = userId;

            const existsInDb = checkUserInRoomDb(userId);
            const tokensNeedRefresh =
                !userData.access_token ||
                !userData.refresh_token ||
                isAccessTokenExpired(userData.access_token, logger);

            if (tokensNeedRefresh) {
                const tokens = generateAuthTokens(userData.user_id, userData.account_id);
                userData.access_token = tokens.access_token;
                userData.refresh_token = tokens.refresh_token;
                saveUserConfig(userId, userData, logger);
                logger.info(INFO.USER_TOKEN_REFRESHED + userId);
            }

            if (existsInDb) {
                if (tokensNeedRefresh) {
                    try {
                        const account = UserDbManager.getInstance(context).getAccountByAccountId(
                            userId
                        );
                        if (account) {
                            account.setAccessToken(userData.access_token);
                            account.setRefreshToken(userData.refresh_token);
                            UserDbManager.getInstance(context).modifyUserInfoWithRefreshTime(
                                account
                            );
                            logger.info(INFO.USER_UPDATED_IN_DB + userId);
                        }
                    } catch (e) {
                        logger.error(ERROR.ROOM_DB_UPDATE_FAILED + e.message);
                    }
                } else {
                    logger.debug(DEBUG.RESTORE_USER_SKIPPING + userId);
                }
                continue;
            }

            logger.debug(DEBUG.RESTORE_USER_CREATING + userId);
            saveUserConfig(userId, userData, logger);
            const authItem = createFakeAuthLoginResponseItem(userData);
            if (!authItem) {
                continue;
            }
            try {
                AfterLoginUtil.createOrUpdateLocalAccountLock(context, authItem, false, true);
                logger.info(INFO.DIRECT_ACCOUNT_CREATION + userId);
                restored.push(userId);
            } catch (e) {
                logger.error(ERROR.DIRECT_CALL_FAILED + e.message);
            }
        }

        logger.info(INFO.USERS_RESTORED + restored.length + ' users');
        return restored;
    } catch (e) {
        logger.error(ERROR.USER_RESTORE_FAILED + e.message);
        return [];
    }
}

function handleListUsers() {
    try {
        const javaFile = Java.use('java.io.File');
        const dir = javaFile.$new(USER_CONFIG_DIR);
        const userList = [];
        if (dir.exists()) {
            const files = dir.listFiles();
            for (let i = 0; i < files.length; i++) {
                const fileName = files[i].getName();
                if (fileName.match(/^local_user_\d+\.json$/) && !files[i].isDirectory()) {
                    userList.push(fileName.slice(0, -5));
                }
            }
        }
        logger.debug(DEBUG.USER_LIST_COUNT + userList.length);
        logger.debug(DEBUG.USER_LIST_RETURNED + (userList.join(', ') || DEBUG.USER_LIST_EMPTY));
        return userList;
    } catch (e) {
        logger.error(ERROR.USER_LIST_FAILED + e.message);
        return [];
    }
}

function registerBroadcastReceiver() {
    try {
        const IntentFilter = Java.use('android.content.IntentFilter');
        const UserManagementReceiver = Java.registerClass({
            name: 'ru.voboost.UserManagementReceiver',
            superClass: Java.use('android.content.BroadcastReceiver'),
            methods: {
                onReceive: [
                    {
                        returnType: 'void',
                        argumentTypes: ['android.content.Context', 'android.content.Intent'],
                        implementation: function (_ctx, intent) {
                            try {
                                if (!intent) return;
                                const action = intent.getAction();
                                if (!action) return;
                                logger.debug(DEBUG.BROADCAST_COMMAND_RECEIVED + action);

                                if (action === BROADCAST_CREATE_USER) {
                                    const userId = intent.getStringExtra('user_id') || null;
                                    const filePath = intent.getStringExtra('file_path') || null;
                                    const token = intent.getStringExtra('token') || null;
                                    const result = createUser(userId, filePath, token);
                                    if (result) {
                                        logger.info(INFO.USER_CREATED + result);
                                    }
                                } else if (action === BROADCAST_DELETE_USER) {
                                    const userId = intent.getStringExtra('user_id');
                                    if (userId && deleteUser(userId)) {
                                        logger.info(INFO.USER_DELETED + userId);
                                    }
                                } else if (action === BROADCAST_RESTORE_USERS) {
                                    const restored = restoreUsers();
                                    logger.info(INFO.USERS_RESTORED + restored.length);
                                } else if (action === BROADCAST_LIST_USERS) {
                                    const userList = handleListUsers();
                                    logger.debug(
                                        DEBUG.USER_LIST_BROADCAST +
                                            (userList.join(', ') || DEBUG.USER_LIST_EMPTY)
                                    );
                                }
                            } catch (e) {
                                logger.error(ERROR.BROADCAST_PARSE_FAILED + e.message);
                            }
                        },
                    },
                ],
            },
        });

        const intentFilter = IntentFilter.$new();
        intentFilter.addAction(BROADCAST_CREATE_USER);
        intentFilter.addAction(BROADCAST_DELETE_USER);
        intentFilter.addAction(BROADCAST_RESTORE_USERS);
        intentFilter.addAction(BROADCAST_LIST_USERS);

        const receiverInstance = UserManagementReceiver.$new();
        const loginServiceInstance = LoginService.getInstance();
        if (loginServiceInstance) {
            loginServiceInstance.registerReceiver(receiverInstance, intentFilter);
            broadcastReceiver = receiverInstance;
            logger.info(INFO.BROADCAST_REGISTERED + BROADCAST_CREATE_USER);
        } else {
            logger.error(ERROR.CONTEXT_GET_FAILED + 'LoginService.getInstance() null');
        }
    } catch (e) {
        logger.error(ERROR.BROADCAST_REGISTER_FAILED + e.message);
        logger.error(e.stack);
    }
}

function saveAuthLoginData(authLoginResponseItem, isGuest) {
    try {
        const SplitBean = Java.use('com.qinggan.account.AccountInfoBean');
        const System = Java.use('java.lang.System');
        const sb = Java.use('java.lang.StringBuilder').$new();
        sb.append(authLoginResponseItem.getData().getAccesstoken());
        sb.append(SplitBean.SPLITTAG.value);
        sb.append(authLoginResponseItem.getData().getRefreshtoken());
        sb.append(SplitBean.SPLITTAG.value);
        sb.append(System.currentTimeMillis());
        sb.append(SplitBean.SPLITTAG.value);
        sb.append(isGuest ? '0' : '1');
        LoginTokenSaveUtil.saveLoginToken(sb.toString());
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'saveAuthLoginData: ' + e.message);
    }
}

function updateAuthDataInDB(authLoginResponseItem) {
    try {
        const AccountUserManager = Java.use('com.qinggan.account.AccountUserManager');
        if (!AccountUserManager.isLogined()) {
            logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'not logged in, skip DB update');
            return;
        }
        saveAuthLoginData(authLoginResponseItem, false);
        try {
            TspManager.getInstance(context).setGlobalToken(authLoginResponseItem);
        } catch (e) {
            logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'setGlobalToken failed: ' + e.message);
        }
        const currentAccount = UserDbManager.getInstance(context).getCurrentAccount();
        if (currentAccount) {
            currentAccount.setAccessToken(authLoginResponseItem.getData().getAccesstoken());
            currentAccount.setRefreshToken(authLoginResponseItem.getData().getRefreshtoken());
            UserDbManager.getInstance(context).modifyUserInfo(currentAccount);
        }
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'updateAuthDataInDB: ' + e.message);
    }
}

function listSize(list) {
    if (!list) return 0;
    if (typeof list.size === 'function') return list.size();
    return list.length || 0;
}

function listGet(list, index) {
    if (typeof list.get === 'function') return list.get(index);
    return list[index];
}

function findUserByPhone(phoneNumber) {
    try {
        const accounts = UserDbManager.getInstance(context).getAllUsers();
        const n = listSize(accounts);
        for (let i = 0; i < n; i++) {
            const account = Java.cast(listGet(accounts, i), AccountInfoBean);
            if (phoneNumber === account.getNumber()) {
                return {
                    user_id: account.getUserid(),
                    account_id: account.getAccountId(),
                    is_owner: account.isOwner(),
                    name: account.getName(),
                    number: account.getNumber(),
                    icon_path: account.getIconPath(),
                    access_token: account.getAccessToken(),
                    refresh_token: account.getRefreshToken(),
                    cookie: 'local_cookie_' + account.getAccountId(),
                };
            }
        }
        return null;
    } catch (e) {
        logger.error(ERROR.USER_LIST_FAILED + 'findUserByPhone: ' + e.message);
        return null;
    }
}

function findUserByUID(uid) {
    try {
        const accounts = UserDbManager.getInstance(context).getAllUsers();
        const target = coerceUserUid(uid, null);
        const n = listSize(accounts);
        for (let i = 0; i < n; i++) {
            const account = Java.cast(listGet(accounts, i), AccountInfoBean);
            if (target === account.getUserid()) {
                return {
                    user_id: account.getUserid(),
                    account_id: account.getAccountId(),
                    is_owner: account.isOwner(),
                    name: account.getName(),
                    number: account.getNumber(),
                    icon_path: account.getIconPath(),
                    access_token: account.getAccessToken(),
                    refresh_token: account.getRefreshToken(),
                    cookie: 'local_cookie_' + account.getAccountId(),
                };
            }
        }
        return null;
    } catch (e) {
        logger.error(ERROR.USER_LIST_FAILED + 'findUserByUID: ' + e.message);
        return null;
    }
}

function switchToAccountLocally(accountInfoBean) {
    try {
        if (!accountInfoBean) {
            logger.error(ERROR.SWITCH_FAILED + 'null account');
            return false;
        }
        const accountId = accountInfoBean.getAccountId();
        let userData = loadUserConfig(accountId, logger);
        if (!userData) {
            userData = {
                user_id: accountInfoBean.getUserid(),
                account_id: accountId,
                name: accountInfoBean.getName(),
                number: accountInfoBean.getNumber(),
                icon_path: accountInfoBean.getIconPath(),
            };
        }
        userData.user_id = coerceUserUid(userData.user_id, accountId);
        userData.account_id = accountId;

        const authItem = createFakeAuthLoginResponseItem(userData);
        if (!authItem) {
            logger.error(ERROR.SWITCH_FAILED + 'auth item');
            return false;
        }

        AfterLoginUtil.saveLoginData(context, authItem, false);
        TspManager.getInstance(context).setGlobalToken(authItem);
        const account = AfterLoginUtil.createOrUpdateLocalAccountLock(
            context,
            authItem,
            accountInfoBean.isOwner(),
            false
        );
        if (account) {
            AfterLoginUtil.loginSuccess(context, account);
            saveUserConfig(accountId, Object.assign(userData, {
                access_token: authItem.getData().getAccesstoken(),
                refresh_token: authItem.getData().getRefreshtoken(),
                updated_at: new Date().toISOString(),
            }), logger);
            logger.info(INFO.SWITCH_NO_PASSWORD + accountId);
            return true;
        }
        logger.error(ERROR.SWITCH_FAILED + 'createOrUpdate returned null');
        return false;
    } catch (e) {
        logger.error(ERROR.SWITCH_FAILED + e.message);
        logger.error(e.stack);
        return false;
    }
}

function buildBindUserResponseFromRoom() {
    const accounts = UserDbManager.getInstance(context).getAllUsers();
    const BindUserBean = Java.use('com.qinggan.tsp.models.account.BindUserBean');
    const DataBean = Java.use('com.qinggan.tsp.models.account.BindUserBean$DataBean');
    const BindUserInfo = Java.use('com.qinggan.tsp.models.account.BindUserBean$BindUserInfo');

    const bindUserInfoList = Java.use('java.util.ArrayList').$new();
    let count = 0;
    const n = listSize(accounts);

    for (let i = 0; i < n; i++) {
        const user = Java.cast(listGet(accounts, i), AccountInfoBean);
        let isGuestUser = false;
        try {
            isGuestUser = user.isGuest();
        } catch (_e) {
            isGuestUser = false;
        }
        const name = user.getName();
        if (isGuestUser || name === 'guest' || name === '0') {
            continue;
        }
        const bindInfo = BindUserInfo.$new();
        bindInfo.setUserAccountId(user.getAccountId());
        bindInfo.setUserName(user.getName());
        bindInfo.setMobilePhone(user.getNumber());
        bindInfo.setNickname(user.getName());
        bindInfo.setAvatar(user.getIconPath() || DEFAULT_AVATAR);
        bindInfo.setRelationShip(user.isOwner() ? 1 : 0);
        bindUserInfoList.add(bindInfo);
        count++;
    }

    const data = DataBean.$new();
    data.setCount(String(count));
    data.setCarOwner(false);
    data.setUserInfos(bindUserInfoList);

    const response = BindUserBean.$new();
    response.setStatusCode('0');
    response.setStatusMessage('成功');
    response.setData(data);
    return response;
}

function hookFindBindUserListMethod(methodName) {
    try {
        TspManager[methodName].overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (_deviceId, _deviceType, restCallback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.' + methodName);
            const RestCallback = Java.use('com.qinggan.tsp.restmiddle.RestCallback');
            let retainedCallback = Java.retain(Java.cast(restCallback, RestCallback));
            try {
                const response = buildBindUserResponseFromRoom();
                logger.debug(DEBUG.USER_LIST_RETURNED + 'bind count ready');
                const restResp = createRestPair(response);
                scheduleOnMainThreadSafe(() => {
                    try {
                        retainedCallback.success(response, restResp);
                    } finally {
                        retainedCallback = null;
                    }
                }, logger);
            } catch (e) {
                logger.error(ERROR.SETTINGS_LOAD_FAILED + methodName + ': ' + e.message);
                failCallback(retainedCallback, e.message);
                retainedCallback = null;
            }
        };
        logger.debug(DEBUG.HOOK_INSTALLED + methodName);
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + methodName + ': ' + e.message);
    }
}

function hookShowLoginPwdView() {
    try {
        const QGViewManager = Java.use('com.qinggan.app.login.manager.QGViewManager');
        QGViewManager.showLoginPwdView.overload(
            'com.qinggan.app.login.AccountInfoBean'
        ).implementation = function (userInfo) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'QGViewManager.showLoginPwdView');
            try {
                if (userInfo && switchToAccountLocally(userInfo)) {
                    return;
                }
            } catch (e) {
                logger.error(ERROR.SWITCH_FAILED + e.message);
            }
            this.showLoginPwdView(userInfo);
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'showLoginPwdView');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'showLoginPwdView: ' + e.message);
    }
}

function hookRequestCheckPassword() {
    try {
        const UICallbackUtils = Java.use('com.qinggan.app.login.UICallbackUtils');
        const RestCode = Java.use('com.qinggan.app.login.RestCode');
        LoginServiceInterfaceImpl.requestCheckPassword.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.app.login.ICommonResp'
        ).implementation = function (password, _loginId, callback) {
            if (password === DEFAULT_PASSWORD) {
                UICallbackUtils.callBack(callback, '0', '成功');
                logger.debug(DEBUG.BIND_REQUEST_RECEIVED + 'Password check passed');
            } else {
                UICallbackUtils.callBack(callback, RestCode.FAILED.value, '密码错误');
            }
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'requestCheckPassword');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'requestCheckPassword: ' + e.message);
    }
}

function hookVerifyTencentPassword() {
    try {
        TspManager.verifyTencentPassword.overload(
            'java.lang.String',
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (_vin, _cookie, _password, restCallback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'verifyTencentPassword');
            const bean = createBaseBeanSuccess();
            restCallback.success(bean, createRestPair(bean));
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'verifyTencentPassword');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'verifyTencentPassword: ' + e.message);
    }
}

function hookTencentPasswordLoginEncrypt() {
    try {
        TspManager.tencentPasswordLoginEncrypt.overload(
            'java.lang.String',
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (_vin, phone, _password, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'tencentPasswordLoginEncrypt phone=' + phone);
            try {
                let userData = findUserByPhone(phone);
                if (!userData) {
                    const slot = findNextFreeSlot(logger);
                    if (slot === null) {
                        failCallback(callback, 'slots full');
                        return;
                    }
                    userData = buildUserDataForSlot(slot, {
                        name: 'Password User',
                        number: phone,
                    });
                    saveUserConfig(userData.account_id, userData, logger);
                    logger.info(INFO.USER_CREATED + userData.account_id);
                } else {
                    const tokens = generateAuthTokens(userData.user_id, userData.account_id);
                    userData.access_token = tokens.access_token;
                    userData.refresh_token = tokens.refresh_token;
                    if (isLocalAccountId(userData.account_id)) {
                        saveUserConfig(userData.account_id, userData, logger);
                    }
                }

                const result = createTencentLoginResult(userData, phone);
                callback.success(result, createRestPair(result));
            } catch (e) {
                logger.error(ERROR.SETTINGS_LOAD_FAILED + 'tencentPasswordLoginEncrypt: ' + e.message);
                failCallback(callback, e.message);
            }
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'tencentPasswordLoginEncrypt');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'tencentPasswordLoginEncrypt: ' + e.message);
    }
}

function hookSyncDevice() {
    try {
        TspManager.syncDevice.overload(
            'java.lang.String',
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (_sw, _hw, _engine, callback) {
            const SyncDeviceResponse = Java.use('com.qinggan.tsp.models.gwm.SyncDeviceResponse');
            const HeaderBean = Java.use('com.qinggan.tsp.models.gwm.SyncDeviceResponse$HeaderBean');
            const BodyBean = Java.use('com.qinggan.tsp.models.gwm.SyncDeviceResponse$BodyBean');
            const response = SyncDeviceResponse.$new();
            const body = BodyBean.$new();
            body.setFlag('0');
            body.setMsg('ok');
            response.setHeader(HeaderBean.$new());
            response.setBody(body);
            callback.success(response, createRestPair(response));
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'syncDevice');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'syncDevice: ' + e.message);
    }
}

function hookPreferenceSaveLoad() {
    try {
        TspManager.addUserDeviceSettingPreference.overload(
            'java.lang.String',
            'int',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (deviceId, type, value, callback) {
            try {
                const accountId = getCurrentAccountId();
                if (!accountId) {
                    failCallback(callback, 'no current user');
                    return;
                }
                let userData = loadUserConfig(accountId, logger) || { account_id: accountId };
                setDeviceSetting(userData, deviceId, type, value);
                saveUserConfig(accountId, userData, logger);
                logger.info(INFO.SETTINGS_SAVED + deviceId + ' for ' + accountId);
                const bean = createBaseBeanSuccess();
                callback.success(bean, createRestPair(bean));
            } catch (e) {
                failCallback(callback, e.message);
            }
        };

        TspManager.addUserSettingPreference.overload(
            'java.lang.String',
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (_deviceType, type, content, callback) {
            try {
                const accountId = getCurrentAccountId();
                if (!accountId) {
                    failCallback(callback, 'no current user');
                    return;
                }
                let userData = loadUserConfig(accountId, logger) || { account_id: accountId };
                ensureUserSettings(userData);
                if (type === VEHICLE_SETTINGS_TYPE) {
                    setVehicleSettings(userData, content);
                } else {
                    userData.settings[type] = JSON.parse(content);
                }
                saveUserConfig(accountId, userData, logger);
                logger.info(INFO.SETTINGS_SAVED + type + ' for ' + accountId);
                const bean = createBaseBeanSuccess();
                callback.success(bean, createRestPair(bean));
            } catch (e) {
                failCallback(callback, e.message);
            }
        };

        TspManager.getUserSettingPreference.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (_deviceType, type, callback) {
            try {
                const accountId = getCurrentAccountId();
                if (!accountId) {
                    failCallback(callback, 'no current user');
                    return;
                }
                const userData = loadUserConfig(accountId, logger) || {};
                const settings = userData.settings || {};
                const UserSettingResp = Java.use('com.qinggan.tsp.models.setting.UserSettingResp');
                const DataCls = Java.use('com.qinggan.tsp.models.setting.UserSettingResp$Data');
                const UserSetting = Java.use(
                    'com.qinggan.tsp.models.setting.UserSettingResp$UserSetting'
                );
                const resp = UserSettingResp.$new();
                const data = DataCls.$new();
                const userSetting = UserSetting.$new();
                const content = settings[type]
                    ? typeof settings[type] === 'string'
                        ? settings[type]
                        : JSON.stringify(settings[type])
                    : '{}';
                userSetting.setContent(content);
                data.setBaseUserSettingVoList(Java.use('java.util.ArrayList').$new());
                data.getBaseUserSettingVoList().add(userSetting);
                resp.setData(data);
                callback.success(resp, createRestPair(resp));
            } catch (e) {
                failCallback(callback, e.message);
            }
        };

        TspManager.getNewUserSettingPreference.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (deviceType, type, callback) {
            try {
                const accountId = getCurrentAccountId();
                if (!accountId) {
                    failCallback(callback, 'no current user');
                    return;
                }
                const userData = loadUserConfig(accountId, logger) || {};
                const settings = userData.settings || {};
                const TspNewDataCenterBean = Java.use(
                    'com.qinggan.tsp.models.setting.TspNewDataCenterBean'
                );
                const ContentBean = Java.use(
                    'com.qinggan.tsp.models.setting.TspNewDataCenterBean$ContentBean'
                );
                const bean = TspNewDataCenterBean.$new();
                bean.setData(Java.use('java.util.ArrayList').$new());
                const contentBean = ContentBean.$new();
                contentBean.setType(type);
                contentBean.setDeviceType(deviceType);
                const content = settings[type]
                    ? typeof settings[type] === 'string'
                        ? settings[type]
                        : JSON.stringify(settings[type])
                    : '{}';
                contentBean.setContent(content);
                contentBean.setSid(0);
                bean.getData().add(contentBean);
                callback.success(bean, createRestPair(bean));
            } catch (e) {
                failCallback(callback, e.message);
            }
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'preference hooks');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'preference: ' + e.message);
    }
}

function hookQueryAccountInfo() {
    try {
        TspManager.getAccountInfo.overload(
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (callback) {
            try {
                const accountId = getCurrentAccountId();
                if (!accountId) {
                    failCallback(callback, 'no current user');
                    return;
                }
                const AccountBean = Java.use('com.qinggan.tsp.models.account.AccountBean');
                const DataBean = Java.use('com.qinggan.tsp.models.account.AccountBean$DataBean');
                const UserAccountBean = Java.use(
                    'com.qinggan.tsp.models.account.AccountBean$DataBean$UserAccountBean'
                );
                const bean = AccountBean.$new();
                bean.setStatusCode('0');
                bean.setStatusMessage('ok');
                const data = DataBean.$new();
                const userAccount = UserAccountBean.$new();
                userAccount.setAccountId(accountId);
                userAccount.setSid(0);
                data.setUserAccount(userAccount);
                bean.setData(data);
                callback.success(bean, createRestPair(bean));
            } catch (e) {
                failCallback(callback, e.message);
            }
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'getAccountInfo');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'getAccountInfo: ' + e.message);
    }
}

function serveAsyncRefresh(refreshToken, callback) {
    try {
        const tokenUserInfo = parseJWTToken(refreshToken, logger);
        if (!tokenUserInfo) {
            failCallback(callback, 'invalid refresh token');
            return;
        }
        const uid = tokenUserInfo.uid;
        const aid = tokenUserInfo.aid;
        let userData = findUserByUID(uid);
        if (!userData) {
            userData = {
                user_id: uid,
                account_id: aid,
                number: '+79000000000',
                name: 'User',
            };
        }
        const tokens = generateAuthTokens(uid, aid);
        const userInfo = UserInfo.$new();
        userInfo.setUid(coerceUserUid(uid, aid));
        userInfo.setMobilePhone(userData.number || '+79000000000');
        userInfo.setNickName(userData.name || 'User');
        userInfo.setUserName(userData.name || 'User');
        const data = Data.$new();
        data.setAccesstoken(tokens.access_token);
        data.setRefreshtoken(tokens.refresh_token);
        data.setUserInfo(userInfo);
        const responseItem = AuthLoginResponseItem.$new();
        responseItem.errorCode.value = 0;
        responseItem.errorMsg.value = 'success';
        responseItem.httpCode.value = 200;
        responseItem.setData(data);
        callback.success(responseItem, createRestPair(responseItem));
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'asyncRefresh: ' + e.message);
        failCallback(callback, e.message);
    }
}

function hookAsyncRefreshTokenStartUp() {
    try {
        TspManager.asyncRefreshTokenStartUp.overload(
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (refreshToken, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'asyncRefreshTokenStartUp RestCallback');
            serveAsyncRefresh(refreshToken, callback);
        };
        TspManager.asyncRefreshTokenStartUp.overload(
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RefreshTokenCallback'
        ).implementation = function (refreshToken, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'asyncRefreshTokenStartUp RefreshTokenCallback');
            serveAsyncRefresh(refreshToken, callback);
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'asyncRefreshTokenStartUp');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'asyncRefreshTokenStartUp: ' + e.message);
    }
}

function hookSaveFacePrint() {
    try {
        TspManager.saveFacePrintTencent.overload(
            'java.lang.String',
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (facePrintId, _vin, _cookie, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'saveFacePrintTencent: ' + facePrintId);
            try {
                const accountId = facePrintId.endsWith(FACE_ID_SUFFIX)
                    ? facePrintId.substring(0, facePrintId.length - FACE_ID_SUFFIX.length)
                    : facePrintId;
                let userData = loadUserConfig(accountId, logger);
                if (!userData) {
                    failCallback(callback, 'User not found');
                    return;
                }
                userData.face_id = Date.now();
                saveUserConfig(accountId, userData, logger);
                logger.info(INFO.FACE_ID_SAVED + accountId);
                logger.debug(DEBUG.FACE_PRINT_REGISTERED + accountId);
                const bean = createBaseBeanSuccess();
                callback.success(bean, createRestPair(bean));
            } catch (e) {
                failCallback(callback, e.message);
            }
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'saveFacePrintTencent');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'saveFacePrintTencent: ' + e.message);
    }
}

function hookSaveTencentEigenvalueFace() {
    try {
        TspManager.saveTencetnEigenvalueAccountFaceId.overload(
            'java.lang.String',
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (faceId, _vin, _cookie, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'saveTencetnEigenvalueAccountFaceId: ' + faceId);
            const bean = createBaseBeanSuccess();
            callback.success(bean, createRestPair(bean));
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'saveTencetnEigenvalueAccountFaceId');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'saveTencetnEigenvalueAccountFaceId: ' + e.message);
    }
}

function hookEigenvalueLoginWithTencentFaceId() {
    try {
        TspManager.eigenvalueLoginWithTencentFaceId.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (faceId, _vin, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'eigenvalueLoginWithTencentFaceId: ' + faceId);
            try {
                const accountId = faceId.endsWith(FACE_ID_SUFFIX)
                    ? faceId.substring(0, faceId.length - FACE_ID_SUFFIX.length)
                    : faceId;
                const userData = loadUserConfig(accountId, logger);
                if (!userData) {
                    logger.error(ERROR.FACE_LOGIN_FAILED + 'User not found: ' + accountId);
                    failCallback(callback, 'User not found');
                    return;
                }
                if (
                    userData.face_id === -1 ||
                    userData.face_id === null ||
                    userData.face_id === undefined
                ) {
                    logger.error(ERROR.FACE_LOGIN_FAILED + 'not registered: ' + accountId);
                    failCallback(callback, 'Face ID not registered');
                    return;
                }
                logger.debug(DEBUG.FACE_LOGIN_SUCCESS + accountId);
                const result = createTencentLoginResult(userData, null);
                callback.success(result, createRestPair(result));
            } catch (e) {
                failCallback(callback, e.message);
            }
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'eigenvalueLoginWithTencentFaceId');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'eigenvalueLoginWithTencentFaceId: ' + e.message);
    }
}

function hookSaveVoicePrint() {
    try {
        TspManager.saveVoicePrintTencent.overload(
            'java.lang.String',
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (voicePrintId, _vin, _cookie, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'saveVoicePrintTencent: ' + voicePrintId);
            try {
                const accountId = voicePrintId;
                let userData = loadUserConfig(accountId, logger);
                if (!userData) {
                    failCallback(callback, 'User not found');
                    return;
                }
                userData.sound_id = Date.now();
                saveUserConfig(accountId, userData, logger);
                logger.info(INFO.VOICE_ID_SAVED + accountId);
                logger.debug(DEBUG.VOICE_PRINT_REGISTERED + accountId);
                const bean = createBaseBeanSuccess();
                callback.success(bean, createRestPair(bean));
            } catch (e) {
                failCallback(callback, e.message);
            }
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'saveVoicePrintTencent');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'saveVoicePrintTencent: ' + e.message);
    }
}

function hookSaveTencentEigenvalueVoice() {
    try {
        TspManager.saveTencetnEigenvalueAccountVoiceId.overload(
            'java.lang.String',
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (voiceId, _vin, _cookie, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'saveTencetnEigenvalueAccountVoiceId: ' + voiceId);
            const bean = createBaseBeanSuccess();
            callback.success(bean, createRestPair(bean));
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'saveTencetnEigenvalueAccountVoiceId');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'saveTencetnEigenvalueAccountVoiceId: ' + e.message);
    }
}

function hookEigenvalueLoginWithTencentVoiceId() {
    try {
        TspManager.eigenvalueLoginWithTencentVoiceId.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (voiceId, _vin, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'eigenvalueLoginWithTencentVoiceId: ' + voiceId);
            try {
                const accountId = voiceId;
                const userData = loadUserConfig(accountId, logger);
                if (!userData) {
                    logger.error(ERROR.VOICE_LOGIN_FAILED + 'User not found: ' + accountId);
                    failCallback(callback, 'User not found');
                    return;
                }
                if (!userData.sound_id || userData.sound_id === 0) {
                    // Still allow login if account exists — Room may hold sound id
                    logger.debug(DEBUG.VOICE_LOGIN_SUCCESS + accountId + ' (sound_id unset)');
                } else {
                    logger.debug(DEBUG.VOICE_LOGIN_SUCCESS + accountId);
                }
                const result = createTencentLoginResult(userData, null);
                callback.success(result, createRestPair(result));
            } catch (e) {
                failCallback(callback, e.message);
            }
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'eigenvalueLoginWithTencentVoiceId');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'eigenvalueLoginWithTencentVoiceId: ' + e.message);
    }
}

function hookGuestLogin() {
    try {
        TspManager.requestUserLoginStartUp.overload(
            'java.lang.String',
            'java.lang.String',
            'java.lang.String',
            'java.lang.String',
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (
            loginId,
            pwd,
            loginType,
            deviceId,
            deviceType,
            verificationCode,
            callback
        ) {
            if (loginId !== 'guest') {
                return this.requestUserLoginStartUp(
                    loginId,
                    pwd,
                    loginType,
                    deviceId,
                    deviceType,
                    verificationCode,
                    callback
                );
            }
            logger.debug(DEBUG.HOOK_INSTALLED + 'requestUserLoginStartUp guest');
            try {
                const userData = {
                    user_id: GUEST_UID,
                    account_id: GUEST_AID,
                    name: 'guest',
                    number: '',
                    icon_path: DEFAULT_AVATAR,
                };
                const authItem = createFakeAuthLoginResponseItem(userData);
                if (!authItem) {
                    failCallback(callback, 'guest auth failed');
                    return;
                }
                logger.info(INFO.GUEST_LOGIN_LOCAL + GUEST_AID);
                callback.success(authItem, createRestPair(authItem));
            } catch (e) {
                failCallback(callback, e.message);
            }
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'guest requestUserLoginStartUp');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'guest login: ' + e.message);
    }
}

function refreshTokensIfNeeded(label) {
    try {
        const authLoginFileMessage = LoginTokenSaveUtil.getAuthLoginFileMessage();
        if (!authLoginFileMessage || !authLoginFileMessage.getAuthLoginResponseItem()) {
            logger.debug(DEBUG.REFRESH_TOKEN_UTILS + label + ': no saved token');
            return;
        }
        const authLoginResponseItem = authLoginFileMessage.getAuthLoginResponseItem();
        const accessToken = authLoginResponseItem.getData().getAccesstoken();
        if (!isAccessTokenExpired(accessToken, logger)) {
            logger.debug(DEBUG.REFRESH_TOKEN_UTILS + label + ': token still valid');
            return;
        }
        const currentAccount = UserDbManager.getInstance(context).getCurrentAccount();
        if (!currentAccount) {
            logger.debug(DEBUG.REFRESH_TOKEN_UTILS + label + ': no current account');
            return;
        }
        const userData = {
            user_id: currentAccount.getUserid(),
            number: currentAccount.getNumber(),
            name: currentAccount.getName(),
            account_id: currentAccount.getAccountId(),
        };
        const freshAuthItem = createFakeAuthLoginResponseItem(userData);
        if (!freshAuthItem) {
            return;
        }
        updateAuthDataInDB(freshAuthItem);
        logger.debug(DEBUG.REFRESH_TOKEN_UTILS + label + ': tokens refreshed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + label + ': ' + e.message);
    }
}

function hookAutoLogin() {
    try {
        RefreshTokenUtils.autoLogin.overload().implementation = function () {
            logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'autoLogin called');
            refreshTokensIfNeeded('autoLogin');
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'autoLogin');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'autoLogin: ' + e.message);
    }
}

function hookRefreshToken() {
    try {
        RefreshTokenUtils.refreshToken.overload().implementation = function () {
            logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'refreshToken called');
            refreshTokensIfNeeded('refreshToken');
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'refreshToken');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'refreshToken: ' + e.message);
    }
}

function hookSetTspConnect() {
    try {
        RefreshTokenUtils.setTspConnect.implementation = function (_isConnected) {
            const JavaBoolean = Java.use('java.lang.Boolean');
            this.isTspConnect.value = JavaBoolean.$new(true);
            logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'setTspConnect forced true');
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'setTspConnect');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'setTspConnect: ' + e.message);
    }
}

function init() {
    Response = Java.use('retrofit2.Response');
    RestResponse = Java.use('com.qinggan.tsp.restmiddle.RestResponse');
    TspManager = Java.use('com.qinggan.tsp.TspManager');
    UserDbManager = Java.use('com.qinggan.app.common.UserDbManager');
    LoginServiceInterfaceImpl = Java.use('com.qinggan.app.remote.LoginServiceInterfaceImpl');
    AccountInfoBean = Java.use('com.qinggan.app.login.AccountInfoBean');
    RestError = Java.use('com.qinggan.tsp.restmiddle.RestError');
    AfterLoginUtil = Java.use('com.qinggan.app.remote.utils.biz.AfterLoginUtil');
    RefreshTokenUtils = Java.use('com.qinggan.app.remote.utils.biz.RefreshTokenUtils');
    LoginService = Java.use('com.qinggan.app.login.LoginService');
    LoginTokenSaveUtil = Java.use('com.qinggan.tsp.util.LoginTokenSaveUtil');
    TencentLoginResult = Java.use('com.qinggan.tsp.models.vcm.TencentLoginResult');
    TencentDataBean = Java.use('com.qinggan.tsp.models.vcm.TencentLoginResult$DataBean');
    TencenUserInfoBean = Java.use(
        'com.qinggan.tsp.models.vcm.TencentLoginResult$DataBean$UserInfoBean'
    );
    AuthLoginResponseItem = Java.use('com.qinggan.tsp.models.auth.AuthLoginResponseItem');
    UserInfo = Java.use('com.qinggan.tsp.models.auth.AuthLoginResponseItem$UserInfo');
    Data = Java.use('com.qinggan.tsp.models.auth.AuthLoginResponseItem$Data');

    context = getAndroidContext(logger);
    initializeDefaultUser();

    const refreshTokenUtils = RefreshTokenUtils.getInstance(context);
    refreshTokenUtils.setTspConnect(true);
}

function main() {
    logger.info(INFO.STARTING);
    init();

    hookSetTspConnect();
    hookAutoLogin();
    hookRefreshToken();
    hookRequestCheckPassword();
    registerBroadcastReceiver();
    hookVerifyTencentPassword();
    hookFindBindUserListMethod('findAllBindUserList');
    hookFindBindUserListMethod('findH97BindUserList');
    hookShowLoginPwdView();
    hookTencentPasswordLoginEncrypt();
    hookSyncDevice();
    hookPreferenceSaveLoad();
    hookQueryAccountInfo();
    hookAsyncRefreshTokenStartUp();
    hookSaveFacePrint();
    hookSaveTencentEigenvalueFace();
    hookEigenvalueLoginWithTencentFaceId();
    hookSaveVoicePrint();
    hookSaveTencentEigenvalueVoice();
    hookEigenvalueLoginWithTencentVoiceId();
    hookGuestLogin();

    logger.info(INFO.STARTED);
}

runAgent(main);
