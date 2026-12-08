// Local catalogue cache.
//
// The first screen used to wait for AniList + Jikan + Kitsu + AniLibria, which
// is 3–20 s on a RU mobile network. Cards are now written to localStorage after
// every successful load and rendered immediately on the next launch, while the
// fresh request runs in the background and replaces them when it answers.

const CACHE_KEY = 'anistream-catalog-cache-v1';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ITEMS = 240;

/** @param {Storage|null} storage */
export function readCatalogCache(storage = globalThis.localStorage, now = Date.now()) {
  if (!storage) return null;
  try {
    const raw = storage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items) || !parsed.items.length) return null;
    if (typeof parsed.savedAt !== 'number') return null;
    if (now - parsed.savedAt > CACHE_TTL_MS) return { ...parsed, stale: true };
    return { ...parsed, stale: false };
  } catch {
    return null;
  }
}

/** @param {Storage|null} storage */
export function writeCatalogCache(items, storage = globalThis.localStorage, now = Date.now()) {
  if (!storage) return null;
  try {
    // Only cards that render standalone are worth persisting; episode lists are
    // large, so keep just enough to paint the grid and play the first series.
    const slim = (Array.isArray(items) ? items : [])
      .filter(item => item && item.id && item.title)
      .slice(0, MAX_ITEMS)
      .map(item => ({
        ...item,
        episodeList: (item.episodeList || []).slice(0, 60),
        streamingEpisodes: [],
        relations: [],
      }));
    const payload = { savedAt: now, items: slim };
    storage.setItem(CACHE_KEY, JSON.stringify(payload));
    return payload;
  } catch {
    // Quota or private mode: the cache is an optimisation, never a requirement.
    return null;
  }
}

/** Human readable cache age for the settings screen. */
export function describeCatalogCache(storage = globalThis.localStorage, now = Date.now()) {
  const cache = readCatalogCache(storage, now);
  if (!cache) return '';
  const items = cache.items.length;
  const minutes = Math.round((now - cache.savedAt) / 60000);
  const age = minutes < 1 ? 'только что' : minutes < 60 ? `${minutes} мин назад` : `${Math.round(minutes / 60)} ч назад`;
  const playable = cache.items.filter(item => item.playable || (item.episodeList || []).length).length;
  return `${items} карточек · ${playable} с сериями · обновлён ${age}${cache.stale ? ' (устарел)' : ''}`;
}

/** @param {Storage|null} storage */
export function clearCatalogCache(storage = globalThis.localStorage) {
  try { storage?.removeItem(CACHE_KEY); } catch { /* storage is optional */ }
}
