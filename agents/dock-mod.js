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

// Helper of the voboost-dock app in com.qinggan.systemui (system uid): closes apps, which the dock cannot do itself.
// The climate panel is not hooked: the show/hide hooks caught the first panel only, a heap scan for it crashed
// SystemUI (see voboost-dock README)
export const CLOSE_ACTION = 'ru.voboost.dock.CLOSE_APP';
const CLOSE_EXTRA_PACKAGE = 'package';
const CLOSE_TEST_ACTION = 'ru.voboost.dock.TEST';

let Intent = null;
let UserHandle = null;

let context = null;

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
    Intent = Java.use('android.content.Intent');
    UserHandle = Java.use('android.os.UserHandle');
}

function main() {
    logger.info(INFO.STARTING);

    init();

    scheduleOnMainThreadSafe(() => {
        context = getAndroidContext(logger);
        if (context) registerCommandReceiver();
    }, logger);

    logger.info(INFO.STARTED);
}

runAgent(main);
