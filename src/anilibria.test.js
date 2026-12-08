import test from 'node:test';
import assert from 'node:assert/strict';
import { mapAnilibriaTitle, pickHls, pickQuality, fetchAnilibriaCatalog, fetchAnilibriaTitle, clearAnilibriaCache, rankMatches, findAnilibriaMatches } from './anilibria.js';

const rawTitle = {
  id: 9000,
  name: { main: 'Sousou no Frieren', english: 'Frieren' },
  names: { ru: 'Провожающая в последний путь Фрирен', en: 'Frieren: Beyond Journey\'s End' },
  year: 2023,
  type: { episodes: 28 },
  posters: { original: { url: 'https://anilibria.tv/poster.jpg' }, medium: { url: 'https://anilibria.tv/poster-m.jpg' } },
  genres: [{ name: 'Приключения' }, { name: 'Фэнтези' }],
  members: [{ nickname: { nickname: 'AniLibria' }, role: { value: 'voicing', description: 'Озвучка' } }],
  remote_ids: { myanimelist_id: 52991 },
  player: { host: 'cache.libria.fun', alternative_player: '' },
  description: '<p>История о маге.</p>',
  episodes: [
    { id: 'e1', episode: 1, name: 'Путь', hls: { fhd: '/videos/media/ts/9000/1/1080/a.m3u8', hd: '/videos/media/ts/9000/1/720/b.m3u8', sd: null } },
    { id: 'e2', episode: 2, name: null, hls: {} },
  ],
  age_rating: { value: 16, label: '16+' },
};

test('maps an AniLibria title with Russian name, voice and episode list', () => {
  const item = mapAnilibriaTitle(rawTitle);
  assert.equal(item.id, 'anilibria-9000');
  assert.equal(item.title, 'Провожающая в последний путь Фрирен');
  assert.equal(item.russianTitle, 'Провожающая в последний путь Фрирен');
  assert.equal(item.mediaType, 'ANIME');
  assert.equal(item.cover, 'https://anilibria.tv/poster.jpg');
  assert.deepEqual(item.voice, ['AniLibria']);
  assert.equal(item.totalEpisodes, 28);
  assert.equal(item.malId, 52991);
  assert.equal(item.episodeList.length, 2);
  assert.equal(mapAnilibriaTitle({}), null);
});

test('builds absolute HLS urls and picks the best quality', () => {
  const episode = rawTitle.episodes[0];
  assert.equal(pickHls(episode), 'https://cache.libria.fun/videos/media/ts/9000/1/1080/a.m3u8');
  assert.equal(pickHls(episode, 'https://other.host'), 'https://other.host/videos/media/ts/9000/1/1080/a.m3u8');
  assert.equal(pickHls({ hls: { fhd: 'https://cdn.example/x.m3u8' } }), 'https://cdn.example/x.m3u8');
  assert.equal(pickHls({}), '');
  assert.equal(pickQuality(episode), '1080p');
  assert.equal(pickQuality({ hls: { hd: 'x' } }), '720p');
  assert.equal(pickQuality({}), '');
});

test('catalog falls back to the second API host', async t => {
  clearAnilibriaCache();
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const tried = [];
  globalThis.fetch = async url => {
    tried.push(String(url));
    if (String(url).includes('api.anilibria.tv')) throw new TypeError('Failed to fetch');
    return { ok: true, status: 200, json: async () => ({ list: [rawTitle] }) };
  };
  const result = await fetchAnilibriaCatalog({ page: 1 });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].title, 'Провожающая в последний путь Фрирен');
  assert.ok(tried.some(url => url.includes('api.anilibria.top')));
});

test('title endpoint enriches episodes with playable HLS links', async t => {
  clearAnilibriaCache();
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => rawTitle });
  const item = await fetchAnilibriaTitle(9000);
  assert.equal(item.playable, true);
  assert.equal(item.episodeList[0].hls, 'https://cache.libria.fun/videos/media/ts/9000/1/1080/a.m3u8');
  assert.equal(item.episodeList[1].hls, '');
  assert.equal(item.episodeList[0].quality, '1080p');
});

test('ranks an exact Russian title above a fuzzy match', () => {
  const matches = [
    { russianTitle: 'Магическая битва: Фильм', alt: 'Jujutsu Kaisen 0' },
    { russianTitle: 'Магическая битва', alt: 'Jujutsu Kaisen' },
    { russianTitle: 'Битва', alt: 'Battle' },
  ];
  assert.equal(rankMatches(matches, 'Магическая битва')[0].alt, 'Jujutsu Kaisen');
  assert.equal(rankMatches(matches, 'Jujutsu Kaisen 0')[0].alt, 'Jujutsu Kaisen 0');
  assert.deepEqual(rankMatches(matches, ''), matches);
});

test('search falls through to the second page before reporting nothing', async t => {
  clearAnilibriaCache();
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    const page1 = calls === 1;
    return { ok: true, status: 200, json: async () => (page1
      ? { list: [], pagination: [{ total_page: 2 }] }
      : { list: [{ ...rawTitle, names: { ru: 'Фрирен', en: 'Frieren' } }], pagination: [{ total_page: 2 }] }) };
  };
  const matches = await findAnilibriaMatches('Фрирен');
  assert.equal(matches.length, 1);
  assert.equal(calls, 2);
});
