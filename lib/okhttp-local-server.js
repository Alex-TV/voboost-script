/**
 * Installs the local server into the OkHttp stack of the current process.
 *
 * Hook point: okhttp3.internal.connection.ConnectInterceptor.intercept. At this point the
 * application interceptors have already added all headers (Authorization), but no connection
 * is opened yet. Known TSP routes are answered from the local store with a synthetic
 * response (the firmware's own NetworkInterceptor does the same for overseas builds);
 * everything else continues to the network unchanged.
 */

import { Logger } from './logger.js';
import { INFO, DEBUG, ERROR } from './local-server-log.js';
import { handleRequest } from './local-server-routes.js';
import { ACCOUNT_INFO_PATH, parseAccountInfo } from './local-server-account.js';
import { SqliteStore } from './local-store.js';

const logger = new Logger('local-server');

let store = null;

/**
 * Opens (once per process) and returns the shared local store
 * @returns {Object|null} SqliteStore or null on error
 */
export function getLocalStore() {
    if (store) return store;
    try {
        store = new SqliteStore();
        logger.info(`${INFO.STORE_OPENED} ${store.db.getPath()}`);
    } catch (e) {
        logger.error(`${ERROR.STORE} ${e.message}`);
        store = null;
    }
    return store;
}

/**
 * Current account of the head unit from accountInfo (null for guest or on error)
 * @returns {string|null} Account id
 */
export function readCurrentAccountId() {
    try {
        const Files = Java.use('java.nio.file.Files');
        const Paths = Java.use('java.nio.file.Paths');
        const StringCls = Java.use('java.lang.String');
        const path = Paths.get(ACCOUNT_INFO_PATH, Java.array('java.lang.String', []));
        if (!Files.exists(path, Java.array('java.nio.file.LinkOption', []))) return null;
        const text = StringCls.$new(Files.readAllBytes(path), 'UTF-8').toString();
        return parseAccountInfo(text).accountId;
    } catch (e) {
        logger.error(`${ERROR.ACCOUNT_INFO} ${e.message}`);
        return null;
    }
}

/**
 * Hooks OkHttp so that TSP requests are answered locally
 * @returns {boolean} True if installed
 */
export function installLocalServer() {
    try {
        const ConnectInterceptor = Java.use('okhttp3.internal.connection.ConnectInterceptor');
        const seenHosts = new Set();

        ConnectInterceptor.intercept.implementation = function (chain) {
            const request = chain.request();
            let response = null;
            try {
                response = serve(request, seenHosts);
            } catch (e) {
                logger.error(`${ERROR.SERVE} ${e.message}`);
            }
            return response !== null ? response : this.intercept(chain);
        };

        logger.info(INFO.SERVER_INSTALLED);
        return true;
    } catch (e) {
        logger.error(`${ERROR.INSTALL} ${e.message}`);
        return false;
    }
}

function serve(request, seenHosts) {
    const url = request.url();
    const host = url.host();
    const path = url.encodedPath();
    const method = request.method();

    const localStore = getLocalStore();
    if (!localStore) return null;

    const body = readBody(request);
    const result = handleRequest(
        { method, path, headers: readHeaders(request), body },
        localStore,
        { fallbackAccountId: readCurrentAccountId() }
    );
    if (result === null) {
        logger.debug(`${DEBUG.PASSTHROUGH} ${method} ${host}${path}`);
        return null;
    }

    if (!seenHosts.has(host)) {
        seenHosts.add(host);
        logger.info(`${INFO.NEW_HOST} ${host}`);
    }
    const json = JSON.stringify(result.body);
    logger.info(`${INFO.SERVED} ${method} ${path} -> ${result.code} ${result.body.statusCode}`);
    if (body) logger.debug(`${DEBUG.REQUEST_BODY} ${body}`);
    logger.debug(`${DEBUG.RESPONSE_BODY} ${json}`);
    return buildResponse(request, result.code, json);
}

function readHeaders(request) {
    const headers = {};
    const h = request.headers();
    for (let i = 0; i < h.size(); i++) {
        headers[h.name(i).toLowerCase()] = h.value(i);
    }
    return headers;
}

function readBody(request) {
    const body = request.body();
    if (body === null) return null;
    const Buffer = Java.use('okio.Buffer');
    const buffer = Buffer.$new();
    body.writeTo(buffer);
    return buffer.readUtf8();
}

function buildResponse(request, code, json) {
    const ResponseBuilder = Java.use('okhttp3.Response$Builder');
    const ResponseBody = Java.use('okhttp3.ResponseBody');
    const MediaType = Java.use('okhttp3.MediaType');
    const Protocol = Java.use('okhttp3.Protocol');
    const responseBody = ResponseBody.create
        .overload('okhttp3.MediaType', 'java.lang.String')
        .call(ResponseBody, MediaType.parse('application/json; charset=utf-8'), json);
    return ResponseBuilder.$new()
        .request(request)
        .protocol(Protocol.HTTP_1_1.value)
        .code(code)
        .message('OK')
        .body(responseBody)
        .build();
}
