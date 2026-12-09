import test from 'node:test';
import assert from 'node:assert/strict';
import { refererFor, describeBytes } from './cover-images.js';

test('covers ask for the Referer their host requires', () => {
  assert.equal(refererFor('https://static.anilibria.top/poster.jpg'), 'https://anilibria.top/');
  assert.equal(refererFor('https://cache.libria.fun/x.jpg'), 'https://anilibria.top/');
  assert.equal(refererFor('https://remanga.org/media/covers/1.jpg'), 'https://remanga.org/');
  assert.equal(refererFor('https://s.anixmirai.com/posters/x.jpg'), 'https://anixart.tv/');
  // An unrelated host must not be told about somebody else's site.
  assert.equal(refererFor('https://cdn.myanimelist.net/images/anime/1.jpg'), '');
  assert.equal(refererFor('not a url'), '');
});

test('downloaded bytes get an image type, so the blob URL renders', () => {
  const raw = new Blob([new Uint8Array([0xff, 0xd8, 0xff])]);
  assert.equal(describeBytes(raw, 'https://x/cover.png').type, 'image/png');
  assert.equal(describeBytes(raw, 'https://x/cover.webp').type, 'image/webp');
  const typed = new Blob([new Uint8Array([1])], { type: 'image/gif' });
  assert.equal(describeBytes(typed, 'https://x/cover.jpg').type, 'image/gif');
});
