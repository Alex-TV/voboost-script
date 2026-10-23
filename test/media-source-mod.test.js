import test from 'ava';
import { currentPosition } from '../agents/media-source-mod.js';

test('extrapolates position while playing', (t) => {
    const state = { position: 1000, updateTime: 5000, speed: 1, playing: true };
    t.is(currentPosition(state, 7500, 100000), 3500);
});

test('keeps position while paused', (t) => {
    const state = { position: 1000, updateTime: 5000, speed: 0, playing: false };
    t.is(currentPosition(state, 9000, 100000), 1000);
});

test('clamps position to the track', (t) => {
    const state = { position: 99000, updateTime: 0, speed: 1, playing: true };
    t.is(currentPosition(state, 0, 1000), 1000);
});
