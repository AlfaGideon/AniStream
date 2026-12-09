// Builds the ordered "where to watch / read" plan for one catalogue item.
// Pure functions only, so the whole resolution logic stays unit-testable.

const httpsUrl = value => {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' ? url.href : '';
  } catch { return ''; }
};

const uniqueByUrl = links => {
  const seen = new Set();
  return links.filter(link => {
    if (!link?.url || seen.has(link.url)) return false;
    seen.add(link.url);
    return true;
  });
};

/** Search pages on legal platforms that do not need any API key. */
export function platformSearches(item, title = item?.title) {
  const query = String(title || '').trim();
  if (!query) return [];
  // No URLs here on purpose: every entry is searched inside the app (see
  // searchSource in catalog.js), because opening a third-party site from the
  // title page is exactly what the owner rejected.
  if (item?.mediaType === 'MANGA') return [
    { name: 'MangaDex', inApp: true },
    { name: 'Remanga', inApp: false },
    { name: 'MANGA Plus', inApp: false },
    { name: 'BOOK☆WALKER', inApp: false },
    { name: 'VIZ', inApp: false },
  ];
  return [
    { name: 'AniLibria', inApp: true },
    { name: 'RuTube', inApp: true },
    { name: 'VK Видео', inApp: true },
    { name: 'YouTube', inApp: true },
    { name: 'Crunchyroll', inApp: false },
    { name: 'Кинопоиск', inApp: false },
  ];
}

/**
 * @param {object} item catalogue item
 * @param {{providerLinks?: Array<{name:string,url:string,subs?:string[],dubs?:string[]}>}} options
 * @returns {{official:Array<{name:string,url:string,origin:string,subs:string[],dubs:string[]}>, episodes:Array<{title:string,site:string,url:string,thumbnail:string}>, search:Array<{name:string,url:string}>}}
 */
export function buildWatchPlan(item, { providerLinks = [] } = {}) {
  if (!item) return { official: [], episodes: [], search: [] };

  const fromAniList = (item.officialLinks || []).map(link => ({
    name: String(link.name || 'Официальный сервис'), url: httpsUrl(link.url), origin: 'AniList', subs: [], dubs: [],
  }));
  const fromKitsu = (providerLinks || []).map(link => ({
    name: String(link.name || 'Официальный сервис'), url: httpsUrl(link.url), origin: 'Kitsu',
    subs: Array.isArray(link.subs) ? link.subs : [], dubs: Array.isArray(link.dubs) ? link.dubs : [],
  }));

  // Kitsu numbers first: it reports subtitle/dub languages, AniList adds coverage.
  const official = uniqueByUrl([...fromKitsu, ...fromAniList].filter(link => link.url));

  const episodes = uniqueByUrl((item.streamingEpisodes || []).map(episode => ({
    title: String(episode.title || ''), site: String(episode.site || ''), url: httpsUrl(episode.url), thumbnail: httpsUrl(episode.thumbnail),
  })).filter(episode => episode.url));

  return { official, episodes, search: platformSearches(item) };
}

/** Formats the AniList airing date for the next-episode badge. */
export function nextEpisodeLabel(nextEpisode) {
  const episode = Number(nextEpisode?.episode);
  const airingAt = Number(nextEpisode?.airingAt);
  if (!episode || !airingAt) return '';
  const date = new Date(airingAt * 1000);
  if (Number.isNaN(date.getTime())) return '';
  const text = date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  return `Серия ${episode} — ${text}`;
}
