// Profile personalisation — nickname, avatar, background, and the small extras.
//
// Everything here is pure so it can be tested without a DOM: the WebView only
// has to store the result in localStorage and paint it.
//
// Users asked for three things on the profile screen: a name, a *live* avatar
// (animated), and a picture on the background. Two consequences shape the code:
//   • an avatar is kept as a data URL, so an animated GIF/WebP keeps animating
//     instead of being frozen by a canvas round-trip;
//   • anything user-supplied is size-limited before it reaches localStorage,
//     which throws a quota error (and locks the whole app) at ~5 MB.

export const MAX_NICKNAME = 24;
export const MAX_AVATAR_BYTES = 1.6 * 1024 * 1024;
export const MAX_BACKGROUND_BYTES = 3 * 1024 * 1024;

/** Trimmed, single-line nickname. Falls back to '' so the UI can show «Профиль». */
export function sanitizeNickname(value) {
  const text = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.slice(0, MAX_NICKNAME);
}

/** One or two letters for the default avatar ("Гоша Кот" → "ГК", "Nagi" → "N"). */
export function profileInitials(nickname) {
  const words = sanitizeNickname(nickname).split(' ').filter(Boolean);
  if (!words.length) return 'AS';
  if (words.length === 1) return words[0].slice(0, 1).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/**
 * What kind of avatar data the profile holds.
 * @returns {'animated'|'image'|'initials'}
 */
export function avatarKind(dataUrl, declaredType = '') {
  const value = String(dataUrl || '');
  const type = String(declaredType || '').toLowerCase();
  if (!value) return 'initials';
  if (/^data:image\/gif[;,]/i.test(value) || type === 'image/gif') return 'animated';
  // Animated WebP is common for "живые" аватарки and the WebView plays it.
  if (/^data:image\/webp[;,]/i.test(value) || type === 'image/webp') return 'animated';
  if (/^data:image\//i.test(value)) return 'image';
  return 'initials';
}

/**
 * Checks a user-picked file before it is read into localStorage.
 * @returns {{ok:boolean, reason:string}}
 */
export function checkImageFile({ type = '', size = 0 } = {}, { kind = 'avatar' } = {}) {
  const limit = kind === 'background' ? MAX_BACKGROUND_BYTES : MAX_AVATAR_BYTES;
  if (!/^image\//i.test(String(type))) {
    return { ok: false, reason: 'Это не картинка. Подойдёт PNG, JPEG, GIF или WebP.' };
  }
  if (!Number(size)) return { ok: false, reason: 'Файл пустой — выберите другую картинку.' };
  if (Number(size) > limit) {
    const mb = (limit / (1024 * 1024)).toFixed(1).replace('.', ',');
    return { ok: false, reason: `Файл больше ${mb} МБ. Сожмите картинку и попробуйте снова.` };
  }
  return { ok: true, reason: '' };
}

/** Only https and data URLs may become a CSS background. */
export function safeBackgroundUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (/^data:image\//i.test(text)) return text;
  try {
    const url = new URL(text);
    return url.protocol === 'https:' ? url.href : '';
  } catch { return ''; }
}

/** CSS for the app background, '' when the user has not set one. */
export function backgroundStyle(url, { dim = 62 } = {}) {
  const safe = safeBackgroundUrl(url);
  if (!safe) return '';
  const darkness = Math.min(95, Math.max(0, Number(dim) || 0));
  const escaped = safe.replace(/["'\\]/g, encodeURIComponent);
  return `background-image:linear-gradient(rgba(5,7,12,${(darkness / 100).toFixed(2)}),rgba(5,7,12,${(darkness / 100).toFixed(2)})),url("${escaped}");background-size:cover;background-position:center;background-attachment:fixed`;
}

export const ACCENTS = [
  { id: 'blue', label: 'Синий', color: '#2563eb', soft: '#3b82f6' },
  { id: 'violet', label: 'Фиолетовый', color: '#7c3aed', soft: '#a855f7' },
  { id: 'crimson', label: 'Алый', color: '#e11d48', soft: '#fb7185' },
  { id: 'emerald', label: 'Изумруд', color: '#059669', soft: '#34d399' },
  { id: 'amber', label: 'Янтарь', color: '#d97706', soft: '#fbbf24' },
];

/** Accent palette by id, always returns a usable pair. */
export function accentById(id) {
  return ACCENTS.find(accent => accent.id === id) || ACCENTS[0];
}

/**
 * Statistics for the profile card: what has actually been watched.
 * `progress` entries carry `episode` and `lastPosition`/`duration`.
 */
export function watchStats(progress = [], saved = []) {
  const list = (Array.isArray(progress) ? progress : []).filter(entry => entry && entry.id);
  const episodes = list.reduce((sum, entry) => sum + (Number(entry?.episode) || 0), 0);
  const seconds = list.reduce((sum, entry) => sum + (Number(entry?.lastPosition) || 0), 0);
  return {
    titles: list.length,
    episodes,
    minutes: Math.round(seconds / 60),
    saved: Array.isArray(saved) ? saved.length : 0,
  };
}

/** "2 ч 40 мин", or "—" for zero, so the card never says "0 мин". */
export function formatMinutes(minutes) {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  if (!total) return '—';
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (!hours) return `${rest} мин`;
  return rest ? `${hours} ч ${rest} мин` : `${hours} ч`;
}

/**
 * Achievements — the "something interesting" on the profile.
 * Deliberately cheap to earn: an empty profile should still show progress.
 */
export function achievements(stats = {}, profile = {}) {
  const safe = {
    titles: Number(stats.titles) || 0,
    episodes: Number(stats.episodes) || 0,
    saved: Number(stats.saved) || 0,
    minutes: Number(stats.minutes) || 0,
  };
  return [
    { id: 'first', title: 'Первый шаг', note: 'Открыть первую серию', unlocked: safe.titles >= 1 },
    { id: 'ten', title: 'Запой', note: '10 серий', unlocked: safe.episodes >= 10 },
    { id: 'fifty', title: 'Марафонец', note: '50 серий', unlocked: safe.episodes >= 50 },
    { id: 'shelf', title: 'Коллекционер', note: '5 тайтлов в списке', unlocked: safe.saved >= 5 },
    { id: 'named', title: 'С лицом', note: 'Ник и аватар', unlocked: Boolean(profile.nickname) && Boolean(profile.avatar) },
    { id: 'styled', title: 'Дизайнер', note: 'Свой фон', unlocked: Boolean(profile.background) },
  ];
}

/**
 * A title to watch tonight: deterministic for one day, and never the same
 * title the user opened yesterday if there is a choice.
 */
export function dailyPick(items = [], date = new Date()) {
  const list = (Array.isArray(items) ? items : []).filter(item => item && item.id);
  if (!list.length) return null;
  const day = Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);
  return list[day % list.length];
}
