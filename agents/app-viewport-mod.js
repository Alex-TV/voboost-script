import { Logger } from '../lib/logger.js';
import { INFO, DEBUG, ERROR } from './app-viewport-log.js';

import {
    LANGUAGE_CONFIG_PATH,
    APP_VIEWPORT_CONFIG_PATH,
    loadConfig,
    runAgent,
    setFieldValue,
    getFieldValue,
} from '../lib/utils.js';

const logger = new Logger('app-viewport-mod');

let SystemProperties = null;
let Rect = null;
let ActivityRecord = null;
let Configuration = null;
let Locale = null;

let config = null;
let currentLocale = null;

// 2. Константы для отступов
const PADDING_VALUES = {
    left: 145,
    up: 45,
    none: 0,
};

const SCREEN_LIFT_PROPERTY = 'persist.qg.canbus.bcm_screenAutoLiftFdb';

// Sent by the head unit (ScreenLiftUtils.notifyScreenLift) when the screen is lowered or raised
const SCREEN_LIFT_ACTION = 'action.qg.layout.changed';
const SCREEN_LIFT_TEST_ACTION = 'ru.voboost.viewport.TEST';

// Moves and screen lift changes come as events; this check only backs up a missed one (remove after real use)
const FALLBACK_CHECK_MS = 10000;

// Virtual displays of the instrument cluster: apps there keep the whole display unless "cluster" is configured
const CLUSTER_DISPLAY_PREFIX = 'Cluster-';

// Virtual display of the launcher map card: apps there keep the whole display unless "widget" is configured
const WIDGET_DISPLAY_NAME = 'widget';

// Configuration.DENSITY_DPI_UNDEFINED: density of the display
const DENSITY_DPI_UNDEFINED = 0;
const ORIENTATION_LANDSCAPE = 2;

// Configuration.SMALLEST_SCREEN_WIDTH_DP_UNDEFINED: smallest width of the display
const SMALLEST_WIDTH_UNDEFINED = 0;

// Activities of configured apps by hash code: { activityRecord, displayId } of the last applied settings.
// Re-applied when they move to another display or the screen is lowered or raised
const trackedRecords = new Map();
let lastScreenLift = null;

// 3. Функция получения текущего состояния экрана
function getScreenLiftState() {
    return SystemProperties.get(SCREEN_LIFT_PROPERTY) || '2';
}

/**
 * Screen type of a display for the app config.
 * @param {number} displayId - Display id
 * @param {string} displayName - Display name
 * @returns {string} 'main', 'second', 'cluster' or 'widget'
 */
export function getScreenType(displayId, displayName) {
    if (displayId === 0) return 'main';
    if (displayName && displayName.startsWith(CLUSTER_DISPLAY_PREFIX)) return 'cluster';
    if (displayName === WIDGET_DISPLAY_NAME) return 'widget';
    return 'second';
}

/**
 * App bounds on the head unit screen.
 * @param {string[]} padding - Paddings from the app config ('left', 'up')
 * @param {string} screenLift - Screen lift state: '1' lowered, '2' raised
 * @returns {number[]} left, top, right, bottom
 */
export function getAppBounds(padding, screenLift) {
    const left = padding.includes('left') ? PADDING_VALUES.left : PADDING_VALUES.none;
    const top = padding.includes('up') ? PADDING_VALUES.up : PADDING_VALUES.none;
    let bottom = 1080;

    // Корректировка высоты в зависимости от состояния экрана
    if (screenLift === '1') {
        bottom = 530; // Экран опущен
    } else if (screenLift === '2') {
        bottom = 720; // Экран поднят
    }

    return [left, top, 1920, bottom];
}

/**
 * Whether the settings of a tracked activity must be applied again.
 * @param {number} appliedDisplayId - Display of the last applied settings
 * @param {number} displayId - Current display of the activity
 * @param {boolean} screenLiftChanged - Screen lowered or raised since the last check
 * @returns {boolean} True to apply again
 */
export function needsReapply(appliedDisplayId, displayId, screenLiftChanged) {
    return screenLiftChanged || appliedDisplayId !== displayId;
}

/**
 * Viewport of the app on a cluster display from its optional "cluster" config:
 * { "bounds": [left, top, right, bottom], "scale": 1.0, "dpi": 160 }.
 * Without bounds the app gets the whole display at scale 1.
 * @param {object} appConfig - App config
 * @returns {{bounds: number[]|null, scale: number, dpi: number}} Viewport
 */
export function getClusterViewport(appConfig) {
    const cluster = appConfig.cluster || {};
    const bounds =
        Array.isArray(cluster.bounds) && cluster.bounds.length === 4 ? cluster.bounds : null;
    return {
        bounds,
        scale: bounds && cluster.scale ? cluster.scale : 1.0,
        dpi: cluster.dpi || DENSITY_DPI_UNDEFINED,
    };
}

/**
 * Viewport of the app on a head unit screen.
 * @param {object} appConfig - App config
 * @param {string} screenLift - Screen lift state
 * @returns {{bounds: number[], scale: number, dpi: number}} Viewport
 */
/**
 * Viewport of the app on the map card display from its optional "widget" config:
 * { "scale": 1.0, "dpi": 160 }. The app always gets the whole display.
 * @param {object} appConfig - App config
 * @returns {{bounds: null, scale: number, dpi: number}} Viewport
 */
export function getWidgetViewport(appConfig) {
    const widget = appConfig.widget || {};
    return {
        bounds: null,
        scale: widget.scale || 1.0,
        dpi: widget.dpi || DENSITY_DPI_UNDEFINED,
    };
}

export function getScreenViewport(appConfig, screenLift) {
    return {
        bounds: getAppBounds(appConfig.padding, screenLift),
        scale: appConfig.scale,
        dpi: appConfig.dpi || DENSITY_DPI_UNDEFINED,
    };
}

/**
 * Smallest width of the app on every display from its optional "smallest_width" config (dp).
 * Apps that do not handle smallestScreenSize changes (Yandex Maps) are relaunched on moves between displays
 * whose smallest widths are on the two sides of a resource threshold (sw600dp, sw720dp): one fixed value
 * keeps the activity alive.
 * @param {object} appConfig - App config
 * @returns {number} Smallest width in dp, 0 for the one of the display
 */
export function getSmallestWidth(appConfig) {
    return appConfig.smallest_width || SMALLEST_WIDTH_UNDEFINED;
}

function createLocale(languageConfig) {
    if (languageConfig.language === 'RU') return Locale.$new('ru', 'RU');
    if (languageConfig.language === 'EU') return Locale.$new('en', 'US');
    return Locale.$new('en', 'US');
}

// Bounds and scale are read by ActivityRecord.getBounds() and the window scale. DPI, orientation and locale go
// to the requested override configuration: the resolved one is rebuilt from the display on every change
function applyViewport(activityRecord, viewport, appConfig) {
    const bounds = viewport.bounds ? Rect.$new(...viewport.bounds) : null;
    setFieldValue(activityRecord, 'mSizeCompatBounds', bounds);
    setFieldValue(activityRecord, 'mSizeCompatScale', viewport.scale);

    const override = Configuration.$new();
    override.setTo(activityRecord.getRequestedOverrideConfiguration());
    setFieldValue(override, 'densityDpi', viewport.dpi);
    setFieldValue(override, 'orientation', ORIENTATION_LANDSCAPE); // Landscape всегда
    setFieldValue(override, 'smallestScreenWidthDp', getSmallestWidth(appConfig));
    override.setLocale(currentLocale);
    activityRecord.onRequestedOverrideConfigurationChanged(override);
}

// 4. Основная функция применения настроек к приложению
function applyAppSettings(activityRecord, displayContent) {
    try {
        const packageName = getFieldValue(activityRecord, 'packageName');

        // Reread: the viewport can be tuned on the car without restarting system_server
        config = loadConfig(APP_VIEWPORT_CONFIG_PATH, logger) || config;

        // Поиск настроек для приложения
        const appConfig = config.apps.find((app) => app.package === packageName);
        if (!appConfig) return; // Пропускаем приложения не из конфига

        const displayId = displayContent.getDisplayId();
        const displayName = displayContent.getDisplayInfo().name.value;
        const currentDisplay = getScreenType(displayId, displayName);

        const key = activityRecord.hashCode();
        const tracked = trackedRecords.get(key);
        if (tracked) {
            tracked.displayId = displayId;
        } else {
            trackedRecords.set(key, { activityRecord: Java.retain(activityRecord), displayId });
        }

        if (currentDisplay === 'cluster') {
            applyViewport(activityRecord, getClusterViewport(appConfig), appConfig);
            logger.info(`${INFO.APPLIED_SETTINGS} ${packageName} on ${displayName}`);
            return;
        }

        if (currentDisplay === 'widget') {
            applyViewport(activityRecord, getWidgetViewport(appConfig), appConfig);
            logger.info(`${INFO.APPLIED_SETTINGS} ${packageName} on ${displayName}`);
            return;
        }

        // Проверка разрешенных экранов
        if (!appConfig.screen.includes(currentDisplay)) return;

        applyViewport(
            activityRecord,
            getScreenViewport(appConfig, getScreenLiftState()),
            appConfig
        );

        logger.info(`${INFO.APPLIED_SETTINGS} ${packageName} on ${currentDisplay}`);
    } catch (e) {
        logger.error(`${ERROR.APPLYING_SETTINGS} ${e.message}`);
        logger.error(e.stack);
    }
}

// On task moves between displays the firmware part of the original method (focus to the stack behind) throws:
// IllegalStateException "Failed to find a stack behind" (move to a cluster display) or NullPointerException in
// moveFocusableActivityToTop (move back). The exception is swallowed as the agent always did, and the settings
// are applied anyway. First attach: right here; moves of tracked activities: right after the move
function onDisplayChangedHook() {
    ActivityRecord.onDisplayChanged.overload(
        'com.android.server.wm.DisplayContent'
    ).implementation = function (displayContent) {
        try {
            // Вызов оригинального метода
            this.onDisplayChanged.call(this, displayContent);
        } catch (e) {
            logger.debug(`${DEBUG.ORIGINAL_FAILED} ${e.message}`);
        }

        try {
            if (trackedRecords.has(this.hashCode())) {
                scheduleReapply();
            } else {
                applyAppSettings(this, displayContent);
            }
        } catch (e) {
            logger.error(`${ERROR.HOOK} ${e.message}`);
            logger.error(e.stack);
        }
    };
}

// Apps that request portrait (VPN clients) get the task narrowed to the portrait aspect of the display that can not
// rotate: 720 * 720 / 1920 = 270 px in the middle. Configured apps keep the whole display, their viewport does the rest
function computeFullscreenBoundsHook() {
    const Task = Java.use('com.android.server.wm.Task');
    Task.computeFullscreenBounds.implementation = function (
        outBounds,
        refActivity,
        parentBounds,
        parentOrientation
    ) {
        this.computeFullscreenBounds(outBounds, refActivity, parentBounds, parentOrientation);
        if (outBounds.isEmpty()) return;

        try {
            const activity = refActivity || this.getTopNonFinishingActivity(false);
            if (activity === null) return;
            const packageName = getFieldValue(activity, 'packageName');
            if (!config.apps.some((app) => app.package === packageName)) return;

            outBounds.setEmpty();
            logger.info(`${INFO.PORTRAIT_UNLOCKED} ${packageName}`);
        } catch (e) {
            logger.error(`${ERROR.HOOK} ${e.message}`);
            logger.error(e.stack);
        }
    };
}

// The letterbox around bounds smaller than the display registers its touch interceptors on the display of its
// creation and is kept on display changes: after a move to the cluster it eats touches of the head unit screen
// (launcher side panel). Removed like ActivityRecord does it on removal; the system creates it again on layout
function removeLetterbox(activityRecord) {
    const letterbox = getFieldValue(activityRecord, 'mLetterbox');
    if (letterbox === null || letterbox === undefined) return;
    letterbox.destroy();
    setFieldValue(activityRecord, 'mLetterbox', null);
}

// Applies the settings again to tracked activities moved to another display (all of them on a screen lift).
// Called with the window manager lock held or takes it
function reapplyTracked(screenLiftChanged) {
    for (const [key, tracked] of trackedRecords) {
        const activityRecord = tracked.activityRecord;
        const displayContent = activityRecord.getDisplayContent();
        if (getFieldValue(activityRecord, 'finishing') || displayContent === null) {
            trackedRecords.delete(key);
            continue;
        }

        const displayId = displayContent.getDisplayId();
        if (!needsReapply(tracked.displayId, displayId, screenLiftChanged)) {
            continue;
        }

        const lock = activityRecord.mAtmService.value.mGlobalLock.value;
        Java.synchronized(lock, () => {
            if (displayId !== tracked.displayId) {
                removeLetterbox(activityRecord);
            }
            applyAppSettings(activityRecord, displayContent);
            // Not called by the system here: report the new configuration and lay the window out again
            activityRecord.ensureActivityConfiguration(0, true);
            activityRecord.mWmService.value.mWindowPlacerLocked.value.requestTraversal();
        });
    }
}

function onScreenLift(screenLift) {
    if (screenLift === lastScreenLift) return;
    lastScreenLift = screenLift;
    logger.debug(`${DEBUG.SCREEN_LIFT} ${screenLift}`);
    reapplyTracked(true);
}

// One move changes the display of the task and all its activities: one check after the move
function scheduleReapply() {
    if (reapplyPending) return;
    reapplyPending = true;
    setTimeout(reapplyMoved, 0);
}

let reapplyPending = false;

function reapplyMoved() {
    reapplyPending = false;
    Java.perform(() => {
        try {
            reapplyTracked(false);
        } catch (e) {
            logger.error(`${ERROR.CHECK} ${e.message}`);
            logger.error(e.stack);
        }
    });
}

// The receiver runs on the system_server main thread: a missing onReceive (AbstractMethodError) kills the whole
// system. Frida needs the signature of a superclass method, and the receiver is registered only after a test call
// went through it; otherwise the screen lift is left to the fallback check
function registerScreenLiftReceiver() {
    const BroadcastReceiver = Java.use('android.content.BroadcastReceiver');
    const IntentFilter = Java.use('android.content.IntentFilter');
    const Intent = Java.use('android.content.Intent');
    const ScreenLiftReceiver = Java.registerClass({
        name: 'ru.voboost.viewport.ScreenLiftReceiver',
        superClass: BroadcastReceiver,
        methods: {
            onReceive: [
                {
                    returnType: 'void',
                    argumentTypes: ['android.content.Context', 'android.content.Intent'],
                    implementation(context, intent) {
                        try {
                            if (intent.getAction() !== SCREEN_LIFT_ACTION) return;
                            const type = intent.getIntExtra('type', -1);
                            onScreenLift(type > 0 ? String(type) : getScreenLiftState());
                        } catch (e) {
                            logger.error(`${ERROR.CHECK} ${e.message}`);
                            logger.error(e.stack);
                        }
                    },
                },
            ],
        },
    });
    const context = Java.use('android.app.ActivityThread')
        .currentActivityThread()
        .getSystemContext();
    const receiver = ScreenLiftReceiver.$new();
    try {
        receiver.onReceive(context, Intent.$new(SCREEN_LIFT_TEST_ACTION));
    } catch (e) {
        logger.error(`${ERROR.RECEIVER} ${e.message}`);
        return;
    }
    context.registerReceiver(receiver, IntentFilter.$new(SCREEN_LIFT_ACTION));
    logger.info(INFO.RECEIVER_REGISTERED);
}

function fallbackCheck() {
    Java.perform(() => {
        try {
            const screenLift = getScreenLiftState();
            if (screenLift !== lastScreenLift) {
                logger.debug(`${DEBUG.FALLBACK} ${screenLift}`);
                onScreenLift(screenLift);
            } else {
                reapplyTracked(false);
            }
        } catch (e) {
            logger.error(`${ERROR.CHECK} ${e.message}`);
            logger.error(e.stack);
        }
    });
}

function init() {
    SystemProperties = Java.use('android.os.SystemProperties');
    Rect = Java.use('android.graphics.Rect');
    ActivityRecord = Java.use('com.android.server.wm.ActivityRecord');
    Configuration = Java.use('android.content.res.Configuration');
    Locale = Java.use('java.util.Locale');
}

function main() {
    logger.info(INFO.STARTING);

    init();

    config = loadConfig(APP_VIEWPORT_CONFIG_PATH, logger);

    // Config is required for this agent
    if (!config) {
        logger.error(ERROR.CONFIG_NOT_AVAILABLE);
        return;
    }

    // Load language config with full parameter support
    // Priority: 1) params.config, 2) params.configPath, 3) LANGUAGE_CONFIG_PATH
    const languageConfig = loadConfig(LANGUAGE_CONFIG_PATH, logger);
    currentLocale = createLocale(languageConfig);

    onDisplayChangedHook();
    computeFullscreenBoundsHook();

    lastScreenLift = getScreenLiftState();
    registerScreenLiftReceiver();
    setInterval(fallbackCheck, FALLBACK_CHECK_MS);

    logger.info(INFO.STARTED);
}

runAgent(main);
