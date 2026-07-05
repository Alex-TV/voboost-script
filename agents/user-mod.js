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

// === Broadcast Intent commands ===
const BROADCAST_CREATE_USER = 'ru.voboost.CREATE_USER';
const BROADCAST_DELETE_USER = 'ru.voboost.DELETE_USER';
const BROADCAST_RESTORE_USERS = 'ru.voboost.RESTORE_USERS';
const BROADCAST_LIST_USERS = 'ru.voboost.LIST_USERS';

const logger = new Logger('user-mod');
let defaultUserData = null;
let broadcastReceiver = null;
// Cache for user settings: Map<userId, Map<deviceType+type, value>>
let userSettingsCache = new Map();
let ActivityThread = null;
let Response = null;
let RestResponse = null;
let TspManager = null;
let UserDbManager = null;
let LoginServiceInterfaceImpl = null;
let AccountInfoBean = null;
let RestError = null;
let AfterLoginUtil = null;
let LoginService = null;
let TencentLoginResult = null;
let TencentDataBean = null;
let TencenUserInfoBean = null;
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

    let instance = null;

    try {
        const AnonymousRestCallback = Java.registerClass({
            name: 'ru.voboost.AnonymousRestCallback',
            superClass: Java.use('com.qinggan.tsp.restmiddle.RestCallback'),
            methods: {
                success: {
                    returnType: 'void',
                    argumentTypes: ['java.lang.Object', 'com.qinggan.tsp.restmiddle.RestResponse'],
                    implementation: function (data, response) {
                        logger.debug(DEBUG.CALLBACK_SUCCESS);
                        successCb(data, response);
                    }
                },
                failure: {
                    returnType: 'void',
                    argumentTypes: ['java.lang.Object'],
                    implementation: function (error) {
                        logger.debug(DEBUG.CALLBACK_FAILURE + (error ? error.getMessage() : 'null'));
                        onFAILURE(error);
                    }
                },
            },
        });

        instance = AnonymousRestCallback.$new();

    } catch (e) {
        logger.error(ERROR.REST_CALL_BACK_CREATE + e.message);
        logger.error(e.stack);
        return null;
    }

    return instance;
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
 * @param {*} value - Setting value
 * @returns {Object} UserSettingResp instance
 */
function createUserSettingResp(type, value) {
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
    data.BaseUserSettingVoList.value = Java.use('java.util.ArrayList').$new();
    data.BaseUserSettingVoList.add(userSetting);

    // Set data field
    resp.data.value = data;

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
    bean.data.value = Java.use('java.util.ArrayList').$new();

    const contentBean = ContentBean.$new();
    contentBean.type.value = type;
    contentBean.deviceType.value = deviceType;
    contentBean.content.value = typeof value === 'string' ? value : JSON.stringify(value);
    contentBean.sid.value = 0;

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

    body.flag.value = '0';
    body.msg.value = 'ok';

    resp.header.value = header;
    resp.body.value = body;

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
        logger.error(e.stack);
    }

    logger.info(INFO.STARTED);
}

/**
 * Creates a fake RandomQRCodeResp object with dummy QR code
 * @param {string} dummyCode - Dummy QR code string
 * @returns {Object} RandomQRCodeResp instance
 */
function createRandomQRCodeResp(dummyCode) {
    try {
        const RandomQRCodeResp = Java.use('com.qinggan.tsp.models.vcm.RandomQRCodeResp');
        const response = RandomQRCodeResp.$new();
        response.setRandomCode(dummyCode);
        logger.debug(DEBUG.QR_CODE_GENERATED + dummyCode);
        return response;
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'createRandomQRCodeResp: ' + e.message);
        logger.error(e.stack);
        return null;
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

        const Header = { alg: 'HS256', typ: 'JWT' };

        const headerBytes = String.$new(JSON.stringify(Header)).getBytes('UTF-8');
        const headerB64Bytes = Base64.encode(headerBytes, 2); // 2 = NO_WRAP
        const headerB64 = String.$new(headerB64Bytes);

        const payloadBytes = String.$new(JSON.stringify(payloadObj)).getBytes('UTF-8');
        const payloadB64Bytes = Base64.encode(payloadBytes, 2); // 2 = NO_WRAP
        const payloadB64 = String.$new(payloadB64Bytes);

        const jwt = headerB64 + '.' + payloadB64 + '.' + 'fake_signature';
        logger.debug(DEBUG.QR_TOKEN_CREATED + payloadObj.uid);

        return jwt;
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'createFakeJWT: ' + e.message);
        logger.error(e.stack);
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
 * Creates a fake TencentLoginResult Java object from user data
 * This object mimics the real server response for QR login
 * @param {Object} accountInfoBean - User data from Account Info Bean
 * @returns {Object} TencentLoginResult Java instance
 */
function createTencentLoginResultFromAccountInfoBean(accountInfoBean) {
    try {
        // Генерируем новые JWT токены для этого пользователя
        const targetUid = accountInfoBean.getUserid();
        const targetAccountId = accountInfoBean.getAccountId();

        const uid = parseInt(targetUid.toString());
        const accountId = targetAccountId && targetAccountId.toString() ? targetAccountId.toString() : 'unknown';
        const tokens = generateAuthTokens(uid, accountId);

        // === ШАГ 2.1: Обновляем токены в AccountInfoBean (чтобы они не истекали в будущем) ===
        accountInfoBean.setAccessToken(tokens.access_token);
        accountInfoBean.setRefreshToken(tokens.refresh_token);

        const tencentLoginResult = TencentLoginResult.$new();
        tencentLoginResult.statusCode.value = '0';
        tencentLoginResult.statusMessage.value = 'success';

        const data = TencentDataBean.$new();
        data.accesstoken.value = tokens.access_token;
        data.refreshtoken.value = tokens.refresh_token;
        data.cookie.value = '';

        const userInfo = TencenUserInfoBean.$new();
        userInfo.uid.value = parseInt(uid.toString());
        userInfo.mobilePhone.value = accountInfoBean.getNumber();
        userInfo.aid.value = accountId;

        const name = accountInfoBean.getName();
        // nickName, userName, avatar это Object типы
        userInfo.nickName.value = name;
        userInfo.userName.value = name;
        userInfo.avatar.value = accountInfoBean.getIconPath();

        // isQC и userSeq могут быть null
        userInfo.isQC.value = null;
        userInfo.userSeq.value = null;

        data.userInfo.value = userInfo;
        tencentLoginResult.data.value = data;

        return tencentLoginResult;

    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'createTencentLoginResultFromAccountInfoBean: ' + e.message);
        logger.error(e.stack);

        return null;
    }
}

/**
 * Generates authentication JWT tokens (access_token, refresh_token) for AuthLoginResponseItem
 * These tokens must contain TokenUserInfo fields: uid, aid, lid, lty, did, dty, jti, rti, exp
 * @param {Object} userData - User data with qr_uid and account_id
 * @returns {Object} Object with access_token and refresh_token
 */
function generateAuthTokens(uid, aid) {
    try {
        // TokenUserInfo payload: uid, aid, lid, lty, did, dty, jti, rti, exp
        const farFuture = 9999999999;

        // Access token - shorter expiration for demo
        const accessTokenPayload = {
            exp: farFuture,
            uid: uid,
            aid: aid,
            lid: 'pateo',
            lty: 1,
            did: '0000000000000000',
            dty: 0,
            jti: 'jwt-' + Date.now(),
            rti: 'refresh-' + Date.now()
        };

        // Refresh token - eternal
        const refreshTokenPayload = {
            exp: farFuture,
            uid: uid,
            aid: aid,
            lid: 'pateo',
            lty: 1,
            did: '0000000000000000',
            dty: 0,
            jti: 'refresh-jwt-' + Date.now(),
            rti: 'refresh-' + Date.now()
        };

        return {
            access_token: createFakeJWT(accessTokenPayload),
            refresh_token: createFakeJWT(refreshTokenPayload)
        };
    } catch (e) {
        logger.error(ERROR.TOKEN_GENERATION_FAILED + 'generateAuthTokens: ' + e.message);
        logger.error(e.stack);
        return {
            access_token: '',
            refresh_token: ''
        };
    }
}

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
        logger.error(e.stack);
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
        const instance = UserDbManager.getInstance(context);
        const result = instance.getAccountByAccountId(accountId);
        const exists = result !== null && result !== undefined;
        logger.debug(exists ? DEBUG.ROOM_DB_USER_FOUND + accountId : DEBUG.ROOM_DB_USER_NOT_FOUND + accountId);
        return exists;
    } catch (e) {
        logger.error(ERROR.ROOM_DB_CHECK_FAILED + 'checkUserInRoomDb: ' + e.message);
        logger.error(e.stack);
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
        const instance = UserDbManager.getInstance(context);

        // Use delUserByAid method which exists in original code
        instance.delUserByAid(accountId);
        logger.debug(DEBUG.USER_DELETED_FROM_DB + accountId);
        return true;
    } catch (e) {
        logger.error(ERROR.ROOM_DB_CHECK_FAILED + 'deleteUserFromRoomDb: ' + e.message);
        logger.error(e.stack);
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
        const info = AccountInfoBean.$new();

        // Set common fields - use local_ prefix for non-server accounts
        const accountId = userData.account_id || ('local_' + userId.replace('user_', ''));

        info.setUserid(userData.qr_uid || 0);
        info.setAccountId(accountId);
        info.setGuest(false);
        info.setOwner(userData.is_owner || false);
        info.setName(userData.qr_nick || 'User');
        info.setNumber(userData.qr_mobile || '');
        info.setIconPath('');

        logger.debug(DEBUG.ACCOUNT_INFO_GENERATED + userId);
        return info;
    } catch (e) {
        logger.error(ERROR.ACCOUNT_INFO_FAILED + 'createAccountInfo: ' + e.message);
        logger.error(e.stack);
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
        logger.error(ERROR.LOGIN_TOKEN_FAILED + 'createLoginToken: ' + e.message);
        logger.error(e.stack);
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
        const instance = UserDbManager.getInstance(context);
        const currentAccount = instance.getCurrentAccount();
        if (currentAccount) {
            const accountId = currentAccount.getAccountId();
            logger.debug(DEBUG.CURRENT_ACCOUNT + accountId);
            return accountId;
        }
        logger.debug(DEBUG.CURRENT_ACCOUNT + 'No current account found in Room DB');
        return null;
    } catch (e) {
        logger.error(ERROR.ROOM_DB_CHECK_FAILED + 'getCurrentAccountId: ' + e.message);
        logger.error(e.stack);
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
        const refreshToken = loginToken.getRefreshToken() || '';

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
        logger.error(e.stack);
        return false;
    }
}

/**
 * Creates a fake AuthLoginResponseItem from default user data
 * This mimics the server response structure for our custom user
 */
function createFakeAuthLoginResponseItem(userData) {
    try {
        const AuthLoginResponseItem = Java.use('com.qinggan.tsp.models.auth.AuthLoginResponseItem');
        const UserInfo = Java.use('com.qinggan.tsp.models.auth.AuthLoginResponseItem$UserInfo');
        const Data = Java.use('com.qinggan.tsp.models.auth.AuthLoginResponseItem$Data');

        // Generate auth tokens with proper TokenUserInfo payload
        const uid = userData.qr_uid || 0;
        const aid = userData.account_id || 'unknown';
        const tokens = generateAuthTokens(uid, aid);

        if (!tokens.access_token || !tokens.refresh_token) {
            logger.error(ERROR.TOKEN_GENERATION_FAILED + 'generateAuthTokens returned empty tokens');
            return null;
        }

        // Create AuthLoginResponseItem
        const authItem = AuthLoginResponseItem.$new();

        authItem.errorCode.value = 0;
        authItem.errorMsg.value = 'success';
        authItem.httpCode.value = 200;

        // Create UserInfo from user data
        const userInfo = UserInfo.$new();
        userInfo.setUid(userData.qr_uid || 1001);
        userInfo.setMobilePhone(userData.qr_mobile || '+79000000000');
        userInfo.setNickName(userData.qr_nick || 'User');
        userInfo.setUserName(userData.qr_nick || 'User');
        userInfo.setAvatar('https://img.dsmp.voyah.com.cn/img/wechat-miniprogram/defaultUserLogo.png');

        // Create Data with generated tokens
        const data = Data.$new();
        data.setAccesstoken(tokens.access_token);
        data.setRefreshtoken(tokens.refresh_token);
        data.setUserInfo(userInfo);
        authItem.setData(data);
        logger.debug(DEBUG.ACCOUNT_INFO_GENERATED + 'AuthLoginResponseItem for ' + userData.account_id + ' created successfully');
        return authItem;
    } catch (e) {
        logger.error(ERROR.ACCOUNT_INFO_FAILED + 'createFakeAuthLoginResponseItem: ' + e.message);
        logger.error('Stack trace: ' + e.stack);
        return null;
    }
}

/**
 * Creates a new user from template or file using HIGH-LEVEL approach
 * This uses AfterLoginUtil.createOrUpdateLocalAccountLock() which triggers:
 * - Token validation via TokenParser
 * - User creation in Room DB
 * - Avatar download
 * - QGBus events (com.qinggan.account.login)
 * - UI updates (switch account)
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

        // Generate account_id if not present (use local_ prefix for managed users)
        if (!userData.account_id) {
            userData.account_id = 'local_' + userId.replace('user_', '');
        }

        userData.updated_at = new Date().toISOString();

        // Handle token - always ensure both tokens exist with proper TokenUserInfo payload
        if (token) {
            userData.qr_token = token;
            logger.debug(DEBUG.TOKEN_GENERATED + userId);
        }

        // Generate auth tokens with proper TokenUserInfo payload for HIGH-LEVEL flow
        if (!userData.qr_token || !userData.qr_refresh_token) {
            const uid = userData.qr_uid || 0;
            const aid = userData.account_id || 'unknown';
            const tokens = generateAuthTokens(uid, aid);
            userData.qr_token = tokens.access_token;
            userData.qr_refresh_token = tokens.refresh_token;
            logger.debug(DEBUG.TOKEN_GENERATED + userId);
        }

        // Save user config file
        saveUserConfig(userId, userData, logger);
        logger.info(INFO.USER_CREATED + userId);

        // Create AuthLoginResponseItem for HIGH-LEVEL flow
        const authLoginResponseItem = createFakeAuthLoginResponseItem(userData);
        if (!authLoginResponseItem) {
            logger.error(ERROR.ACCOUNT_INFO_FAILED + 'Failed to create AuthLoginResponseItem');
            return null;
        }

        // Call AfterLoginUtil.createOrUpdateLocalAccountLock() directly with HIGH-LEVEL object
        // Signature: (Context context, AuthLoginResponseItem authLoginResponseItem, boolean isCarOwner, boolean newCreate)
        try {
            // Try to get current account from Room DB to determine if this is owner
            let isCarOwner = userData.is_owner || false;

            try {
                const instance = UserDbManager.getInstance(context);
                const currentAccount = instance.getCurrentAccount();
                if (currentAccount) {
                    // If there's already an owner, new users are not owners
                    const currentAccountId = currentAccount.getAccountId();
                    if (currentAccountId && !currentAccountId.toString().startsWith('local_')) {
                        isCarOwner = false;
                    }
                }
            } catch (e) {
                logger.debug(DEBUG.ROOM_DB_CHECK_FAILED + 'Using default is_owner: ' + isCarOwner);
                logger.error(e.stack);
            }

            // Call createOrUpdateLocalAccountLock with HIGH-LEVEL AuthLoginResponseItem
            const accountInfo = AfterLoginUtil.createOrUpdateLocalAccountLock(
                context,                    // Context
                authLoginResponseItem,      // AuthLoginResponseItem (HIGH-LEVEL)
                isCarOwner,                 // isCarOwner
                true                        // newCreate (true for new user)
            );

            logger.info(INFO.DIRECT_ACCOUNT_CREATION + userId + ' via HIGH-LEVEL flow');

            // Call loginSuccess to trigger UI update and QGBus events
            if (accountInfo) {
                AfterLoginUtil.loginSuccess(context, accountInfo);
                logger.info(INFO.LOGIN_SUCCESS + userId);

                // Set global token so the app uses our custom user's tokens
                try {
                    TspManager.getInstance(context).setGlobalToken(authLoginResponseItem);
                    logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'global token set for user: ' + userId);
                } catch (e) {
                    logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'failed to set global token: ' + e.message);
                    logger.error('Stack trace: ' + e.stack);
                }
            } else {
                logger.debug(DEBUG.ACCOUNT_INFO_FAILED + 'AccountInfo is null, loginSuccess skipped');
            }
        } catch (e) {
            logger.error(ERROR.DIRECT_CALL_FAILED + 'AfterLoginUtil.createOrUpdateLocalAccountLock: ' + e.message);
            logger.error('Stack trace: ' + e.stack);

            // Fallback to LOW-LEVEL if HIGH-LEVEL fails
            logger.debug(ERROR.DIRECT_CALL_FAILED + 'Falling back to LOW-LEVEL user creation');
            const accountInfo = createAccountInfo(userId, userData);
            const loginToken = createLoginToken(userData);

            if (accountInfo && loginToken) {
                callCreateOrUpdateLocalAccountLock(accountInfo, loginToken, userId, context);
            }
        }

        return userId;
    } catch (e) {
        logger.error(ERROR.USER_CREATE_FAILED + e.message);
        logger.error('Stack trace: ' + e.stack);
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
        logger.error('Stack trace: ' + e.stack);
        return false;
    }
}

/**
 * Restores all users from JSON files in USER_CONFIG_DIR using HIGH-LEVEL approach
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

                // Generate auth tokens with proper TokenUserInfo payload for HIGH-LEVEL flow
                if (!userData.qr_token || !userData.qr_refresh_token) {
                    const uid = userData.qr_uid || 0;
                    const aid = userData.account_id || 'unknown';
                    const tokens = generateAuthTokens(uid, aid);
                    userData.qr_token = tokens.access_token;
                    userData.qr_refresh_token = tokens.refresh_token;
                }

                // Save user config
                saveUserConfig(userId, userData, logger);

                // Create AuthLoginResponseItem for HIGH-LEVEL flow
                const authLoginResponseItem = createFakeAuthLoginResponseItem(userData);
                if (!authLoginResponseItem) {
                    logger.error(ERROR.ACCOUNT_INFO_FAILED + 'Failed to create AuthLoginResponseItem for user: ' + userId);
                    continue;
                }

                // Call AfterLoginUtil.createOrUpdateLocalAccountLock() with HIGH-LEVEL object

                try {
                    AfterLoginUtil.createOrUpdateLocalAccountLock(
                        context,
                        authLoginResponseItem,
                        false,  // isCarOwner (false for restored users)
                        true    // newCreate
                    );
                    logger.info(INFO.DIRECT_ACCOUNT_CREATION + userId + ' via HIGH-LEVEL flow');
                } catch (e) {
                    logger.error(ERROR.DIRECT_CALL_FAILED + 'AfterLoginUtil.createOrUpdateLocalAccountLock: ' + e.message);
                    logger.error('Stack trace: ' + e.stack);

                    // Fallback to LOW-LEVEL if HIGH-LEVEL fails
                    const accountInfo = createAccountInfo(userId, userData);
                    const loginToken = createLoginToken(userData);

                    if (accountInfo && loginToken) {
                        callCreateOrUpdateLocalAccountLock(accountInfo, loginToken, userId, context);
                    }
                }

                restored.push(userId);
            }
        }

        logger.info(INFO.USERS_RESTORED + restored.length + ' users');
        return restored;
    } catch (e) {
        logger.error(ERROR.USER_RESTORE_FAILED + e.message);
        logger.error('Stack trace: ' + e.stack);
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
        logger.error('Stack trace: ' + e.stack);
        return [];
    }
}

/**
 * Registers Broadcast Receiver for user management commands
 * Listens for: CREATE_USER, DELETE_USER, RESTORE_USERS, LIST_USERS
 */
function registerBroadcastReceiver() {
    try {
        const IntentFilter = Java.use('android.content.IntentFilter');

        // Create custom BroadcastReceiver class using Java.registerClass
        const UserManagementReceiver = Java.registerClass({
            name: 'ru.voboost.UserManagementReceiver',
            superClass: Java.use('android.content.BroadcastReceiver'),
            methods: {
                onReceive: [{
                    returnType: 'void',
                    argumentTypes: ['android.content.Context', 'android.content.Intent'],
                    implementation: function (context, intent) {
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
                                // Not our command - pass to original receiver
                                return;
                            }
                        } catch (e) {
                            logger.error(ERROR.BROADCAST_PARSE_FAILED + e.message);
                            logger.error('Stack trace: ' + e.stack);
                        }
                    }
                }]
            }
        });

        // Register the receiver using LoginService.getInstance()
        const intentFilter = IntentFilter.$new();
        intentFilter.addAction(BROADCAST_CREATE_USER);
        intentFilter.addAction(BROADCAST_DELETE_USER);
        intentFilter.addAction(BROADCAST_RESTORE_USERS);
        intentFilter.addAction(BROADCAST_LIST_USERS);

        const receiverInstance = UserManagementReceiver.$new();

        // Get LoginService instance and register receiver
        const loginServiceInstance = LoginService.getInstance();
        if (loginServiceInstance) {
            loginServiceInstance.registerReceiver(receiverInstance, intentFilter);
            broadcastReceiver = receiverInstance;
            logger.info(INFO.BROADCAST_REGISTERED + BROADCAST_CREATE_USER);
        } else {
            logger.error(ERROR.CONTEXT_GET_FAILED + 'LoginService.getInstance() returned null');
        }
    } catch (e) {
        logger.error(ERROR.BROADCAST_REGISTER_FAILED + e.message);
        logger.error('Stack trace: ' + e.stack);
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
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Creates a fake TencentQRCodeResp Java object with dummy QR data
 * @param {string} dummyQrText - Dummy QR text code
 * @param {string} dummyCookie - Dummy cookie for QR scanning
 * @param {number} interval - Scan interval in seconds
 * @returns {Object} TencentQRCodeResp instance
 */
function createTencentQRCodeResp(dummyQrText, dummyCookie, interval) {
    try {
        const TencentQRCodeResp = Java.use('com.qinggan.tsp.models.vcm.TencentQRCodeResp');
        const DataBean = Java.use('com.qinggan.tsp.models.vcm.TencentQRCodeResp$DataBean');

        const response = TencentQRCodeResp.$new();
        response.setStatusCode('0');
        response.setStatusMessage('success');

        const data = DataBean.$new();
        data.setQrText(dummyQrText);
        data.setCookie(dummyCookie);
        data.setInterval(interval);

        response.setData(data);

        logger.debug(DEBUG.QR_CODE_GENERATED + 'TencentQRCodeResp created with qrText=' + dummyQrText);
        return response;
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'createTencentQRCodeResp: ' + e.message);
        logger.error('Stack trace: ' + e.stack);
        return null;
    }
}

/**
 * Hook for TspManager.getQRRandomCode(vin, pdsn)
 * Returns a dummy QR code response via callback instead of calling the server
 */
function hookGetQRRandomCode() {
    try {
        TspManager.getQRRandomCode.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (vin, pdsn, restCallback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getQRRandomCode');

            // Create fake RandomQRCodeResp with dummy QR code
            const dummyCode = '123456';
            const response = createRandomQRCodeResp(dummyCode);
            if (!response) {
                logger.error(ERROR.HOOK_FAILED + 'Failed to create RandomQRCodeResp');
                return;
            }

            const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
            const headersBuilder = HeadersBuilder.$new();
            const mockHeaders = headersBuilder.build();

            // Create RestResponse wrapper with non-null headers
            const mockResponse = Response.success(response, mockHeaders);
            const restResponse = RestResponse.$new(mockResponse);

            // Invoke success callback with fake response
            restCallback.success(response, restResponse);

            logger.info(INFO.QR_CODE_SCANNED + ' dummy code: ' + dummyCode);
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getQRRandomCode');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'TspManager.getQRRandomCode: ' + e.message);
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Hook for TspManager.getTencentLoginQrCode(vin, callback)
 * Returns a dummy Tencent QR code response instead of calling the server
 */
function hookGetTencentLoginQrCode() {
    try {
        TspManager.getTencentLoginQrCode.overload(
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (vin, restCallback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getTencentLoginQrCode');

            // Create fake TencentQRCodeResp with dummy QR data
            const dummyQrText = 'voboost_qr_' + Date.now();
            const dummyCookie = 'dummy_cookie_' + Date.now();
            const interval = 3; // 3 seconds scan interval

            const response = createTencentQRCodeResp(dummyQrText, dummyCookie, interval);
            if (!response) {
                logger.error(ERROR.HOOK_FAILED + 'Failed to create TencentQRCodeResp');
                return;
            }

            const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
            const headersBuilder = HeadersBuilder.$new();
            const mockHeaders = headersBuilder.build();

            // Create RestResponse wrapper with non-null headers
            const mockResponse = Response.success(response, mockHeaders);
            const restResponse = RestResponse.$new(mockResponse);

            // Invoke success callback with fake response
            restCallback.success(response, restResponse);

            logger.info(INFO.QR_CODE_GENERATED + 'Tencent QR code: ' + dummyQrText);
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getTencentLoginQrCode');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'TspManager.getTencentLoginQrCode: ' + e.message);
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Hook for TspManager.findH97BindUserList() and findAllBindUserList()
 * Returns all users from DB instead of calling the server
 */
function hookFindBindUserList() {
    try {
        // Hook findH97BindUserList
        TspManager.findH97BindUserList.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (deviceId, deviceType, restCallback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.findH97BindUserList');

            try {
                // Get all users from UserDbManager
                const userDbManager = UserDbManager.getInstance(context);
                const allUsers = userDbManager.getAllUsers();

                logger.debug(DEBUG.HOOK_INSTALLED + 'Got ' + allUsers.size() + ' users from DB for findH97BindUserList');

                // Create BindUserBean structure
                const BindUserBean = Java.use('com.qinggan.tsp.models.account.BindUserBean');
                const DataBean = Java.use('com.qinggan.tsp.models.account.BindUserBean$DataBean');
                const BindUserInfo = Java.use('com.qinggan.tsp.models.account.BindUserBean$BindUserInfo');

                const data = DataBean.$new();
                data.setCount(Java.cast(allUsers, 'java.util.List').size().toString());
                data.setCarOwner(false);

                const bindUserInfoList = Java.use('java.util.ArrayList').$new();

                // Convert each AccountInfoBean to BindUserInfo
                for (let i = 0; i < allUsers.size(); i++) {
                    const user = Java.cast(allUsers.get(i), Java.use('com.qinggan.app.login.AccountInfoBean'));
                    const bindInfo = BindUserInfo.$new();

                    bindInfo.setUserAccountId(user.getAccountId());
                    bindInfo.setUserName(user.getName() || '');
                    bindInfo.setMobilePhone(user.getNumber() || '');
                    bindInfo.setNickname(user.getNumber() || '');
                    bindInfo.setAvatar(user.getIconPath() || '');
                    bindInfo.setRelationShip(user.isOwner() ? 1 : 0);

                    bindUserInfoList.add(bindInfo);
                }

                data.setUserInfos(bindUserInfoList);

                // Create BindUserBean response
                const bindUserBean = BindUserBean.$new();
                bindUserBean.setStatusCode('0');
                bindUserBean.setStatusMessage('成功');
                bindUserBean.setData(data);

                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();
                const mockResponse = Response.success(bindUserBean, mockHeaders);
                const restResponse = RestResponse.$new(mockResponse);

                // Invoke success callback
                restCallback.success(bindUserBean, restResponse);

                logger.debug(DEBUG.USER_LIST_RETURNED + 'findH97BindUserList: ' + allUsers.size() + ' users');

            } catch (e) {
                logger.error(ERROR.HOOK_FAILED + 'findH97BindUserList: ' + e.message);
                logger.error('Stack trace: ' + e.stack);
                try {
                    const error = RestError.$new();
                    error.setMessage(e.message);
                    restCallback.failure(error);
                } catch (err) {
                    logger.error(ERROR.DIRECT_CALL_FAILED + 'findH97BindUserList failure fallback: ' + err.message);
                }
            }
        };

        // Hook findAllBindUserList
        TspManager.findAllBindUserList.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (deviceId, deviceType, restCallback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.findAllBindUserList');

            try {
                // Get all users from UserDbManager
                const userDbManager = UserDbManager.getInstance(context);
                const allUsers = userDbManager.getAllUsers();

                logger.debug(DEBUG.HOOK_INSTALLED + 'Got ' + allUsers.size() + ' users from DB for findAllBindUserList');

                // Create BindUserBean structure (same as findH97BindUserList)
                const BindUserBean = Java.use('com.qinggan.tsp.models.account.BindUserBean');
                const DataBean = Java.use('com.qinggan.tsp.models.account.BindUserBean$DataBean');
                const BindUserInfo = Java.use('com.qinggan.tsp.models.account.BindUserBean$BindUserInfo');

                const data = DataBean.$new();
                data.setCount(Java.cast(allUsers, 'java.util.List').size().toString());
                data.setCarOwner(false);

                const bindUserInfoList = Java.use('java.util.ArrayList').$new();

                // Convert each AccountInfoBean to BindUserInfo
                for (let i = 0; i < allUsers.size(); i++) {
                    const user = Java.cast(allUsers.get(i), Java.use('com.qinggan.app.login.AccountInfoBean'));
                    const bindInfo = BindUserInfo.$new();

                    bindInfo.setUserAccountId(user.getAccountId());
                    bindInfo.setUserName(user.getName() || '');
                    bindInfo.setMobilePhone(user.getNumber() || '');
                    bindInfo.setNickname(user.getNumber() || '');
                    bindInfo.setAvatar(user.getIconPath() || '');
                    bindInfo.setRelationShip(user.isOwner() ? 1 : 0);

                    bindUserInfoList.add(bindInfo);
                }

                data.setUserInfos(bindUserInfoList);

                // Create BindUserBean response
                const bindUserBean = BindUserBean.$new();
                bindUserBean.setStatusCode('0');
                bindUserBean.setStatusMessage('成功');
                bindUserBean.setData(data);

                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();
                const mockResponse = Response.success(bindUserBean, mockHeaders);
                const restResponse = RestResponse.$new(mockResponse);

                // Invoke success callback
                restCallback.success(bindUserBean, restResponse);

                logger.debug(DEBUG.USER_LIST_RETURNED + 'findAllBindUserList: ' + allUsers.size() + ' users');

            } catch (e) {
                logger.error(ERROR.HOOK_FAILED + 'findAllBindUserList: ' + e.message);
                logger.error('Stack trace: ' + e.stack);
                try {
                    const error = RestError.$new();
                    error.setMessage(e.message);
                    restCallback.failure(error);
                } catch (err) {
                    logger.error(ERROR.DIRECT_CALL_FAILED + 'findAllBindUserList failure fallback: ' + err.message);
                }
            }
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.findH97BindUserList and findAllBindUserList installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'find/findAllBindUserList: ' + e.message);
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Hook for LoginServiceInterfaceImpl.requestCheckPassword()
 * Always returns success for password '0000' (default offline password)
 */
function hookRequestCheckPassword() {
    try {
        const UICallbackUtils = Java.use('com.qinggan.app.login.UICallbackUtils');
        const RestCode = Java.use('com.qinggan.app.login.RestCode');

        // Override requestCheckPassword with password, loginId, ICommonResp callback
        LoginServiceInterfaceImpl.requestCheckPassword.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.app.login.ICommonResp'
        ).implementation = function (password, loginId, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'LoginServiceInterfaceImpl.requestCheckPassword');

            const DEFAULT_PASSWORD = '000000';

            if (password === DEFAULT_PASSWORD) {
                // Success for default password
                UICallbackUtils.callBack(callback, '0', '成功');
                logger.debug(DEBUG.BIND_REQUEST_RECEIVED + 'Password check passed (default password)');
            } else {
                // Fail for other passwords
                UICallbackUtils.callBack(callback, RestCode.FAILED.value, '密码错误');
                logger.debug(DEBUG.BIND_REQUEST_RECEIVED + 'Password check failed (not default password)');
            }
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'LoginServiceInterfaceImpl.requestCheckPassword installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'LoginServiceInterfaceImpl.requestCheckPassword: ' + e.message);
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Hook for TspManager.tencentPasswordLoginEncrypt() - intercepts password login flow
 * Returns result without calling server to avoid NullPointerException when ServiceManager is null
 * Also updates tokens in AccountInfoBean to prevent expiration issues
 */
function hookTencentPasswordLoginEncrypt() {
    TspManager.tencentPasswordLoginEncrypt.overload(
        'java.lang.String',
        'java.lang.String',
        'java.lang.String',
        'com.qinggan.tsp.restmiddle.RestCallback'
    ).implementation = function (vin, account, pwd, callback) {
        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.tencentPasswordLoginEncrypt');
        logger.info(INFO.TENNET_PASSWORD_LOGIN + 'account=' + account + ', vin=' + vin);

        try {
            // === ШАГ 1: Найти пользователя в Room DB по номеру телефона ===
            const dbInstance = UserDbManager.getInstance(context);
            const allUsers = dbInstance.getAllUsers();
            let targetAccountInfo = null;

            if (allUsers) {
                for (let i = 0; i < allUsers.size(); i++) {
                    const user = Java.cast(allUsers.get(i), Java.use('com.qinggan.app.login.AccountInfoBean'));
                    const userNumber = user.getNumber();
                    if (userNumber && userNumber.toString() === account) {
                        targetAccountInfo = user;
                        break;
                    }
                }
            }

            if (!targetAccountInfo) {
                const error = RestError.$new();
                error.setMessage('User not found: ' + account);
                callback.failure(error);
                return;
            }

            const tencentLoginResult = createTencentLoginResultFromAccountInfoBean(targetAccountInfo);
            // === ШАГ 3: Создать RestResponse и вызвать callback ===

            const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
            const headersBuilder = HeadersBuilder.$new();
            const mockHeaders = headersBuilder.build();

            const mockResponse = Response.success(tencentLoginResult, mockHeaders);
            const restResponse = RestResponse.$new(mockResponse);

            // Ensure we're on main thread for callback
            Java.perform(function () {
                callback.success(tencentLoginResult, restResponse);
            });

            logger.info(INFO.TENCENT_PASSWORD_LOGIN_SUCCESS + 'user=' + account + ', uid=' + targetAccountInfo.getUserid());

        } catch (e) {
            logger.error(ERROR.TENCENT_PASSWORD_LOGIN_FAILED + e.message);
            logger.error('Stack: ' + e.stack);

            if (callback) {
                const error = RestError.$new();
                error.setMessage(e.message);
                callback.failure(error);
            }
        }
    };

    logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.tencentPasswordLoginEncrypt installed');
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

                // Create callback and invoke success directly via onResponse (standard Retrofit method)
                const cb = createRestCallback(function (data, resp) {
                    logger.debug(DEBUG.QR_LOGIN_SUCCESS + 'uid=' + defaultUserData.qr_uid);
                });

                // Use Java.cast to ensure correct type matching for onResponse
                Java.cast(cb, Java.use('retrofit2.Callback')).onResponse(null, mockResponse);

                logger.info(INFO.EMULATING_QR + 'QR login emulated successfully — user will be created by app');
            } catch (e) {
                logger.error(ERROR.HOOK_FAILED + 'getScanQrCodeResult: ' + e.message);
                logger.error('Stack trace: ' + e.stack);

                // Fallback: try to invoke failure on the passed callback
                if (callback) {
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
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Hook for TspManager.getUserSettingPreference - intercepts getting settings from server
 * Returns cached settings from file via callback instead of calling the server
 */
function hookGetUserSettingPreference() {
    try {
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
                    logger.debug(DEBUG.SETTINGS_NO_CURRENT_USER + ', using default user');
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
                const userSettingResp = createUserSettingResp(type, resultValue);

                // Create okhttp3.Headers using Builder (required by Response.success)
                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();

                // Create RestResponse wrapper from a mock Retrofit Response with non-null headers
                const mockResponse = Response.success(userSettingResp, mockHeaders);
                const restResponse = RestResponse.$new(mockResponse);

                // Create callback and invoke success directly via onResponse (standard Retrofit method)
                const cb = createRestCallback(function (data, resp) {
                    logger.debug(DEBUG.CALLBACK_SUCCESS + ' UserSettingResp');
                });

                // Use Java.cast to ensure correct type matching for onResponse
                Java.cast(cb, Java.use('retrofit2.Callback')).onResponse(null, mockResponse);

                logger.debug(DEBUG.SETTINGS_LOADED + 'callback invoked for: ' + type);
            } catch (e) {
                logger.error(ERROR.SETTINGS_LOAD_FAILED + e.message);
                logger.error('Stack trace: ' + e.stack);

                // Fallback: try to invoke failure on the passed callback
                if (callback) {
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
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Hook for TspManager.getNewUserSettingPreference - intercepts getting new format settings from server
 * Returns cached settings from file via callback instead of calling the server
 */
function hookGetNewUserSettingPreference() {
    try {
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
                    logger.debug(DEBUG.SETTINGS_NO_CURRENT_USER + ', using default user');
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

                // Create okhttp3.Headers using Builder (required by Response.success)
                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();

                // Create RestResponse wrapper from a mock Retrofit Response with non-null headers
                const mockResponse = Response.success(tspNewDataBean, mockHeaders);
                const restResponse = RestResponse.$new(mockResponse);

                // Create callback and invoke success directly
                const cb = createRestCallback(function (data, resp) {
                    logger.debug(DEBUG.CALLBACK_SUCCESS + ' TspNewDataCenterBean');
                });

                // Use Java.cast to ensure correct type matching for onResponse
                Java.cast(cb, Java.use('retrofit2.Callback')).onResponse(null, mockResponse);

                logger.debug(DEBUG.NEW_SETTINGS_GET + 'callback invoked for: ' + type);
            } catch (e) {
                logger.error(ERROR.SETTINGS_LOAD_FAILED + e.message);
                logger.error('Stack trace: ' + e.stack);

                // Fallback: try to invoke failure on the passed callback
                if (callback) {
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
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Hook for syncDevice method - intercepts device synchronization to load settings from file
 * Caches settings and invokes callback with success response
 */
function hookSyncDevice() {
    try {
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
                    logger.debug(DEBUG.SETTINGS_NO_CURRENT_USER + ', using default user');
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

                // Create okhttp3.Headers using Builder (required by Response.success)
                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();

                // Create RestResponse wrapper with non-null headers
                const mockResponse = Response.success(syncResp, mockHeaders);
                const restResponse = RestResponse.$new(mockResponse);

                // Create callback and invoke success
                const cb = createRestCallback(function (data, resp) {
                    logger.debug(DEBUG.CALLBACK_SUCCESS + ' SyncDeviceResponse');
                });

                // Use Java.cast to ensure correct type matching for onResponse
                Java.cast(cb, Java.use('retrofit2.Callback')).onResponse(null, mockResponse);

                logger.debug(DEBUG.SETTINGS_LOADED + 'syncDevice callback invoked');
            } catch (e) {
                logger.error(ERROR.SERVER_REQUEST_FAILED + 'syncDevice: ' + e.message);
                logger.error('Stack trace: ' + e.stack);

                // Fallback: try to invoke failure on the passed callback
                if (callback) {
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
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Hook for TspManager.addUserDeviceSettingPreference - intercepts sending settings to server
 * Saves settings locally instead of calling the server
 */
function hookAddUserDeviceSettingPreference() {
    try {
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
                    logger.debug(DEBUG.SETTINGS_NO_CURRENT_USER + ', using default user');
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

                // Create okhttp3.Headers using Builder (required by Response.success)
                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();

                // Create RestResponse wrapper with non-null headers
                const mockResponse = Response.success(baseBean, mockHeaders);
                const restResponse = RestResponse.$new(mockResponse);

                // Create callback and invoke success directly via onResponse (standard Retrofit method)
                const cb = createRestCallback(function (data, resp) {
                    logger.debug(DEBUG.CALLBACK_SUCCESS + ' BaseBean (device setting)');
                });

                // Use Java.cast to ensure correct type matching for onResponse
                Java.cast(cb, Java.use('retrofit2.Callback')).onResponse(null, mockResponse);

                logger.debug(DEBUG.SETTINGS_SAVED + 'callback invoked for device: ' + deviceId);
            } catch (e) {
                logger.error(ERROR.SETTINGS_SAVE_FAILED + e.message);
                logger.error('Stack trace: ' + e.stack);

                // Fallback: try to invoke failure on the passed callback
                if (callback) {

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
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Hook for TspManager.addUserSettingPreference - intercepts sending settings to server
 * Saves settings locally instead of calling the server
 */
function hookAddUserSettingPreference() {
    try {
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
                    logger.debug(DEBUG.SETTINGS_NO_CURRENT_USER + ', using default user');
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

                // Create okhttp3.Headers using Builder (required by Response.success)
                const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
                const headersBuilder = HeadersBuilder.$new();
                const mockHeaders = headersBuilder.build();

                // Create RestResponse wrapper with non-null headers
                const mockResponse = Response.success(baseBean, mockHeaders);
                const restResponse = RestResponse.$new(mockResponse);

                // Create callback and invoke success directly via onResponse (standard Retrofit method)
                const cb = createRestCallback(function (data, resp) {
                    logger.debug(DEBUG.CALLBACK_SUCCESS + ' BaseBean (user setting)');
                });

                // Use Java.cast to ensure correct type matching for onResponse
                Java.cast(cb, Java.use('retrofit2.Callback')).onResponse(null, mockResponse);

                logger.debug(DEBUG.SETTINGS_SAVED + 'callback invoked for: ' + deviceType + ':' + type);
            } catch (e) {
                logger.error(ERROR.SETTINGS_SAVE_FAILED + e.message);
                logger.error('Stack trace: ' + e.stack);

                // Fallback: try to invoke failure on the passed callback
                if (callback) {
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
        logger.error('Stack trace: ' + e.stack);
    }
}

/**
 * Hook for TencentLoginAfterUtil.tencentQRLoginSuccess
 * Intercepts QR login flow and injects custom user data instead of calling the server
 *
 * This is the HIGH-LEVEL hook that preserves all app infrastructure:
 * - Switch account
 * - UI updates
 * - QGBus events
 * - Device binding request (if owner doesn't exist)
 */
function hookTencentQRLoginSuccess() {
    try {
        const TencentLoginAfterUtil = Java.use('com.qinggan.app.remote.utils.biz.TencentLoginAfterUtil');

        // tencentQRLoginSuccess(LoginService, TencentLoginResult.DataBean)
        TencentLoginAfterUtil.tencentQRLoginSuccess.overload(
            'com.qinggan.app.login.LoginService',
            'com.qinggan.tsp.models.vcm.TencentLoginResult$DataBean'
        ).implementation = function (loginService, tencentLoginResultData) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'TencentLoginAfterUtil.tencentQRLoginSuccess');

            try {
                if (!defaultUserData) {
                    logger.debug('defaultUserData not initialized, using original flow');
                    return this.tencentQRLoginSuccess(loginService, tencentLoginResultData);
                }

                // Check if we should inject custom user data (local_ accounts)
                const accountId = tencentLoginResultData.getUserInfo().getAid();
                const isManagedUser = accountId && accountId.toString().startsWith('local_');

                if (!isManagedUser) {
                    logger.debug('Account is not managed (not local_*), using original flow');
                    return this.tencentQRLoginSuccess(loginService, tencentLoginResultData);
                }

                // Inject custom user data
                logger.info('Injecting custom user data for account: ' + accountId);

                // Create fake AuthLoginResponseItem from defaultUserData
                const authLoginResponseItem = createFakeAuthLoginResponseItem(defaultUserData);
                if (!authLoginResponseItem) {
                    logger.error('Failed to create AuthLoginResponseItem');
                    return this.tencentQRLoginSuccess(loginService, tencentLoginResultData);
                }

                // Call original method with fake data - this triggers the full login flow
                const result = this.tencentQRLoginSuccess(loginService, authLoginResponseItem);

                if (result) {
                    logger.info('Custom user injected successfully via QR login flow');
                } else {
                    logger.debug('QR login returned false, but custom user may still be created');
                }

                return result;
            } catch (e) {
                logger.error('Error in tencentQRLoginSuccess hook: ' + e.message);
                logger.error('Stack trace: ' + e.stack);
                // Fallback to original
                return this.tencentQRLoginSuccess(loginService, tencentLoginResultData);
            }
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'TencentLoginAfterUtil.tencentQRLoginSuccess');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'TencentLoginAfterUtil.tencentQRLoginSuccess: ' + e.message);
        logger.error(e.stack);
    }
}

function init() {
    ActivityThread = Java.use('android.app.ActivityThread');
    Response = Java.use('retrofit2.Response');
    RestResponse = Java.use('com.qinggan.tsp.restmiddle.RestResponse');
    TspManager = Java.use('com.qinggan.tsp.TspManager');
    UserDbManager = Java.use('com.qinggan.app.common.UserDbManager');
    LoginServiceInterfaceImpl = Java.use('com.qinggan.app.remote.LoginServiceInterfaceImpl');
    AccountInfoBean = Java.use('com.qinggan.app.login.AccountInfoBean');
    RestError = Java.use('com.qinggan.tsp.restmiddle.RestError');
    AfterLoginUtil = Java.use('com.qinggan.app.remote.utils.biz.AfterLoginUtil');
    LoginService = Java.use('com.qinggan.app.login.LoginService');
    TencentLoginResult = Java.use('com.qinggan.tsp.models.vcm.TencentLoginResult');
    TencentDataBean = Java.use('com.qinggan.tsp.models.vcm.TencentLoginResult$DataBean');
    TencenUserInfoBean = Java.use('com.qinggan.tsp.models.vcm.TencentLoginResult$DataBean$UserInfoBean');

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
    // Hook QR code generation (no server required)
    hookGetQRRandomCode();
    // Hook Tencent QR code generation for login flow (no server required)
    hookGetTencentLoginQrCode();
    // Hook bind user list requests (findH97BindUserList and findAllBindUserList) - return users from DB instead of server
    hookFindBindUserList();
    // Hook Tencent password login encrypt - bypass server check for offline mode
    hookTencentPasswordLoginEncrypt();
    // Hook password check (use default password '0000' for offline mode)
    hookRequestCheckPassword();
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
    // Hook TencentLoginAfterUtil for intercepting QR login flow and injecting custom user data
    hookTencentQRLoginSuccess();
    // Register Broadcast Receiver for user management commands
    registerBroadcastReceiver();

    logger.info(INFO.STARTED);
}

runAgent(main);
