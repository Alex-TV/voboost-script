/**
 * Password-less user switch for offline operation.
 *
 * On the account list, tapping a user calls QGViewManager.showLoginPwdView(AccountInfoBean) to open
 * the Pateo password dialog. With the cloud gone that dialog cannot complete, so this helper
 * replaces it with a direct call to the stock Tencent password login path using a dummy password.
 * The local server's /base/user/pwdLoginWithTencent route (lib/local-server-routes.js) answers by
 * phone with the stored user's data; the stock success path then stores the cookie, saves tokens,
 * writes the account center, sends com.qinggan.account.login + com.qinggan.account.logined
 * broadcasts and closes the login UI. If anything in that path fails (null phone, missing class,
 * stub registration refused) the original dialog is opened as a fallback.
 */

import { Logger } from './logger.js';
import { registerClassSafe } from './utils.js';

const logger = new Logger('login-switch');

const CLS = {
    QG_VIEW_MANAGER: 'com.qinggan.app.login.manager.QGViewManager',
    ACCOUNT_MANAGER: 'com.qinggan.app.login.AccountManager',
    ACCOUNT_INFO_BEAN: 'com.qinggan.app.login.AccountInfoBean',
    LOGIN_RESP_STUB: 'com.qinggan.app.login.ILoginResp$Stub',
};

/** Non-empty placeholder; the local server does not check it */
export const DUMMY_PASSWORD = '000000';

const LOG = {
    HOOK_INSTALLED: 'Password-less switch installed',
    SWITCH_TRIGGERED: 'Switch triggered for',
    SWITCH_SKIPPED_NO_PHONE: 'Switch skipped: no phone on account',
    SWITCH_FALLBACK: 'Falling back to password dialog:',
    ERR_HOOK: 'Install password-less switch error:',
    ERR_STUB: 'ILoginResp stub registration failed:',
};

/**
 * Replaces the password dialog with a stock Tencent password login (dummy password)
 * @param {Object} context - Application context
 */
export function installPasswordlessSwitch(context) {
    try {
        const QGViewManager = Java.use(CLS.QG_VIEW_MANAGER);
        const AccountManager = Java.use(CLS.ACCOUNT_MANAGER);
        const resp = buildNoopLoginResp();

        QGViewManager.showLoginPwdView.overload(CLS.ACCOUNT_INFO_BEAN).implementation = function (
            userInfo
        ) {
            if (triggerSwitch(context, AccountManager, resp, userInfo)) return;
            this.showLoginPwdView(userInfo);
        };
        logger.info(LOG.HOOK_INSTALLED);
    } catch (e) {
        logger.error(`${LOG.ERR_HOOK} ${e.message}`);
    }
}

function triggerSwitch(context, AccountManager, resp, userInfo) {
    try {
        if (!userInfo || !resp) return false;
        const phone = userInfo.getNumber();
        if (!phone || phone.length === 0) {
            logger.info(LOG.SWITCH_SKIPPED_NO_PHONE);
            return false;
        }
        AccountManager.getInstance(context).requestPwdLoginByTencent(phone, DUMMY_PASSWORD, resp);
        logger.info(`${LOG.SWITCH_TRIGGERED} ${phone}`);
        return true;
    } catch (e) {
        logger.error(`${LOG.SWITCH_FALLBACK} ${e.message}`);
        return false;
    }
}

/** No-op ILoginResp Binder subclass; the stock success path handles UI and broadcasts */
function buildNoopLoginResp() {
    try {
        const Stub = Java.use(CLS.LOGIN_RESP_STUB);
        const NoopResp = registerClassSafe(
            {
                name: 'ru.voboost.NoopLoginResp',
                superClass: Stub,
                methods: {
                    loginSuccess: [
                        {
                            returnType: 'void',
                            argumentTypes: ['java.lang.String', 'java.lang.String'],
                            implementation: function () {},
                        },
                    ],
                    loginFail: [
                        {
                            returnType: 'void',
                            argumentTypes: ['java.lang.String', 'java.lang.String'],
                            implementation: function () {},
                        },
                    ],
                },
            },
            CLS.LOGIN_RESP_STUB,
            logger
        );
        return NoopResp.$new();
    } catch (e) {
        logger.error(`${LOG.ERR_STUB} ${e.message}`);
        return null;
    }
}
