import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchTmdbFeed, fetchTmdbTitle, providerLinks, clearTmdbCache, apiBase } from './tmdb.js';

const json = payload => ({ ok: true, status: 200, json: async () => payload });

test('published snapshot base URL is on GitHub Pages', () => {
  assert.equal(apiBase(), 'https://alfagideon.github.io/AniStream/tmdb');
});

test('maps the regional feed into catalogue items', async t => {
  clearTmdbCache();
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(String(url));
    return json({ generatedAt: '2026-12-08T00:00:00Z', region: 'RU', items: [
      { tmdbId: 209867, name: 'Провожающая в последний путь Фрирен', originalName: 'Sousou no Frieren', year: '2023', poster: 'https://image.example/p.jpg', rating: '8.6', episodes: 28, providers: ['Crunchyroll', 'Кинопоиск'] },
    ] });
  };
  const feed = await fetchTmdbFeed('RU');
  assert.equal(feed.available, true);
  assert.equal(feed.items.length, 1);
  const item = feed.items[0];
  assert.equal(item.id, 'tmdb-209867');
  assert.equal(item.title, 'Провожающая в последний путь Фрирен');
  assert.equal(item.type, 'Аниме');
  assert.deepEqual(item.providerNames, ['Crunchyroll', 'Кинопоиск']);
  assert.equal(item.cover, 'https://image.example/p.jpg');
  assert.match(calls[0], /^https:\/\/alfagideon\.github\.io\/AniStream\/tmdb\/RU\.json$/);
  await fetchTmdbFeed('RU');
  assert.equal(calls.length, 1, 'feed is cached in memory');
});

test('resolves providers by tmdb/mal/anilist id and de-duplicates', async t => {
  clearTmdbCache();
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async url => {
    const href = String(url);
    if (href.endsWith('/id/209867.json')) return { ok: false, status: 404, json: async () => ({}) };
    if (href.endsWith('/anilist/154587.json')) return json({
      tmdbId: 209867, name: 'Frieren', year: '2023', rating: '8.6', episodes: 28,
      providers: { RU: { link: 'https://www.themoviedb.org/tv/209867/watch?locale=RU',
        flatrate: [{ name: 'Crunchyroll', logo: 'https://image.example/c.png' }, { name: 'Crunchyroll', logo: 'x' }, { name: 'Кинопоиск' }],
        free: [{ name: 'ivi' }], rent: [], buy: [] } },
    });
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const found = await fetchTmdbTitle({ tmdbId: 209867, anilistId: 154587 }, { region: 'RU' });
  assert.equal(found.available, true);
  assert.deepEqual(found.official.map(link => link.name), ['Crunchyroll', 'Кинопоиск', 'ivi']);
  assert.deepEqual(found.official.map(link => link.kind), ['подписка', 'подписка', 'бесплатно']);
  assert.equal(found.official[0].url, 'https://www.themoviedb.org/tv/209867/watch?locale=RU');
  assert.equal(found.region, 'RU');
});

test('provider deep links fall back to a platform search', () => {
  assert.equal(providerLinks('Netflix'), 'https://www.netflix.com/search?q=Netflix');
  assert.match(providerLinks('Кинопоиск'), /^https:\/\/www\.kinopoisk\.ru\/index\.php\?kp_query=/);
  assert.equal(providerLinks('Неизвестный сервис'), '');
  assert.equal(providerLinks('Netflix', 'javascript:alert(1)'), 'https://www.netflix.com/search?q=Netflix');
});

test('missing snapshot degrades quietly', async t => {
  clearTmdbCache();
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => { throw new Error('offline'); };
  const feed = await fetchTmdbFeed('RU');
  assert.equal(feed.available, false);
  assert.deepEqual(feed.items, []);
  const title = await fetchTmdbTitle({ tmdbId: 1 });
  assert.equal(title.available, false);
  assert.deepEqual(title.official, []);
});
