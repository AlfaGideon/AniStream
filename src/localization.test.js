import test from 'node:test';
import assert from 'node:assert/strict';
import { russianTitle, titlesFromShikimori, fetchRussianTitles, clearRussianTitleCache } from './localization.js';

test('picks Cyrillic titles and strips bracket annotations', () => {
  assert.equal(russianTitle({ russian: 'Провожающая в последний путь Фрирен', name: 'Sousou no Frieren' }), 'Провожающая в последний путь Фрирен');
  assert.equal(russianTitle({ russian: 'Shingeki no Kyojin', license_name_ru: 'Атака титанов', name: 'Shingeki no Kyojin' }), 'Атака титанов');
  assert.equal(russianTitle({ russian: 'Frieren', name: 'Sousou no Frieren' }), '');
  assert.equal(russianTitle({ russian: 'Тетрадь смерти (TV)', name: 'Death Note' }), 'Тетрадь смерти (TV)');
  assert.equal(russianTitle(null), '');
});

test('maps Shikimori entries back to their ids', () => {
  const map = titlesFromShikimori([{ id: 52991, russian: 'Провожающая в последний путь Фрирен', name: 'Sousou no Frieren' }]);
  assert.equal(map.get('52991'), 'Провожающая в последний путь Фрирен');
});

test('fetchRussianTitles queries Shikimori once per batch and caches results', async t => {
  clearRussianTitleCache();
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(String(url));
    return { ok: true, json: async () => [{ id: 1, russian: 'Атака титанов', name: 'Shingeki no Kyojin' }] };
  };
  const items = [{ anilistId: 1 }, { anilistId: 2 }];
  const first = await fetchRussianTitles(items);
  assert.equal(first.get('1'), 'Атака титанов');
  assert.equal(first.has('2'), false);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /shikimori\.one\/api\/animes\?ids=1%2C2/);
  await fetchRussianTitles(items);
  assert.equal(calls.length, 1, 'second call is served from memory cache');
});

test('fetchRussianTitles never throws when Shikimori is down', async t => {
  clearRussianTitleCache();
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async () => { throw new Error('offline'); };
  const result = await fetchRussianTitles([{ anilistId: 9 }]);
  assert.equal(result.size, 0);
});
