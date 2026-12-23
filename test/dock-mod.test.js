import test from 'ava';
import { isClosable } from '../agents/dock-mod.js';

const appsConfig = { apps: [{ package: 'ru.yandex.yandexmaps' }, { package: 'ru.fmplay' }] };

test('closes configured apps', (t) => {
    t.true(isClosable(appsConfig, 'ru.yandex.yandexmaps'));
});

test('refuses other apps', (t) => {
    t.false(isClosable(appsConfig, 'com.qinggan.app.launcher'));
    t.false(isClosable(appsConfig, null));
});

test('never closes Voboost apps', (t) => {
    t.false(isClosable({ apps: [{ package: 'ru.voboost.dock' }] }, 'ru.voboost.dock'));
});

test('refuses everything without a config', (t) => {
    t.false(isClosable(null, 'ru.yandex.yandexmaps'));
    t.false(isClosable({}, 'ru.yandex.yandexmaps'));
});
