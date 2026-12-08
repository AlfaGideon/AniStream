// AniLibria: Russian-dubbed anime with direct HLS links.
//
// Unlike the metadata catalogues, AniLibria actually hosts video, and its API
// returns .m3u8 URLs per episode. Those play *inside* the app through hls.js,
// so the user never leaves to an external site. The API is reachable from
// Russia (unlike AniList), which also makes it a resilient catalog source.

import { requestJson, firstWorking } from './http.js';

const API_BASES = [
  'https://api.anilibria.tv/v3',
  'https://api.anilibria.top/api/v1',
];
const PAGE_SIZE = 18;
const CACHE_TTL = 5 * 60 * 1000;
const cache = new Map();

const clean = value => String(value || '')
  .replace(/<[^>]*>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&#039;/g, "'").replace(/&quot;/g, '"')
  .replace(/\s+/g, ' ').trim();

function cached(key, run) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = run();
  // Never cache an empty catalogue page: it usually means a transient
  // failure or a CORS block, and caching it would keep the UI empty.
  cache.set(key, { value, expires: Date.now() + CACHE_TTL });
  return value;
}

async function cachedNonEmpty(key, run) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = await run();
  if (value && (Array.isArray(value.items) ? value.items.length : true)) {
    cache.set(key, { value, expires: Date.now() + CACHE_TTL });
  }
  return value;
}

/** Pick the best available HLS quality and return an absolute URL. */
export function pickHls(episode, host = 'cache.libria.fun') {
  const hls = episode?.hls || {};
  const path = hls.fhd || hls.hd || hls.sd || '';
  if (!path) return '';
  if (/^https?:\/\//i.test(path)) return path;
  const base = String(host || 'cache.libria.fun').replace(/^https?:\/\//, '').replace(/\/$/, '');
  return `https://${base}${path.startsWith('/') ? '' : '/'}${path}`;
}

export function pickQuality(episode) {
  const hls = episode?.hls || {};
  if (hls.fhd) return '1080p';
  if (hls.hd) return '720p';
  if (hls.sd) return '480p';
  return '';
}

/** Ranks AniLibria search results against the requested title. */
export function rankMatches(matches, title) {
  const needle = String(title || '').trim().toLowerCase();
  if (!needle) return matches;
  const score = item => {
    const ru = String(item.russianTitle || '').toLowerCase();
    const en = String(item.alt || '').toLowerCase();
    if (ru === needle || en === needle) return 0;
    if (ru.startsWith(needle) || en.startsWith(needle)) return 1;
    if (ru.includes(needle) || en.includes(needle)) return 2;
    return 3;
  };
  return [...matches].sort((a, b) => score(a) - score(b));
}

/** Normalize one AniLibria title into the app's catalogue item shape. */
export function mapAnilibriaTitle(title) {
  if (!title || !title.id) return null;
  const names = title.names || {};
  const russian = clean(names.ru) || clean(title.name?.main) || '';
  const english = clean(names.en) || clean(names.original) || russian;
  const name = russian || english || 'Без названия';
  const episodes = Array.isArray(title.episodes) ? title.episodes : [];
  const poster = title.posters?.original?.url || title.posters?.medium?.url || '';
  const members = Array.isArray(title.members) ? title.members : [];
  const voice = members
    .filter(member => member?.role?.value === 'voicing' || /озвуч/i.test(member?.role?.description || ''))
    .map(member => member?.nickname?.nickname)
    .filter(Boolean)
    .slice(0, 3);
  const genres = (Array.isArray(title.genres) ? title.genres : []).map(genre => clean(genre?.name || genre)).filter(Boolean);
  const totalEpisodes = Number(title.type?.episodes) || episodes.length || 0;
  return {
    id: `anilibria-${title.id}`,
    anilibriaId: Number(title.id),
    anilistId: null,
    malId: Number(title.remote_ids?.myanimelist_id) || null,
    title: name,
    alt: english,
    russianTitle: russian,
    type: 'Аниме',
    mediaType: 'ANIME',
    format: 'TV',
    year: String(title.year || '—'),
    rating: title.age_rating?.label ? String(title.age_rating.label).replace('RARS', '') : '—',
    episodes: totalEpisodes ? `${totalEpisodes} серий` : `${episodes.length} серий`,
    totalEpisodes,
    genres,
    label: 'АНИМЕ · ANILIBRIA',
    cover: poster,
    banner: '',
    description: clean(title.description).slice(0, 900) || 'Описание пока не добавлено.',
    url: `https://anilibria.tv/release/${title.alias || title.id}.html`,
    source: 'AniLibria',
    sources: ['AniLibria'],
    isAdult: false,
    trailer: null,
    relations: [],
    popularity: Number(title.statistics?.rating?.average) || Number(title.fresh_at ? 1 : 0),
    titleKey: name.toLowerCase(),
    // in-app playback data
    playable: episodes.length > 0,
    episodeList: episodes.map((episode, index) => ({
      number: Number(episode.episode) || index + 1,
      title: clean(episode.name) || '',
      hls: '',
      episodeId: String(episode.id || ''),
      preview: episode.preview?.src ? String(episode.preview.src) : '',
    })),
    voice,
    externalPlayer: title.player?.alternative_player || '',
    ageRating: Number(title.age_rating?.value) || 0,
  };
}

async function call(path, params = {}, { signal } = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    query.set(key, String(value));
  }
  const suffix = query.toString() ? `?${query}` : '';
  try {
    const payload = await firstWorking(API_BASES, base => requestJson(`${base}${path}${suffix}`, { signal }));
    return payload;
  } catch (error) {
    throw new Error(`AniLibria недоступна: ${error.message}`);
  }
}

/** Popular / recently updated titles. */
export async function fetchAnilibriaCatalog({ page = 1, search = '', signal } = {}) {
  const limit = PAGE_SIZE;
  const key = `catalog:${page}:${search.trim().toLowerCase()}`;
  return cachedNonEmpty(key, async () => {
    const payload = search.trim()
      ? await call('/title/search', { search: search.trim(), limit, page }, { signal })
      : await call('/title/updates', { limit, page }, { signal });
    const list = Array.isArray(payload) ? payload : (payload?.list || payload?.data || []);
    return {
      items: list.map(mapAnilibriaTitle).filter(Boolean),
      hasNext: Array.isArray(payload?.pagination)
        // AniLibria returns pagination as an array of {total_page} entries.
        ? payload.pagination.some(part => Number(part?.total_page) > page)
        : Boolean(payload?.total_page > page) || list.length >= limit,
    };
  });
}

/** Full title with episodes (the search feed omits HLS links). */
export async function fetchAnilibriaTitle(id, { signal } = {}) {
  const key = `title:${id}`;
  return cachedNonEmpty(key, async () => {
    const payload = await call('/title', { id }, { signal });
    const item = mapAnilibriaTitle(payload);
    if (!item) throw new Error('Тайтл AniLibria не найден');
    const host = payload?.player?.host || 'cache.libria.fun';
    item.episodeList = (payload.episodes || []).map((episode, index) => ({
      number: Number(episode.episode) || index + 1,
      title: clean(episode.name) || `Серия ${episode.episode || index + 1}`,
      hls: pickHls(episode, host),
      quality: pickQuality(episode),
      episodeId: String(episode.id || ''),
      preview: episode.preview?.src ? String(episode.preview.src) : '',
    }));
    item.playable = item.episodeList.some(episode => episode.hls);
    item.externalPlayer = payload?.player?.alternative_player || item.externalPlayer;
    return item;
  });
}

/** Search AniLibria by a title (used to find an in-app source for a catalog card). */
export async function findAnilibriaMatches(title, { signal } = {}) {
  const query = String(title || '').trim();
  if (!query) return [];
  try {
    const { items, hasNext } = await fetchAnilibriaCatalog({ search: query, signal });
    if (items.length) return items;
    // Nothing on page 1: the query may still exist further down or be spelled
    // differently, so try a second page before giving up.
    if (hasNext) {
      const second = await fetchAnilibriaCatalog({ search: query, page: 2, signal });
      if (second.items.length) return second.items;
    }
  } catch { /* fall through to an empty result */ }
  return [];
}

export function clearAnilibriaCache() { cache.clear(); }
