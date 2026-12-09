import test from 'node:test';
import assert from 'node:assert/strict';
import { choosePlaybackPath, mediaErrorMessage, mseSupported } from './player-strategy.js';

test('HLS prefers hls.js when Media Source Extensions exist', () => {
  // The Android WebView case: canPlayType says "maybe", playback fails.
  assert.equal(choosePlaybackPath({ isHls: true, mseSupported: true, nativeHls: 'maybe' }), 'hlsjs');
  assert.equal(choosePlaybackPath({ isHls: true, mseSupported: true, nativeHls: '' }), 'hlsjs');
});

test('HLS falls back to the native player only without MSE', () => {
  assert.equal(choosePlaybackPath({ isHls: true, mseSupported: false, nativeHls: 'maybe' }), 'native-hls');
});

test('progressive MP4 always uses the native element', () => {
  assert.equal(choosePlaybackPath({ isHls: false, mseSupported: true, nativeHls: 'maybe' }), 'native');
});

test('every media error code gets a readable message', () => {
  for (const code of [1, 2, 3, 4, 99]) {
    const message = mediaErrorMessage(code);
    assert.equal(typeof message, 'string');
    assert.ok(message.length > 10);
  }
  assert.match(mediaErrorMessage(4), /не поддерживает/);
});

test('MSE detection is defensive', () => {
  assert.equal(mseSupported({}), false);
  assert.equal(mseSupported({ MediaSource: { isTypeSupported: () => true } }), true);
  assert.equal(mseSupported({ MediaSource: { isTypeSupported: () => false } }), false);
  assert.equal(mseSupported({ MediaSource: { isTypeSupported: () => { throw new Error('x'); } } }), false);
});
