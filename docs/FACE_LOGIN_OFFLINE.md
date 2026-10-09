# Offline Face Login Implementation

**Дата**: 2026-07-23  
**Статус**: ✅ Реализовано  

## Обзор

Реализована полная эмуляция сервера для работы с Face ID в оффлайн режиме. Система позволяет:
1. **Регистрировать** Face ID пользователя без обращения к серверу
2. **Входить** по Face ID используя локально сохранённые данные

## Архитектура

### Ключевые компоненты

#### 1. Формат facePrintId

```javascript
// accountId + "FACEID"
const facePrintId = "local_user_001FACEID";

// Извлечение accountId:
const accountId = facePrintId.substring(0, facePrintId.length - 6);
// Результат: "local_user_001"
```

#### 2. Структура данных пользователя (JSON)

```json
{
    "user_id": "local_user_001",
    "face_id": 1721739845123,  // -1 = не зарегистрирован, число = зарегистрирован
    "sound_id": 0,
    "account_id": "local_user_001",
    ...
}
```

### Хуки

#### hookSaveFacePrint()

**Цель**: Эмулировать регистрацию Face ID на сервере

**Точка перехвата**: `TspManager.saveFacePrintTencent(facePrintId, vin, cookie, callback)`

**Логика**:
1. Извлекает `accountId` из `facePrintId` (убирая "FACEID")
2. Находит пользователя в JSON файлах по `accountId`
3. Генерирует фейковый `face_id` (использует `Date.now()`)
4. Сохраняет обновлённые данные обратно в JSON файл
5. Возвращает успех серверу (`BaseBean` с statusCode='0')

**Логи**:
- `INFO.FACE_ID_SAVED`: "Face ID saved for user: local_user_001 with face_id=1721739845123"
- `DEBUG.FACE_PRINT_REGISTERED`: "Face print registered for user: local_user_001"

#### hookEigenvalueLoginWithTencentFaceId()

**Цель**: Эмулировать аутентификацию по Face ID на сервере

**Точка перехвата**: `TspManager.eigenvalueLoginWithTencentFaceId(faceId, vin, callback)`

**Логика**:
1. Извлекает `accountId` из `faceId` (убирая "FACEID")
2. Находит пользователя в JSON файлах по `accountId`
3. Проверяет что `face_id !== -1` (зарегистрирован)
4. Генерирует свежие JWT токены для пользователя
5. Создаёт `TencentLoginResult` с данными пользователя
6. Возвращает успех серверу

**Ошибки**:
- Пользователь не найден → `RestError` с сообщением "User not found"
- Face ID не зарегистрирован (`face_id === -1`) → `RestError` с сообщением "Face ID not registered"

**Логи**:
- `DEBUG.FACE_LOGIN_SUCCESS`: "Face login success for user: local_user_001"
- `ERROR.FACE_LOGIN_FAILED`: "Face login failed: User not found" или "Face ID not registered"

## Полный флоу

### Регистрация Face ID (оффлайн)

```
1. Пользователь нажимает "Записать лицо" в UI
   → H97RecordFaceView записывает изображение с камеры
   → DMS возвращает faceId от камеры
   
2. saveFacePrint(faceId):
   → facePrintId = accountId + "FACEID"  (например: "local_user_001FACEID")
   → AccountManager.saveFacePrint(facePrintId, callback)
     → LoginServiceInterfaceImpl.saveFacePrint()
       → LoginService.putFace()
         → TspManager.saveFacePrintTencent(facePrintId, vin, cookie)
           ← ✅ ПЕРЕХВАЧЕНО hookSaveFacePrint()!
             → accountId = facePrintId.substring(0, length-6)
             → userData = loadUserConfig(accountId)
             → userData.face_id = Date.now()  // Генерируем фейковый ID
             → saveUserConfig(accountId, userData)
             → callback.success(BaseBean{statusCode='0'})
             
3. UI показывает успех регистрации
   → Face ID сохранён локально в JSON файле!
```

### Вход по Face ID (оффлайн)

```
1. Пользователь выбирает иконку с лицом в UI выбора пользователей
   → AccountManager.loginByFacePrint(faceId, callback)
   
2. LoginFace.loginByFacePrint():
   → TspManager.eigenvalueLoginWithTencentFaceId(faceId, vin)
     ← ✅ ПЕРЕХВАЧЕНО hookEigenvalueLoginWithTencentFaceId()!
       → accountId = faceId.substring(0, length-6)
       → userData = loadUserConfig(accountId)
       → if (userData.face_id === -1) return error
       → tokens = generateAuthTokens(userData.qr_uid, userData.account_id)
       → result = TencentLoginResult{
           statusCode='0',
           data={
             accesstoken=tokens.access_token,
             refreshtoken=tokens.refresh_token,
             userInfo={uid, mobilePhone, nickName, ...}
           }
         }
       → callback.success(result)
       
3. LoginFace.tencentFaceLoginCallback.success():
   → AuthLoginResponseItem = TencentLoginAfterUtil.castPateoAuthLoginResponseItem(data)
   → noGuestLogin.success(authLoginResponseItem)
     → accountId = faceId.substring(0, length-6)
     → accountInfoBean = UserDbManager.getAccountByAccountId(accountId)
       ← ✅ Работает! Пользователь есть в Room DB
     → AfterLoginUtil.loginSuccess()
     → AfterLoginUtil.saveLoginData()
     → AfterLoginUtil.createOrUpdateLocalAccountLock()
     
4. UI показывает успешный вход!
```

## Тестирование

### Сценарий 1: Регистрация Face ID

```bash
# 1. Создать пользователя через Broadcast Intent
adb shell am broadcast -a com.voboost.CREATE_USER --es name "Test User"

# 2. Проверить что создан файл
adb shell cat /private/configs/local_user_001.json | grep face_id
# Ожидаем: "face_id": -1

# 3. Запустить регистрацию Face ID (через UI)
# → Нажать на иконку камеры рядом с пользователем
# → Разрешить доступ к камере
# → Сфотографировать лицо

# 4. Проверить что face_id обновился
adb shell cat /private/configs/local_user_001.json | grep face_id
# Ожидаем: "face_id": 1721739845123 (число, не -1)

# 5. Проверить логи
adb logcat | grep -i "Face ID saved"
```

### Сценарий 2: Вход по Face ID

```bash
# 1. Убедиться что face_id зарегистрирован (см. Сценарий 1)

# 2. Выйти из системы (или перезагрузить устройство)

# 3. На экране выбора пользователей нажать на иконку лица
# → Должен начаться процесс распознавания

# 4. Проверить логи
adb logcat | grep -i "Face login success"
# Ожидаем: "Face login success for user: local_user_001"

# 5. Проверить что пользователь вошёл
adb logcat | grep -i "loginSuccess"
```

### Сценарий 3: Ошибка - Face ID не зарегистрирован

```bash
# 1. Создать пользователя БЕЗ регистрации Face ID

# 2. Попытаться войти по Face ID
# → Должна появиться ошибка "Face ID not registered"

# 3. Проверить логи
adb logcat | grep -i "Face login failed"
# Ожидаем: "Face login failed: Face ID not registered for user: local_user_001"
```

## Известные ограничения

1. **Фейковый face_id**: Используется `Date.now()` вместо реального биометрического хеша от DMS камеры
2. **Отсутствие проверки лица**: Система не проверяет реальное лицо пользователя, только совпадение accountId
3. **Room DB синхронизация**: Face ID сохраняется в JSON файлы, но НЕ обновляется в Room DB (это может вызвать рассинхрон при перезагрузке)

## Будущие улучшения

1. **Синхронизация с Room DB**: Добавить вызов `UserDbManager.updateUser()` после сохранения face_id в JSON
2. **Безопасный storage**: Шифрование face_id в JSON файлах
3. **Поддержка voice ID**: Аналогичная реализация для голосовой аутентификации

## Связанные файлы

- `agents/tsp-service-mod.js` - Основные хуки
- `agents/tsp-service-mod-log.js` - Лог-константы
- `resource/default-user.json` - Шаблон пользователя с полем `face_id`
- `build/tsp-service-mod.js` - Собранный файл для инжекта
