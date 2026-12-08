// Shikimori is the de-facto source of Russian anime titles.
// Its public API allows CORS reads without a token, so it can be called
// straight from the client. We only use it as a *title translation* layer:
// metadata still comes from AniList/Jikan/Kitsu.

const SHIKIMORI_URL = 'https://shikimori.one/api';
const CACHE_TTL = 6 * 60 * 60 * 1000;
const CACHE_LIMIT = 300;
const cache = new Map();

const clean = value => String(value || '').replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();

function readCache(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expires < Date.now()) { cache.delete(key); return null; }
  return entry.value;
}
function writeCache(key, value) {
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
  cache.set(key, { value, expires: Date.now() + CACHE_TTL });
  return value;
}

/** Pick a usable Russian title out of a Shikimori anime object. */
export function russianTitle(anime) {
  const candidates = [anime?.russian, anime?.license_name_ru, anime?.name];
  for (const candidate of candidates) {
    const title = clean(candidate);
    if (title && /[а-яё]/i.test(title)) return title;
  }
  return '';
}

export function titlesFromShikimori(list = []) {
  const map = new Map();
  for (const anime of list) {
    const title = russianTitle(anime);
    if (!title) continue;
    const ids = [anime?.id, anime?.anime?.id].filter(Boolean).map(String);
    for (const id of ids) map.set(id, title);
    if (anime?.name) map.set(`name:${clean(anime.name).toLowerCase()}`, title);
  }
  return map;
}

/**
 * Look up Russian titles for the given AniList items.
 * Never throws: any failure simply means "no translations available".
 * @returns {Promise<Map<string,string>>} key is the AniList id as a string
 */
export async function fetchRussianTitles(items = [], { signal } = {}) {
  const anilistIds = [...new Set(items.map(item => item?.anilistId).filter(Boolean).map(String))];
  if (!anilistIds.length) return new Map();

  const cached = new Map();
  const missing = [];
  for (const id of anilistIds) {
    const hit = readCache(`id:${id}`);
    if (hit === null) missing.push(id);
    else if (hit) cached.set(id, hit);
  }
  if (!missing.length) return cached;

  try {
    const params = new URLSearchParams({ ids: missing.slice(0, 50).join(','), limit: '50' });
    const response = await fetch(`${SHIKIMORI_URL}/animes?${params}`, {
      signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return cached;
    const list = await response.json();
    const resolved = titlesFromShikimori(Array.isArray(list) ? list : []);
    for (const id of missing) {
      const title = resolved.get(id);
      if (!title) { writeCache(`id:${id}`, ''); continue; }
      writeCache(`id:${id}`, title);
      cached.set(id, title);
    }
    return cached;
  } catch {
    return cached;
  }
}

/**
 * Text search used when the catalogue item has no AniList id
 * (Jikan/Kitsu cards). Returns the best matching Russian title or ''.
 */
export async function searchRussianTitle(title, { signal } = {}) {
  const query = clean(title);
  if (!query) return '';
  const key = `search:${query.toLowerCase()}`;
  const hit = readCache(key);
  if (hit !== null) return hit;
  try {
    const params = new URLSearchParams({ search: query, limit: '5' });
    const response = await fetch(`${SHIKIMORI_URL}/animes?${params}`, { signal, headers: { Accept: 'application/json' } });
    if (!response.ok) return '';
    const list = await response.json();
    const exact = (Array.isArray(list) ? list : []).map(russianTitle).filter(Boolean);
    return writeCache(key, exact[0] || '');
  } catch {
    return '';
  }
}

export function clearRussianTitleCache() { cache.clear(); }
