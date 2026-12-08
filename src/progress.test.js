import test from 'node:test';
import assert from 'node:assert/strict';
import { upsertProgress, removeProgress, progressPercent, resumeLabel, readProgress, writeProgress } from './progress.js';

test('upsert keeps the newest entry first and replaces the same id', () => {
  const first = upsertProgress([], { id: 'a', title: 'A', playedAt: 1000, lastPosition: 10, duration: 100 });
  const second = upsertProgress(first, { id: 'b', title: 'B', playedAt: 2000 });
  assert.deepEqual(second.map(item => item.id), ['b', 'a']);
  const updated = upsertProgress(second, { id: 'a', title: 'A', playedAt: 3000, lastPosition: 50, duration: 100 });
  assert.deepEqual(updated.map(item => item.id), ['a', 'b']);
  assert.equal(updated[0].lastPosition, 50);
  assert.equal(updated.length, 2);
});

test('upsert caps the list and ignores entries without id', () => {
  let list = [];
  for (let index = 0; index < 80; index += 1) list = upsertProgress(list, { id: `id-${index}`, playedAt: index + 1 });
  assert.equal(list.length, 60);
  assert.equal(list[0].id, 'id-79');
  assert.equal(upsertProgress(list, {}).length, 60);
});

test('percent and resume labels', () => {
  assert.equal(progressPercent({ lastPosition: 25, duration: 100 }), 25);
  assert.equal(progressPercent({ lastPosition: 0, duration: 100 }), 0);
  assert.equal(progressPercent({ lastPosition: 300, duration: 100 }), 100);
  assert.equal(resumeLabel({ episode: 7, lastPosition: 42, duration: 100 }), 'Серия 7 · 42%');
  assert.equal(resumeLabel({ mediaType: 'MANGA' }), 'Чтение · открыть');
  assert.equal(resumeLabel(null), '');
});

test('remove and storage round-trip survive bad data', () => {
  const store = new Map();
  const storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  assert.deepEqual(readProgress(storage), []);
  writeProgress(storage, [{ id: 'x', title: 'X', playedAt: 5 }]);
  assert.equal(readProgress(storage).length, 1);
  assert.deepEqual(removeProgress(readProgress(storage), 'x'), []);
  store.set('anistream-progress-v1', '{not json');
  assert.deepEqual(readProgress(storage), []);
});
