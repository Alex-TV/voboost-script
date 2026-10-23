import { Logger } from '../lib/logger.js';
import { INFO, DEBUG, ERROR } from './map-widget-log.js';

import {
    runAgent,
    getFieldValue,
    scheduleOnMainThreadSafe,
    getAndroidContext,
} from '../lib/utils.js';

const logger = new Logger('map-widget-mod');

// The map card of the home screen hosts a virtual display named "widget": stock Baidu Navi draws its map there.
// Without Baidu the launcher never creates it, so the agent does, and voboost-cluster-media moves the minimized
// navigation app onto it. Details: docs/MEDIA_CARD_AND_MAP_WIDGET.md
const WIDGET_DISPLAY_NAME = 'widget';
const WIDGET_DISPLAY_DPI = 160;

// PUBLIC | PRESENTATION | OWN_CONTENT_ONLY like the stock display; checked on the car: other apps can still be
// launched there
const WIDGET_DISPLAY_FLAGS = 11;

const CLUSTER_MEDIA_PACKAGE = 'ru.voboost.clustermedia';
const TAP_RECEIVER = 'ru.voboost.clustermedia.cluster.MapWidgetReceiver';
export const TAP_ACTION = 'ru.voboost.clustermedia.MAP_WIDGET_TAP';

// Sent by voboost-cluster-media when the navigation app comes to the display or leaves it
export const STATE_ACTION = 'ru.voboost.clustermedia.MAP_WIDGET_STATE';
const STATE_EXTRA_ACTIVE = 'active';
const STATE_TEST_ACTION = 'ru.voboost.mapwidget.TEST';

// Card tap listener lambda of MapWidgetManager.initView
const CLICK_METHOD = 'lambda$initView$6$MapWidgetManager';

const VIEW_VISIBLE = 0;
const VIEW_GONE = 8;

let MapWidgetManager = null;
let SurfaceCallback = null;
let Intent = null;
let ComponentName = null;
let UserHandle = null;

let manager = null;
let widgetDisplay = null;
let displaySize = null;
let appOnDisplay = false;

/**
 * What to do with the widget display for a new card surface.
 * The launcher recreates the card views (e.g. after HOME): a second display would be a second "widget",
 * so the one display follows the surface.
 *
 * @param {Object|null} size - current display size {width, height}, null if there is no display yet
 * @param {number} width - surface width
 * @param {number} height - surface height
 * @returns {string} 'create', 'resize' or 'set'
 */
export function surfaceAction(size, width, height) {
    if (size === null) return 'create';
    if (size.width !== width || size.height !== height) return 'resize';
    return 'set';
}

/**
 * Visibility of the card placeholder: hidden while the navigation app is on the display.
 *
 * @param {boolean} active - navigation app on the widget display
 * @returns {number} View visibility
 */
export function maskVisibility(active) {
    return active ? VIEW_GONE : VIEW_VISIBLE;
}

// With the Baidu map service connected the stock code owns the display
function isOwnCard(instance) {
    return instance !== null && !getFieldValue(instance, 'isServiceInit');
}

function rememberManager(instance) {
    if (manager === null || !instance.equals(manager)) {
        manager = Java.retain(instance);
    }
}

function updateMask() {
    if (!isOwnCard(manager)) return;
    try {
        const mask = getFieldValue(manager, 'widgetMaskLayout');
        if (mask !== null) mask.setVisibility(maskVisibility(appOnDisplay));
    } catch (e) {
        logger.error(`${ERROR.MASK} ${e.message}`);
    }
}

function onSurface(surface, width, height) {
    const action = surfaceAction(displaySize, width, height);
    if (action === 'create') {
        const displayManager = Java.cast(
            getFieldValue(manager, 'mContext').getSystemService('display'),
            Java.use('android.hardware.display.DisplayManager')
        );
        const display = displayManager.createVirtualDisplay
            .overload('java.lang.String', 'int', 'int', 'int', 'android.view.Surface', 'int')
            .call(
                displayManager,
                WIDGET_DISPLAY_NAME,
                width,
                height,
                WIDGET_DISPLAY_DPI,
                surface,
                WIDGET_DISPLAY_FLAGS
            );
        widgetDisplay = Java.retain(display);
        logger.info(`${INFO.DISPLAY_CREATED} ${widgetDisplay.getDisplay().getDisplayId()}`);
    } else {
        if (action === 'resize') widgetDisplay.resize(width, height, WIDGET_DISPLAY_DPI);
        widgetDisplay.setSurface(surface);
        logger.debug(`${DEBUG.SURFACE_SET} ${width}x${height}`);
    }
    displaySize = { width, height };
    updateMask();
}

function onSurfaceLost() {
    if (widgetDisplay === null) return;
    widgetDisplay.setSurface(null);
    logger.debug(DEBUG.SURFACE_LOST);
}

function registerSurfaceCallback() {
    SurfaceCallback = Java.registerClass({
        name: 'ru.voboost.mapwidget.SurfaceCallback',
        implements: [Java.use('android.view.SurfaceHolder$Callback')],
        methods: {
            surfaceCreated() {},
            surfaceChanged(holder, format, width, height) {
                try {
                    onSurface(holder.getSurface(), width, height);
                } catch (e) {
                    logger.error(`${ERROR.SURFACE} ${e.message}`);
                }
            },
            surfaceDestroyed() {
                try {
                    onSurfaceLost();
                } catch (e) {
                    logger.error(`${ERROR.SURFACE} ${e.message}`);
                }
            },
        },
    });
}

// The stock surface callback is added only with Baidu connected (isServiceInit)
function attachToCard(instance) {
    rememberManager(instance);
    const surfaceView = getFieldValue(instance, 'mSurfaceView');
    if (surfaceView === null) return;
    const holder = surfaceView.getHolder();
    holder.addCallback(SurfaceCallback.$new());

    const surface = holder.getSurface();
    if (surface !== null && surface.isValid()) {
        const frame = holder.getSurfaceFrame();
        onSurface(surface, frame.width(), frame.height());
    }
}

// Called by showMapviewLayout for every new card view
function initViewHook() {
    MapWidgetManager.initView.implementation = function () {
        this.initView();
        try {
            if (isOwnCard(this)) attachToCard(this);
        } catch (e) {
            logger.error(`${ERROR.INIT_VIEW} ${e.message}`);
        }
    };
}

// Without Baidu the stock code shows its loading and error tips over the card from time to time
function showDefaultMaskHook() {
    MapWidgetManager.showDefaultMask.implementation = function (text, loading, background) {
        this.showDefaultMask(text, loading, background);
        if (isOwnCard(this)) updateMask();
    };
}

// The stock tap opens Baidu Navi; voboost-cluster-media decides where the navigation app goes
function clickHook() {
    MapWidgetManager[CLICK_METHOD].implementation = function (x, y) {
        if (!isOwnCard(this)) {
            this[CLICK_METHOD](x, y);
            return;
        }
        try {
            const intent = Intent.$new(TAP_ACTION);
            intent.setComponent(ComponentName.$new(CLUSTER_MEDIA_PACKAGE, TAP_RECEIVER));
            getFieldValue(this, 'mContext').sendBroadcastAsUser(
                intent,
                getFieldValue(UserHandle, 'CURRENT')
            );
            logger.debug(DEBUG.TAP);
        } catch (e) {
            logger.error(`${ERROR.TAP} ${e.message}`);
        }
    };
}

// voboost-cluster-media runs in the current user, the launcher as system: receive from all users.
// Frida needs the signature of a superclass method, and the receiver is registered only after a test call
// went through it (see app-viewport-mod)
function registerStateReceiver(context) {
    const BroadcastReceiver = Java.use('android.content.BroadcastReceiver');
    const IntentFilter = Java.use('android.content.IntentFilter');
    const StateReceiver = Java.registerClass({
        name: 'ru.voboost.mapwidget.StateReceiver',
        superClass: BroadcastReceiver,
        methods: {
            onReceive: [
                {
                    returnType: 'void',
                    argumentTypes: ['android.content.Context', 'android.content.Intent'],
                    implementation(receiverContext, intent) {
                        try {
                            if (intent.getAction() !== STATE_ACTION) return;
                            appOnDisplay = intent.getBooleanExtra(STATE_EXTRA_ACTIVE, false);
                            logger.debug(`${DEBUG.STATE} ${appOnDisplay}`);
                            updateMask();
                        } catch (e) {
                            logger.error(`${ERROR.STATE} ${e.message}`);
                        }
                    },
                },
            ],
        },
    });
    const receiver = StateReceiver.$new();
    try {
        receiver.onReceive(context, Intent.$new(STATE_TEST_ACTION));
    } catch (e) {
        logger.error(`${ERROR.RECEIVER} ${e.message}`);
        return;
    }
    context.registerReceiverAsUser(
        receiver,
        getFieldValue(UserHandle, 'ALL'),
        IntentFilter.$new(STATE_ACTION),
        null,
        null
    );
    logger.info(INFO.RECEIVER_REGISTERED);
}

// The card is usually created before the agent is injected
function attachToExistingCard() {
    try {
        const instance = getFieldValue(MapWidgetManager, 'singleton');
        if (instance === null) return;
        if (!isOwnCard(instance)) {
            logger.info(INFO.BAIDU_ACTIVE);
            return;
        }
        attachToCard(instance);
    } catch (e) {
        logger.error(`${ERROR.ATTACH} ${e.message}`);
    }
}

function init() {
    MapWidgetManager = Java.use('com.baidu.widgetmap.MapWidgetManager');
    Intent = Java.use('android.content.Intent');
    ComponentName = Java.use('android.content.ComponentName');
    UserHandle = Java.use('android.os.UserHandle');
    registerSurfaceCallback();
}

function main() {
    logger.info(INFO.STARTING);

    init();

    initViewHook();
    showDefaultMaskHook();
    clickHook();

    scheduleOnMainThreadSafe(() => {
        const context = getAndroidContext(logger);
        if (context) registerStateReceiver(context);
        attachToExistingCard();
    }, logger);

    logger.info(INFO.STARTED);
}

runAgent(main);
