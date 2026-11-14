// Baidu universal parking (com.baidu.universalparking) hardcodes part of its UI text
// in the DEX code and layout attributes, so the RuVoyah resource overlay cannot reach it.
// This agent translates those leftovers at runtime: every TextView label (including the
// FloatingButton internal TextView and GraphTagView tags) and every HmiTts voice prompt.
// It also widens the 40dp route-pill TextView so the Russian label is not clipped.
import { Logger } from '../lib/logger.js';
import { INFO, DEBUG, ERROR } from './parking-i18n-log.js';
import { runAgent, getAndroidContext } from '../lib/utils.js';

const logger = new Logger('parking-i18n-mod');

// Chinese TTS is disabled on the car; phrases are spoken by the voboost-voice assistant.
const SPEAK_ACTION = 'ru.voboost.voice.SPEAK';
const VOICE_PACKAGE = 'ru.voboost.voice';
// Patched dark-theme skin (Russian mode cards). The stock skin is re-extracted from the
// signed APK assets on every launch and bypasses the resource overlay, so loadSkin is
// pointed at this persistent copy instead.
const SKIN_PATH = '/data/local/tmp/voboost/parking-skin/skinapk.skin';
let IntentClass = null;

function sendToVoice(text, priority) {
    try {
        const context = getAndroidContext(logger);
        if (context === null) return;
        if (IntentClass === null) IntentClass = Java.use('android.content.Intent');
        const intent = IntentClass.$new(SPEAK_ACTION);
        intent.setPackage(VOICE_PACKAGE);
        intent.putExtra.overload('java.lang.String', 'java.lang.String').call(intent, 'text', text);
        intent.putExtra.overload('java.lang.String', 'int').call(intent, 'priority', priority);
        context.sendBroadcast(intent);
        logger.debug(`${DEBUG.SPEAK_SENT} ${text}`);
    } catch (e) {
        logger.error(`${ERROR.BROADCAST} ${e.message}`);
    }
}

// Hardcoded Chinese fragments -> Russian, longest first so compounds win over parts.
const FRAGMENTS = [
    [
        '功能无法正常使用，为了保证您更好的体验，请授权开启',
        'Для полноценной работы функции разрешите доступ',
    ],
    ['名称保存失败，请稍后再试', 'Не удалось сохранить название, попробуйте позже'],
    ['名称保存失败,请稍后再试', 'Не удалось сохранить название, попробуйте позже'],
    ['路线删除失败，请稍后再试', 'Не удалось удалить маршрут, попробуйте позже'],
    ['路线名称只支持中英文或数字', 'Название маршрута: только буквы и цифры'],
    ['车端响应语音关闭失败', 'Не удалось выключить голосовой ответ автомобиля'],
    ['车端响应语音开启失败', 'Не удалось включить голосовой ответ автомобиля'],
    ['路线名称不能为空', 'Название маршрута не может быть пустым'],
    ['确认删除路线么？', 'Удалить маршрут?'],
    ['已有路线名称', 'Название маршрута уже занято'],
    ['路线名称相同', 'Такое название маршрута уже есть'],
    ['请注意接管车辆', 'Будьте готовы взять управление на себя'],
    ['删除路线失败', 'Не удалось удалить маршрут'],
    ['加载中，请稍候', 'Загрузка, подождите'],
    ['泊车已退出', 'Парковка завершена'],
    ['泊入附近车位', 'Парковка на ближайшем месте'],
    ['距离接驾点', 'До точки посадки'],
    ['距离终点', 'До конечной точки'],
    ['开始入库', 'Начать заезд'],
    ['开始出库', 'Начать выезд'],
    ['自动泊车', 'Автопарковка'],
    ['打开记忆泊车', 'Включить память парковки'],
    ['关闭记忆泊车', 'Выключить память парковки'],
    ['打开自动泊车', 'Включить автопарковку'],
    ['关闭自动泊车', 'Выключить автопарковку'],
    ['与车端连接正常', 'Связь с автомобилем в норме'],
    ['与车端连接断开', 'Связь с автомобилем потеряна'],
    ['开关失败原因', 'Причина отказа переключателя'],
    ['ACU开关信号', 'Сигнал переключателя ACU'],
    ['博泰语义', 'Семантика Pateo'],
    ['配置文件有效时间', 'Срок действия конфига'],
    ['等待车端处理', 'Ожидание ответа автомобиля'],
    ['等待车端状态', 'Ожидание состояния автомобиля'],
    ['车端状态就绪', 'Автомобиль готов'],
    ['删除中,请稍候', 'Удаление, подождите'],
    ['路线修改中,请稍候', 'Изменение маршрута, подождите'],
    ['路线生成中,约', 'Маршрут создаётся, ок.'],
    ['路线生成中', 'Маршрут создаётся'],
    ['路线匹配中', 'Подбор маршрута'],
    ['路线不存在', 'Маршрут не существует'],
    ['无效路线', 'Недействительный маршрут'],
    ['无效值', 'Недействительное значение'],
    ['默认策略', 'Политика по умолчанию'],
    ['默认值', 'По умолчанию'],
    ['未知错误', 'Неизвестная ошибка'],
    ['连接失败', 'Ошибка подключения'],
    ['服务已断开', 'Сервис отключён'],
    ['AIDL服务断开', 'Сервис AIDL отключён'],
    ['使用距离', 'Дистанция использования'],
    ['累计使用', 'Всего использовано'],
    ['本次用时', 'Время заезда'],
    ['内存检测', 'Проверка памяти'],
    ['帧率检测', 'Проверка FPS'],
    ['点击了设置', 'Нажаты настройки'],
    ['当前界面', 'Текущий экран'],
    ['Debug模式', 'Режим отладки'],
    ['App版本', 'Версия приложения'],
    ['拖动卡片可调整顺序', 'Перетаскивайте карточки для сортировки'],
    ['左前门', 'Левая передняя дверь'],
    ['右前门', 'Правая передняя дверь'],
    ['左后门', 'Левая задняя дверь'],
    ['右后门', 'Правая задняя дверь'],
    ['前引擎盖', 'Капот'],
    ['后备箱', 'Багажник'],
    ['请关闭', 'Закройте'],
    ['加载中', 'Загрузка'],
    ['悬浮窗', 'Плавающее окно'],
    ['教学中', 'Обучение'],
    ['提示', 'Подсказка'],
    ['照片', 'Фото'],
    ['地图', 'Карта'],
    ['状态', 'Статус'],
    ['未知', 'Неизвестно'],
    ['同意', 'Принять'],
    ['取消', 'Отмена'],
    ['关闭', 'Закрыть'],
    ['开启', 'Включить'],
    ['确定 3s', 'ОК 3 с'],
    ['确定 ', 'ОК '],
    ['确定', 'ОК'],
    ['退出', 'Выход'],
    ['入库', 'Заезд'],
    ['出库', 'Выезд'],
    ['泊入', 'Парковка'],
    ['泊出', 'Выезд'],
    ['使用 ', 'Использование '],
    ['车辆在', 'Автомобиль находится'],
].sort((a, b) => b[0].length - a[0].length);

// Applied after the fragments: default route names and numeric units.
const ROUTE_NUM = /路线(\d+)/g;
const UNITS = [
    [/(\d)\s*米/g, '$1 м'],
    [/(\d)\s*秒/g, '$1 с'],
    [/(\d)\s*分钟/g, '$1 мин'],
    [/(\d)\s*小时/g, '$1 ч'],
    [/(\d)\s*次/g, '$1 раз'],
];
const TAIL_FRAGMENTS = [['路线', 'Маршрут']];

const PILL_LABEL = 'Маршруты';
const WRAP_CONTENT = -2;
const UNKNOWN_CAP = 300;
const unknownSeen = new Set();

function hasCjk(s) {
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c >= 0x4e00 && c <= 0x9fff) return true;
    }
    return false;
}

function translate(s) {
    if (!hasCjk(s)) return null;
    let out = s;
    for (const [cn, ru] of FRAGMENTS) out = out.split(cn).join(ru);
    out = out.replace(ROUTE_NUM, 'Маршрут $1');
    for (const [re, ru] of UNITS) out = out.replace(re, ru);
    for (const [cn, ru] of TAIL_FRAGMENTS) out = out.split(cn).join(ru);
    if (out === s) {
        if (unknownSeen.size < UNKNOWN_CAP && !unknownSeen.has(s)) {
            unknownSeen.add(s);
            logger.debug(`${DEBUG.UNKNOWN_CJK} ${s}`);
        }
        return null;
    }
    if (hasCjk(out) && unknownSeen.size < UNKNOWN_CAP && !unknownSeen.has(out)) {
        unknownSeen.add(out);
        logger.debug(`${DEBUG.UNKNOWN_CJK} ${out}`);
    }
    return out;
}

function translateCharSequence(text) {
    if (text === null || text === undefined) return null;
    try {
        return translate(String(text));
    } catch (e) {
        logger.error(`${ERROR.TRANSLATE} ${e.message}`);
        return null;
    }
}

// The stock layout gives the route-pill label only 40dp (two Chinese chars).
// The Russian word is longer, so let the TextView size itself once it shows up.
function widenPillIfNeeded(view, text) {
    if (text !== PILL_LABEL) return;
    try {
        const lp = view.getLayoutParams();
        if (lp !== null && lp.width !== WRAP_CONTENT) {
            lp.width = WRAP_CONTENT;
            view.setLayoutParams(lp);
            logger.debug(DEBUG.PILL_WIDENED);
        }
    } catch (e) {
        logger.error(`${ERROR.TRANSLATE} ${e.message}`);
    }
}

function main() {
    logger.info(INFO.STARTING);

    const TextView = Java.use('android.widget.TextView');
    TextView.setText.overload('java.lang.CharSequence').implementation = function (text) {
        const ru = translateCharSequence(text);
        const value = ru !== null ? ru : text;
        if (ru !== null) logger.debug(`${DEBUG.TRANSLATED} ${text} -> ${ru}`);
        widenPillIfNeeded(this, String(value));
        return this.setText.overload('java.lang.CharSequence').call(this, value);
    };
    TextView.setText.overload(
        'java.lang.CharSequence',
        'android.widget.TextView$BufferType'
    ).implementation = function (text, type) {
        const ru = translateCharSequence(text);
        const value = ru !== null ? ru : text;
        if (ru !== null) logger.debug(`${DEBUG.TRANSLATED} ${text} -> ${ru}`);
        widenPillIfNeeded(this, String(value));
        return this.setText
            .overload('java.lang.CharSequence', 'android.widget.TextView$BufferType')
            .call(this, value, type);
    };
    logger.debug(`${DEBUG.HOOK_INSTALLED} TextView.setText`);

    const HmiTts = Java.use('com.baidu.vps.tts.HmiTts');
    HmiTts.speak.overload(
        'int',
        'java.lang.String',
        'java.lang.String',
        'java.lang.String',
        'boolean'
    ).implementation = function (priority, text, tone, tail, force) {
        let value = text;
        if (text !== null && String(text).length > 0) {
            const original = String(text);
            const ru = translate(original);
            const phrase = ru !== null ? ru : original;
            if (ru !== null) logger.debug(`${DEBUG.TRANSLATED} ${original} -> ${ru}`);
            let paused = false;
            try {
                paused = HmiTts.paused.value;
            } catch (e) {
                logger.error(`${ERROR.TRANSLATE} ${e.message}`);
            }
            if (!paused || force) sendToVoice(phrase, priority);
            // Mute the stock (Chinese) TTS text; tone/tail asset sounds still play.
            value = '';
        }
        return this.speak(priority, value, tone, tail, force);
    };
    logger.debug(`${DEBUG.HOOK_INSTALLED} HmiTts.speak`);

    const SkinManager = Java.use('com.baidu.skin.lib.SkinManager');
    SkinManager.loadSkin.overload('java.lang.String').implementation = function (skinPath) {
        let path = skinPath;
        // Non-empty path = the dark-theme skin load; empty = reset to default (light),
        // which must keep using the overlay-aware base resources.
        if (skinPath !== null && String(skinPath).length > 0) {
            path = SKIN_PATH;
            logger.debug(`${DEBUG.SKIN_REDIRECTED} ${skinPath} -> ${path}`);
        }
        return this.loadSkin(path);
    };
    logger.debug(`${DEBUG.HOOK_INSTALLED} SkinManager.loadSkin`);

    // The stock skin loads at app startup, before this agent attaches; re-apply the
    // current skin once so the redirect takes effect without a manual theme toggle.
    Java.scheduleOnMainThread(() => {
        try {
            const SkinPreference = Java.use('com.baidu.skin.lib.SkinPreference');
            const current = SkinPreference.getInstance().getSkin();
            if (current !== null && String(current).length > 0) {
                SkinManager.getInstance().loadSkin(current);
            }
        } catch (e) {
            logger.error(`${ERROR.HOOK_FAILED} ${e.message}`);
        }
    });

    logger.info(INFO.STARTED);
}

runAgent(main);
