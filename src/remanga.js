// Manga catalogue and chapter pages (Remanga).
//
// Remanga is the app's manga source instead of MangaDex. Three calls are used:
//   /api/search/catalog/   — title search and the popular feed
//   /api/titles/{id}/      — one title with its chapters
//   /api/titles/{id}/chapters/?chapter={id} — page images for one chapter
//
// Two constraints shaped this client:
//   • Remanga answers only to Russian IPs (DDoS-Guard) and sends no CORS
//     headers, so every request goes through `requestJson`, which uses native
//     networking in the APK and retries natively in the browser;
//   • images are hotlink-protected: they need `Referer: https://remanga.org/`,
//     which a plain <img> cannot send. In the APK the bytes are fetched
//     natively (page-images.js) with that header.
//
// Field names below follow the public Remanga API: `dir`, `primary_name`,
// `secondary_name`, `issue_year`, `avg_rating`, `count_chapters`, `categories`,
// `cover.high/mid/low`, and for chapters `chapters[].id` / `name` / `chapter`.

import { requestJson, withDeadline } from './http.js';

const API = 'https://api.remanga.org';
const SITE = 'https://remanga.org';
export const MANGA_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
const CACHE_TTL = 10 * 60 * 1000;
const DEADLINE_MS = 12000;
export const MANGA_LANGUAGES = ['ru', 'en'];
/** Images need this header; page-images.js sends it with every page request. */
export const IMAGE_REFERER = `${SITE}/`;

const cache = new Map();
function cached(key, run, ttl = CACHE_TTL) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = run();
  cache.set(key, { value, expires: Date.now() + ttl });
  return value;
}
export function clearMangaCache() { cache.clear(); }

const headers = { 'User-Agent': MANGA_UA, Referer: IMAGE_REFERER, Origin: SITE };

const api = (path, { signal } = {}) => withDeadline(
  requestJson(`${API}${path}`, { headers, signal, timeout: DEADLINE_MS }),
  DEADLINE_MS,
  'Remanga не ответила вовремя',
);

const IMG = name => (/^https?:\/\//i.test(name || '') ? name : `${'https://remanga.org'}${name}`);
const cover = (entry, size = 'high') => {
  const image = entry?.cover?.[size] || entry?.cover?.mid || entry?.cover?.low || '';
  return image ? IMG(image.startsWith('/') ? image : `/${image}`) : '';
};
const titleOf = entry => String(entry?.rus_name || entry?.primary_name || entry?.secondary_name || '').trim() || 'Без названия';
const chaptersCount = entry => Number(entry?.count_chapters) || 0;

/** Maps a Remanga title to an AniStream card. */
export function fromRemanga(entry) {
  const title = String(entry?.primary_name || entry?.secondary_name || entry?.rus_name || '').trim() || 'Без названия';
  const russianTitle = String(entry?.rus_name || '').trim();
  const categories = (entry?.categories || []).map(category => {
    const value = category?.name || category;
    return typeof value === 'string' ? value.trim() : '';
  }).filter(Boolean);
  const type = String(entry?.type?.name || entry?.type || '').toLowerCase();
  const isNovel = /novel|ранобэ|новел/.test(type) || /novel/i.test(categories.join(' '));
  const isManhwa = /manhwa|манхва|вебтун|webtoon/.test(`${type} ${categories.join(' ')}`.toLowerCase());
  // Remanga marks coloured releases with a category or a title suffix.
  const colored = categories.some(name => /цвет|colou?r/i.test(name)) || /цветн/i.test(title);
  const year = String(entry?.issue_year || entry?.year || '—');
  const rating = Number(entry?.avg_rating) > 0 ? Number(entry.avg_rating).toFixed(1) : '—';
  const total = chaptersCount(entry);
  const id = String(entry?.id ?? entry?.dir ?? '').trim();
  const coverUrl = cover(entry);
  return {
    id: `remanga-${id}`,
    remangaId: id,
    remangaDir: String(entry?.dir || '').trim(),
    mangadexId: null,
    anilibriaId: null, anilistId: null, malId: null, kitsuId: null,
    title,
    alt: String(entry?.secondary_name || '').trim() || title,
    russianTitle,
    type: isNovel ? 'Ранобэ' : 'Манга',
    mediaType: 'MANGA',
    format: isManhwa ? 'MANHWA' : 'MANGA',
    year,
    rating,
    episodes: total ? `${total} глав` : '—',
    totalEpisodes: total,
    genres: categories.slice(0, 6),
    tags: categories,
    colored,
    webtoon: isManhwa,
    label: colored ? 'ЦВЕТНАЯ · REMANGA' : isManhwa ? 'ВЕБТУН · REMANGA' : isNovel ? 'РАНОБЭ · REMANGA' : 'МАНГА · REMANGA',
    cover: coverUrl,
    coverFallbacks: [cover(entry, 'mid'), cover(entry, 'low')].filter(Boolean),
    banner: '',
    description: String(entry?.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
      || `Манга доступна во встроенной читалке AniStream.`,
    url: entry?.dir ? `${SITE}/manga/${entry.dir}/` : id ? `${SITE}/manga/${id}/` : SITE,
    source: 'Remanga',
    sources: ['Remanga'],
    isAdult: Number(entry?.is_age_limited) === 1 || /18\+/.test(String(entry?.age_limit || '')),
    trailer: null, relations: [],
    popularity: Number(entry?.count_votes) || Number(entry?.views) || 0,
    titleKey: title,
    playable: false,
    readable: true,
    languages: ['ru'],
    episodeList: [],
    voice: [],
    ageRating: Number(entry?.is_age_limited) === 1 ? 18 : 0,
  };
}

/** Categories Remanga exposes, grouped like the source groups them. */
export async function fetchMangaTags({ signal } = {}) {
  return cached('tags:all', async () => {
    const payload = await api('/api/forms/search/', { signal });
    const genres = payload?.content?.genres || [];
    const categories = payload?.content?.categories || [];
    const map = entry => ({
      id: String(entry?.id ?? entry?.name ?? ''),
      name: String(entry?.name || '').trim(),
      group: String(entry?.tooltip || entry?.group || '').trim(),
    });
    return [...categories, ...genres].map(map).filter(tag => tag.id && tag.name);
  }, 24 * 60 * 60 * 1000);
}

/** Searches the catalogue; an empty query returns the popular feed. */
export async function searchManga(query = '', { limit = 18, signal, offset = 0, tagIds = [], contentRating = null } = {}) {
  const trimmed = String(query || '').trim();
  const page = Math.floor(offset / Math.max(1, limit)) + 1;
  const tags = [...new Set(tagIds)].filter(Boolean).sort();
  return cached(`search:${trimmed.toLowerCase()}:${limit}:${page}:${tags.join(',')}:${contentRating?.join('+') || 'default'}`, async () => {
    const params = new URLSearchParams({ count: String(limit), page: String(page) });
    if (trimmed) params.set('search', trimmed);
    // Remanga filters by category ids (`genres` is accepted as an alias).
    tags.forEach(tag => params.append('categories', tag));
    const payload = await api(`/api/search/catalog/?${params.toString()}`, { signal });
    const results = payload?.content || [];
    // Remanga reports the total in `count`; without it the next page is unknown.
    const items = results.map(fromRemanga);
    const total = Number(payload?.count) || items.length;
    return { items, hasNext: page * limit < total, total };
  });
}

/**
 * One title with its chapter list.
 *
 * Chapters come from the same response; each is mapped to the shape the reader
 * expects (`id`, `number`, `name`). A missing chapter list never blocks the
 * title itself — the reader shows the message instead.
 */
export async function fetchMangaTitle(remangaId, { signal, language = 'ru' } = {}) {
  const id = String(remangaId || '').trim();
  if (!id) return null;
  return cached(`title:${id}:${language}`, async () => {
    const payload = await api(`/api/titles/${encodeURIComponent(id)}/`, { signal });
    const entry = payload?.content || payload;
    if (!entry) throw new Error('Тайтл Remanga не найден');
    const card = fromRemanga(entry);
    const raw = entry.chapters || [];
    const chapters = raw.map((chapter, index) => ({
      id: String(chapter?.id ?? ''),
      number: Number(chapter?.chapter) || index + 1,
      name: String(chapter?.name || '').trim() || `Глава ${chapter?.chapter || index + 1}`,
      pages: Number(chapter?.count_pages) || 0,
    })).filter(chapter => chapter.id).sort((a, b) => a.number - b.number);
    // `chapters` and `episodeList` are the same list: the reader reads
    // `chapters`, the catalogue badge reads `episodeList`.
    return { ...card, chapters, episodeList: chapters };
  });
}

/** Direct page image URLs for one chapter, in reading order. */
export async function fetchChapterPages(chapterId, { signal, titleId = '' } = {}) {
  const id = String(chapterId || '').trim();
  if (!id) return { pages: [], baseUrl: '' };
  return cached(`pages:${id}`, async () => {
    const suffix = titleId ? `&titleId=${encodeURIComponent(titleId)}` : '';
    const payload = await api(`/api/titles/chapters/?chapter=${encodeURIComponent(id)}${suffix}`, { signal });
    const content = payload?.content || payload;
    const pages = content?.pages || content?.chapter?.pages || [];
    return {
      baseUrl: String(content?.server || content?.base_url || ''),
      pages: pages.map((page, index) => ({
        index,
        url: page?.link && /^https?:\/\//i.test(page.link) ? page.link : '',
        fallback: page?.link && /^https?:\/\//i.test(page.link) ? page.link : '',
        width: Number(page?.width) || 0,
        height: Number(page?.height) || 0,
      })).filter(page => page.url),
    };
  });
}

/** Fallback URL used when a page fails to load (same URL, so the reader retries). */
export function pageFallbackUrl(page) {
  return page?.url || '';
}

