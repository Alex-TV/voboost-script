import { Logger } from '../lib/logger.js';
import { DEBUG, INFO, ERROR } from './tsp-service-mod-log.js';

const logger = new Logger('tsp-service-mod');
let RefreshTokenUtils = null;
let ActivityThread = null;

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

function init() {
    ActivityThread = Java.use('android.app.ActivityThread');
    RefreshTokenUtils = Java.use('com.qinggan.app.remote.utils.biz.RefreshTokenUtils');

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
    hookAutoLogin();

    logger.info(INFO.STARTED);
}

runAgent(main);
