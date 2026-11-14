import { Logger } from '../lib/logger.js';
import { INFO, DEBUG, ERROR } from './phone-num-log.js';
import { runAgent } from '../lib/utils.js';

const logger = new Logger('phone-num-mod');

/**
 * Do nothing with phone number except trimming whitespaces.
 *
 * @param {string|number} number - Phone number to process (can be string or number)
 * @returns {string} Phone number trimmed of whitespace
 */
function getAmendNumber(number) {
    return number.toString().trim();
}

/**
 * Hooks into the Bluetooth phone utility class to intercept and modify
 * phone number formatting. Replaces the getAmendNumber method with our
 * custom implementation that removes Chinese country codes.
 *
 * @throws {Error} If the bluetoothphone.Util class is not available
 *
 * @example
 * hookPhoneNumberFormatter(); // Installs the hook
 */
function hookPhoneNumberFormatter() {
    try {
        const UtilClass = Java.use('com.qinggan.bluetoothphone.util.Util');

        UtilClass.getAmendNumber.implementation = getAmendNumber;

        logger.debug(DEBUG.HOOK_INSTALLED);
    } catch {
        logger.debug(DEBUG.UTIL_NOT_AVAILABLE);
    }
}

/**
 * Guards the PBAP download buffers against the UI-driven cache reload race.
 *
 * CacheCallDataManager.loadContactsFromDb() clears mContactCacheInfos before
 * reading the (empty during sync) database. While a PBAP sync is running the
 * UI calls it repeatedly, wiping contacts as they are fetched, so only a
 * random tail survives into contactsinfo. Skipping the reload while syncing
 * keeps the download buffer intact; after sync the normal path loads the
 * freshly written database.
 */
function hookSyncCacheGuard() {
    try {
        const CacheClass = Java.use(
            'com.qinggan.bluetoothphone.logic.manager.CacheCallDataManager'
        );
        const PbapClass = Java.use(
            'com.qinggan.bluetoothphone.logic.manager.PbapProfileManager'
        );

        CacheClass.loadContactsFromDb.implementation = function () {
            if (PbapClass.isSyncing()) {
                logger.debug(DEBUG.CONTACT_LOAD_SKIPPED);
                return;
            }
            this.loadContactsFromDb();
        };

        CacheClass.loadCallLogFromDb.implementation = function (mac) {
            if (PbapClass.isSyncing()) {
                logger.debug(DEBUG.CALLLOG_LOAD_SKIPPED);
                return;
            }
            this.loadCallLogFromDb(mac);
        };

        logger.debug(DEBUG.SYNC_GUARD_INSTALLED);
    } catch (error) {
        logger.error(`${ERROR.SYNC_GUARD} ${error.message}`);
    }
}

/**
 * Triggers synchronization of the contact cache by calling the PBAP profile
 * manager's startSync method. This ensures contact information is refreshed
 * after phone number formatting changes.
 *
 * @throws {Error} If the PbapProfileManager class is not available or sync fails
 *
 * @example
 * syncContactCache(); // Triggers contact synchronization
 */
function syncContactCache() {
    try {
        const PbapProfileManagerClass = Java.use(
            'com.qinggan.bluetoothphone.logic.manager.PbapProfileManager'
        );

        PbapProfileManagerClass.startSync.call(PbapProfileManagerClass);
    } catch (error) {
        logger.error(`${ERROR.CONTACT_CACHE} ${error.message}`);
        logger.error(error.stack);
    }
}

/**
 * Main entry point for the phone number modification agent.
 * Initializes all hooks and triggers contact cache synchronization.
 */
function main() {
    logger.info(INFO.STARTING);

    hookPhoneNumberFormatter();
    hookSyncCacheGuard();
    syncContactCache();

    logger.info(INFO.STARTED);
}

runAgent(main);

// Export for testing
export { getAmendNumber };
