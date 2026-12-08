import test from 'node:test';
import assert from 'node:assert/strict';
import { readCatalogCache, writeCatalogCache, describeCatalogCache, clearCatalogCache } from './catalog-cache.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
    get size() { return map.size; },
  };
}

test('caches catalogue cards and reads them back instantly', () => {
  const storage = memoryStorage();
  const now = 1_700_000_000_000;
  assert.equal(readCatalogCache(storage, now), null);
  const item = { id: 'anilibria-1', title: 'Фрирен', playable: true, episodeList: Array.from({ length: 40 }, (_, i) => ({ number: i + 1, hls: 'https://cdn/x.m3u8' })) };
  writeCatalogCache([item, { id: 'x' }, null], storage, now);
  const cache = readCatalogCache(storage, now);
  assert.equal(cache.items.length, 1, 'cards without a title are dropped');
  assert.equal(cache.items[0].id, 'anilibria-1');
  assert.equal(cache.items[0].episodeList.length, 40);
  assert.equal(cache.stale, false);
});

test('trims the episode list so the cache fits in localStorage', () => {
  const storage = memoryStorage();
  const item = { id: 'a', title: 'A', episodeList: Array.from({ length: 500 }, (_, i) => ({ number: i + 1, hls: `https://cdn/${i}.m3u8` })) };
  writeCatalogCache([item], storage);
  const cached = readCatalogCache(storage).items[0];
  assert.equal(cached.episodeList.length, 60);
});

test('marks an old cache as stale instead of hiding it', () => {
  const storage = memoryStorage();
  const now = 1_700_000_000_000;
  writeCatalogCache([{ id: 'a', title: 'A' }], storage, now);
  const cache = readCatalogCache(storage, now + 25 * 60 * 60 * 1000);
  assert.equal(cache.stale, true);
  assert.equal(cache.items.length, 1);
});

test('describes the cache for the settings screen', () => {
  const storage = memoryStorage();
  const now = 1_700_000_000_000;
  writeCatalogCache([{ id: 'a', title: 'A', playable: true }, { id: 'b', title: 'B' }], storage, now);
  const text = describeCatalogCache(storage, now + 90_000);
  assert.match(text, /2 карточек/);
  assert.match(text, /1 с сериями/);
  assert.match(text, /2 мин назад/);
  clearCatalogCache(storage);
  assert.equal(describeCatalogCache(storage, now), '');
});

test('a broken or full storage never throws', () => {
  const broken = { getItem: () => '{not json', setItem: () => { throw new Error('QuotaExceededError'); }, removeItem: () => { throw new Error('nope'); } };
  assert.equal(readCatalogCache(broken), null);
  assert.equal(writeCatalogCache([{ id: 'a', title: 'A' }], broken), null);
  clearCatalogCache(broken);
  assert.equal(readCatalogCache(null), null);
});
