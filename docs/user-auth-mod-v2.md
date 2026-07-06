# User Auth Mod - High Level Approach (v2)

## Overview

Версия 2 использует **HIGH-LEVEL подход** через перехват `TencentLoginAfterUtil.tencentQRLoginSuccess()`. Это позволяет сохранить всю инфраструктуру приложения при создании пользователей.

## Architecture Flow

```
┌─────────────────────────────────────────────────────────────────────┐
│ 1. UI: User clicks QR button → TspManager.getQRRandomCode()        │
└─────────────────────────────────────────────────────────────────────┘
                              ↓ (hooked by hookGetQRRandomCode)
                    Returns dummy QR code (no server call)

┌─────────────────────────────────────────────────────────────────────┐
│ 2. User scans QR → TspManager.getScanQrCodeResult()                │
└─────────────────────────────────────────────────────────────────────┘
                              ↓ (hooked by hookGetScanQrCodeResult)
                    Returns fake TencentLoginResult with eternal JWT

┌─────────────────────────────────────────────────────────────────────┐
│ 3. TencentLoginAfterUtil.tencentQRLoginSuccess() - KEY HOOK!       │
└─────────────────────────────────────────────────────────────────────┘
                              ↓ (hooked by hookTencentQRLoginSuccess)
                    Creates fake AuthLoginResponseItem with valid JWT
                    → Full login flow executes normally!

┌─────────────────────────────────────────────────────────────────────┐
│ 4. AfterLoginUtil.createOrUpdateLocalAccountLock()                 │
│    ├── Validates token via TokenParser                             │
│    ├── Checks account limit (max 11 users)                         │
│    ├── Creates/updates user in Room DB                            │
│    └── Downloads avatar                                            │
└─────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────┐
│ 5. AfterLoginUtil.loginSuccess()                                   │
│    ├── Switches current account                                    │
│    ├── Publishes "com.qinggan.account.login" event                │
│    └── Updates UI                                                  │
└─────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────┐
│ 6. Side effects:                                                   │
│    ├── PateoEcologyAccountManager.refreshPateoUser()              │
│    ├── LoginService.notifyQrLoginSuccess() → Callbacks            │
│    └── If no owner: requestBindDeviceListByOwner()                │
└─────────────────────────────────────────────────────────────────────┘
```

## Key Benefits

| Feature | Low Level (UserDbManager) | High Level (TencentLoginAfterUtil) |
|---------|---------------------------|------------------------------------|
| User creation | ✅ Direct | ✅ Full flow |
| UI updates | ❌ Manual switchAccount needed | ✅ Automatic |
| QGBus events | ❌ Must publish manually | ✅ Automatic |
| Avatar download | ❌ Not called | ✅ Automatic |
| Account limit (11) | ❌ Bypassed | ✅ Enforced |
| Device binding | ❌ Not triggered | ✅ Triggered if owner missing |

## Implementation

### Key Functions:

1. **`generateAuthTokens(userData)`** - Generates JWT tokens with proper `TokenUserInfo` payload
   - Fields: uid, aid, lid, lty, did, dty, jti, rti, exp
   - Tokens are eternal (exp = 9999999999)

2. **`createFakeAuthLoginResponseItem(userData)`** - Creates `AuthLoginResponseItem` from user data
   - Uses `generateAuthTokens()` for valid JWT tokens
   - Properly structures `UserInfo` and `Data`

3. **`hookTencentQRLoginSuccess()`** - Intercepts QR login flow
   - Checks if accountId starts with `local_`
   - If managed user: creates fake AuthLoginResponseItem and calls original method
   - Original flow continues normally (UI update, events, etc.)

4. **`createUser(filePath)`** - HIGH-LEVEL user creation via Broadcast Intent
   - Loads user data from JSON file
   - Generates proper JWT tokens with TokenUserInfo payload
   - Creates AuthLoginResponseItem
   - Calls AfterLoginUtil.createOrUpdateLocalAccountLock() with HIGH-LEVEL object
   - Triggers full app flow: UI updates, QGBus events, avatar download

5. **`restoreUsers()`** - Restores all users from JSON files using HIGH-LEVEL approach
   - Scans USER_CONFIG_DIR for user JSON files
   - Skips users that already exist in Room DB
   - Uses createFakeAuthLoginResponseItem() and AfterLoginUtil.createOrUpdateLocalAccountLock()

## Token Structure

### JWT Payload for TokenUserInfo:
```json
{
  "exp": 9999999999,
  "uid": <user_id>,
  "aid": "<account_id>",
  "lid": "pateo",
  "lty": 1,
  "did": "0000000000000000",
  "dty": 0,
  "jti": "jwt-<timestamp>",
  "rti": "refresh-<timestamp>"
}
```

## Usage

### Create User via Broadcast (RECOMMENDED):

```bash
# 1. Prepare user JSON file (see resource/user-template.json for example)
{
    "qr_uid": 1002,
    "qr_mobile": "+79000000001",
    "qr_nick": "User 2",
    "account_id": "local_user_2",
    "is_owner": false
}

# 2. Push file to device (e.g., /sdcard/)
adb push user_2.json /sdcard/user_2.json

# 3. Send Broadcast Intent
adb shell am broadcast \
    -a com.voboost.CREATE_USER \
    --es file_path /sdcard/user_2.json
```

### Create User via RPC (Frida):

```javascript
// Save current user data to file
rpc.exports.saveCurrentUserData('user_001')

// Load and restore users from files
rpc.exports.restoreUsers()

// List saved users
rpc.exports.listSavedUsers()
```

## Files Modified

- `agents/user-mod.js` - Added/updated:
  - `generateAuthTokens()` - JWT token generator with TokenUserInfo payload
  - `createFakeAuthLoginResponseItem()` - Creates fake AuthLoginResponseItem
  - `hookTencentQRLoginSuccess()` - High-level QR login interceptor
  - `createUser(filePath)` - HIGH-LEVEL user creation via Broadcast Intent
  - `restoreUsers()` - Restores users using HIGH-LEVEL approach

- `resource/user-template.json` - Template JSON file for user data

## Testing

### Via Broadcast Intent (Recommended):

1. Prepare user JSON file using `resource/user-template.json` as reference:
   ```json
   {
       "qr_uid": 1002,
       "qr_mobile": "+79000000001",
       "qr_nick": "User 2",
       "account_id": "local_user_2"
   }
   ```

2. Push file to device:
   ```bash
   adb push user_2.json /sdcard/user_2.json
   ```

3. Send Broadcast Intent:
   ```bash
   adb shell am broadcast \
       -a com.voboost.CREATE_USER \
       --es file_path /sdcard/user_2.json
   ```

4. Verify user is created with:
   - UI updated (new account in switcher)
   - Event broadcasted (`com.qinggan.account.login`)
   - Account in Room DB (`UserDbManager`)
   - Settings loaded from file (`/private/configs/user_X.json`)

### Via RPC:

```javascript
// Save current user data to file
rpc.exports.saveCurrentUserData('user_001')

// Restore all users from files
rpc.exports.restoreUsers()

// List saved users
rpc.exports.listSavedUsers()
```

## Comparison: v1 vs v2

| Aspect | v1 (Direct UserDbManager) | v2 (HIGH-LEVEL via AfterLoginUtil) |
|--------|---------------------------|-----------------------------------|
| Complexity | Low | Medium |
| Reliability | High | High (uses app flow) |
| UI Updates | Manual | Automatic |
| Events | Manual | Automatic |
| Token validation | Bypassed | Working (valid JWT with TokenUserInfo) |
| Recommended for | Simple user management | Full QR login simulation |

**Conclusion:** v2 is recommended for full user authentication flow, v1 for simple direct user management.

## User JSON File Format

```json
{
    "qr_uid": 1001,
    "qr_mobile": "+79000000000",
    "qr_nick": "User Name",
    "account_id": "local_user_1",
    "is_owner": true,
    "settings": {
        "driving_mode": 1,
        "seat_position": {
            "driverSeatBack": 100,
            "driverSeatSlide": 50
        },
        "device_settings": {}
    }
}
```

**Required fields:**
- `qr_uid` - User ID (integer)
- `qr_nick` - Nickname/username
- `account_id` - Account ID (must start with `local_` for managed users)

**Optional fields:**
- `qr_mobile` - Mobile phone number
- `is_owner` - Whether this is the car owner (default: false)
- `settings` - User settings object

