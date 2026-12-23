import { Logger } from '../lib/logger.js';
import { INFO, ERROR } from './cluster-media-log.js';
import { runAgent } from '../lib/utils.js';

const logger = new Logger('cluster-media-mod');

// Target process: com.qinggan.cluster (InstrumentClusterService)
const SERVICE_CLASS = 'com.qinggan.cluster.service.InstrumentClusterService';

// Stock media card app expected by the cluster (absent in this firmware)
const MEDIA_CARD_PACKAGE = 'com.qinggan.instrumentcard';

// Apps allowed to act as the cluster media card
const MEDIA_CARD_CLIENTS = ['ru.voboost.clustermedia'];

/**
 * Package name the cluster service should see for a client.
 * Our media app is reported as the stock media card so the service sends
 * "media ready" to the cluster and handles app death like for the stock app.
 * @param {string} appName - Real package name of the binder caller
 * @returns {string} Package name to use
 */
export function getSpoofedAppName(appName) {
    return MEDIA_CARD_CLIENTS.includes(appName) ? MEDIA_CARD_PACKAGE : appName;
}

function hookGetAppName() {
    try {
        const InstrumentClusterService = Java.use(SERVICE_CLASS);

        InstrumentClusterService.getAppName.implementation = function (pid) {
            const appName = this.getAppName(pid);
            const spoofed = getSpoofedAppName(appName);

            if (spoofed !== appName) {
                logger.info(`${INFO.SPOOFED} ${appName}`);
            }

            return spoofed;
        };
    } catch (e) {
        logger.error(`${ERROR.HOOK} ${e.message}`);
    }
}

function main() {
    logger.info(INFO.STARTING);

    hookGetAppName();

    logger.info(INFO.STARTED);
}

runAgent(main);
