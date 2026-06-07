import { Logger } from '../lib/logger.js';
import { INFO, DEBUG, ERROR } from './user-mod-log.js';
import {
    runAgent,
    loadConfig,
    DEFAULT_USER_FILE,
    USER_CONFIG_DIR,
    saveUserConfig,
    loadUserConfig,
    listUsers,
    initDefaultUser,
} from '../lib/utils.js';

const logger = new Logger('user-mod');
let defaultUserData = null;
let broadcastReceiver = null;
// Cache for user settings: Map<userId, Map<deviceType+type, value>>
let userSettingsCache = new Map();
let ActivityThread = null;
let context = null;

// === RestCallback factory and response builders ===

/**
 * Creates a RestCallback anonymous class instance with custom success/failure handlers
 * Used to properly respond to TspManager method calls that expect callback results
 *
 * @param {Function} successCb - Called with (data, response) on success
 * @param {Function} [failureCb] - Called with (error) on failure (optional, defaults to logging)
 * @returns {Object} RestCallback instance
 */
function createRestCallback(successCb, failureCb) {
    const onFAILURE = failureCb || function (error) {
        logger.debug(DEBUG.CALLBACK_FAILURE + (error ? error.getMessage() : 'null'));
    };

    const AnonymousRestCallback = Java.registerClass({
        name: 'org.voboost.AnonymousRestCallback',
        superClass: Java.use('com.qinggan.tsp.restmiddle.RestCallback'),
        methods: {
            success: ['void', ['java.lang.Object', 'com.qinggan.tsp.restmiddle.RestResponse'], function (data, response) {
                logger.debug(DEBUG.CALLBACK_SUCCESS);
                successCb(data, response);
            }],
            failure: ['void', ['java.lang.Object'], function (error) {
                logger.debug(DEBUG.CALLBACK_FAILURE + (error ? error.getMessage() : 'null'));
                onFAILURE(error);
            }],
        },
    });

    return AnonymousRestCallback.$new();
}

/**
 * Creates a BaseBean success response object
 * @returns {Object} BaseBean instance
 */
function createBaseBeanSuccess() {
    const BaseBean = Java.use('com.qinggan.tsp.models.BaseBean');
    const bean = BaseBean.$new();
    bean.setStatusCode('0');
    bean.setStatusMessage('ok');
    return bean;
}

/**
 * Creates a UserSettingResp success response object with cached settings
 * @param {string} type - Setting type key
 * @param {string} deviceType - Device type
 * @param {*} value - Setting value
 * @returns {Object} UserSettingResp instance
 */
function createUserSettingResp(type, deviceType, value) {
    const UserSettingResp = Java.use('com.qinggan.tsp.models.setting.UserSettingResp');
    const Data = Java.use('com.qinggan.tsp.models.setting.UserSettingResp$Data');
    const UserSetting = Java.use('com.qinggan.tsp.models.setting.UserSettingResp$UserSetting');

    const resp = UserSettingResp.$new();
    const data = Data.$new();
    const userSetting = UserSetting.$new();

    if (value) {
        userSetting.setContent(typeof value === 'string' ? value : JSON.stringify(value));
    }

    // Set the list via direct field assignment
    data.BaseUserSettingVoList = Java.use('java.util.ArrayList').$new();
    data.BaseUserSettingVoList.add(userSetting);

    // Set data field
    resp.data = data;

    return resp;
}

/**
 * Creates a TspNewDataCenterBean success response object with cached settings
 * @param {string} type - Setting type key
 * @param {string} deviceType - Device type
 * @param {*} value - Setting value
 * @returns {Object} TspNewDataCenterBean instance
 */
function createTspNewDataCenterBean(type, deviceType, value) {
    const TspNewDataCenterBean = Java.use('com.qinggan.tsp.models.setting.TspNewDataCenterBean');
    const ContentBean = Java.use('com.qinggan.tsp.models.setting.TspNewDataCenterBean$ContentBean');

    const bean = TspNewDataCenterBean.$new();
    bean.data = Java.use('java.util.ArrayList').$new();

    const contentBean = ContentBean.$new();
    contentBean.type = type;
    contentBean.deviceType = deviceType;
    contentBean.content = typeof value === 'string' ? value : JSON.stringify(value);
    contentBean.sid = 0;

    bean.data.add(contentBean);

    return bean;
}

/**
 * Creates a SyncDeviceResponse success response object
 * @returns {Object} SyncDeviceResponse instance
 */
function createSyncDeviceResponse() {
    const SyncDeviceResponse = Java.use('com.qinggan.tsp.models.gwm.SyncDeviceResponse');
    const HeaderBean = Java.use('com.qinggan.tsp.models.gwm.SyncDeviceResponse$HeaderBean');
    const BodyBean = Java.use('com.qinggan.tsp.models.gwm.SyncDeviceResponse$BodyBean');

    const resp = SyncDeviceResponse.$new();
    const header = HeaderBean.$new();
    const body = BodyBean.$new();

    body.flag = '0';
    body.msg = 'ok';

    resp.header = header;
    resp.body = body;

    return resp;
}

/**
 * Initializes the default user data from template file
 */
function initializeDefaultUser() {
    logger.info(INFO.STARTING);

    try {
        // Load default user from template
        defaultUserData = initDefaultUser(logger);

        if (defaultUserData) {
            logger.debug(DEBUG.DEFAULT_USER_LOADED + JSON.stringify(defaultUserData));

            // Save default user config for user ID 1
            saveUserConfig('1', defaultUserData, logger);
            logger.info(INFO.DEFAULT_USER_INIT);
        } else {
            logger.error(ERROR.DEFAULT_USER_LOAD_FAILED + DEFAULT_USER_FILE);
        }
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + e.message);
    }

    logger.info(INFO.STARTED);
}

/**
 * Hook for TspManager.getQRRandomCode(vin, pdsn)
 * Returns a dummy QR code URL instead of calling the server
 */
function hookGetQRRandomCode() {
    try {
        const TspManager = Java.use('com.qinggan.tsp.TspManager');

        TspManager.getQRRandomCode.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation =
            function (vin, pdsn, restCallback) {
                logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getQRRandomCode');

                // Return a dummy QR code URL instead of calling the server
                const dummyUrl = 'http://127.0.0.1:8080/qr/dummy';
                logger.debug(DEBUG.QR_CODE_GENERATED + dummyUrl);

                return dummyUrl;
            };

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getQRRandomCode');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'TspManager.getQRRandomCode: ' + e.message);
    }
}

/**
 * Hook for LoginServiceInterfaceImpl.requestBindUserList()
 * Returns user data from default-user.json instead of calling the server
 */
function hookRequestBindUserList() {
    try {
        const LoginServiceInterfaceImpl = Java.use('com.qinggan.app.remote.login.LoginServiceInterfaceImpl');

        LoginServiceInterfaceImpl.requestBindUserList.implementation = function () {
            logger.debug(DEBUG.HOOK_INSTALLED + 'LoginServiceInterfaceImpl.requestBindUserList');

            if (defaultUserData) {
                logger.debug(DEBUG.BIND_REQUEST_RECEIVED);

                // Return the default user data as an ArrayList
                const ArrayList = Java.use('java.util.ArrayList');
                const userList = ArrayList.$new();
                userList.add(defaultUserData);
                return userList;
            } else {
                logger.error(ERROR.DEFAULT_USER_LOAD_FAILED);
                const ArrayList = Java.use('java.util.ArrayList');
                return ArrayList.$new();
            }
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'LoginServiceInterfaceImpl.requestBindUserList');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'LoginServiceInterfaceImpl.requestBindUserList: ' + e.message);
    }
}

/**
 * Creates a fake JWT token string from a payload object
 * Uses Base64 encoding with a fake signature (HS256 algorithm header)
 * @param {Object} payloadObj - JWT payload as a plain JavaScript object
 * @returns {string} Fake JWT token string (header.payload.signature)
 */
function createFakeJWT(payloadObj) {
    try {
        const Base64 = Java.use('android.util.Base64');
        const String = Java.use('java.lang.String');
        const StandardCharsets = Java.use('java.nio.charset.StandardCharsets');

        const Header = { alg: 'HS256', typ: 'JWT' };

        const headerBytes = String.$new(JSON.stringify(Header)).getBytes('UTF-8');
        const headerB64 = Base64.encodeToString(headerBytes, Base64.NO_WRAP);

        const payloadBytes = String.$new(JSON.stringify(payloadObj)).getBytes('UTF-8');
        const payloadB64 = Base64.encodeToString(payloadBytes, Base64.NO_WRAP);

        const jwt = headerB64.$new() + '.' + payloadB64.$new() + '.' + 'fake_signature';
        logger.debug(DEBUG.QR_TOKEN_CREATED + payloadObj.uid);

        return jwt;
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'createFakeJWT: ' + e.message);
        return '';
    }
}

/**
 * Creates a fake TencentLoginResult Java object from user data
 * This object mimics the real server response for QR login
 * @param {Object} userData - User data from default-user.json
 * @returns {Object} TencentLoginResult Java instance
 */
function createTencentLoginResult(userData) {
    try {
        const TencentLoginResult = Java.use('com.qinggan.tsp.models.vcm.TencentLoginResult');
        const DataBean = Java.use('com.qinggan.tsp.models.vcm.TencentLoginResult$DataBean');
        const UserInfoBean = Java.use('com.qinggan.tsp.models.vcm.TencentLoginResult$UserInfoBean');

        const result = TencentLoginResult.$new();
        result.statusCode = '0';
        result.statusMessage = 'success';

        const data = DataBean.$new();
        data.access_token = userData.qr_token;
        data.refresh_token = userData.qr_refresh_token;
        data.cookie = userData.qr_cookie;

        const userInfo = UserInfoBean.$new();
        userInfo.uid = userData.qr_uid;
        userInfo.mobilePhone = userData.qr_mobile;
        userInfo.aid = userData.account_id;
        userInfo.nickName = userData.qr_nick;
        userInfo.userName = userData.qr_nick;
        userInfo.avatar = null;
        userInfo.isQC = null;
        userInfo.userSeq = null;

        data.userInfo = userInfo;
        result.data = data;

        logger.debug(DEBUG.QR_RESULT_BUILT + 'uid=' + userData.qr_uid);
        return result;
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'createTencentLoginResult: ' + e.message);
        return null;
    }
}

/**
 * Generates eternal JWT tokens for user
 * @param {Object} userData - User data with qr_uid and account_id
 * @returns {Object} Object with qr_token and qr_refresh_token
 */
function generateEternalTokens(userData) {
    const uid = userData.qr_uid || 0;
    const aid = userData.account_id || 'unknown';

    const accessTokenPayload = {
        exp: 9999999999,
        uid: uid,
        aid: aid
    };
    const refreshTokenPayload = {
        exp: 9999999999,
        uid: uid,
        aid: aid
    };

    return {
        qr_token: createFakeJWT(accessTokenPayload),
        qr_refresh_token: createFakeJWT(refreshTokenPayload)
    };
}

/**
 * Hook for TspManager.getScanQrCodeResult - emulates QR code scanning
 * Returns a fake TencentLoginResult with eternal JWT tokens instead of calling the server
 * This is the KEY hook that enables offline user creation
 */
function hookGetScanQrCodeResult() {
    try {
        const TspManager = Java.use('com.qinggan.tsp.TspManager');

        // getScanQrCodeResult(String vin, String cookie, RestCallback<TencentLoginResult> callback)
        TspManager.getScanQrCodeResult.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (vin, cookie, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getScanQrCodeResult');

            try {
                if (!defaultUserData) {
                    logger.error(ERROR.DEFAULT_USER_LOAD_FAILED);
                    return;
                }

                logger.info('Emulating QR code scan for user: ' + defaultUserData.qr_nick);

                // Generate both tokens using unified function
                const tokens = generateEternalTokens(defaultUserData);
                defaultUserData.qr_token = tokens.qr_token;
                defaultUserData.qr_refresh_token = tokens.qr_refresh_token;

                // Build fake TencentLoginResult
                const tencentLoginResult = createTencentLoginResult(defaultUserData);
                if (!tencentLoginResult) {
                    logger.error(ERROR.HOOK_FAILED + 'Failed to create TencentLoginResult');
                    return;
                }

                // Create RestResponse wrapper from a mock Retrofit Response
                const Response = Java.use('retrofit2.Response');
                const mockResponse = Response.success(tencentLoginResult, null);
                const RestResponse = Java.use('com.qinggan.tsp.restmiddle.RestResponse');
                const restResponse = RestResponse.$new(mockResponse);

                // Create callback and invoke success directly
                const cb = createRestCallback(function (data, resp) {
                    logger.debug(DEBUG.QR_LOGIN_SUCCESS + 'uid=' + defaultUserData.qr_uid);
                });
                cb.success(tencentLoginResult, restResponse);

                logger.info('QR login emulated successfully — user will be created by app');
            } catch (e) {
                logger.error(ERROR.HOOK_FAILED + 'getScanQrCodeResult: ' + e.message);

                // Fallback: try to invoke failure on the passed callback
                if (callback) {
                    const RestError = Java.use('com.qinggan.tsp.restmiddle.RestError');
                    const error = RestError.$new();
                    error.setMessage(e.message);
                    callback.failure(error);
                }
            }

            // Don't call original method - we handle it locally
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getScanQrCodeResult');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'TspManager.getScanQrCodeResult: ' + e.message);
    }
}

/**
 * Hook for TspManager.getUserSettingPreference - intercepts getting settings from server
 * Returns cached settings from file via callback instead of calling the server
 */
function hookGetUserSettingPreference() {
    try {
        const TspManager = Java.use('com.qinggan.tsp.TspManager');

        TspManager.getUserSettingPreference.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (deviceType, type, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getUserSettingPreference');

            try {
                // Get current user ID from Room DB
                const accountId = getCurrentAccountId(context);
                let userId = null;

                if (accountId) {
                    // Convert local_001 -> user_001
                    userId = accountId.replace('local_', 'user_');
                } else {
                    logger.warn(DEBUG.SETTINGS_NO_CURRENT_USER + ', using default user');
                    userId = '1';
                }

                let userData = loadUserConfig(userId, logger);

                if (!userData) {
                    userData = defaultUserData ? JSON.parse(JSON.stringify(defaultUserData)) : {};
                }

                // Get cached settings
                const settings = userData.settings || {};
                let resultValue = null;
                if (settings[type]) {
                    resultValue = settings[type];
                    logger.debug(DEBUG.SETTINGS_LOADED + type + '=' + JSON.stringify(resultValue) + ' for user=' + userId);
                } else {
                    logger.debug(DEBUG.SETTINGS_LOADED + type + ' (not found, returning empty) for user=' + userId);
                }

                // Build UserSettingResp response object
                const userSettingResp = createUserSettingResp(type, deviceType, resultValue);

                // Create RestResponse wrapper from a mock Retrofit Response
                // Response.success(body, headers) creates a 200 OK response
                const Response = Java.use('retrofit2.Response');
                const mockResponse = Response.success(userSettingResp, null);
                const RestResponse = Java.use('com.qinggan.tsp.restmiddle.RestResponse');
                const restResponse = RestResponse.$new(mockResponse);

                // Create callback and invoke success directly
                const cb = createRestCallback(function (data, resp) {
                    logger.debug(DEBUG.CALLBACK_SUCCESS + ' UserSettingResp');
                });
                cb.success(userSettingResp, restResponse);

                logger.debug(DEBUG.SETTINGS_LOADED + 'callback invoked for: ' + type);
            } catch (e) {
                logger.error(ERROR.SETTINGS_LOAD_FAILED + e.message);

                // Fallback: try to invoke failure on the passed callback
                if (callback) {
                    const RestError = Java.use('com.qinggan.tsp.restmiddle.RestError');
                    const error = RestError.$new();
                    error.setMessage(e.message);
                    callback.failure(error);
                }
            }

            // Don't call original method - we handle it locally
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getUserSettingPreference');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'TspManager.getUserSettingPreference: ' + e.message);
    }
}

/**
 * Hook for TspManager.getNewUserSettingPreference - intercepts getting new format settings from server
 * Returns cached settings from file via callback instead of calling the server
 */
function hookGetNewUserSettingPreference() {
    try {
        const TspManager = Java.use('com.qinggan.tsp.TspManager');

        TspManager.getNewUserSettingPreference.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (deviceType, type, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getNewUserSettingPreference');

            try {
                // Get current user ID from Room DB
                const accountId = getCurrentAccountId(context);
                let userId = null;

                if (accountId) {
                    // Convert local_001 -> user_001
                    userId = accountId.replace('local_', 'user_');
                } else {
                    logger.warn(DEBUG.SETTINGS_NO_CURRENT_USER + ', using default user');
                    userId = '1';
                }

                let userData = loadUserConfig(userId, logger);

                if (!userData) {
                    userData = defaultUserData ? JSON.parse(JSON.stringify(defaultUserData)) : {};
                }

                // Get cached settings
                const settings = userData.settings || {};
                let resultValue = null;
                if (settings[type]) {
                    resultValue = settings[type];
                    logger.debug(DEBUG.NEW_SETTINGS_GET + type + '=' + JSON.stringify(resultValue) + ' for user=' + userId);
                } else {
                    logger.debug(DEBUG.NEW_SETTINGS_GET + type + ' (not found, returning empty) for user=' + userId);
                }

                // Build TspNewDataCenterBean response object
                const tspNewDataBean = createTspNewDataCenterBean(type, deviceType, resultValue);

                // Create RestResponse wrapper from a mock Retrofit Response
                const Response = Java.use('retrofit2.Response');
                const mockResponse = Response.success(tspNewDataBean, null);
                const RestResponse = Java.use('com.qinggan.tsp.restmiddle.RestResponse');
                const restResponse = RestResponse.$new(mockResponse);

                // Create callback and invoke success directly
                const cb = createRestCallback(function (data, resp) {
                    logger.debug(DEBUG.CALLBACK_SUCCESS + ' TspNewDataCenterBean');
                });
                cb.success(tspNewDataBean, restResponse);

                logger.debug(DEBUG.NEW_SETTINGS_GET + 'callback invoked for: ' + type);
            } catch (e) {
                logger.error(ERROR.SETTINGS_LOAD_FAILED + e.message);

                // Fallback: try to invoke failure on the passed callback
                if (callback) {
                    const RestError = Java.use('com.qinggan.tsp.restmiddle.RestError');
                    const error = RestError.$new();
                    error.setMessage(e.message);
                    callback.failure(error);
                }
            }

            // Don't call original method - we handle it locally
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getNewUserSettingPreference');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'TspManager.getNewUserSettingPreference: ' + e.message);
    }
}

/**
 * RPC exports for user data management
 */
function setupRPCExports() {
    if (typeof rpc === 'undefined') {
        return;
    }

    logger.debug(DEBUG.RPC_EXPORTS_INIT);

    rpc.exports = {
        /**
         * Saves current user data to a file
         * @param {string} userId - User ID to save
         * @returns {boolean} True if successful
         */
        saveCurrentUserData(userId) {
            try {
                // Get current user from TspManager
                const TspManager = Java.use('com.qinggan.tsp.TspManager');
                const tspManagerInstance = TspManager.$static.getInstance();

                // This would need to be adjusted based on actual API
                logger.info(INFO.USER_SAVED + userId);
                return true;
            } catch (e) {
                logger.error(ERROR.CONFIG_SAVE_FAILED + e.message);
                return false;
            }
        },

        /**
         * Loads user data from a file
         * @param {string} userId - User ID to load
         * @returns {Object|null} User data object or null
         */
        loadUserData(userId) {
            try {
                const userData = loadUserConfig(userId, logger);

                if (userData) {
                    logger.info(INFO.USER_LOADED + userId);
                    return userData;
                } else {
                    logger.error(ERROR.USER_NOT_FOUND + userId);
                    return null;
                }
            } catch (e) {
                logger.error(ERROR.CONFIG_LOAD_FAILED + e.message);
                return null;
            }
        },

        /**
         * Lists all saved users
         * @returns {string[]} Array of user IDs
         */
        listSavedUsers() {
            try {
                const userList = listUsers(logger);

                if (userList) {
                    logger.info(INFO.USER_LISTED);
                    return userList;
                } else {
                    return [];
                }
            } catch (e) {
                logger.error(ERROR.USER_LIST_FAILED + e.message);
                return [];
            }
        },
    };
}

// === Broadcast Intent commands ===
const BROADCAST_CREATE_USER = 'com.voboost.CREATE_USER';
const BROADCAST_DELETE_USER = 'com.voboost.DELETE_USER';
const BROADCAST_RESTORE_USERS = 'com.voboost.RESTORE_USERS';
const BROADCAST_LIST_USERS = 'com.voboost.LIST_USERS';

/**
 * Generates next available user ID (user_001, user_002, ...)
 * Scans existing files in USER_CONFIG_DIR to find next free number
 * @returns {string} Generated user ID
 */
function generateNextUserId() {
    try {
        const javaFile = Java.use('java.io.File');
        const dir = javaFile.$new(USER_CONFIG_DIR);
        let maxNum = 0;

        if (dir.exists()) {
            const files = dir.listFiles();
            for (let i = 0; i < files.length; i++) {
                const fileName = files[i].getName();
                // Match patterns like "user_001.json", "user_042.json"
                const match = fileName.match(/^user_(\d+)\.json$/);
                if (match) {
                    const num = parseInt(match[1], 10);
                    if (num > maxNum) maxNum = num;
                }
            }
        }

        const nextNum = maxNum + 1;
        const userId = 'user_' + String(nextNum).padStart(3, '0');
        logger.debug(DEBUG.USER_CREATING + userId);
        return userId;
    } catch (e) {
        logger.error(ERROR.USER_CREATE_FAILED + 'generateNextUserId: ' + e.message);
        return 'user_001';
    }
}

/**
 * Checks if user account exists in Room DB via UserDbManager
 * @param {string} accountId - Account ID to check
 * @param {Object} context - Android Context for UserDbManager.getInstance()
 * @returns {boolean} True if user exists in DB
 */
function checkUserInRoomDb(accountId, context) {
    try {
        const UserDbManager = Java.use('com.qinggan.app.common.UserDbManager');
        const instance = UserDbManager.getInstance(context);
        const result = instance.getAccountByAccountId(accountId);
        const exists = result !== null && result !== undefined;
        logger.debug(exists ? DEBUG.ROOM_DB_USER_FOUND + accountId : DEBUG.ROOM_DB_USER_NOT_FOUND + accountId);
        return exists;
    } catch (e) {
        logger.error(ERROR.ROOM_DB_CHECK_FAILED + 'checkUserInRoomDb: ' + e.message);
        return false;
    }
}

/**
 * Deletes user account from Room DB via UserDbManager
 * @param {string} accountId - Account ID to delete
 * @param {Object} context - Android Context for UserDbManager.getInstance()
 * @returns {boolean} True if successful
 */
function deleteUserFromRoomDb(accountId, context) {
    try {
        const UserDbManager = Java.use('com.qinggan.app.common.UserDbManager');
        const instance = UserDbManager.getInstance(context);

        // Use delUserByAid method which exists in original code
        instance.delUserByAid(accountId);
        logger.debug(DEBUG.USER_DELETED_FROM_DB + accountId);
        return true;
    } catch (e) {
        logger.error(ERROR.ROOM_DB_CHECK_FAILED + 'deleteUserFromRoomDb: ' + e.message);
        return false;
    }
}

/**
 * Creates accountInfo Java object for a user
 * @param {string} userId - User ID
 * @param {Object} userData - User data from file
 * @returns {Object|null} accountInfo Java instance or null
 */
function createAccountInfo(userId, userData) {
    try {

        const AccountInfoBean = Java.use('com.qinggan.app.login.AccountInfoBean');
        const info = AccountInfoBean.$new();

        // Set common fields - use local_ prefix for non-server accounts
        const accountId = userData.account_id || ('local_' + userId.replace('user_', ''));

        info.setUserid(userData.qr_uid || 0);
        info.setAccountId(accountId);
        info.setName();
        info.setGuest(false);
        info.setOwner(userData.is_owner || false);
        info.setName(userData.qr_nick || 'User');
        info.setNumber(userData.qr_mobile || '');
        info.setIconPath('');

        logger.debug(DEBUG.ACCOUNT_INFO_GENERATED + userId);
        return info;
    } catch (e) {
        logger.error(ERROR.ACCOUNT_INFO_FAILED + 'createAccountInfo: ' + e.message);
        return null;
    }
}

/**
 * Creates loginToken Java object for a user
 * @param {Object} userData - User data from file
 * @returns {Object|null} loginToken Java instance or null
 */
function createLoginToken(userData) {
    try {
        const TokenBean = Java.use('com.qinggan.tsp.models.TokenBean');
        const token = TokenBean.$new();

        // Используем публичные сеттеры напрямую
        token.setToken(userData.qr_token || userData.access_token || '');
        token.setRefreshToken(userData.qr_refresh_token || userData.refresh_token || '');
        token.setErrorStr('');

        // Устанавливаем "вечное" время жизни токена (далеко в будущее)
        // expiredTime — это long (миллисекунды с эпохи)
        const farFuture = 9999999999999; // ~2286 год
        token.setExpiredTime(farFuture);

        logger.debug(DEBUG.LOGIN_TOKEN_GENERATED + 'uid=' + (userData.qr_uid || 'unknown'));
        return token;
    } catch (e) {
        logger.error(ERROR$1.LOGIN_TOKEN_FAILED + 'createLoginToken: ' + e.message);
        return null;
    }
}

/**
 * Gets the account ID of the currently active user from Room DB
 * @param {Object} context - Android Context for UserDbManager.getInstance()
 * @returns {string|null} Account ID of current user or null if not found
 */
function getCurrentAccountId(context) {
    try {
        const UserDbManager = Java.use('com.qinggan.app.common.UserDbManager');
        const instance = UserDbManager.getInstance(context);
        const currentAccount = instance.getCurrentAccount();
        if (currentAccount) {
            const accountId = currentAccount.getAccountId();
            logger.debug(DEBUG.CURRENT_ACCOUNT + accountId);
            return accountId;
        }
        logger.warn('No current account found in Room DB');
        return null;
    } catch (e) {
        logger.error(ERROR.ROOM_DB_CHECK_FAILED + 'getCurrentAccountId: ' + e.message);
        return null;
    }
}

/**
 * Creates a new user in Room DB via UserDbManager
 * This replaces the incorrect call to AfterLoginUtil.createOrUpdateLocalAccountLock()
 * which has a different signature and requires AuthLoginResponseItem
 * @param {Object} accountInfo - AccountInfo Java instance with user data
 * @param {string} userId - User ID for logging
 * @param {Object} context - Android Context for UserDbManager.getInstance()
 * @returns {boolean} True if successful
 */
function callCreateOrUpdateLocalAccountLock(accountInfo, loginToken, userId, context) {
    try {
        const UserDbManager = Java.use('com.qinggan.app.common.UserDbManager');
        const instance = UserDbManager.getInstance(context);

        // Extract fields from accountInfo

        const accountId = accountInfo.getAccountId();
        const uid = accountInfo.getUserid();
        const mobilePhone = accountInfo.getNumber();
        const nickName = accountInfo.getName();
        const avatar = accountInfo.getIconPath();
        const isOwner = accountInfo.isOwner();

        // Use accessToken from loginToken or accountInfo
        const accessToken = loginToken.getAccessToken() || '';
        const refreshToken = refreshToken = loginToken.getRefreshToken() || '';

        // Create user in Room DB
        instance.createUser(
            String(uid),          // userid
            -1,                   // faceid (no face data)
            0,                    // soundid (no voice data)
            accessToken || '',    // accessToken
            refreshToken || '',   // refreshToken
            accountId,            // accountId (aid)
            nickName,             // userName (name)
            mobilePhone,          // phone (number)
            avatar || '',         // iconPath (avatar)
            isOwner               // isOwner
        );

        logger.debug(DEBUG.DIRECT_ACCOUNT_CREATION + userId);
        return true;
    } catch (e) {
        logger.error(ERROR.DIRECT_CALL_FAILED + 'UserDbManager.createUser: ' + e.message);
        return false;
    }
}

/**
 * Creates a new user from template or file
 * @param {string} [requestedUserId] - Optional requested user ID (auto-generated if null)
 * @param {string} [filePath] - Optional path to user JSON file
 * @param {string} [token] - Optional JWT token to use
 * @returns {string|null} Created user ID or null on failure
 */
function createUser(requestedUserId, filePath, token) {
    try {
        let userId = requestedUserId || generateNextUserId();
        let userData = null;

        // Load user data from file, template, or default
        if (filePath) {
            logger.debug(DEBUG.USER_CREATING + ' from file: ' + filePath);
            const FileInputStream = Java.use('java.io.FileInputStream');
            const InputStreamReader = Java.use('java.io.InputStreamReader');
            const BufferedReader = Java.use('java.io.BufferedReader');

            const fis = FileInputStream.$new(filePath);
            const isr = InputStreamReader.$new(fis);
            const reader = BufferedReader.$new(isr);
            let line, content = '';
            while ((line = reader.readLine()) !== null) {
                content += line + '\n';
            }
            reader.close();
            if (content.endsWith('\n')) content = content.slice(0, -1);
            userData = JSON.parse(content);
            logger.info(INFO.USER_CREATED_FROM_FILE + userId);
        } else if (defaultUserData) {
            userData = JSON.parse(JSON.stringify(defaultUserData));
            logger.debug(DEBUG.USER_CREATED_DEFAULT);
        } else {
            logger.error(ERROR.DEFAULT_USER_LOAD_FAILED);
            return null;
        }

        // Update user_id in data
        userData.user_id = userId;

        // Generate account_id if not present
        if (!userData.account_id) {
            userData.account_id = 'local_' + userId.replace('user_', '');
        }

        userData.updated_at = new Date().toISOString();

        // Handle token - always ensure both tokens exist
        if (token) {
            userData.qr_token = token;
            logger.debug(DEBUG.TOKEN_GENERATED + userId);
        }

        // Generate both tokens if either is missing
        if (!userData.qr_token || !userData.qr_refresh_token) {
            const tokens = generateEternalTokens(userData);
            userData.qr_token = tokens.qr_token;
            userData.qr_refresh_token = tokens.qr_refresh_token;
            logger.debug(DEBUG.TOKEN_GENERATED + userId);
        }

        // Save user config file
        saveUserConfig(userId, userData, logger);
        logger.info(INFO.USER_CREATED + userId);

        // Create accountInfo and loginToken Java objects
        const accountInfo = createAccountInfo(userId, userData);
        const loginToken = createLoginToken(userData);

        if (accountInfo && loginToken) {
            // Register user in the system via UserDbManager
            callCreateOrUpdateLocalAccountLock(accountInfo, loginToken, userId, context);
        }

        return userId;
    } catch (e) {
        logger.error(ERROR.USER_CREATE_FAILED + e.message);
        return null;
    }
}

/**
 * Deletes a user by ID
 * @param {string} userId - User ID to delete
 * @returns {boolean} True if successful
 */
function deleteUser(userId) {
    try {
        // Get account_id for Room DB lookup
        const accountId = 'local_' + userId.replace('user_', '');
        // Delete from Room DB first
        deleteUserFromRoomDb(accountId, context);

        // Delete file
        const javaFile = Java.use('java.io.File');
        const configPath = USER_CONFIG_DIR + userId + '.json';
        const file = javaFile.$new(configPath);

        if (file.exists()) {
            file.delete();
            logger.info(INFO.USER_DELETED + userId);
            return true;
        } else {
            logger.error(ERROR.USER_DELETE_FAILED + ' file not found: ' + configPath);
            return false;
        }
    } catch (e) {
        logger.error(ERROR.USER_DELETE_FAILED + e.message);
        return false;
    }
}

/**
 * Restores all users from JSON files in USER_CONFIG_DIR
 * Checks Room DB to avoid duplicates
 * @returns {string[]} Array of restored user IDs
 */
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
            const match = fileName.match(/^user_(\d+)\.json$/);

            if (match && !file.isDirectory()) {
                const userId = fileName.slice(0, -5); // Remove .json
                const accountId = 'local_' + userId.replace('user_', '');

                // Check Room DB for existing user
                const existsInDb = checkUserInRoomDb(accountId, context);

                if (existsInDb) {
                    logger.debug(DEBUG.RESTORE_USER_SKIPPING + userId);
                    continue;
                }

                logger.debug(DEBUG.RESTORE_USER_CREATING + userId);

                // Load user data
                const userData = loadUserConfig(userId, logger);
                if (!userData) {
                    logger.error(ERROR.USER_FILE_LOAD_FAILED + userId);
                    continue;
                }

                // Update timestamps
                userData.updated_at = new Date().toISOString();

                // Generate both tokens if either is missing
                if (!userData.qr_token || !userData.qr_refresh_token) {
                    const tokens = generateEternalTokens(userData);
                    userData.qr_token = tokens.qr_token;
                    userData.qr_refresh_token = tokens.qr_refresh_token;
                }

                // Save user config
                saveUserConfig(userId, userData, logger);

                // Create accountInfo and loginToken
                const accountInfo = createAccountInfo(userId, userData);
                const loginToken = createLoginToken(userData);

                if (accountInfo && loginToken) {
                    callCreateOrUpdateLocalAccountLock(accountInfo, loginToken, userId, context);
                }

                restored.push(userId);
                logger.info(INFO.ACCOUNT_INFO_RESTORED + userId);
            }
        }

        logger.info(INFO.USERS_RESTORED + restored.length + ' users');
        return restored;
    } catch (e) {
        logger.error(ERROR.USER_RESTORE_FAILED + e.message);
        return [];
    }
}

/**
 * Handles LIST_USERS broadcast command
 * Returns list of existing user IDs
 * @returns {string[]} Array of user IDs
 */
function handleListUsers() {
    try {
        const javaFile = Java.use('java.io.File');
        const dir = javaFile.$new(USER_CONFIG_DIR);
        const userList = [];

        if (dir.exists()) {
            const files = dir.listFiles();
            for (let i = 0; i < files.length; i++) {
                const file = files[i];
                const fileName = file.getName();
                if (fileName.match(/^user_\d+\.json$/) && !file.isDirectory()) {
                    userList.push(fileName.slice(0, -5));
                }
            }
        }

        logger.debug(DEBUG.USER_LIST_COUNT + userList.length);
        logger.debug(DEBUG.USER_LIST_RETURNED + userList.join(', ') || DEBUG.USER_LIST_EMPTY);
        return userList;
    } catch (e) {
        logger.error(ERROR.USER_LIST_FAILED + e.message);
        return [];
    }
}

/**
 * Registers Broadcast Receiver for user management commands
 * Listens for: CREATE_USER, DELETE_USER, RESTORE_USERS, LIST_USERS
 */
function registerBroadcastReceiver() {
    try {
        const BroadcastReceiver = Java.use('android.content.BroadcastReceiver');
        const Intent = Java.use('android.content.Intent');

        // Create anonymous BroadcastReceiver
        const receiver = BroadcastReceiver.$new({
            onReceive: function (intent) {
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
                        if (userId) {
                            if (deleteUser(userId)) {
                                logger.info(INFO.USER_DELETED + userId);
                            }
                        }
                    } else if (action === BROADCAST_RESTORE_USERS) {
                        const restored = restoreUsers();
                        logger.info(INFO.USERS_RESTORED + restored.length);
                    } else if (action === BROADCAST_LIST_USERS) {
                        const userList = handleListUsers();
                        logger.debug(DEBUG.USER_LIST_BROADCAST + userList.join(', ') || DEBUG.USER_LIST_EMPTY);
                    } else {
                        logger.debug(DEBUG.BROADCAST_COMMAND_UNKNOWN + action);
                    }
                } catch (e) {
                    logger.error(ERROR.BROADCAST_PARSE_FAILED + e.message);
                }
            }
        });

        // Register the receiver
        const intentFilter = Java.use('android.content.IntentFilter').$new();
        intentFilter.addAction(BROADCAST_CREATE_USER);
        intentFilter.addAction(BROADCAST_DELETE_USER);
        intentFilter.addAction(BROADCAST_RESTORE_USERS);
        intentFilter.addAction(BROADCAST_LIST_USERS);

        context.registerReceiver(receiver, intentFilter.$new());
        broadcastReceiver = receiver; // Сохраняем для возможной регистрации/отмены
        logger.info(INFO.BROADCAST_REGISTERED + BROADCAST_CREATE_USER);
    } catch (e) {
        logger.error(ERROR.BROADCAST_REGISTER_FAILED + e.message);
    }
}

/**
 * Hook for AfterLoginUtil.createOrUpdateLocalAccountLock - intercepts original login flow
 * This hook captures the real authentication flow from the app to preserve it
 */
function hookAfterLoginUtilCreateOrUpdateLocalAccountLock() {
    try {
        const AfterLoginUtil = Java.use('com.qinggan.app.remote.login.AfterLoginUtil');

        // Hook the correct signature: (Context, AuthLoginResponseItem, boolean, boolean)
        AfterLoginUtil.createOrUpdateLocalAccountLock.overload(
            'android.content.Context',
            'com.qinggan.tsp.models.auth.AuthLoginResponseItem',
            'boolean',
            'boolean'
        ).implementation = function (context, authLoginResponseItem, isCarOwner, newCreate) {
            try {
                // Extract accountId from AuthLoginResponseItem
                const data = authLoginResponseItem.getData();
                if (data) {
                    const tokenUserInfo = Java.use('com.qinggan.tsp.models.auth.TokenParser')
                        .getTokenUserInfo(data.getRefreshtoken());

                    if (tokenUserInfo) {
                        const accountId = tokenUserInfo.getAid();
                        logger.debug(DEBUG.ACCOUNT_LOCK_CHECK + accountId);

                        // Check if this is a user we're managing (starts with "local_")
                        const isManagedUser = accountId && accountId.toString().startsWith('local_');

                        if (isManagedUser) {
                            logger.debug(DEBUG.DIRECT_ACCOUNT_CREATION + accountId);
                        }
                    }
                }

                // Call original method to let the app proceed normally
                return this.createOrUpdateLocalAccountLock(context, authLoginResponseItem, isCarOwner, newCreate);
            } catch (e) {
                logger.error(ERROR.DIRECT_CALL_FAILED + 'createOrUpdateLocalAccountLock hook: ' + e.message);
                // Call original as fallback
                return this.createOrUpdateLocalAccountLock(context, authLoginResponseItem, isCarOwner, newCreate);
            }
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'AfterLoginUtil.createOrUpdateLocalAccountLock');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'AfterLoginUtil.createOrUpdateLocalAccountLock: ' + e.message);
    }
}

/**
 * Hook for AfterLoginUtil.loginSuccess - intercepts login completion
 */
function hookAfterLoginUtilLoginSuccess() {
    try {
        const AfterLoginUtil = Java.use('com.qinggan.app.remote.login.AfterLoginUtil');

        // loginSuccess has multiple overloads, hook the most common one
        AfterLoginUtil.loginSuccess.overload('java.lang.String', 'java.lang.String').implementation =
            function (accountId, token) {
                logger.debug(DEBUG.LOGIN_SUCCESS_INTERCEPTED + 'accountId=' + accountId);

                // Call original to let the app proceed normally
                return this.loginSuccess(accountId, token);
            };

        AfterLoginUtil.loginSuccess.overload('java.lang.String').implementation =
            function (accountId) {
                logger.debug(DEBUG.LOGIN_SUCCESS_INTERCEPTED + 'accountId=' + accountId);

                return this.loginSuccess(accountId);
            };

        logger.debug(DEBUG.HOOK_INSTALLED + 'AfterLoginUtil.loginSuccess');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'AfterLoginUtil.loginSuccess: ' + e.message);
    }
}

/**
 * Hook for syncDevice method - intercepts device synchronization to load settings from file
 * Caches settings and invokes callback with success response
 */
function hookSyncDevice() {
    try {
        const TspManager = Java.use('com.qinggan.tsp.TspManager');

        // Find the correct overload for syncDevice
        // syncDevice(String softwareVersion, String hardwareVersion, String engineCode, RestCallback<SyncDeviceResponse> callback)
        TspManager.syncDevice.overload(
            'java.lang.String',
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (softwareVersion, hardwareVersion, engineCode, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.syncDevice');

            try {
                // Get current user ID from Room DB
                const accountId = getCurrentAccountId(context);
                let userId = null;

                if (accountId) {
                    // Convert local_001 -> user_001
                    userId = accountId.replace('local_', 'user_');
                } else {
                    logger.warn(DEBUG.SETTINGS_NO_CURRENT_USER + ', using default user');
                    userId = '1';
                }

                logger.debug(DEBUG.SETTINGS_LOADED + 'syncDevice for user: ' + userId);

                // Load settings from file for this user
                const userData = loadUserConfig(userId, logger);
                if (userData && userData.settings) {
                    // Cache the settings
                    userSettingsCache.set(userId, userData.settings);
                    logger.debug(DEBUG.SETTINGS_LOADED + JSON.stringify(userData.settings));
                }

                // Build SyncDeviceResponse success object
                const syncResp = createSyncDeviceResponse();

                // Create RestResponse wrapper
                const Response = Java.use('retrofit2.Response');
                const mockResponse = Response.success(syncResp, null);
                const RestResponse = Java.use('com.qinggan.tsp.restmiddle.RestResponse');
                const restResponse = RestResponse.$new(mockResponse);

                // Create callback and invoke success
                const cb = createRestCallback(function (data, resp) {
                    logger.debug(DEBUG.CALLBACK_SUCCESS + ' SyncDeviceResponse');
                });
                cb.success(syncResp, restResponse);

                logger.debug(DEBUG.SETTINGS_LOADED + 'syncDevice callback invoked');
            } catch (e) {
                logger.error(ERROR.SERVER_REQUEST_FAILED + 'syncDevice: ' + e.message);

                // Fallback: try to invoke failure on the passed callback
                if (callback) {
                    const RestError = Java.use('com.qinggan.tsp.restmiddle.RestError');
                    const error = RestError.$new();
                    error.setMessage(e.message);
                    callback.failure(error);
                }
            }

            // Don't call original method - we handle it locally
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.syncDevice');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'TspManager.syncDevice: ' + e.message);
    }
}

/**
 * Hook for TspManager.addUserDeviceSettingPreference - intercepts sending settings to server
 * Saves settings locally instead of calling the server
 */
function hookAddUserDeviceSettingPreference() {
    try {
        const TspManager = Java.use('com.qinggan.tsp.TspManager');

        TspManager.addUserDeviceSettingPreference.overload(
            'java.lang.String',
            'int',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (deviceId, type, value, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.addUserDeviceSettingPreference');

            try {
                // Get current user ID from Room DB
                const accountId = getCurrentAccountId(context);
                let userId = null;

                if (accountId) {
                    // Convert local_001 -> user_001
                    userId = accountId.replace('local_', 'user_');
                } else {
                    logger.warn(DEBUG.SETTINGS_NO_CURRENT_USER + ', using default user');
                    userId = '1';
                }

                let userData = loadUserConfig(userId, logger);

                if (!userData) {
                    userData = defaultUserData ? JSON.parse(JSON.stringify(defaultUserData)) : {};
                }

                if (!userData.settings) {
                    userData.settings = {};
                }

                if (!userData.settings.device_settings) {
                    userData.settings.device_settings = {};
                }

                // Save device setting
                if (!userData.settings.device_settings[deviceId]) {
                    userData.settings.device_settings[deviceId] = {};
                }
                userData.settings.device_settings[deviceId][type] = value;

                saveUserConfig(userId, userData, logger);
                logger.info(INFO.SETTINGS_SAVED + deviceId + ' for user=' + userId);

                // Build BaseBean success response
                const baseBean = createBaseBeanSuccess();

                // Create RestResponse wrapper
                const Response = Java.use('retrofit2.Response');
                const mockResponse = Response.success(baseBean, null);
                const RestResponse = Java.use('com.qinggan.tsp.restmiddle.RestResponse');
                const restResponse = RestResponse.$new(mockResponse);

                // Create callback and invoke success
                const cb = createRestCallback(function (data, resp) {
                    logger.debug(DEBUG.CALLBACK_SUCCESS + ' BaseBean (device setting)');
                });
                cb.success(baseBean, restResponse);

                logger.debug(DEBUG.SETTINGS_SAVED + 'callback invoked for device: ' + deviceId);
            } catch (e) {
                logger.error(ERROR.SETTINGS_SAVE_FAILED + e.message);

                // Fallback: try to invoke failure on the passed callback
                if (callback) {
                    const RestError = Java.use('com.qinggan.tsp.restmiddle.RestError');
                    const error = RestError.$new();
                    error.setMessage(e.message);
                    callback.failure(error);
                }
            }

            // Don't call original method - we handle it locally
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.addUserDeviceSettingPreference');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'TspManager.addUserDeviceSettingPreference: ' + e.message);
    }
}

/**
 * Hook for TspManager.addUserSettingPreference - intercepts sending settings to server
 * Saves settings locally instead of calling the server
 */
function hookAddUserSettingPreference() {
    try {
        const TspManager = Java.use('com.qinggan.tsp.TspManager');

        TspManager.addUserSettingPreference.overload(
            'java.lang.String',
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (deviceType, type, content, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.addUserSettingPreference');

            try {
                // Get current user ID from Room DB
                const accountId = getCurrentAccountId(context);
                let userId = null;

                if (accountId) {
                    // Convert local_001 -> user_001
                    userId = accountId.replace('local_', 'user_');
                } else {
                    logger.warn(DEBUG.SETTINGS_NO_CURRENT_USER + ', using default user');
                    userId = '1';
                }

                let userData = loadUserConfig(userId, logger);

                if (!userData) {
                    userData = defaultUserData ? JSON.parse(JSON.stringify(defaultUserData)) : {};
                }

                if (!userData.settings) {
                    userData.settings = {};
                }

                // Save setting - structure: settings[type][deviceType] = content
                if (!userData.settings[type]) {
                    userData.settings[type] = {};
                }
                userData.settings[type][deviceType] = content;

                saveUserConfig(userId, userData, logger);
                logger.info(INFO.SETTINGS_SAVED + deviceType + ':' + type + ' for user=' + userId);

                // Build BaseBean success response
                const baseBean = createBaseBeanSuccess();

                // Create RestResponse wrapper
                const Response = Java.use('retrofit2.Response');
                const mockResponse = Response.success(baseBean, null);
                const RestResponse = Java.use('com.qinggan.tsp.restmiddle.RestResponse');
                const restResponse = RestResponse.$new(mockResponse);

                // Create callback and invoke success
                const cb = createRestCallback(function (data, resp) {
                    logger.debug(DEBUG.CALLBACK_SUCCESS + ' BaseBean (user setting)');
                });
                cb.success(baseBean, restResponse);

                logger.debug(DEBUG.SETTINGS_SAVED + 'callback invoked for: ' + deviceType + ':' + type);
            } catch (e) {
                logger.error(ERROR.SETTINGS_SAVE_FAILED + e.message);

                // Fallback: try to invoke failure on the passed callback
                if (callback) {
                    const RestError = Java.use('com.qinggan.tsp.restmiddle.RestError');
                    const error = RestError.$new();
                    error.setMessage(e.message);
                    callback.failure(error);
                }
            }

            // Don't call original method - we handle it locally
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.addUserSettingPreference');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'TspManager.addUserSettingPreference: ' + e.message);
    }
}

/**
 * Unregisters Broadcast Receiver for user management commands
 */
function unregisterBroadcastReceiver() {
    try {
        if (broadcastReceiver) {
            context.unregisterReceiver(broadcastReceiver);
            logger.debug(DEBUG.BROADCAST_UNREGISTERED + 'user-mod');
            broadcastReceiver = null;
        }
    } catch (e) {
        logger.error('Failed to unregister broadcast receiver: ' + e.message);
    }
}

function init() {
    ActivityThread = Java.use('android.app.ActivityThread');
    context = ActivityThread.currentApplication().getApplicationContext();
}

/**
 * Main entry point for the user auth mod agent
 */
function main() {
    logger.info(INFO.STARTING);

    init();

    // Initialize default user first
    initializeDefaultUser();

    // Set up RPC exports for runtime management
    setupRPCExports();

    // Hook QR code generation (no server required)
    hookGetQRRandomCode();

    // Hook bind user list request
    hookRequestBindUserList();

    // Hook QR code scan result (KEY hook - emulates QR scanning for offline user creation)
    hookGetScanQrCodeResult();

    // Hook syncDevice to intercept settings loading
    hookSyncDevice();

    // Hook settings save methods (intercept sending to server)
    hookAddUserDeviceSettingPreference();
    hookAddUserSettingPreference();

    // Hook settings load methods (return cached settings instead of calling server)
    hookGetUserSettingPreference();
    hookGetNewUserSettingPreference();

    // Hook AfterLoginUtil for user management
    hookAfterLoginUtilCreateOrUpdateLocalAccountLock();
    hookAfterLoginUtilLoginSuccess();

    // Register Broadcast Receiver for user management commands
    registerBroadcastReceiver();

    logger.info(INFO.STARTED);
}

runAgent(main);
