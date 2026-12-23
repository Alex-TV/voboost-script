import test from 'ava';
import { surfaceAction, maskVisibility } from '../agents/map-widget-mod.js';

test('creates the display for the first surface', (t) => {
    t.is(surfaceAction(null, 576, 652), 'create');
});

test('moves the display to a new surface of the same size', (t) => {
    t.is(surfaceAction({ width: 576, height: 652 }, 576, 652), 'set');
});

test('resizes the display for a surface of another size', (t) => {
    t.is(surfaceAction({ width: 576, height: 652 }, 600, 652), 'resize');
});

test('hides the placeholder while the app is on the display', (t) => {
    t.is(maskVisibility(true), 8);
    t.is(maskVisibility(false), 0);
});
