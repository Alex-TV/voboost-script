/**
 * Apps loading their font from assets (com.qinggan.app.vehicle, com.arcsoft.sentryService,
 * com.qinggan.app.vehiclesetting): the Chinese fonts there draw Cyrillic full-width, so the Russian
 * translation (RuVoyah overlays) looks letter-spaced. An overlay replaces res/font only, not assets:
 * Typeface.createFromAsset returns the system font for these files instead.
 */

import { Logger } from '../lib/logger.js';
import { INFO, ERROR } from './asset-font-log.js';
import { runAgent, setFieldValue } from '../lib/utils.js';

const logger = new Logger('asset-font-mod');

// Asset font file -> system font family
const FONT_FAMILIES = {
    'fonts/DFPKingGothicGB-Semibold-2.ttf': 'sans-serif-medium',
    'fonts/HuaKangJinGangHei-Regular-2.ttf': 'sans-serif',
    'font/self.ttf': 'sans-serif',
    'fonts/adas_style_text.ttf': 'sans-serif',
};

// Typefaces the app caches in static fields: filled before the injection, they would keep the asset font
const CACHED_TYPEFACES = {
    'com.qinggan.app.vehiclebase.utils.APPUtils': ['boldTypeFace', 'regularTypeFace'],
};

const TYPEFACE_NORMAL = 0;

let Typeface = null;

/**
 * System font family replacing an asset font.
 * @param {string} path - Asset path of the font
 * @returns {string|null} Font family, null to keep the asset font
 */
export function getFontFamily(path) {
    return Object.prototype.hasOwnProperty.call(FONT_FAMILIES, path) ? FONT_FAMILIES[path] : null;
}

function createFromAssetHook() {
    Typeface.createFromAsset.overload(
        'android.content.res.AssetManager',
        'java.lang.String'
    ).implementation = function (assets, path) {
        try {
            const family = getFontFamily(path);
            if (family !== null) {
                logger.info(`${INFO.REPLACED} ${path} -> ${family}`);
                return Typeface.create(family, TYPEFACE_NORMAL);
            }
        } catch (e) {
            logger.error(`${ERROR.HOOK} ${e.message}`);
        }
        return this.createFromAsset(assets, path);
    };
}

// Only the classes of this process are found: the others are skipped
function clearCachedTypefaces() {
    for (const [className, fields] of Object.entries(CACHED_TYPEFACES)) {
        let clazz;
        try {
            clazz = Java.use(className);
        } catch {
            continue;
        }
        try {
            for (const field of fields) {
                setFieldValue(clazz, field, null);
            }
            logger.info(`${INFO.CACHE_CLEARED} ${className}`);
        } catch (e) {
            logger.error(`${ERROR.CACHE} ${e.message}`);
        }
    }
}

function main() {
    logger.info(INFO.STARTING);

    Typeface = Java.use('android.graphics.Typeface');
    createFromAssetHook();
    clearCachedTypefaces();

    logger.info(INFO.STARTED);
}

runAgent(main);
