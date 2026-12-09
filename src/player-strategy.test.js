import test from 'node:test';
import assert from 'node:assert/strict';
import { choosePlaybackPath, mediaErrorMessage, mseSupported, manifestUrl, hlsConfig } from './player-strategy.js';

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

test('manifestUrl points at the playlist, never at a segment or quality file', () => {
  const base = 'https://cache.libria.fun/videos/media/ts/10318/1/1080/';
  assert.equal(
    manifestUrl(`${base}aaaa.m3u8?countryIso=RU&isAuthorized=0`),
    `${base}index.m3u8`,
  );
  assert.equal(manifestUrl(`${base}aaaa.m3u8`), `${base}index.m3u8`);
  assert.equal(manifestUrl(`${base}seg1.ts`), `${base}index.m3u8`);
  // A non-AniLibria URL is used as-is.
  assert.equal(manifestUrl('https://example.com/live/playlist.m3u8'), 'https://example.com/live/playlist.m3u8');
  assert.equal(manifestUrl(''), '');
});

test('hlsConfig keeps loading on one observable path', () => {
  const config = hlsConfig({ maxBufferLength: 24 });
  assert.equal(config.maxBufferLength, 24);
  // The WebView worker + a patched XHR is exactly the combination that stalled.
  assert.equal(config.enableWorker, false);
  assert.equal(config.manifestLoadingMaxRetry, 3);
  assert.equal(config.fragLoadingMaxRetryTimeout, 8000);
});
