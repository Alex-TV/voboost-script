import { Logger } from '../lib/logger.js';
import { DEBUG, INFO, ERROR } from './tsp-service-mod-log.js';
import {
    USER_CONFIG_DIR,
    USER_CONFIG_EXTENSION,
    runAgent,
    saveUserConfig,
    loadUserConfig,
    initDefaultUser,
    generateAuthTokens,
    //getAndroidContext,
    scheduleOnMainThreadSafe,
    parseJWTToken,
} from '../lib/utils.js';

export const AGENT_META = {
    id: 'tsp-service',
    process: 'com.qinggan.app.launcher',
    boot: false,
};

const ACCOUNT_INFO_PATH = '/private/configs/token/accountInfo';

const logger = new Logger('tsp-service-mod');
let TspManager = null;
let Response = null;
let RestResponse = null;
let RestError = null;
let defaultUserData = null;
let TencentLoginResult = null;
let TencentDataBean = null;
let TencenUserInfoBean = null;
let AuthLoginResponseItem = null;
let UserInfo = null;
let Data = null;
let BufferedReader = null;
let FileReader = null;

/**
 * Gets account data of the currently active user by reading /private/configs/token/accountInfo file directly
 * Returns full user object with uid, aid, mobilePhone, nickName or null for guest users
 * @returns {{uid: number, aid: string, mobilePhone: string, nickName: string}|null} User data or null if not found/guest
 */
// function getCurrentAccountData() {
//     try {
//         const fileReader = FileReader.$new(ACCOUNT_INFO_PATH);
//         const bufferedReader = BufferedReader.$new(fileReader);

//         let line;
//         let accountId = null;
//         let uid = 0;

//         while ((line = bufferedReader.readLine()) !== null) {
//             if (line.length === 0) {
//                 continue;
//             }

//             // Parse format: name%number%isOwner%accountId%userid
//             const parts = line.split('%');

//             // Account ID is at index length-2, uid is last
//             if (parts.length >= 4) {
//                 accountId = parts[parts.length - 2];
//                 uid = parseInt(parts[parts.length - 1], 10);
//                 break;
//             }
//         }

//         bufferedReader.close();

//         if (accountId && accountId.length > 0) {
//             // Try to find user data from JSON files to get mobilePhone and nickName
//             const userData = findUserByUID(uid, logger);

//             let mobilePhone = '+79000000000';
//             let nickName = 'User';

//             if (userData) {
//                 mobilePhone = userData.qr_mobile || userData.number || mobilePhone;
//                 nickName = userData.qr_nick || userData.name || nickName;
//             }

//             logger.debug(DEBUG.ACCOUNT_ID_FROM_FILE + accountId + ', uid=' + uid);
//             return {
//                 uid: uid,
//                 aid: accountId,
//                 mobilePhone: mobilePhone,
//                 nickName: nickName
//             };
//         }

//         logger.debug(DEBUG.ACCOUNT_ID_NOT_FOUND);
//         return null;

//     } catch (e) {
//         logger.error(ERROR.SETTINGS_LOAD_FAILED + 'getCurrentAccountData: ' + e.message);
//         logger.error(e.stack);
//         return null;
//     }
// }

/**
 * Gets the account ID of the currently active user by reading /private/configs/token/accountInfo file directly
 * This approach works regardless of which process the script is injected into (Login or TSPService)
 * @returns {string|null} Account ID of current user or null if not found
 */
function getCurrentAccountId() {
    try {
        const fileReader = FileReader.$new(ACCOUNT_INFO_PATH);
        const bufferedReader = BufferedReader.$new(fileReader);

        let line;
        let accountId = null;

        while ((line = bufferedReader.readLine()) !== null) {
            if (line.length === 0) {
                continue;
            }

            // Parse format: name%number%isOwner%accountId%userid
            const parts = line.split('%');

            // Account ID is at index length-2 (before userid)
            if (parts.length >= 3) {
                accountId = parts[parts.length - 2];
                break;
            }
        }

        bufferedReader.close();

        if (accountId && accountId.length > 0) {
            logger.debug(DEBUG.ACCOUNT_ID_FROM_FILE + accountId);
            return accountId;
        }

        logger.debug(DEBUG.ACCOUNT_ID_NOT_FOUND);
        return null;

    } catch (e) {
        logger.error(ERROR.SETTINGS_LOAD_FAILED + 'getCurrentAccountId: ' + e.message);
        logger.error(e.stack);
        return null;
    }
}

/**
 * Initializes the default user data from template file
 */
function initializeDefaultUser() {
    try {
        // Load default user from template
        defaultUserData = initDefaultUser(logger);

        if (defaultUserData) {
            logger.debug(DEBUG.DEFAULT_USER_LOADED + JSON.stringify(defaultUserData));

            // Save default user config for user ID 1
            saveUserConfig('1', defaultUserData, logger);
            logger.info(INFO.DEFAULT_USER_INIT);
        } else {
            logger.error(ERROR.DEFAULT_USER_LOAD_FAILED);
        }
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + e.message);
        logger.error(e.stack);
    }

    logger.info(INFO.STARTED);
}

/**
 * Creates BaseBean success response object
 */
function createBaseBeanSuccess() {
    const BaseBean = Java.use('com.qinggan.tsp.models.BaseBean');
    const bean = BaseBean.$new();
    bean.setStatusCode('0');
    bean.setStatusMessage('ok');
    return bean;
}

/**
 * Creates new user data from template with unique ID
 * Used when password login creates a new user not in config files
 * @param {string} phoneNumber - Phone number for the new user
 * @param {Object} defaultUserData - Template user data (from default-user.json)
 * @param {Object} [customLogger] - Optional custom logger instance
 * @returns {Object} New user data object
 */
function createNewUserFromTemplate(phoneNumber, defaultUserData) {
    try {
        // Generate unique UID (increment from existing users)
        const javaFile = Java.use('java.io.File');
        const dir = javaFile.$new(USER_CONFIG_DIR);
        let maxUid = 1001; // Start from default UID

        if (dir.exists()) {
            const files = dir.listFiles();
            for (let i = 0; i < files.length; i++) {
                const fileName = files[i].getName();
                const match = fileName.match(/^local_user_(\d+)\.json$/);
                if (match) {
                    const userId = parseInt(match[1], 10);
                    // Find max UID from existing users
                    const userData = loadUserConfig('' + userId, logger);
                    if (userData && userData.qr_uid) {
                        maxUid = Math.max(maxUid, userData.qr_uid);
                    }
                }
            }
        }

        // Create new user data from template
        const newUser = {
            user_id: String(maxUid - 1000 + 1), // Convert UID to user ID (1001 -> 1)
            face_id: -1,
            sound_id: 0,
            account_id: 'local_user_' + maxUid,
            access_token: '',
            refresh_token: '',
            qr_token: '',
            qr_refresh_token: '',
            qr_cookie: 'local_password_login_cookie_' + Date.now(),
            qr_uid: maxUid,
            qr_mobile: phoneNumber,
            qr_nick: 'User ' + (maxUid - 1000),
            is_car_owner: false,
            name: 'Password User',
            number: phoneNumber,
            icon_path: defaultUserData?.icon_path || '/private/avatar/default.png',
            is_owner: false,
            avatar_base64: '',
            settings: {
                driving_mode: 1,
                seat_position: JSON.parse(JSON.stringify(defaultUserData?.settings?.seat_position || {})),
                device_settings: {}
            },
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
        };

        logger.info(INFO.USER_CONFIG_SAVED + 'Created new user from template, uid=' + maxUid);
        return newUser;
    } catch (e) {
        logger.error(ERROR.USER_LIST_FAILED + `createNewUserFromTemplate(${phoneNumber}): ${e.message}`);
        logger.error('Stack trace: ' + e.stack);
        // Fallback: return minimal user data
        return {
            qr_uid: 1001,
            qr_mobile: phoneNumber,
            qr_nick: 'Password User',
            account_id: 'local_password_user',
            qr_token: '',
            qr_refresh_token: '',
            qr_cookie: ''
        };
    }
}

/**
 * Finds user data by phone number in JSON config files
 * Searches all user files for matching phone number
 * @param {string} phoneNumber - Phone number to search for (e.g., "+79000000000")
 * @param {Object} [customLogger] - Optional custom logger instance
 * @returns {Object|null} User data object if found, null otherwise
 */
function findUserByPhone(phoneNumber) {
    try {
        const javaFile = Java.use('java.io.File');
        const dir = javaFile.$new(USER_CONFIG_DIR);

        if (!dir.exists()) {
            logger.debug(`Config directory not found: ${USER_CONFIG_DIR}`);
            return null;
        }

        const files = dir.listFiles();

        for (let i = 0; i < files.length; i++) {
            const file = files[i];
            const fileName = file.getName();

            // Skip non-JSON files and default-user.json
            if (!fileName.endsWith(USER_CONFIG_EXTENSION) ||
                fileName === 'default-user.json' ||
                file.isDirectory()) {
                continue;
            }

            // Extract user ID from filename (local_user_001.json -> local_user_001)
            const userId = fileName.slice(0, -USER_CONFIG_EXTENSION.length);

            // Skip files that are not in our format
            if (!userId.startsWith('local_user_')) {
                continue;
            }

            const userData = loadUserConfig(userId, logger);
            if (!userData) {
                continue;
            }

            // Check for phone number match
            const filePhone = userData.qr_mobile || userData.number || '';

            if (filePhone === phoneNumber) {
                logger.debug(`Found user by phone: ${phoneNumber}, userId=${userId}`);
                return userData;
            }
        }

        logger.debug(`User not found for phone: ${phoneNumber}`);
        return null;
    } catch (e) {
        logger.error(ERROR.USER_LIST_FAILED + `findUserByPhone(${phoneNumber}): ${e.message}`);
        logger.error('Stack trace: ' + e.stack);
        return null;
    }
}

/**
 * Finds user data by UID in JSON config files
 * Used for token refresh - we get uid from refreshToken and need to find corresponding user
 * @param {number} uid - User ID to search for
 * @param {Object} [customLogger] - Optional custom logger instance
 * @returns {Object|null} User data object if found, null otherwise
 */
function findUserByUID(uid, customLogger = null) {
    const log = customLogger || logger;
    try {
        const javaFile = Java.use('java.io.File');
        const dir = javaFile.$new(USER_CONFIG_DIR);

        if (!dir.exists()) {
            log.debug(`Config directory not found: ${USER_CONFIG_DIR}`);
            return null;
        }

        const files = dir.listFiles();

        for (let i = 0; i < files.length; i++) {
            const file = files[i];
            const fileName = file.getName();

            // Skip non-JSON files and default-user.json
            if (!fileName.endsWith(USER_CONFIG_EXTENSION) ||
                fileName === 'default-user.json' ||
                file.isDirectory()) {
                continue;
            }

            // Extract user ID from filename (local_user_001.json -> local_user_001)
            const userId = fileName.slice(0, -USER_CONFIG_EXTENSION.length);

            // Skip files that are not in our format
            if (!userId.startsWith('local_user_')) {
                continue;
            }

            const userData = loadUserConfig(userId, log);
            if (!userData) {
                continue;
            }

            // Check for UID match
            const fileUID = parseInt(userData.qr_uid, 10);

            if (fileUID === uid) {
                log.debug(`Found user by UID: ${uid}, userId=${userId}`);
                return userData;
            }
        }

        log.debug(`User not found for UID: ${uid}`);
        return null;
    } catch (e) {
        logger.error(ERROR.USER_LIST_FAILED + `findUserByUID(${uid}): ${e.message}`);
        logger.error('Stack trace: ' + e.stack);
        return null;
    }
}

function hookVerifyTencentPassword() {
    TspManager.verifyTencentPassword.overload(
        'java.lang.String',
        'java.lang.String',
        'java.lang.String',
        'com.qinggan.tsp.restmiddle.RestCallback'
    ).implementation = function (vin, cookie, password, restCallback) {
        logger.debug(DEBUG.HOOK + 'TspManager.verifyTencentPassword');
        // callback BaseBean
        this.verifyTencentPassword.call(this, vin, cookie, password, restCallback);
    }

    logger.debug(DEBUG.HOOK + 'TspManager.verifyTencentPassword installed');
}

/**
 * Hook for TspManager.findAllBindUserList/findH97BindUserList - returns users from JSON files
 */
function hookFindBindUserList() {
    try {
        // Hook findAllBindUserList
        TspManager.findAllBindUserList.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (deviceId, deviceType, restCallback) {
            logger.debug(DEBUG.HOOK + 'TspManager.findAllBindUserList');

            const RestCallback = Java.use('com.qinggan.tsp.restmiddle.RestCallback');
            let retainedCallback = Java.retain(Java.cast(restCallback, RestCallback))

            try {
                // Get all users from JSON files
                const javaFile = Java.use('java.io.File');
                const dir = javaFile.$new(USER_CONFIG_DIR);
                let userList = [];

                if (dir.exists()) {
                    const files = dir.listFiles();
                    for (let i = 0; i < files.length; i++) {
                        const file = files[i];
                        const fileName = file.getName();

                        if (fileName.endsWith('.json') && !file.isDirectory()) {
                            // Extract user ID from filename
                            const match = fileName.match(/^local_user_(\d+)\.json$/);
                            if (match) {
                                const userId = 'local_user_' + String(match[1]).padStart(3, '0');
                                const userData = loadUserConfig(userId);
                                if (userData) {
                                    userList.push(userData);
                                }
                            }
                        }
                    }
                }

                logger.debug(DEBUG.USER_LIST_RETURNED + 'Found ' + userList.length + ' users');

                // Create BindUserBean response
                const BindUserBean = Java.use('com.qinggan.tsp.models.account.BindUserBean');
                const DataBean = Java.use('com.qinggan.tsp.models.account.BindUserBean$DataBean');
                const BindUserInfo = Java.use('com.qinggan.tsp.models.account.BindUserBean$BindUserInfo');

                const data = DataBean.$new();
                data.setCount(userList.length.toString());
                data.setCarOwner(false);

                const bindUserInfoList = Java.use('java.util.ArrayList').$new();

                for (let i = 0; i < userList.length; i++) {
                    const user = userList[i];
                    const bindInfo = BindUserInfo.$new();

                    bindInfo.setUserAccountId(user.account_id || '');
                    bindInfo.setUserName(user.qr_nick || user.name || '');
                    bindInfo.setMobilePhone(user.qr_mobile || '');
                    bindInfo.setNickname(user.qr_nick || user.name || '');
                    bindInfo.setAvatar(user.icon_path || '');
                    bindInfo.setRelationShip(user.is_owner ? 1 : 0);

                    bindUserInfoList.add(bindInfo);
                }

                data.setUserInfos(bindUserInfoList);

                const response = BindUserBean.$new();
                response.setStatusCode('0');
                response.setStatusMessage('成功');
                response.setData(data);

                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();
                const mockResponse = Response.success(response, mockHeaders);
                const restResp = RestResponse.$new(mockResponse);

                scheduleOnMainThreadSafe(() => {
                    try {
                        retainedCallback.success(response, restResp);
                    } finally {
                        retainedCallback = null;
                    }
                }, logger);

            } catch (e) {
                logger.error(ERROR.SETTINGS_LOAD_FAILED + 'findAllBindUserList: ' + e.message);
                logger.error('Stack trace: ' + e.stack);
                try {
                    const error = RestError.$new();
                    error.setMessage(e.message);
                    retainedCallback.failure(error);
                } catch (err) {
                    logger.error(ERROR.SETTINGS_LOAD_FAILED + 'findAllBindUserList failure fallback: ' + err.message);
                    logger.error('Stack trace: ' + e.stack);
                }
            }
        };

        logger.debug(DEBUG.HOOK + 'TspManager.findAllBindUserList installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'findAll: ' + e.message);
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Hook for TspManager.tencentPasswordLoginEncrypt - returns user data from JSON files
 * If user not found by phone, creates new user from template with unique UID
 */
function hookTencentPasswordLoginEncrypt() {
    try {
        TspManager.tencentPasswordLoginEncrypt.overload(
            'java.lang.String',
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (vin, phone, password, callback) {
            logger.debug(DEBUG.HOOK + 'TspManager.tencentPasswordLoginEncrypt');
            try {
                // User data object
                let userData = null;

                // Search for user by phone number in JSON files
                logger.debug(DEBUG.HOOK + 'Searching for user by phone: ' + phone);

                userData = findUserByPhone(phone, logger);

                if (!userData && defaultUserData) {
                    // Create new user from template if not found
                    logger.debug(DEBUG.HOOK + 'Creating new user from template for phone: ' + phone);

                    userData = createNewUserFromTemplate(phone, defaultUserData, logger);

                    // Save new user to config file
                    const userId = userData.user_id;
                    saveUserConfig(userId, userData, logger);
                    logger.info(INFO.SETTINGS_SAVED + 'Created new user from password login: user_' + userId);
                }

                if (!userData) {
                    logger.error(ERROR.SETTINGS_LOAD_FAILED + 'No user data found for phone: ' + phone);

                    // Fallback to default user
                    userData = defaultUserData || {
                        qr_uid: 1001,
                        qr_mobile: phone,
                        qr_nick: 'User',
                        account_id: 'local_user_001',
                        qr_token: '',
                        qr_refresh_token: '',
                        qr_cookie: ''
                    };
                }

                const result = TencentLoginResult.$new();
                result.setStatusCode('0');
                result.setStatusMessage('success');

                const data = TencentDataBean.$new();

                // Use existing tokens from user data, or generate new ones
                data.setAccesstoken(userData.qr_token || 'password_login_token_' + Date.now());
                data.setRefreshtoken(userData.qr_refresh_token || 'password_login_refresh_' + Date.now());
                data.setCookie(userData.qr_cookie || 'local_password_login_cookie_' + Date.now());

                const userInfo = TencenUserInfoBean.$new();
                userInfo.setUid(parseInt(userData.qr_uid, 10) || 1001);
                userInfo.setMobilePhone(userData.qr_mobile || phone);
                userInfo.setAid(userData.account_id || 'local_password_user_' + userData.qr_uid);
                userInfo.setNickName(userData.qr_nick || 'Password User');
                userInfo.setUserName(userData.qr_nick || 'Password User');

                // Set optional fields to null if not present in user data
                if (userData.avatar) {
                    userInfo.setAvatar(userData.avatar);
                } else {
                    userInfo.setAvatar(null);
                }

                userInfo.setIsQC(null);
                userInfo.setUserSeq(null);

                data.setUserInfo(userInfo);
                result.setData(data);

                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();
                const mockResponse = Response.success(result, mockHeaders);
                const restResp = RestResponse.$new(mockResponse);

                callback.success(result, restResp);

                logger.debug(DEBUG.HOOK + 'tencentPasswordLoginEncrypt returned: uid=' +
                    (userData.qr_uid || 1001) + ', aid=' + userInfo.getAid());

            } catch (e) {
                logger.error(ERROR.SETTINGS_LOAD_FAILED + 'tencentPasswordLoginEncrypt: ' + e.message);
                logger.error('Stack trace: ' + e.stack);
                try {
                    const error = RestError.$new();
                    error.setMessage(e.message);
                    callback.failure(error);
                } catch (err) {
                    logger.error(ERROR.SETTINGS_LOAD_FAILED + 'tencentPasswordLoginEncrypt failure fallback: ' + err.message);
                    logger.error('Stack trace: ' + e.stack);
                }
            }
        };

        logger.debug(DEBUG.HOOK + 'TspManager.tencentPasswordLoginEncrypt installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'tencentPasswordLoginEncrypt: ' + e.message);
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Hook for TspManager.syncDevice - returns success response
 */
function hookSyncDevice() {
    try {
        TspManager.syncDevice.overload(
            'java.lang.String',
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (softwareVersion, hardwareVersion, engineCode, callback) {
            logger.debug(DEBUG.HOOK + 'TspManager.syncDevice');
            try {
                const SyncDeviceResponse = Java.use('com.qinggan.tsp.models.gwm.SyncDeviceResponse');
                const HeaderBean = Java.use('com.qinggan.tsp.models.gwm.SyncDeviceResponse$HeaderBean');
                const BodyBean = Java.use('com.qinggan.tsp.models.gwm.SyncDeviceResponse$BodyBean');

                const response = SyncDeviceResponse.$new();
                const header = HeaderBean.$new();
                const body = BodyBean.$new();

                body.setFlag('0');
                body.setMsg('ok');

                response.setHeader(header);
                response.setBody(body);

                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();
                const mockResponse = Response.success(response, mockHeaders);
                const restResp = RestResponse.$new(mockResponse);

                callback.success(response, restResp);

            } catch (e) {
                logger.error(ERROR.SETTINGS_LOAD_FAILED + 'syncDevice: ' + e.message);
                logger.error('Stack trace: ' + e.stack);
                try {
                    const error = RestError.$new();
                    error.setMessage(e.message);
                    callback.failure(error);
                } catch (err) {
                    logger.error(ERROR.SETTINGS_LOAD_FAILED + 'syncDevice failure fallback: ' + err.message);
                    logger.error('Stack trace: ' + e.stack);
                }
            }
        };

        logger.debug(DEBUG.HOOK + 'TspManager.syncDevice installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'syncDevice: ' + e.message);
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Hook for TspManager.addUserDeviceSettingPreference - saves to JSON
 */
function hookAddUserDeviceSettingPreference() {
    try {
        TspManager.addUserDeviceSettingPreference.overload(
            'java.lang.String',
            'int',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (deviceId, type, value, callback) {
            logger.debug(DEBUG.HOOK + 'TspManager.addUserDeviceSettingPreference');
            try {
                const accountId = getCurrentAccountId();
                if (accountId == null) {
                    callback.failure('The current user is not set');
                    return;
                }

                let userData = loadUserConfig(accountId);

                if (!userData) {
                    userData = {};
                }

                if (!userData.settings) {
                    userData.settings = {};
                }

                if (!userData.settings.device_settings) {
                    userData.settings.device_settings = {};
                }

                if (!userData.settings.device_settings[deviceId]) {
                    userData.settings.device_settings[deviceId] = {};
                }
                userData.settings.device_settings[deviceId][type] = value;

                saveUserConfig(accountId, userData);
                logger.info(INFO.SETTINGS_SAVED + deviceId + ' for user=' + accountId);

                const baseBean = createBaseBeanSuccess();

                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();
                const mockResponse = Response.success(baseBean, mockHeaders);
                const restResp = RestResponse.$new(mockResponse);

                callback.success(baseBean, restResp);

            } catch (e) {
                logger.error(ERROR.SETTINGS_LOAD_FAILED + 'addUserDeviceSettingPreference: ' + e.message);
                logger.error('Stack trace: ' + e.stack);
                try {
                    const error = RestError.$new();
                    error.setMessage(e.message);
                    callback.failure(error);
                } catch (err) {
                    logger.error(ERROR.SETTINGS_LOAD_FAILED + 'addUserDeviceSettingPreference failure fallback: ' + err.message);
                    logger.error('Stack trace: ' + e.stack);
                }
            }
        };

        logger.debug(DEBUG.HOOK + 'TspManager.addUserDeviceSettingPreference installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'addUserDeviceSettingPreference: ' + e.message);
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Hook for TspManager.addUserSettingPreference - saves to JSON
 */
function hookAddUserSettingPreference() {
    try {
        TspManager.addUserSettingPreference.overload(
            'java.lang.String',
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (deviceType, type, content, callback) {
            logger.debug(DEBUG.HOOK + 'TspManager.addUserSettingPreference');
            try {
                const accountId = getCurrentAccountId();
                if (accountId == null) {
                    callback.failure('The current user is not set');
                    return;
                }

                let userData = loadUserConfig(accountId);

                if (!userData) {
                    userData = {};
                }

                if (!userData.settings) {
                    userData.settings = {};
                }

                // Content already contains JSON string from VehicleSettingBean
                // Save it directly to settings[type] for vehicleSettings type
                userData.settings[type] = JSON.parse(content);
                logger.debug(DEBUG.SETTINGS_LOADED + type + '=' + JSON.stringify(userData.settings[type]) + ' for user=' + accountId);

                saveUserConfig(accountId, userData);
                logger.info(INFO.SETTINGS_SAVED + deviceType + ':' + type + ' for user=' + accountId);

                const baseBean = createBaseBeanSuccess();

                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();
                const mockResponse = Response.success(baseBean, mockHeaders);
                const restResp = RestResponse.$new(mockResponse);

                callback.success(baseBean, restResp);

            } catch (e) {
                logger.error(ERROR.SETTINGS_LOAD_FAILED + 'addUserSettingPreference: ' + e.message);
                logger.error('Stack trace: ' + e.stack);
                try {
                    const error = RestError.$new();
                    error.setMessage(e.message);
                    callback.failure(error);
                } catch (err) {
                    logger.error(ERROR.SETTINGS_LOAD_FAILED + 'addUserSettingPreference failure fallback: ' + err.message);
                    logger.error('Stack trace: ' + e.stack);
                }
            }

        };

        logger.debug(DEBUG.HOOK + 'TspManager.addUserSettingPreference installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'addUserSettingPreference: ' + e.message);
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Hook for TspManager.getUserSettingPreference - returns from JSON
 */
function hookGetUserSettingPreference() {
    try {
        TspManager.getUserSettingPreference.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (deviceType, type, callback) {
            logger.debug(DEBUG.HOOK + 'TspManager.getUserSettingPreference');

            try {
                const accountId = getCurrentAccountId();
                if (accountId == null) {
                    callback.failure('The current user is not set');
                    return;
                }

                let userData = loadUserConfig(accountId);

                if (!userData) {
                    userData = {};
                }

                const settings = userData.settings || {};

                // Build UserSettingResp
                const UserSettingResp = Java.use('com.qinggan.tsp.models.setting.UserSettingResp');
                const Data = Java.use('com.qinggan.tsp.models.setting.UserSettingResp$Data');
                const UserSetting = Java.use('com.qinggan.tsp.models.setting.UserSettingResp$UserSetting');

                const resp = UserSettingResp.$new();
                const data = Data.$new();
                const userSetting = UserSetting.$new();

                // Return full vehicleSettings JSON
                if (settings[type]) {
                    const contentString = typeof settings[type] === 'string' ? settings[type] : JSON.stringify(settings[type]);
                    userSetting.setContent(contentString);
                    logger.debug(DEBUG.SETTINGS_LOADED + type + '=' + contentString.substring(0, 100) + '...' + ' for user=' + accountId);
                } else {
                    // Return empty object if no settings found
                    userSetting.setContent('{}');
                    logger.debug(DEBUG.SETTINGS_LOADED + type + ' (empty, returning {}) for user=' + accountId);
                }

                data.setBaseUserSettingVoList(Java.use('java.util.ArrayList').$new());
                data.getBaseUserSettingVoList().add(userSetting);
                resp.setData(data);

                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();
                const mockResponse = Response.success(resp, mockHeaders);
                const restResp = RestResponse.$new(mockResponse);

                callback.success(resp, restResp);

            } catch (e) {
                logger.error(ERROR.SETTINGS_LOAD_FAILED + 'getUserSettingPreference: ' + e.message);
                logger.error('Stack trace: ' + e.stack);
                try {
                    const error = RestError.$new();
                    error.setMessage(e.message);
                    callback.failure(error);
                } catch (err) {
                    logger.error(ERROR.SETTINGS_LOAD_FAILED + 'getUserSettingPreference failure fallback: ' + err.message);
                    logger.error('Stack trace: ' + e.stack);
                }
            }
        };

        logger.debug(DEBUG.HOOK + 'TspManager.getUserSettingPreference installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'getUserSettingPreference: ' + e.message);
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Hook for TspManager.getNewUserSettingPreference - returns from JSON
 */
function hookGetNewUserSettingPreference() {
    try {
        TspManager.getNewUserSettingPreference.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (deviceType, type, callback) {
            logger.debug(DEBUG.HOOK + 'TspManager.getNewUserSettingPreference');

            try {
                const accountId = getCurrentAccountId();
                if (accountId == null) {
                    callback.failure('The current user is not set');
                    return;
                }

                let userData = loadUserConfig(accountId);

                if (!userData) {
                    userData = {};
                }

                const settings = userData.settings || {};

                // Build TspNewDataCenterBean
                const TspNewDataCenterBean = Java.use('com.qinggan.tsp.models.setting.TspNewDataCenterBean');
                const ContentBean = Java.use('com.qinggan.tsp.models.setting.TspNewDataCenterBean$ContentBean');

                const bean = TspNewDataCenterBean.$new();
                bean.setData(Java.use('java.util.ArrayList').$new());

                const contentBean = ContentBean.$new();
                contentBean.setType(type);
                contentBean.setDeviceType(deviceType);

                // Return full vehicleSettings JSON
                if (settings[type]) {
                    const contentString = typeof settings[type] === 'string' ? settings[type] : JSON.stringify(settings[type]);
                    contentBean.setContent(contentString);
                    logger.debug(DEBUG.SETTINGS_LOADED + type + '=' + contentString.substring(0, 100) + '...' + ' for user=' + accountId);
                } else {
                    // Return empty object if no settings found
                    contentBean.setContent('{}');
                    logger.debug(DEBUG.SETTINGS_LOADED + type + ' (empty, returning {}) for user=' + accountId);
                }
                contentBean.setSid(0);

                bean.getData().add(contentBean);

                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();
                const mockResponse = Response.success(bean, mockHeaders);
                const restResp = RestResponse.$new(mockResponse);

                callback.success(bean, restResp);

            } catch (e) {
                logger.error(ERROR.SETTINGS_LOAD_FAILED + 'getNewUserSettingPreference: ' + e.message);
                logger.error('Stack trace: ' + e.stack);
                try {
                    const error = RestError.$new();
                    error.setMessage(e.message);
                    callback.failure(error);
                } catch (err) {
                    logger.error(ERROR.SETTINGS_LOAD_FAILED + 'getNewUserSettingPreference failure fallback: ' + err.message);
                    logger.error('Stack trace: ' + e.stack);
                }
            }
        };

        logger.debug(DEBUG.HOOK + 'TspManager.getNewUserSettingPreference installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'getNewUserSettingPreference: ' + e.message);
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Hook for TspManager.getAccountInfo - returns from JSON
 */
function hookQueryAccountInfo() {
    try {
        TspManager.getAccountInfo.overload(
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (callback) {
            logger.debug(DEBUG.HOOK + 'TspManager.getAccountInfo');

            try {
                const accountId = getCurrentAccountId();
                if (accountId == null) {
                    callback.failure('The current user is not set');
                    return;
                }

                let userData = loadUserConfig(accountId);

                if (!userData) {
                    userData = {};
                }

                // Build AccountBean
                const AccountBean = Java.use('com.qinggan.tsp.models.account.AccountBean');
                const DataBean = Java.use('com.qinggan.tsp.models.account.AccountBean$DataBean');
                const UserAccountBean = Java.use('com.qinggan.tsp.models.account.AccountBean$DataBean$UserAccountBean');

                const bean = AccountBean.$new();
                bean.setStatusCode('0');
                bean.setStatusMessage('ok');

                const data = DataBean.$new();

                const userAccount = UserAccountBean.$new();
                userAccount.setAccountId(accountId || userData.account_id || 'local_user_001');
                userAccount.setSid(0);

                data.setUserAccount(userAccount);
                bean.setData(data);

                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();
                const mockResponse = Response.success(bean, mockHeaders);
                const restResp = RestResponse.$new(mockResponse);

                callback.success(bean, restResp);

            } catch (e) {
                logger.error(ERROR.HOOK_FAILED + 'getAccountInfo: ' + e.message);
                logger.error('Stack trace: ' + e.stack);
                try {
                    const error = RestError.$new();
                    error.setMessage(e.message);
                    callback.failure(error);
                } catch (err) {
                    logger.error(ERROR.SETTINGS_LOAD_FAILED + 'getAccountInfo failure fallback: ' + err.message);
                    logger.error('Stack trace: ' + e.stack);
                }
            }
        };

        logger.debug(DEBUG.HOOK + 'TspManager.getAccountInfo installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'getAccountInfo: ' + e.message);
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Hook for TspManager.asyncRefreshTokenStartUp - bypasses server call
 * Returns fake AuthLoginResponseItem with new JWT tokens instead of HTTP request
 * Uses TokenParser to extract uid/aid from refreshToken and finds user in JSON files
 */
function hookAsyncRefreshTokenStartUp() {
    try {
        // Перегрузка с RestCallback
        TspManager.asyncRefreshTokenStartUp.overload(
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (refreshToken, callback) {
            logger.debug(DEBUG.HOOK + 'TspManager.asyncRefreshTokenStartUp (bypassing server)');

            try {
                // Извлекаем uid и aid из refreshToken через общую функцию parseJWTToken
                const tokenUserInfo = parseJWTToken(refreshToken, logger);

                if (!tokenUserInfo) {
                    logger.warn(DEBUG.HOOK + 'Failed to parse token, skipping refresh');
                    return this.asyncRefreshTokenStartUp(refreshToken, callback);
                }

                const uid = tokenUserInfo.uid;
                const aid = tokenUserInfo.aid;

                logger.debug(DEBUG.HOOK + 'Token parsed: uid=' + uid + ', aid=' + aid);

                // Находим пользователя в JSON файлах по UID
                let userData = findUserByUID(uid, logger);

                if (!userData && defaultUserData) {
                    logger.warn(DEBUG.HOOK + 'User not found in JSON files, using default user data');
                    userData = JSON.parse(JSON.stringify(defaultUserData));
                    // Update uid to match token
                    userData.qr_uid = uid;
                }

                // Используем данные из токена если пользователь не найден в файлах
                if (!userData) {
                    logger.warn(DEBUG.HOOK + 'No user data available, using aid directly');
                    userData = {
                        qr_uid: uid,
                        account_id: aid, // aid already has correct format (local_user_xxx)
                        qr_mobile: '+79000000000',
                        qr_nick: 'User'
                    };
                }

                // Генерируем новые токены с теми же uid/aid
                const tokens = generateAuthTokens(uid, aid);

                // Создаём фейковый AuthLoginResponseItem с новыми токенами
                // Создаём UserInfo
                const userInfo = UserInfo.$new();
                userInfo.setUid(uid);
                userInfo.setMobilePhone(userData.qr_mobile || userData.number || '+79000000000');
                userInfo.setNickName(userData.qr_nick || userData.name || 'User');
                userInfo.setUserName(userData.qr_nick || userData.name || 'User');

                // Создаём Data
                const data = Data.$new();
                data.setAccesstoken(tokens.access_token);
                data.setRefreshtoken(tokens.refresh_token);
                data.setUserInfo(userInfo);

                // Создаём AuthLoginResponseItem
                const responseItem = AuthLoginResponseItem.$new();
                responseItem.errorCode.value = 0;
                responseItem.errorMsg.value = 'success';
                responseItem.httpCode.value = 200;
                responseItem.setData(data);

                // Создаём RestResponse с заголовками
                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();
                const mockResponse = Response.success(responseItem, mockHeaders);
                const restResp = RestResponse.$new(mockResponse);

                // Вызываем оригинальный callback - parseToken продолжит работать!
                callback.success(responseItem, restResp);
                logger.debug(DEBUG.HOOK + 'asyncRefreshTokenStartUp: fake response sent with new tokens');

            } catch (e) {
                logger.error(ERROR.HOOK_FAILED + 'asyncRefreshTokenStartUp: ' + e.message);
                logger.error(e.stack);
                // Fallback to original
                this.asyncRefreshTokenStartUp(refreshToken, callback);
            }
        };

        // Перегрузка с RefreshTokenCallback (аналогично)
        TspManager.asyncRefreshTokenStartUp.overload(
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RefreshTokenCallback'
        ).implementation = function (refreshToken, callback) {
            logger.debug(DEBUG.HOOK + 'TspManager.asyncRefreshTokenStartUp (RefreshTokenCallback)');

            try {
                // Извлекаем uid и aid из refreshToken через общую функцию parseJWTToken
                const tokenUserInfo = parseJWTToken(refreshToken, logger);

                if (!tokenUserInfo) {
                    logger.warn(DEBUG.HOOK + 'Failed to parse token, skipping refresh');
                    return this.asyncRefreshTokenStartUp(refreshToken, callback);
                }

                const uid = tokenUserInfo.uid;
                const aid = tokenUserInfo.aid;

                logger.debug(DEBUG.HOOK + 'Token parsed: uid=' + uid + ', aid=' + aid);

                // Находим пользователя в JSON файлах по UID
                let userData = findUserByUID(uid, logger);

                if (!userData && defaultUserData) {
                    logger.warn(DEBUG.HOOK + 'User not found in JSON files, using default user data');
                    userData = JSON.parse(JSON.stringify(defaultUserData));
                    // Update uid to match token
                    userData.qr_uid = uid;
                }

                // Используем данные из токена если пользователь не найден в файлах
                if (!userData) {
                    logger.warn(DEBUG.HOOK + 'No user data available, using aid directly');
                    userData = {
                        qr_uid: uid,
                        account_id: aid, // aid already has correct format (local_user_xxx)
                        qr_mobile: '+79000000000',
                        qr_nick: 'User'
                    };
                }

                // Генерируем новые токены с теми же uid/aid
                const tokens = generateAuthTokens(uid, aid);

                // reuse same responseItem as above
                const userInfo = UserInfo.$new();
                userInfo.setUid(uid);
                userInfo.setMobilePhone(userData.qr_mobile || userData.number || '+79000000000');
                userInfo.setNickName(userData.qr_nick || userData.name || 'User');
                userInfo.setUserName(userData.qr_nick || userData.name || 'User');

                const data = Data.$new();
                data.setAccesstoken(tokens.access_token);
                data.setRefreshtoken(tokens.refresh_token);
                data.setUserInfo(userInfo);

                const responseItem = AuthLoginResponseItem.$new();
                responseItem.errorCode.value = 0;
                responseItem.errorMsg.value = 'success';
                responseItem.httpCode.value = 200;
                responseItem.setData(data);

                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();
                const mockResponse = Response.success(responseItem, mockHeaders);
                const restResp = RestResponse.$new(mockResponse);

                callback.success(responseItem, restResp);
            } catch (e) {
                logger.error(ERROR.HOOK_FAILED + 'asyncRefreshTokenStartUp RefreshTokenCallback: ' + e.message);
                this.asyncRefreshTokenStartUp(refreshToken, callback);
            }
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.asyncRefreshTokenStartUp');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'asyncRefreshTokenStartUp: ' + e.message);
        logger.error(e.stack);
    }
}

/**
 * Hook for TspManager.saveFacePrintTencent - saves face ID to user JSON file
 * Emulates server registration of face print for offline mode
 */
function hookSaveFacePrint() {
    try {
        TspManager.saveFacePrintTencent.overload(
            'java.lang.String',
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (facePrintId, vin, cookie, callback) {
            logger.debug(DEBUG.HOOK + 'TspManager.saveFacePrintTencent: ' + facePrintId);

            try {
                // Extract accountId from facePrintId (format: "local_user_001FACEID" -> "local_user_001")
                const accountId = facePrintId.substring(0, facePrintId.length - 6);
                logger.debug(DEBUG.HOOK + 'Extracted accountId: ' + accountId);

                // Load user data from JSON file
                let userData = loadUserConfig(accountId);

                if (!userData) {
                    logger.error(ERROR.SETTINGS_LOAD_FAILED + 'User not found for face registration: ' + accountId);

                    // Return error
                    const error = RestError.$new();
                    error.setMessage('User not found');
                    callback.failure(error);
                    return;
                }

                // Generate fake face ID (using timestamp as unique identifier)
                const fakeFaceId = Date.now();
                userData.face_id = fakeFaceId;

                // Save updated user data back to JSON file
                saveUserConfig(accountId, userData, logger);
                logger.info(INFO.FACE_ID_SAVED + accountId + ' with face_id=' + fakeFaceId);
                logger.debug(DEBUG.FACE_PRINT_REGISTERED + accountId);

                // Create mock BaseBean success response
                const BaseBean = Java.use('com.qinggan.tsp.models.common.BaseBean');
                const response = BaseBean.$new();
                response.statusCode.value = '0';
                response.statusMessage.value = 'success';

                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();
                const mockResponse = Response.success(response, mockHeaders);
                const restResp = RestResponse.$new(mockResponse);

                callback.success(response, restResp);
            } catch (e) {
                logger.error(ERROR.HOOK_FAILED + 'saveFacePrintTencent: ' + e.message);
                logger.error(e.stack);

                const error = RestError.$new();
                error.setMessage(e.message);
                callback.failure(error);
            }
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.saveFacePrintTencent');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'saveFacePrintTencent: ' + e.message);
        logger.error(e.stack);
    }
}

/**
 * Hook for TspManager.eigenvalueLoginWithTencentFaceId - returns user data from JSON file
 * Emulates server face authentication for offline mode
 */
function hookEigenvalueLoginWithTencentFaceId() {
    try {
        TspManager.eigenvalueLoginWithTencentFaceId.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (faceId, vin, callback) {
            logger.debug(DEBUG.HOOK + 'TspManager.eigenvalueLoginWithTencentFaceId: ' + faceId);

            try {
                // Extract accountId from faceId (format: "local_user_001FACEID" -> "local_user_001")
                const accountId = faceId.substring(0, faceId.length - 6);
                logger.debug(DEBUG.HOOK + 'Extracted accountId from faceId: ' + accountId);

                // Load user data from JSON file
                let userData = loadUserConfig(accountId);

                if (!userData) {
                    logger.error(ERROR.FACE_LOGIN_FAILED + 'User not found: ' + accountId);

                    const error = RestError.$new();
                    error.setMessage('User not found');
                    callback.failure(error);
                    return;
                }

                // Check if face ID is registered
                if (userData.face_id === -1 || userData.face_id === null || userData.face_id === undefined) {
                    logger.error(ERROR.FACE_LOGIN_FAILED + 'Face ID not registered for user: ' + accountId);

                    const error = RestError.$new();
                    error.setMessage('Face ID not registered');
                    callback.failure(error);
                    return;
                }

                logger.debug(DEBUG.FACE_LOGIN_SUCCESS + accountId);

                // Generate fresh JWT tokens for this user
                const uid = userData.qr_uid || 1001;
                const aid = userData.account_id || accountId;
                const tokens = generateAuthTokens(uid, aid);

                // Create TencentLoginResult with user data
                const result = TencentLoginResult.$new();
                result.statusCode.value = '0';
                result.statusMessage.value = 'success';

                const data = TencentDataBean.$new();
                data.accesstoken.value = tokens.access_token;
                data.refreshtoken.value = tokens.refresh_token;
                data.cookie.value = userData.qr_cookie || '';

                // Create UserInfo
                const userInfo = TencenUserInfoBean.$new();
                userInfo.uid.value = uid;
                userInfo.mobilePhone.value = userData.qr_mobile || userData.number || '+79000000000';
                userInfo.nickName.value = userData.qr_nick || userData.name || 'User';
                userInfo.userName.value = userData.qr_nick || userData.name || 'User';
                userInfo.avatar.value = userData.icon_path || userData.avatar_base64 || '';

                data.userInfo.value = userInfo;

                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();
                const mockResponse = Response.success(result, mockHeaders);
                const restResp = RestResponse.$new(mockResponse);

                callback.success(result, restResp);
            } catch (e) {
                logger.error(ERROR.HOOK_FAILED + 'eigenvalueLoginWithTencentFaceId: ' + e.message);
                logger.error(e.stack);

                const error = RestError.$new();
                error.setMessage(e.message);
                callback.failure(error);
            }
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.eigenvalueLoginWithTencentFaceId');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'eigenvalueLoginWithTencentFaceId: ' + e.message);
        logger.error(e.stack);
    }
}

// function traceAllTspManagerMethods() {
//     try {
//         const TspManager = Java.use('com.qinggan.tsp.TspManager');
//         const methods = TspManager.class.getDeclaredMethods();
//         let hookedCount = 0;

//         logger.debug('[TRACE] Начинаю трассировку всех методов TspManager...');

//         for (let i = 0; i < methods.length; i++) {
//             const m = methods[i];
//             const methodName = m.getName();

//             // Пропускаем системные и шумные методы
//             if (methodName.startsWith('$') || methodName === 'class' ||
//                 methodName === 'wait' || methodName === 'notify' ||
//                 methodName === 'hashCode' || methodName === 'equals' || methodName === 'toString') {
//                 continue;
//             }

//             try {
//                 const overloads = TspManager[methodName].overloads;
//                 for (let j = 0; j < overloads.length; j++) {
//                     overloads[j].implementation = function () {
//                         try {
//                             // БЕЗОПАСНОЕ преобразование аргументов в строку
//                             const args = [];
//                             for (let k = 0; k < arguments.length; k++) {
//                                 let argStr = 'null';
//                                 if (arguments[k] !== null && arguments[k] !== undefined) {
//                                     try {
//                                         argStr = arguments[k].toString();
//                                     } catch (e) {
//                                         // Если toString() падает, берем имя класса Frida
//                                         argStr = '[Object: ' + (arguments[k].$className || 'Unknown') + ']';
//                                     }
//                                 }
//                                 args.push(argStr);
//                             }
//                             logger.debug(`[TRACE] >>> ВЫЗОВ: ${methodName}(${args.join(', ')})`);
//                         } catch (logError) {
//                             logger.error(`[TRACE] Ошибка логирования в ${methodName}: ${logError.message}`);
//                         }

//                         // БЕЗОПАСНЫЙ вызов оригинального метода
//                         try {
//                             return overloads[j].apply(this, arguments);
//                         } catch (applyError) {
//                             logger.error(`[TRACE] Ошибка выполнения оригинала ${methodName}: ${applyError.message}`);
//                             throw applyError; // Пробрасываем ошибку дальше, чтобы приложение знало
//                         }
//                     };
//                     hookedCount++;
//                 }
//             } catch (e) {
//                 // Игнорируем методы, которые нельзя перехватить стандартным способом
//             }
//         }
//         logger.info(`[TRACE] Успешно перехвачено ${hookedCount} методов TspManager`);
//     } catch (e) {
//         logger.error(`[TRACE] Глобальная ошибка при трассировке TspManager: ${e.message}`);
//     }
// }

function init() {
    TspManager = Java.use('com.qinggan.tsp.TspManager');
    Response = Java.use('retrofit2.Response');
    RestResponse = Java.use('com.qinggan.tsp.restmiddle.RestResponse');
    RestError = Java.use('com.qinggan.tsp.restmiddle.RestError');
    TencentLoginResult = Java.use('com.qinggan.tsp.models.vcm.TencentLoginResult');
    TencentDataBean = Java.use('com.qinggan.tsp.models.vcm.TencentLoginResult$DataBean');
    TencenUserInfoBean = Java.use('com.qinggan.tsp.models.vcm.TencentLoginResult$DataBean$UserInfoBean');
    AuthLoginResponseItem = Java.use('com.qinggan.tsp.models.auth.AuthLoginResponseItem');
    UserInfo = Java.use('com.qinggan.tsp.models.auth.AuthLoginResponseItem$UserInfo');
    Data = Java.use('com.qinggan.tsp.models.auth.AuthLoginResponseItem$Data');
    BufferedReader = Java.use('java.io.BufferedReader');
    FileReader = Java.use('java.io.FileReader');

    //context = getAndroidContext(logger);
    // Initialize default user first
    initializeDefaultUser();
}

function main() {
    logger.info(INFO.STARTING);
    init();

    //traceAllTspManagerMethods();

    hookVerifyTencentPassword();

    hookFindBindUserList();
    hookTencentPasswordLoginEncrypt();
    hookSyncDevice();
    hookAddUserDeviceSettingPreference();
    hookAddUserSettingPreference();
    hookGetUserSettingPreference();
    hookGetNewUserSettingPreference();
    hookQueryAccountInfo();

    // // NEW: Hook asyncRefreshTokenStartUp to bypass server calls
    hookAsyncRefreshTokenStartUp();

    // // NEW: Face login hooks for offline mode
    hookSaveFacePrint();
    hookEigenvalueLoginWithTencentFaceId();

    logger.info(INFO.STARTED);
}

runAgent(main);
