/**
 * UserSettingTracking process (com.qinggan.usersettingtracking): local DataCenter sync.
 *
 * The DataCenter download/upload are plain HTTP GET/PUT to /user/userSetting/*, so the shared
 * OkHttp local server already answers them from the store. This agent only removes the gate that
 * blocks the sync offline: DataCenterTSP.isConnected waits on a latch that is released by a TSP
 * init which never succeeds without the server. We make isConnected report "connected" at once and
 * kick an initial pull, so every client (seats/mirrors in VehicleAir, theme/EQ/voice in Setting)
 * gets its stored data back and the gate (isPullSuccess) opens for later commits.
 */

import { Logger } from '../lib/logger.js';
import { INFO, ERROR } from './datacenter-sync-log.js';
import { runAgent, scheduleOnMainThreadSafe } from '../lib/utils.js';
import { installLocalServer } from '../lib/okhttp-local-server.js';

const logger = new Logger('datacenter-sync-mod');

const CLS = {
    DATA_CENTER_TSP: 'com.qinggan.datacenter.DataCenterTSP',
    MANAGER_SIDE: 'com.qinggan.datacenter.aidl.ManagerSideSvervice',
};

/** Delay before the initial pull, so the store and hooks are ready */
const PULL_DELAY_MS = 2000;

function forceConnected() {
    try {
        const DataCenterTSP = Java.use(CLS.DATA_CENTER_TSP);
        const Boolean = Java.use('java.lang.Boolean');
        // Call the callback synchronously with the real sync manager and connected=true,
        // instead of waiting on the init latch that never fires offline
        DataCenterTSP.isConnected.implementation = function (callback) {
            if (callback !== null) {
                callback.onTspAction(this.syncManager.value, Boolean.TRUE);
            }
        };
        logger.info(INFO.CONNECTED_FORCED);
    } catch (e) {
        logger.error(`${ERROR.HOOK_CONNECTED} ${e.message}`);
    }
}

function kickInitialPull() {
    setTimeout(() => {
        scheduleOnMainThreadSafe(() => {
            try {
                Java.use(CLS.MANAGER_SIDE).pull();
                logger.info(INFO.PULL_KICKED);
            } catch (e) {
                logger.error(`${ERROR.PULL} ${e.message}`);
            }
        }, logger);
    }, PULL_DELAY_MS);
}

function main() {
    logger.info(INFO.STARTING);

    installLocalServer();
    forceConnected();
    kickInitialPull();

    logger.info(INFO.STARTED);
}

runAgent(main);
