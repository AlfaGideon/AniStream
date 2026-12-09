import test from 'node:test';
import assert from 'node:assert/strict';
import { fromRemanga, searchManga, fetchMangaTitle, fetchChapterPages, pageFallbackUrl, clearMangaCache, IMAGE_REFERER } from './remanga.js';

// A record shaped like the public Remanga API returns it.
const entry = {
  id: 1380,
  dir: 'frieren',
  rus_name: 'Провожающая в последний путь Фрирен',
  primary_name: 'Sousou no Frieren',
  secondary_name: 'Frieren: Beyond Journey\'s End',
  issue_year: 2020,
  avg_rating: 9.4,
  count_chapters: 130,
  count_votes: 12000,
  is_age_limited: 0,
  description: '<p>Эльфийка-маг Фрирен...</p>',
  type: { name: 'Манга' },
  categories: [{ name: 'Фэнтези' }, { name: 'Приключения' }],
  cover: { high: '/uploads/covers/frieren.jpg', mid: '/uploads/covers/frieren.jpg', low: '/uploads/covers/frieren.jpg' },
};

const response = payload => ({ ok: true, status: 200, json: async () => payload });

test('maps a Remanga title to a readable card', () => {
  const card = fromRemanga(entry);
  assert.equal(card.id, 'remanga-1380');
  assert.equal(card.remangaId, '1380');
  assert.equal(card.mediaType, 'MANGA');
  assert.equal(card.russianTitle, 'Провожающая в последний путь Фрирен');
  assert.equal(card.title, 'Sousou no Frieren');
  assert.equal(card.year, '2020');
  assert.equal(card.rating, '9.4');
  assert.equal(card.episodes, '130 глав');
  assert.equal(card.source, 'Remanga');
  assert.deepEqual(card.genres, ['Фэнтези', 'Приключения']);
  // HTML in the description must not reach the reader as markup.
  assert.equal(card.description.includes('<p>'), false);
  assert.ok(card.cover.startsWith('https://'));
  assert.equal(card.playable, false);
  assert.equal(card.readable, true);
});

test('labels colour, webtoon and novel releases', () => {
  assert.match(fromRemanga({ ...entry, categories: [{ name: 'Цветное' }] }).label, /ЦВЕТНАЯ · REMANGA/);
  assert.match(fromRemanga({ ...entry, categories: [{ name: 'Ве́бтун' }], type: { name: 'Манхва' } }).label, /ВЕБТУН · REMANGA/);
  assert.match(fromRemanga({ ...entry, type: { name: 'Ранобэ' } }).label, /РАНОБЭ · REMANGA/);
  assert.match(fromRemanga(entry).label, /МАНГА · REMANGA/);
});

test('search asks Remanga for the requested page and maps the results', async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; clearMangaCache(); });
  let requested = '';
  globalThis.fetch = async url => {
    requested = String(url);
    return response({ count: 40, content: [entry] });
  };
  const result = await searchManga('фрирен', { limit: 20, offset: 20 });
  assert.match(requested, /api\.remanga\.org\/api\/search\/catalog\//);
  assert.match(requested, /search=%D1%84%D1%80%D0%B8%D1%80%D0%B5%D0%BD/);
  assert.match(requested, /page=2/);
  assert.match(requested, /count=20/);
  assert.equal(result.items[0].id, 'remanga-1380');
  // 40 titles, 20 per page: the second page is the last one.
  assert.equal(result.hasNext, false);
  assert.equal(result.total, 40);
  const first = await searchManga('фрирен', { limit: 20, offset: 0 });
  assert.equal(first.hasNext, true);
});

test('title response yields chapters sorted by number', async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; clearMangaCache(); });
  globalThis.fetch = async () => response({
    content: {
      ...entry,
      chapters: [
        { id: 11, chapter: '2', name: 'Глава 2', count_pages: 18 },
        { id: 10, chapter: '1', name: '', count_pages: 20 },
      ],
    },
  });
  const full = await fetchMangaTitle('1380');
  assert.deepEqual(full.chapters.map(chapter => chapter.number), [1, 2]);
  assert.equal(full.chapters[0].name, 'Глава 1');
  // The reader reads `chapters`, the badge reads `episodeList`.
  assert.deepEqual(full.episodeList, full.chapters);
});

test('chapter pages come back with a fallback url', async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; clearMangaCache(); });
  globalThis.fetch = async () => response({
    content: { server: 'https://remanga.org', pages: [{ link: 'https://img.example/1.jpg', width: 800, height: 1200 }, { link: 'about:blank' }] },
  });
  const result = await fetchChapterPages('11');
  assert.equal(result.pages.length, 1);
  assert.equal(result.baseUrl, 'https://remanga.org');
  assert.equal(result.pages[0].fallback, pageFallbackUrl(result.pages[0]));
  assert.deepEqual(await fetchChapterPages(''), { pages: [], baseUrl: '' });
});

test('images are requested with the Referer Remanga requires', () => {
  assert.equal(IMAGE_REFERER, 'https://remanga.org/');
});
