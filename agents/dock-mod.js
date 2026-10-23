import { Logger } from '../lib/logger.js';
import { INFO, DEBUG, ERROR } from './dock-log.js';

import {
    APP_CONFIG_PATH,
    runAgent,
    getFieldValue,
    loadConfig,
    scheduleOnMainThreadSafe,
    getAndroidContext,
} from '../lib/utils.js';

const logger = new Logger('dock-mod');

// Helper of the voboost-dock app in com.qinggan.systemui (system uid): reports the climate panel, which the dock
// hides for, and closes apps, which the dock cannot do itself
const DOCK_PACKAGE = 'ru.voboost.dock';

// The climate panel at the bottom of the main screen, shown for 3 s on climate changes; there is no broadcast for it
export const CLIMATE_ACTION = 'ru.voboost.dock.CLIMATE_PANEL';
const CLIMATE_EXTRA_VISIBLE = 'visible';

export const CLOSE_ACTION = 'ru.voboost.dock.CLOSE_APP';
const CLOSE_EXTRA_PACKAGE = 'package';
const CLOSE_TEST_ACTION = 'ru.voboost.dock.TEST';

let AirConditionView = null;
let Intent = null;
let UserHandle = null;

let context = null;
let climateVisible = false;

/**
 * Whether the dock may close the app: only third-party apps of apps-config.json, never Voboost itself.
 *
 * @param {Object|null} appsConfig - parsed apps-config.json
 * @param {string|null} packageName - app to close
 * @returns {boolean} True to close
 */
export function isClosable(appsConfig, packageName) {
    if (!packageName || packageName.startsWith('ru.voboost.')) return false;
    if (!appsConfig || !Array.isArray(appsConfig.apps)) return false;
    return appsConfig.apps.some((app) => app.package === packageName);
}

function sendClimateState(instance) {
    const visible = Boolean(getFieldValue(instance, 'isAdded'));
    if (visible === climateVisible || context === null) return;
    climateVisible = visible;
    const intent = Intent.$new(CLIMATE_ACTION);
    intent.setPackage(DOCK_PACKAGE);
    intent.putExtra(CLIMATE_EXTRA_VISIBLE, visible);
    context.sendBroadcastAsUser(intent, getFieldValue(UserHandle, 'CURRENT'));
    logger.debug(`${DEBUG.CLIMATE} ${visible}`);
}

function climatePanelHooks() {
    AirConditionView.show.implementation = function (type) {
        this.show(type);
        try {
            sendClimateState(this);
        } catch (e) {
            logger.error(`${ERROR.CLIMATE} ${e.message}`);
        }
    };
    AirConditionView.hide.implementation = function () {
        this.hide();
        try {
            sendClimateState(this);
        } catch (e) {
            logger.error(`${ERROR.CLIMATE} ${e.message}`);
        }
    };
}

function closeApp(packageName) {
    // Reread: the app list can change without restarting the agent
    if (!isClosable(loadConfig(APP_CONFIG_PATH, logger), packageName)) {
        logger.debug(`${DEBUG.CLOSE_REFUSED} ${packageName}`);
        return;
    }
    const activityManager = Java.cast(
        context.getSystemService('activity'),
        Java.use('android.app.ActivityManager')
    );
    activityManager.forceStopPackage(packageName);
    logger.info(`${INFO.CLOSED} ${packageName}`);
}

// The dock runs in the current user, SystemUI as system: receive from all users.
// Frida needs the signature of a superclass method, and the receiver is registered only after a test call
// went through it (see app-viewport-mod)
function registerCommandReceiver() {
    const BroadcastReceiver = Java.use('android.content.BroadcastReceiver');
    const IntentFilter = Java.use('android.content.IntentFilter');
    const CommandReceiver = Java.registerClass({
        name: 'ru.voboost.dock.CommandReceiver',
        superClass: BroadcastReceiver,
        methods: {
            onReceive: [
                {
                    returnType: 'void',
                    argumentTypes: ['android.content.Context', 'android.content.Intent'],
                    implementation(receiverContext, intent) {
                        try {
                            if (intent.getAction() !== CLOSE_ACTION) return;
                            closeApp(intent.getStringExtra(CLOSE_EXTRA_PACKAGE));
                        } catch (e) {
                            logger.error(`${ERROR.CLOSE} ${e.message}`);
                        }
                    },
                },
            ],
        },
    });
    const receiver = CommandReceiver.$new();
    try {
        receiver.onReceive(context, Intent.$new(CLOSE_TEST_ACTION));
    } catch (e) {
        logger.error(`${ERROR.RECEIVER} ${e.message}`);
        return;
    }
    context.registerReceiverAsUser(
        receiver,
        getFieldValue(UserHandle, 'ALL'),
        IntentFilter.$new(CLOSE_ACTION),
        null,
        null
    );
    logger.info(INFO.RECEIVER_REGISTERED);
}

function init() {
    AirConditionView = Java.use('com.qinggan.systemui.statusbar.views.AirConditionView');
    Intent = Java.use('android.content.Intent');
    UserHandle = Java.use('android.os.UserHandle');
}

function main() {
    logger.info(INFO.STARTING);

    init();

    climatePanelHooks();

    scheduleOnMainThreadSafe(() => {
        context = getAndroidContext(logger);
        if (context) registerCommandReceiver();
    }, logger);

    logger.info(INFO.STARTED);
}

runAgent(main);
