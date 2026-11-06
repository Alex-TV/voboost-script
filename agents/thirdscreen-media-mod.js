// Rear screen player (com.qinggan.app.thirdscreen) knows only the stock media sources.
// Same idea as media-source-mod in the launcher: a stock slot (WECAR_FLOW etc.) is pointed
// to a third-party app MediaBrowserService from media-source-config.json.
// Only the standard MediaSession is used, so any player app works the same way.
import { Logger } from '../lib/logger.js';
import { INFO, DEBUG, ERROR } from './thirdscreen-media-log.js';

import {
    LANGUAGE_CONFIG_PATH,
    MEDIA_SOURCE_CONFIG_PATH,
    loadConfig,
    runAgent,
    getFieldValue,
    setFieldValue,
    scheduleOnMainThreadSafe,
    getAndroidContext,
} from '../lib/utils.js';

const logger = new Logger('thirdscreen-media-mod');

const SLOT_NAMES = ['WECAR_FLOW', 'XMLA_MUSIC', 'RADIO_YUNTING'];
const POLICY_INFO_CLASS = 'com.qinggan.audiopolicy.AudioPolicyInfo';
const PLAYER_VIEW_CLASS = 'com.qinggan.app.music.ui.view.BackScreenPlayerView';
const QUEUE_ITEM_CLASS = 'android.support.v4.media.session.MediaSessionCompat$QueueItem';
const STATE_CLASS = 'android.support.v4.media.session.PlaybackStateCompat';
const METADATA_CLASS = 'android.support.v4.media.MediaMetadataCompat';

// The stock player gets progress of WECAR_FLOW only from Tencent session events,
// so for a replaced app it is taken from the app MediaSession
const PROGRESS_INTERVAL_MS = 1000;
const SUBSCRIBE_DELAY_MS = 3000;
const STATE_PLAYING = 3;
const METADATA_KEY_DURATION = 'android.media.metadata.DURATION';
const METADATA_KEY_USER_RATING = 'android.media.metadata.USER_RATING';
// MediaConstants.CommonParams.KEY_MEDIA_TYPE of the stock list; "news" items have no time
const KEY_LIST_MEDIA_TYPE = 'key_media_type';
const LIST_MEDIA_TYPE_NO_TIME = 'news';
const VIEW_VISIBLE = 0;
const VIEW_GONE = 8;

// PlaybackStateCompat actions, RatingCompat and repeat/shuffle modes of MediaSession
const ACTION_SET_RATING = 128;
const ACTION_SEEK_TO = 256;
const ACTION_SET_REPEAT_MODE = 262144;
const ACTION_SET_SHUFFLE_MODE = 2097152;
const RATING_HEART = 1;
const REPEAT_MODE_ONE = 1;
const REPEAT_MODE_ALL = 2;
const SHUFFLE_MODE_NONE = 0;
const SHUFFLE_MODE_ALL = 1;

let MediaEnum = null;
let mediaServices = [];
let config = null;
let languageConfig = null;
let titles = {};
let playerView = null;
let clickListener = null;
let SessionCallback = null;

// Per replaced slot: the app MediaSession data, updated by its callbacks only.
// Asking the session on every player update (queue of hundreds of items, metadata with
// the cover) froze the player for seconds after a pause, a track change or a like
const sessions = {};

function changeMediaEnum() {
    for (const service of mediaServices) {
        const media = config.media[service.name];
        if (!media || !media.pageName) continue;

        setFieldValue(service.media, 'pageName', media.pageName);
        if (media.servicePageName) {
            setFieldValue(service.media, 'servicePageName', media.servicePageName);
        }
        if (media.serviceName) setFieldValue(service.media, 'serviceName', media.serviceName);
        if (media.clientId) setFieldValue(service.media, 'clientId', media.clientId);

        service.enable = true;
        logger.debug(`${DEBUG.SERVICE_ENABLED} ${service.name} -> ${media.pageName}`);
    }
}

// Media controls of replaced slots were already connected to the stock service at app start.
// Java.choose is not used: in this 32-bit process it aborts the app (invalid jobject in frida)
function reconnectMedia() {
    const MediaManager = Java.use('com.qinggan.app.mediaCentre.MediaManager');
    const MediaControlManager = Java.use('com.qinggan.app.mediaCentre.manager.MediaControlManager');
    const manager = MediaManager.getInstance();

    for (const service of mediaServices) {
        if (!service.enable) continue;
        try {
            const control = manager.getMediaControl(service.media, false, null);
            if (control === null) continue;

            // Radio slots may use another control class, a wrong cast would abort the app
            if (!MediaControlManager.class.isInstance(control)) {
                logger.debug(`${DEBUG.SKIPPED} ${service.name} ${control.getClass().getName()}`);
                continue;
            }

            const helper = Java.cast(control, MediaControlManager).getMediaBrowserHelper();
            if (helper === null) continue;

            helper.onStop();
            setFieldValue(helper, 'mMediaType', getFieldValue(service.media, 'mediaId'));
            setFieldValue(
                helper,
                'mMediaServicePackage',
                getFieldValue(service.media, 'servicePageName')
            );
            setFieldValue(
                helper,
                'mMediaServiceClass',
                getFieldValue(service.media, 'serviceName')
            );
            helper.onStart();
            logger.debug(`${DEBUG.RECONNECTED} ${service.name}`);
        } catch (e) {
            logger.error(`${ERROR.RECONNECT} ${service.name} ${e}`);
        }
    }
}

// Current source of the player is found by AudioPolicyHelper.isMediaFocus,
// which compares the audio focus package with the stock app of the slot
function isMediaFocusHook() {
    const AudioPolicyHelper = Java.use('com.qinggan.media.helper.AudioPolicyHelper');
    const isMediaFocus = AudioPolicyHelper.isMediaFocus.overload(
        MediaEnum.$className,
        POLICY_INFO_CLASS
    );

    isMediaFocus.implementation = function (mediaEnum, audioPolicyInfo) {
        if (mediaEnum !== null && audioPolicyInfo !== null) {
            try {
                const service = mediaServices.find(
                    (item) => item.enable && item.name === mediaEnum.name()
                );
                if (service) {
                    const mediaPackage = getFieldValue(service.media, 'pageName');
                    return audioPolicyInfo.getPackageName() === mediaPackage;
                }
            } catch (e) {
                logger.error(`${ERROR.MEDIA_FOCUS} ${e}`);
            }
        }
        return isMediaFocus.call(this, mediaEnum, audioPolicyInfo);
    };
}

function findService(mediaEnum) {
    if (mediaEnum === null) return null;
    const name = mediaEnum.name();
    return mediaServices.find((item) => item.enable && item.name === name) || null;
}

// Name and icon of the replaced app, as in media-source-mod for the launcher card
function createTitles() {
    const context = getAndroidContext(logger);
    if (!context) return {};

    const Base64 = Java.use('android.util.Base64');
    const BitmapFactory = Java.use('android.graphics.BitmapFactory');
    const BitmapDrawable = Java.use('android.graphics.drawable.BitmapDrawable');
    const language = languageConfig ? languageConfig.language : null;
    const result = {};

    for (const service of mediaServices) {
        if (!service.enable) continue;
        const media = config.media[service.name];

        let icon = null;
        if (media.icon) {
            const bytes = Base64.decode(media.icon, getFieldValue(Base64, 'DEFAULT'));
            const bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
            icon = Java.retain(BitmapDrawable.$new(context.getResources(), bitmap));
        }
        const name = media.name && language && media.name[language] ? media.name[language] : '';

        result[service.name] = { icon, name };
    }
    return result;
}

function getMediaController(mediaEnum) {
    const MediaManager = Java.use('com.qinggan.app.mediaCentre.MediaManager');
    const MediaControlManager = Java.use('com.qinggan.app.mediaCentre.manager.MediaControlManager');
    const control = MediaManager.getInstance().getMediaControl(mediaEnum, false, null);
    if (control === null || !MediaControlManager.class.isInstance(control)) return null;

    const helper = Java.cast(control, MediaControlManager).getMediaBrowserHelper();
    if (helper === null || !helper.isConnected()) return null;
    try {
        return helper.getMediaController();
    } catch {
        // The helper throws "MediaController is null!" while not connected
        return null;
    }
}

// ---------------------------------------------------------------------------------------
// Session data from MediaControllerCompat.Callback
// ---------------------------------------------------------------------------------------

function onState(session, state) {
    session.state = state === null ? null : Java.retain(state);
}

function onMetadata(session, metadata) {
    session.durationMs = 0;
    session.liked = false;
    if (metadata === null) return;

    session.durationMs = Number(metadata.getLong(METADATA_KEY_DURATION));
    const rating = metadata.getRating(METADATA_KEY_USER_RATING);
    session.liked = rating !== null && rating.isRated() && rating.hasHeart();
    showLike(session);
}

// WeList reads the item duration in seconds from the extras (Tencent format). A standard
// queue item has no duration, unless the app puts METADATA_KEY_DURATION (ms) there.
// Without it the item is marked as "news": the stock list hides the time instead of 00:00
function toStockItem(item) {
    const Bundle = Java.use('android.os.Bundle');
    const Builder = Java.use('android.support.v4.media.MediaDescriptionCompat$Builder');
    const QueueItem = Java.use(QUEUE_ITEM_CLASS);

    const description = item.getDescription();
    const source = description.getExtras();
    const extras =
        source === null
            ? Bundle.$new()
            : Bundle.$new.overload('android.os.Bundle').call(Bundle, source);

    const durationMs = Number(extras.getLong(METADATA_KEY_DURATION, 0));
    if (durationMs > 0) {
        extras.putLong(METADATA_KEY_DURATION, Math.floor(durationMs / 1000));
    } else {
        extras.putString(KEY_LIST_MEDIA_TYPE, LIST_MEDIA_TYPE_NO_TIME);
    }

    const copy = Builder.$new()
        .setMediaId(description.getMediaId())
        .setTitle(description.getTitle())
        .setSubtitle(description.getSubtitle())
        .setDescription(description.getDescription())
        .setIconUri(description.getIconUri())
        .setMediaUri(description.getMediaUri())
        .setExtras(extras)
        .build();
    return QueueItem.$new(copy, item.getQueueId());
}

function toStockQueue(queue) {
    const ArrayList = Java.use('java.util.ArrayList');
    const QueueItem = Java.use(QUEUE_ITEM_CLASS);
    const result = ArrayList.$new();
    for (let i = 0; i < queue.size(); i++) {
        result.add(toStockItem(Java.cast(queue.get(i), QueueItem)));
    }
    return result;
}

// The queue is rebuilt only when the app reports a new one. Copying hundreds of items
// takes long, so it is done on the agent thread and only the result goes to the player
function onQueue(session, queue) {
    session.queue = queue === null ? null : Java.retain(queue);
    session.queueSize = queue === null ? 0 : queue.size();
    session.queueVersion++;

    const version = session.queueVersion;
    const items = session.queue;
    setTimeout(() => {
        Java.perform(() => {
            try {
                const ArrayList = Java.use('java.util.ArrayList');
                const stockQueue = Java.retain(
                    items === null ? ArrayList.$new() : toStockQueue(items)
                );
                scheduleOnMainThreadSafe(() => {
                    if (version !== session.queueVersion) return;
                    session.stockQueue = stockQueue;
                    logger.debug(
                        `${DEBUG.QUEUE_READY} ${session.service.name} ${stockQueue.size()}`
                    );
                    refreshPlayList(session.service.media);
                    showListButton(session);
                }, logger);
            } catch (e) {
                logger.error(`${ERROR.PLAY_LIST} ${e}`);
            }
        });
    }, 0);
}

function createSessionCallbackClass() {
    const Callback = Java.use('android.support.v4.media.session.MediaControllerCompat$Callback');

    const handle = (name, fn) => {
        const session = sessions[name];
        if (!session) return;
        try {
            fn(session);
        } catch (e) {
            logger.error(`${ERROR.SESSION} ${e}`);
        }
    };

    return Java.registerClass({
        name: 'ru.voboost.thirdscreen.MediaSessionCallback',
        superClass: Callback,
        fields: { slotName: 'java.lang.String' },
        methods: {
            onPlaybackStateChanged: [
                {
                    returnType: 'void',
                    argumentTypes: [STATE_CLASS],
                    implementation: function (state) {
                        handle(this.slotName.value, (session) => onState(session, state));
                    },
                },
            ],
            onMetadataChanged: [
                {
                    returnType: 'void',
                    argumentTypes: [METADATA_CLASS],
                    implementation: function (metadata) {
                        handle(this.slotName.value, (session) => onMetadata(session, metadata));
                    },
                },
            ],
            onQueueChanged: [
                {
                    returnType: 'void',
                    argumentTypes: ['java.util.List'],
                    implementation: function (queue) {
                        handle(this.slotName.value, (session) => onQueue(session, queue));
                    },
                },
            ],
        },
    });
}

/**
 * Session of a replaced slot, subscribed to its current MediaController.
 * The controller changes when the media browser reconnects. Main thread only:
 * registerCallback binds the callback to the looper of the calling thread.
 * @param {Object} service - Replaced slot
 * @returns {Object|null} Session data or null when not connected
 */
function getSession(service) {
    const controller = getMediaController(service.media);
    if (controller === null) return null;

    let session = sessions[service.name];
    if (session && session.controller.equals(controller)) return session;

    if (session) {
        try {
            session.controller.unregisterCallback(session.callback);
        } catch (e) {
            logger.error(`${ERROR.SESSION} ${e}`);
        }
    }

    session = {
        service,
        controller: Java.retain(controller),
        callback: null,
        state: null,
        durationMs: 0,
        liked: false,
        queue: null,
        queueSize: 0,
        queueVersion: 0,
        stockQueue: null,
    };
    sessions[service.name] = session;

    const callback = SessionCallback.$new();
    callback.slotName.value = service.name;
    session.callback = Java.retain(callback);
    controller.registerCallback(callback);

    onState(session, controller.getPlaybackState());
    onMetadata(session, controller.getMetadata());
    onQueue(session, controller.getQueue());
    logger.debug(`${DEBUG.SUBSCRIBED} ${service.name}`);
    return session;
}

function getCurrentSession(view) {
    const service = findService(view.getCurMediaEnum());
    return service === null ? null : getSession(service);
}

// ---------------------------------------------------------------------------------------
// Player view
// ---------------------------------------------------------------------------------------

function getBinding(view) {
    return getFieldValue(view, 'binding');
}

function hasAction(session, action) {
    // Actions are a Java long; the used flags fit into 32 bits
    const actions = session.state === null ? 0 : Number(session.state.getActions());
    return (actions & action) !== 0;
}

function setVisible(view, visible) {
    view.setVisibility(visible ? VIEW_VISIBLE : VIEW_GONE);
    if (visible) view.setEnabled(true);
}

function isCurrentSession(session) {
    if (playerView === null) return false;
    const service = findService(playerView.getCurMediaEnum());
    return service !== null && service.name === session.service.name;
}

function showLike(session) {
    if (!isCurrentSession(session)) return;
    const like = getFieldValue(getBinding(playerView), 'ivLike');
    if (like.getVisibility() === VIEW_VISIBLE) like.setSelected(session.liked);
}

function showListButton(session) {
    if (!isCurrentSession(session)) return;
    setVisible(getFieldValue(getBinding(playerView), 'ivList'), session.queueSize > 0);
}

// The stock listener of both buttons is the player view itself
function setButtonListeners(view, replaced) {
    const OnClickListener = Java.use('android.view.View$OnClickListener');
    const listener = replaced ? clickListener : Java.cast(view, OnClickListener);
    const binding = getBinding(view);
    getFieldValue(binding, 'ivLike').setOnClickListener(listener);
    getFieldValue(binding, 'ivPlayMode').setOnClickListener(listener);
}

// The stock player enables buttons of WECAR_FLOW by Tencent extras, for a replaced app
// they follow what its MediaSession declares
function applyControls(view) {
    const replaced = findService(view.getCurMediaEnum()) !== null;
    setButtonListeners(view, replaced);
    if (!replaced) return;

    const binding = getBinding(view);

    // Lyrics are not part of a standard MediaSession
    getFieldValue(binding, 'ivLrc').setVisibility(VIEW_GONE);

    const session = getCurrentSession(view);
    if (session === null) return;

    view.setProgressBarState(hasAction(session, ACTION_SEEK_TO));

    const like = getFieldValue(binding, 'ivLike');
    const canLike =
        session.controller.getRatingType() === RATING_HEART &&
        hasAction(session, ACTION_SET_RATING);
    setVisible(like, canLike);
    if (canLike) like.setSelected(session.liked);

    setVisible(getFieldValue(binding, 'ivPlayMode'), hasAction(session, ACTION_SET_REPEAT_MODE));
    setVisible(getFieldValue(binding, 'ivList'), session.queueSize > 0);
}

function applyTitle(view) {
    const mediaResEnum = getFieldValue(view, 'mediaResEnum');
    if (mediaResEnum === null) return;

    const service = findService(getFieldValue(mediaResEnum, 'mediaEnum'));
    if (service === null || !titles[service.name]) return;

    const title = titles[service.name];
    const binding = getBinding(view);
    if (title.name) {
        const textView = getFieldValue(binding, 'tvMediaName');
        textView.setText.overload('java.lang.CharSequence').call(textView, title.name);
    }
    if (title.icon) {
        const imageView = getFieldValue(binding, 'ivMusicIcon');
        imageView.setImageDrawable
            .overload('android.graphics.drawable.Drawable')
            .call(imageView, title.icon);
    }
}

// The player view exists before the agent is injected, it is taken from its next update
function rememberView(view) {
    if (playerView !== null && view.equals(playerView)) return;
    playerView = Java.retain(view);
    applyTitle(playerView);
}

function playerViewHooks() {
    const PlayerView = Java.use(PLAYER_VIEW_CLASS);

    PlayerView.updateTitleView.implementation = function () {
        this.updateTitleView.call(this);
        try {
            applyTitle(this);
        } catch (e) {
            logger.error(`${ERROR.TITLE} ${e}`);
        }
    };

    PlayerView.updateBtnControl.implementation = function (btnEnum, able) {
        this.updateBtnControl.call(this, btnEnum, able);
        try {
            rememberView(this);
            applyControls(this);
        } catch (e) {
            logger.error(`${ERROR.CONTROLS} ${e}`);
        }
    };

    PlayerView.updateView.implementation = function (mediaEnum, mediaInfo) {
        this.updateView.call(this, mediaEnum, mediaInfo);
        try {
            rememberView(this);
        } catch (e) {
            logger.error(`${ERROR.TITLE} ${e}`);
        }
    };
}

// ---------------------------------------------------------------------------------------
// Play list
// ---------------------------------------------------------------------------------------

function refreshPlayList(mediaEnum) {
    const ThrMediaListManager = Java.use('com.qinggan.app.music.ThrMediaListManager');
    ThrMediaListManager.getInstance().getListData(mediaEnum, 0, 0);
}

// The stock WECAR_FLOW list asks Tencent for the queue with its own custom actions,
// a replaced app gives the standard MediaSession queue, already copied by onQueue
function playListHooks() {
    const WeCarListImpl = Java.use('com.qinggan.app.mediaCentre.impl.mediaList.WeCarListImpl');

    WeCarListImpl.getPlayList.implementation = function (page, size) {
        const service = findService(this.getMediaEnum());
        if (service === null) {
            this.getPlayList.call(this, page, size);
            return;
        }
        try {
            const session = sessions[service.name];
            if (session && session.stockQueue !== null) {
                this.changeMediaInfos(session.stockQueue);
            }
        } catch (e) {
            logger.error(`${ERROR.PLAY_LIST} ${e}`);
        }
    };

    WeCarListImpl.play.implementation = function (index) {
        const service = findService(this.getMediaEnum());
        if (service === null) {
            this.play.call(this, index);
            return;
        }
        try {
            const session = sessions[service.name];
            if (!session || session.queue === null) return;
            if (index < 0 || index >= session.queue.size()) return;

            const item = Java.cast(session.queue.get(index), Java.use(QUEUE_ITEM_CLASS));
            session.controller.getTransportControls().skipToQueueItem(item.getQueueId());
        } catch (e) {
            logger.error(`${ERROR.PLAY_LIST} ${e}`);
        }
    };
}

// ---------------------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------------------

function toggleLike(view, session) {
    const RatingCompat = Java.use('android.support.v4.media.RatingCompat');
    session.liked = !session.liked;
    session.controller.getTransportControls().setRating(RatingCompat.newHeartRating(session.liked));
    getFieldValue(getBinding(view), 'ivLike').setSelected(session.liked);
}

// Repeat all -> repeat one -> shuffle (if supported) -> repeat all, as the three mode icons
function nextPlayMode(view, session) {
    const controller = session.controller;
    const canShuffle = hasAction(session, ACTION_SET_SHUFFLE_MODE);
    const repeat = controller.getRepeatMode();
    const shuffle = controller.getShuffleMode();

    let nextRepeat = REPEAT_MODE_ALL;
    let nextShuffle = SHUFFLE_MODE_NONE;
    if (shuffle === SHUFFLE_MODE_NONE && repeat !== REPEAT_MODE_ONE) {
        nextRepeat = REPEAT_MODE_ONE;
    } else if (shuffle === SHUFFLE_MODE_NONE && canShuffle) {
        nextShuffle = SHUFFLE_MODE_ALL;
    }

    const controls = controller.getTransportControls();
    if (canShuffle) controls.setShuffleMode(nextShuffle);
    controls.setRepeatMode(nextRepeat);
    view.updatePlayMode(nextRepeat, nextShuffle);
}

// Like and play mode of the stock player send qinggan commands, a replaced app gets
// the standard MediaSession ones. The buttons get own listeners: hooking onClick of the
// view aborts this 32-bit app ("No inline cache found" in ART after the click)
function createClickListener() {
    const OnClickListener = Java.use('android.view.View$OnClickListener');
    const Listener = Java.registerClass({
        name: 'ru.voboost.thirdscreen.MediaButtonClick',
        implements: [OnClickListener],
        methods: {
            onClick: function (button) {
                try {
                    const view = playerView;
                    if (view === null) return;
                    const session = getCurrentSession(view);
                    if (session === null) return;

                    const binding = getBinding(view);
                    if (button.equals(getFieldValue(binding, 'ivLike'))) {
                        toggleLike(view, session);
                    } else if (button.equals(getFieldValue(binding, 'ivPlayMode'))) {
                        nextPlayMode(view, session);
                    }
                } catch (e) {
                    logger.error(`${ERROR.CLICK} ${e}`);
                }
            },
        },
    });
    return Java.retain(Listener.$new());
}

// ---------------------------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------------------------

/**
 * Playback position now, extrapolated from the last PlaybackState update
 * (same as currentPosition in media-source-mod)
 * @param {Object} state - position, updateTime, speed, playing
 * @param {number} now - SystemClock.elapsedRealtime
 * @param {number} durationMs - Track length
 * @returns {number} Position in milliseconds within the track
 */
export function currentPosition(state, now, durationMs) {
    let position = state.position;
    if (state.playing && state.updateTime > 0) {
        position += (now - state.updateTime) * state.speed;
    }
    return Math.max(0, Math.min(Math.floor(position), durationMs));
}

// Uses only the session data from the callbacks, no calls to the app
function updateProgress() {
    try {
        const view = playerView;
        if (view === null || !view.isShown()) return;

        const session = getCurrentSession(view);
        if (session === null || session.state === null || session.durationMs <= 0) return;

        const state = session.state;
        const SystemClock = Java.use('android.os.SystemClock');
        const position = currentPosition(
            {
                position: Number(state.getPosition()),
                updateTime: Number(state.getLastPositionUpdateTime()),
                speed: state.getPlaybackSpeed(),
                playing: state.getState() === STATE_PLAYING,
            },
            Number(SystemClock.elapsedRealtime()),
            session.durationMs
        );

        // Same call as for Tencent progress events
        view.updateProgress(position, session.durationMs, view.getCurMediaEnum());
    } catch (e) {
        logger.error(`${ERROR.PROGRESS} ${e}`);
    }
}

// The list was requested at app start, before the agent, and came empty.
// Subscribing gives the current queue
function subscribeAll() {
    for (const service of mediaServices) {
        if (!service.enable) continue;
        try {
            getSession(service);
        } catch (e) {
            logger.error(`${ERROR.SESSION} ${e}`);
        }
    }
}

// Java objects of the agent (session callback, button listener) stay in the app after
// the agent is unloaded, and their next call aborts it. On unload (agent update) they are
// unregistered and the buttons get the stock listener back
function cleanup() {
    Java.performNow(() => {
        for (const name of Object.keys(sessions)) {
            try {
                sessions[name].controller.unregisterCallback(sessions[name].callback);
            } catch (e) {
                logger.error(`${ERROR.SESSION} ${e}`);
            }
        }
        if (playerView !== null) {
            try {
                setButtonListeners(playerView, false);
            } catch (e) {
                logger.error(`${ERROR.CLICK} ${e}`);
            }
        }
    });
}

function addDisposeHandler() {
    if (typeof rpc === 'undefined' || !rpc.exports) return;
    const dispose = rpc.exports.dispose;
    rpc.exports.dispose = function () {
        cleanup();
        if (dispose) dispose();
    };
}

function init() {
    config = loadConfig(MEDIA_SOURCE_CONFIG_PATH, logger);
    if (!config || !config.media) {
        logger.error(ERROR.CONFIG_NOT_AVAILABLE);
        return false;
    }

    languageConfig = loadConfig(LANGUAGE_CONFIG_PATH, logger);

    MediaEnum = Java.use('com.qinggan.media.helper.MediaEnum');
    mediaServices = SLOT_NAMES.map((name) => ({
        name,
        media: getFieldValue(MediaEnum, name),
        enable: false,
    }));
    return true;
}

function main() {
    logger.info(INFO.STARTING);

    if (!init()) return;

    addDisposeHandler();
    changeMediaEnum();
    titles = createTitles();
    clickListener = createClickListener();
    SessionCallback = createSessionCallbackClass();
    isMediaFocusHook();
    playerViewHooks();
    playListHooks();
    scheduleOnMainThreadSafe(reconnectMedia, logger);
    // The reconnected media browser needs a moment before its controller is available
    setTimeout(() => scheduleOnMainThreadSafe(subscribeAll, logger), SUBSCRIBE_DELAY_MS);
    setInterval(() => scheduleOnMainThreadSafe(updateProgress, logger), PROGRESS_INTERVAL_MS);

    logger.info(INFO.STARTED);
}

runAgent(main);
