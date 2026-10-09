import { Logger } from '../lib/logger.js';
import { INFO, DEBUG, ERROR } from './vehicle-setting-mod-log.js';
import {
    VEHICLE_SETTINGS_TYPE,
    runAgent,
    saveUserConfig,
    loadUserConfig,
    getAndroidContext,
    ensureUserSettings,
    setVehicleSettings,
    setDeviceSetting,
    resolveCurrentAccountId,
} from '../lib/utils.js';

const logger = new Logger('vehicle-setting-mod');

let Response = null;
let RestResponse = null;
let TspManager = null;
let RestError = null;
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
        logger.error(ERROR.SETTINGS_FAILED + 'failCallback: ' + e.message);
    }
}

function currentAccountId() {
    const aid = resolveCurrentAccountId(logger);
    if (aid) {
        logger.debug(DEBUG.ACCOUNT_ID + aid);
    } else {
        logger.debug(DEBUG.SKIP_NO_ACCOUNT);
    }
    return aid;
}

function hookAddUserSettingPreference() {
    try {
        TspManager.addUserSettingPreference.overload(
            'java.lang.String',
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (_deviceType, type, content, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'addUserSettingPreference type=' + type);
            try {
                const accountId = currentAccountId();
                if (!accountId) {
                    failCallback(callback, 'no current user');
                    return;
                }
                let userData = loadUserConfig(accountId, logger) || {
                    account_id: accountId,
                    user_id: accountId,
                };
                ensureUserSettings(userData);
                if (type === VEHICLE_SETTINGS_TYPE) {
                    setVehicleSettings(userData, content);
                } else {
                    userData.settings[type] =
                        typeof content === 'string' ? JSON.parse(content) : content;
                }
                userData.updated_at = new Date().toISOString();
                saveUserConfig(accountId, userData, logger);
                logger.info(INFO.SETTINGS_SAVED + accountId + ' type=' + type);
                const bean = createBaseBeanSuccess();
                callback.success(bean, createRestPair(bean));
            } catch (e) {
                logger.error(ERROR.SETTINGS_FAILED + e.message);
                failCallback(callback, e.message);
            }
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'addUserSettingPreference');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'addUserSettingPreference: ' + e.message);
    }
}

function hookGetNewUserSettingPreference() {
    try {
        TspManager.getNewUserSettingPreference.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (deviceType, type, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'getNewUserSettingPreference type=' + type);
            try {
                const accountId = currentAccountId();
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
                if (settings[type]) {
                    const contentString =
                        typeof settings[type] === 'string'
                            ? settings[type]
                            : JSON.stringify(settings[type]);
                    contentBean.setContent(contentString);
                    logger.info(INFO.SETTINGS_LOADED + accountId + ' type=' + type);
                } else {
                    contentBean.setContent('{}');
                    logger.debug(DEBUG.EMPTY_SETTINGS);
                }
                contentBean.setSid(0);
                bean.getData().add(contentBean);
                callback.success(bean, createRestPair(bean));
            } catch (e) {
                logger.error(ERROR.SETTINGS_FAILED + e.message);
                failCallback(callback, e.message);
            }
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'getNewUserSettingPreference');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'getNewUserSettingPreference: ' + e.message);
    }
}

function hookGetUserSettingPreference() {
    try {
        TspManager.getUserSettingPreference.overload(
            'java.lang.String',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (_deviceType, type, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'getUserSettingPreference type=' + type);
            try {
                const accountId = currentAccountId();
                if (!accountId) {
                    failCallback(callback, 'no current user');
                    return;
                }
                const userData = loadUserConfig(accountId, logger) || {};
                const settings = userData.settings || {};
                const UserSettingResp = Java.use('com.qinggan.tsp.models.setting.UserSettingResp');
                const Data = Java.use('com.qinggan.tsp.models.setting.UserSettingResp$Data');
                const UserSetting = Java.use(
                    'com.qinggan.tsp.models.setting.UserSettingResp$UserSetting'
                );
                const resp = UserSettingResp.$new();
                const data = Data.$new();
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
        logger.debug(DEBUG.HOOK_INSTALLED + 'getUserSettingPreference');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'getUserSettingPreference: ' + e.message);
    }
}

function hookAddUserDeviceSettingPreference() {
    try {
        TspManager.addUserDeviceSettingPreference.overload(
            'java.lang.String',
            'int',
            'java.lang.String',
            'com.qinggan.tsp.restmiddle.RestCallback'
        ).implementation = function (deviceId, type, value, callback) {
            logger.debug(DEBUG.HOOK_INSTALLED + 'addUserDeviceSettingPreference');
            try {
                const accountId = currentAccountId();
                if (!accountId) {
                    failCallback(callback, 'no current user');
                    return;
                }
                let userData = loadUserConfig(accountId, logger) || {
                    account_id: accountId,
                };
                setDeviceSetting(userData, deviceId, type, value);
                saveUserConfig(accountId, userData, logger);
                logger.info(INFO.SETTINGS_SAVED + accountId + ' device=' + deviceId);
                const bean = createBaseBeanSuccess();
                callback.success(bean, createRestPair(bean));
            } catch (e) {
                failCallback(callback, e.message);
            }
        };
        logger.debug(DEBUG.HOOK_INSTALLED + 'addUserDeviceSettingPreference');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'addUserDeviceSettingPreference: ' + e.message);
    }
}

function init() {
    Response = Java.use('retrofit2.Response');
    RestResponse = Java.use('com.qinggan.tsp.restmiddle.RestResponse');
    TspManager = Java.use('com.qinggan.tsp.TspManager');
    RestError = Java.use('com.qinggan.tsp.restmiddle.RestError');
    context = getAndroidContext(logger);
    if (!context) {
        logger.error(ERROR.CONTEXT_GET_FAILED);
    }
}

function main() {
    logger.info(INFO.STARTING);
    init();
    hookAddUserSettingPreference();
    hookGetNewUserSettingPreference();
    hookGetUserSettingPreference();
    hookAddUserDeviceSettingPreference();
    logger.info(INFO.STARTED);
}

runAgent(main);
