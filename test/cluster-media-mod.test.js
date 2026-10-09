import test from 'ava';
import { getSpoofedAppName } from '../agents/cluster-media-mod.js';

test('reports voboost cluster media app as stock media card', (t) => {
    t.is(getSpoofedAppName('ru.voboost.clustermedia'), 'com.qinggan.instrumentcard');
});

test('keeps other packages unchanged', (t) => {
    t.is(getSpoofedAppName('com.baidu.naviauto'), 'com.baidu.naviauto');
});

test('keeps empty package unchanged', (t) => {
    t.is(getSpoofedAppName(''), '');
});
