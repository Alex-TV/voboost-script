import { Logger } from './logger.js';
import { ERROR, INFO, DEBUG } from './utils-log.js';

const logger = new Logger('utils');
const runAgentLogger = new Logger('runAgent');

export const LANGUAGE_CONFIG_PATH = '/data/local/tmp/voboost/language-config.json';
export const PHONE_NUM_CONFIG_PATH = '/data/local/tmp/voboost/phone-num-config.json';
export const APP_CONFIG_PATH = '/data/local/tmp/voboost/apps-config.json';
export const WEATHER_CONFIG_PATH = '/data/local/tmp/voboost/weather-config.json';
export const APP_VIEWPORT_CONFIG_PATH = '/data/local/tmp/voboost/apps-viewport-config.json';
export const KEYBOARD_TEMPLATE_PATH = '/data/local/tmp/voboost/skb-qwerty-ru-no-voice.json';
export const KEYBOARD_RU_CONFIG_PATH = '/data/local/tmp/voboost/keyboard-ru-config.json';
export const KEYBOARD_LOCK_EN_CONFIG_PATH = '/data/local/tmp/voboost/keyboard-lock-en-config.json';
export const MEDIA_SOURCE_CONFIG_PATH = '/data/local/tmp/voboost/media-source-config.json';
export const USER_CONFIG_DIR = '/private/configs/';
//export const USER_CONFIG_DIR = '/data/local/tmp/voboost/users/';
export const DEFAULT_USER_FILE = '/data/local/tmp/voboost/default-user.json';
export const USER_CONFIG_EXTENSION = '.json';
export const ACCOUNT_INFO_PATH = '/private/configs/token/accountInfo';

/** Max local (non-guest) users; AfterLoginUtil rejects when getAllUsers().size() >= 11 */
export const MAX_LOCAL_USERS = 10;
export const MAX_ACCOUNTS_INCLUDING_GUEST = 11;
export const UID_BASE = 1001;
export const LOCAL_USER_PREFIX = 'local_user_';
export const FACE_ID_SUFFIX = 'FACEID';
export const VEHICLE_SETTINGS_TYPE = 'vehicleSettings';
export const VEHICLE_SETTINGS_DEVICE_TYPE = 'DongfengH97';

/**
 * Formats local account id for 1-based slot index (1..MAX_LOCAL_USERS)
 * @param {number} slotIndex
 * @returns {string}
 */
export function formatLocalAccountId(slotIndex) {
    return LOCAL_USER_PREFIX + String(slotIndex).padStart(3, '0');
}

/**
 * Numeric JWT/Room uid for slot (1001..1010)
 * @param {number} slotIndex
 * @returns {number}
 */
export function uidForSlot(slotIndex) {
    return UID_BASE + slotIndex - 1;
}

/**
 * @param {string} accountId
 * @returns {number|null} 1-based slot or null
 */
export function slotFromAccountId(accountId) {
    if (!accountId || typeof accountId !== 'string') {
        return null;
    }
    const match = accountId.match(/^local_user_(\d+)$/);
    if (!match) {
        return null;
    }
    const slot = parseInt(match[1], 10);
    if (slot < 1 || slot > MAX_LOCAL_USERS) {
        return null;
    }
    return slot;
}

/**
 * @param {string} accountId
 * @returns {boolean}
 */
export function isLocalAccountId(accountId) {
    return slotFromAccountId(accountId) !== null;
}

/**
 * Coerce stored user_id to int for TokenUserInfo / JWT
 * @param {*} userId
 * @param {string} [accountId]
 * @returns {number}
 */
export function coerceUserUid(userId, accountId) {
    if (typeof userId === 'number' && !isNaN(userId)) {
        return userId | 0;
    }
    if (typeof userId === 'string' && /^\d+$/.test(userId)) {
        return parseInt(userId, 10);
    }
    const slot = slotFromAccountId(accountId);
    if (slot) {
        return uidForSlot(slot);
    }
    return UID_BASE;
}

/**
 * Finds first free local slot by scanning JSON files
 * @param {Object} [customLogger]
 * @returns {number|null} 1-based slot index or null if full
 */
export function findNextFreeSlot(customLogger = null) {
    const log = customLogger || logger;
    try {
        const javaFile = Java.use('java.io.File');
        const dir = javaFile.$new(USER_CONFIG_DIR);
        const used = {};

        if (dir.exists()) {
            const files = dir.listFiles();
            if (files) {
                for (let i = 0; i < files.length; i++) {
                    const name = files[i].getName();
                    const match = name.match(/^local_user_(\d+)\.json$/);
                    if (match) {
                        used[parseInt(match[1], 10)] = true;
                    }
                }
            }
        }

        for (let slot = 1; slot <= MAX_LOCAL_USERS; slot++) {
            if (!used[slot]) {
                return slot;
            }
        }
        log.debug(DEBUG.USER_SLOT_FULL);
        return null;
    } catch (e) {
        log.error(ERROR.USER_LIST_FAILED + e.message);
        return null;
    }
}

/**
 * Ensures userData.settings structure exists
 * @param {Object} userData
 * @returns {Object}
 */
export function ensureUserSettings(userData) {
    if (!userData.settings) {
        userData.settings = {};
    }
    if (!userData.settings.device_settings) {
        userData.settings.device_settings = {};
    }
    if (userData.settings.vehicleSettings === undefined) {
        userData.settings.vehicleSettings = {};
    }
    return userData;
}

/**
 * @param {Object} userData
 * @param {string|Object} content - JSON string or object for vehicleSettings
 */
export function setVehicleSettings(userData, content) {
    ensureUserSettings(userData);
    userData.settings.vehicleSettings =
        typeof content === 'string' ? JSON.parse(content) : content;
}

/**
 * @param {Object} userData
 * @returns {Object}
 */
export function getVehicleSettings(userData) {
    if (!userData || !userData.settings) {
        return {};
    }
    return userData.settings.vehicleSettings || {};
}

/**
 * Resolves current accountId for preference IO (works in Login and VehicleSetting).
 * Prefers AccountUserManager file, then TspManager token JWT aid.
 * @param {Object} [customLogger]
 * @returns {string|null}
 */
export function resolveCurrentAccountId(customLogger = null) {
    const log = customLogger || logger;
    try {
        const AccountUserManager = Java.use('com.qinggan.account.AccountUserManager');
        const account = AccountUserManager.getInstance().getCurrentAccount();
        if (account) {
            const aid = account.getAccountId ? account.getAccountId() : account.accountId.value;
            if (aid && aid.length > 0 && aid !== 'guest' && aid !== '0') {
                log.debug(DEBUG.ACCOUNT_ID_RESOLVED + aid);
                return String(aid);
            }
            if (account.isGuest && (account.isGuest.value === true || account.isGuest === true)) {
                return null;
            }
        }
    } catch (e) {
        log.debug(DEBUG.ACCOUNT_ID_RESOLVED + 'AccountUserManager failed: ' + e.message);
    }

    try {
        const ActivityThread = Java.use('android.app.ActivityThread');
        const app = ActivityThread.currentApplication();
        if (app) {
            const TspManager = Java.use('com.qinggan.tsp.TspManager');
            const tokenBean = TspManager.getInstance(app).getToken();
            if (tokenBean) {
                const access =
                    tokenBean.getAccessToken && tokenBean.getAccessToken()
                        ? tokenBean.getAccessToken()
                        : tokenBean.getToken();
                const info = parseJWTToken(access, log);
                if (info && info.aid) {
                    log.debug(DEBUG.ACCOUNT_ID_RESOLVED + info.aid + ' from token');
                    return String(info.aid);
                }
            }
        }
    } catch (e) {
        log.debug(DEBUG.ACCOUNT_ID_RESOLVED + 'token fallback failed: ' + e.message);
    }

    return null;
}

/**
 * @param {Object} userData
 * @param {string} deviceId
 * @param {number|string} type
 * @param {string} value
 */
export function setDeviceSetting(userData, deviceId, type, value) {
    ensureUserSettings(userData);
    if (!userData.settings.device_settings[deviceId]) {
        userData.settings.device_settings[deviceId] = {};
    }
    userData.settings.device_settings[deviceId][type] = value;
}

/**
 * Checks if access token is expired (5 min buffer)
 * @param {string} accessToken
 * @param {Object} [customLogger]
 * @returns {boolean}
 */
export function isAccessTokenExpired(accessToken, customLogger = null) {
    const log = customLogger || logger;
    try {
        if (!accessToken || accessToken.length === 0) {
            log.debug(DEBUG.TOKEN_EMPTY);
            return true;
        }

        const tokenInfo = parseJWTToken(accessToken, log);
        if (!tokenInfo || !tokenInfo.exp) {
            log.debug(DEBUG.TOKEN_PARSE_FAILED + 'cannot parse token');
            return true;
        }

        const expTime = tokenInfo.exp * 1000;
        const currentTime = Java.use('java.lang.System').currentTimeMillis();
        const buffer = 300000;
        const isExpired = expTime - currentTime < buffer;

        log.debug(
            DEBUG.TOKEN_EXPIRY_CHECK +
                'exp=' +
                expTime +
                ', now=' +
                currentTime +
                ', expired=' +
                isExpired
        );
        return isExpired;
    } catch (e) {
        log.warn(ERROR.TOKEN_EXPIRY_CHECK_FAILED + e.message);
        return true;
    }
}

// === User Config Functions ===

// Internal parameter storage
let _rpcParams = null;

/**
 * Sets parameters received from rpc.exports.init()
 * Called internally by runAgent() and by test helpers
 * @internal
 */
export function setRpcParams(params) {
    _rpcParams = params;
}

/**
 * Gets parameters from rpc.exports.init()
 * Used by getConfig() to retrieve parameters
 * @returns {Object|null} Parameters object or null
 */
export function getRpcParams() {
    return _rpcParams;
}

// Universal field accessor for compatibility with different stub implementations
export function setFieldValue(obj, fieldName, value) {
    try {
        // Try original .value access first
        if (obj[fieldName] && obj[fieldName].value !== undefined) {
            obj[fieldName].value = value;
            return;
        }

        // Fallback to direct access
        obj[fieldName] = value;
    } catch {
        logger.error(ERROR.FIELD_VALUE_SET + `${fieldName} ${value}`);
    }
}

export function getFieldValue(obj, fieldName) {
    try {
        // Try original .value access first
        if (obj[fieldName] && obj[fieldName].value !== undefined) {
            return obj[fieldName].value;
        }

        // Fallback to direct access
        return obj[fieldName];
    } catch {
        logger.error(ERROR.FIELD_VALUE_GET + `${fieldName}`);
        return undefined;
    }
}

/**
 * Safely schedules a function on main thread with fallback for test environments
 *
 * This function tries to use Java.scheduleOnMainThread() first, and if it fails
 * (e.g., in test environments with epoll_wait errors), it falls back to direct execution.
 *
 * @param {Function} fn - Function to execute
 * @param {Object} [logger] - Optional logger instance for debug messages
 */
export function scheduleOnMainThreadSafe(fn, logger = null) {
    try {
        Java.scheduleOnMainThread(fn);
    } catch (e) {
        // Fallback for test environment - run directly
        if (logger) {
            logger.debug(DEBUG.SCHEDULE_MAIN_THREAD_SKIPPED + ` ${e.message}`);
        }

        // Execute directly as fallback
        fn();
    }
}

/**
 * Safely gets Android Context using ActivityThread
 *
 * This function tries to get the application context using ActivityThread
 * which is the recommended way to get context in Frida agents.
 *
 * @param {Object} [logger] - Optional logger instance for error messages
 * @returns {Object|null} Context object or null if unable to get it
 */
export function getAndroidContext(logger = null) {
    let context = null;

    try {
        // Use ActivityThread directly instead of ContextUtils
        const ActivityThread = Java.use('android.app.ActivityThread');

        context = ActivityThread.currentApplication().getApplicationContext();
    } catch (e) {
        if (logger) {
            logger.error(ERROR.CONTEXT_GET_FAILED + ` ${e.message}`);
        }
    }

    if (!context && logger) {
        logger.error(ERROR.CONTEXT_UNAVAILABLE);
    }

    return context;
}

/**
 * Safely registers a Java class with fallback for test environments
 *
 * This function tries to use Java.registerClass() with the provided className first,
 * and if it fails (e.g., in test environments with nested class issues), it falls back
 * to using Java.registerClass() with the fallbackClassName.
 *
 * @param {Object} classConfig - The class configuration object for Java.registerClass()
 * @param {string} fallbackClassName - The fallback class name to use for registration
 * @param {Object} [logger] - Optional logger instance for debug messages
 * @returns {Object} The registered class
 */
export function registerClassSafe(classConfig, fallbackClassName, logger = null) {
    const log = logger || globalThis.logger;

    if (log) {
        log.debug(
            `registerClassSafe called with: ${classConfig.name}, fallback: ${fallbackClassName}`
        );
    }

    try {
        // Try to use Java.registerClass with the main className first
        if (log) {
            log.debug(`Trying Java.registerClass with: ${classConfig.name}`);
        }
        const registeredClass = Java.registerClass(classConfig);

        if (log) {
            log.debug(`Successfully registered class: ${classConfig.name}`);
        }

        return registeredClass;
    } catch (e) {
        if (log) {
            log.debug(DEBUG.REGISTER_CLASS_FALLBACK_USED + classConfig.name);
            log.debug(ERROR.REGISTER_CLASS_FAILED + e.message);
        }

        // Fallback: Try to use existing class from Java environment
        try {
            if (log) {
                log.debug(`Trying Java.use with: ${fallbackClassName}`);
            }
            const existingClass = Java.use(fallbackClassName);

            if (log) {
                log.debug(`Using existing class: ${fallbackClassName}`);
            }

            return existingClass;
        } catch (existingError) {
            if (log) {
                log.error(
                    `Failed to use existing class ${fallbackClassName}: ${existingError.message}`
                );
            }

            // Final fallback: Return a mock object that works in test environment
            if (log) {
                log.debug(`Using mock class for: ${fallbackClassName}`);
            }

            return createMockClass(classConfig, fallbackClassName, log);
        }
    }
}

/**
 * Creates a mock class for test environments
 * @param {Object} classConfig - Original class configuration
 * @param {string} className - Class name
 * @param {Object} logger - Logger instance
 * @returns {Object} Mock class
 */
function createMockClass(classConfig, className, logger) {
    const mockClass = {
        $new: function () {
            return {
                $className: className,
                onClick: classConfig.methods?.onClick || function () { },
            };
        },
    };

    if (logger) {
        logger.debug(`Created mock class for: ${className}`);
    }

    return mockClass;
}

export function loadTextFile(file) {
    const FileInputStream = Java.use('java.io.FileInputStream');
    const InputStreamReader = Java.use('java.io.InputStreamReader');
    const BufferedReader = Java.use('java.io.BufferedReader');

    const fis = FileInputStream.$new(file);
    const isr = InputStreamReader.$new(fis);
    const reader = BufferedReader.$new(isr);
    let line,
        content = '';
    while ((line = reader.readLine()) !== null) {
        content += line + '\n';
    }
    reader.close();
    return content;
}

export function parseConfig(content, customLogger = null) {
    const log = customLogger || logger;

    try {
        const config = JSON.parse(content);
        log.info('Config loaded');
        return config;
    } catch (e) {
        log.error(`Error loading config: ${e.message}`);
        return null;
    }
}

export function parseAppConfig(content) {
    try {
        const Base64 = Java.use('android.util.Base64');
        const BitmapFactory = Java.use('android.graphics.BitmapFactory');

        logger.debug(`Loading config: ${APP_CONFIG_PATH}`);

        const config = JSON.parse(content);

        const items = config.apps.map((obj) => {
            const item = {
                package: obj.package,
                name: obj.name || ['', ''],
                icon_big: null,
                icon_small: null,
                replace_bar: obj.replace_bar || false,
                original_package: obj.original_package || [],
                package_sub_type: obj.package_sub_type || 'UNDEFINED',
            };

            if (obj.icon_big && obj.icon_big !== '') {
                try {
                    const bytes = Base64.decode(obj.icon_big, getFieldValue(Base64, 'DEFAULT'));
                    item.icon_big = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                    logger.debug(`Icon loaded for: ${obj.package}`);
                } catch (e) {
                    logger.error(`Error decoding icon for ${obj.package}: ${e.message}`);
                }
            }
            if (obj.icon_small && obj.icon_small !== '') {
                try {
                    const bytes = Base64.decode(obj.icon_small, getFieldValue(Base64, 'DEFAULT'));
                    item.icon_small = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                    logger.debug(`Icon loaded for: ${obj.package}`);
                } catch (e) {
                    logger.error(`Error decoding icon for ${obj.package}: ${e.message}`);
                }
            } else {
                item.icon_small = item.icon_big;
            }

            return item;
        });

        logger.info(`Config loaded: ${items.length} entries`);
        return { apps: items };
    } catch (e) {
        logger.error(`Error loading config: ${e.message}`);
        return null;
    }
}

let _isAgentStarted = false;
/**
 * Runs a Frida agent with proper rpc.exports setup for parameter passing.
 *
 * This function:
 * 1. Sets up rpc.exports.init() to receive parameters from frida-inject --parameters
 * 2. Stores parameters for getConfig() to access
 * 3. Calls the agent's main function inside Java.perform()
 *
 * @param {Function} main - The agent's main function to execute
 *
 * @example
 * // In weather-widget-mod.js:
 * import { runAgent } from '../lib/utils.js';
 *
 * function main() {
 *     // Agent logic here
 * }
 *
 * runAgent(main);
 */
export function runAgent(main) {
    // Check if we're in a test environment - don't auto-start agents
    // Tests should explicitly call agent functions if needed
    if (typeof process !== 'undefined' && process.env && process.env.NODE_ENV === 'test') {
        runAgentLogger.debug('Test environment detected, not auto-starting agent');
        return;
    }

    // Helper function to start the agent
    const startAgent = () => {

        if (_isAgentStarted) {
            runAgentLogger.debug('Agent already started, skipping duplicate run');
            return;
        }
        _isAgentStarted = true;

        if (typeof Java !== 'undefined') {
            runAgentLogger.debug('Starting agent in Java.perform()');
            try {
                // Check if Java.use works before trying Java.perform
                Java.use('java.lang.Object');
                Java.perform(() => main());
            } catch (e) {
                runAgentLogger.debug(`Java.use() failed: ${e.message}`);
                runAgentLogger.debug('Starting agent directly as fallback');
                main();
            }
        } else {
            runAgentLogger.debug('Java not available, starting agent directly');
            // For stub testing - run directly without Java.perform()
            main();
        }
    };

    // Set up rpc.exports for parameter passing (only if rpc is available)
    if (typeof rpc !== 'undefined') {
        runAgentLogger.debug('Setting up rpc.exports');
        rpc.exports = {
            init(stage, parameters) {
                runAgentLogger.debug(
                    `rpc.exports.init() called with: ${JSON.stringify(parameters)}`
                );
                // Store parameters for getConfig() to access
                if (parameters) {
                    setRpcParams(parameters);
                }
                // Start the agent immediately
                startAgent();
            },
            dispose() {
                runAgentLogger.debug('rpc.exports.dispose() called');
                // Cleanup if needed
            },
        };

        // Add timeout to start agent anyway if init() not called
        const RPC_INIT_TIMEOUT_MS = 2000;
        setTimeout(() => {
            runAgentLogger.debug('Timeout reached, starting agent anyway');
            startAgent();
        }, RPC_INIT_TIMEOUT_MS);
    } else {
        runAgentLogger.debug('No rpc available, starting agent directly');
        // Support direct execution (for testing without frida-inject)
        // This handles the case when script is loaded directly without rpc.exports.init() being called
        startAgent();
    }
}

/**
 * Gets configuration from rpc.exports.init() parameters (set by frida-inject --parameters)
 *
 * This is the ONLY way to pass parameters:
 * - Production: frida-inject --parameters '{"config": {...}}'
 * - Tests: frida-inject --parameters '{"config": {...}}'
 *
 * @param {string} defaultPath - Default file path constant for backward compatibility
 * @returns {string|null} Configuration content as JSON string, or null if not available
 */
export function getConfig(defaultPath) {
    // Get parameters from rpc.exports.init() (frida-inject --parameters)
    const params = getRpcParams();

    if (params) {
        logger.debug('Found params from rpc.exports.init()');
        logger.debug(`Params found: ${JSON.stringify(params)}`);

        // Check for direct config object (highest priority)
        if (params.config !== undefined) {
            const config = params.config;

            logger.debug(INFO.CONFIG_FROM_PARAM);
            logger.debug(`Config type: ${typeof config}, value: ${JSON.stringify(config)}`);

            // If it's already an object, stringify it
            if (typeof config === 'object' && config !== null) {
                return JSON.stringify(config);
            }

            // If it's a string (JSON), return as-is
            if (typeof config === 'string') {
                return config;
            }
        }

        // Custom file path passed via Frida parameters
        if (params.configPath) {
            const customPath = params.configPath;

            logger.debug(INFO.CONFIG_FROM_CUSTOM_PATH + customPath);

            return loadTextFile(customPath);
        }
    }

    // Fallback: Default file path (backward compatibility)
    if (defaultPath) {
        try {
            logger.debug(INFO.CONFIG_FROM_DEFAULT_PATH + defaultPath);

            return loadTextFile(defaultPath);
        } catch {
            logger.debug(DEBUG.CONFIG_DEFAULT_NOT_AVAILABLE + defaultPath);

            return null;
        }
    }

    return null;
}

/**
 * Safely loads and parses configuration with full error handling
 *
 * @param {string} defaultPath - Default file path for backward compatibility
 * @param {Object} [customLogger] - Optional custom logger instance
 * @returns {Object|null} Parsed configuration object, or null if not available
 *
 * @example
 * // In weather-widget-mod.js:
 * const config = loadConfig(WEATHER_CONFIG_PATH, logger);
 *
 * // Called with: frida -l agent.js --parameters '{"config": {"api_key": "xxx"}}'
 * // Or: frida -l agent.js --parameters '{"configPath": "/sdcard/config.json"}'
 * // Or: frida -l agent.js (uses WEATHER_CONFIG_PATH)
 */
export function loadConfig(defaultPath, customLogger = null) {
    const log = customLogger || logger;

    try {
        const content = getConfig(defaultPath);

        if (content === null) {
            log.debug(DEBUG.NO_CONFIG_AVAILABLE);
            return null;
        }

        return parseConfig(content, log);
    } catch (e) {
        log.debug(ERROR.CONFIG_LOAD_FAILED + e.message);

        return null;
    }
}

// === Test Helpers ===

/**
 * Mock rpc environment for testing
 * Sets up globalThis.rpc and stores parameters
 * @param {Object} params - Parameters to store
 */
export function mockRpcForTests(params) {
    // Mock rpc.exports.init() as it would be in Frida runtime
    globalThis.rpc = {
        exports: {},
    };

    // Call setRpcParams to simulate rpc.exports.init() behavior
    setRpcParams(params);
}

/**
 * Clean up mock rpc environment after testing
 */
export function cleanupMockRpc() {
    delete globalThis.rpc;
    // Clear internal params by setting to null
    setRpcParams(null);
}

/**
 * Saves user configuration to a JSON file
 * @param {string} userId - User ID
 * @param {Object} userData - User data object to save
 * @param {Object} [customLogger] - Optional custom logger instance
 * @returns {boolean} True if successful, false otherwise
 */
export function saveUserConfig(userId, userData, customLogger = null) {
    const log = customLogger || logger;

    try {
        const javaFile = Java.use('java.io.File');
        const fileOutputStream = Java.use('java.io.FileOutputStream');
        const outputStreamWriter = Java.use('java.io.OutputStreamWriter');
        const bufferedWriter = Java.use('java.io.BufferedWriter');

        const configPath = USER_CONFIG_DIR + userId + USER_CONFIG_EXTENSION;
        log.debug(`Saving user config to: ${configPath}`);

        const file = javaFile.$new(configPath);

        // Ensure parent directory exists
        const parentDir = javaFile.$new(USER_CONFIG_DIR);
        if (!parentDir.exists()) {
            log.debug(`Creating directory: ${USER_CONFIG_DIR}`);
            parentDir.mkdirs();
        }

        const jsonString = JSON.stringify(userData, null, 2);

        const fos = fileOutputStream.$new(file);
        const osw = outputStreamWriter.$new(fos);
        const bw = bufferedWriter.$new(osw);

        bw.write(jsonString, 0, jsonString.length);
        bw.close();

        log.info(INFO.USER_CONFIG_SAVED + configPath);
        return true;
    } catch (e) {
        log.error(ERROR.USER_CONFIG_SAVE_FAILED + e.message);
        return false;
    }
}

/**
 * Loads user configuration from a JSON file
 * @param {string} userId - User ID
 * @param {Object} [customLogger] - Optional custom logger instance
 * @returns {Object|null} Parsed user data object, or null if not found/error
 */
export function loadUserConfig(userId, customLogger = null) {
    const log = customLogger || logger;

    try {
        const configPath = USER_CONFIG_DIR + userId + USER_CONFIG_EXTENSION;
        log.debug(`Loading user config from: ${configPath}`);

        const FileInputStream = Java.use('java.io.FileInputStream');
        const InputStreamReader = Java.use('java.io.InputStreamReader');
        const BufferedReader = Java.use('java.io.BufferedReader');

        const fis = FileInputStream.$new(configPath);
        const isr = InputStreamReader.$new(fis);
        const reader = BufferedReader.$new(isr);

        let line, content = '';
        while ((line = reader.readLine()) !== null) {
            content += line + '\n';
        }
        reader.close();

        // Remove trailing newline
        if (content.endsWith('\n')) {
            content = content.slice(0, -1);
        }

        const userData = JSON.parse(content);
        log.info(INFO.USER_CONFIG_LOADED + userId);

        return userData;
    } catch (e) {
        log.error(ERROR.USER_CONFIG_LOAD_FAILED + e.message);
        return null;
    }
}

/**
 * Initializes default user from template file
 * @param {Object} [customLogger] - Optional custom logger instance
 * @returns {Object|null} Default user data object, or null if not found/error
 */
export function initDefaultUser(customLogger = null) {
    const log = customLogger || logger;

    try {
        log.debug(`Loading default user from: ${DEFAULT_USER_FILE}`);

        const FileInputStream = Java.use('java.io.FileInputStream');
        const InputStreamReader = Java.use('java.io.InputStreamReader');
        const BufferedReader = Java.use('java.io.BufferedReader');

        const fis = FileInputStream.$new(DEFAULT_USER_FILE);
        const isr = InputStreamReader.$new(fis);
        const reader = BufferedReader.$new(isr);

        let line, content = '';
        while ((line = reader.readLine()) !== null) {
            content += line + '\n';
        }
        reader.close();

        // Remove trailing newline
        if (content.endsWith('\n')) {
            content = content.slice(0, -1);
        }

        const defaultUserData = JSON.parse(content);
        log.info(INFO.DEFAULT_USER_INITIALIZED);

        return defaultUserData;
    } catch (e) {
        log.error(ERROR.DEFAULT_USER_LOAD_FAILED + e.message);
        return null;
    }
}

/**
 * Creates a fake JWT token string from a payload object
 * Uses Base64 encoding with a fake signature (HS256 algorithm header)
 * @param {Object} payloadObj - JWT payload as a plain JavaScript object
 * @returns {string} Fake JWT token string (header.payload.signature)
 */
export function createFakeJWT(payloadObj) {
    try {
        const Base64 = Java.use('android.util.Base64');
        const String = Java.use('java.lang.String');

        // URL_SAFE (8) | NO_WRAP (2) — matches TokenManager.getFromBASE64(flag 8)
        const base64Flags = 8 | 2;

        const Header = { alg: 'HS256', typ: 'JWT' };

        const headerBytes = String.$new(JSON.stringify(Header)).getBytes('UTF-8');
        const headerB64Bytes = Base64.encode(headerBytes, base64Flags);
        const headerB64 = String.$new(headerB64Bytes);

        const payloadBytes = String.$new(JSON.stringify(payloadObj)).getBytes('UTF-8');
        const payloadB64Bytes = Base64.encode(payloadBytes, base64Flags);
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
 * Generates authentication JWT tokens (access_token, refresh_token) for AuthLoginResponseItem
 * TokenUserInfo.uid must be int; aid is string account id
 * @param {number|string} uid
 * @param {string} aid
 * @returns {{access_token: string, refresh_token: string}}
 */
export function generateAuthTokens(uid, aid) {
    try {
        const farFuture = 9999999999;
        const numericUid = coerceUserUid(uid, aid);

        const accessTokenPayload = {
            exp: farFuture,
            uid: numericUid,
            aid: aid,
            lid: 'pateo',
            lty: 1,
            did: '0000000000000000',
            dty: 0,
            jti: 'jwt-' + Date.now(),
            rti: 'refresh-' + Date.now(),
        };

        const refreshTokenPayload = {
            exp: farFuture,
            uid: numericUid,
            aid: aid,
            lid: 'pateo',
            lty: 1,
            did: '0000000000000000',
            dty: 0,
            jti: 'refresh-jwt-' + Date.now(),
            rti: 'refresh-' + Date.now(),
        };

        return {
            access_token: createFakeJWT(accessTokenPayload),
            refresh_token: createFakeJWT(refreshTokenPayload),
        };
    } catch (e) {
        logger.error(ERROR.TOKEN_GENERATION_FAILED + 'generateAuthTokens: ' + e.message);
        logger.error(e.stack);
        return {
            access_token: '',
            refresh_token: '',
        };
    }
}

// === Token Parser Utilities ===

/**
 * Parses JWT token and extracts user info using TokenParser
 * @param {string} token - JWT access or refresh token
 * @param {Object} [customLogger] - Optional custom logger instance
 * @returns {Object|null} TokenUserInfo object with uid, aid, exp, etc. or null on error
 */
export function parseJWTToken(token, customLogger = null) {
    const log = customLogger || logger;
    const TokenParser = Java.use('com.qinggan.app.common.utils.TokenParser');

    if (!TokenParser) {
        log.error(ERROR.TOKEN_PARSER_NOT_AVAILABLE);
        return null;
    }

    try {
        if (!token || token.length === 0) {
            log.debug(DEBUG.TOKEN_EMPTY);
            return null;
        }

        const userInfo = TokenParser.getTokenUserInfo(token);

        if (!userInfo) {
            log.debug(DEBUG.TOKEN_PARSE_FAILED + 'null user info');
            return null;
        }

        // Extract all fields from TokenUserInfo
        return {
            uid: userInfo.getUid(),
            aid: userInfo.getAid(),
            lid: userInfo.getLid(),
            lty: userInfo.getLty(),
            did: userInfo.getDid(),
            dty: userInfo.getDty(),
            exp: userInfo.getExp(),
            jti: userInfo.getJti(),
            rti: userInfo.getRti()
        };
    } catch (e) {
        log.error(ERROR.TOKEN_PARSE_FAILED + e.message);
        log.error('Stack trace: ' + e.stack);
        return null;
    }
}



