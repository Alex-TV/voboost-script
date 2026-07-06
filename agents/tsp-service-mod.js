import { Logger } from '../lib/logger.js';
import { DEBUG, INFO, ERROR } from './tsp-service-mod-log.js';
import {
    saveUserConfig,
    loadUserConfig,
    getCurrentAccountId,
    USER_CONFIG_DIR,
} from '../lib/utils.js';

const logger = new Logger('tsp-service-mod');
let RefreshTokenUtils = null;
let ActivityThread = null;
let TspManager = null;
let Response = null;
let RestResponse = null;

function forceIsTspConnectTrue() {
    const BooleanClass = Java.use('java.lang.Boolean');
    RefreshTokenUtils.isTspConnect.value = BooleanClass.$new(true);
    logger.debug(DEBUG.FORCE_TRUE + 'isTspConnect forced to true');
}

function hookSetTspConnect() {
    try {
        RefreshTokenUtils.setTspConnect.implementation = function (isConnected) {
            const BooleanClass = Java.use('java.lang.Boolean');
            this.isTspConnect.value = BooleanClass.$new(true);
            logger.debug(DEBUG.HOOK + 'setTspConnect forced to true');
        };

        logger.debug(DEBUG.HOOK + 'SetTspConnect hooks installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'SetTspConnect: ' + e.message);
    }
}

function hookAutoLogin() {
    try {
        RefreshTokenUtils.autoLogin.overload('boolean', 'com.qinggan.tsp.models.auth.AuthLoginResponseItem')
            .implementation = function (isRefresh, item) {
                logger.debug(DEBUG.HOOK + 'autoLogin skipped (offline mode)');
            };
        logger.debug(DEBUG.HOOK + 'AutoLogi hooks installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'AutoLogi: ' + e.message);
    }
}

function hookRefreshToken() {
    try {
        RefreshTokenUtils.refreshToken.implementation = function () {
            logger.debug(DEBUG.HOOK + 'refreshToken skipped (offline mode)');
        };
        logger.debug(DEBUG.HOOK + 'RefreshToken hooks installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'RefreshToken: ' + e.message);
    }
}

// === TspManager hooks ===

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

            const RandomQRCodeResp = Java.use('com.qinggan.tsp.models.vcm.RandomQRCodeResp');
            const response = RandomQRCodeResp.$new();
            response.setRandomCode('123456');

            const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
            const headersBuilder = HeadersBuilder.$new();
            const mockHeaders = headersBuilder.build();
            const mockResponse = Response.success(response, mockHeaders);
            const restResp = RestResponse.$new(mockResponse);

            restCallback.success(response, restResp);
        };

        logger.debug(DEBUG.HOOK + 'TspManager.getQRRandomCode installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'getQRRandomCode: ' + e.message);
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
        };

        logger.debug(DEBUG.HOOK + 'TspManager.getTencentLoginQrCode installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'getTencentLoginQrCode: ' + e.message);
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

                restCallback.success(response, restResp);

            } catch (e) {
                logger.error(ERROR.SETTINGS_LOAD_FAILED + 'findAllBindUserList: ' + e.message);
            }
        };

        logger.debug(DEBUG.HOOK + 'TspManager.findAllBindUserList and findH97BindUserList installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'findAll/findH97BindUserList: ' + e.message);
    }
}

/**
 * Hook for TspManager.tencentPasswordLoginEncrypt - returns fake result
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

            const TencentLoginResult = Java.use('com.qinggan.tsp.models.vcm.TencentLoginResult');
            const DataBean = Java.use('com.qinggan.tsp.models.vcm.TencentLoginResult$DataBean');
            const UserInfoBean = Java.use('com.qinggan.tsp.models.vcm.TencentLoginResult$DataBean$UserInfoBean');

            const result = TencentLoginResult.$new();
            result.setStatusCode('0');
            result.setStatusMessage('success');

            const data = DataBean.$new();
            data.setAccesstoken('fake_access_token_' + Date.now());
            data.setRefreshtoken('fake_refresh_token_' + Date.now());
            data.setCookie('');

            const userInfo = UserInfoBean.$new();
            userInfo.setUid(1001);
            userInfo.setMobilePhone(phone);
            userInfo.setAid('local_001');
            userInfo.setNickName('User');
            userInfo.setUserName('User');

            data.setUserInfo(userInfo);
            result.setData(data);

            const HeadersBuilder = Java.use('okhttp3.Headers$Builder');
            const headersBuilder = HeadersBuilder.$new();
            const mockHeaders = headersBuilder.build();
            const mockResponse = Response.success(result, mockHeaders);
            const restResp = RestResponse.$new(mockResponse);

            callback.success(result, restResp);
        };

        logger.debug(DEBUG.HOOK + 'TspManager.tencentPasswordLoginEncrypt installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'tencentPasswordLoginEncrypt: ' + e.message);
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
        };

        logger.debug(DEBUG.HOOK + 'TspManager.syncDevice installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'syncDevice: ' + e.message);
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
            }
        };

        logger.debug(DEBUG.HOOK + 'TspManager.addUserDeviceSettingPreference installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'addUserDeviceSettingPreference: ' + e.message);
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

                if (!userData.settings[type]) {
                    userData.settings[type] = {};
                }
                userData.settings[type][deviceType] = content;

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
            }
        };

        logger.debug(DEBUG.HOOK + 'TspManager.addUserSettingPreference installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'addUserSettingPreference: ' + e.message);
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
                let resultValue = null;

                if (settings[type]) {
                    resultValue = settings[type];
                    logger.debug(DEBUG.SETTINGS_LOADED + type + '=' + JSON.stringify(resultValue) + ' for user=' + userId);
                } else {
                    logger.debug(DEBUG.SETTINGS_LOADED + type + ' (not found, returning empty) for user=' + userId);
                }

                // Build UserSettingResp
                const UserSettingResp = Java.use('com.qinggan.tsp.models.setting.UserSettingResp');
                const Data = Java.use('com.qinggan.tsp.models.setting.UserSettingResp$Data');
                const UserSetting = Java.use('com.qinggan.tsp.models.setting.UserSettingResp$UserSetting');

                const resp = UserSettingResp.$new();
                const data = Data.$new();
                const userSetting = UserSetting.$new();

                if (resultValue) {
                    userSetting.setContent(typeof resultValue === 'string' ? resultValue : JSON.stringify(resultValue));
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
            }
        };

        logger.debug(DEBUG.HOOK + 'TspManager.getUserSettingPreference installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'getUserSettingPreference: ' + e.message);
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
                let resultValue = null;

                if (settings[type]) {
                    resultValue = settings[type];
                    logger.debug(DEBUG.SETTINGS_LOADED + type + '=' + JSON.stringify(resultValue) + ' for user=' + userId);
                } else {
                    logger.debug(DEBUG.SETTINGS_LOADED + type + ' (not found, returning empty) for user=' + userId);
                }

                // Build TspNewDataCenterBean
                const TspNewDataCenterBean = Java.use('com.qinggan.tsp.models.setting.TspNewDataCenterBean');
                const ContentBean = Java.use('com.qinggan.tsp.models.setting.TspNewDataCenterBean$ContentBean');

                const bean = TspNewDataCenterBean.$new();
                bean.setData(Java.use('java.util.ArrayList').$new());

                const contentBean = ContentBean.$new();
                contentBean.setType(type);
                contentBean.setDeviceType(deviceType);

                if (resultValue) {
                    contentBean.setContent(typeof resultValue === 'string' ? resultValue : JSON.stringify(resultValue));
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
            }
        };

        logger.debug(DEBUG.HOOK + 'TspManager.getNewUserSettingPreference installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'getNewUserSettingPreference: ' + e.message);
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
            }
        };

        logger.debug(DEBUG.HOOK + 'TspManager.getAccountInfo installed');
    } catch (e) {
        logger.error(ERROR.HOOK_FAILED + 'getAccountInfo: ' + e.message);
    }
}

function init() {
    ActivityThread = Java.use('android.app.ActivityThread');
    RefreshTokenUtils = Java.use('com.qinggan.app.remote.utils.biz.RefreshTokenUtils');
    TspManager = Java.use('com.qinggan.tsp.TspManager');
    Response = Java.use('retrofit2.Response');
    RestResponse = Java.use('com.qinggan.tsp.restmiddle.RestResponse');

    const context = ActivityThread.currentApplication().getApplicationContext();
    // Force flag during initialization
    RefreshTokenUtils.getInstance(context).setTspConnect(true);
    logger.debug(DEBUG.INIT + 'setTspConnect(true) called in init');
}

function main() {
    logger.info(INFO.STARTING);
    init();

    hookSetTspConnect();
    hookAutoLogin();
    hookRefreshToken();

    // Hook TspManager methods
    hookGetQRRandomCode();
    hookGetTencentLoginQrCode();
    hookFindBindUserList();
    hookTencentPasswordLoginEncrypt();
    hookSyncDevice();
    hookAddUserDeviceSettingPreference();
    hookAddUserSettingPreference();
    hookGetUserSettingPreference();
    hookGetNewUserSettingPreference();
    hookQueryAccountInfo();

    logger.info(INFO.STARTED);
}

runAgent(main);
