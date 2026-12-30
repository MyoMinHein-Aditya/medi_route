import assert from 'node:assert/strict';
import { test } from 'node:test';
import { believable, isStale, shouldSend } from '../src/gps.js';
import { measure, snap } from '../src/navigation.js';

const fix = (at, extra = {}) => ({ accuracy: 10, speed: 8, at, ...extra });
const last = { at: 1000, sentAt: 1000 };

test('sends new fixes a few seconds apart', () => {
  assert.equal(shouldSend(fix(1000), null, 1000), true);
  assert.equal(shouldSend(fix(2000), last, 2000), false);
  assert.equal(shouldSend(fix(5000), last, 5000), true);
  assert.equal(shouldSend(fix(5000, { accuracy: 500 }), last, 5000), false);
});

test('repeats an old fix only when it says the vehicle is standing', () => {
  assert.equal(shouldSend(fix(1000, { speed: 0 }), last, 12_000), true);
  assert.equal(shouldSend(fix(1000, { speed: null }), last, 12_000), false);
  assert.equal(shouldSend(fix(1000, { speed: 0 }), last, 60_000), false);
  assert.equal(isStale(fix(1000), 60_000), true);
});

test('places a position on the route', () => {
  const path = measure([
    [22.3, 73.17],
    [22.3, 73.19]
  ]);
  const { progress, offKm } = snap(path, { latitude: 22.301, longitude: 73.18 });
  assert.ok(Math.abs(progress - 0.5) < 0.01);
  assert.ok(offKm > 0.1 && offKm < 0.12);
});

test('ignores network guesses and impossible jumps while the last position is fresh', () => {
  const last = { latitude: 22.3, longitude: 73.18, accuracy: 10, at: 1000 };
  const next = (values) => ({ ...last, at: 3000, ...values });
  assert.equal(believable(next({ latitude: 22.3002 }), last), true);
  assert.equal(believable(next({ latitude: 22.31 }), last), false); // 1.1 km in 2 s
  assert.equal(believable(next({ accuracy: 800 }), last), false);
  assert.equal(believable(next({ latitude: 22.31, at: 40_000 }), last), true); // stale: start again
  assert.equal(believable(next({ accuracy: 800 }), null), true);
});
