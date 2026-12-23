/**
 * Login readiness gates for offline operation.
 *
 * With the Pateo cloud gone, the firmware still checks two local readiness flags that are not server
 * calls and would otherwise stall the login UI: the TSP "connected" flag (set from a TSP init that
 * never completes) and the "network connected" check. These helpers keep both reporting ready, the
 * same way vehicle-setting-mod/datacenter-sync-mod force their own connect flags. They also seed the
 * session cookie the firmware stores after a cloud login, so flows that require a non-empty cookie
 * (face/voice enroll and delete, nickname change) work. No authentication is performed here.
 *
 * Call these from the Login agent (com.qinggan.app.login), inside Java.perform, with the app context.
 */

import { Logger } from './logger.js';

const logger = new Logger('login-gates');

const CLS = {
    REFRESH_TOKEN_UTILS: 'com.qinggan.app.remote.utils.biz.RefreshTokenUtils',
    COOKIE_MANAGER: 'com.qinggan.app.common.TencentCookieManager',
    NETWORK_CHECKS: [
        'com.qinggan.app.accountcenter.utils.NetWorkUtils',
        'com.qinggan.app.login.utils.NetWorkUtils',
        'com.qinggan.app.service.utils.NetUtil',
        'com.qinggan.util.NetUtil',
        'com.qinggan.tsp.util.NetUtil',
    ],
};

/** Non-empty placeholder cookie; the firmware only checks that a cookie is present */
export const LOCAL_COOKIE = 'voboost-local';

const LOG = {
    TSP_FORCED: 'TSP connect forced on',
    NETWORK_FORCED: 'Network checks forced on:',
    COOKIE_SEEDED: 'Cookie seeded',
    COOKIE_PRESENT: 'Cookie already present',
    ERR_TSP: 'Force TSP connect error:',
    ERR_NETWORK: 'Force network error:',
    ERR_COOKIE: 'Seed cookie error:',
};

/**
 * Keeps RefreshTokenUtils.isTspConnect true so the login flow does not wait for the dead TSP init
 * @param {Object} context - Application context
 */
export function forceTspConnected(context) {
    try {
        const RefreshTokenUtils = Java.use(CLS.REFRESH_TOKEN_UTILS);
        const True = Java.use('java.lang.Boolean').TRUE;
        RefreshTokenUtils.setTspConnect.implementation = function () {
            this.isTspConnect.value = True.value;
        };
        RefreshTokenUtils.getInstance(context).setTspConnect(true);
        logger.info(LOG.TSP_FORCED);
    } catch (e) {
        logger.error(`${LOG.ERR_TSP} ${e.message}`);
    }
}

/** Makes every isNetworkConnected check report connected (the car's own link, not the cloud) */
export function forceNetworkConnected() {
    const forced = [];
    for (const name of CLS.NETWORK_CHECKS) {
        try {
            Java.use(name).isNetworkConnected.implementation = function () {
                return true;
            };
            forced.push(name);
        } catch (e) {
            logger.error(`${LOG.ERR_NETWORK} ${name} ${e.message}`);
        }
    }
    logger.info(`${LOG.NETWORK_FORCED} ${forced.length}`);
}

/**
 * Ensures a non-empty session cookie is stored (so cookie-gated flows run)
 * @param {Object} context - Application context
 * @param {string} [cookie] - Cookie value
 */
export function seedCookie(context, cookie = LOCAL_COOKIE) {
    try {
        const manager = Java.use(CLS.COOKIE_MANAGER).getInstance(context);
        const current = manager.getCurrentTencentCookie();
        if (current === null || current.length === 0) {
            manager.setCurrentTencentCookie(cookie);
            logger.info(LOG.COOKIE_SEEDED);
        } else {
            logger.info(LOG.COOKIE_PRESENT);
        }
    } catch (e) {
        logger.error(`${LOG.ERR_COOKIE} ${e.message}`);
    }
}

/**
 * Applies all readiness gates at once
 * @param {Object} context - Application context
 */
export function installLoginGates(context) {
    forceTspConnected(context);
    forceNetworkConnected();
    seedCookie(context);
}
