/**
 * VehicleAir process (com.qinggan.app.vehicle): protect seat/mirror memory offline.
 *
 * On login VehicleAir pulls seat memory through DataCenter. With the local sync working the stored
 * positions come back, but on the very first login (nothing stored yet) and in any race where the
 * pull is still empty, SeatMemoryManager.updateStatusByJson("") would run clear() and erase the
 * user's three saved seat/mirror positions. This guard ignores an empty/blank update so the memory
 * is only replaced by real data, never wiped.
 */

import { Logger } from '../lib/logger.js';
import { INFO, ERROR } from './seat-memory-guard-log.js';
import { runAgent } from '../lib/utils.js';

const logger = new Logger('seat-memory-guard-mod');

const SEAT_MEMORY_MANAGER = 'com.qinggan.app.vehiclebase.model.SeatMemoryManager';

function installGuard() {
    try {
        const SeatMemoryManager = Java.use(SEAT_MEMORY_MANAGER);
        SeatMemoryManager.updateStatusByJson.implementation = function (json) {
            if (json === null || json.trim().length === 0) {
                logger.info(INFO.WIPE_BLOCKED);
                return;
            }
            return this.updateStatusByJson(json);
        };
        logger.info(INFO.GUARD_INSTALLED);
    } catch (e) {
        logger.error(`${ERROR.HOOK} ${e.message}`);
    }
}

function main() {
    logger.info(INFO.STARTING);

    installGuard();

    logger.info(INFO.STARTED);
}

runAgent(main);
