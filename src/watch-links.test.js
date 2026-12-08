import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWatchPlan, platformSearches, nextEpisodeLabel } from './watch-links.js';

test('official links: Kitsu first, only https, no duplicates', () => {
  const plan = buildWatchPlan({
    title: 'Frieren', mediaType: 'ANIME',
    officialLinks: [
      { name: 'Crunchyroll', url: 'https://www.crunchyroll.com/frieren' },
      { name: 'Bad', url: 'http://insecure.example/x' },
      { name: 'Другой', url: '' },
    ],
    streamingEpisodes: [
      { title: 'Episode 1', site: 'Crunchyroll', url: 'https://www.crunchyroll.com/watch/G1', thumbnail: 'https://img.example/1.jpg' },
      { title: 'Broken', site: 'X', url: 'javascript:alert(1)' },
    ],
  }, {
    providerLinks: [
      { name: 'Crunchyroll', url: 'https://www.crunchyroll.com/frieren', subs: ['en'], dubs: ['ja'] },
      { name: 'Netflix', url: 'https://www.netflix.com/title/1' },
    ],
  });
  assert.deepEqual(plan.official.map(link => link.name), ['Crunchyroll', 'Netflix']);
  assert.equal(plan.official[0].origin, 'Kitsu');
  assert.deepEqual(plan.official[0].subs, ['en']);
  assert.deepEqual(plan.official[1].subs, []);
  assert.equal(plan.episodes.length, 1);
  assert.equal(plan.episodes[0].thumbnail, 'https://img.example/1.jpg');
  assert.equal(plan.search[0].name, 'RuTube');
  assert.ok(plan.search.some(link => link.name === 'AniLibria'));
});

test('manga items get reading platforms, not video platforms', () => {
  const names = platformSearches({ mediaType: 'MANGA' }, 'Berserk').map(link => link.name);
  assert.ok(names.includes('Remanga'));
  assert.ok(names.includes('MANGA Plus'));
  assert.equal(names.includes('RuTube'), false);
});

test('search urls escape the title', () => {
  const [first] = platformSearches({ mediaType: 'ANIME' }, 'K-On! & "live"');
  assert.equal(first.url, 'https://rutube.ru/search/?query=K-On!%20%26%20%22live%22');
  assert.deepEqual(platformSearches({ mediaType: 'ANIME' }, '   '), []);
});

test('next episode label formats a Russian date', () => {
  assert.equal(nextEpisodeLabel({ episode: 12, airingAt: Date.UTC(2026, 0, 15, 12) / 1000 }), 'Серия 12 — 15 января');
  assert.equal(nextEpisodeLabel(null), '');
  assert.equal(nextEpisodeLabel({ episode: 0, airingAt: 1 }), '');
});
