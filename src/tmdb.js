// Client for the TMDB snapshot that CI publishes to GitHub Pages.
//
// The snapshot is a set of plain JSON files (see scripts/build-tmdb-api.mjs),
// so the app never talks to api.themoviedb.org (which has no CORS) and never
// carries a TMDB key. When the snapshot is not available the app simply keeps
// working with AniList/Shikimori/RuTube data only.

const DEFAULT_BASE = 'https://alfagideon.github.io/AniStream/tmdb';
const CACHE_TTL = 30 * 60 * 1000;
const cache = new Map();

/** Base URL of the published snapshot; override with VITE_TMDB_API_BASE. */
export function apiBase() {
  const env = (import.meta && import.meta.env) || {};
  return String(env.VITE_TMDB_API_BASE || DEFAULT_BASE).replace(/\/$/, '');
}

const memory = key => {
  const hit = cache.get(key);
  if (!hit || hit.expires < Date.now()) { cache.delete(key); return null; }
  return hit.value;
};
const remember = (key, value) => {
  cache.set(key, { value, expires: Date.now() + CACHE_TTL });
  return value;
};

async function readJson(path, { signal, timeout = 6000 } = {}) {
  const key = `${apiBase()}${path}`;
  const hit = memory(key);
  if (hit) return hit;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const onAbort = () => controller.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  try {
    const response = await fetch(key, { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!response.ok) return null;
    return remember(key, await response.json());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

const asArray = value => (Array.isArray(value) ? value : []);

export function mapFeedItem(item) {
  if (!item || !item.tmdbId) return null;
  return {
    id: `tmdb-${item.tmdbId}`,
    tmdbId: Number(item.tmdbId),
    title: String(item.name || item.originalName || 'Без названия'),
    alt: String(item.originalName || ''),
    mediaType: 'ANIME',
    type: 'Аниме',
    format: 'TV',
    year: String(item.year || '—'),
    rating: item.rating ? String(item.rating) : '—',
    episodes: item.episodes ? `${item.episodes} серий` : 'ТВ',
    genres: [],
    cover: String(item.poster || ''),
    banner: '',
    description: 'Доступность просмотра по данным TMDB.',
    source: 'TMDB',
    sources: ['TMDB'],
    isAdult: false,
    popularity: 0,
    providerNames: asArray(item.providers).map(String),
    tmdbProviders: asArray(item.providers).map(String),
    titleKey: String(item.name || ''),
  };
}

/** Popular titles that are streamable in `region`, from the Pages snapshot. */
export async function fetchTmdbFeed(region = 'RU', { signal } = {}) {
  const payload = await readJson(`/${encodeURIComponent(region.toUpperCase())}.json`, { signal });
  if (!payload) return { items: [], generatedAt: '', region, available: false };
  return {
    items: asArray(payload.items).map(mapFeedItem).filter(Boolean),
    generatedAt: payload.generatedAt || '',
    region: payload.region || region,
    available: true,
  };
}

/** Deep links for one provider list entry, as published by JustWatch/TMDB. */
export function providerLinks(name, deepLink = '') {
  const query = encodeURIComponent(name);
  const known = {
    Netflix: `https://www.netflix.com/search?q=${query}`,
    'Amazon Prime Video': `https://www.primevideo.com/search/ref=atv_nb_sr?phrase=${query}`,
    'Prime Video': `https://www.primevideo.com/search/ref=atv_nb_sr?phrase=${query}`,
    'Disney Plus': `https://www.disneyplus.com/search?q=${query}`,
    'HBO Max': `https://www.max.com/search?q=${query}`,
    Max: `https://www.max.com/search?q=${query}`,
    Hulu: `https://www.hulu.com/search?q=${query}`,
    Crunchyroll: `https://www.crunchyroll.com/search?q=${query}`,
    Kinopoisk: `https://www.kinopoisk.ru/index.php?kp_query=${query}`,
    'Кинопоиск': `https://www.kinopoisk.ru/index.php?kp_query=${query}`,
    'Okko': `https://okko.tv/search/${query}`,
    ivi: `https://www.ivi.ru/search/?q=${query}`,
    Amediateka: `https://www.amediateka.ru/search?query=${query}`,
    Wink: `https://wink.ru/search?query=${query}`,
    Start: `https://start.ru/search?query=${query}`,
    'Apple TV+': `https://tv.apple.com/search?term=${query}`,
  };
  for (const candidate of [deepLink, known[name]]) {
    if (candidate && String(candidate).startsWith('https://')) return String(candidate);
  }
  return '';
}

/** Watch providers for one title, looked up by TMDB, MAL or AniList id. */
export async function fetchTmdbTitle({ tmdbId, malId, anilistId } = {}, { signal, region = 'RU' } = {}) {
  const candidates = [];
  if (tmdbId) candidates.push(`/id/${encodeURIComponent(tmdbId)}.json`);
  if (malId) candidates.push(`/mal/${encodeURIComponent(malId)}.json`);
  if (anilistId) candidates.push(`/anilist/${encodeURIComponent(anilistId)}.json`);
  for (const path of candidates) {
    const payload = await readJson(path, { signal });
    if (!payload) continue;
    const providers = payload.providers?.[String(region).toUpperCase()] || {};
    const flatten = bucket => asArray(bucket).map(provider => ({
      name: String(provider.name || ''),
      logo: String(provider.logo || ''),
      url: providerLinks(provider.name, providers.link),
    })).filter(link => link.name && link.url);
    const official = [
      ...flatten(providers.flatrate).map(link => ({ ...link, kind: 'подписка' })),
      ...flatten(providers.free).map(link => ({ ...link, kind: 'бесплатно' })),
      ...flatten(providers.ads).map(link => ({ ...link, kind: 'с рекламой' })),
    ];
    const dedupe = new Set();
    return {
      available: true,
      tmdbId: Number(payload.tmdbId) || null,
      name: String(payload.name || ''),
      year: String(payload.year || ''),
      rating: String(payload.rating || ''),
      episodes: Number(payload.episodes) || 0,
      overview: String(payload.overview || ''),
      region: String(region).toUpperCase(),
      link: providers.link || '',
      official: official.filter(link => (dedupe.has(link.name) ? false : (dedupe.add(link.name), true))),
      rent: flatten(providers.rent),
      buy: flatten(providers.buy),
    };
  }
  return { available: false, official: [], rent: [], buy: [] };
}

export function clearTmdbCache() { cache.clear(); }
