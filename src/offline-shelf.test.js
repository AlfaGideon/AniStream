import test from 'node:test';
import assert from 'node:assert/strict';
import { offlineShelf, findSeed, OFFLINE_SEEDS } from './offline-shelf.js';

test('bundled shelf is large enough to fill the grid and is localized', () => {
  const items = offlineShelf();
  assert.ok(items.length >= 20, `expected >= 20 shelf items, got ${items.length}`);
  for (const item of items) {
    assert.match(item.id, /^shelf-\d+$/);
    assert.equal(item.mediaType, 'ANIME');
    assert.equal(item.shelf, true);
    assert.ok(item.russianTitle.length > 3, 'needs a Russian title for AniLibria search');
    assert.ok(/[а-яА-Я]/.test(item.russianTitle), 'Russian title must be Cyrillic');
    assert.ok(item.malId > 0);
  }
  assert.equal(new Set(items.map(item => item.id)).size, items.length);
});

test('finds a seed by Russian or English title', () => {
  assert.equal(findSeed('Провожающая в последний путь Фрирен').malId, 52991);
  assert.equal(findSeed('Attack on Titan').malId, 16498);
  assert.equal(findSeed('Клинок, рассекающий демонов').year, 2019);
  assert.equal(findSeed('нет такого тайтла'), null);
  assert.equal(findSeed(''), null);
  assert.equal(new Set(OFFLINE_SEEDS.map(seed => seed.malId)).size, OFFLINE_SEEDS.length);
});
