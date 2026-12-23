# User Authentication & Settings Synchronization

## Overview

The `user-mod` agent provides a complete solution for user authentication modification and settings synchronization on the Voyah Android IVI system. It eliminates the need for backend server communication by storing all user data and settings locally.

### Key Features

- **Offline QR Code Flow** - Generate dummy QR codes without server
- **Local User Storage** - Store multiple users in `/private/configs/`
- **Settings Synchronization** - Save/load user preferences (seats, driving modes, etc.)
- **RPC Management** - Runtime user management via Frida RPC

## Usage

### Injecting the Agent

```bash
# Method 1: Target by process name (recommended)
frida -U -n com.qinggan.app.launcher \
  -l build/user-mod.js \
  --no-pause

# Method 2: Target by PID
adb shell "pidof com.qinggan.app.launcher"
frida -U -p <PID> -l build/user-mod.js --no-pause

# With parameters (for ru.voboost integration)
frida-inject -n com.qinggan.app.launcher \
  -s /data/local/tmp/test/user-mod.js \
  --parameters '{"config": {...}}'
```

### Verify Injection

```bash
# Check if script loaded successfully
adb logcat | grep user-mod
# Expected: [+] user-mod: User auth mod agent started
```

## How It Works

### Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    User Data Flow                           │
├─────────────────────────────────────────────────────────────┤
│                                                             │
│  1. Initial Setup                                           │
│     └── default-user.json → /private/configs/1.json        │
│                                                             │
│  2. Settings Save (App → File)                             │
│     ┌────────────────┐         ┌───────────────┐           │
│     │   App Call     │ ──────> │ user-mod hook │ ─────>    │
│     │ (e.g., seat    │         │  saves to     │           │
│     │  position)     │         │  user.json    │           │
│     └────────────────┘         └───────────────┘           │
│                                                             │
│  3. Settings Load (File → App)                            │
│     ┌────────────────┐         ┌───────────────┐           │
│     │   App Request  │ <────── │ user-mod hook │ <──────   │
│     │ (e.g., get    │         │  returns from │           │
│     │  preferences)  │         │  user.json    │           │
│     └────────────────┘         └───────────────┘           │
│                                                             │
└─────────────────────────────────────────────────────────────┘
```

## User Data Structure

### Default User Template (`resource/default-user.json`)

```json
{
    "user_id": "1",
    "face_id": -1,
    "sound_id": 0,
    "account_id": "default_001",
    "access_token": "",
    "refresh_token": "",
    "name": "User",
    "number": "+79000000000",
    "icon_path": "/private/avatar/default.png",
    "is_owner": true,
    "avatar_base64": "",
    "settings": {
        "driving_mode": 1,
        "seat_position": {
            "driverSeatBack": 100,
            "driverSeatSlide": 50,
            "driverSeatHeight": 30,
            "driverSeatAngle": 5
        },
        "device_settings": {}
    },
    "created_at": "2026-01-01T00:00:00.000Z",
    "updated_at": "2026-01-01T00:00:00.000Z"
}
```

### Local User Files (`/private/configs/{userId}.json`)

Each user has a dedicated JSON file with the same structure as the default template.

## API Hooks

### QR Code Flow (No Server Required)

#### 1. `TspManager.getQRRandomCode(vin, pdsn)`

**Purpose:** Generate QR code URL for login

**Behavior:** Returns dummy URL instead of calling server

```javascript
// Hook implementation
TspManager.getQRRandomCode.overload('java.lang.String', 'java.lang.String')
    .implementation = function(vin, pdsn) {
        const dummyUrl = 'http://127.0.0.1:8080/qr/dummy';
        return dummyUrl;
    };
```

#### 2. `LoginServiceInterfaceImpl.requestBindUserList()`

**Purpose:** Get list of users bound to account

**Behavior:** Returns default user from local file

```javascript
// Hook implementation
LoginServiceInterfaceImpl.requestBindUserList.implementation = function() {
    const userList = Java.array('java.lang.Object', [defaultUserData]);
    return userList;
};
```

### Settings Synchronization

#### 1. `TspManager.addUserDeviceSettingPreference(deviceId, type, value, callback)`

**Purpose:** Save device-specific settings (camera, doors, etc.)

**Behavior:** Saves to local user file instead of calling server

| Parameter | Type | Description |
|-----------|------|-------------|
| deviceId | String | Unique device identifier |
| type | int | Setting type code |
| value | String | Setting value as JSON string |
| callback | RestCallback | Callback (not called - handled locally) |

**Example:**
```javascript
// When user changes camera privacy mode:
TspManager.addUserDeviceSettingPreference(
    "device_001",           // deviceId
    1,                      // type (camera)
    "{\"mode\":\"off\"}"    // value
);
```

#### 2. `TspManager.addUserSettingPreference(deviceType, type, content, callback)`

**Purpose:** Save general settings (weather, themes, etc.)

| Parameter | Type | Description |
|-----------|------|-------------|
| deviceType | String | Device type identifier |
| type | String | Setting category/type |
| content | String | JSON content of setting |
| callback | RestCallback | Callback (not called) |

**Example:**
```javascript
// When user saves weather settings:
TspManager.addUserSettingPreference(
    "system",
    "weather_config",
    "{\"api_key\":\"xxx\",\"city\":\"Beijing\"}"
);
```

#### 3. `TspManager.getUserSettingPreference(deviceType, type, callback)`

**Purpose:** Get user settings from server

**Behavior:** Returns cached values from local file

| Parameter | Type | Description |
|-----------|------|-------------|
| deviceType | String | Device type identifier |
| type | String | Setting category/type |
| callback | RestCallback | Called with cached value |

#### 4. `TspManager.getNewUserSettingPreference(deviceType, type, callback)`

**Purpose:** Get new format settings (key feature!)

**Behavior:** Returns cached values from local file

This is the **KEY API** - most modern Android systems use this newer method for settings.

#### 5. `TspManager.syncDevice(softwareVersion, hardwareVersion, engineCode, callback)`

**Purpose:** Full device synchronization on startup

**Behavior:** Loads all user settings from files during system initialization

## RPC Exports

Runtime management of users via Frida RPC:

### `saveCurrentUserData(userId)`

Saves current user data to file.

```javascript
rpc.exports.saveCurrentUserData('123');
// Returns: true/false
```

### `loadUserData(userId)`

Loads user data from file.

```javascript
const userData = rpc.exports.loadUserData('123');
// Returns: Object or null
```

### `listSavedUsers()`

Lists all saved users.

```javascript
const users = rpc.exports.listSavedUsers();
// Returns: ['1', '2', 'user_abc']
```

## Process Selection

The `user-mod` agent must be injected into the **Launcher process**:

```bash
# Find and inject into Launcher process (main home screen)
frida -U -n com.qinggan.app.launcher \
  -l build/user-mod.js \
  --no-pause

# Alternative: find by PID
adb shell "pidof com.qinggan.app.launcher"
frida -U -p <PID> -l build/user-mod.js --no-pause
```

**Why Launcher?**

| Component | Location | Process |
|-----------|----------|---------|
| `TspManager.getInstance()` | Called from Launcher context | `com.qinggan.app.launcher` |
| `LoginServiceInterfaceImpl.requestBindUserList()` | User list request | `com.qinggan.app.launcher` |
| `addUserSettingPreference()` | Settings save calls | `com.qinggan.app.launcher` |
| `getUserSettingPreference()` | Settings load calls | `com.qinggan.app.launcher` |
| `TspManager.syncDevice()` | System sync (called by Launcher) | `com.qinggan.systemservice` |

### Architecture

```
┌─────────────────────────────────────────────────────────────┐
│              Process Architecture                           │
├─────────────────────────────────────────────────────────────┤
│                                                             │
│  ┌──────────────────────────────────────────────┐          │
│  │  com.qinggan.app.launcher (MAIN PROCESS)    │          │
│  │  ├─ TspManager.getInstance()                │          │
│  │  ├─ LoginServiceInterfaceImpl               │          │
│  │  └─ Settings API calls                      │          │
│  └──────────────────────────────────────────────┘          │
│                    │                                         │
│                    ▼                                         │
│  ┌──────────────────────────────────────────────┐          │
│  │  com.qinggan.systemservice (SYSTEM SERVICE) │          │
│  │  ├─ syncDevice()                            │          │
│  │  └─ Other system services                   │          │
│  └──────────────────────────────────────────────┘          │
│                                                             │
└─────────────────────────────────────────────────────────────┘
```

## Configuration

### File Paths

| Path | Description |
|------|-------------|
| `/data/local/tmp/voboost/default-user.json` | Default user template |
| `/private/configs/` | Directory for user files |
| `/private/configs/{userId}.json` | Individual user file |

### Setting Up New User

1. Copy `resource/default-user.json` to your device:

```bash
adb push resource/default-user.json /data/local/tmp/voboost/
```

2. The agent automatically creates `/private/configs/1.json` on first run

3. For additional users, manually create files:

```bash
adb shell "echo '{"user_id":"2","name":"Passenger",...}' > /private/configs/2.json"
```

## Usage Examples

### Basic Agent Usage

```javascript
import { Logger } from '../lib/logger.js';
import { INFO, DEBUG, ERROR } from './user-mod-log.js';
import {
    runAgent,
    DEFAULT_USER_FILE,
    USER_CONFIG_DIR,
    initDefaultUser,
} from '../lib/utils.js';

const logger = new Logger('my-agent');

// Load user data
function loadUser(userId) {
    const userData = loadUserConfig(userId, logger);
    if (userData) {
        logger.info(INFO.USER_LOADED + userId);
        return userData;
    }
    return null;
}

runAgent(main);
```

### Checking User Existence

```javascript
const users = listUsers(logger);
if (users.includes('123')) {
    const userData = loadUserConfig('123', logger);
    // Use user data...
}
```

### Modifying User Settings

```javascript
// Load existing user
let userData = loadUserConfig('1', logger);

// Modify settings
userData.settings.driving_mode = 2;  // Switch to EV mode
userData.settings.seat_position.driverSeatSlide = 60;

// Save updated data
saveUserConfig('1', userData, logger);
```

### RPC Integration

```kotlin
// In Android app (ru.voboost)
val params = JSONObject().apply {
    put("userId", "123")
}

fridaManager.injectScript(
    targetProcess = "com.qinggan.app.launcher",
    scriptPath = "/data/local/tmp/test/user-mod.js",
    params = params
)

// Later, use RPC to load user:
val result = fridaManager.rpc("loadUserData", JSONObject().apply {
    put("userId", "456")
})
```

## Logging

### Log Levels

| Level | Tag | Purpose |
|-------|-----|---------|
| INFO | `[+]` | User lifecycle events, save/load operations |
| DEBUG | `[*]` | Hook installations, parameter values |
| ERROR | `[-]` | Failed operations, missing files |

### Example Log Output

```
2026-06-02 15:30:45.123 [+] user-mod: User auth mod agent starting
2026-06-02 15:30:45.456 [*] user-mod: Loading default user from: /data/local/tmp/voboost/default-user.json
2026-06-02 15:30:45.789 [+] user-mod: Default user initialized
2026-06-02 15:30:46.012 [*] user-mod: Hook installed for method: TspManager.getQRRandomCode
2026-06-02 15:30:46.345 [+] user-mod: User data loaded:
2026-06-02 15:30:47.678 [*] user-mod: Settings saved for user: device_001
```

## Testing

### Manual Test Steps

1. **Start Frida server on device:**
   ```bash
   adb shell "/data/local/tmp/test/frida-server"
   ```

2. **Inject the agent:**
   ```bash
   frida -U -n com.qinggan.app.launcher \
     -l build/user-mod.js \
     --no-pause
   ```

3. **Check logs:**
   ```bash
   adb logcat | grep user-mod
   ```

4. **Verify user files:**
   ```bash
   adb shell "ls -la /private/configs/"
   adb shell "cat /private/configs/1.json"
   ```

### Test Scenarios

| Scenario | Expected Result |
|----------|-----------------|
| First run after install | `/private/configs/1.json` created from default-user.json |
| Changing seat position | Value saved to user file, no server call |
| Reading preferences | Values returned from local cache |
| Adding new user | File created in `/private/configs/{userId}.json` |

## Troubleshooting

### Common Issues

**Issue:** User file not created on first run

**Solution:** Check permissions on `/private/configs/`
```bash
adb shell "mkdir -p /private/configs"
adb shell "chmod 755 /private/configs"
```

**Issue:** Settings not saving

**Solution:** Verify hook installation in logs:
```
[*] user-mod: Hook installed for method: TspManager.addUserSettingPreference
```

**Issue:** Old settings returned after update

**Solution:** Clear cache or restart app with user logout/login cycle

## Future Enhancements

- [ ] Multi-user switching support
- [ ] User profile management (create/delete users)
- [ ] Settings conflict resolution (server vs local)
- [ ] Incremental sync with server backup
- [ ] User settings versioning
