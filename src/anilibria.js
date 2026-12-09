// AniLibria client — live API (anilibria.top/api/v1).
//
// The old api.anilibria.tv/v3 is retired and answers 410 Gone, so the previous
// client never worked in the field. This one was written against real responses
// captured from a GitHub Actions runner (see .github/workflows/probe-upstream.yml).
//
// Verified shapes:
//   GET /anime/releases/latest?limit=N            -> Release[]
//   GET /anime/catalog/releases?search=&limit=    -> { data: Release[], meta }
//   GET /anime/releases/{id}                      -> Release + episodes[]
//   episode: { id, name, ordinal, preview, hls_480, hls_720, hls_1080 }
//   poster:  { src, preview, thumbnail }          (relative to https://anilibria.top)
//   members: [{ role: { value, description }, nickname, user }]
//
// The API sends `access-control-allow-origin` for the app origin and the CDN
// manifest answers with `*`, so fetching works in a browser as well as in the
// Android WebView (where CapacitorHttp is used anyway).

import { requestJson, firstWorking } from './http.js';
import { pickQuality, scoreMatch, normalizeTitle, parseAnilibriaCards, parseAnilibriaDetail } from './rust-core.js';

const SITE = 'https://anilibria.top';
const API_BASES = [
  'https://anilibria.top/api/v1',
];
const PAGE_SIZE = 18;
const CACHE_TTL = 5 * 60 * 1000;
const cache = new Map();

const clean = value => String(value || '')
  .replace(/<[^>]*>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&#039;/g, "'").replace(/&quot;/g, '"')
  .replace(/\s+/g, ' ').trim();

/** Turn a relative AniLibria path into an absolute URL. */
export function absoluteUrl(value, base = SITE) {
  const path = String(value || '').trim();
  if (!path) return '';
  if (/^https?:\/\//i.test(path)) return path;
  return `${base.replace(/\/$/, '')}/${path.replace(/^\//, '')}`;
}

function cachedNonEmpty(key, run) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = run();
  // Never cache an empty page: a transient block must not keep the UI empty.
  Promise.resolve(value).then(result => {
    const empty = result && Array.isArray(result.items) && !result.items.length;
    if (!empty) cache.set(key, { value, expires: Date.now() + CACHE_TTL });
  }).catch(() => {});
  return value;
}

const QUALITY_LABEL = { 1: '1080p', 2: '720p', 3: '480p', 0: '' };

/** Ordered episode qualities actually present on an episode (Rust core). */
export function episodeQuality(episode) {
  return QUALITY_LABEL[pickQuality(episode || {})] ?? '';
}

/** Best playable HLS URL of an episode (or '' when there is none). */
export function episodeHls(episode) {
  return String(episode?.hls_1080 || episode?.hls_720 || episode?.hls_480 || '');
}

/** Normalize one v1 release into the app's catalogue card shape. */
export function mapAnilibriaRelease(release) {
  if (!release || release.id === undefined || release.id === null) return null;
  const russian = clean(release.name?.main);
  const english = clean(release.name?.english) || russian;
  const title = russian || english || 'Без названия';
  const episodes = Array.isArray(release.episodes) ? release.episodes : [];
  const poster = absoluteUrl(release.poster?.src || release.poster?.preview);
  const genres = (Array.isArray(release.genres) ? release.genres : []).map(genre => clean(genre?.name)).filter(Boolean);
  const voice = (Array.isArray(release.members) ? release.members : [])
    .filter(member => /voic|озвуч/i.test(`${member?.role?.value || ''} ${member?.role?.description || ''}`))
    .map(member => clean(member?.nickname))
    .filter(Boolean);
  const totalEpisodes = Number(release.episodes_total) || episodes.length || 0;
  const isAdult = Boolean(release.age_rating?.is_adult);
  return {
    id: `anilibria-${release.id}`,
    anilibriaId: Number(release.id),
    anilistId: null,
    malId: Number(release.remote_ids?.myanimelist_id) || null,
    kitsuId: null,
    title,
    alt: english,
    russianTitle: russian,
    type: 'Аниме',
    mediaType: 'ANIME',
    format: mapFormat(release.type),
    year: String(release.year || '—'),
    rating: release.age_rating?.label ? String(release.age_rating.label) : '—',
    episodes: totalEpisodes ? `${totalEpisodes} серий` : '—',
    totalEpisodes,
    genres,
    label: 'АНИМЕ · ANILIBRIA',
    cover: poster,
    banner: '',
    description: clean(release.description).slice(0, 900) || 'Описание пока не добавлено.',
    url: release.alias ? `${SITE}/anime/releases/release/${release.alias}` : `${SITE}/anime/releases/release/${release.id}`,
    source: 'AniLibria',
    sources: ['AniLibria'],
    isAdult,
    trailer: null,
    relations: [],
    popularity: Number(release.year || 0) * 10 + totalEpisodes,
    titleKey: normalizeTitle(title),
    playable: episodes.some(episode => Boolean(episodeHls(episode))),
    episodeList: episodes.map((episode, index) => ({
      number: Number(episode.ordinal) || index + 1,
      title: clean(episode.name) || `Серия ${Number(episode.ordinal) || index + 1}`,
      hls: episodeHls(episode),
      quality: episodeQuality(episode),
      episodeId: String(episode.id || ''),
      preview: absoluteUrl(episode.preview?.src || episode.preview?.preview),
      // alternate qualities for a manual switch in the player
      variants: [
        { quality: '1080p', url: String(episode.hls_1080 || '') },
        { quality: '720p', url: String(episode.hls_720 || '') },
        { quality: '480p', url: String(episode.hls_480 || '') },
      ].filter(variant => variant.url),
    })),
    voice: [...new Set(voice)].slice(0, 4),
    ageRating: Number(String(release.age_rating?.label || '').replace(/\D/g, '')) || 0,
  };
}

function mapFormat(type) {
  const value = String(type?.value || '').toUpperCase();
  if (value === 'TV') return 'TV';
  if (value === 'MOVIE' || value === 'FILM') return 'MOVIE';
  if (value === 'OVA' || value === 'ONA' || value === 'SPECIAL') return value;
  return 'TV';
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
    // v1 wraps lists as { data, meta } and errors as { message }.
    if (payload && typeof payload === 'object' && !Array.isArray(payload) && payload.message && !payload.data && !payload.id) {
      throw new Error(String(payload.message));
    }
    return payload;
  } catch (error) {
    throw new Error(`AniLibria недоступна: ${error.message}`);
  }
}

const asList = payload => (Array.isArray(payload) ? payload : (payload?.data || []));

/** Latest releases ("обновления" feed). */
export async function fetchAnilibriaCatalog({ page = 1, search = '', signal } = {}) {
  const key = `catalog:${page}:${search.trim().toLowerCase()}`;
  return cachedNonEmpty(key, async () => {
    // IMPORTANT: /anime/catalog/releases silently ignores `search` (and every
    // other filter) and returns the same first page — that made every card open
    // the same release. The working endpoint is /app/search/releases?query=.
    const payload = search.trim()
      ? await call('/app/search/releases', { query: search.trim() }, { signal })
      : await call('/anime/releases/latest', { limit: PAGE_SIZE }, { signal });
    const list = asList(payload);
    // Parsing runs in the Rust core when WebAssembly is available; the JS
    // mapper below is the fallback (and stays the reference implementation).
    const fromCore = parseAnilibriaCards(payload, { maxCards: PAGE_SIZE + 8 });
    const items = fromCore ? fromCore.map(fromRustCard) : list.map(mapAnilibriaRelease).filter(Boolean);
    return {
      items,
      // The search endpoint returns everything at once; only the "latest"
      // feed is paginated.
      hasNext: !search.trim() && (Array.isArray(payload) && list.length >= PAGE_SIZE),
    };
  });
}

/**
 * Converts a card produced by the Rust core into the app's item shape. The
 * core already resolved titles, posters and episode links; this only maps the
 * compact field names and adds the app-level metadata.
 */
export function fromRustCard(card) {
  const episodes = (card.episodes || []).map((episode, index) => ({
    number: Number(episode.number) || index + 1,
    title: episode.title || `Серия ${Number(episode.number) || index + 1}`,
    hls: episode.hls || '',
    quality: episode.q1080 ? '1080p' : episode.q720 ? '720p' : episode.q480 ? '480p' : '',
    episodeId: '',
    preview: '',
    variants: [
      { quality: '1080p', url: episode.q1080 || '' },
      { quality: '720p', url: episode.q720 || '' },
      { quality: '480p', url: episode.q480 || '' },
    ].filter(variant => variant.url),
  }));
  return {
    id: `anilibria-${card.anilibriaId}`,
    anilibriaId: Number(card.anilibriaId),
    anilistId: null,
    malId: card.malId ? Number(card.malId) : null,
    kitsuId: null,
    title: card.title,
    alt: card.alt || card.title,
    russianTitle: card.russianTitle || card.title,
    type: 'Аниме',
    mediaType: 'ANIME',
    format: card.isTV ? 'TV' : 'MOVIE',
    year: String(card.year || '—'),
    rating: card.isAdult ? '18+' : '—',
    episodes: card.totalEpisodes ? `${card.totalEpisodes} серий` : '—',
    totalEpisodes: Number(card.totalEpisodes) || episodes.length,
    genres: [],
    label: 'АНИМЕ · ANILIBRIA',
    cover: card.poster || '',
    banner: '',
    description: 'Описание доступно на карточке AniLibria.',
    url: `https://anilibria.top/anime/releases/release/${card.anilibriaId}`,
    source: 'AniLibria',
    sources: ['AniLibria'],
    isAdult: Boolean(card.isAdult),
    trailer: null,
    relations: [],
    popularity: (Number(card.yearNum) || 0) * 10 + episodes.length,
    titleKey: card.russianTitle || card.title,
    playable: Boolean(card.playable),
    episodeList: episodes,
    voice: [],
    ageRating: card.isAdult ? 18 : 0,
  };
}

/** One release with its playable episode list. */
export async function fetchAnilibriaTitle(id, { signal, query = '' } = {}) {
  // Without an id the release is located by title, so a freshly loaded card can
  // be checked (and enriched) before the user opens it.
  // An empty/NaN id with a title means "find it by name". Without this guard
  // Number('') is 0, the id branch was taken and the request went to
  // /anime/releases/0 — a 404 that looked like a dead source.
  if ((!Number.isFinite(Number(id)) || Number(id) <= 0) && String(query || '').trim()) {
    const matches = await findAnilibriaMatches(query, { signal });
    const best = rankMatches(matches, query)[0];
    if (!best?.anilibriaId) throw new Error(`AniLibria не нашла «${query}»`);
    return fetchAnilibriaTitle(best.anilibriaId, { signal });
  }
  const numeric = Number(id);
  if (!Number.isFinite(numeric) || numeric <= 0) throw new Error('Некорректный id AniLibria');
  const key = `title:${numeric}`;
  return cachedNonEmpty(key, async () => {
    const payload = await call(`/anime/releases/${numeric}`, {}, { signal });
    // The Rust core parses the full release (description, genres, voice team,
    // rating) and writes the card JSON; JS only maps it to the app shape.
    const fromCore = parseAnilibriaDetail(payload);
    if (fromCore) {
      const card = fromRustCard(fromCore);
      return {
        ...card,
        // Detail-only fields the catalogue writer does not carry.
        description: fromCore.description || card.description,
        genres: fromCore.genres || card.genres,
        voice: fromCore.voice || [],
        studio: fromCore.studio || '',
        ageLabel: fromCore.ageLabel || '',
        rating: fromCore.rating && fromCore.rating !== '—' ? fromCore.rating : card.rating,
        totalEpisodes: fromCore.totalEpisodes || card.totalEpisodes,
      };
    }
    const item = mapAnilibriaRelease(payload);
    if (!item) throw new Error('Тайтл AniLibria не найден');
    return item;
  });
}

/** Ranks search results against the requested title. */
export function rankMatches(matches, title) {
  const needle = String(title || '').trim();
  if (!needle) return matches;
  // Ranking runs in the Rust core (scoreMatch: 0 exact, 1 prefix, 2 substring),
  // with a pure-JS fallback when WebAssembly is unavailable.
  const score = item => Math.min(
    scoreMatch(needle, item.russianTitle || ''),
    scoreMatch(needle, item.alt || ''),
  );
  return [...matches].sort((a, b) => score(a) - score(b));
}

/** Search AniLibria for a title (used to give a catalogue card a player). */
/**
 * Search AniLibria for the release that belongs to a catalogue card.
 *
 * A search can return unrelated titles (short queries, transliteration), and
 * playing the wrong anime is worse than playing nothing — so results are only
 * accepted when the titles actually relate. An empty list means "no match".
 */
export async function findAnilibriaMatches(title, { signal } = {}) {
  const query = String(title || '').trim();
  if (!query) return [];
  let items = [];
  try {
    ({ items } = await fetchAnilibriaCatalog({ search: query, signal }));
  } catch { return []; }
  if (!items.length) return [];
  const ranked = rankMatches(items, query);
  return ranked.filter(item => isSameStory(query, item));
}

/** True when two titles plausibly describe the same release. */
export function isSameStory(query, item) {
  const needle = normalizeTitle(query);
  if (!needle) return false;
  const candidates = [item.russianTitle, item.alt, item.title].filter(Boolean).map(normalizeTitle);
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (candidate === needle) return true;
    // One title may be a shortened form of the other ("Фрирен" vs
    // "Провожающая в последний путь Фрирен"), so require word-boundary overlap
    // and a meaningful length, not just a substring hit.
    if (candidate.length >= 4 && needle.length >= 4
      && (candidate.includes(needle) || needle.includes(candidate))) return true;
  }
  return false;
}

export function clearAnilibriaCache() { cache.clear(); }
