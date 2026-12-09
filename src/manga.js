// Manga catalogue and chapter pages (MangaDex).
//
// The reader needs three things per title: a searchable record, a chapter list
// and direct page images. MangaDex provides all three. Two constraints shaped
// this client:
//   • the API answers a bot challenge to browser user agents, but accepts an
//     app user agent — so every call goes through `requestJson`, which uses
//     native networking in the APK (no CORS, our own UA);
//   • a chapter's page node is a mangadex.network host that changes per chapter
//     and is occasionally down, so `uploads.mangadex.org` is kept as a fallback.

import { requestJson, withDeadline } from './http.js';
import { buildMangaPages } from './rust-core.js';

const API = 'https://api.mangadex.org';
const UPLOADS = 'https://uploads.mangadex.org';
const USER_AGENT = 'AniStream/0.1 (+https://github.com/AlfaGideon/AniStream)';
const CACHE_TTL = 10 * 60 * 1000;
const DEADLINE_MS = 12000;
export const MANGA_LANGUAGES = ['ru', 'en'];

const cache = new Map();
function cached(key, run, ttl = CACHE_TTL) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = run();
  cache.set(key, { value, expires: Date.now() + ttl });
  return value;
}
export function clearMangaCache() { cache.clear(); }

const api = (path, { signal } = {}) => withDeadline(
  requestJson(`${API}${path}`, { headers: { 'User-Agent': USER_AGENT }, signal, timeout: DEADLINE_MS }),
  DEADLINE_MS,
  'MangaDex не ответил вовремя',
);

const pickTitle = (titles = {}) => titles.ru || titles.en || titles['ja-ro'] || Object.values(titles)[0] || 'Без названия';

export function coverUrl(mangaId, fileName, size = 512) {
  if (!fileName) return '';
  return `${UPLOADS}/covers/${mangaId}/${encodeURIComponent(fileName)}.${size}.jpg`;
}

/** Maps a MangaDex manga record to an AniStream card. */
export function fromMangaDex(entry) {
  const attributes = entry?.attributes || {};
  const cover = entry.relationships?.find(relation => relation.type === 'cover_art')?.attributes?.fileName;
  const author = entry.relationships?.find(relation => relation.type === 'author')?.attributes?.name;
  // Both localised and original tag names, so colour ("Full Color") and shape
  // ("Webtoon", "Novel") survive even when only the English tag exists.
  const tagNames = (attributes.tags || [])
    .flatMap(tag => [tag.attributes?.name?.ru, tag.attributes?.name?.en])
    .filter(Boolean);
  const tags = (attributes.tags || []).map(tag => tag.attributes?.name?.ru || tag.attributes?.name?.en).filter(Boolean);
  // Only the dedicated tags count: many releases are tagged "Full Color" while
  // others just mention colour in the description.
  // "Full Color" (no -ed) and "Official Colored" / "Fan Colored" both count.
  const colored = tagNames.some(name => /^(full|official|fan)?[\s-]*colou?r(ed)?$/i.test(name.trim()));
  const webtoon = tagNames.some(name => /webtoon|long\s*strip/i.test(name));
  const isNovel = tagNames.some(name => /^novel$/i.test(name.trim()));
  const title = pickTitle(attributes.title);
  const languages = (attributes.availableTranslatedLanguages || []).filter(language => MANGA_LANGUAGES.includes(language));
  return {
    id: `mangadex-${entry.id}`,
    mangadexId: entry.id,
    anilibriaId: null, anilistId: null, malId: null, kitsuId: null,
    title,
    alt: attributes.title?.en || attributes.title?.['ja-ro'] || title,
    russianTitle: attributes.title?.ru || '',
    type: isNovel ? 'Ранобэ' : 'Манга',
    mediaType: 'MANGA',
    format: attributes.originalLanguage === 'ja' ? 'MANGA' : 'MANHWA',
    year: String(attributes.year || '—'),
    rating: '—',
    episodes: attributes.lastChapter ? `${attributes.lastChapter} глав` : '—',
    totalEpisodes: Number(attributes.lastChapter) || 0,
    genres: tags.slice(0, 6),
    tags: tagNames,
    colored,
    webtoon,
    label: colored ? 'ЦВЕТНАЯ · MANGADEX' : webtoon ? 'ВЕБТУН · MANGADEX' : isNovel ? 'РАНОБЭ · MANGADEX' : 'МАНГА · MANGADEX',
    cover: coverUrl(entry.id, cover),
    coverFallbacks: cover ? [
      `https://uploads.mangadex.org/covers/${entry.id}/${encodeURIComponent(cover)}`,
      `https://uploads.mangadex.org/covers/${entry.id}/${encodeURIComponent(cover)}.512.jpg`,
    ] : [],
    banner: '',
    description: (attributes.description?.ru || attributes.description?.en || '').replace(/\s+/g, ' ').trim()
      || `Манга доступна во встроенной читалке AniStream${author ? ` · автор ${author}` : ''}.`,
    url: `https://mangadex.org/title/${entry.id}`,
    source: 'MangaDex',
    sources: ['MangaDex'],
    isAdult: attributes.contentRating === 'porn' || attributes.contentRating === 'erotica',
    trailer: null, relations: [],
    popularity: Number(attributes.follows) || 0,
    titleKey: title,
    playable: false,
    readable: languages.length > 0,
    languages,
    episodeList: [],
    voice: [],
    ageRating: attributes.contentRating === 'safe' ? 0 : 16,
  };
}

/**
 * Every genre/tag MangaDex knows, grouped the way the source groups them.
 * Read from the API rather than hard-coded, so the filter sheet can never offer
 * a category that does not exist.
 */
export async function fetchMangaTags({ signal } = {}) {
  return cached('tags:all', async () => {
    const payload = await api('/manga/tag', { signal });
    return (payload?.data || [])
      .map(entry => ({
        id: entry.id,
        name: entry.attributes?.name?.en || entry.attributes?.name?.ru || '',
        group: entry.attributes?.group || 'genre',
        label: entry.attributes?.name?.ru || entry.attributes?.name?.en || '',
      }))
      .filter(tag => tag.id && tag.name);
  }, 24 * 60 * 60 * 1000);
}

/** Searches the catalogue; an empty query returns the popular feed. */
export async function searchManga(query = '', { limit = 18, signal, offset = 0, tagIds = [], tagMode = 'AND', contentRating = null } = {}) {
  const trimmed = String(query || '').trim();
  const tags = [...new Set(tagIds)].filter(Boolean).sort();
  return cached(`search:${trimmed.toLowerCase()}:${limit}:${offset}:${tags.join(',')}:${tagMode}:${contentRating?.join('+') || 'default'}`, async () => {
    const params = new URLSearchParams();
    params.set('limit', String(limit));
    params.set('offset', String(offset));
    ['cover_art', 'author'].forEach(value => params.append('includes[]', value));
    (contentRating || ['safe', 'suggestive', 'erotica']).forEach(value => params.append('contentRating[]', value));
    if (tags.length) {
      tags.forEach(tag => params.append('includedTags[]', tag));
      params.set('includedTagsMode', tagMode);
    }
    params.append('availableTranslatedLanguage[]', 'ru');
    if (trimmed) {
      params.set('title', trimmed);
      params.set('order[relevance]', 'desc');
    } else {
      params.set('order[followedCount]', 'desc');
    }
    const payload = await api(`/manga?${params.toString()}`, { signal });
    return {
      items: (payload?.data || []).map(fromMangaDex),
      hasNext: (offset + limit) < (payload?.total || 0),
      total: payload?.total || 0,
    };
  });
}

/**
 * One manga with its chapter feed.
 *
 * Title metadata must not be able to block the chapter list: when `/manga/{id}`
 * fails (rate limit, timeout, empty body) the feed is still fetched, so a card
 * that already carries a title can still be read. This used to be a single
 * request chain — one failure and the reader never opened.
 */
export async function fetchMangaTitle(mangadexId, { signal, language = 'ru' } = {}) {
  if (!mangadexId) return null;
  return cached(`title:${mangadexId}:${language}`, async () => {
    let card = null;
    try {
      const entry = await api(`/manga/${mangadexId}?includes[]=cover_art&includes[]=author`, { signal });
      card = fromMangaDex(entry?.data || {});
    } catch {
      card = null;
    }
    const chapters = await fetchMangaChapters(mangadexId, { signal, language });
    return {
      ...(card || { mangadexId }),
      chapters,
      readable: chapters.length > 0,
      episodeList: chapters.map(chapter => ({ number: chapter.number, title: chapter.title, hls: '', chapterId: chapter.id })),
    };
  }, 60 * 1000);
}

/** Chapter list, oldest first, one chapter per number for the chosen language. */
export async function fetchMangaChapters(mangadexId, { signal, language = 'ru', limit = 300 } = {}) {
  const load = async lang => {
    const params = new URLSearchParams();
    params.set('limit', String(limit));
    params.set('order[chapter]', 'asc');
    params.append('translatedLanguage[]', lang);
    ['safe', 'suggestive', 'erotica'].forEach(value => params.append('contentRating[]', value));
    params.append('includes[]', 'scanlation_group');
    const payload = await api(`/manga/${mangadexId}/feed?${params.toString()}`, { signal }).catch(() => null);
    return payload?.data || [];
  };
  let used = language;
  let raw = await load(language);
  if (!raw.length && language !== 'en') { used = 'en'; raw = await load('en'); }
  const seen = new Set();
  return raw
    .filter(entry => (entry.attributes?.pages || 0) > 0)
    .map(entry => ({
      id: entry.id,
      number: entry.attributes?.chapter || '—',
      title: entry.attributes?.title || '',
      pages: entry.attributes?.pages || 0,
      language: entry.attributes?.translatedLanguage || used,
      group: entry.relationships?.find(relation => relation.type === 'scanlation_group')?.attributes?.name || '',
      publishedAt: entry.attributes?.publishAt || '',
    }))
    .filter(chapter => {
      const key = String(chapter.number);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** Direct page image URLs for one chapter. */
export async function fetchChapterPages(chapterId, { signal, dataSaver = false } = {}) {
  if (!chapterId) return { pages: [], baseUrl: '' };
  return cached(`pages:${chapterId}:${dataSaver}`, async () => {
    const payload = await api(`/at-home/server/${chapterId}`, { signal });
    // Page URLs are assembled in the Rust core (one pass, no per-page JS work).
    const fromCore = buildMangaPages(payload, { dataSaver });
    if (fromCore?.pages?.length) {
      return { baseUrl: payload?.baseUrl || '', hash: payload?.chapter?.hash || '', pages: fromCore.pages };
    }
    const base = payload?.baseUrl || '';
    const hash = payload?.chapter?.hash || '';
    const files = (dataSaver ? payload?.chapter?.dataSaver : payload?.chapter?.data) || [];
    const folder = dataSaver ? 'data-saver' : 'data';
    return {
      baseUrl: base,
      hash,
      pages: files.map((file, index) => ({ index, name: file, url: base ? `${base}/${folder}/${hash}/${file}` : '' })),
    };
  }, 30 * 60 * 1000);
}

/** Same page on the stable uploads host, used when a network node fails. */
export function pageFallbackUrl(page) {
  if (!page?.url) return '';
  try {
    const url = new URL(page.url);
    return `${UPLOADS}${url.pathname}`;
  } catch {
    return '';
  }
}
