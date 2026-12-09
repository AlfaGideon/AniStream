import test from 'node:test';
import assert from 'node:assert/strict';
import { isColor, matchesColor, matchesFormat, mangaFiltersActive, mangaFilterSummary, applyLocalMangaFilters, colorTagIds, tagLabel, TAG_GROUP_LABELS } from './manga-filters.js';

const colored = { id: 'a', type: 'Манга', format: 'MANHWA', genres: ['Full Color', 'Action'], tags: [] };
const mono = { id: 'b', type: 'Манга', format: 'MANGA', genres: ['Action'], tags: [] };
const webtoon = { id: 'c', type: 'Манга', format: 'MANHWA', genres: ['Longstrip'], tags: [] };
const novel = { id: 'd', type: 'Ранобэ', format: 'NOVEL', genres: [], tags: ['Novel'] };

test('colour is read from the source tags', () => {
  assert.equal(isColor(colored), true);
  assert.equal(isColor({ genres: ['Official Colored'] }), true);
  assert.equal(isColor(mono), false);
});

test('the colour choice keeps only the requested variant', () => {
  assert.deepEqual([colored, mono, webtoon].filter(item => matchesColor(item, 'color')).map(item => item.id), ['a']);
  assert.deepEqual([colored, mono, webtoon].filter(item => matchesColor(item, 'mono')).map(item => item.id), ['b', 'c']);
  assert.equal([colored, mono].filter(item => matchesColor(item, '')).length, 2);
});

test('format separates manga, webtoon and novels', () => {
  assert.equal(matchesFormat(novel, 'novel'), true);
  assert.equal(matchesFormat(novel, 'manhwa'), false);
  assert.equal(matchesFormat(webtoon, 'manhwa'), true);
  assert.equal(matchesFormat(webtoon, 'manga'), false);
  assert.equal(matchesFormat(mono, 'manga'), true);
});

test('local filters compose and never drop everything by accident', () => {
  const state = { mangaColor: 'color', mangaFormat: 'manhwa' };
  assert.deepEqual(applyLocalMangaFilters([colored, mono, webtoon], state).map(item => item.id), ['a']);
  assert.equal(applyLocalMangaFilters([colored, mono, webtoon], { mangaColor: '', mangaFormat: '' }).length, 3);
});

test('active state and summary describe the selection for the toolbar', () => {
  assert.equal(mangaFiltersActive({ mangaGenres: [] }), false);
  assert.equal(mangaFiltersActive({ mangaGenres: ['x'] }), true);
  const tags = [{ id: 'x', label: 'Экшен' }, { id: 'y', label: 'Романтика' }];
  assert.equal(mangaFilterSummary({ mangaGenres: ['x', 'y'], mangaColor: 'color' }, tags), 'Экшен · Романтика · Цветное');
});

test('colour tag ids come from the real tag list, not from memory', () => {
  const tags = [{ id: 't1', name: 'Full Color' }, { id: 't2', name: 'Action' }, { id: 't3', name: 'Official Colored' }];
  assert.deepEqual(colorTagIds(tags, 'color'), ['t1', 't3']);
  assert.deepEqual(colorTagIds(tags, 'mono'), []);
});

test('tag labels are localised but unknown tags keep their own name', () => {
  assert.equal(tagLabel('Action'), 'Экшен');
  assert.equal(tagLabel('Space Opera'), 'Space Opera');
  assert.ok(TAG_GROUP_LABELS.genre && TAG_GROUP_LABELS.theme);
});
