import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mapAnilibriaRelease, episodeHls, episodeQuality, absoluteUrl,
  fetchAnilibriaCatalog, fetchAnilibriaTitle, findAnilibriaMatches,
  rankMatches, clearAnilibriaCache, isSameStory,
} from './anilibria.js';

// Shape copied from a real response captured by the probe workflow
// (GET https://anilibria.top/api/v1/anime/releases/9542).
const release = {
  id: 9542,
  name: { main: 'Провожающая в последний путь Фрирен', english: 'Sousou no Frieren', alternative: null },
  year: 2023,
  type: { value: 'TV', description: 'ТВ' },
  description: '<p>История о маге.</p>',
  genres: [{ id: 27, name: 'Приключения' }],
  members: [
    { role: { value: 'voicing', description: 'Озвучка' }, nickname: 'AniLibria' },
    { role: { value: 'timing', description: 'Работа со звуком' }, nickname: 'im4x' },
  ],
  age_rating: { value: 'R16_PLUS', label: '16+', is_adult: false },
  season: { value: 'autumn', description: 'Осень' },
  poster: { src: '/storage/releases/posters/9542/PaDTDJMU3ybqwWr5BRXydhSM8qbwIhBd.jpg' },
  alias: 'sousou-no-frieren',
  episodes: [
    {
      id: '9a416b99-4487-4d8a-960a-461089d36cad',
      name: '«Конец приключений»',
      ordinal: 1,
      preview: { src: '/storage/releases/episodes/previews/9542/1/DMzcnlKyg89dRv5f.jpg' },
      hls_480: 'https://cache.libria.fun/videos/media/ts/9542/1/480/aaa.m3u8?countryIso=US',
      hls_720: 'https://cache.libria.fun/videos/media/ts/9542/1/720/bbb.m3u8?countryIso=US',
      hls_1080: 'https://cache.libria.fun/videos/media/ts/9542/1/1080/ccc.m3u8?countryIso=US',
    },
    { id: 'e2', name: 'Серия 2', ordinal: 2 },
  ],
};

test('maps a v1 release with Russian title, poster and voice', () => {
  const item = mapAnilibriaRelease(release);
  assert.equal(item.id, 'anilibria-9542');
  assert.equal(item.anilibriaId, 9542);
  assert.equal(item.title, 'Провожающая в последний путь Фрирен');
  assert.equal(item.mediaType, 'ANIME');
  assert.equal(item.cover, 'https://anilibria.top/storage/releases/posters/9542/PaDTDJMU3ybqwWr5BRXydhSM8qbwIhBd.jpg');
  assert.deepEqual(item.voice, ['AniLibria']);
  assert.equal(item.genres[0], 'Приключения');
  assert.equal(item.isAdult, false);
  assert.equal(item.ageRating, 16);
  assert.match(item.url, /anime\/releases\/release\/sousou-no-frieren$/);
  assert.equal(mapAnilibriaRelease(null), null);
  assert.equal(mapAnilibriaRelease({}), null);
});

test('exposes every episode with its best HLS url and variants', () => {
  const item = mapAnilibriaRelease(release);
  assert.equal(item.playable, true);
  assert.equal(item.episodeList.length, 2);
  const first = item.episodeList[0];
  assert.equal(first.number, 1);
  assert.equal(first.quality, '1080p');
  assert.match(first.hls, /\/1080\/ccc\.m3u8/);
  assert.equal(first.variants.length, 3);
  assert.equal(first.variants[1].quality, '720p');
  // an episode without links stays visible but is marked unplayable
  assert.equal(item.episodeList[1].hls, '');
  assert.equal(item.episodeList[1].quality, '');
  assert.equal(episodeHls({ hls_720: 'x' }), 'x');
  assert.equal(episodeHls({}), '');
  assert.equal(episodeQuality({ hls_480: 'x' }), '480p');
});

test('builds absolute URLs only when needed', () => {
  assert.equal(absoluteUrl('/a/b.jpg'), 'https://anilibria.top/a/b.jpg');
  assert.equal(absoluteUrl('https://cdn/x.jpg'), 'https://cdn/x.jpg');
  assert.equal(absoluteUrl(''), '');
});

test('catalog reads a real { data, meta } response', async t => {
  clearAnilibriaCache();
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(String(url));
    return { ok: true, status: 200, json: async () => ({ data: [release], meta: { pagination: { total_page: 3 } } }) };
  };
  const result = await fetchAnilibriaCatalog({ search: 'Фрирен', page: 1 });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].anilibriaId, 9542);
  // the search endpoint has no pagination: it returns the whole result set
  assert.equal(result.hasNext, false);
  // the search must hit /app/search/releases?query= — catalog ignores filters
  assert.match(calls[0], /anilibria\.top\/api\/v1\/app\/search\/releases\?query=/);
});

test('updates feed reads a bare array response', async t => {
  clearAnilibriaCache();
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => [release] });
  const result = await fetchAnilibriaCatalog({ page: 1 });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].title, 'Провожающая в последний путь Фрирен');
});

test('release endpoint returns playable episodes', async t => {
  clearAnilibriaCache();
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let requested = '';
  globalThis.fetch = async url => {
    requested = String(url);
    return { ok: true, status: 200, json: async () => release };
  };
  const item = await fetchAnilibriaTitle(9542);
  assert.match(requested, /\/anime\/releases\/9542$/);
  assert.equal(item.episodeList[0].quality, '1080p');
  assert.equal(item.playable, true);
});

test('surfaces the API error message instead of an empty card', async t => {
  clearAnilibriaCache();
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ message: 'Release not found' }) });
  await assert.rejects(fetchAnilibriaTitle(1), /Release not found/);
});

test('ranks an exact Russian title above a fuzzy match (Rust core when loaded)', async () => {
  const { loadRustCore } = await import('./rust-core.js');
  await loadRustCore();
  const matches = [
    { russianTitle: 'Магическая битва: Фильм', alt: 'Jujutsu Kaisen 0' },
    { russianTitle: 'Магическая битва', alt: 'Jujutsu Kaisen' },
  ];
  assert.equal(rankMatches(matches, 'Магическая битва')[0].alt, 'Jujutsu Kaisen');
  assert.deepEqual(rankMatches(matches, ''), matches);
});

test('findAnilibriaMatches returns [] when the API fails', async t => {
  clearAnilibriaCache();
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  assert.deepEqual(await findAnilibriaMatches('Фрирен'), []);
  assert.deepEqual(await findAnilibriaMatches(''), []);
});

// Regression: the catalogue endpoint ignored its filters and returned the same
// page for every query, so every card opened the same release ("...в гоблина").
test('different queries reach the search endpoint and return different releases', async t => {
  clearAnilibriaCache();
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const seen = [];
  const GOBLIN = { id: 10338, name: { main: 'Я перевоплотился в гоблина, вопросы есть?' }, year: 2026, type: { value: 'TV' }, episodes: [] };
  const GENSIN = { id: 7100, name: { main: 'Геншин Импакт' }, year: 2020, type: { value: 'TV' }, episodes: [{ ordinal: 1, hls_720: 'https://cdn/g1.m3u8' }] };
  globalThis.fetch = async url => {
    const href = decodeURIComponent(String(url));
    seen.push(href);
    const query = new URL(href).searchParams.get('query') || '';
    const data = /гоблин/i.test(query) ? [GOBLIN] : /геншин/i.test(query) ? [GENSIN] : [];
    return { ok: true, status: 200, json: async () => data };
  };
  const goblin = await fetchAnilibriaCatalog({ search: 'гоблин' });
  const genshin = await fetchAnilibriaCatalog({ search: 'Геншин' });
  assert.equal(goblin.items[0].anilibriaId, 10338);
  assert.equal(genshin.items[0].anilibriaId, 7100);
  assert.equal(genshin.items[0].episodeList[0].hls, 'https://cdn/g1.m3u8');
  assert.ok(seen.every(url => url.includes('/app/search/releases?query=')), 'search must not use the catalog endpoint');
  assert.ok(seen.some(url => /query=гоблин/.test(url)) && seen.some(url => /query=Геншин/.test(url)));
});

test('does not accept a search result that describes a different anime', async t => {
  clearAnilibriaCache();
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => [{ id: 10338, name: { main: 'Я перевоплотился в гоблина, вопросы есть?' }, year: 2026, type: { value: 'TV' }, episodes: [] }] });
  const matches = await findAnilibriaMatches('Геншин Импакт');
  assert.deepEqual(matches, [], 'a mismatched release must not be returned as the source');
  assert.equal(isSameStory('Геншин Импакт', { russianTitle: 'Я перевоплотился в гоблина, вопросы есть?' }), false);
  assert.equal(isSameStory('Фрирен', { russianTitle: 'Провожающая в последний путь Фрирен' }), true);
  assert.equal(isSameStory('Наруто', { russianTitle: 'Наруто Ураганные хроники' }), true);
  assert.equal(isSameStory('Атака титанов', { russianTitle: 'Атака титанов' }), true);
  assert.equal(isSameStory('Блич', { russianTitle: 'Наруто' }), false);
});

test('an empty id with a title searches by name instead of requesting release 0', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const requested = [];
  globalThis.fetch = async url => {
    requested.push(String(url));
    if (String(url).includes('/app/search/releases')) {
      return { ok: true, status: 200, json: async () => [{ id: 9542, name: { main: 'Фрирен' }, alias: 'frieren', episodes_total: 1, year: 2023 }] };
    }
    return { ok: true, status: 200, json: async () => ({ id: 9542, name: { main: 'Фрирен' }, episodes: [] }) };
  };
  const result = await fetchAnilibriaTitle('', { query: 'Фрирен' });
  assert.equal(result.anilibriaId, 9542);
  assert.equal(requested.some(url => /\/anime\/releases\/0(\D|$)/.test(url)), false, 'release 0 must never be requested');
});
