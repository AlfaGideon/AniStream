// Watch/read progress bookkeeping. Pure helpers plus a tiny storage adapter,
// so the "continue watching" row works in the browser, the PWA and the APK.

const MAX_ENTRIES = 60;

export function normalizeProgress(item) {
  if (!item || !item.id) return null;
  return {
    id: String(item.id),
    title: String(item.title || ''),
    russianTitle: String(item.russianTitle || ''),
    cover: String(item.cover || ''),
    mediaType: String(item.mediaType || 'ANIME'),
    playedAt: Number(item.playedAt) || Date.now(),
    lastPosition: Math.max(0, Number(item.lastPosition) || 0),
    duration: Math.max(0, Number(item.duration) || 0),
    episode: Math.max(0, Number(item.episode) || 0),
    totalEpisodes: Math.max(0, Number(item.totalEpisodes) || 0),
  };
}

/** Percent of the item watched, 0 when duration is unknown. */
export function progressPercent(entry) {
  const duration = Number(entry?.duration) || 0;
  const position = Number(entry?.lastPosition) || 0;
  if (!duration || !position) return 0;
  return Math.min(100, Math.round((position / duration) * 100));
}

/**
 * Upsert one entry and return the newest-first list, capped to MAX_ENTRIES.
 * Entries watched to the end keep their place (re-watching is still useful).
 */
export function upsertProgress(list = [], incoming) {
  const entry = normalizeProgress(incoming);
  if (!entry) return Array.isArray(list) ? [...list] : [];
  const others = (Array.isArray(list) ? list : [])
    .filter(item => item && item.id !== entry.id)
    .map(normalizeProgress)
    .filter(Boolean);
  return [entry, ...others]
    .sort((a, b) => b.playedAt - a.playedAt)
    .slice(0, MAX_ENTRIES);
}

export function removeProgress(list = [], id) {
  return (Array.isArray(list) ? list : []).filter(item => item && String(item.id) !== String(id));
}

/** Human label for the resume row, e.g. "Серия 7 · 42%". */
export function resumeLabel(entry) {
  if (!entry) return '';
  const parts = [];
  if (entry.episode) parts.push(`Серия ${entry.episode}`);
  else if (entry.mediaType === 'MANGA') parts.push('Чтение');
  const percent = progressPercent(entry);
  if (percent) parts.push(`${percent}%`);
  else if (entry.lastPosition) parts.push('продолжить');
  else parts.push('открыть');
  return parts.join(' · ');
}

export function readProgress(storage, key = 'anistream-progress-v1') {
  try {
    const parsed = JSON.parse(storage?.getItem(key) || '[]');
    return (Array.isArray(parsed) ? parsed : []).map(normalizeProgress).filter(Boolean);
  } catch { return []; }
}

export function writeProgress(storage, list, key = 'anistream-progress-v1') {
  try { storage?.setItem(key, JSON.stringify((Array.isArray(list) ? list : []).slice(0, MAX_ENTRIES))); }
  catch { /* storage is optional */ }
}
