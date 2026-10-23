import test from 'ava';
import {
    getScreenType,
    getAppBounds,
    getClusterViewport,
    getWidgetViewport,
    getScreenViewport,
    needsReapply,
    getSmallestWidth,
} from '../agents/app-viewport-mod.js';

const yandex = {
    package: 'ru.yandex.yandexmaps',
    scale: 1.3,
    dpi: 160,
    padding: ['left', 'up'],
    screen: ['main', 'second'],
};

test('display 0 is the main screen', (t) => {
    t.is(getScreenType(0, 'Built-in Screen'), 'main');
});

test('other head unit displays are the second screen', (t) => {
    t.is(getScreenType(1, 'HDMI Screen'), 'second');
});

test('cluster displays are recognized by name', (t) => {
    t.is(getScreenType(6, 'Cluster-Navi-Display'), 'cluster');
    t.is(getScreenType(5, 'Cluster-Media-Display'), 'cluster');
});

test('raised screen bounds use full height', (t) => {
    t.deepEqual(getAppBounds(['left', 'up'], '2'), [145, 45, 1920, 720]);
});

test('lowered screen bounds are cut at the panel', (t) => {
    t.deepEqual(getAppBounds(['left', 'up'], '1'), [145, 45, 1920, 530]);
});

test('no padding starts at the screen corner', (t) => {
    t.deepEqual(getAppBounds([], '2'), [0, 0, 1920, 720]);
});

test('screen viewport takes scale and dpi from the app config', (t) => {
    t.deepEqual(getScreenViewport(yandex, '2'), {
        bounds: [145, 45, 1920, 720],
        scale: 1.3,
        dpi: 160,
    });
});

test('without cluster config the app gets the whole cluster display', (t) => {
    t.deepEqual(getClusterViewport(yandex), { bounds: null, scale: 1.0, dpi: 0 });
    t.deepEqual(getClusterViewport({ ...yandex, cluster: {} }), {
        bounds: null,
        scale: 1.0,
        dpi: 0,
    });
});

test('cluster config sets bounds, scale and dpi', (t) => {
    const cluster = { bounds: [200, 0, 1700, 720], scale: 1.2, dpi: 200 };
    t.deepEqual(getClusterViewport({ ...yandex, cluster }), cluster);
});

test('cluster scale needs bounds', (t) => {
    t.deepEqual(getClusterViewport({ ...yandex, cluster: { scale: 1.5 } }), {
        bounds: null,
        scale: 1.0,
        dpi: 0,
    });
});

test('settings are applied again after a display change or a screen lift', (t) => {
    t.false(needsReapply(0, 0, false));
    t.true(needsReapply(0, 6, false));
    t.true(needsReapply(0, 0, true));
});

test('map card display is the widget screen', (t) => {
    t.is(getScreenType(7, 'widget'), 'widget');
});

test('widget viewport is the whole display', (t) => {
    t.deepEqual(getWidgetViewport({ package: 'ru.yandex.yandexmaps' }), {
        bounds: null,
        scale: 1.0,
        dpi: 0,
    });
    t.deepEqual(getWidgetViewport({ widget: { scale: 1.3, dpi: 160 } }), {
        bounds: null,
        scale: 1.3,
        dpi: 160,
    });
});

test('smallest width is fixed only when configured', (t) => {
    t.is(getSmallestWidth({ package: 'ru.yandex.yandexmaps' }), 0);
    t.is(getSmallestWidth({ smallest_width: 720 }), 720);
});
