/**
 * VehicleSetting process (com.qinggan.app.vehiclesetting): per-user vehicle settings offline.
 *
 * On H97C (vehicle type 134, useDataCenter() == false) VehicleSetting syncs its settings through
 * TspManager: addUserSettingPreference / getNewUserSettingPreference, which are plain HTTP and are
 * answered by the shared OkHttp local server. This agent only opens the readiness gate that would
 * otherwise block those calls offline: VehicleMemoryManager.mTspConnect, set to false by a TSP init
 * that never succeeds without the server. The access token still comes through the normal global
 * token mechanism (relayed from Login), so uploads/downloads run once a user is logged in.
 */

import { Logger } from '../lib/logger.js';
import { INFO, ERROR } from './vehicle-setting-mod-log.js';
import { runAgent } from '../lib/utils.js';
import { installLocalServer } from '../lib/okhttp-local-server.js';

const logger = new Logger('vehicle-setting-mod');

const VEHICLE_MEMORY_MANAGER = 'com.qinggan.app.vehiclesetting.accountdata.VehicleMemoryManager';

function forceTspConnect() {
    try {
        const VehicleMemoryManager = Java.use(VEHICLE_MEMORY_MANAGER);
        // getInstance() returns the singleton and is called before every sync; keeping the flag
        // true here survives the init listener setting it false, whatever the injection timing
        VehicleMemoryManager.getInstance.implementation = function () {
            const instance = this.getInstance();
            try {
                instance.mTspConnect.value = true;
            } catch (e) {
                logger.error(`${ERROR.HOOK_CONNECT} ${e.message}`);
            }
            return instance;
        };
        logger.info(INFO.CONNECT_FORCED);
    } catch (e) {
        logger.error(`${ERROR.HOOK_CONNECT} ${e.message}`);
    }
}

function main() {
    logger.info(INFO.STARTING);

    installLocalServer();
    forceTspConnect();

    logger.info(INFO.STARTED);
}

runAgent(main);
