// Manga filters: genres, sub-genres, colour and format.
//
// The owner's ask: not a handful of genres, but the whole set the source knows,
// with sub-genres the way Remanga offers them, plus a colour variant ("только
// цветное" / "только чёрно-белое") and a format choice (манга / манхва / ранобэ).
//
// Nothing is hard-coded from memory: the genre list is read from the manga source itself
// `/manga/tag` endpoint (real ids, real names, grouped by the source itself), so
// the sheet offers exactly the categories that exist and the choice is applied
// server-side with `includedTags[]` + `tagMode=and` — not by sifting a few pages
// already in memory. Colour and shape have no dedicated field; they are matched
// on the tag names the API returns for each title.

/** Tag ids grouped by the source's own `group` attribute, localised for display. */
export const TAG_GROUP_LABELS = {
  genre: 'Жанры',
  theme: 'Поджанры и темы',
  format: 'Формат издания',
  content: 'Особенности',
};

const RU_TAG_NAMES = {
  Action: 'Экшен', Adventure: 'Приключения', Comedy: 'Комедия', Drama: 'Драма',
  Fantasy: 'Фэнтези', Mystery: 'Мистика', Romance: 'Романтика', 'Slice of Life': 'Повседневность',
  'Sci-Fi': 'Научная фантастика', Sports: 'Спорт', Supernatural: 'Сверхъестественное',
  Thriller: 'Триллер', Psychological: 'Психология', Mecha: 'Меха', Music: 'Музыка',
  Historical: 'Историческое', School: 'Школа', Magic: 'Магия', 'Girls\' Love': 'Юри',
  'Boys\' Love': 'Яой', Harem: 'Гарем', 'Reverse Harem': 'Реверс-гарем', Isekai: 'Исекай',
  'Martial Arts': 'Боевые искусства', Vampires: 'Вампиры', Demons: 'Демоны',
  'Time Travel': 'Путешествия во времени', Survival: 'Выживание', 'Post-Apocalyptic': 'Постапокалипсис',
  'Video Games': 'Видеоигры', Military: 'Военное', Horror: 'Ужасы', Gyaru: 'Гяру',
  'Cooking': 'Кулинария', 'Genderswap': 'Смена пола', 'Monsters': 'Монстры',
  'Traditional Games': 'Настольные игры', 'Delinquents': 'Хулиганы', 'Reincarnation': 'Реинкарнация',
  'Crossdressing': 'Кроссдрессинг', 'Office Workers': 'Офисные работники', 'Full Color': 'Полноцвет',
  'Fan Colored': 'Раскрашено фанатами', 'Longstrip': 'Вебтун (длинные полосы)', 'Oneshot': 'Ваншот',
  'Doujinshi': 'Додзинси', 'Anthology': 'Антология', 'Web Comic': 'Веб-комикс', 'Award Winning': 'С призами',
  'Official Colored': 'Официальный цвет', '4-Koma': 'Ёнкома', Novel: 'Ранобэ', 'Adapted to Anime': 'Есть аниме',
};

/** Display name for a source tag. */
export function tagLabel(name) {
  return RU_TAG_NAMES[name] || name;
}

/** Tag-name patterns that mark a full-colour release. */
export const COLOR_TAGS = ['full color', 'fan colored', 'official colored', 'colored', 'coloured', 'цветное'];
/** Tag-name patterns that mark a black-and-white release. */
export const MONO_TAGS = ['black and white', 'monochrome', 'чёрно-белое', 'черно-белое'];

const lower = value => String(value || '').toLowerCase();
const tagNames = item => [...(item.genres || []), ...(item.tags || [])].map(lower);

/** Colour choices offered in the sheet; `tagHint` maps to real MangaDex tags. */
export const COLOR_OPTIONS = [
  { value: '', label: 'Любой' },
  // "Full Color" / "Official Colored" / "Цветное" — the markers sources use.
  { value: 'color', label: 'Цветное', tagHint: /\b(full|fan|official)?[\s-]*colou?r(ed)?\b/i },
  { value: 'mono', label: 'Чёрно-белое' },
];

/** Format choices offered in the sheet. */
export const FORMAT_OPTIONS = [
  { value: '', label: 'Любой' },
  { value: 'manga', label: 'Манга' },
  { value: 'manhwa', label: 'Манхва / вебтун' },
  { value: 'novel', label: 'Ранобэ' },
];

/** True when the card's tags say it is a full-colour release. */
export function isColor(item) {
  const names = tagNames(item);
  const colored = COLOR_OPTIONS[1].tagHint;
  return names.some(name => colored.test(name) || COLOR_TAGS.some(tag => name.includes(tag)));
}

/** True when the card is a novel, a long-strip webtoon or a classic manga. */
export function matchesFormat(item, format) {
  if (!format) return true;
  const names = tagNames(item);
  const webtoon = names.some(name => name.includes('webtoon') || name.includes('longstrip') || name.includes('манхва'));
  if (format === 'novel') return item.type === 'Ранобэ' || item.format === 'NOVEL' || names.some(name => name.includes('novel'));
  if (format === 'manhwa') return webtoon || item.format === 'MANHWA';
  if (format === 'manga') return !webtoon && item.type !== 'Ранобэ' && item.format !== 'NOVEL';
  return true;
}

/** True when the card passes the colour choice. */
export function matchesColor(item, color) {
  if (!color) return true;
  const painted = isColor(item);
  return color === 'color' ? painted : !painted;
}

/** True when at least one manga-only filter is on. */
export function mangaFiltersActive(state) {
  return Boolean((state.mangaGenres || []).length || state.mangaColor || state.mangaFormat);
}

/** Human summary for the toolbar button, e.g. "Экшен · Цветное". */
export function mangaFilterSummary(state, tags = []) {
  const byId = new Map(tags.map(tag => [tag.id, tag.label]));
  const labels = (state.mangaGenres || []).map(id => byId.get(id)).filter(Boolean);
  const result = [...labels.slice(0, 2)];
  if (labels.length > 2) result.push(`+${labels.length - 2}`);
  if (state.mangaColor) result.push(COLOR_OPTIONS.find(option => option.value === state.mangaColor)?.label || '');
  if (state.mangaFormat) result.push(FORMAT_OPTIONS.find(option => option.value === state.mangaFormat)?.label || '');
  return result.filter(Boolean).join(' · ');
}

/**
 * Applies filters the source cannot express server-side to a page of cards.
 * Colour and shape are tag names, so they are checked on the returned items.
 */
export function applyLocalMangaFilters(items, state) {
  return items.filter(item => matchesColor(item, state.mangaColor) && matchesFormat(item, state.mangaFormat));
}

/** Server-side tag ids for the colour choice, when the source exposes them. */
export function colorTagIds(tags, color) {
  if (color !== 'color') return [];
  return tags.filter(tag => COLOR_OPTIONS[1].tagHint.test(tag.name)).map(tag => tag.id);
}
