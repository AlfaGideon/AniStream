import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadRustCore, normalizeTitle, sameTitle, scoreMatch, pickQuality,
  looksLikeHls, parseEpisodeNumber, countPlayable, jsNormalizeTitle,
} from './rust-core.js';

test('the Rust core loads and reports its ABI', async () => {
  const core = await loadRustCore();
  assert.ok(core, 'wasm module must instantiate');
  assert.equal(core.abi_version(), 2);
  for (const name of ['normalize_title_into', 'same_title', 'score_match', 'pick_quality', 'looks_like_hls', 'parse_episode_number', 'count_playable']) {
    assert.equal(typeof core[name], 'function', `${name} must be exported`);
  }
});

test('normalizes Cyrillic, Ё and punctuation', async () => {
  await loadRustCore();
  assert.equal(normalizeTitle('ПРОВОЖАЮЩАЯ В последний ПУТЬ — Фрирен!'), 'провожающая в последний путь фрирен');
  assert.equal(normalizeTitle('  Ёлка  '), 'елка');
  assert.equal(normalizeTitle('елка'), 'елка');
  assert.equal(normalizeTitle('Атака  Титанов'), 'атака титанов');
  assert.equal(jsNormalizeTitle('Атака  Титанов!'), 'атака титанов');
});

test('matches titles and ranks search results', async () => {
  await loadRustCore();
  assert.equal(sameTitle('Атака титанов', 'атака  ТИТАНОВ!'), true);
  assert.equal(sameTitle('Атака титанов', 'Наруто'), false);
  assert.equal(scoreMatch('фрирен', 'Фрирен'), 0);
  assert.equal(scoreMatch('фрирен', 'Фрирен 2'), 1);
  assert.equal(scoreMatch('фрирен', 'Провожающая в последний путь Фрирен'), 2);
  assert.equal(scoreMatch('фрирен', 'Наруто'), 3);
});

test('picks quality, detects HLS and episode numbers', async () => {
  await loadRustCore();
  assert.equal(pickQuality({ hls_1080: 'a', hls_720: 'b' }), 1);
  assert.equal(pickQuality({ hls_720: 'b' }), 2);
  assert.equal(pickQuality({ hls_480: 'c' }), 3);
  assert.equal(pickQuality({}), 0);
  assert.equal(looksLikeHls('https://cache.libria.fun/v/1/720/a.m3u8?x=1'), true);
  assert.equal(looksLikeHls('https://cdn/v.mp4'), false);
  assert.equal(parseEpisodeNumber('Серия 07'), 7);
  assert.equal(parseEpisodeNumber('Серия'), 0);
  assert.equal(countPlayable([{ hls: 'x' }, {}, { hls: 'y' }]), 2);
});
