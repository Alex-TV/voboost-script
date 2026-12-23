import { Logger } from '../lib/logger.js';
import { INFO, DEBUG, ERROR } from './adas-activation-log.js';
import { runAgent, getAndroidContext } from '../lib/utils.js';

const logger = new Logger('adas-activation-mod');

const MANAGER_CLASS =
    'com.qinggan.app.vehiclesetting.fragments.driveassistance.adas.DriveAssistanceAdasStatusManager';

// The real activation is a CAN-bus write inside sendAdasSubStatusToADCU(true), reached only when
// DriveAssistanceAdasStatusManager runs a subscribe query. That normally happens on manager
// construction / ContentObserver change / login event, so the passive hooks below activate
// unreliably (and never when the manager was built before injection, since the stock provider
// returns null on this car). Re-trigger the query on a short schedule so it also fires once
// CAN/TSP are ready, instead of waiting for the app to ask.
const ACTIVATION_DELAYS_MS = [0, 1500, 4000, 8000];

let BaiduProviderUtil = null;
let DriveAssistanceAdasStatusManager = null;

function doQuerySubscribeInfoHook() {
    try {
        BaiduProviderUtil.doQuerySubscribeInfo.implementation = function (/* unused */) {
            return '{"expireStatus":"0","isMqtt":true,"remainDays":"30","subscriptionStatus":"1"}';
        };
    } catch (e) {
        logger.error(`${ERROR.SUBSCRIBE_INFO} ${e.message}`);
        logger.error(e.stack);
    }
}

function doQueryNOALearnInfoHook() {
    try {
        BaiduProviderUtil.doQueryNOALearnInfo.implementation = function (/* unused */) {
            return '1';
        };
    } catch (e) {
        logger.error(`${ERROR.NOA_LEARN_INFO} ${e.message}`);
        logger.error(e.stack);
    }
}

function obtainManager(context) {
    const K = DriveAssistanceAdasStatusManager;
    // instance(Context) is a static factory; a private static field of the same name also exists.
    // Frida normally exposes the method as callable, but fall back to the field via reflection so
    // we still reach an already-created singleton if the field shadows the method.
    if (typeof K.instance === 'function') {
        return K.instance(context);
    }
    if (K.instance && typeof K.instance.overload === 'function') {
        return K.instance.overload('android.content.Context').call(K, context);
    }
    const field = K.class.getDeclaredField('instance');
    field.setAccessible(true);
    const value = field.get(null);
    if (value) {
        return Java.cast(value, K);
    }
    throw new Error('DriveAssistanceAdasStatusManager.instance unavailable');
}

function triggerActivation(attempt) {
    try {
        const context = getAndroidContext(logger);
        if (!context) {
            throw new Error('application context unavailable');
        }
        const manager = obtainManager(context);
        manager.asyncQueryAllAdasStatus();
        logger.info(`${INFO.ACTIVATION_TRIGGERED} (attempt ${attempt})`);
    } catch (e) {
        logger.error(`${ERROR.ACTIVATION_TRIGGER} ${e.message}`);
    }
}

function scheduleActivation() {
    ACTIVATION_DELAYS_MS.forEach((delay, index) => {
        setTimeout(() => {
            Java.perform(() => triggerActivation(index + 1));
        }, delay);
    });
}

function init() {
    BaiduProviderUtil = Java.use(
        'com.qinggan.app.vehiclesetting.fragments.driveassistance.adas.BaiduProviderUtil'
    );
    DriveAssistanceAdasStatusManager = Java.use(MANAGER_CLASS);
}

function main() {
    logger.info(INFO.STARTING);

    init();
    doQuerySubscribeInfoHook();
    doQueryNOALearnInfoHook();
    scheduleActivation();

    logger.info(INFO.STARTED);
}

runAgent(main);
