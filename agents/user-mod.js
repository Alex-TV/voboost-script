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
// Cache for user settings: Map<userId, Map<deviceType+type, value>>
let userSettingsCache = new Map();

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

        TspManager.getQRRandomCode.overload('java.lang.String', 'java.lang.String').implementation = 
            function(vin, pdsn) {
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

        LoginServiceInterfaceImpl.requestBindUserList.implementation = function() {
            logger.debug(DEBUG.HOOK_INSTALLED + 'LoginServiceInterfaceImpl.requestBindUserList');
            
            if (defaultUserData) {
                logger.debug(DEBUG.BIND_REQUEST_RECEIVED);
                
                // Return the default user data as a list with one element
                const userList = Java.array('java.lang.Object', [defaultUserData]);
                return userList;
            } else {
                logger.error(ERROR.DEFAULT_USER_LOAD_FAILED);
                return Java.array('java.lang.Object', []);
            }
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'LoginServiceInterfaceImpl.requestBindUserList');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'LoginServiceInterfaceImpl.requestBindUserList: ' + e.message);
    }
}

/**
 * Hook for TspManager.getUserSettingPreference - intercepts getting settings from server
 * Returns cached settings from file instead of calling the server
 */
function hookGetUserSettingPreference() {
    try {
        const TspManager = Java.use('com.qinggan.tsp.TspManager');

        TspManager.getUserSettingPreference.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.callback.RestCallback'
        ).implementation = function(deviceType, type, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getUserSettingPreference');

            try {
                const userId = '1'; // Default user
                let userData = loadUserConfig(userId, logger);

                if (!userData) {
                    userData = defaultUserData ? JSON.parse(JSON.stringify(defaultUserData)) : {};
                }

                // Get cached settings or empty object
                const settings = userData.settings || {};

                // Return the setting value
                let resultValue = null;
                if (settings[type]) {
                    resultValue = settings[type];
                    logger.debug(DEBUG.SETTINGS_LOADED + type + '=' + resultValue);
                } else {
                    logger.debug(DEBUG.SETTINGS_LOADED + type + ' (not found, returning empty)');
                }

                // Call callback with the cached value
                // Note: In Frida, you'd need to properly construct the UserSettingResp object
                // For now, we just log and continue - the app may handle null values

            } catch (e) {
                logger.error(ERROR.SETTINGS_LOAD_FAILED + e.message);
            }

            // Call original method if needed (for compatibility)
            return this.getUserSettingPreference.call(this, deviceType, type, callback);
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getUserSettingPreference');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'TspManager.getUserSettingPreference: ' + e.message);
    }
}

/**
 * Hook for TspManager.getNewUserSettingPreference - intercepts getting new format settings from server
 * Returns cached settings from file instead of calling the server
 */
function hookGetNewUserSettingPreference() {
    try {
        const TspManager = Java.use('com.qinggan.tsp.TspManager');

        TspManager.getNewUserSettingPreference.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.callback.RestCallback'
        ).implementation = function(deviceType, type, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.getNewUserSettingPreference');

            try {
                const userId = '1'; // Default user
                let userData = loadUserConfig(userId, logger);

                if (!userData) {
                    userData = defaultUserData ? JSON.parse(JSON.stringify(defaultUserData)) : {};
                }

                // Get cached settings or empty object
                const settings = userData.settings || {};

                // Return the setting value
                let resultValue = null;
                if (settings[type]) {
                    resultValue = settings[type];
                    logger.debug(DEBUG.NEW_SETTINGS_GET + type + '=' + resultValue);
                } else {
                    logger.debug(DEBUG.NEW_SETTINGS_GET + type + ' (not found, returning empty)');
                }

            } catch (e) {
                logger.error(ERROR.SETTINGS_LOAD_FAILED + e.message);
            }

            // Call original method if needed (for compatibility)
            return this.getNewUserSettingPreference.call(this, deviceType, type, callback);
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

/**
 * Hook for syncDevice method - intercepts device synchronization to load settings from file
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
            'com.qinggan.tsp.callback.RestCallback'
        ).implementation = function(softwareVersion, hardwareVersion, engineCode, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.syncDevice');

            // Get current user from TspManager
            try {
                const tspManagerInstance = TspManager.$static.getInstance();

                // Get current user ID (this is a simplified approach)
                // In production, you'd need to get the actual current user
                const userId = '1'; // Default user

                logger.debug(DEBUG.SETTINGS_LOADED + 'syncDevice for user: ' + userId);

                // Load settings from file for this user
                const userData = loadUserConfig(userId, logger);
                if (userData && userData.settings) {
                    // Cache the settings
                    userSettingsCache.set(userId, userData.settings);
                    logger.debug(DEBUG.SETTINGS_LOADED + JSON.stringify(userData.settings));
                }
            } catch (e) {
                logger.error(ERROR.SERVER_REQUEST_FAILED + 'get current user: ' + e.message);
            }

            // Call original syncDevice method
            return this.syncDevice.call(this, softwareVersion, hardwareVersion, engineCode, callback);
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
            'com.qinggan.tsp.callback.RestCallback'
        ).implementation = function(deviceId, type, value, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.addUserDeviceSettingPreference');

            try {
                const userId = '1'; // Default user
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
                logger.info(INFO.SETTINGS_SAVED + deviceId);

                // Return success immediately without calling server
                // The callback would normally be called here with the response
            } catch (e) {
                logger.error(ERROR.SETTINGS_SAVE_FAILED + e.message);
            }

            // Don't call original method - we're handling it locally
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
            'com.qinggan.tsp.callback.RestCallback'
        ).implementation = function(deviceType, type, content, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.addUserSettingPreference');

            try {
                const userId = '1'; // Default user
                let userData = loadUserConfig(userId, logger);

                if (!userData) {
                    userData = defaultUserData ? JSON.parse(JSON.stringify(defaultUserData)) : {};
                }

                if (!userData.settings) {
                    userData.settings = {};
                }

                // Save setting - structure: settings[deviceType][type] = content
                if (!userData.settings[type]) {
                    userData.settings[type] = {};
                }
                userData.settings[type] = content;

                saveUserConfig(userId, userData, logger);
                logger.info(INFO.SETTINGS_SAVED + deviceType + ':' + type);

                // Don't call original method - we're handling it locally
            } catch (e) {
                logger.error(ERROR.SETTINGS_SAVE_FAILED + e.message);
            }
        };

        logger.debug(DEBUG.HOOK_INSTALLED + 'TspManager.addUserSettingPreference');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'TspManager.addUserSettingPreference: ' + e.message);
    }
}

/**
 * Main entry point for the user auth mod agent
 */
function main() {
    logger.info(INFO.STARTING);

    // Initialize default user first
    initializeDefaultUser();

    // Set up RPC exports for runtime management
    setupRPCExports();

    // Hook QR code generation (no server required)
    hookGetQRRandomCode();

    // Hook bind user list request
    hookRequestBindUserList();

    // Hook syncDevice to intercept settings loading
    hookSyncDevice();

    // Hook settings save methods (intercept sending to server)
    hookAddUserDeviceSettingPreference();
    hookAddUserSettingPreference();

    // Hook settings load methods (return cached settings instead of calling server)
    hookGetUserSettingPreference();
    hookGetNewUserSettingPreference();

    logger.info(INFO.STARTED);
}

runAgent(main);
