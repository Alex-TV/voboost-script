# Launcher media card and map widget (firmware 6.11.1, H97C)

Agent: `agents/media-source-mod.js`, process `com.qinggan.app.launcher`.
Decompiled launcher: `MM/6.11.1/export/Launcher-release-signed`.

## 1. Media card with a replaced source (done)

`media-source-config.json` puts a third-party app into a stock slot (`WECAR_FLOW`, `XMLA_MUSIC`,
`RADIO_YUNTING`). The card (`com.pateo.voyah.mediaCard.home.h97cV2.BigMediaView97cV2`) took the cover
and the text from the app MediaSession, but some parts depend on vendor-specific data:

| Part | Stock source | Replaced app | Fix |
|---|---|---|---|
| Progress bar | `WECAR_FLOW`: session event `progress_change` (`key_progress_current`/`key_progress_total`), see `ProgressHelper.weCarMediaListener` | not sent, bar stays at 0 | every 1 s the agent reads `PlaybackState` and `METADATA_KEY_DURATION` of the slot's `MediaBrowserHelper` controller and calls `ProgressHelper.updateProgress(int, int)` |
| LRC button | shown for every `WECAR_FLOW` track (`updateIvLrc`), lyrics come from `MediaInfoHelper97C.updateLyric` (Tencent session) | button shown, lyrics view empty | `updateIvLrc` hook hides the button and the view when `WECAR_FLOW` is replaced |
| Title and icon | `updateTitleUI` | `updateTitleUI` hook only fires on the next source change, at launcher start the stock name ("Tencent Aiqu Ting") stays | `changeCardTitle` applies the configured name/icon once to the existing card after injection |

Notes:
- Standard MediaSession has no lyrics. LRCLIB (`lrclib.net/api/get`, `/api/search`) through the launcher's
  OkHttp 3.6.0 was tried and worked, but was dropped as unneeded: no lyrics is fine.
- `LrcView.loadLrc(String)` takes LRC text (not a path), parsed by `LrcUtils.parseLrc`.
- Why Yandex Music stays in `WECAR_FLOW`: `XMLA_MUSIC` is taken by FM Play; `RADIO_YUNTING` is a radio
  category (`MediaManager.radioMediaEnum`) connected through `CloudListenManager` with its own
  `MediaBrowserHelper`, which `reconnectMedia` (it looks only for `MediaControlManager`) does not redirect.
- Java `long` values from frida must go through `Number()` before passing to an `int` overload
  ("expected an integer").

## 2. Map widget card (option 4 done, checked on the car)

The right card on the home screen is the Baidu map widget (`com.baidu.widgetmap.MapWidgetManager`,
layout `widget_map_main.xml`, ids `large_bd_navi` / `surfaceview` / `widget_mask_layout`).

How it works:
- `MapWidgetManager` binds the Baidu map SDK (`mapAutoService.init(..., "com.baidu.naviauto", ...)`).
- On `surfaceChanged` it calls `drawMutiScreenMap`: creates a `VirtualDisplay` on the card's `SurfaceView`
  surface (`createVirtualDisplay(name, w, h, 160, surface, 11)`: PUBLIC | PRESENTATION | OWN_CONTENT_ONLY)
  and Baidu Navi renders the map into it. Without Baidu running, `widget_mask_layout` shows the placeholder.
- Card size 576x652, launcher runs as `android.uid.system`.
- Target app: Yandex Maps `ru.yandex.yandexmaps` (installed; Yandex Navigator is not).

Options:
1. **Tap opens Yandex Maps.** Hook the `MapWidgetLayout` click listener (`initView`, lambda `initView$6`)
   and replace the mask with an own image/icon. One hook, low risk.
2. **Route hints in the card.** Maneuver, distance and street from the Yandex Maps navigation
   notification, as `voboost-cluster-media` already does for the cluster (`NaviNotificationAdapter`,
   `ManeuverMatcher`, `IconFingerprint`). Icon when there is no route. Medium effort.
3. **Live Yandex map in the card.** Own launchable virtual display (without OWN_CONTENT_ONLY) on the card
   surface and `ActivityOptions.setLaunchDisplayId`. Problems: Yandex Maps is single task and leaves the card
   when opened on the main screen (same issue as the cluster navigation in `voboost-cluster-media`), unknown
   behaviour at 576x652, no touch in the card. High effort.

Suggested order: 1, then 2.

### 2.0 The Baidu widget is a mini app, not data

- The launcher does not draw the map. `drawMutiScreenMap` only creates a public PRESENTATION virtual display
  named `"widget"` (`QGBoxProvider.TAG_WIDGET`) on the card surface.
- Baidu Navi, in its own process, finds that display by name and shows its Presentation with the real GL map.
- Launcher -> Baidu protocol (`MapAutoService.request`): `1007` `onResume` / `onPause`, `1108` tap position
  `"x":..,"y":..`. No route, maneuver or location data comes to the launcher.
  `widget_mask_layout` is the placeholder until Baidu draws.

So the card cannot be fed with data. But any app can use the `"widget"` display:
- **Own Presentation from voboost-cluster-media** (preferred over RemoteViews): hint panel from `NaviHub`,
  later maybe an own map (Yandex MapKit SDK). Launcher hooks: create the display without Baidu, hide the
  mask, forward taps (open Yandex Maps).
- Yandex Maps cannot draw there by itself, only be launched on the display (option 3).

### 2.0.1 Option 4: Yandex Maps on the widget display, like the cluster (preferred idea)

Same scheme as the navigation on the cluster in voboost-cluster-media:

| Navigation app | Card |
|---|---|
| open on the main screen | placeholder, nothing moved |
| on the cluster | placeholder |
| minimized, not visible on any display | moved to the `"widget"` display, the card shows the live map |
| tap on the card | moved back to the main screen (`moveAppToMain`) |

Findings (sources, not checked on the car yet):
- The launcher creates the `"widget"` display only after Baidu init: the surface callback in
  `MapWidgetManager.initView` is added only when `isServiceInit`. Without Baidu there is no display, only the mask.
  A small launcher hook is needed: create the virtual display on the card `SurfaceView` surface and hide
  `widget_mask_layout`. The display must be made by the launcher, because the card surface lives in its process.
- Moving: `ClusterMediaBridge.moveAppTo(packageName, displayId)` (`ActivityOptions.setLaunchDisplayId`) already
  exists. The app finds the display by name `"widget"` through `DisplayManager`.
- Launch permission (Android 11 `isCallerAllowedToLaunchOnDisplay`): the display is not private and owned by
  system uid (launcher is `android.uid.system`), so other apps should be allowed. To check on the car,
  also whether `OWN_CONTENT_ONLY` (flags 11) gets in the way; the hook can use own flags.
- Same single-task problem as on the cluster: with the task on `"widget"`, opening Yandex Maps from the main screen
  may bring it up in the card. Needs the same handling as the cluster (close/move back, `app-viewport-mod`).
- To check: Yandex Maps layout at 576x652, 160 dpi.

### 2.0.2 Option 4 checked on the car (2026-10-23)

Experiment script (frida, launcher process, not in the repo): every 1 s on the main thread takes
`MapWidgetManager.singleton.mSurfaceView`; for a new valid surface creates (first time)
`createVirtualDisplay("widget", 576, 652, 160, surface, 11)` or calls `setSurface(surface)`, and hides
`widgetMaskLayout`.

Results:
- The display is created without Baidu, `am start --display <id> -n ru.yandex.yandexmaps/.SplashScreen` shows
  Yandex Maps in the card. Flags 11 (with OWN_CONTENT_ONLY) do not block launching other apps.
- On the move the firmware throws `IllegalStateException: Failed to find a stack behind`, swallowed by
  `app-viewport-mod` like for the cluster.
- `app-viewport-mod` treated the display as `second` and applied the main screen paddings and scale.
  Fixed: screen type `widget` (display name `"widget"`), the app gets the whole display; optional app config
  `"widget": {"scale": 1.0, "dpi": 160}`.
- The launcher recreates the card views (`showMapviewLayout` -> `initView`, e.g. after HOME): the old surface dies,
  the mask is back. The hook must follow the surface and call `VirtualDisplay.setSurface`, and keep one display
  (a second `createVirtualDisplay` makes a second `"widget"` display).

### 2.0.3 Decision and implementation plan

One APK: `voboost-cluster-media` is the only owner of where the navigation app is (main screen, cluster, card).
Two apps moving the same single-task app through broadcasts would race. A separate widgets APK only makes sense
later, for own card content, and then it only reports events and never moves the navigation app.

1. voboost-script, launcher agent (new, e.g. `map-widget-mod.js`, process `com.qinggan.app.launcher`):
   - one `"widget"` virtual display on the card surface, `setSurface` on every new surface
     (hook `MapWidgetManager.initView` / surface callbacks instead of polling);
   - hide `widget_mask_layout` while the navigation app is on the display, show it otherwise
     (own placeholder icon later);
   - tap on the card (`MapWidgetLayout` click listener): explicit broadcast to `ru.voboost.clustermedia`.
2. voboost-cluster-media: the card as one more target next to the cluster:
   - find the display by name `"widget"` (`DisplayManager`, display listener for add/remove);
   - rules: minimized and not visible on any display -> move to `"widget"` (`moveAppTo`); open on the main screen
     or on the cluster -> leave it; tap -> `moveAppToMain`;
   - reuse `ScreenNaviService` (windows of all displays), `AppTasks`, `NaviDisplayController`.
3. Check: opening Yandex Maps from the main screen while its task is in the card (single task, see 2.0.1).

### 2.0.4 Implementation (checked on the car 2026-10-23)

voboost-script `agents/map-widget-mod.js` (process `com.qinggan.app.launcher`), only while the Baidu map service is
not connected (`isServiceInit` false; otherwise the stock code owns the card):
- `MapWidgetManager.initView` hook adds an own `SurfaceHolder.Callback` to every new card `SurfaceView`; on start
  the agent attaches to the existing card. First surface: `createVirtualDisplay("widget", w, h, 160, surface, 11)`,
  later surfaces: `setSurface` (and `resize` if the size changed), `setSurface(null)` when the surface is destroyed.
- Mask: `widget_mask_layout` is hidden while cluster media reports the app on the display, shown otherwise;
  `showDefaultMask` hook keeps it hidden over the stock loading / error tips.
- Tap (`lambda$initView$6$MapWidgetManager`): explicit broadcast `ru.voboost.clustermedia.MAP_WIDGET_TAP` to
  `ru.voboost.clustermedia/.cluster.MapWidgetReceiver` (`sendBroadcastAsUser`, current user) instead of opening Baidu.
- State: receiver for `ru.voboost.clustermedia.MAP_WIDGET_STATE` (extra `active`), registered for all users
  (cluster media runs in the current user, the launcher as system).

voboost-cluster-media, config `navi.widget_app` (empty: off):
- `WidgetDisplayController` (pure logic): display "widget" exists, app running (`AppTasks`), no window on any
  display (`ScreenNaviService.displayOf`), not owned by the cluster navigation -> move to the card once; seen on
  another display -> may move again; tap -> main screen.
- `ClusterMediaBridge`: display listener finds "widget", checks on window changes (0.5 s debounce), 3 s after a move,
  10 s fallback; sends the state to the launcher on change and for every new display.

Behaviour checked on the car (Yandex Maps):

| Navigation app | Result |
|---|---|
| minimized (HOME) on the main or passenger screen | moved to the card, live map, placeholder hidden |
| tap on the card | opened on the main screen, placeholder back |
| opened from its launcher icon while in the card | opened on the main screen (item 3 is not a problem) |
| open on the passenger screen | left there |
| cluster opens a navigation window while it is in the card | moved to the cluster, back to the card on close |

Also confirmed: windows of the "widget" display are seen by the accessibility service, `registerReceiverAsUser` and
`sendBroadcastAsUser` work from the agent. `Log.i` of cluster media does not reach logcat on this firmware: the
state is visible in the agent log (`Navigation app on the widget display: ...`) and in `dumpsys activity activities`.

Injection: `inject "com.qinggan.app.launcher" "map-widget-mod.js" &` in the head unit `voboost.bin`.

Move speed (measured with `logcat -b events`, the process stays alive on all moves):
- Yandex Maps does not handle `smallestScreenSize` (`configChanges` of `MapActivity` is `0x17a0`) and has `sw600dp` /
  `sw720dp` resources: on every move between the head unit (sw720dp), the cluster and the card (sw576dp) the activity
  was destroyed and created again (`wm_relaunch_resume_activity`). A different card dpi does not help: the smallest
  width is computed from the display at the move. Fixed by `app-viewport-mod` `"smallest_width": 720`: the override
  configuration keeps the smallest width on every display, no relaunch since; the map looks the same.
- HOME stops the app about 0.3 s after the pause, before any window event can move it: on the card it restarts its
  map renderer, and the system shows its starting window (the app theme background with the icon) because the task
  snapshot of the main screen does not fit the card. The card -> main screen move has neither: the app is resumed.
  The starting window could be skipped by a system_server hook (`ActivityRecord.addStartingWindow`), the card would be
  black instead; left as is.
- Cluster media checks right away on window changes (the 0.5 s debounce is removed): pause -> move 1.19 s -> 0.52 s.
- An app taken off the card without a card tap (voboost-dock, the launcher icon) is not always seen on the main
  screen by the window check. Cluster media then also moves it again when all its activities are stopped: on the
  card it stays visible, so a stopped app is not there.
- Scrolling the home screen with the live map in the card is a little jerky: the card surface is not recreated while
  scrolling, it is the render load of the map on the second display.
Possible later: tap returns the app to the screen it was minimized on (now always the main one); own placeholder.

### 2.1 Option 2 on top of voboost-cluster-media

`voboost-cluster-media` already has the data for the card:
- `ScreenNaviService` (AccessibilityService): while the navigation app is open on any display, reads the
  maneuver panel by view ids (distance, street texts) and takes the arrow from a screenshot of its image view.
- `NaviNotificationAdapter`: the same hint from the navigation notification while the app is in background.
- Both feed `NaviHub`, which the cluster navigation already uses.

What can be rebuilt in the card: the hint panel (arrow, distance, street, icon without a route).
What cannot: the map itself. It is drawn with GL, so it is a single empty node in the accessibility tree.
A screenshot mirror works only while Yandex Maps is visible on some display, when the map is already in view.

Transport idea: `RemoteViews`. The APK builds the card layout (own resources, Kotlin, testable) and sends it
by broadcast. The launcher agent only registers a receiver and calls `RemoteViews.apply()` into
`widget_mask_layout` over the Baidu placeholder, plus a click hook that opens Yandex Maps.
The agent stays a few hooks, all UI logic lives in the APK.
