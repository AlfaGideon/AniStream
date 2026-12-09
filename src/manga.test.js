import test from 'node:test';
import assert from 'node:assert/strict';
import { fromMangaDex, searchManga, fetchMangaChapters, fetchChapterPages, pageFallbackUrl, coverUrl, clearMangaCache } from './manga.js';

const response = payload => ({ ok: true, status: 200, json: async () => payload });
const realEntry = {
  id: '64a93898-3c15-4285-b304-3f23a6d825c6',
  type: 'manga',
  attributes: {
    title: { en: 'Sousou no Frieren', ru: 'Провожающая в последний путь Фрирен' },
    altTitles: [], description: { ru: 'История после путешествия.' },
    originalLanguage: 'ja', year: 2020, status: 'ongoing', lastChapter: '120', lastVolume: '12',
    contentRating: 'safe', availableTranslatedLanguages: ['ru', 'en', 'es-la'], follows: 42000,
    tags: [{ attributes: { name: { en: 'Adventure', ru: 'Приключения' } } }, { attributes: { name: { en: 'Fantasy', ru: 'Фэнтези' } } }],
  },
  relationships: [
    { type: 'cover_art', attributes: { fileName: 'b9a049b0.jpg' } },
    { type: 'author', attributes: { name: 'Kanehito Yamada' } },
  ],
};

test('maps a real MangaDex record to a readable card', () => {
  const card = fromMangaDex(realEntry);
  assert.equal(card.id, 'mangadex-64a93898-3c15-4285-b304-3f23a6d825c6');
  assert.equal(card.title, 'Провожающая в последний путь Фрирен');
  assert.equal(card.type, 'Манга');
  assert.equal(card.mediaType, 'MANGA');
  assert.equal(card.readable, true);
  assert.deepEqual(card.languages, ['ru', 'en']);
  assert.equal(card.cover, 'https://uploads.mangadex.org/covers/64a93898-3c15-4285-b304-3f23a6d825c6/b9a049b0.jpg.512.jpg');
  assert.match(card.description, /путешествия|Kanehito Yamada/);
  assert.equal(card.isAdult, false);
});

test('a novel tag becomes a light novel card and adult ratings are flagged', () => {
  const novel = fromMangaDex({ ...realEntry, attributes: { ...realEntry.attributes, tags: [{ attributes: { name: { en: 'Novel' } } }], contentRating: 'erotica' } });
  assert.equal(novel.type, 'Ранобэ');
  assert.equal(novel.isAdult, true);
  assert.equal(novel.ageRating, 16);
});

test('search sends the filters the API expects and maps the result', async t => {
  clearMangaCache();
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const seen = [];
  globalThis.fetch = async url => {
    seen.push(decodeURIComponent(String(url)));
    return response({ result: 'ok', data: [realEntry], total: 40 });
  };
  const result = await searchManga('Фрирен', { limit: 18 });
  assert.equal(result.items.length, 1);
  assert.equal(result.total, 40);
  assert.equal(result.hasNext, true);
  const url = seen[0];
  assert.match(url, /\/manga\?/);
  assert.match(url, /title=Фрирен/);
  assert.match(url, /order\[relevance\]=desc/);
  assert.match(url, /includes\[\]=cover_art/);
  assert.match(url, /contentRating\[\]=safe/);
});

test('chapters are deduplicated per number and fall back to English', async t => {
  clearMangaCache();
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async url => {
    const href = String(url);
    if (href.includes('translatedLanguage%5B%5D=ru')) return response({ data: [] });
    return response({ data: [
      { id: 'c1', attributes: { chapter: '1', pages: 25, translatedLanguage: 'en', publishAt: '2021-01-01' }, relationships: [{ type: 'scanlation_group', attributes: { name: 'Group' } }] },
      { id: 'c2', attributes: { chapter: '1', pages: 25, translatedLanguage: 'en' }, relationships: [] },
      { id: 'c3', attributes: { chapter: '2', pages: 0, translatedLanguage: 'en' }, relationships: [] },
      { id: 'c4', attributes: { chapter: '3', pages: 18, translatedLanguage: 'en' }, relationships: [] },
    ] });
  };
  const chapters = await fetchMangaChapters('abc');
  assert.deepEqual(chapters.map(chapter => chapter.number), ['1', '3']);
  assert.equal(chapters[0].group, 'Group');
  assert.equal(chapters[0].language, 'en');
});

test('chapter pages resolve against the returned node', async t => {
  clearMangaCache();
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async () => response({
    baseUrl: 'https://cmdxd98sb0x3yprd.mangadex.network',
    chapter: { hash: '17be9c0b', data: ['1-a.png', '2-b.png'], dataSaver: ['1-a.jpg'] },
  });
  const page = await fetchChapterPages('chapter-id');
  assert.equal(page.pages.length, 2);
  assert.equal(page.pages[1].url, 'https://cmdxd98sb0x3yprd.mangadex.network/data/17be9c0b/2-b.png');
  const saver = await fetchChapterPages('chapter-id', { dataSaver: true });
  assert.equal(saver.pages[0].url, 'https://cmdxd98sb0x3yprd.mangadex.network/data-saver/17be9c0b/1-a.jpg');
  assert.equal(pageFallbackUrl(page.pages[0]), 'https://uploads.mangadex.org/data/17be9c0b/1-a.png');
  assert.equal(pageFallbackUrl({}), '');
  assert.equal(coverUrl('id', ''), '');
});

test('a MangaDex card carries a real cover and a colour label', async () => {
  const { fromMangaDex } = await import('./manga.js');
  const card = fromMangaDex({
    id: 'abc',
    attributes: {
      title: { ru: 'Цветной вебтун' },
      tags: [{ attributes: { name: { en: 'Full Color' } } }, { attributes: { name: { en: 'Webtoon' } } }],
      availableTranslatedLanguages: ['ru'],
      lastChapter: '12',
    },
    relationships: [{ type: 'cover_art', attributes: { fileName: 'cover.png' } }],
  });
  assert.match(card.cover, /uploads\.mangadex\.org\/covers\/abc\/cover\.png\.512\.jpg$/);
  assert.ok(card.coverFallbacks.length >= 1, 'covers need a fallback for 404s');
  assert.equal(card.colored, true);
  assert.equal(card.webtoon, true);
  assert.match(card.label, /ЦВЕТНАЯ/);
});

test('a plain black-and-white manga is not marked as colour', async () => {
  const { fromMangaDex } = await import('./manga.js');
  const card = fromMangaDex({
    id: 'def',
    attributes: {
      title: { ru: 'Манга' },
      tags: [{ attributes: { name: { en: 'Action' } } }],
      availableTranslatedLanguages: ['ru'],
    },
    relationships: [],
  });
  assert.equal(card.colored, false);
  assert.equal(card.webtoon, false);
  assert.match(card.label, /МАНГА/);
});
