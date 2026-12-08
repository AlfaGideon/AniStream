import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadRustCore, normalizeTitle, sameTitle, scoreMatch, pickQuality,
  looksLikeHls, parseEpisodeNumber, countPlayable, jsNormalizeTitle,
} from './rust-core.js';

test('the Rust core loads and reports its ABI', async () => {
  const core = await loadRustCore();
  assert.ok(core, 'wasm module must instantiate');
  assert.equal(core.abi_version(), 4);
  for (const name of ['normalize_title_into', 'same_title', 'score_match', 'pick_quality', 'looks_like_hls', 'parse_episode_number', 'count_playable', 'anilibria_cards', 'anilibria_detail', 'manga_pages', 'merge_cards', 'filter_cards']) {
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

test('parses a real AniLibria payload into cards (Rust)', async () => {
  const { parseAnilibriaCards } = await import('./rust-core.js');
  const { loadRustCore } = await import('./rust-core.js');
  await loadRustCore();
  const payload = [{
    id: 9542,
    name: { main: 'Провожающая в последний путь Фрирен', english: 'Sousou no Frieren' },
    year: 2023,
    type: { value: 'TV' },
    poster: { src: '/storage/releases/posters/9542/p.jpg' },
    age_rating: { label: '16+', is_adult: false },
    episodes: [
      { id: 'e1', name: 'Конец приключений', ordinal: 1, hls_1080: 'https://cache.libria.fun/1/1080/c.m3u8', hls_720: 'https://cache.libria.fun/1/720/b.m3u8' },
      { id: 'e2', name: '', ordinal: 2 },
    ],
  }];
  const cards = parseAnilibriaCards(payload);
  assert.ok(Array.isArray(cards), 'rust parser must return cards');
  assert.equal(cards.length, 1);
  const card = cards[0];
  assert.equal(card.anilibriaId, 9542);
  assert.equal(card.title, 'Провожающая в последний путь Фрирен');
  assert.equal(card.poster, 'https://anilibria.top/storage/releases/posters/9542/p.jpg');
  assert.equal(card.playable, true);
  assert.equal(card.isTV, true);
  assert.equal(card.isAdult, false);
  assert.equal(card.episodes.length, 2);
  assert.equal(card.episodes[0].hls, 'https://cache.libria.fun/1/1080/c.m3u8');
  assert.equal(card.episodes[1].hls, '');

  // and the wrapped catalogue shape
  const wrapped = parseAnilibriaCards({ data: payload, meta: { pagination: { total_page: 3 } } });
  assert.equal(wrapped[0].anilibriaId, 9542);
});

test('the AniLibria client prefers the Rust parser', async t => {
  const { clearAnilibriaCache, fetchAnilibriaCatalog } = await import('./anilibria.js');
  const { loadRustCore } = await import('./rust-core.js');
  await loadRustCore();
  clearAnilibriaCache();
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => ({
    ok: true, status: 200,
    json: async () => ({ data: [{
      id: 9001, name: { main: 'Тест', english: 'Test' }, year: 2022, type: { value: 'TV' },
      poster: { src: '/p.jpg' }, episodes: [{ id: 'e', ordinal: 1, hls_720: 'https://cdn/a.m3u8' }],
    }], meta: { pagination: { total_page: 1 } } }),
  });
  const result = await fetchAnilibriaCatalog({ page: 1 });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].anilibriaId, 9001);
  assert.equal(result.items[0].cover, 'https://anilibria.top/p.jpg');
  assert.equal(result.items[0].episodeList[0].hls, 'https://cdn/a.m3u8');
  assert.equal(result.items[0].episodeList[0].quality, '720p');
});

test('merges catalogue cards in Rust: MAL id and folded title, videos stay separate', async () => {
  const { mergeCatalogue, loadRustCore } = await import('./rust-core.js');
  await loadRustCore();
  const stats = mergeCatalogue([
    { malId: 77, russianTitle: 'Провожающая в последний путь Фрирен', title: 'Frieren', mediaType: 'ANIME' },
    { malId: 77, russianTitle: 'Провожающая в последний путь Фрирен', title: 'Frieren', mediaType: 'ANIME' },
    { anilibriaId: 9542, russianTitle: 'провожающая в последний путь фрирен!', title: 'Frieren', mediaType: 'ANIME' },
    { malId: 20, russianTitle: 'Наруто', title: 'Naruto', mediaType: 'ANIME' },
    { russianTitle: 'Наруто', title: 'Naruto серия 1', mediaType: 'VIDEO' },
  ]);
  assert.ok(stats, 'rust merge must return stats');
  assert.equal(stats.cards, 3);
  assert.equal(stats.duplicates, 2);
  assert.equal(stats.merged, 1);
  assert.equal(mergeCatalogue([]), null);
});
