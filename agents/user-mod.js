import { Logger } from '../lib/logger.js';
import { INFO, DEBUG, ERROR } from './user-mod-log.js';

import {
    DEFAULT_USER_FILE,
    USER_CONFIG_DIR,
    USER_CONFIG_EXTENSION,
    runAgent,
    saveUserConfig,
    loadUserConfig,
    initDefaultUser,
    getAndroidContext,
    generateAuthTokens,
    parseJWTToken,
    scheduleOnMainThreadSafe,
} from '../lib/utils.js';

// === Broadcast Intent commands ===
const BROADCAST_CREATE_USER = 'ru.voboost.CREATE_USER';
const BROADCAST_DELETE_USER = 'ru.voboost.DELETE_USER';
const BROADCAST_RESTORE_USERS = 'ru.voboost.RESTORE_USERS';
const BROADCAST_LIST_USERS = 'ru.voboost.LIST_USERS';
const ACCOUNT_INFO_PATH = '/private/configs/token/accountInfo';
const DEFAULT_PASSWORD = '000000';
const DEFAULT_AVATAR = 'https://img.dsmp.voyah.com.cn/img/wechat-miniprogram/defaultUserLogo.png';

const logger = new Logger('user-mod');
let defaultUserData = null;
let broadcastReceiver = null;
// Cache for user settings: Map<userId, Map<deviceType+type, value>>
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
let BufferedReader = null;
let FileReader = null;
let context = null;

/**
 * Checks if access token is expired using TokenParser
 * @param {string} accessToken - JWT access token
 * @param {Object} [customLogger] - Optional custom logger instance
 * @returns {boolean} True if token is expired or invalid, false if still valid
 */
function isAccessTokenExpired(accessToken) {
    try {
        if (!accessToken || accessToken.length === 0) {
            logger.debug(DEBUG.TOKEN_EMPTY);
            return true;
        }

        const tokenInfo = parseJWTToken(accessToken, log);

        if (!tokenInfo) {
            logger.debug(DEBUG.TOKEN_PARSE_FAILED + 'cannot parse token');
            return true;
        }

        // Get expired time from JWT payload (exp field is in seconds)
        const expTime = tokenInfo.exp * 1000; // Convert to milliseconds
        const currentTime = Java.use('java.lang.System').currentTimeMillis();

        // Token is expired if it will expire within 5 minutes (300000 ms)
        const buffer = 300000;
        const isExpired = (expTime - currentTime) < buffer;

        logger.debug(DEBUG.TOKEN_EXPIRY_CHECK + 'exp=' + expTime +
            ', now=' + currentTime + ', expired=' + isExpired);

        return isExpired;
    } catch (e) {
        logger.warn(ERROR.TOKEN_EXPIRY_CHECK_FAILED + e.message);
        return true; // Assume expired on error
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
            logger.error(ERROR.DEFAULT_USER_LOAD_FAILED + DEFAULT_USER_FILE);
        }
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + e.message);
        logger.error(e.stack);
    }

    logger.info(INFO.STARTED);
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
                // Match patterns like "local_user_001.json", "local_user_042.json"
                const match = fileName.match(/^local_user_(\d+)\.json$/);
                if (match) {
                    const num = parseInt(match[1], 10);
                    if (num > maxNum) maxNum = num;
                }
            }
        }

        const nextNum = maxNum + 1;
        const userId = 'local_user_' + String(nextNum).padStart(3, '0');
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
 * @returns {boolean} True if user exists in DB
 */
function checkUserInRoomDb(accountId) {
    try {
        const userDbManager = UserDbManager.getInstance(context);
        const result = userDbManager.getAccountByAccountId(accountId);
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
 * @returns {boolean} True if successful
 */
function deleteUserFromRoomDb(accountId) {
    try {
        const userDbManager = UserDbManager.getInstance(context);
        // Use delUserByAid method which exists in original code
        userDbManager.delUserByAid(accountId);
        logger.debug(INFO.USER_DELETED_FROM_DB + accountId);
        return true;
    } catch (e) {
        logger.error(ERROR.ROOM_DB_CHECK_FAILED + 'deleteUserFromRoomDb: ' + e.message);
        logger.error(e.stack);
        return false;
    }
}

/**
 * Creates accountInfo Java object for a user
 * @param {string} userId - User ID (format: local_user_xxx)
 * @param {Object} userData - User data from file
 * @returns {Object|null} accountInfo Java instance or null
 */
function createAccountInfo(userId, userData) {
    try {
        const info = AccountInfoBean.$new();

        // accountId equals userId for local users (local_user_xxx format)
        info.setUserid(userData.user_id || 0);
        info.setAccountId(userData.account_id || userId);
        info.setGuest(false);
        info.setOwner(userData.is_owner || false);
        info.setName(userData.name || 'User');
        info.setNumber(userData.number || '');
        info.setIconPath(userData.icon_path || DEFAULT_AVATAR);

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
        token.setToken(userData.access_token || '');
        token.setRefreshToken(userData.refresh_token || '');
        token.setErrorStr('');

        // Устанавливаем "вечное" время жизни токена (далеко в будущее)
        // expiredTime — это long (миллисекунды с эпохи)
        const farFuture = 9999999999999; // ~2286 год
        token.setExpiredTime(farFuture);

        logger.debug(DEBUG.LOGIN_TOKEN_GENERATED + 'uid=' + (userData.user_id || 'unknown'));
        return token;
    } catch (e) {
        logger.error(ERROR.LOGIN_TOKEN_FAILED + 'createLoginToken: ' + e.message);
        logger.error(e.stack);
        return null;
    }
}

/**
 * Gets the account ID of the currently active user from Room DB
 * @returns {string|null} Account ID of current user or null if not found
 */
function getCurrentAccountId() {
    try {
        const userDbManager = UserDbManager.getInstance(context);
        const currentAccount = userDbManager.getCurrentAccount();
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
 * @returns {boolean} True if successful
 */
function createOrUpdateLocalAccountLock(accountInfo, loginToken, userId) {
    try {
        const userDbManager = UserDbManager.getInstance(context);

        // Extract fields from accountInfo
        const accountId = accountInfo.getAccountId();
        const uid = accountInfo.getUserid();
        const mobilePhone = accountInfo.getNumber();
        const nickName = accountInfo.getName();
        const avatar = accountInfo.getIconPath() || DEFAULT_AVATAR;
        const isOwner = accountInfo.isOwner();

        // Use accessToken from loginToken or accountInfo
        const accessToken = loginToken.getAccessToken() || '';
        const refreshToken = loginToken.getRefreshToken() || '';

        // Create user in Room DB
        userDbManager.createUser(
            String(uid),          // userid
            -1,                   // faceid (no face data)
            0,                    // soundid (no voice data)
            accessToken,          // accessToken
            refreshToken,         // refreshToken
            accountId,            // accountId (aid)
            nickName,             // userName (name)
            mobilePhone,          // phone (number)
            avatar,               // iconPath (avatar)
            isOwner               // isOwner
        );

        logger.debug(INFO.DIRECT_ACCOUNT_CREATION + userId);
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
        const uid = userData.user_id || 0;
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
        userInfo.setUid(userData.user_id || 1001);
        userInfo.setMobilePhone(userData.number || '+79000000000');
        userInfo.setNickName(userData.name || 'User');
        userInfo.setUserName(userData.name || 'User');
        userInfo.setAvatar(DEFAULT_AVATAR);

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
            if (content.endsWith('\n')) {
                content = content.slice(0, -1);
            }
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

        // Generate account_id if not present (equals userId for local users)
        if (!userData.account_id) {
            userData.account_id = userId;
        }

        userData.updated_at = new Date().toISOString();

        // Handle token - always ensure both tokens exist with proper TokenUserInfo payload
        if (token) {
            userData.access_token = token;
            logger.debug(DEBUG.TOKEN_GENERATED + userId);
        }

        // Generate auth tokens with proper TokenUserInfo payload for HIGH-LEVEL flow
        if (!userData.access_token || !userData.refresh_token) {
            const uid = userData.user_id || 0;
            const aid = userData.account_id || 'unknown';
            const tokens = generateAuthTokens(uid, aid);
            userData.access_token = tokens.access_token;
            userData.refresh_token = tokens.refresh_token;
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
                const userDbManager = UserDbManager.getInstance(context);
                const currentAccount = userDbManager.getCurrentAccount();
                if (currentAccount) {
                    // If there's already an owner, new users are not owners
                    const currentAccountId = currentAccount.getAccountId();
                    if (currentAccountId && !currentAccountId.toString().startsWith('local_')) {
                        isCarOwner = false;
                    }
                }
            } catch (e) {
                logger.debug(ERROR.ROOM_DB_CHECK_FAILED + 'Using default is_owner: ' + isCarOwner);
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
                logger.debug(ERROR.ACCOUNT_INFO_FAILED + 'AccountInfo is null, loginSuccess skipped');
            }
        } catch (e) {
            logger.error(ERROR.DIRECT_CALL_FAILED + 'AfterLoginUtil.createOrUpdateLocalAccountLock: ' + e.message);
            logger.error('Stack trace: ' + e.stack);

            // Fallback to LOW-LEVEL if HIGH-LEVEL fails
            logger.debug(ERROR.DIRECT_CALL_FAILED + 'Falling back to LOW-LEVEL user creation');
            const accountInfo = createAccountInfo(userId, userData);
            const loginToken = createLoginToken(userData);

            if (accountInfo && loginToken) {
                createOrUpdateLocalAccountLock(accountInfo, loginToken, userId);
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
        // Get account_id - equals userId for local users
        const accountId = userId;
        // Delete from Room DB first
        deleteUserFromRoomDb(accountId);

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
 * Checks Room DB to avoid duplicates, updates expired tokens for existing users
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
            // Match pattern: local_user_001.json
            const match = fileName.match(/^local_user_(\d+)\.json$/);

            if (match && !file.isDirectory()) {
                const userId = fileName.slice(0, -5); // Remove .json (equals accountId for local users)
                const accountId = userId;

                // Load user data from file first (needed for token check)
                let userData = loadUserConfig(userId, logger);
                if (!userData) {
                    logger.error(ERROR.USER_FILE_LOAD_FAILED + userId);
                    continue;
                }

                // Check Room DB for existing user
                const existsInDb = checkUserInRoomDb(accountId);

                // Check if tokens need refresh (missing or expired)
                const tokensNeedRefresh = !userData.access_token ||
                    !userData.refresh_token ||
                    isAccessTokenExpired(userData.access_token);

                if (existsInDb) {
                    if (tokensNeedRefresh) {
                        logger.info(INFO.USER_TOKEN_REFRESHED + userId);

                        // Generate fresh tokens
                        const uid = userData.user_id || 0;
                        const aid = userData.account_id || 'unknown';
                        const tokens = generateAuthTokens(uid, aid);
                        userData.access_token = tokens.access_token;
                        userData.refresh_token = tokens.refresh_token;

                        // Save updated tokens to JSON file
                        saveUserConfig(userId, userData, logger);

                        // Update user in Room DB with new tokens
                        try {
                            const accountInfoBean = createAccountInfo(userId, userData);

                            if (accountInfoBean) {
                                UserDbManager.getInstance(context).modifyUserInfoWithRefreshTime(accountInfoBean);
                                logger.info(INFO.USER_UPDATED_IN_DB + userId);
                            } else {
                                logger.warn(DEBUG.ACCOUNT_INFO_GENERATED + 'Failed to create AccountInfoBean for: ' + userId);
                            }
                        } catch (e) {
                            logger.error(ERROR.ROOM_DB_UPDATE_FAILED + 'modifyUserInfoWithRefreshTime: ' + e.message);
                            logger.error('Stack trace: ' + e.stack);
                        }
                    } else {
                        logger.debug(DEBUG.RESTORE_USER_SKIPPING + userId);
                    }
                    continue;
                }

                // User not in DB - create new
                logger.debug(DEBUG.RESTORE_USER_CREATING + userId);

                // Update timestamps and generate tokens if needed
                userData.updated_at = new Date().toISOString();

                if (tokensNeedRefresh) {
                    const uid = userData.user_id || 0;
                    const aid = userData.account_id || 'unknown';
                    const tokens = generateAuthTokens(uid, aid);
                    userData.access_token = tokens.access_token;
                    userData.refresh_token = tokens.refresh_token;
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
                        createOrUpdateLocalAccountLock(accountInfo, loginToken, userId);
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
 * Gets AuthLoginFileMessage from /private/configs/token/loginToken
 * @returns {Object|null} AuthLoginFileMessage or null if not found
 */
function getAuthLoginFileMessage() {
    try {
        return LoginTokenSaveUtil.getAuthLoginFileMessage();
    } catch (e) {
        logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'getAuthLoginFileMessage failed: ' + e.message);
        return null;
    }
}

/**
 * Saves auth login data to /private/configs/token/loginToken
 * Format: accessToken%refreshToken%currentTime%isGuest
 * @param {Object} authLoginResponseItem - AuthLoginResponseItem with token data
 * @param {boolean} isGuest - Is guest user
 */
function saveAuthLoginData(authLoginResponseItem, isGuest) {
    try {
        const AccountInfoBean = Java.use('com.qinggan.account.AccountInfoBean');

        const sb = Java.use('java.lang.StringBuilder').$new();
        sb.append(authLoginResponseItem.getData().getAccesstoken());
        sb.append(AccountInfoBean.SPLITTAG.value);
        sb.append(authLoginResponseItem.getData().getRefreshtoken());
        sb.append(AccountInfoBean.SPLITTAG.value);
        sb.append(System.currentTimeMillis());
        sb.append(AccountInfoBean.SPLITTAG.value);
        sb.append(isGuest ? '0' : '1');

        LoginTokenSaveUtil.saveLoginToken(sb.toString());
        logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'saveAuthLoginData saved: accessToken=' +
            authLoginResponseItem.getData().getAccesstoken().substring(0, 20) + '...');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'saveAuthLoginData failed: ' + e.message);
        logger.error(e.stack);
    }
}

/**
 * Updates Room DB with new auth data
 * @param {Object} authLoginResponseItem - New AuthLoginResponseItem with updated tokens
 */
function updateAuthDataInDB(authLoginResponseItem) {
    try {
        // Check if user is logged in
        const AccountUserManager = Java.use('com.qinggan.account.AccountUserManager');
        const isLogin = AccountUserManager.isLogined();

        if (isLogin) {
            // Save login data to /private/configs/token/loginToken
            saveAuthLoginData(authLoginResponseItem, false);

            // Update global token in TspManager
            try {
                TspManager.getInstance(context).setGlobalToken(authLoginResponseItem);
                logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'global token updated');
            } catch (e) {
                logger.warn(DEBUG.REFRESH_TOKEN_UTILS + 'setGlobalToken failed: ' + e.message);
            }

            // Update current account in Room DB
            const currentAccount = UserDbManager.getInstance(context).getCurrentAccount();

            if (currentAccount) {
                // Update account info with new tokens
                currentAccount.setAccessToken(authLoginResponseItem.getData().getAccesstoken());
                currentAccount.setRefreshToken(authLoginResponseItem.getData().getRefreshtoken());

                UserDbManager.getInstance(context).modifyUserInfo(currentAccount);
                logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'Room DB account updated');
            }
        } else {
            logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'updateAuthDataInDB: not logged in, skipping DB update');
        }
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'updateAuthDataInDB failed: ' + e.message);
        logger.error(e.stack);
    }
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
 * @returns {Object} New user data object
 */
function createNewUserData(phoneNumber) {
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
                    const userData = loadUserConfig('' + userId, log);
                    if (userData && userData.user_id) {
                        maxUid = Math.max(maxUid, userData.user_id);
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
            cookie: 'local_password_login_cookie_' + Date.now(),
            name: 'Password User',
            number: phoneNumber,
            icon_path: DEFAULT_AVATAR,
            is_owner: false,
            settings: {
                driving_mode: 1,
                seat_position: {},
                device_settings: {}
            },
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
        };

        logger.info(INFO.USER_CONFIG_SAVED + 'Created new user from template, uid=' + maxUid);
        return newUser;
    } catch (e) {
        logger.error(ERROR.USER_LIST_FAILED + `createNewUserData(${phoneNumber}): ${e.message}`);
        logger.error('Stack trace: ' + e.stack);
        // Fallback: return minimal user data
        return {
            user_id: 1001,
            number: phoneNumber,
            name: 'Password User',
            account_id: 'local_password_user',
            access_token: '',
            refresh_token: '',
            cookie: ''
        };
    }
}

/**
 * Finds user data by phone number in JSON config files
 * Searches all user files for matching phone number
 * @param {string} phoneNumber - Phone number to search for (e.g., "+79000000000")
 * @returns {Object|null} User data object if found, null otherwise
 */
function findUserByPhone(phoneNumber) {
    try {
        const userDbManager = UserDbManager.getInstance(context);
        const accounts = userDbManager.getAllUsers();
        for (let i = 0; i < accounts.length; i++) {
            const account = Java.cast(accounts[i], AccountInfoBean);
            if (phoneNumber === account.getNumber()) {
                return {
                    user_id: account.getUserid(),
                    account_id: account.getAccountId(),
                    is_owner: account.isOwner(),
                    name: account.getName(),
                    number: account.getNumber(),
                    icon_path: account.getIconPath(),
                    access_token: account.getAccessToken(),
                    refresh_token: account.getRefreshToken()
                };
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
function findUserByUID(uid) {
    try {
        const userDbManager = UserDbManager.getInstance(context);
        const accounts = userDbManager.getAllUsers();
        for (let i = 0; i < accounts.length; i++) {
            const account = Java.cast(accounts[i], AccountInfoBean);
            if (uid === account.getUserid()) {
                return {
                    user_id: account.getUserid(),
                    account_id: account.getAccountId(),
                    is_owner: account.isOwner(),
                    name: account.getName(),
                    number: account.getNumber(),
                    icon_path: account.getIconPath(),
                    access_token: account.getAccessToken(),
                    refresh_token: account.getRefreshToken()
                };
            }
        }

        logger.debug(`User not found for UID: ${uid}`);
        return null;
    } catch (e) {
        logger.error(ERROR.USER_LIST_FAILED + `findUserByUID(${uid}): ${e.message}`);
        logger.error('Stack trace: ' + e.stack);
        return null;
    }
}

/**
 * Hooks RefreshTokenUtils methods to properly handle token refresh in offline mode:
 * - setTspConnect(true): forces TSP connection true (bypasses server check)
 * - autoLogin(): checks if tokens expired, generates fresh tokens if needed
 * - refreshToken(): checks if tokens expired, generates fresh tokens if needed
 */
function hookAutoLogin() {
    try {
        // Hook autoLogin() - checks token expiration and generates fresh tokens if needed
        RefreshTokenUtils.autoLogin.overload().implementation = function () {
            logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'autoLogin called');

            try {
                // Get current auth login data from /private/configs/token/loginToken
                const authLoginFileMessage = getAuthLoginFileMessage();

                if (!authLoginFileMessage || !authLoginFileMessage.getAuthLoginResponseItem()) {
                    logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'autoLogin: no saved token data, skipping');
                    return;
                }

                const authLoginResponseItem = authLoginFileMessage.getAuthLoginResponseItem();
                const accessToken = authLoginResponseItem.getData().getAccesstoken();

                // Check if token is expired
                if (isAccessTokenExpired(accessToken)) {
                    logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'autoLogin: access token expired, generating fresh tokens');

                    // Extract user data from current account in Room DB
                    const UserDbManager = Java.use('com.qinggan.app.common.UserDbManager');
                    const currentAccount = UserDbManager.getInstance(context).getCurrentAccount();

                    if (!currentAccount) {
                        logger.warn(DEBUG.REFRESH_TOKEN_UTILS + 'autoLogin: no current account found, cannot generate fresh tokens');
                        return;
                    }

                    // Generate new user data object
                    const userData = {
                        user_id: currentAccount.getUserid(),
                        number: currentAccount.getNumber(),
                        name: currentAccount.getName(),
                        account_id: currentAccount.getAccountId()
                    };

                    // Generate fresh AuthLoginResponseItem with new tokens
                    const freshAuthItem = createFakeAuthLoginResponseItem(userData);

                    if (!freshAuthItem) {
                        logger.error(ERROR.HOOK_FAILED + 'autoLogin: failed to generate fresh auth item');
                        return;
                    }

                    // Update DB and save tokens
                    updateAuthDataInDB(context, freshAuthItem);

                    logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'autoLogin: tokens refreshed successfully');
                } else {
                    logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'autoLogin: access token still valid, skipping refresh');
                }

            } catch (e) {
                logger.error(ERROR.HOOK_FAILED + 'autoLogin failed: ' + e.message);
                logger.error(e.stack);
            }
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'AutoLogin hooks');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'AutoLogin: ' + e.message);
        logger.error(e.stack);
    }
}

/**
 * Hooks RefreshTokenUtils methods to properly handle token refresh in offline mode:
 * - setTspConnect(true): forces TSP connection true (bypasses server check)
 * - autoLogin(): checks if tokens expired, generates fresh tokens if needed
 * - refreshToken(): checks if tokens expired, generates fresh tokens if needed
 */
function hookRefreshToken() {
    try {
        // Hook refreshToken() - checks token expiration and generates fresh tokens if needed
        RefreshTokenUtils.refreshToken.overload().implementation = function () {
            logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'refreshToken called');

            try {
                // Get current auth login data from /private/configs/token/loginToken
                const authLoginFileMessage = getAuthLoginFileMessage();

                if (!authLoginFileMessage || !authLoginFileMessage.getAuthLoginResponseItem()) {
                    logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'refreshToken: no saved token data, skipping');
                    return;
                }

                const authLoginResponseItem = authLoginFileMessage.getAuthLoginResponseItem();
                const accessToken = authLoginResponseItem.getData().getAccesstoken();

                // Check if token is expired
                if (isAccessTokenExpired(accessToken)) {
                    logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'refreshToken: access token expired, generating fresh tokens');

                    // Extract user data from current account in Room DB
                    const UserDbManager = Java.use('com.qinggan.app.common.UserDbManager');
                    const currentAccount = UserDbManager.getInstance(context).getCurrentAccount();

                    if (!currentAccount) {
                        logger.warn(DEBUG.REFRESH_TOKEN_UTILS + 'refreshToken: no current account found, cannot generate fresh tokens');
                        return;
                    }

                    // Generate new user data object
                    const userData = {
                        user_id: currentAccount.getUserid(),
                        number: currentAccount.getNumber(),
                        name: currentAccount.getName(),
                        account_id: currentAccount.getAccountId()
                    };

                    // Generate fresh AuthLoginResponseItem with new tokens
                    const freshAuthItem = createFakeAuthLoginResponseItem(userData);

                    if (!freshAuthItem) {
                        logger.error(DEBUG.REFRESH_TOKEN_UTILS + 'refreshToken: failed to generate fresh auth item');
                        return;
                    }

                    // Update DB and save tokens
                    updateAuthDataInDB(freshAuthItem);

                    logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'refreshToken: tokens refreshed successfully');
                } else {
                    logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'refreshToken: access token still valid, skipping refresh');
                }

            } catch (e) {
                logger.error(ERROR.HOOK_FAILED + 'refreshToken failed: ' + e.message);
                logger.error(e.stack);
            }
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'RefreshTokenUtils hooks');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'RefreshTokenUtils: ' + e.message);
        logger.error(e.stack);
    }
}

/**
 * Hooks RefreshTokenUtils methods to properly handle token refresh in offline mode:
 * - setTspConnect(true): forces TSP connection true (bypasses server check)
 * - autoLogin(): checks if tokens expired, generates fresh tokens if needed
 * - refreshToken(): checks if tokens expired, generates fresh tokens if needed
 */
function hookSetTspConnect() {
    try {
        // Hook setTspConnect(boolean) - always force connection true
        RefreshTokenUtils.setTspConnect.implementation = function (isConnected) {
            const JavaBoolean = Java.use('java.lang.Boolean');
            this.isTspConnect.value = JavaBoolean.$new(true);
            logger.debug(DEBUG.REFRESH_TOKEN_UTILS + 'setTspConnect forced to true');
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'SetTspConnect hooks');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'SetTspConnect: ' + e.message);
        logger.error(e.stack);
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

function hookVerifyTencentPassword() {
    TspManager.verifyTencentPassword.overload(
        'java.lang.String',
        'java.lang.String',
        'java.lang.String',
        'com.qinggan.tsp.restmiddle.RestCallback'
    ).implementation = function (vin, cookie, password, restCallback) {
        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.verifyTencentPassword');
        // callback BaseBean
        this.verifyTencentPassword.call(this, vin, cookie, password, restCallback);
    }

    logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.verifyTencentPassword installed');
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
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.findAllBindUserList');

            const RestCallback = Java.use('com.qinggan.tsp.restmiddle.RestCallback');
            let retainedCallback = Java.retain(Java.cast(restCallback, RestCallback))

            try {

                const userDbManager = UserDbManager.getInstance(context);
                const accounts = userDbManager.getAllUsers();

                logger.debug(DEBUG.USER_LIST_RETURNED + 'Found ' + accounts.length + ' users');

                // Create BindUserBean response
                const BindUserBean = Java.use('com.qinggan.tsp.models.account.BindUserBean');
                const DataBean = Java.use('com.qinggan.tsp.models.account.BindUserBean$DataBean');
                const BindUserInfo = Java.use('com.qinggan.tsp.models.account.BindUserBean$BindUserInfo');

                const data = DataBean.$new();
                data.setCount(accounts.length.toString());
                data.setCarOwner(false);

                const bindUserInfoList = Java.use('java.util.ArrayList').$new();

                for (let i = 0; i < accounts.length; i++) {
                    const user = Java.cast(accounts[i], AccountInfoBean);
                    const bindInfo = BindUserInfo.$new();

                    bindInfo.setUserAccountId(user.getAccountId());
                    bindInfo.setUserName(user.getName());
                    bindInfo.setMobilePhone(user.getNumber());
                    bindInfo.setNickname(user.getName());
                    bindInfo.setAvatar(user.getIconPath());
                    bindInfo.setRelationShip(user.isOwner());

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

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.findAllBindUserList installed');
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
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.tencentPasswordLoginEncrypt');
            try {
                // User data object
                let userData = null;

                // Search for user by phone number in JSON files
                logger.debug(DEBUG.HOOK_INSTALLED + 'Searching for user by phone: ' + phone);

                userData = findUserByPhone(phone);

                if (!userData) {
                    // Create new user from template if not found
                    logger.debug(DEBUG.HOOK_INSTALLED + 'Creating new user from template for phone: ' + phone);

                    userData = createNewUserData(phone);
                    // Save new user to config file
                    const userId = userData.user_id;
                    saveUserConfig(userId, userData, loger);
                    logger.info(INFO.SETTINGS_SAVED + 'Created new user from password login: user_' + userId);
                }

                const result = TencentLoginResult.$new();
                result.setStatusCode('0');
                result.setStatusMessage('success');

                const data = TencentDataBean.$new();

                // Use existing tokens from user data, or generate new ones
                data.setAccesstoken(userData.access_token || 'password_login_token_' + Date.now());
                data.setRefreshtoken(userData.refresh_token || 'password_login_refresh_' + Date.now());
                data.setCookie(userData.cookie || 'local_password_login_cookie_' + Date.now());

                const userInfo = TencenUserInfoBean.$new();
                userInfo.setUid(parseInt(userData.user_id, 10) || 1001);
                userInfo.setMobilePhone(userData.number || phone);
                userInfo.setAid(userData.account_id || 'local_password_user_' + userData.user_id);
                userInfo.setNickName(userData.name || 'Password User');
                userInfo.setUserName(userData.name || 'Password User');
                // Set optional fields to null if not present in user data
                userInfo.setAvatar(null);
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

                logger.debug(DEBUG.HOOK_INSTALLED + 'tencentPasswordLoginEncrypt returned: uid=' +
                    (userData.user_id || 1001) + ', aid=' + userInfo.getAid());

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

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.tencentPasswordLoginEncrypt installed');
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
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.syncDevice');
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

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.syncDevice installed');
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
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.addUserDeviceSettingPreference');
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

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.addUserDeviceSettingPreference installed');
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
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.addUserSettingPreference');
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

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.addUserSettingPreference installed');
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
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getUserSettingPreference');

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

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getUserSettingPreference installed');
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
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getNewUserSettingPreference');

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

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getNewUserSettingPreference installed');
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
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getAccountInfo');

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

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getAccountInfo installed');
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
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.asyncRefreshTokenStartUp (bypassing server)');

            try {
                // Извлекаем uid и aid из refreshToken через общую функцию parseJWTToken
                const tokenUserInfo = parseJWTToken(refreshToken, logger);

                if (!tokenUserInfo) {
                    logger.warn(DEBUG.HOOK_INSTALLED + 'Failed to parse token, skipping refresh');
                    return this.asyncRefreshTokenStartUp(refreshToken, callback);
                }

                const uid = tokenUserInfo.uid;
                const aid = tokenUserInfo.aid;

                logger.debug(DEBUG.HOOK_INSTALLED + 'Token parsed: uid=' + uid + ', aid=' + aid);

                // Находим пользователя в JSON файлах по UID
                let userData = findUserByUID(uid);

                if (!userData && defaultUserData) {
                    logger.warn(DEBUG.HOOK_INSTALLED + 'User not found in JSON files, using default user data');
                    userData = JSON.parse(JSON.stringify(defaultUserData));
                    // Update uid to match token
                    userData.user_id = uid;
                }

                // Используем данные из токена если пользователь не найден в файлах
                if (!userData) {
                    logger.warn(DEBUG.HOOK_INSTALLED + 'No user data available, using aid directly');
                    userData = {
                        user_id: uid,
                        account_id: aid, // aid already has correct format (local_user_xxx)
                        number: '+79000000000',
                        name: 'User'
                    };
                }

                // Генерируем новые токены с теми же uid/aid
                const tokens = generateAuthTokens(uid, aid);

                // Создаём фейковый AuthLoginResponseItem с новыми токенами
                // Создаём UserInfo
                const userInfo = UserInfo.$new();
                userInfo.setUid(uid);
                userInfo.setMobilePhone(userData.number || '+79000000000');
                userInfo.setNickName(userData.name || 'User');
                userInfo.setUserName(userData.name || 'User');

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
                logger.debug(DEBUG.HOOK_INSTALLED + 'asyncRefreshTokenStartUp: fake response sent with new tokens');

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
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.asyncRefreshTokenStartUp (RefreshTokenCallback)');

            try {
                // Извлекаем uid и aid из refreshToken через общую функцию parseJWTToken
                const tokenUserInfo = parseJWTToken(refreshToken, logger);

                if (!tokenUserInfo) {
                    logger.warn(DEBUG.HOOK_INSTALLED + 'Failed to parse token, skipping refresh');
                    return this.asyncRefreshTokenStartUp(refreshToken, callback);
                }

                const uid = tokenUserInfo.uid;
                const aid = tokenUserInfo.aid;

                logger.debug(DEBUG.HOOK_INSTALLED + 'Token parsed: uid=' + uid + ', aid=' + aid);

                // Находим пользователя в JSON файлах по UID
                let userData = findUserByUID(uid);

                if (!userData && defaultUserData) {
                    logger.warn(DEBUG.HOOK_INSTALLED + 'User not found in JSON files, using default user data');
                    userData = JSON.parse(JSON.stringify(defaultUserData));
                    // Update uid to match token
                    userData.user_id = uid;
                }

                // Используем данные из токена если пользователь не найден в файлах
                if (!userData) {
                    logger.warn(DEBUG.HOOK_INSTALLED + 'No user data available, using aid directly');
                    userData = {
                        user_id: uid,
                        account_id: aid, // aid already has correct format (local_user_xxx)
                        number: '+79000000000',
                        name: 'User'
                    };
                }

                // Генерируем новые токены с теми же uid/aid
                const tokens = generateAuthTokens(uid, aid);

                // reuse same responseItem as above
                const userInfo = UserInfo.$new();
                userInfo.setUid(uid);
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
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.saveFacePrintTencent: ' + facePrintId);

            try {
                // Extract accountId from facePrintId (format: "local_user_001FACEID" -> "local_user_001")
                const accountId = facePrintId.substring(0, facePrintId.length - 6);
                logger.debug(DEBUG.HOOK_INSTALLED + 'Extracted accountId: ' + accountId);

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
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.eigenvalueLoginWithTencentFaceId: ' + faceId);

            try {
                // Extract accountId from faceId (format: "local_user_001FACEID" -> "local_user_001")
                const accountId = faceId.substring(0, faceId.length - 6);
                logger.debug(DEBUG.HOOK_INSTALLED + 'Extracted accountId from faceId: ' + accountId);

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
                const uid = userData.user_id || 1001;
                const aid = userData.account_id || accountId;
                const tokens = generateAuthTokens(uid, aid);

                // Create TencentLoginResult with user data
                const result = TencentLoginResult.$new();
                result.statusCode.value = '0';
                result.statusMessage.value = 'success';

                const data = TencentDataBean.$new();
                data.accesstoken.value = tokens.access_token;
                data.refreshtoken.value = tokens.refresh_token;
                data.cookie.value = userData.cookie || '';

                // Create UserInfo
                const userInfo = TencenUserInfoBean.$new();
                userInfo.uid.value = uid;
                userInfo.mobilePhone.value = userData.number || '+79000000000';
                userInfo.nickName.value = userData.name || 'User';
                userInfo.userName.value = userData.name || 'User';
                userInfo.avatar.value = userData.icon_path || DEFAULT_AVATAR;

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
    TencenUserInfoBean = Java.use('com.qinggan.tsp.models.vcm.TencentLoginResult$DataBean$UserInfoBean');
    AuthLoginResponseItem = Java.use('com.qinggan.tsp.models.auth.AuthLoginResponseItem');
    UserInfo = Java.use('com.qinggan.tsp.models.auth.AuthLoginResponseItem$UserInfo');
    Data = Java.use('com.qinggan.tsp.models.auth.AuthLoginResponseItem$Data');
    BufferedReader = Java.use('java.io.BufferedReader');
    FileReader = Java.use('java.io.FileReader');

    context = getAndroidContext(logger);
    // Initialize default user first
    initializeDefaultUser();

    const refreshTokenUtils = RefreshTokenUtils.getInstance(context);
    refreshTokenUtils.setTspConnect(true);
}

/**
 * Main entry point for the user auth mod agent
 */
function main() {
    logger.info(INFO.STARTING);

    init();

    // Hook RefreshTokenUtils to force offline mode (bypass server checks)
    //hookAutoLogin();
    //hookRefreshToken();
    hookSetTspConnect();
    hookRequestCheckPassword();
    // Register Broadcast Receiver for user management commands
    registerBroadcastReceiver();

    hookVerifyTencentPassword();

    hookFindBindUserList();
    hookTencentPasswordLoginEncrypt();
    hookSyncDevice();
    hookAddUserDeviceSettingPreference();
    hookAddUserSettingPreference();
    hookGetUserSettingPreference();
    hookGetNewUserSettingPreference();
    hookQueryAccountInfo();
    hookAsyncRefreshTokenStartUp();
    hookSaveFacePrint();
    hookEigenvalueLoginWithTencentFaceId();

    logger.info(INFO.STARTED);
}

runAgent(main);
