import { Logger } from '../lib/logger.js';
import { DEBUG, INFO, ERROR } from './tsp-service-mod-log.js';
import {
    USER_CONFIG_DIR,
    USER_CONFIG_EXTENSION,
    saveUserConfig,
    loadUserConfig,
    initDefaultUser,
    createFakeJWT,
    generateAuthTokens,
} from '../lib/utils.js';

const logger = new Logger('tsp-service-mod');
let ActivityThread = null;
let TspManager = null;
let Response = null;
let RestResponse = null;
let RestError = null;
let defaultUserData = null;
let context = null;
let TencentLoginResult = null;
let TencentDataBean = null;
let TencenUserInfoBean = null;

const ACCOUNT_INFO_PATH = '/private/configs/token/accountInfo';

/**
 * Gets the account ID of the currently active user by reading /private/configs/token/accountInfo file directly
 * This approach works regardless of which process the script is injected into (Login or TSPService)
 * @returns {string|null} Account ID of current user or null if not found
 */
function getCurrentAccountId() {
    try {
        const BufferedReader = Java.use('java.io.BufferedReader');
        const FileReader = Java.use('java.io.FileReader');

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
            return 'local_' + accountId;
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
 * Creates a fake TencentLoginResult Java object from user data
 * This object mimics the real server response for QR login
 * @param {Object} userData - User data from default-user.json
 * @returns {Object} TencentLoginResult Java instance
 */
function createTencentLoginResult(userData) {
    try {
        const result = TencentLoginResult.$new();
        result.statusCode.value = '0';
        result.statusMessage.value = 'success';

        const data = TencentDataBean.$new();
        // Поля в Java классе называются без подчеркивания: accesstoken, refreshtoken
        data.accesstoken.value = userData.qr_token;
        data.refreshtoken.value = userData.qr_refresh_token;
        data.cookie.value = userData.qr_cookie;

        const userInfo = TencenUserInfoBean.$new();
        userInfo.uid.value = userData.qr_uid;
        userInfo.mobilePhone.value = userData.qr_mobile;
        userInfo.aid.value = userData.account_id;

        if (userData.qr_nick) {
            userInfo.nickName.value = userData.qr_nick;
            userInfo.userName.value = userData.qr_nick;
        }

        if (userData.avatar) {
            userInfo.avatar.value = userData.avatar;
        }

        userInfo.isQC.value = null;
        userInfo.userSeq.value = null;

        data.userInfo = userInfo;
        result.data = data;

        logger.debug(DEBUG.QR_RESULT_BUILT + 'uid=' + userData.qr_uid);
        return result;
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'createTencentLoginResult: ' + e.message);
        logger.error(e.stack);
        return null;
    }
}

/**
 * Creates new user data from template with unique ID
 * Used when password login creates a new user not in config files
 * @param {string} phoneNumber - Phone number for the new user
 * @param {Object} defaultUserData - Template user data (from default-user.json)
 * @param {Object} [customLogger] - Optional custom logger instance
 * @returns {Object} New user data object
 */
function createNewUserFromTemplate(phoneNumber, defaultUserData, customLogger = null) {
    try {
        // Generate unique UID (increment from existing users)
        const javaFile = Java.use('java.io.File');
        const dir = javaFile.$new(USER_CONFIG_DIR);
        let maxUid = 1001; // Start from default UID

        if (dir.exists()) {
            const files = dir.listFiles();
            for (let i = 0; i < files.length; i++) {
                const fileName = files[i].getName();
                const match = fileName.match(/^user_(\d+)\.json$/);
                if (match) {
                    const userId = parseInt(match[1], 10);
                    // Find max UID from existing users
                    const userData = loadUserConfig('' + userId, log);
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
function findUserByPhone(phoneNumber, customLogger = null) {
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

            // Extract user ID from filename (user_1.json -> 1)
            const userId = fileName.slice(0, -USER_CONFIG_EXTENSION.length);

            const userData = loadUserConfig(userId, log);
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
 * Lists all saved user configurations
 * @param {Object} [customLogger] - Optional custom logger instance
 * @returns {string[]} Array of user IDs
 */
function listUsers(customLogger = null) {
    try {
        const javaFile = Java.use('java.io.File');
        const dir = javaFile.$new(USER_CONFIG_DIR);

        if (!dir.exists()) {
            logger.debug(`Config directory not found: ${USER_CONFIG_DIR}`);
            return [];
        }

        const files = dir.listFiles();
        const userList = [];

        for (let i = 0; i < files.length; i++) {
            const file = files[i];
            const fileName = file.getName();

            // Check if file ends with .json and is not default-user.json
            if (fileName.endsWith(USER_CONFIG_EXTENSION) &&
                fileName !== 'default-user.json' &&
                !file.isDirectory()) {

                // Remove extension to get user ID
                const userId = fileName.slice(0, -USER_CONFIG_EXTENSION.length);
                userList.push(userId);
            }
        }

        logger.debug(`Found ${userList.length} users`);
        return userList;
    } catch (e) {
        logger.error(ERROR.USER_LIST_FAILED + e.message);
        logger.error('Stack trace: ' + e.stack);
        return [];
    }
}

/**
 * Hook for TspManager.getQRRandomCode - returns dummy QR code
 */
function hookGetQRRandomCode() {
    try {
        TspManager.getQRRandomCode.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (vin, pdsn, restCallback) {
            logger.debug(DEBUG.HOOK + 'TspManager.getQRRandomCode');
            try {
                const RandomQRCodeResp = Java.use('com.qinggan.tsp.models.vcm.RandomQRCodeResp');
                const response = RandomQRCodeResp.$new();
                response.setRandomCode('123456');

                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();
                const mockResponse = Response.success(response, mockHeaders);
                const restResp = RestResponse.$new(mockResponse);

                restCallback.success(response, restResp);

            } catch (e) {
                logger.error(ERROR.SETTINGS_LOAD_FAILED + 'getQRRandomCode: ' + e.message);
                logger.error('Stack trace: ' + e.stack);
                try {
                    const error = RestError.$new();
                    error.setMessage(e.message);
                    callback.failure(error);
                } catch (err) {
                    logger.error(ERROR.SETTINGS_LOAD_FAILED + 'getQRRandomCode failure fallback: ' + err.message);
                    logger.error('Stack trace: ' + e.stack);
                }
            }

        };

        logger.debug(DEBUG.HOOK + 'TspManager.getQRRandomCode installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'getQRRandomCode: ' + e.message);
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Hook for TspManager.getTencentLoginQrCode - returns dummy QR code
 */
function hookGetTencentLoginQrCode() {
    try {
        TspManager.getTencentLoginQrCode.overload(
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (vin, restCallback) {
            logger.debug(DEBUG.HOOK + 'TspManager.getTencentLoginQrCode');
            try {
                const TencentQRCodeResp = Java.use('com.qinggan.tsp.models.vcm.TencentQRCodeResp');
                const DataBean = Java.use('com.qinggan.tsp.models.vcm.TencentQRCodeResp$DataBean');

                const response = TencentQRCodeResp.$new();
                response.setStatusCode('0');
                response.setStatusMessage('success');

                const data = DataBean.$new();
                data.setQrText('voboost_qr_' + Date.now());
                data.setCookie('dummy_cookie_' + Date.now());
                data.setInterval(3);

                response.setData(data);

                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();
                const mockResponse = Response.success(response, mockHeaders);
                const restResp = RestResponse.$new(mockResponse);

                restCallback.success(response, restResp);

            } catch (e) {
                logger.error(ERROR.SETTINGS_LOAD_FAILED + 'getTencentLoginQrCode: ' + e.message);
                logger.error('Stack trace: ' + e.stack);
                try {
                    const error = RestError.$new();
                    error.setMessage(e.message);
                    callback.failure(error);
                } catch (err) {
                    logger.error(ERROR.SETTINGS_LOAD_FAILED + 'getTencentLoginQrCode failure fallback: ' + err.message);
                    logger.error('Stack trace: ' + e.stack);
                }
            }
        };

        logger.debug(DEBUG.HOOK + 'TspManager.getTencentLoginQrCode installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'getTencentLoginQrCode: ' + e.message);
        logger.error('Stack trace: ' + e.stack);
    }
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
            try {
                const restCallbackClass = Java.use('com.qinggan.tsp.restmiddle.RestCallback');
                let retainedCallback = Java.retain(Java.cast(restCallback, restCallbackClass))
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
                            const match = fileName.match(/^user_(\d+)\.json$/);
                            if (match) {
                                const userId = fileName.slice(0, -5); // Remove .json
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
                });

            } catch (e) {
                logger.error(ERROR.SETTINGS_LOAD_FAILED + 'findAllBindUserList: ' + e.message);
                logger.error('Stack trace: ' + e.stack);
                try {
                    const error = RestError.$new();
                    error.setMessage(e.message);
                    callback.failure(error);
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
                        account_id: 'local_001',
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
                let userId = null;

                if (accountId) {
                    userId = accountId.replace('local_', 'user_');
                } else {
                    userId = '1';
                }

                let userData = loadUserConfig(userId);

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

                saveUserConfig(userId, userData);
                logger.info(INFO.SETTINGS_SAVED + deviceId + ' for user=' + userId);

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
                let userId = null;

                if (accountId) {
                    userId = accountId.replace('local_', 'user_');
                } else {
                    userId = '1';
                }

                let userData = loadUserConfig(userId);

                if (!userData) {
                    userData = {};
                }

                if (!userData.settings) {
                    userData.settings = {};
                }

                // Content already contains JSON string from VehicleSettingBean
                // Save it directly to settings[type] for vehicleSettings type
                userData.settings[type] = JSON.parse(content);
                logger.debug(DEBUG.SETTINGS_LOADED + type + '=' + JSON.stringify(userData.settings[type]) + ' for user=' + userId);

                saveUserConfig(userId, userData);
                logger.info(INFO.SETTINGS_SAVED + deviceType + ':' + type + ' for user=' + userId);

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
                let userId = null;

                if (accountId) {
                    userId = accountId.replace('local_', 'user_');
                } else {
                    userId = '1';
                }

                let userData = loadUserConfig(userId);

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
                    logger.debug(DEBUG.SETTINGS_LOADED + type + '=' + contentString.substring(0, 100) + '...' + ' for user=' + userId);
                } else {
                    // Return empty object if no settings found
                    userSetting.setContent('{}');
                    logger.debug(DEBUG.SETTINGS_LOADED + type + ' (empty, returning {}) for user=' + userId);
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
                let userId = null;

                if (accountId) {
                    userId = accountId.replace('local_', 'user_');
                } else {
                    userId = '1';
                }

                let userData = loadUserConfig(userId);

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
                    logger.debug(DEBUG.SETTINGS_LOADED + type + '=' + contentString.substring(0, 100) + '...' + ' for user=' + userId);
                } else {
                    // Return empty object if no settings found
                    contentBean.setContent('{}');
                    logger.debug(DEBUG.SETTINGS_LOADED + type + ' (empty, returning {}) for user=' + userId);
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
                let userId = null;

                if (accountId) {
                    userId = accountId.replace('local_', 'user_');
                } else {
                    userId = '1';
                }

                let userData = loadUserConfig(userId);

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
                userAccount.setAccountId(accountId || userData.account_id || 'local_001');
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
 * Hook for TspManager.getScanQrCodeResult - emulates QR code scanning
 * Returns a fake TencentLoginResult with eternal JWT tokens instead of calling the server
 * This is the KEY hook that enables offline user creation
 */
function hookGetScanQrCodeResult() {
    try {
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

                logger.info(INFO.EMULATING_QR + defaultUserData.qr_nick);

                // Generate both tokens using unified function
                const uid = defaultUserData.qr_uid || 0;
                const aid = defaultUserData.account_id || 'unknown';
                const tokens = generateAuthTokens(uid, aid)
                defaultUserData.qr_token = tokens.access_token;
                defaultUserData.qr_refresh_token = tokens.refresh_token;

                // Build fake TencentLoginResult
                const tencentLoginResult = createTencentLoginResult(defaultUserData);
                if (!tencentLoginResult) {
                    logger.error(ERROR.HOOK_FAILED + 'Failed to create TencentLoginResult');
                    return;
                }

                // Create okhttp3.Headers using Builder (required by Response.success)
                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();

                // Create RestResponse wrapper from a mock Retrofit Response with non-null headers
                const mockResponse = Response.success(tencentLoginResult, mockHeaders);
                const restResponse = RestResponse.$new(mockResponse);

                // Use Java.cast to ensure correct type matching for onResponse
                callback.success(tencentLoginResult, restResponse);

                logger.info(INFO.EMULATING_QR + 'QR login emulated successfully — user will be created by app');
            } catch (e) {
                logger.error(ERROR.HOOK_FAILED + 'getScanQrCodeResult: ' + e.message);
                logger.error('Stack trace: ' + e.stack);

                // Fallback: try to invoke failure on the passed callback
                try {
                    const error = RestError.$new();
                    error.setMessage(e.message);
                    callback.failure(error);
                } catch (err) {
                    logger.error(ERROR.SETTINGS_LOAD_FAILED + 'getScanQrCodeResult failure fallback: ' + err.message);
                    logger.error('Stack trace: ' + e.stack);
                }
            }

            // Don't call original method - we handle it locally
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getScanQrCodeResult');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'TspManager.getScanQrCodeResult: ' + e.message);
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Hook for TspManager.asyncRefreshTokenStartUp - bypasses server call
 * Returns fake AuthLoginResponseItem with new JWT tokens instead of HTTP request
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
                // Получаем текущего пользователя из Room DB
                const UserDbManager = Java.use('com.qinggan.app.common.UserDbManager');
                const currentAccount = UserDbManager.getInstance(context).getCurrentAccount();

                if (!currentAccount) {
                    logger.warn(DEBUG.HOOK + 'No current account found, skipping refresh');
                    return this.asyncRefreshTokenStartUp(refreshToken, callback);
                }

                // Создаём фейковый AuthLoginResponseItem с новыми токенами
                const AuthLoginResponseItem = Java.use('com.qinggan.tsp.models.auth.AuthLoginResponseItem');
                const UserInfo = Java.use('com.qinggan.tsp.models.auth.AuthLoginResponseItem$UserInfo');
                const Data = Java.use('com.qinggan.tsp.models.auth.AuthLoginResponseItem$Data');

                // Генерируем новые токены
                const uid = currentAccount.getUserid();
                const aid = currentAccount.getAccountId();
                const tokens = generateAuthTokens(uid, aid);

                // Создаём UserInfo
                const userInfo = UserInfo.$new();
                userInfo.setUid(uid);
                userInfo.setMobilePhone(currentAccount.getNumber());
                userInfo.setNickName(currentAccount.getName());
                userInfo.setUserName(currentAccount.getName());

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
                logger.debug(DEBUG.HOOK + 'asyncRefreshTokenStartUp: fake response sent');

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
                const UserDbManager = Java.use('com.qinggan.app.common.UserDbManager');
                const currentAccount = UserDbManager.getInstance(context).getCurrentAccount();

                if (!currentAccount) {
                    return this.asyncRefreshTokenStartUp(refreshToken, callback);
                }

                // reuse same responseItem as above
                const AuthLoginResponseItem = Java.use('com.qinggan.tsp.models.auth.AuthLoginResponseItem');
                const UserInfo = Java.use('com.qinggan.tsp.models.auth.AuthLoginResponseItem$UserInfo');
                const Data = Java.use('com.qinggan.tsp.models.auth.AuthLoginResponseItem$Data');

                const uid = currentAccount.getUserid();
                const aid = currentAccount.getAccountId();
                const tokens = generateAuthTokens(uid, aid);

                const userInfo = UserInfo.$new();
                userInfo.setUid(uid);
                userInfo.setMobilePhone(currentAccount.getNumber());
                userInfo.setNickName(currentAccount.getName());
                userInfo.setUserName(currentAccount.getName());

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

function init() {
    ActivityThread = Java.use('android.app.ActivityThread');
    TspManager = Java.use('com.qinggan.tsp.TspManager');
    Response = Java.use('retrofit2.Response');
    RestResponse = Java.use('com.qinggan.tsp.restmiddle.RestResponse');
    RestError = Java.use('com.qinggan.tsp.restmiddle.RestError');

    TencentLoginResult = Java.use('com.qinggan.tsp.models.vcm.TencentLoginResult');
    TencentDataBean = Java.use('com.qinggan.tsp.models.vcm.TencentLoginResult$DataBean');
    TencenUserInfoBean = Java.use('com.qinggan.tsp.models.vcm.TencentLoginResult$DataBean$UserInfoBean');

    context = ActivityThread.currentApplication().getApplicationContext();
    logger.debug(DEBUG.INIT + 'TSPService init completed');
}

function main() {
    logger.info(INFO.STARTING);
    init();

    // Initialize default user first
    initializeDefaultUser();
    // QR-emuulation хуки не используются в текущей реализации (пользователи создаются через Broadcast Intent)
    //hookGetQRRandomCode();
    //hookGetTencentLoginQrCode();
    hookFindBindUserList();
    hookTencentPasswordLoginEncrypt();
    hookSyncDevice();
    hookAddUserDeviceSettingPreference();
    hookAddUserSettingPreference();
    hookGetUserSettingPreference();
    hookGetNewUserSettingPreference();
    hookQueryAccountInfo();

    // NEW: Hook asyncRefreshTokenStartUp to bypass server calls
    hookAsyncRefreshTokenStartUp();

    logger.info(INFO.STARTED);
}

runAgent(main);
