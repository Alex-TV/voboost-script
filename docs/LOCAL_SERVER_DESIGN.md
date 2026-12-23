# Local server: inventory and design (firmware 6.11.1, H97C)

Goal: a thin layer that emulates the Voyah/Pateo cloud locally, so the firmware keeps working as designed
while all per-user data (users, tokens, face/voice slots, owner flag, every synced setting) is stored on the head unit.
Based on read-only analysis of decompiled firmware; see also `REVIEW_USER_MOD_2026-10-09.md`.

## 1. Channels with per-user data

Both channels end in the same REST paths, through bundled, non-obfuscated OkHttp 3
(`okhttp3.RealCall.getResponseWithInterceptorChain()` exists in Login, VehicleSetting, Setting,
UserSettingTracking, SoulMate, VehicleAir).

### 1.1 TSP (`com.qinggan.tsp.TspManager`, called directly)

| Process | Call -> REST | Data | When |
|---|---|---|---|
| com.qinggan.app.vehiclesetting | `addUserSettingPreference("DongfengH97","vehicleSettings",json)` -> `PUT /user/userSetting/save` | VehicleSettingBean (28 ints: lights, locks, DMS, drive/EPS/regen modes...) | 5 s after a change; gated by `mTspConnect && mTokenBean` |
| same | `getNewUserSettingPreference("DongfengH97","vehicleSettings")` -> `GET /user/userSetting/{deviceType}/{type}` | same | on token update; on `startSync` only if the local cache is empty |
| com.qinggan.app.setting | `addUserDeviceSettingPreference(VIN, 1, bool)` | camera privacy bit (per vehicle) | TSP init |
| com.qinggan.app.login | `getAccountInfo`, `updateUserInfo` / `tencentUpdateUserInfo` | nickname, avatar, phone, sid | account center, nickname edit |
| same | `findBindDeviceListByOwner(VIN)` | owner = `statusCode "0"` | after every login without local owner |
| same | `findH97BindUserList` / `findAllBindUserList` | user list | account center |
| same | `saveFacePrint[Tencent]`, `saveVoicePrint[Tencent]`, `save/deleteTencetnEigenvalueAccount{Face,Voice}Id` | enrollment (id = accountId+"FACEID" / accountId) | enroll / delete |
| same | `eigenvalueLoginWithTencent{Face,Voice}Id` | token + cookie + userInfo | face/voice login |
| same | `verifyTencentPassword`, `getRefreshTokenStatus` / `checkRefreshToken` | password check, token validity | sensitive ops, periodic |
| com.qinggan.soulmate | `getSoulMateSceneList` / `updateSoulMateSceneList` | refused smart scenes per uid (`type2Key` list) | init (retry 60 s), scene toggles |
| com.qinggan.ivoka, com.qinggan.ttsservice | `getAccountInfo` | name/sex/age for speech | token change (falls back locally) |
| com.qinggan.app.calendar | `/user/userScheduleInfo/*` (own Retrofit via TspManager) | calendar events | sync (optional) |

Server-only, not emulated: third-party OAuth (kuwo/ximalaya/xiaoai), cloud contacts, car plate update, radio favorites (dead code).

### 1.2 DataCenter (service in `com.qinggan.usersettingtracking`)

- Local store: `/data/data/com.qinggan.usersettingtracking/databases/user_state.db`, table `tb_state`
  (`key = md5_16(pkg-beanName-accountId)`, `userid`, `json`, `type`, `packageName`, `beanName`), exposed by an exported provider.
- Server: download `GET /user/userSetting/SeatActivity/8`, upload `PUT /user/userSetting/save` with `{content, deviceType="SeatActivity", type="8"}`.
  The whole per-user store is one blob: JSON array of `DataCenterBean` rows. After the first successful pull UST re-uploads the blob every 15 s.
- Gate: `commit()` writes only after a successful pull (`DataControlBean.isPullSuccess`). Offline every commit is dropped,
  and an empty pull makes VehicleAir clear seat memory. Logout or guest deletes the gate row.
- Pull triggers: `com.qinggan.account.logined`, connectivity change, client connect, commit before pull. A failed pull is not retried.

| Client process | Bean | Data | Status on 134 |
|---|---|---|---|
| com.qinggan.app.vehicle (VehicleAir) | `SeatMirrorCloudBean` | 3 seat+mirror memory positions with names | active |
| com.qinggan.app.setting | `SettingSyncBean` | theme/skin, navi display, screen lift, steering custom key, wireless charging, privacy, EQ (bass/mid/treble, eqValues, fader/balance, sound field, DTS), key tone, speed volume, TTS persona, voice wake word/modes | active |
| com.qinggan.app.video | `VideoDataBean` | search history | active (minor) |
| com.qinggan.app.vehiclesetting | `VehicleSettingBean` | as above | only on 97Y/97X (`useDataCenter()`), not on 134 |

Not synced anywhere: ambient light, HUD/cluster, navigation settings (Baidu has its own cloud).

## 2. Firmware gates that are not server calls

- Network check `NetWorkUtils.isNetworkConnected` / `NetUtil.isNetworkConnected` in Login (face login confirm, face/voice enroll, guest, nickname, logout).
- Tencent cookie: global SharedPreferences `AccountSPHelper` key `tencentCurrentCookie`; set only from `TencentLoginResult.data.cookie`.
  Without it enrollment and delete fail before any request.
- TSP readiness: `InitManager.init` result -> VehicleSetting `mTspConnect`, Setting `isInitTsp`, DataCenter `DataCenterTSP.isConnected`
  (latch may block pulls forever).
- Owner flag is reset to false on every face/voice/password login and restored only by `findBindDeviceListByOwner`.

## 3. Local caches wiped by a firmware update (`/data`)

Login Room `UserDb` (users, faceId/soundId slots, isOwner), Login prefs (cookie), VehicleSetting `QGSettings.Secure` cache,
VehicleAir prefs `seatPosition01..03<accountId>`, VehicleAir `drive_mode_*<accountId>` (QGSettings.Global),
Setting `Settings.Global setting_user_memory_<uid>`, SoulMate `files/sceneList`, UST `user_state.db`.
With the local server in place, everything that goes through the server is restored by the firmware itself on the first pull.

## 4. Design

### 4.1 One fake server at the HTTP layer
Hook `okhttp3.RealCall.getResponseWithInterceptorChain()` in each process, route by `request().url().encodedPath()` and method,
answer with a JSON body (`Response.Builder` + `ResponseBody.create`), read request bodies through `okio.Buffer`.
Retrofit/Gson build the beans themselves, so no per-bean Frida construction (the class of bug found in the review).
Unknown paths: answer a generic `{"statusCode":"0"}` or a configured error; never reach the network.
Same router in every process; process-specific code only for gates.

### 4.2 Store: SQLite
`/private/configs/voboost/local-server.db` (verify the path survives an update; the backup scripts copy it anyway),
opened from each process with WAL, so concurrent writers in different processes are safe.

```
users(account_id PK, uid, name, phone, avatar, is_owner, face_slot, voice_id, created_at)
user_data(account_id, path_key, value, updated_at, PK(account_id, path_key))   -- e.g. "userSetting/DongfengH97/vehicleSettings", "userSetting/SeatActivity/8", "soulmate/scenes"
meta(key PK, value)                                                              -- schema version, cookie
```
Existing `/private/configs/local_user_*.json` are imported once.

### 4.3 Agents per process

| Process | Agent | Beyond the HTTP router |
|---|---|---|
| com.qinggan.app.login | user-mod (reworked) | user management broadcasts, password-less switch, cookie, network gate, face/voice slot and owner persistence (Room <-> store), restore on empty Room |
| com.qinggan.app.vehiclesetting | vehicle-setting-mod (reworked) | TSP readiness gate |
| com.qinggan.usersettingtracking | new | `DataCenterTSP.isConnected` -> true, kick a pull after injection |
| com.qinggan.app.vehicle | new (small) | guard `SeatMemoryManager.updateStatusByJson("")` |
| com.qinggan.app.setting | router only | TSP readiness if needed |
| com.qinggan.soulmate | router only | |
| com.qinggan.ivoka, com.qinggan.ttsservice, com.qinggan.app.calendar | router only (optional) | |

## 5. To verify on the car

```
adb logcat -d | findstr /i "mCarType carType"
adb logcat -s VehicleMemoryManager | findstr /i "isCon tokenBean"
adb logcat | findstr /i "DataCenterTSP isConnected checkPull"
adb shell content query --uri content://com.qinggan.usersettingtracking.datacenterprovider/tb_state --projection key:userid:type:packageName:beanName
adb shell ls -lZ /private/configs
adb shell getprop com.qinggan.user_started
```
Also: does `/private` survive a firmware update; is `InitManager.init` successful offline.

## Status (2026-10-09)

Done (branch user-mod, tested only as unit tests, not on the car):
- lib/local-server-* + lib/local-store + lib/local-users + lib/okhttp-local-server: the server library.
- agents/datacenter-sync-mod (UserSettingTracking): install server, force DataCenterTSP connected, kick pull.
- agents/seat-memory-guard-mod (VehicleAir): block seat-memory wipe on empty sync.
- agents/vehicle-setting-mod: rewritten to the local server + force mTspConnect.
- Install folder D:\Instals\Car\Voyah\MM_fs\Scrips\voboost: voboost.bin inject lines added, installer push lines added,
  built agents copied to scripts/, voboost_backup.bat / voboost_restore.bat for /private/configs/voboost/local-server.db.

Login agent (agents/user-mod.js) — DATA PART DONE:
- installs the local server, imports existing Room users into the store, mirrors face/voice slot + owner
  changes from Room, and handles CREATE_USER/DELETE_USER/SET_OWNER/LIST_USERS broadcasts (lib/local-user-manager).
- lib/local-user-manager.js covers create/delete/owner/slots/import with tests.

Login agent — LOGIN WIRING DONE (all three items wired from user-mod main()):
1. `lib/login-gates.js` `installLoginGates(context)`: forces `RefreshTokenUtils.isTspConnect = true`
   and every `NetWorkUtils/NetUtil.isNetworkConnected()` to true, seeds `TencentCookieManager`.
2. same helper seeds `TencentCookieManager.setCurrentTencentCookie(LOCAL_COOKIE)` if empty.
3. `lib/login-switch.js` `installPasswordlessSwitch(context)`: hooks
   `QGViewManager.showLoginPwdView(AccountInfoBean)` and, instead of opening the dialog, calls
   `AccountManager.getInstance(context).requestPwdLoginByTencent(userInfo.getNumber(), '000000', resp)`
   with a no-op `ILoginResp$Stub`. The local server's `/base/user/pwdLoginWithTencent` route
   answers by phone, and the stock success path saves cookie/tokens, writes the account center,
   fires `com.qinggan.account.login` / `com.qinggan.account.logined`, closes the UI. On any error
   (null phone, missing class, stub registration refused) the original dialog is opened as a fallback.

Still not done:
- Setting process one write-only TSP call (camera privacy): non-fatal offline, no agent.
- Setting process: its one write-only TSP call (camera privacy) is non-fatal offline; no agent yet.
- Verify on the car: vehicle type 134, mTspConnect true, DataCenter pull/push, seat memory kept across login.


## Login wiring: exact hook points (reference)

Items 1-2 are implemented in `lib/login-gates.js` (`installLoginGates(context)` -> forceTspConnected +
forceNetworkConnected + seedCookie). The Login agent calls it in main() after getting the context.

Item 3 (tap a user -> log in, no password dialog) is in `lib/login-switch.js`
(`installPasswordlessSwitch(context)`). The Login agent calls it in main() right after the gates.

- Hook point: `com.qinggan.app.login.manager.QGViewManager.showLoginPwdView(AccountInfoBean userInfo)`
  (the method that today posts LoginPwdEvent to open the password dialog; called from UserAdapter on tap).
- Replaces the dialog with the stock Tencent password login using the user's phone:
  `com.qinggan.app.login.AccountManager.getInstance(context).requestPwdLoginByTencent(userInfo.getNumber(), '000000', resp)`
  - `userInfo.getNumber()` is the phone stored for the user (unique, +37544...).
  - `'000000'` is a non-empty placeholder; the local server does not check the password.
  - `resp` is a no-op `com.qinggan.app.login.ILoginResp$Stub` subclass; the stock success path
    already closes the UI and sends the login broadcasts.
- Request path answered by the local server: `POST /base/user/pwdLoginWithTencent`
  (route `passwordLogin` in lib/local-server-routes.js; body {deviceType, deviceId, phone, encryptPassword},
  matched by phone via findUserByLogin).
- The stock success path (LoginPwd.tencentLoginResultRestCallback) then sets the cookie, saves tokens,
  createOrUpdateLocalAccount, requestBindDeviceListByOwner (owner answered by the local server),
  loginSuccess + broadcasts, and returns to the launcher.
- Fallbacks: if `userInfo` is null, phone is empty, the stub cannot be registered, or the direct
  call throws, the original dialog is opened so switching is not silently broken.

With `lib/login-gates.js` and `lib/login-switch.js`, offline login and user switching are complete.
