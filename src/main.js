import './style.css';
import { searchCatalog, searchSource, findKitsuStreaming, SOURCE_DETAILS } from './catalog.js';
import { APP_VERSION, APP_BUILD, checkForUpdate, installUpdate } from './app-update.js';
import { youtubeEmbed, vkEmbed, rutubeEmbed, kodikEmbed, amediaEmbed } from './media-links.js';
import { buildWatchPlan, nextEpisodeLabel } from './watch-links.js';
import { fetchRussianTitles } from './localization.js';
import { withDeadline } from './http.js';
import { resolveCoverImage, nativeCovers, releaseCovers } from './cover-images.js';
import { sanitizeNickname, profileInitials, avatarKind, checkImageFile, backgroundStyle, accentById, ACCENTS, watchStats, formatMinutes, achievements, dailyPick } from './profile.js';
import { readProgress, writeProgress, upsertProgress, removeProgress, resumeLabel, progressPercent } from './progress.js';
import { fetchTmdbFeed, fetchTmdbTitle } from './tmdb.js';
import { fetchAnilibriaTitle, findAnilibriaMatches, rankMatches, isSameStory } from './anilibria.js';
import { findRutubeEpisodes } from './catalog.js';
import { offlineShelf } from './offline-shelf.js';
import { readCatalogCache, writeCatalogCache, describeCatalogCache, clearCatalogCache } from './catalog-cache.js';
import { searchManga, fetchMangaTitle, fetchChapterPages, pageFallbackUrl, fetchMangaTags, IMAGE_REFERER, MANGA_UA } from './remanga.js';
import { TAG_GROUP_LABELS, tagLabel, COLOR_OPTIONS, FORMAT_OPTIONS, mangaFiltersActive, mangaFilterSummary, applyLocalMangaFilters, colorTagIds } from './manga-filters.js';
import { resolvePageImage, releasePageImages } from './page-images.js';
import { choosePlaybackPath, mediaErrorMessage, mseSupported, manifestUrl, hlsConfig } from './player-strategy.js';
import { loadRustCore, filterCards } from './rust-core.js';
import { connectVk, disconnectVk, getVkAccessToken, refreshVkAccessToken, initializeVkAuth, isVkConnected } from './vk-auth.js';
import { App as CapacitorApp } from '@capacitor/app';

const state = {
  page: 'home', query: '', filter: 'Аниме', sourceFilter: 'Все источники', genreFilter: '', yearFilter: '', minRating: '0', adult: false, pendingFilter: null,
  items: [], saved: new Map(), modal: null, loading: true, searchPending: false,
  error: '', warning: '', hasNext: false, pageNum: 1, sources: [], sourceHealth: [], requestId: 0,
  providerLinks: [], providerStatus: 'idle', player: { itemId: '', episodeIndex: 0, source: '', status: 'idle', error: '', title: '', qualities: [] }, fallbackEpisodes: [], providerError: '', providerEmbed: null, vkSearchOpen: false, vkConnected: false, vkAuthStatus: '', updateCheck: null, russianTitles: new Map(), progress: [], tmdb: { region: 'RU', items: [], available: false, loading: false, generatedAt: '' }, tmdbProviders: new Map(),
  reader: { itemId: '', pages: [], index: 0, loading: false, error: '' },
  settings: { autoplay: false, quality: 'Авто', theme: 'Тёмная', blur: true, notifications: true, youtubeApiKey: '', region: 'RU', playableOnly: true, cacheFirst: true, floatingPlayer: true, rememberPosition: true, readerRtl: false, readerZoom: 'По ширине' }, settingsTab: 'general', catalogCacheInfo: '', readerPanels: null, readerTheme: 'dark',
  mangaGenres: [], mangaColor: '', mangaFormat: '', mangaTags: [], mangaTagsState: 'idle', mangaTagQuery: '',
  playSource: 'Все источники', titleTrailerSound: false, episodePicker: false,
  // Profile personalisation lives on its own screen and in its own storage key:
  // a nickname and an animated avatar are bigger than the settings blob, and a
  // quota error there must never take the settings down with it.
  profile: { nickname: '', motto: '', avatar: '', avatarType: '', background: '', backgroundDim: 62, accent: 'blue' },
  profileError: '', profileSaved: false,
  // In-app source search: the answer to «Найти вручную», which must never leave
  // the app for a third-party website.
  sourceSearch: { source: '', query: '', queryKey: '', status: 'idle', items: [], message: '', error: '' },
};
const app = document.querySelector('#app');
const STORE = { saved: 'anistream-saved-v2', adult: 'anistream-adult-enabled', settings: 'anistream-settings-v2', profile: 'anistream-profile-v1' };
const VIDEO_GENRE_TERMS={Action:'боевик',Adventure:'приключения',Comedy:'комедия',Drama:'драма',Fantasy:'фэнтези',Horror:'ужасы',Mystery:'детектив',Romance:'романтика','Sci-Fi':'фантастика','Slice of Life':'повседневность',Sports:'спорт',Supernatural:'сверхъестественное',Thriller:'триллер',Psychological:'психологический',Mecha:'меха',Music:'музыка',Historical:'исторический',School:'школа',Magic:'магия'};
try {
  for (const item of JSON.parse(localStorage.getItem(STORE.saved) || '[]')) state.saved.set(item.id, item);
  state.adult = localStorage.getItem(STORE.adult) === 'true';
  state.settings = { ...state.settings, ...JSON.parse(localStorage.getItem(STORE.settings) || '{}') };
} catch { /* Use defaults when local storage is unavailable or malformed. */ }
loadReaderTheme();
loadProfile();
if (Object.hasOwn(state.settings,'vkAccessToken')) {
  delete state.settings.vkAccessToken;
  try { localStorage.setItem(STORE.settings,JSON.stringify(state.settings)); } catch { /* credentials are not retained in plain settings */ }
}
let controller;
let searchTimer;
state.progress = readProgress(localStorage);
function applyTheme(){
  const theme=state.settings.theme;
  const dark=theme==='Тёмная'?true:theme==='Светлая'?false:!window.matchMedia?.('(prefers-color-scheme: light)')?.matches;
  document.documentElement.dataset.theme=dark?'dark':'light';
}
applyTheme();

/** Reads the stored profile; a broken blob must not break the app. */
function loadProfile(){
  try {
    const saved=JSON.parse(localStorage.getItem(STORE.profile)||'{}');
    if(saved&&typeof saved==='object')state.profile={...state.profile,...saved};
  } catch { /* a corrupt profile falls back to defaults */ }
  state.profile.nickname=sanitizeNickname(state.profile.nickname);
  applyProfileChrome();
}
function saveProfile(){
  try { localStorage.setItem(STORE.profile,JSON.stringify(state.profile)); return true; }
  catch { state.profileError='Не хватило места на устройстве. Уменьшите картинку и попробуйте снова.'; return false; }
}
/**
 * Paints the profile everywhere it is visible: the app background, the accent
 * colour variables and the two avatar buttons. Runs after every render too,
 * because render() replaces the whole shell.
 */
function applyProfileChrome(){
  const p=state.profile;
  const accent=accentById(p.accent);
  const root=document.documentElement;
  root.style.setProperty('--red',accent.color);
  root.style.setProperty('--accent',accent.color);
  root.style.setProperty('--red2',accent.soft);
  root.style.setProperty('--accent2',accent.soft);
  const dim=Number.isFinite(Number(p.backgroundDim))?Number(p.backgroundDim):62;
  const style=backgroundStyle(p.background,{dim});
  root.style.setProperty('--profile-background',style||'none');
  document.body.classList.toggle('has-profile-background',Boolean(style));
}
/** Avatar markup for a given size; an animated GIF/WebP is shown as-is. */
function avatarMarkup(className='avatar'){
  const p=state.profile;
  const kind=avatarKind(p.avatar,p.avatarType);
  if(kind==='initials')return `<span class="${className}">${esc(profileInitials(p.nickname))}</span>`;
  return `<span class="${className} has-image ${kind==='animated'?'is-live':''}"><img src="${esc(p.avatar)}" alt="Аватар${p.nickname?': '+esc(p.nickname):''}"></span>`;
}
const profileName=()=>state.profile.nickname||'Мой профиль';

const icon = (name, size=20) => {
  const paths = {
    search:'<circle cx="11" cy="11" r="7.5"/><path d="m16.5 16.5 4 4"/>', bell:'<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',
    settings:'<circle cx="12" cy="12" r="3"/><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.7a8 8 0 0 1-1.8 1l-.3 1.8h-2.8l-.3-1.8a8 8 0 0 1-1.8-1l-1.7.7-1.4-2.4 1.4-1.1a7 7 0 0 1 0-2l-1.4-1.1 1.4-2.4 1.7.7a8 8 0 0 1 1.8-1l.3-1.8h2.8l.3 1.8a8 8 0 0 1 1.8 1l1.7-.7 1.4 2.4-1.4 1.1a7 7 0 0 1 0 2z"/>',
    play:'<path d="m8 5 12 7-12 7z"/>', plus:'<path d="M12 5v14M5 12h14"/>', check:'<path d="m5 12 4 4L19 6"/>', close:'<path d="m18 6-12 12M6 6l12 12"/>',
    back:'<path d="m15 18-6-6 6-6"/>',chevron:'<path d="m9 18 6-6-6-6"/>', book:'<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 1 4 17.5zM4 16h16"/>',
    grid:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/>',
    home:'<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>', bookmark:'<path d="M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4z"/>',
    star:'<path d="m12 3 2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
    heart:'<path d="M20.8 5.6a5 5 0 0 0-7.1 0L12 7.3l-1.7-1.7a5 5 0 0 0-7.1 7.1L12 21l8.8-8.3a5 5 0 0 0 0-7.1z"/>',
    volume:'<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>',
    mute:'<path d="M11 5 6 9H3v6h3l5 4z"/><path d="m16 9 5 6M21 9l-5 6"/>', sliders:'<path d="M4 21v-7m0-4V3m8 18v-9m0-4V3m8 18v-5m0-4V3M2 14h4m4-6h4m4 8h4"/>',
  };
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.grid}</svg>`;
};
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const safeUrl = value => { try { const u = new URL(value); return ['https:', 'http:'].includes(u.protocol) ? u.href : ''; } catch { return ''; } };
// Manga cards carry a label that says what kind of release it is (цветная /
// вебтун / ранобэ / манга) — that is the only place the colour shows in a grid.
const labelFor = item => {
  if(item.type==='18+')return '18+';
  if(item.mediaType==='VIDEO')return item.label||item.source||'ВИДЕО';
  if(item.mediaType==='MANGA')return item.label||'МАНГА';
  return item.type.toUpperCase();
};
const countLabel = item => item.type === 'Аниме' ? item.episodes : item.type === 'Ранобэ' ? item.episodes : item.episodes;

function persistSaved() {
  try { localStorage.setItem(STORE.saved, JSON.stringify([...state.saved.values()])); } catch { /* storage is optional */ }
}
function card(item, i=0) {
  const hidden = item.isAdult && state.settings.blur;
  const saved = state.saved.has(item.id);
  const image = safeUrl(item.cover);
  const episodes=episodeAvailability(item);
  const title=item.russianTitle||item.title;
  return `<article class="poster-card ${hidden?'adult-blur':''}" data-open="${esc(item.id)}" style="--order:${i}">
    <div class="poster-art ${item.isAdult?'adult-poster':''}">${image?`<img class="cover-image lazily-loaded" src="${nativeCovers()?'':esc(image)}" ${nativeCovers()?`data-cover-src="${esc(image)}"`:''} alt="Обложка: ${esc(title)}" loading="lazy" referrerpolicy="no-referrer" data-cover-fallbacks="${esc((item.coverFallbacks||[]).join('|'))}">`:`<span class="cover-placeholder">${icon(item.type==='Аниме'||item.mediaType==='VIDEO'?'play':'book',34)}</span>`}
      <span class="card-label ${item.isAdult?'adult-tag':''} ${item.mediaType==='MANGA'&&item.colored?'is-colored':''}">${item.mediaType==='MANGA'&&item.colored?'ЦВЕТНАЯ · MANGADEX':labelFor(item)}</span>
      ${episodes?`<span class="card-availability" title="Официальные серии/ссылки найдены">${icon('play',11)} ${esc(episodes)}</span>`:''}${tmdbBadge(item)?`<span class="card-provider" title="Официальный стриминг">${tmdbBadge(item)}</span>`:''}
      <button class="save-btn ${saved?'is-saved':''}" data-save="${esc(item.id)}" aria-label="${saved?'Убрать из избранного':'В избранное'}" aria-pressed="${saved}">${icon('heart',17)}</button>
      <div class="poster-bottom"><span>${esc(item.year)} <i>·</i> ${esc(countLabel(item))}</span><span class="mini-rating">${icon('star',13)} ${esc(item.rating)}</span></div>
      <button class="quick-play" data-open="${esc(item.id)}" aria-label="Подробнее">${icon('chevron',20)}</button>
    </div>
    <div class="card-info"><h3>${esc(title)}</h3>${item.russianTitle?`<span class="card-alt-title">${esc(item.title)}</span>`:''}<div>${esc((item.genres||[]).slice(0,2).join(' · '))} <span>·</span> ${esc((item.sources||[item.source]).join(' + '))}</div></div>
  </article>`;
}
/** Short badge for cards: how many official episodes/links we already know about. */
function episodeAvailability(item) {
  const episodes=(item.streamingEpisodes||[]).length;
  const links=(item.officialLinks||[]).length;
  if(episodes) return `${episodes} ${episodes===1?'серия':'серий'}`;
  if(links) return 'официально';
  return '';
}
function cards(items) { return items.map((item,i)=>card(item,i)).join(''); }
function section(title, subtitle, items, action='Смотреть всё') {
  if (!items.length) return '';
  return `<section class="content-section"><div class="section-heading"><div><h2>${title}</h2><p>${subtitle}</p></div><button class="text-link" data-page="catalog">${action} ${icon('chevron',16)}</button></div><div class="card-row">${cards(items)}</div></section>`;
}
function visibleItems() {
  let all = state.page === 'saved' ? [...state.saved.values()] : state.items;
  // The filtering rules themselves live in the Rust core (src/filter.rs): it
  // receives the cards plus the current settings and returns a keep-mask. The
  // JS path below is the fallback for WebViews where wasm is unavailable.
  const mask = filterCards({
    filter: state.page === 'manga' ? '' : state.filter,
    mangaPage: state.page === 'manga',
    playableOnly: state.page !== 'saved' && state.settings.playableOnly !== false,
    genre: state.genreFilter,
    year: state.yearFilter,
    minRating: state.minRating,
    items: all,
  });
  if (mask && Array.isArray(mask.mask) && mask.mask.length === all.length) {
    return all.filter((_, index) => mask.mask[index] === 1);
  }
  if (state.page === 'manga') all=all.filter(item => ['Манга','Ранобэ'].includes(item.type));
  else if (state.page !== 'saved') {
    if (state.filter === 'Аниме') all=all.filter(item => item.type === 'Аниме' || item.mediaType === 'VIDEO' || (item.type === '18+' && item.mediaType === 'ANIME'));
    else if (state.filter === 'Манга') all=all.filter(item => item.type === 'Манга' || (item.type === '18+' && item.mediaType === 'MANGA'));
    else if (state.filter === 'Ранобэ') all=all.filter(item => item.type === 'Ранобэ' || (item.type === '18+' && item.format === 'NOVEL'));
    else if (state.filter === 'Видео') all=all.filter(item => item.mediaType === 'VIDEO');
    else if (state.filter === '18+') all=all.filter(item => item.isAdult);
  }
  // The grid must only promise what it can deliver: by default every card
  // shown has at least one series that opens in the built-in player.
  if (state.page !== 'saved' && state.settings.playableOnly !== false) {
    // Only drop cards we have PROVEN to be unopenable. A card whose episodes we
    // simply have not resolved yet (the bundled shelf, fresh AniList results)
    // stays: hiding it is what produced an empty catalogue.
    all=all.filter(item => {
      if (item.mediaType === 'VIDEO') return true;
      if (item.mediaType === 'MANGA') return item.readable !== false && item.unplayable !== true;
      return item.unplayable !== true;
    });
  }
  if (state.genreFilter) all=all.filter(item => item.mediaType==='VIDEO'||(item.genres||[]).some(genre => genre.toLocaleLowerCase()===state.genreFilter.toLocaleLowerCase()));
  if (state.yearFilter) all=all.filter(item => String(item.year)===state.yearFilter);
  const rating=Number(state.minRating||0);
  if (rating>0) all=all.filter(item => Number.parseFloat(String(item.rating).replace(',','.'))>=rating);
  return all;
}

function hero(item) {
  if (!item) return `<section class="hero hero-empty"><div class="hero-content"><div class="eyebrow"><span class="live-dot"></span> ANISTREAM · КАТАЛОГ</div><div class="hero-kicker">${state.loading?'ЗАГРУЖАЕМ КАТАЛОГ':'КАТАЛОГ ИСТОРИЙ'}</div><h1>${state.loading?'Находим вашу':'Аниме, манга'}<br><em>${state.loading?'следующую историю':'и ранобэ — вместе'}</em></h1><p class="hero-description">Аниме с русской озвучкой играет прямо в AniStream: серии AniLibria открываются во встроенном плеере с HLS, без перехода на другие сайты.</p><div class="hero-actions"><button class="primary-btn" data-page="catalog">Открыть каталог ${icon('chevron',16)}</button></div></div></section>`;
  const backdrop = safeUrl(item.banner) || safeUrl(item.cover);
  const yt = trailerUrl(item);
  return `<section class="hero" ${backdrop?`style="--hero-image:url('${esc(backdrop)}')"`:''}><div class="hero-shade"></div><div class="hero-content"><div class="eyebrow"><span class="live-dot"></span> ${item.source==='AniLibria'?'СМОТРЕТЬ В ПРИЛОЖЕНИИ':'ПОПУЛЯРНОЕ В ANILIST'} <span class="eyebrow-line"></span> ${esc(item.year)}</div><div class="hero-kicker">${esc(item.type)} · ${esc(item.format||'')}</div><h1>${esc(item.title)}</h1><p class="hero-description">${esc(item.description).slice(0,180)}${item.description.length>180?'…':''}</p><div class="hero-meta"><span class="rating-pill">${icon('star',14)} ${esc(item.rating)}</span><span>${esc(item.year)}</span><i></i><span>${esc(countLabel(item))}</span><i></i><span class="genre-text">${esc((item.genres||[]).slice(0,2).join(' · '))}</span></div><div class="hero-actions"><button class="primary-btn" data-watch="${esc(item.id)}">${icon(item.mediaType==='MANGA'?'book':'play',17)} ${state.progress.some(entry=>entry.id===item.id)?'Продолжить':item.mediaType==='MANGA'?(item.readable===false?'Найти и читать':'Читать в приложении'):item.playable||item.anilibriaId?'Смотреть в приложении':'Найти и смотреть'}</button><button class="secondary-btn" data-open="${esc(item.id)}">Подробнее ${icon('chevron',16)}</button><button class="round-btn" data-save="${esc(item.id)}" aria-label="В список">${icon(state.saved.has(item.id)?'check':'plus',20)}</button></div><div class="hero-footnote"><span>METADATA BY <b>${esc(item.source)}</b></span><div class="hero-progress"><span></span></div><button class="sound-toggle" data-trailer="${esc(item.id)}">${yt?'Официальный трейлер':'Найти трейлер'} ${icon('play',13)}</button></div></div><div class="hero-side-label">ANISTREAM · ОТКРЫТЫЕ КАТАЛОГИ <span>✦</span></div></section>`;
}
function toolbar() {
  const title = state.query ? 'Результаты поиска' : state.page==='saved'?'Мой список':state.page==='manga'?'Манга и ранобэ':state.page==='home'?'Популярное сейчас':'Каталог';
  const filters = ['Все','Аниме','Манга','Ранобэ','Видео',...(state.adult?['18+']:[])];
  const sources=[['Все источники','Все источники'],['Каталоги','Каталоги'],['AniList','AniList'],['Jikan','Jikan'],['Kitsu','Kitsu'],['VK Видео','VK Видео'],['YouTube','YouTube'],['RuTube','RuTube'],['Яндекс Видео','Яндекс Видео'],['Kodik','Kodik'],['Amediateka','Amediateka'],['CDN-плеер','CDN-плеер']];
  const mangaMode=state.page==='manga'||['Манга','Ранобэ'].includes(state.filter);
  const mangaApplied=mangaMode&&mangaFiltersActive(state);
  const applied=Boolean(state.genreFilter||state.yearFilter||Number(state.minRating)>0)||mangaApplied;
  const filterSummary=mangaApplied?mangaFilterSummary(state,state.mangaTags):'';
  const filterButton=`<button class="filter-btn ${applied?'has-filters':''}" ${mangaMode?'data-manga-filters':'data-filter-toggle'} aria-haspopup="dialog" aria-expanded="${state.modal?.type==='filters'||state.modal?.type==='manga-filters'}">${icon('sliders',17)} Фильтры${applied?` · ${filterSummary?esc(filterSummary):[state.genreFilter,state.yearFilter,Number(state.minRating)>0?`★ ${state.minRating}+`:null].filter(Boolean).length}`:''}</button>`;
  return `<div class="catalog-toolbar"><div><h1>${title}</h1>${state.query?`<p>Поиск «${esc(state.query)}» · данные из подключённых каталогов</p>`:`<p>${state.page==='saved'?'Сохранённые карточки':state.loading?'Подключаем каталоги…':`${visibleItems().length} карточек · ${esc(state.sources.join(' + ')||'AniList')}`}</p>`}</div>${filterButton}</div>
    <div class="filter-chips" role="tablist" aria-label="Тип контента">${filters.map(f=>`<button class="chip ${state.filter===f?'selected':''}" data-filter="${f}" role="tab" aria-selected="${state.filter===f}">${f==='18+'?'18+ · Только для взрослых':f}</button>`).join('')}<span class="chip-divider"></span><button class="chip chip-quiet" data-settings>${icon('settings',15)} Настройки</button></div>
    ${state.page!=='saved'?`<div class="source-tabs" role="tablist" aria-label="Источники каталога">${sources.map(([label,value])=>{const disabled=['Яндекс Видео','Kodik','Amediateka','CDN-плеер'].includes(value);const unavailableLabel=value==='Яндекс Видео'?'нет API':'только плеер';return `<button class="source-tab ${state.sourceFilter===value?'selected':''} ${disabled?'unavailable':''}" data-source-filter="${esc(value)}" ${disabled?'disabled title="Поиск этого источника пока не интегрирован"':''} role="tab" aria-selected="${state.sourceFilter===value}">${esc(label)}${disabled?`<small>${unavailableLabel}</small>`:''}</button>`;}).join('')}<span class="source-tab-note">RuTube, VK и YouTube ищутся автоматически; AniList и Shikimori дают официальные ссылки и русские названия.</span></div>`:''}`;
}
function skeletonGrid(count=8){
  return `<div class="skeleton-grid" aria-hidden="true">${Array.from({length:count},()=>'<div class="skeleton-card"><div class="skeleton-art"></div><div class="skeleton-line"></div><div class="skeleton-line short"></div></div>').join('')}</div>`;
}
function statusBlock() {
  if (state.error) return `<div class="empty-state"><span>⌁</span><h2>Не удалось получить каталог</h2><p>${esc(state.error)} Проверьте подключение и попробуйте ещё раз.</p><button class="primary-btn" data-retry>Повторить запрос</button></div>`;
  if ((state.loading || state.searchPending) && !visibleItems().length) return `<div class="loading-state"><span class="loader"></span><b>Загружаем результаты из подключённых источников…</b><small>Метаданные, официальные ссылки и видео-карточки объединяются в одном каталоге</small></div>${skeletonGrid()}`;
  if (!visibleItems().length) {
    const videoHealth=state.sourceHealth.find(source=>source.name==='VK Видео'||source.name==='YouTube');
    const vkProfileUnsupported=state.sourceFilter==='VK Видео'&&videoHealth?.status==='error'&&videoHealth.message?.includes('VK ID успешно авторизовал');
    if(vkProfileUnsupported)return `<div class="empty-state source-blocked"><span>VK</span><h2>VK ID подключён, но поиск видео запрещён типом токена</h2><p>${esc(videoHealth.message)} Подробнее — в «Источники и данные».</p><button class="secondary-btn" data-info="sources">Показать статус источников</button></div>`;
    const emptyCopy=state.page==='saved'?'Нажимайте на значок закладки в карточке, чтобы сохранить историю.':state.sourceFilter==='VK Видео'&&videoHealth?.status==='skipped'?videoHealth.message:state.filter==='Видео'?'Поиск по категории «аниме» запущен автоматически. Если VK API не разрешает видеопоиск для этого токена, причина будет в разделе «Источники и данные».':'Измените запрос или категорию. Видео по категории «аниме» ищутся автоматически там, где это разрешено API платформы.';
    return `<div class="empty-state"><span>⌕</span><h2>${state.page==='saved'?'Список пока пуст':state.filter==='Видео'?'Видео пока не найдены':'Ничего не найдено'}</h2><p>${esc(emptyCopy)}</p>${state.page!=='saved'?'<button class="primary-btn" data-reset-search>Сбросить фильтры</button>':''}</div>`;
  }
  return '';
}
function render() {
  const keepFocus = document.activeElement?.id === 'search';
  const cursor = keepFocus ? document.activeElement.selectionStart : null;
  const home = state.page === 'home' && !state.query;
  const items = visibleItems();
  const primary = home ? (items.find(item=>item.mediaType!=='VIDEO')||items[0]) : items[0];
  const gridItems = home ? items.filter(item=>item.id!==primary?.id) : items;
  const canLoadMore = state.page !== 'saved' && state.hasNext && !state.error;
  app.innerHTML = `<div class="app-shell">
    <aside class="sidebar"><a class="brand" href="#" data-page="home"><span class="brand-mark">${icon('play',19)}</span><span>Ani<span>Stream</span></span></a>
      <div class="side-label">МЕНЮ</div><nav class="side-nav"><button class="nav-item ${state.page==='home'?'active':''}" data-page="home">${icon('home')}<span>Главная</span></button><button class="nav-item ${state.page==='catalog'?'active':''}" data-page="catalog">${icon('grid')}<span>Каталог</span></button><button class="nav-item ${state.page==='manga'?'active':''}" data-page="manga">${icon('book')}<span>Манга и ранобэ</span></button><button class="nav-item ${state.page==='saved'?'active':''}" data-page="saved">${icon('bookmark')}<span>Мой список</span><span class="nav-count">${state.saved.size||''}</span></button><button class="nav-item ${state.page==='profile'?'active':''}" data-page="profile">${icon('sliders')}<span>Профиль</span></button></nav>
      <div class="side-label collection-label">ИСТОЧНИКИ</div><div class="collection source-collection" data-info="sources"><div class="collection-icon">◎</div><div><b>AniList · Jikan · Kitsu</b><span>Каталоги · VK Видео · YouTube</span></div><span class="collection-dot"></span></div><div class="side-spacer"></div>
      <div class="side-promo"><span class="promo-spark">✦</span><b>Одна история.<br>Целая вселенная.</b><p>Открытые связи аниме, манги и ранобэ из каталога.</p><button data-page="catalog">Исследовать ${icon('chevron',15)}</button></div>
      <button class="profile" data-page="profile">${avatarMarkup('avatar')}<span><b>${esc(profileName())}</b><small>${state.profile.nickname?'Профиль и оформление':'Настроить профиль'}</small></span><span class="profile-dots">···</span></button>
    </aside>
    <main class="main-area"><header class="topbar"><div class="mobile-brand"><span class="brand-mark">${icon('play',17)}</span>Ani<span>Stream</span></div><div class="breadcrumb"><span>Главная</span><span class="crumb-divider">/</span><b>${state.page==='home'?'Для вас':state.page==='saved'?'Мой список':state.page==='manga'?'Манга и ранобэ':state.page==='profile'?'Профиль':'Каталог'}</b></div>
      <label class="search-box">${icon('search',18)}<input id="search" placeholder="Название аниме, манги или видео…" value="${esc(state.query)}"><kbd>⌘ K</kbd><button class="clear-search ${state.query?'visible':''}" data-clear aria-label="Очистить">${icon('close',14)}</button></label><button class="icon-btn notification" aria-label="Источники" data-info="sources">${icon('bell')}<i></i></button><button class="top-avatar" data-page="profile" aria-label="Профиль">${avatarMarkup('top-avatar')}</button>
    </header><div class="mobile-nav"><button data-page="home" class="${state.page==='home'?'active':''}">${icon('home',18)}<span>Главная</span></button><button data-page="catalog" class="${state.page==='catalog'?'active':''}">${icon('grid',18)}<span>Каталог</span></button><button data-page="manga" class="${state.page==='manga'?'active':''}">${icon('book',18)}<span>Манга</span></button><button data-page="saved" class="${state.page==='saved'?'active':''}">${icon('bookmark',18)}<span>Список</span></button><button data-page="profile" class="${state.page==='profile'?'active':''}">${icon('sliders',18)}<span>Профиль</span></button></div>
      <div class="page-content">${state.page==='profile'?profileScreen():`${home?hero(primary):''}${toolbar()}${state.warning?`<div class="source-warning">${esc(state.warning)}</div>`:''}<div class="catalog-grid">${cards(gridItems)}</div>${statusBlock()}${canLoadMore?`<div class="load-more-wrap"><button class="secondary-btn" data-load-more ${state.loading?'disabled':''}>${state.loading?'Загружаем…':'Загрузить ещё'}</button></div>`:''}
      ${home?continueSection():''}
      ${home?tmdbSection():''}
      ${home?section('Следующая глава или серия','Продолжайте открывать миры из связанных каталогов',items.slice(1,5),'Каталог'):''}
      ${home?adultSection():''}
      <footer class="footer"><span>© AniStream</span><span>Каталог обновляется из подключённых источников <b>✦</b></span><span><a href="#" data-info="sources">Источники и данные</a><a href="#" data-info="privacy">Конфиденциальность</a></span></footer>
      </div>`}</main><div id="floating-player" class="pi-window ${state.player.floating?'open':''}" ${state.player.floating?'':'hidden'}>
        <div class="pi-head"><span>${icon('play',13)} ${esc(state.player.title||state.modal?.item?.russianTitle||state.modal?.item?.title||'AniStream')}</span><button class="pi-close" data-float-close aria-label="Остановить">${icon('close',14)}</button></div>
        <div class="pi-body"></div>
        <div class="pi-foot"><button class="text-link" data-float>${state.modal?'Закрепить в окне':'Открыть плеер'}</button></div>
      </div>${state.modal?renderModal():''}</div>`;
  bind();
  bindCoverImages();
  applyProfileChrome();
  // The <video> node is created once and moved into the freshly rendered stage:
  // re-creating it would orphan the running HLS session, so the stream played in
  // a detached element and the user saw a player that never started.
  const stage=document.querySelector('#player-stage');
  if(stage&&!stage.contains(getPlayerVideo()))stage.append(getPlayerVideo());
  // Floating mode keeps <video> alive in a fixed window at the corner of the
  // screen, so leaving the modal or opening another screen does not stop it.
  const floatHost=document.querySelector('#floating-player');
  if(floatHost&&state.player.floating&&!floatHost.contains(getPlayerVideo()))floatHost.append(getPlayerVideo());
  else if(state.modal?.type==='watch'&&!state.player.floating&&floatHost?.contains(getPlayerVideo())&&stage)stage.append(getPlayerVideo());
  if (keepFocus) { const input=document.querySelector('#search'); input?.focus(); input?.setSelectionRange(cursor,cursor); }
}

/**
 * The profile screen ("Мой профиль"): nickname, live avatar, app background,
 * accent, viewing statistics and achievements.
 *
 * The brief was literal: «кастомизировать раздел профиля — живая аватарка, фон,
 * ник и что-то интересное». Everything here is stored on the device only.
 */
function profileScreen(){
  const p=state.profile;
  const stats=watchStats(state.progress,[...state.saved.values()]);
  const badges=achievements(stats,p);
  const kind=avatarKind(p.avatar,p.avatarType);
  const pick=dailyPick(state.items);
  const accent=accentById(p.accent);
  const background=p.background?backgroundStyle(p.background,{dim:p.backgroundDim}):'';
  const unlocked=badges.filter(badge=>badge.unlocked).length;
  return `<section class="profile-screen">
    <div class="profile-hero" style="${background?`${background};`:''}${p.background?'background-size:cover;background-position:center;':''}">
      <div class="profile-hero-inner">
        <div class="profile-avatar-block">
          ${avatarMarkup('profile-avatar')}
          <label class="profile-avatar-pick" title="Сменить аватар">${icon('plus',16)}<input type="file" accept="image/*" data-profile-avatar aria-label="Сменить аватар"></label>
        </div>
        <div class="profile-identity">
          <span class="modal-overline">ПРОФИЛЬ ANISTREAM</span>
          <h1>${esc(p.nickname||'Без ника')}</h1>
          <p>${esc(p.motto||'Смотрю аниме прямо в приложении · HLS AniLibria')}</p>
          <div class="profile-avatar-note">${kind==='animated'?'Аватар анимированный — GIF и WebP проигрываются в профиле':kind==='image'?'Статичный аватар':'Аватар по нику: буквы из вашего имени'}</div>
        </div>
        <div class="profile-hero-actions">
          <button class="secondary-btn small" data-settings>Настройки приложения</button>
          ${p.avatar?`<button class="text-link" data-profile-avatar-clear>Убрать аватар</button>`:''}
        </div>
      </div>
    </div>
    ${state.profileError?`<div class="provider-error">${esc(state.profileError)}</div>`:''}
    ${state.profileSaved?'<div class="update-result available">Профиль сохранён на устройстве.</div>':''}
    <div class="profile-grid">
      <section class="profile-card">
        <div class="profile-card-head"><span class="modal-overline">КАК ВАС ЗОВУТ</span></div>
        <label class="profile-field"><span>Ник</span><input id="profile-nickname" maxlength="24" data-profile-nickname value="${esc(p.nickname)}" placeholder="Например, Гоша Кот"></label>
        <label class="profile-field"><span>Статус</span><input id="profile-motto" maxlength="60" data-profile-motto value="${esc(p.motto)}" placeholder="Что вы сейчас смотрите"></label>
        <div class="profile-save-row"><button class="primary-btn small" data-profile-save>Сохранить</button><small>Хранится только на этом устройстве</small></div>
      </section>
      <section class="profile-card">
        <div class="profile-card-head"><span class="modal-overline">ОФОРМЛЕНИЕ</span><small>${ACCENTS.length} акцента</small></div>
        <div class="profile-accents">${ACCENTS.map(item=>`<button class="accent-dot ${p.accent===item.id?'selected':''}" data-profile-accent="${item.id}" title="${esc(item.label)}" aria-label="Акцент: ${esc(item.label)}" style="--dot:${item.color}"></button>`).join('')}</div>
        <div class="profile-background-row">
          <label class="secondary-btn small profile-upload">Фон приложения<input type="file" accept="image/*" data-profile-background aria-label="Свой фон приложения"></label>
          ${p.background?'<button class="text-link" data-profile-background-clear>Убрать фон</button>':'<small>Картинка на весь экран</small>'}
        </div>
        <label class="profile-field profile-dim"><span>Затемнение фона<em>${esc(String(p.backgroundDim))}%</em></span><input type="range" min="0" max="90" value="${esc(String(p.backgroundDim))}" data-profile-dim></label>
        <small class="profile-hint">Затемнение держит текст читаемым поверх любой картинки.</small>
      </section>
      <section class="profile-card">
        <div class="profile-card-head"><span class="modal-overline">ВАШИ ЦИФРЫ</span><small>локально</small></div>
        <div class="profile-stats">
          <div><b>${esc(String(stats.titles))}</b><span>тайтлов начато</span></div>
          <div><b>${esc(String(stats.episodes))}</b><span>серий открыто</span></div>
          <div><b>${esc(formatMinutes(stats.minutes))}</b><span>просмотрено</span></div>
          <div><b>${esc(String(stats.saved))}</b><span>в списке</span></div>
        </div>
      </section>
      <section class="profile-card">
        <div class="profile-card-head"><span class="modal-overline">ДОСТИЖЕНИЯ</span><small>${unlocked}/${badges.length}</small></div>
        <div class="profile-badges">${badges.map(badge=>`<div class="profile-badge ${badge.unlocked?'unlocked':''}"><span>${badge.unlocked?'✦':'○'}</span><div><b>${esc(badge.title)}</b><small>${esc(badge.note)}</small></div></div>`).join('')}</div>
      </section>
      ${pick?`<section class="profile-card profile-tonight"><div class="profile-card-head"><span class="modal-overline">ЧТО ПОСМОТРЕТЬ СЕГОДНЯ</span><small>выбор дня</small></div><div class="profile-tonight-row">${pick.cover?`<img src="${esc(safeUrl(pick.cover))}" alt="" loading="lazy" referrerpolicy="no-referrer">`:''}<div><b>${esc(pick.russianTitle||pick.title||'')}</b><small>${esc(pick.year||'')} · ${esc(pick.genres?.slice(0,2).join(' · ')||pick.type||'')}</small></div></div><button class="primary-btn small" data-watch="${esc(pick.id)}">${icon('play',15)} Открыть</button></section>`:''}
    </div>
    <div class="profile-foot-note">Ник, аватар, фон и акцент хранятся в памяти этого устройства и никуда не отправляются. Акцентный цвет — ${esc(accent.label.toLowerCase())}.</div>
  </section>`;
}

function tmdbSection(){
  const { items, available, loading, generatedAt, region }=state.tmdb;
  if(!available){
    if(!loading)return '';
  }
  const cards=items.slice(0,5);
  return `<section class="content-section tmdb-section"><div class="section-heading"><div><h2>Доступно в вашем регионе <span class="region-chip">${esc(region)}</span></h2><p>${available?`TMDB · ${cards.length} тайтлов со стримингом${generatedAt?` · обновлено ${esc(generatedAt.slice(0,10))}`:''}`:'Загружаем снимок TMDB с GitHub Pages…'}</p></div><button class="text-link" data-catalog-region>Регион ${icon('chevron',15)}</button></div>${available&&cards.length?`<div class="card-row">${cards.map((item,i)=>card(item,i)).join('')}</div>`:'<div class="skeleton-grid" aria-hidden="true"><div class="skeleton-card"><div class="skeleton-art"></div><div class="skeleton-line"></div></div><div class="skeleton-card"><div class="skeleton-art"></div><div class="skeleton-line"></div></div><div class="skeleton-card"><div class="skeleton-art"></div><div class="skeleton-line short"></div></div></div>'}</section>`;
}

function continueSection(){
  const entries=state.progress.slice(0,3);
  if(!entries.length)return '';
  return `<section class="continue-section"><div class="continue-heading"><div><span class="continue-icon">${icon('play',15)}</span><div><h2>Продолжить просмотр</h2><p>${entries.length} ${entries.length===1?'тайтл':'тайтла'} в процессе</p></div></div><button class="text-link" data-clear-progress>Очистить ${icon('close',13)}</button></div><div class="continue-row">${entries.map(entry=>{
    const percent=progressPercent(entry);
    const title=entry.russianTitle||entry.title;
    const cover=safeUrl(entry.cover);
    return `<article class="continue-card" data-resume="${esc(entry.id)}"><div class="continue-thumb">${cover?`<img src="${esc(cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">`:''}<span class="thumb-play">${icon(entry.mediaType==='MANGA'?'book':'play',14)}</span></div><div class="continue-details"><span class="continue-label">${entry.mediaType==='MANGA'?'ЧТЕНИЕ':'ПРОДОЛЖИТЬ'} <i>· ${esc(entry.mediaType==='MANGA'?'главы':'серии')}</i></span><b>${esc(title)}</b><div class="progress-track"><i style="width:${percent||4}%"></i></div><small>${esc(resumeLabel(entry))}<span>${icon('chevron',12)}</span></small></div><button class="continue-menu" data-progress-remove="${esc(entry.id)}" aria-label="Убрать из продолжения">···</button></article>`;
  }).join('')}</div></section>`;
}

function adultSection() {
  return `<section class="adult-banner"><div class="adult-symbol">18<span>+</span></div><div><span class="adult-kicker">КОНТРОЛЬ ДОСТУПА</span><h2>Категория 18+ скрыта по умолчанию</h2><p>Карточки и обложки скрываются блюром; источник отдаёт только метаданные каталога.</p></div><button class="secondary-btn" data-adult>${state.adult?'Отключить доступ':'Подтвердить возраст'} ${icon('chevron',15)}</button><div class="adult-glow"></div></section>`;
}
function trailerUrl(item) {
  if (!item.trailer?.id) return '';
  if (String(item.trailer.site).toLowerCase() === 'youtube') return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(item.trailer.id)}`;
  if (String(item.trailer.site).toLowerCase() === 'dailymotion') return `https://www.dailymotion.com/embed/video/${encodeURIComponent(item.trailer.id)}`;
  return '';
}
function settingsSectionBody() {
  const tab=state.settingsTab||'general';
  const tabs=[['general','Общие'],['playback','Воспроизведение'],['notifications','Уведомления'],['privacy','Приватность']];
  const quality=state.settings.quality||'Авто';
  const toggle=(key,label,note,value)=>`<div class="setting-row"><div><b>${label}</b><small>${note}</small></div><button class="switch ${value?'on':''}" data-toggle="${key}" role="switch" aria-checked="${value?'true':'false'}"><i></i></button></div>`;
  const groups={
    general:`<div class="setting-group"><h3>Внешний вид</h3>
      <div class="setting-row"><div><b>Тема оформления</b><small>Белый · синий · красный · чёрный — фирменная палитра AniStream</small></div><select data-setting="theme">${['Тёмная','Системная','Светлая'].map(value=>`<option ${state.settings.theme===value?'selected':''}>${value}</option>`).join('')}</select></div>
      ${toggle('blur','Размывать карточки 18+','Блюр превью даже после подтверждения возраста',state.settings.blur)}</div>
      <div class="setting-group"><h3>Каталог</h3>${toggle('playableOnly','Показывать только играемое','В сетке остаются истории, у которых уже есть серии внутри приложения. Выключите, чтобы видеть метаданные без источника.',state.settings.playableOnly!==false)}</div>
      ${toggle('cacheFirst','Мгновенный старт из кэша','Каталог и карточки показываются из памяти устройства, свежие данные подтягиваются следом',state.settings.cacheFirst!==false)}
      <div class="setting-row"><div><b>Обновить сохранённый каталог</b><small>${state.catalogCacheInfo||'Кэш ещё не заполнен'}</small></div><button class="secondary-btn small" data-clear-cache>Сбросить кэш</button></div></div>`,
    playback:`<div class="setting-group"><h3>Плеер</h3>
      <div class="setting-row"><div><b>Качество видео</b><small>Применяется к потокам AniLibria: 1080p / 720p / 480p</small></div><select data-setting="quality">${['Авто','1080p','720p','480p'].map(value=>`<option ${quality===value?'selected':''}>${value}</option>`).join('')}</select></div>
      ${toggle('autoplay','Следующая серия автоматически','Включает следующую серию, когда текущая закончилась',state.settings.autoplay)}
      ${toggle('floatingPlayer','Плавающий плеер (картинка в картинке)','Видео остаётся на экране, когда приложение свёрнуто или вы ушли в другое приложение',state.settings.floatingPlayer)}
      ${toggle('rememberPosition','Запоминать позицию','Продолжать с того же места после закрытия приложения',state.settings.rememberPosition!==false)}
      <div class="setting-row"><div><b>Восстановить просмотр</b><small>${state.progress.length?`${state.progress.length} историй в истории просмотра`:state.player.itemId?'Откроется последняя открытая серия':'История просмотра пока пуста'}</small></div><button class="secondary-btn small" data-resume-last ${state.player.itemId?'':'disabled'}>Продолжить</button></div></div>
      <div class="setting-group"><h3>Источники видео</h3>
      <div class="setting-row"><div><b>Регион доступности</b><small>TMDB показывает стриминг для выбранной страны</small></div><select data-setting="region">${['RU','BY','KZ','UA','US','GB','DE','FR','JP'].map(code=>`<option value="${code}" ${(state.settings.region||'RU')===code?'selected':''}>${code}</option>`).join('')}</select></div>
      <div class="setting-row"><div><b>YouTube Data API key</b><small>Нужен по правилам YouTube API для карточек видео</small></div><input class="source-credential" type="password" autocomplete="new-password" data-setting="youtubeApiKey" value="${esc(state.settings.youtubeApiKey||'')}" placeholder="Вставь API key"></div>
      <div class="setting-row"><div><b>VK Видео</b><small>${state.vkConnected?'VK ID подключён; поиск по категории «аниме» запускается автоматически.':'Подключение VK ID для поиска видео внутри каталога.'}</small></div><div class="vk-auth-actions"><button class="secondary-btn small" type="button" data-vk-connect ${state.vkAuthStatus==='connecting'?'disabled':''}>${state.vkAuthStatus==='connecting'?'Ожидаем VK ID…':state.vkConnected?'Переподключить':'Подключить VK'}</button>${state.vkConnected?'<button class="text-link" type="button" data-vk-disconnect>Отключить</button>':''}</div></div>
      ${state.vkAuthStatus&&state.vkAuthStatus!=='connecting'?`<div class="provider-error">${esc(state.vkAuthStatus)}</div>`:''}
      <small class="setting-security-note">Ошибка 1051 означает, что тип токена VK не поддерживает video.search; повторный вход и VPN это не исправят. Токен хранится в защищённом хранилище.</small></div>
      <div class="setting-group"><h3>Читалка манги</h3>
      ${toggle('readerRtl','Режим справа налево','Для манги в японском порядке страниц',state.settings.readerRtl)}
      <div class="setting-row"><div><b>Масштаб страницы</b><small>Насколько широко открывается глава</small></div><select data-setting="readerZoom">${['По ширине','По высоте','Оригинал'].map(value=>`<option ${(state.settings.readerZoom||'По высоте')===value?'selected':''}>${value}</option>`).join('')}</select></div></div>`,
    notifications:`<div class="setting-group"><h3>Новые серии и главы</h3>
      ${toggle('notifications','Уведомления','Напоминать о новых сериях и главах сохранённых историй',state.settings.notifications)}
      ${toggle('notifyUpdates','Обновления AniStream','Показывать, когда на GitHub вышла новая сборка',state.settings.notifyUpdates!==false)}</div>
      <div class="setting-group update-group"><h3>Обновление приложения</h3><div class="setting-row"><div><b>AniStream ${esc(APP_VERSION)}</b><small>Сборка ${APP_BUILD} · OTA через GitHub</small></div><button class="secondary-btn small" data-check-updates ${state.updateCheck?.status==='checking'?'disabled':''}>${state.updateCheck?.status==='checking'?'Проверяем…':'Проверить'}</button></div>${state.updateCheck?.status==='checked'?`<div class="update-result ${state.updateCheck.available?'available':''}">${state.updateCheck.available?`Доступна версия ${esc(state.updateCheck.latestVersion)} (сборка ${state.updateCheck.latestBuild}).`:'У вас установлена последняя версия.'}</div>`:''}${state.updateCheck?.status==='error'?`<div class="update-result update-error">${esc(state.updateCheck.message)}</div>`:''}${state.updateCheck?.available&&!state.updateCheck.signedWithPersistentKey?'<div class="update-result update-error">GitHub ещё не настроен на постоянную подпись APK; без неё Android попросит удалить старую версию.</div>':''}${state.updateCheck?.notice?`<div class="update-result">${esc(state.updateCheck.notice)}</div>`:''}${state.updateCheck?.available&&state.updateCheck.signedWithPersistentKey?`<button class="primary-btn update-install" data-install-update>Скачать и установить ${esc(state.updateCheck.latestVersion)} ${icon('chevron',15)}</button>`:''}</div>`,
    privacy:`<div class="setting-group"><h3>Возраст</h3><div class="setting-row"><div><b>Категория 18+</b><small>${state.adult?'Возраст подтверждён на этом устройстве':'Скрыта до подтверждения возраста'}</small></div><button class="secondary-btn small" data-adult>${state.adult?'Отключить':'Подтвердить 18+'}</button></div></div>
      <div class="setting-group"><h3>Данные на устройстве</h3><div class="setting-row"><div><b>История и избранное</b><small>${state.saved.size} в списке · ${state.progress.length} в истории просмотра</small></div><button class="secondary-btn small" data-wipe-local>Очистить</button></div>
      <div class="setting-row"><div><b>Сохранённый каталог</b><small>${state.catalogCacheInfo||'Кэш ещё не заполнен'}</small></div><button class="secondary-btn small" data-clear-cache>Сбросить кэш</button></div>
      <p class="setting-security-note">Избранное, настройки и прогресс хранятся локально. Поисковый запрос отправляется в выбранные публичные каталоги.</p></div>
      <div class="setting-group"><h3>Плавающий плеер</h3>${toggle('floatingPlayer','Картинка в картинке','Плеер остаётся на экране поверх других приложений',state.settings.floatingPlayer)}</div>`,
  };
  return `<div class="settings-layout"><nav class="settings-tabs" role="tablist">${tabs.map(([key,label])=>`<button role="tab" aria-selected="${tab===key}" class="${tab===key?'selected':''}" data-settings-tab="${key}">${icon(key==='general'?'settings':key==='playback'?'play':key==='notifications'?'bell':'bookmark',17)} ${label}</button>`).join('')}</nav><div class="settings-body" role="tabpanel">${groups[tab]||groups.general}</div></div>`;
}
/**
 * Filter sheet for manga and light novels.
 *
 * One sheet, three sections: every genre and sub-genre the source reports
 * (grouped exactly as Remanga groups them), the colour variant the owner asked
 * for, and the format. Selection is multi-choice; genres run on the server,
 * colour/format are tag-based and applied to each returned page.
 */
function mangaFilterSheet(){
  const selected=new Set(state.mangaGenres);
  const query=state.mangaTagQuery.trim().toLowerCase();
  const tags=state.mangaTags||[];
  const groups=new Map();
  for(const tag of tags){
    if(query&&!`${tag.label} ${tag.name}`.toLowerCase().includes(query))continue;
    const key=tag.group||'genre';
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(tag);
  }
  const order=['genre','theme','format','content'];
  const sortedKeys=[...groups.keys()].sort((a,b)=>{
    const ia=order.indexOf(a),ib=order.indexOf(b);
    return (ia<0?99:ia)-(ib<0?99:ib);
  });
  // The genre list comes from the manga source (Remanga). It is loaded on
  // demand, so the sheet has to explain a slow or blocked load instead of
  // showing an endless spinner.
  const tagsHint=state.mangaTagsState==='loading'||state.mangaTagsState==='idle'
    ? `<div class="filter-loading"><span class="loader"></span>Загружаем список жанров из Remanga…</div>`
    : state.mangaTagsState==='error'
      ? `<div class="filter-loading">Remanga не отдала список жанров (доступна не из всех стран). Цвет и формат ниже работают и без неё.</div>`
      : '';
  const tagsHtml=tagsHint
    ? tagsHint
    : !tags.length
      ? `<div class="filter-loading">Жанры не загрузились. Проверьте соединение и откройте фильтры снова.</div>`
      : sortedKeys.map(key=>`<div class="filter-group"><b>${esc(TAG_GROUP_LABELS[key]||key)}</b><div class="filter-tag-grid">${groups.get(key).map(tag=>`<button class="filter-tag ${selected.has(tag.id)?'selected':''}" data-manga-tag="${esc(tag.id)}" aria-pressed="${selected.has(tag.id)}">${esc(tag.label)}</button>`).join('')}</div></div>`).join('')
        || `<div class="filter-loading">Ничего не найдено по «${esc(state.mangaTagQuery)}».</div>`;
  const selectedChips=[...selected].map(id=>tags.find(tag=>tag.id===id)).filter(Boolean);
  const colorHtml=COLOR_OPTIONS.map(option=>`<button class="filter-segment ${state.mangaColor===option.value?'selected':''}" data-manga-color="${esc(option.value)}">${esc(option.label)}</button>`).join('');
  const formatHtml=FORMAT_OPTIONS.map(option=>`<button class="filter-segment ${state.mangaFormat===option.value?'selected':''}" data-manga-format="${esc(option.value)}">${esc(option.label)}</button>`).join('');
  return `<div class="modal-backdrop" data-dismiss><section class="modal manga-filter-modal" role="dialog" aria-modal="true" aria-labelledby="manga-filter-heading">
    <div class="modal-head"><div><div class="modal-overline">КАТАЛОГ МАНГИ · MANGADEX</div><h2 id="manga-filter-heading">Жанры и поджанры</h2></div><button class="close-btn" data-close aria-label="Закрыть">${icon('close')}</button></div>
    <label class="filter-search">${icon('search',16)}<input id="manga-tag-search" placeholder="Найти жанр или тему…" value="${esc(state.mangaTagQuery)}"><button class="clear-search ${state.mangaTagQuery?'visible':''}" data-clear-tag-search aria-label="Очистить">${icon('close',14)}</button></label>
    ${selectedChips.length?`<div class="filter-selected">${selectedChips.map(tag=>`<button class="filter-chip selected" data-manga-tag="${esc(tag.id)}">${esc(tag.label)} ${icon('close',12)}</button>`).join('')}<button class="text-link" data-clear-manga-tags>Сбросить жанры</button></div>`:''}
    <div class="filter-groups">${tagsHtml}</div>
    <div class="filter-group"><b>Цвет</b><p class="filter-hint">Цветные и чёрно-белые релизы помечаются тегами источника.</p><div class="filter-segments">${colorHtml}</div></div>
    <div class="filter-group"><b>Формат</b><p class="filter-hint">Манхва и вебтуны — длинные вертикальные полосы, ранобэ — текстовые издания.</p><div class="filter-segments">${formatHtml}</div></div>
    <div class="modal-footer"><button class="text-link" data-clear-manga-filters>Сбросить всё</button><button class="primary-btn" data-apply-manga-filters>Показать ${selected.size?`${selected.size} жанр${selected.size===1?'':'а'} и фильтры`:'результаты'}</button></div>
  </section></div>`;
}

/** Query used for an in-app source search of a title. */
function sourceSearchQuery(item) {
  return item?.russianTitle || item?.title || '';
}

/**
 * «Найти вручную» block for the title page and the player.
 *
 * Buttons only ever start a search inside the app: there is no href and no
 * window.open, so nothing can drop the user on a streaming site.
 */
function sourceSearchBlock(item, { bare = false } = {}) {
  const plan = buildWatchPlan(item, { providerLinks: state.providerLinks });
  const query = sourceSearchQuery(item);
  if (!plan.search.length) return '';
  // Results belong to the card that started them: another title must not show
  // the previous title's finds.
  const search = state.sourceSearch.queryKey === item.id ? state.sourceSearch : { source: '', query, queryKey: item.id, status: 'idle', items: [], message: '', error: '' };
  const chips = plan.search.map(entry => `<button class="watch-link subtle source-search-chip ${search.source === entry.name ? 'is-active' : ''}" type="button" data-source-search="${esc(entry.name)}">${esc(entry.name)}${entry.inApp ? '' : ' · нет открытого API'}</button>`).join('');
  let result = '';
  if (search.status === 'loading') {
    result = `<div class="tmdb-loading"><span class="loader"></span>Ищем «${esc(search.query)}» в ${esc(search.source)} внутри приложения…</div>`;
  } else if (search.status === 'done' && search.items.length) {
    result = `<div class="source-results">${search.items.map(found => `<button class="source-result" type="button" data-source-open="${esc(found.id)}">
      ${found.cover ? `<img src="${esc(safeUrl(found.cover))}" alt="" loading="lazy">` : '<span class="source-result-cover">▶</span>'}
      <span class="source-result-copy"><b>${esc(found.russianTitle || found.title)}</b><small>${esc([found.year, found.type || found.format, found.episodes && found.episodes !== 'Видео' ? found.episodes : ''].filter(Boolean).join(' · '))}</small></span>
      ${icon('play',15)}</button>`).join('')}</div>`;
  } else if (search.status === 'done' || search.status === 'empty') {
    result = `<p class="source-search-note">${esc(search.message || `${search.source} ничего не нашёл по «${search.query}».`)}</p>`;
  } else if (search.status === 'error' || search.status === 'needs-key' || search.status === 'unsupported') {
    result = `<p class="source-search-note">${esc(search.message)}</p>`;
  }
  const inner = `<div class="watch-links">${chips}</div>${result}
    <p class="source-search-footnote">Поиск выполняется в самом приложении, без перехода на сторонние сайты.</p>`;
  if (bare) return inner;
  return `<section class="title-block source-search-block"><div class="title-block-head"><span class="modal-overline">НАЙТИ ВРУЧНУЮ · ВНУТРИ ПРИЛОЖЕНИЯ</span><small>поиск по «${esc(query)}»</small></div>${inner}</section>`;
}

async function runSourceSearch(item, source) {
  const query = sourceSearchQuery(item);
  const token = Symbol('source-search');
  state.sourceSearchToken = token;
  state.sourceSearch = { source, query, queryKey: item.id, status: 'loading', items: [], message: '', error: '' };
  render();
  let vkAccessToken = '';
  if (source === 'VK Видео') {
    try { vkAccessToken = await getVkAccessToken(); } catch { vkAccessToken = ''; }
  }
  const result = await searchSource(source, query, { youtubeApiKey: state.settings.youtubeApiKey, vkAccessToken });
  if (state.sourceSearchToken !== token) return;
  const statuses = { ok: 'done', empty: 'done', 'needs-key': 'needs-key', unsupported: 'unsupported', error: 'error' };
  state.sourceSearch = { source, query, queryKey: item.id, status: statuses[result.status] || 'done', items: result.items || [], message: result.message || '', error: result.status === 'error' ? result.message : '' };
  render();
}

/** Opens a source-search hit in the player or reader — still inside the app. */
function openSourceResult(id) {
  const found = state.sourceSearch.items.find(entry => entry.id === id);
  if (!found) return;
  state.sourceSearch = { source: '', query: '', queryKey: '', status: 'idle', items: [], message: '', error: '' };
  if (found.mediaType === 'MANGA') { state.modal = { type: 'title', item: found }; render(); return; }
  state.modal = { type: 'watch', item: found };
  state.providerLinks = [];
  state.providerStatus = 'done';
  state.player = { itemId: found.id, episodeIndex: 0, source: found.source === 'RuTube' ? 'RuTube' : found.source || '', status: 'idle', error: '', title: found.title || '', qualities: [] };
  state.fallbackEpisodes = [];
  saveProgressEntry(found.id);
  render();
}

/**
 * Full title page instead of the old pop-up.
 *
 * The owner's reference is a streaming-app title screen: a wide header with the
 * trailer playing muted in the background, a loudspeaker to toggle its sound,
 * and everything else — play button, streaming links, relations — on the page
 * itself rather than in a small dialog over a dimmed catalogue.
 */
function titlePage(item){
  const t=item;
  const backdrop=safeUrl(t.banner)||safeUrl(t.cover);
  const trailer=trailerUrl(t);
  const related=t.relations||[];
  const plan=buildWatchPlan(t,{providerLinks:state.providerLinks});
  const tmdb=state.tmdbProviders.get(t.id);
  const tmdbPending=!tmdb&&Boolean(t.tmdbId||t.malId||t.anilistId);
  const progress=state.progress.find(entry=>entry.id===t.id);
  const isManga=t.mediaType==='MANGA';
  const saved=state.saved.has(t.id);
  const meta=[t.year,t.type,countLabel(t),(t.genres||[]).slice(0,3).join(' · ')].filter(value=>value&&value!=='—');
  const tmdbBlock=tmdb?.available&&tmdb.official.length?`<section class="title-block"><div class="title-block-head"><span class="modal-overline">СТРИМИНГ В РЕГИОНЕ ${esc(tmdb.region)}</span><small>TMDB / JustWatch</small></div><div class="watch-links">${tmdb.official.map(link=>`<a class="watch-link" href="${esc(safeUrl(link.url))}" target="_blank" rel="noreferrer">${esc(link.name)}<small>${esc(link.kind)}</small></a>`).join('')}</div></section>`:'';
  const officialBlock=plan.official.length?`<section class="title-block"><div class="title-block-head"><span class="modal-overline">ОФИЦИАЛЬНО ДОСТУПНО</span><small>${plan.official.length}</small></div><div class="watch-links">${plan.official.map((link,index)=>`<div class="watch-link-row"><button class="watch-link" type="button" data-provider-play="${index}">${esc(link.name)}<small>${esc(link.origin||'')}</small></button><a class="watch-open" href="${esc(safeUrl(link.url))}" target="_blank" rel="noreferrer" aria-label="Открыть в браузере">↗</a></div>`).join('')}</div></section>`:'';
  const searchBlock=sourceSearchBlock(t);
  const relationsBlock=`<section class="title-block"><div class="title-block-head"><span class="modal-overline">СВЯЗИ ИЗ ANILIST</span><a class="relation-note" target="_blank" rel="noreferrer" href="${esc(safeUrl(t.url))}">Карточка источника ↗</a></div>${related.length?`<div class="title-relations">${related.slice(0,8).map(r=>`<a class="relation-card" href="${esc(safeUrl(r.url))}" target="_blank" rel="noreferrer">${r.image?`<img class="relation-cover" src="${esc(safeUrl(r.image))}" alt="" loading="lazy">`:`<span class="relation-icon manga-icon">${icon('book',19)}</span>`}<span><small>${esc(r.relation)} · ${esc(r.kind)}</small><b>${esc(r.title)}</b></span>${icon('chevron',16)}</a>`).join('')}</div>`:`<p class="relation-note">Связанные издания для этой карточки AniList не сообщает.</p>`}</section>`;
  const resume=progress?.episode?`<p class="title-resume">${icon('play',13)} Вы остановились на серии ${esc(String(progress.episode))}</p>`:'';
  const trailerButton=trailer?`<button class="title-sound ${state.titleTrailerSound?'on':''}" data-title-sound aria-pressed="${state.titleTrailerSound}" aria-label="${state.titleTrailerSound?'Выключить звук трейлера':'Включить звук трейлера'}">${state.titleTrailerSound?icon('volume',20):icon('mute',20)}</button>`:'';
  const background=trailer
    ? `<div class="title-stage">${state.titleTrailerSound
        ? `<iframe class="title-trailer" src="${esc(trailer)}${trailer.includes('?')?'&':'?'}autoplay=1&mute=0&controls=0&modestbranding=1&rel=0&playsinline=1" title="Трейлер" allow="autoplay; encrypted-media; picture-in-picture" referrerpolicy="strict-origin-when-cross-origin"></iframe>`
        : `<iframe class="title-trailer is-muted" src="${esc(trailer)}${trailer.includes('?')?'&':'?'}autoplay=1&mute=1&controls=0&modestbranding=1&rel=0&playsinline=1&loop=1" title="Трейлер без звука" allow="autoplay; encrypted-media; picture-in-picture" referrerpolicy="strict-origin-when-cross-origin"></iframe>`}</div>`
    : backdrop?`<div class="title-stage is-poster" style="--title-image:url('${esc(backdrop)}')"></div>`:'';
  return `<div class="title-page" data-title-page>
    <header class="title-hero ${trailer?'has-trailer':''}">
      ${background}
      <div class="title-veil"></div>
      <div class="title-topbar">
        <button class="title-round" data-title-close aria-label="Назад">${icon('back',22)}</button>
        ${trailerButton}
      </div>
      <div class="title-hero-copy">
        <span class="title-kicker">${esc(t.source||'AniStream')} · ${esc(t.year)}</span>
        <h1>${esc(t.russianTitle||t.title)}</h1>
        ${t.russianTitle&&t.title!==t.russianTitle?`<p class="title-alt">${esc(t.title)}</p>`:''}
        <div class="title-meta"><span class="title-rating">${icon('star',13)} ${esc(t.rating)}</span>${meta.map(value=>`<span>${esc(value)}</span>`).join('<i></i>')}</div>
        <div class="title-actions">
          <button class="primary-btn title-play" data-watch="${esc(t.id)}">${icon(isManga?'book':'play',18)} ${isManga?'Читать в приложении':t.playable||t.anilibriaId?'Смотреть в приложении':'Найти и смотреть'}</button>
          <button class="secondary-btn" data-save="${esc(t.id)}">${icon('heart',17)} ${saved?'В избранном':'В избранное'}</button>
          <button class="secondary-btn" data-trailer="${esc(t.id)}">${icon('play',15)} Трейлер</button>
        </div>
        ${resume}
      </div>
    </header>
    <main class="title-body">
      <section class="title-block"><div class="title-block-head"><span class="modal-overline">ОПИСАНИЕ</span></div><p class="title-description">${esc(t.description||'Описание пока не заполнено источником.')}</p></section>
      ${officialBlock}${tmdbBlock}
      ${tmdbPending?`<div class="tmdb-loading"><span class="loader"></span>Проверяем стриминг в регионе ${esc((state.settings.region||'RU').toUpperCase())}…</div>`:''}
      ${relationsBlock}${searchBlock}
      <p class="title-footnote"><span class="live-dot"></span>Метаданные: ${esc(t.source||'AniStream')} · контент открывается у правообладателя</p>
    </main>
  </div>`;
}

function renderModal() {
  const m=state.modal;
  if (!m) return '';
  if (m.type==='reader') return readerScreen(m.item);
  if (m.type==='manga-filters') return mangaFilterSheet();
  if (m.type==='filters') {
    const genreLabels={Action:'Экшен',Adventure:'Приключения',Comedy:'Комедия',Drama:'Драма',Fantasy:'Фэнтези',Horror:'Ужасы',Mystery:'Детектив',Romance:'Романтика','Sci-Fi':'Фантастика','Slice of Life':'Повседневность',Sports:'Спорт',Supernatural:'Сверхъестественное',Thriller:'Триллер',Psychological:'Психология',Mecha:'Меха',Music:'Музыка',Historical:'Историческое',School:'Школа',Magic:'Магия'};
    const known=['Action','Adventure','Comedy','Drama','Fantasy','Horror','Mystery','Romance','Sci-Fi','Slice of Life','Sports','Supernatural','Thriller','Psychological','Mecha','Music','Historical','School','Magic'];
    const genres=[...new Set([...known,...state.items.flatMap(item=>item.genres||[])])].sort((a,b)=>(genreLabels[a]||a).localeCompare(genreLabels[b]||b,'ru'));
    const years=[...new Set([...state.items.map(item=>String(item.year)).filter(year=>/^\d{4}$/.test(year)),...Array.from({length:37},(_,i)=>String(new Date().getFullYear()-i))])].sort((a,b)=>Number(b)-Number(a));
    return `<div class="modal-backdrop" data-dismiss><section class="modal catalog-filter-modal" role="dialog" aria-modal="true" aria-labelledby="filter-heading"><div class="modal-head"><div><div class="modal-overline">ТОЧНЫЙ ПОИСК ПО КАТАЛОГУ</div><h2 id="filter-heading">Фильтры</h2></div><button class="close-btn" data-close aria-label="Закрыть">${icon('close')}</button></div><p class="filter-modal-intro">Выбери жанр, год и рейтинг — название вводить не нужно.</p><div class="filter-fields"><label><span>Жанр</span><select id="catalog-genre"><option value="">Любой жанр</option>${genres.map(genre=>`<option value="${esc(genre)}" ${state.genreFilter===genre?'selected':''}>${esc(genreLabels[genre]||genre)}</option>`).join('')}</select></label><label><span>Год выпуска</span><select id="catalog-year"><option value="">Любой год</option>${years.map(year=>`<option value="${esc(year)}" ${state.yearFilter===year?'selected':''}>${esc(year)}</option>`).join('')}</select></label><label><span>Минимальный рейтинг</span><select id="catalog-rating">${[['0','Любой рейтинг'],['6','6+'],['7','7+'],['8','8+'],['9','9+']].map(([value,label])=>`<option value="${value}" ${String(state.minRating)===value?'selected':''}>${label}</option>`).join('')}</select></label></div><div class="filter-modal-note">Фильтрация применяется к уже загруженным карточкам. Нажми «Загрузить ещё», чтобы проверить следующие страницы.</div><div class="modal-footer"><button class="text-link" data-clear-catalog-filters>Сбросить фильтры</button><button class="primary-btn" data-apply-catalog-filters>Показать результаты</button></div></section></div>`;
  }
  if (m.type==='settings') {
  if (m.type==='settings') return `<div class="modal-backdrop" data-dismiss><section class="modal settings-modal" role="dialog" aria-modal="true"><div class="modal-head"><div><div class="modal-overline">ПЕРСОНАЛИЗАЦИЯ</div><h2>Настройки</h2></div><button class="close-btn" data-close>${icon('close')}</button></div>${settingsSectionBody()}<div class="modal-footer"><button class="text-link" data-reset>Сбросить настройки</button><button class="primary-btn" data-close>Готово</button></div></section></div>`;
  }
  if (m.type==='age') return `<div class="modal-backdrop"><section class="modal age-modal" role="dialog" aria-modal="true"><button class="close-btn age-close" data-close>${icon('close')}</button><div class="age-icon">18<span>+</span></div><div class="modal-overline">ПОДТВЕРЖДЕНИЕ ВОЗРАСТА</div><h2>Вам уже исполнилось 18 лет?</h2><p>Откроется только метаданный раздел AniList, помеченный как 18+. Видеофайлы и изображения для взрослых AniStream не загружает. Карточки останутся размытыми, если включена соответствующая настройка.</p><div class="age-actions"><button class="secondary-btn" data-close>Нет, вернуться</button><button class="primary-btn" data-confirm-age>Да, мне есть 18</button></div><small>Доступ можно в любой момент отключить в настройках.</small></section></div>`;
  if (m.type==='title') return titlePage(m.item);
  if (m.type==='watch') {
    const t=m.item;
    const isVideoResult=t.mediaType==='VIDEO';
    const plan=buildWatchPlan(t,{providerLinks:state.providerLinks});
    const player=state.player;
    const embedUrl=player.embedUrl||'';
    const episodes=t.episodeList||[];
    const currentEpisode=episodes[player.episodeIndex]||null;
    const isMangaCard=t.mediaType==='MANGA';
    const inApp=Boolean(episodes.length)||isMangaCard;
    const title=t.russianTitle||t.title;

    const rutubeFirst = inApp && player.source==='RuTube';
    const controls = isMangaCard?'':inApp&&!rutubeFirst?`<div class="episode-bar" role="listbox" aria-label="Серии">${episodes.map((episode,index)=>`<button class="episode-chip ${index===player.episodeIndex?'selected':''} ${episode.hls?'':'is-missing'}" data-episode-index="${index}" ${episode.hls?'':'disabled title="Для этой серии нет прямой ссылки"'}>${episode.number}${episode.quality?`<small>${esc(episode.quality)}</small>`:''}</button>`).join('')}</div>`:'';
    const playerState = isMangaCard?'':player.status==='loading'?'<div class="player-status"><span class="loader"></span>Загружаем серию…</div>':player.status==='error'?`<div class="provider-error">${esc(player.error)}</div>`:'';
    // Whatever actually feeds the stage is what the line says: with RuTube
    // picked, an "AniLibria" caption above AniLibria episodes was a lie.
    const activeSource=player.source||(embedUrl?'RuTube':'');
    const sourceName=activeSource==='RuTube'?'RuTube':activeSource||'AniLibria';
    const sourceLine = inApp?`<div class="player-source-line"><span class="live-dot"></span>Встроенный плеер · ${esc(sourceName)}${sourceName==='AniLibria'&&t.voice?.length?` · ${esc(t.voice.join(', '))}`:''}${currentEpisode&&sourceName==='AniLibria'?` · серия ${currentEpisode.number}`:''}</div>`:'';

    const fallback = (state.fallbackEpisodes||[]).filter(video=>video.videoEmbedUrl);
    // Said out loud, so nobody wonders why the built-in player is not AniLibria.
    const pickedNote = state.playSource==='RuTube'
      ? `<div class="watch-block"><div class="watch-heading"><span class="modal-overline">ИСТОЧНИК ВЫБРАН В КАТАЛОГЕ</span><small>RuTube</small></div><p class="relation-note">Плеер остаётся на RuTube: серии ниже открываются внутри приложения. AniLibria не подставляется вместо выбранного источника.</p></div>`
      : '';
    const fallbackSection = pickedNote + (fallback.length?`<div class="watch-block"><div class="watch-heading"><span class="modal-overline">СЕРИИ НА RUTUBE · ВНУТРИ ПРИЛОЖЕНИЯ</span><small>${fallback.length}</small></div><div class="rutube-grid">${fallback.map(video=>`<button class="rutube-card" type="button" data-rutube-embed="${esc(video.videoEmbedUrl)}" data-rutube-title="${esc(video.title||'')}">${video.cover?`<img src="${esc(safeUrl(video.cover))}" alt="" loading="lazy">`:'<span class="rutube-placeholder">▶</span>'}<span class="rutube-title">${esc(video.title||'Видео RuTube')}</span><small>${esc(video.episodes||'')}</small></button>`).join('')}</div></div>`:'');
    const providerState=state.providerStatus==='loading'?'<div class="provider-loading"><span class="loader"></span>Ищем официальные страницы…</div>':state.providerStatus==='error'?`<div class="provider-error">${esc(state.providerError)}</div>`:'';
    const officialSection=plan.official.length?`<details class="watch-block collapsible" ${inApp?'':'open'}><summary><span class="modal-overline">ОФИЦИАЛЬНЫЕ СТРАНИЦЫ</span><small>${plan.official.length}</small></summary><div class="watch-links">${plan.official.map((link,index)=>`<div class="watch-link-row"><button class="watch-link" type="button" data-provider-play="${index}">${esc(link.name)}<small>${esc([link.subs.length?`субтитры: ${link.subs.join(', ')}`:'',link.dubs.length?`дубляж: ${link.dubs.join(', ')}`:''].filter(Boolean).join(' · ')||link.origin)}</small></button><a class="watch-open" href="${esc(safeUrl(link.url))}" target="_blank" rel="noreferrer" aria-label="Открыть ${esc(link.name)} в браузере">↗</a></div>`).join('')}</div></details>`:'';
    const platformSection=plan.search.length?`<details class="watch-block collapsible" open><summary><span class="modal-overline">НАЙТИ ВРУЧНУЮ · ВНУТРИ ПРИЛОЖЕНИЯ</span><small>поиск по «${esc(title)}»</small></summary>${sourceSearchBlock(t,{bare:true})}</details>`:'';

    const floating=Boolean(player.floating);
    // Quality switch: a device that refuses 1080p can still play the same
    // episode in 720p/480p without leaving the player.
    const variants=(currentEpisode?.variants||[]).filter(variant=>variant.url);
    const qualityBar=variants.length>1?`<div class="quality-bar" role="group" aria-label="Качество">${variants.map(variant=>`<button class="quality-chip ${variant.url===currentEpisode.hls?'selected':''}" data-quality="${esc(variant.url)}">${esc(variant.quality)}</button>`).join('')}</div>`:'';
    const floatingButton=isMangaCard?'':`<button class="text-link floating-btn" data-float>${floating?'Закрепить в окне':'Плавающий плеер (PiP)'}</button>`;
    return `<div class="modal-backdrop ${floating?'is-floating':''}" data-dismiss><section class="modal player-modal ${floating?'player-floating':''}" role="dialog" aria-modal="true"><div class="player-top"><span class="player-brand">${icon('play',16)} AniStream <i>·</i> ${esc(title)}</span>${floatingButton}<button class="close-btn" data-close>${icon('close')}</button></div>
      ${isVideoResult?'':`${sourceLine}${qualityBar}${controls}${playerState}`}
      ${isMangaCard?'':`<div class="owned-player"><div id="player-stage" class="player-stage"></div><div id="media-embed" class="media-embed" ${(t.videoEmbedUrl||embedUrl)?'style="display:block"':''}>${(embedUrl||t.videoEmbedUrl)?`<iframe src="${esc(safeUrl(embedUrl||t.videoEmbedUrl))}" title="${esc(t.title)}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`:''}</div>${inApp?'':`<div class="owned-player-empty ${(t.videoEmbedUrl||embedUrl)?'is-hidden':''}"><span>${icon('play',28)}</span><b>${isVideoResult?'Видео-карточка':'Плеер AniStream'}</b><small>${isVideoResult?'Открой карточку, чтобы воспроизвести видео внутри приложения':'Выбери серию выше, если она доступна, или открой источник'}</small></div>`}</div>`}
      ${fallbackSection}${officialSection}${platformSection}
      </section></div>`;
  }
  if (m.type==='trailer') {
    const t=m.item, embed=trailerUrl(t), youtube='https://www.youtube.com/results?search_query='+encodeURIComponent(`${t.title} official trailer`);
    return `<div class="modal-backdrop" data-dismiss><section class="modal trailer-modal"><button class="close-btn trailer-close" data-close>${icon('close')}</button>${embed?`<div class="trailer-frame"><iframe src="${esc(embed)}" title="Трейлер: ${esc(t.title)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>`:`<div class="trailer-art"><div class="trailer-copy"><span class="modal-overline">ОФИЦИАЛЬНЫЙ ТРЕЙЛЕР</span><h2>${esc(t.title)}</h2><p>У этого источника нет прямого ID видео. Ищем трейлер по названию.</p><a class="primary-btn" target="_blank" rel="noreferrer" href="${esc(youtube)}">${icon('play',16)} Найти на YouTube</a></div></div>`}<div class="trailer-bottom"><span>${esc(t.source)} · метаданные карточки</span><a target="_blank" rel="noreferrer" href="${esc(youtube)}">Открыть YouTube ↗</a></div></section></div>`;
  }
  if (m.type==='info') {
    const content=m.key==='sources'?`<p>AniList/Jikan/Kitsu возвращают метаданные. VK автоматически ищется по категории «аниме» после подключения VK ID; YouTube требует API key. Яндекс Видео и RuTube показаны отдельными разделами, но поиск-карточки через официальный API в этой версии не подключены — мы не подменяем их внешней поисковой страницей. Остальные строки описывают форматы/встраивание, а не автоматический поиск серий; доступ к видео и разрешение iframe контролирует платформа.</p><button class="secondary-btn small source-check-button" data-source-check>Проверить каталоги сейчас</button><div class="source-list">${SOURCE_DETAILS.map(source=>{const health=state.sourceHealth.find(x=>x.name===source.name||x.name.startsWith(source.name));const status=health?.status==='ok'?'Подключён':health?.status==='error'?'Ошибка':health?.status==='skipped'?(/подключ|добав|нужен|нужно/i.test(health.message||'')?'Требуется настройка':/не подключён|не подключено|не интегрирован/i.test(health.message||'')?'Не подключён':'Ограничение источника'):source.group==='player'?source.statusLabel:'Не проверен';const dotClass=health?.status||source.statusClass||'unknown';return `<div class="source-item"><b>${esc(source.name)} <i class="health-dot ${dotClass}"></i></b><em>${esc(status)}</em><span>${esc(health?.message||source.description)}</span>${source.api?`<a target="_blank" rel="noreferrer" href="${esc(source.api)}">API ↗</a>`:''}${source.url&&source.group==='catalog'?`<a target="_blank" rel="noreferrer" href="${esc(source.url)}">Сайт ↗</a>`:''}</div>`}).join('')}</div><p class="source-footnote">Kitsu может сообщить официальную страницу провайдера, но не прямой поток. Воспроизведение внутри приложения возможно, только если провайдер разрешает iframe-встраивание; доступность зависит от региона и аккаунта.</p>`:`<p>Избранное, настройки и отметка подтверждения возраста сохраняются в localStorage на вашем устройстве. Поисковый запрос отправляется в выбранные публичные каталоги, чтобы получить результаты.</p>`;
    return `<div class="modal-backdrop"><section class="modal info-modal"><button class="close-btn" data-close>${icon('close')}</button><div class="modal-overline">ANISTREAM · ПРОЗРАЧНО О ДАННЫХ</div><h2>${m.key==='sources'?'Источники и данные':'Конфиденциальность'}</h2>${content}<button class="primary-btn" data-close>Понятно</button></section></div>`;
  }
  return '';
}
function bind() {
  document.querySelectorAll('[data-page]').forEach(el=>el.addEventListener('click',e=>{
    e.preventDefault(); state.page=el.dataset.page; state.query='';state.sourceFilter='Все источники';
    state.filter=state.page==='manga'?'Манга':state.page==='home'?'Аниме':'Все';
    if (state.page==='saved') { state.loading=false; state.error=''; render(); }
    else loadCatalog(true);
loadRustCore().catch(()=>{});
  loadTmdbFeed();
    window.scrollTo({top:0,behavior:'smooth'});
  }));
  document.querySelectorAll('[data-open]').forEach(el=>el.addEventListener('click',e=>{e.stopPropagation();const item=findItem(el.dataset.open);if(item){if(item.mediaType==='VIDEO'){state.modal={type:'watch',item};state.providerLinks=[];state.providerStatus='done';state.providerError='';state.providerEmbed=null;state.vkSearchOpen=false;saveProgressEntry(item.id);render();}else{state.modal={type:'title',item};state.providerLinks=[];render();loadProviderLinks(item);loadTmdbProviders(item);}}}));
  document.querySelectorAll('[data-save]').forEach(el=>el.addEventListener('click',e=>{e.stopPropagation();toggleSaved(el.dataset.save);}));
  document.querySelectorAll('[data-watch]').forEach(el=>el.addEventListener('click',e=>{e.stopPropagation();const item=findItem(el.dataset.watch);if(item){
    // Manga and light novels open the built-in reader, never the video player.
    if(item.mediaType==='MANGA'){
      state.player={itemId:item.id,episodeIndex:0,source:'',status:'idle',error:'',title:'',qualities:[]};
      state.reader={itemId:item.id,chapters:item.chapters||[],chapterIndex:findChapterIndex(item),pages:[],index:0,loading:!item.chapters?.length,error:'',title:item.title,chrome:true};
      state.modal={type:'reader',item};
      state.readerPanels=null;
      render();
      if(item.chapters?.length)openMangaChapter(item,findChapterIndex(item));else loadMangaChapters(item);
      return;
    }
    const isVideo=item.mediaType==='VIDEO';const previous=state.progress.find(entry=>entry.id===item.id);state.modal={type:'watch',item};state.providerLinks=[];state.providerStatus=isVideo?'done':'loading';state.providerError='';state.providerEmbed=null;state.vkSearchOpen=false;state.player={itemId:item.id,episodeIndex:0,source:'',status:'idle',error:'',title:'',qualities:[]};state.fallbackEpisodes=[];state.playedItemId=item.id;saveProgressEntry(item.id);render();loadProviderLinks(item);loadTmdbProviders(item);
    if(!isVideo){
      const startAt=previous?.lastPosition||0;
      const index=Math.max(0,(previous?.episode||1)-1);
      // A source the user explicitly picked wins over the default AniLibria path:
      // choosing RuTube and then pressing play must open RuTube, not something else.
      const picked=state.playSource;
      if(picked==='RuTube')resolveInAppSource(item,{episodeIndex:index,startAt,preferSource:'RuTube'});
      else if(item.anilibriaId&&picked!=='AniLibria')startAnilibriaPlayback(item,{episodeIndex:index,startAt});
      else resolveInAppSource(item,{episodeIndex:index,startAt});
    }}}));
  document.querySelectorAll('[data-rutube-embed]').forEach(el=>el.addEventListener('click',()=>{
    const video=getPlayerVideo();
    video.pause();video.removeAttribute('src');video.load();
    if(activeHls){activeHls.destroy();activeHls=null;}
    // The embed lives in state so re-rendering cannot wipe the player.
    state.player={...state.player,status:'ready',error:'',source:'RuTube',embedUrl:el.dataset.rutubeEmbed||''};
    render();
  }));

  // ── Profile ────────────────────────────────────────────────────────────────
  document.querySelectorAll('[data-profile-nickname]').forEach(el=>el.addEventListener('input',()=>{
    // Typing updates the preview live, saving is explicit so a half-typed
    // nickname never becomes the stored one.
    state.profile.nickname=sanitizeNickname(el.value);
    const title=document.querySelector('.profile-identity h1');
    if(title)title.textContent=state.profile.nickname||'Без ника';
    state.profileSaved=false;
  }));
  document.querySelectorAll('[data-profile-motto]').forEach(el=>el.addEventListener('input',()=>{
    state.profile.motto=String(el.value||'').slice(0,60);
    state.profileSaved=false;
  }));
  document.querySelectorAll('[data-profile-save]').forEach(el=>el.addEventListener('click',()=>{
    state.profileError='';
    const ok=saveProfile();
    state.profileSaved=ok;
    applyProfileChrome();
    render();
  }));
  document.querySelectorAll('[data-profile-accent]').forEach(el=>el.addEventListener('click',()=>{
    state.profile.accent=el.dataset.profileAccent||'blue';
    saveProfile();applyProfileChrome();render();
  }));
  document.querySelectorAll('[data-profile-dim]').forEach(el=>el.addEventListener('change',()=>{
    state.profile.backgroundDim=Math.max(0,Math.min(90,Number(el.value)||0));
    saveProfile();applyProfileChrome();render();
  }));
  const readImage=(file,kind)=>{
    const check=checkImageFile({type:file?.type||'',size:file?.size||0},{kind});
    if(!check.ok){state.profileError=check.reason;state.profileSaved=false;render();return;}
    const reader=new FileReader();
    reader.onerror=()=>{state.profileError='Не удалось прочитать файл. Выберите картинку поменьше.';render();};
    reader.onload=()=>{
      // A data URL keeps an animated GIF/WebP animated; a canvas round-trip
      // would flatten it to a still frame.
      const value=String(reader.result||'');
      if(kind==='avatar'){state.profile.avatar=value;state.profile.avatarType=file.type||'';}
      else {state.profile.background=value;state.profile.backgroundDim=Math.max(35,state.profile.backgroundDim||62);}
      state.profileError='';
      state.profileSaved=saveProfile();
      applyProfileChrome();
      render();
    };
    reader.readAsDataURL(file);
  };
  document.querySelectorAll('[data-profile-avatar]').forEach(el=>el.addEventListener('change',()=>{
    const file=el.files?.[0];
    if(file)readImage(file,'avatar');
  }));
  document.querySelectorAll('[data-profile-background]').forEach(el=>el.addEventListener('change',()=>{
    const file=el.files?.[0];
    if(file)readImage(file,'background');
  }));
  document.querySelectorAll('[data-profile-avatar-clear]').forEach(el=>el.addEventListener('click',()=>{
    state.profile.avatar='';state.profile.avatarType='';saveProfile();state.profileSaved=true;render();
  }));
  document.querySelectorAll('[data-profile-background-clear]').forEach(el=>el.addEventListener('click',()=>{
    state.profile.background='';saveProfile();applyProfileChrome();state.profileSaved=true;render();
  }));
  document.querySelectorAll('[data-retry-catalog]').forEach(el=>el.addEventListener('click',()=>{state.error='';loadCatalog(true);}));
  document.querySelectorAll('[data-source-search]').forEach(el=>el.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();const item=state.modal?.item;if(item)runSourceSearch(item,el.dataset.sourceSearch);}));
  document.querySelectorAll('[data-source-open]').forEach(el=>el.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();openSourceResult(el.dataset.sourceOpen);}));
  document.querySelectorAll('[data-provider-play]').forEach(el=>el.addEventListener('click',()=>{const link=state.providerLinks[Number(el.dataset.providerPlay)];if(link){state.providerEmbed=link;state.vkSearchOpen=false;render();}}));
  document.querySelectorAll('[data-quality]').forEach(el=>el.addEventListener('click',()=>{
    const item=state.modal?.item,url=el.dataset.quality||'';
    if(!item||!url)return;
    state.player={...state.player,status:'loading',error:''};
    render();
    playStream(url,{title:item.title});
  }));
  document.querySelectorAll('[data-episode-index]').forEach(el=>el.addEventListener('click',()=>{
    const item=state.modal?.item;
    if(!item)return;
    const index=Number(el.dataset.episodeIndex)||0;
    state.player={...state.player,episodeIndex:index};
    const episode=(item.episodeList||[])[index];
    saveProgressEntry(item.id,{episode:episode?.number||index+1});
    if(episode?.hls)playStream(episode.hls,{title:item.title});
    else startAnilibriaPlayback(item,{anilibriaId:item.anilibriaId,episodeIndex:index});
  }));
  document.querySelectorAll('[data-episode]').forEach(el=>el.addEventListener('click',()=>{
    const item=state.modal?.item;
    if(item)saveProgressEntry(item.id,{episode:Number(el.dataset.episode)||0});
  }));
  document.querySelector('[data-vk-search]')?.addEventListener('click',()=>{state.vkSearchOpen=true;state.providerEmbed=null;render();});
  document.querySelectorAll('[data-resume]').forEach(el=>el.addEventListener('click',e=>{
    if(e.target.closest('[data-progress-remove]'))return;
    resumeItem(el.dataset.resume);
  }));
  document.querySelectorAll('[data-progress-remove]').forEach(el=>el.addEventListener('click',e=>{
    e.stopPropagation();
    state.progress=removeProgress(state.progress,el.dataset.progressRemove);
    writeProgress(localStorage,state.progress);render();
  }));
  document.querySelector('[data-clear-progress]')?.addEventListener('click',()=>{
    state.progress=[];writeProgress(localStorage,state.progress);render();
  });
  document.querySelectorAll('[data-trailer]').forEach(el=>el.addEventListener('click',e=>{e.stopPropagation();const item=findItem(el.dataset.trailer);if(item){state.modal={type:'trailer',item};render();}}));
  document.querySelectorAll('[data-settings]').forEach(el=>el.addEventListener('click',()=>{state.modal={type:'settings'};render();}));
  document.querySelectorAll('[data-settings-tab]').forEach(el=>el.addEventListener('click',()=>{state.settingsTab=el.dataset.settingsTab;render();}));
  document.querySelectorAll('[data-clear-cache]').forEach(el=>el.addEventListener('click',()=>{clearCatalogCache();state.catalogCacheInfo='Кэш очищен';render();}));
  document.querySelectorAll('[data-wipe-local]').forEach(el=>el.addEventListener('click',()=>{state.saved.clear();persistSaved();state.progress=[];writeProgress(localStorage,[]);render();}));
  document.querySelector('[data-vk-connect]')?.addEventListener('click',async()=>{
    state.vkAuthStatus='connecting';render();
    try{await connectVk();state.vkConnected=isVkConnected();state.vkAuthStatus='';await loadCatalog(true);}
    catch(error){state.vkConnected=isVkConnected();state.vkAuthStatus=error.message||'Не удалось подключить VK ID.';render();}
  });
  document.querySelector('[data-vk-disconnect]')?.addEventListener('click',async()=>{
    await disconnectVk();state.vkConnected=false;state.vkAuthStatus='';await loadCatalog(true);
  });
  document.querySelectorAll('[data-filter]').forEach(el=>el.addEventListener('click',()=>{
    const filter=el.dataset.filter;
    if(filter==='18+'&&!state.adult){state.pendingFilter='18+';state.modal={type:'age'};render();return;}
    state.page='catalog';state.filter=filter;state.sourceFilter='Все источники';loadCatalog(true);
  }));
  document.querySelectorAll('[data-source-filter]').forEach(el=>el.addEventListener('click',()=>{
    const source=el.dataset.sourceFilter;
    if(el.disabled)return;
    state.page='catalog';state.modal=null;state.sourceFilter=source;
    // Remembered so opening a title keeps playing from the source the user picked
    // instead of silently falling back to AniLibria.
    state.playSource=source;
    if(source==='VK Видео'||source==='YouTube')state.filter='Видео';
    else if(state.filter==='Видео')state.filter='Все';
    loadCatalog(true);
  }));
  document.querySelector('[data-filter-toggle]')?.addEventListener('click',()=>{state.page='catalog';state.modal={type:'filters'};render();});
  document.querySelector('[data-apply-catalog-filters]')?.addEventListener('click',()=>{
    state.genreFilter=document.querySelector('#catalog-genre')?.value||'';
    state.yearFilter=document.querySelector('#catalog-year')?.value||'';
    state.minRating=document.querySelector('#catalog-rating')?.value||'0';
    state.page='catalog';state.modal=null;loadCatalog(true);
  });
  document.querySelector('[data-clear-catalog-filters]')?.addEventListener('click',()=>{
    state.genreFilter='';state.yearFilter='';state.minRating='0';state.modal=null;loadCatalog(true);
  });
  // Full title page: back, trailer sound, and the popup it replaced.
  document.querySelectorAll('[data-title-close]').forEach(el=>el.addEventListener('click',()=>{
    state.modal=null;state.titleTrailerSound=false;if(!state.player.floating)stopPlayback();render();
  }));
  document.querySelectorAll('[data-title-sound]').forEach(el=>el.addEventListener('click',()=>{
    state.titleTrailerSound=!state.titleTrailerSound;render();
  }));
  document.querySelectorAll('[data-manga-filters]').forEach(el=>el.addEventListener('click',()=>{
    state.page=state.page==='manga'?'manga':'catalog';
    state.modal={type:'manga-filters'};
    render();
    // The genre list is fetched when the sheet opens, not on page load.
    ensureMangaTags();
  }));
  document.querySelectorAll('[data-manga-tag]').forEach(el=>el.addEventListener('click',()=>{
    const id=el.dataset.mangaTag;
    const set=new Set(state.mangaGenres);
    if(set.has(id))set.delete(id);else set.add(id);
    state.mangaGenres=[...set];
    render();
  }));
  document.querySelector('[data-clear-manga-tags]')?.addEventListener('click',()=>{state.mangaGenres=[];render();});
  document.querySelectorAll('[data-manga-color]').forEach(el=>el.addEventListener('click',()=>{
    state.mangaColor=el.dataset.mangaColor||'';render();
  }));
  document.querySelectorAll('[data-manga-format]').forEach(el=>el.addEventListener('click',()=>{
    state.mangaFormat=el.dataset.mangaFormat||'';render();
  }));
  document.querySelector('#manga-tag-search')?.addEventListener('input',event=>{
    state.mangaTagQuery=event.target.value;
    const cursor=event.target.selectionStart;
    render();
    const next=document.querySelector('#manga-tag-search');
    if(next){next.focus();try{next.setSelectionRange(cursor,cursor);}catch{}}
  });
  document.querySelector('[data-clear-tag-search]')?.addEventListener('click',()=>{state.mangaTagQuery='';render();});
  document.querySelector('[data-apply-manga-filters]')?.addEventListener('click',()=>{
    state.modal=null;
    if(state.page!=='manga'&&!['Манга','Ранобэ'].includes(state.filter))state.page='manga';
    // Browsing by genre is a catalogue request, not a title search: a leftover
    // query would filter the results down to nothing.
    state.query='';
    loadCatalog(true);
  });
  document.querySelector('[data-clear-manga-filters]')?.addEventListener('click',()=>{
    state.mangaGenres=[];state.mangaColor='';state.mangaFormat='';state.mangaTagQuery='';
    state.modal=null;loadCatalog(true);
  });
  document.querySelectorAll('[data-adult]').forEach(el=>el.addEventListener('click',()=>{if(state.adult){state.adult=false;localStorage.setItem(STORE.adult,'false');if(state.filter==='18+')state.filter='Все';state.modal=null;loadCatalog(true);}else{state.pendingFilter='18+';state.modal={type:'age'};render();}}));
  document.querySelector('[data-confirm-age]')?.addEventListener('click',()=>{state.adult=true;localStorage.setItem(STORE.adult,'true');state.filter=state.pendingFilter||'18+';state.sourceFilter='Все источники';state.page='catalog';state.modal=null;loadCatalog(true);});
  document.querySelectorAll('[data-close]').forEach(el=>el.addEventListener('click',()=>{state.modal=null;state.readerPanels=null;if(!state.player.floating)stopPlayback();render();}));
  document.querySelectorAll('[data-dismiss]').forEach(el=>el.addEventListener('click',e=>{if(e.target===el){state.modal=null;if(!state.player.floating)stopPlayback();render();}}));
  document.querySelectorAll('[data-toggle]').forEach(el=>el.addEventListener('click',()=>{const key=el.dataset.toggle;state.settings[key]=!state.settings[key];saveSettings();render();}));
  document.querySelectorAll('[data-setting]').forEach(el=>el.addEventListener('change',()=>{state.settings[el.dataset.setting]=el.value;saveSettings();if(el.dataset.setting==='theme')applyTheme();if(el.dataset.setting==='region'){state.tmdbProviders.clear();state.modal=null;loadTmdbFeed();}render();}));
  document.querySelector('[data-reset]')?.addEventListener('click',()=>{state.settings={autoplay:false,quality:'Авто',theme:'Тёмная',blur:true,notifications:true,youtubeApiKey:''};state.adult=false;localStorage.setItem(STORE.adult,'false');saveSettings();state.filter='Все';state.sourceFilter='Все источники';state.genreFilter='';state.yearFilter='';state.minRating='0';loadCatalog(true);});
  document.querySelectorAll('[data-clear]').forEach(el=>el.addEventListener('click',()=>{state.query='';loadCatalog(true);}));
  document.querySelector('[data-reset-search]')?.addEventListener('click',()=>{state.query='';state.filter='Все';state.sourceFilter='Все источники';state.genreFilter='';state.yearFilter='';state.minRating='0';loadCatalog(true);});
  document.querySelector('[data-retry]')?.addEventListener('click',()=>loadCatalog(true));
  document.querySelector('[data-load-more]')?.addEventListener('click',()=>loadCatalog(false));
  document.querySelector('[data-source-check]')?.addEventListener('click',()=>loadCatalog(true));
  document.querySelector('[data-check-updates]')?.addEventListener('click',runUpdateCheck);
  document.querySelector('[data-install-update]')?.addEventListener('click',installLatestUpdate);
  document.querySelector('[data-player-form]')?.addEventListener('submit',e=>{
    e.preventDefault(); playProvidedMedia();
  });
  document.querySelector('[data-reader-files]')?.addEventListener('change',loadLocalManga);
  if(state.modal?.type==='watch')bindPlayerProgress(state.modal.item);
  document.querySelectorAll('[data-reader-step]').forEach(el=>el.addEventListener('click',()=>stepReader(Number(el.dataset.readerStep))));
  document.querySelectorAll('[data-reader-chapter]').forEach(el=>el.addEventListener('click',()=>{
    const item=state.modal?.item;
    if(!item||el.disabled)return;
    openMangaChapter(item,Math.max(0,Number(el.dataset.readerChapter)||0));
  }));
  document.querySelectorAll('[data-reader-retry],[data-reader-reload]').forEach(el=>el.addEventListener('click',()=>{
    const item=state.modal?.item;
    if(!item)return;
    if(el.dataset.readerReload||!item.chapters?.length)loadMangaChapters(item);
    else openMangaChapter(item,state.reader.chapterIndex||0);
  }));
  document.querySelectorAll('[data-reader-close]').forEach(el=>el.addEventListener('click',()=>{
    state.modal=null;
    state.readerPanels=null;
    state.reader={...state.reader,pages:[],chapter:null};
    pageLoader={chapterId:'',done:new Set(),failed:new Set(),pending:new Set()};
    releasePageImages();
    render();
  }));
  document.querySelectorAll('[data-reader-settings]').forEach(el=>el.addEventListener('click',e=>{
    e.stopPropagation();
    state.readerPanels=state.readerPanels?.settings?null:{settings:true};
    render();
  }));
  document.querySelectorAll('[data-reader-chapters]').forEach(el=>el.addEventListener('click',e=>{
    e.stopPropagation();
    state.readerPanels=state.readerPanels?.chapters?null:{chapters:true};
    render();
  }));
  document.querySelectorAll('[data-reader-zoom]').forEach(el=>el.addEventListener('click',()=>{
    state.settings.readerZoom=el.dataset.readerZoom;saveSettings();render();
  }));
  document.querySelectorAll('[data-reader-order]').forEach(el=>el.addEventListener('click',()=>{
    state.settings.readerRtl=el.dataset.readerOrder==='rtl';saveSettings();render();
  }));
  document.querySelectorAll('[data-reader-theme]').forEach(el=>el.addEventListener('click',()=>{
    state.readerTheme=el.dataset.readerTheme==='light'?'light':'dark';
    saveReaderTheme();
    render();
  }));
  document.querySelector('[data-reader-panel-close]')?.addEventListener('click',e=>{
    e.stopPropagation();
    state.readerPanels=null;
    render();
  });
  // A tap on the pages toggles the floating chrome, like the reference reader.
  document.querySelector('[data-reader-scroll]')?.addEventListener('click',e=>{
    if(e.target.closest('button,a,input,label'))return;
    toggleReaderChrome();
  });
  const readerView=document.querySelector('[data-reader-view]');
  readerView?.addEventListener('keydown',e=>{
    if(e.key==='ArrowRight'){e.preventDefault();stepReader(state.settings.readerRtl?-1:1);}
    if(e.key==='ArrowLeft'){e.preventDefault();stepReader(state.settings.readerRtl?1:-1);}
  });
  bindReaderScroll();
  bindPageImages();
  document.querySelector('[data-reader-scroll]')?.addEventListener('error',e=>{
    const img=e.target;
    if(!(img instanceof HTMLImageElement)||img.dataset.fallbackUsed)return;
    // A page host can be down; the fallback keeps the <img> retry alive.
    const fallback=pageFallbackUrl({url:img.getAttribute('src')||''});
    if(fallback&&fallback!==img.src){img.dataset.fallbackUsed='1';img.src=fallback;}
  },true);
  document.querySelectorAll('[data-float]').forEach(el=>el.addEventListener('click',async()=>{
    if(!state.player.floating){await enterFloatingPlayer();if(!state.modal&&state.player.itemId){const item=findItem(state.player.itemId);if(item){state.modal={type:'watch',item};}}
    } else {await leaveFloatingPlayer();}
    if(!document.pictureInPictureElement){state.floatingFocused=true;}
    render();
  }));
  document.querySelector('[data-resume-last]')?.addEventListener('click',()=>{
    if(!state.player.itemId)return;
    const item=findItem(state.player.itemId);
    if(!item)return;
    state.modal={type:'watch',item};render();
    if(item.mediaType==='MANGA')openMangaChapter(item,findChapterIndex(item));
    else if(item.episodeList?.length)playStream(item.episodeList[state.player.episodeIndex||0]?.hls,{title:item.title});
  });
  document.querySelectorAll('[data-float-close]').forEach(el=>el.addEventListener('click',()=>{stopPlayback();render();}));
  document.querySelectorAll('[data-info]').forEach(el=>el.addEventListener('click',e=>{e.preventDefault();state.modal={type:'info',key:el.dataset.info};render();}));
  const input=document.querySelector('#search');
  input?.addEventListener('input',e=>{state.query=e.target.value;
    // Stay on the manga shelf when the query is typed there: forcing filter
    // 'Все' sent a manga search to AniList/Jikan/Kitsu, which cannot be read.
    if(!wantsManga()){state.page='catalog';state.filter='Все';}
    state.searchPending=true;state.error='';render();clearTimeout(searchTimer);searchTimer=setTimeout(()=>loadCatalog(true),450);});
}
// ── Reader ────────────────────────────────────────────────────────────────────
/** Opens a Remanga chapter inside the built-in reader. */
/**
 * The reader is one continuous strip, so the current page is whatever is on
 * screen. This follows the scroll: it updates the counter, the progress bar and
 * remembers the position, so reopening a chapter returns to the same place.
 */
/**
 * Hides/shows the floating controls without re-rendering the strip: a full
 * re-render would rebuild the images and lose the scroll position.
 */
function toggleReaderChrome(){
  const screen=document.querySelector('[data-reader-view]');
  if(!screen)return;
  const hidden=screen.classList.toggle('chrome-off');
  screen.classList.toggle('chrome-on',!hidden);
  state.reader.chrome=!hidden;
  screen.querySelectorAll('.reader-top,.reader-bottom').forEach(el=>{
    if(hidden)el.setAttribute('hidden','');else el.removeAttribute('hidden');
  });
}

/**
 * Loads reader pages as real images.
 *
 * Each page is a fixed-size placeholder first, so the strip has its full height
 * immediately and the counter/scroll position make sense. Images are then
 * attached a window at a time, nearest to the current position first: a
 * 200-page chapter no longer fires 200 simultaneous requests.
 *
 * In the APK the bytes come through native networking (`resolvePageImage`),
 * because the page nodes do not allow CORS and the webview would keep them
 * blank — that was the reader showing only "Конец главы".
 */
const PAGE_WINDOW=6;
let pageLoader={chapterId:'',done:new Set(),failed:new Set(),pending:new Set()};

/**
 * Locks a loaded page to the artwork's own height.
 *
 * Before this ran, every page reserved a guessed ratio, so a page shorter than
 * the screen left a black band before the next one — the strip looked broken
 * while scrolling. Once the real size is known the box is exactly as tall as
 * the image and the pages form one continuous ribbon.
 */
function measurePage(figure,image){
  if(!image.naturalWidth||!image.naturalHeight)return;
  const apply=()=>{
    const width=figure.clientWidth||image.clientWidth;
    if(!width)return;
    const height=Math.round(width*(image.naturalHeight/image.naturalWidth));
    figure.style.setProperty('--page-h',`${height}px`);
    figure.classList.add('page-measured');
  };
  apply();
  // The box width changes with the reading mode (width / height / original).
  if(typeof ResizeObserver==='function'){
    if(figure.__pageObserver)figure.__pageObserver.disconnect();
    figure.__pageObserver=new ResizeObserver(()=>apply());
    figure.__pageObserver.observe(figure);
  }
}

function attachPageImage(figure,url,mirror,index){
  if(figure.querySelector('img'))return;
  const image=new Image();
  image.className='reader-img';
  image.alt=`Страница ${index+1}`;
  image.decoding='async';
  image.dataset.readerImage='1';
  image.onload=()=>{
    figure.classList.remove('page-loading');
    figure.classList.add('page-ready');
    if(image.naturalWidth&&image.naturalHeight){
      figure.style.setProperty('--page-ratio',(image.naturalHeight/image.naturalWidth).toFixed(4));
      figure.style.setProperty('--page-w',`${image.naturalWidth}px`);
      measurePage(figure,image);
    }
    pageLoader.done.add(index);
    pageLoader.pending.delete(index);
    updateReaderStatus();
  };
  image.onerror=()=>{
    // Remanga needs a Referer for images; the reader resolves bytes natively.
    if(mirror&&image.src!==mirror&&!figure.dataset.mirrorTried){
      figure.dataset.mirrorTried='1';
      image.src=mirror;
      return;
    }
    pageLoader.failed.add(index);
    pageLoader.pending.delete(index);
    figure.classList.remove('page-loading');
    figure.classList.add('page-failed');
    const hint=figure.querySelector('.reader-page-hint');
    if(hint)hint.textContent=`Страница ${index+1} не загрузилась — нажмите, чтобы повторить`;
    updateReaderStatus();
  };
  figure.classList.add('page-loading');
  pageLoader.pending.add(index);
  figure.append(image);
  // Remanga protects images with a Referer check, which a plain <img> cannot
  // send: the bytes are fetched natively with the source's own Referer.
  resolvePageImage(url,{headers:{Referer:IMAGE_REFERER,'User-Agent':MANGA_UA}})
    .then(src=>{ if(image.src!==src)image.src=src; })
    .catch(()=>image.onerror());
}


/**
 * Fills every catalogue card with a cover that actually displays.
 *
 * Two reasons the grid used to show only the first few posters:
 *   • `onerror` was an inline handler, which the WebView's CSP silently drops,
 *     so a rejected cover never advanced to its fallback URL;
 *   • in the APK a poster host answers a bare <img> request with 403 (no
 *     Referer), and only a few images were already in the HTTP cache.
 * Here covers are bound lazily (a card outside the viewport is not downloaded
 * yet) and, in the APK, fetched natively with the host's own Referer.
 */
let coverObserver=null;
let coverObserverRoot=null;
function bindCoverImages(){
  const images=[...document.querySelectorAll('img[data-cover-src]:not([data-cover-bound])')];
  if(!images.length)return;
  const load=img=>{
    img.dataset.coverBound='1';
    const original=img.dataset.coverSrc||'';
    const fallbacks=(img.dataset.coverFallbacks||'').split('|').filter(Boolean);
    const candidates=[original,...fallbacks].filter((url,index,list)=>url&&list.indexOf(url)===index);
    let index=0;
    const attempt=()=>{
      const url=candidates[index++];
      if(!url){img.closest('.poster-art')?.classList.add('cover-failed');img.remove();return;}
      resolveCoverImage(url).then(src=>{img.src=src;img.dataset.coverActive=url;})
        .catch(()=>attempt());
    };
    img.addEventListener('error',attempt);
    attempt();
  };
  if(!nativeCovers()){images.forEach(load);return;}
  if(!('IntersectionObserver' in window)){images.forEach(load);return;}
  if(coverObserverRoot!==undefined&&coverObserverRoot!==document.body){
    coverObserver?.disconnect();
    coverObserver=null;
  }
  coverObserver ||= new IntersectionObserver(entries=>{
    for(const entry of entries){
      if(!entry.isIntersecting)continue;
      coverObserver.unobserve(entry.target);
      load(entry.target);
    }
  },{rootMargin:'300px'});
  // The grid scrolls with the page, not inside a container, so the viewport is
  // the right root; `root === null` means exactly that.
  images.forEach(img=>coverObserver.observe(img));
}

function pumpPageImages(){
  const view=document.querySelector('[data-reader-scroll]');
  if(!view)return;
  const figures=[...view.querySelectorAll('[data-reader-page]')];
  if(!figures.length)return;
  const middle=view.scrollTop+view.clientHeight*0.5;
  const nearest=figures.slice().sort((a,b)=>Math.abs(a.offsetTop-middle)-Math.abs(b.offsetTop-middle));
  // Only a small window is in flight: the next pages are requested by scrolling,
  // so opening a 200-page chapter does not start 200 downloads at once.
  let budget=Math.max(0,PAGE_WINDOW-pageLoader.pending.size);
  for(const figure of nearest){
    if(budget<=0)break;
    const index=Number(figure.dataset.readerPage);
    if(figure.querySelector('img')||pageLoader.done.has(index)||pageLoader.pending.has(index))continue;
    attachPageImage(figure,figure.dataset.pageUrl,figure.dataset.pageMirror,index);
    budget-=1;
  }
  updateReaderStatus();
}

function updateReaderStatus(){
  const badge=document.querySelector('[data-reader-status]');
  if(!badge)return;
  const total=document.querySelectorAll('[data-reader-page]').length;
  const failed=pageLoader.failed.size;
  badge.textContent=failed?`${failed} из ${total} страниц не загрузились`:`Загружаем страницы… ${pageLoader.done.size} / ${total}`;
  badge.hidden=pageLoader.done.size>=total;
}


function bindPageImages(){
  const view=document.querySelector('[data-reader-scroll]');
  if(!view)return;
  const chapterId=state.reader.chapter?.id||'';
  if(pageLoader.chapterId!==chapterId){
    pageLoader={chapterId,done:new Set(),failed:new Set(),pending:new Set()};
    releasePageImages();
  }
  view.addEventListener('scroll',()=>{if(!pageLoader.frame)pageLoader.frame=requestAnimationFrame(()=>{pageLoader.frame=0;pumpPageImages();});},{passive:true});
  // A tap on a failed page retries it.
  view.addEventListener('click',event=>{
    const figure=event.target.closest('[data-reader-page].page-failed');
    if(!figure)return;
    const index=Number(figure.dataset.readerPage);
    figure.classList.remove('page-failed');
    figure.dataset.mirrorTried='';
    pageLoader.failed.delete(index);
    attachPageImage(figure,figure.dataset.pageUrl,figure.dataset.pageMirror,index);
  });
  pumpPageImages();
}

function bindReaderScroll(){
  const view=document.querySelector('[data-reader-scroll]');
  if(!view)return;
  const counter=document.querySelector('[data-reader-counter]');
  const bar=document.querySelector('[data-reader-progress]');
  const total=Math.max(1,state.reader.pages.length);
  let frame=0;
  const update=()=>{
    frame=0;
    const figures=view.querySelectorAll('[data-reader-page]');
    let current=0;
    const middle=view.scrollTop+view.clientHeight*0.4;
    // Pages that have not decoded yet have no height, so they must not push the
    // counter to the end of the chapter while the strip is still empty.
    figures.forEach((figure,index)=>{if(figure.offsetHeight&&figure.offsetTop<=middle)current=index;});
    state.reader.index=Math.min(total-1,current);
    if(counter)counter.textContent=`${current+1} / ${total}`;
    if(bar){
      const scrolled=view.scrollTop/((view.scrollHeight-view.clientHeight)||1);
      bar.style.width=`${Math.min(100,Math.round(scrolled*100))}%`;
    }
    saveReaderPosition(state.reader.chapter?.id,current);
  };
  view.addEventListener('scroll',()=>{if(!frame)frame=requestAnimationFrame(update);},{passive:true});
  // Start where the reader stopped last time (only for the same chapter).
  const saved=readReaderPosition(state.reader.chapter?.id);
  if(saved>0){
    const figure=view.querySelector(`[data-reader-page="${saved}"]`);
    if(figure)view.scrollTop=figure.offsetTop;
  }
  requestAnimationFrame(update);
}

const READER_POSITION_KEY='anistream-reader-positions-v1';
function readReaderPositions(){
  try{return JSON.parse(localStorage.getItem(READER_POSITION_KEY)||'{}')||{};}catch{return {};}
}
function readReaderPosition(chapterId){
  if(!chapterId)return 0;
  return Number(readReaderPositions()[String(chapterId)])||0;
}
function saveReaderPosition(chapterId,index){
  if(!chapterId)return;
  try{
    const all=readReaderPositions();
    all[String(chapterId)]=index;
    // keep the store small
    const keys=Object.keys(all);
    if(keys.length>80)delete all[keys[0]];
    localStorage.setItem(READER_POSITION_KEY,JSON.stringify(all));
  }catch{ /* storage is optional */ }
}

/** Moves the reader by one page and keeps the current page in view. */
function stepReader(delta){
  const total=state.reader.pages.length;
  if(!total)return;
  const next=Math.max(0,Math.min(total-1,(state.reader.index||0)+delta));
  if(next===state.reader.index)return;
  state.reader.index=next;
  const view=document.querySelector('[data-reader-scroll]');
  const image=view?.querySelector(`[data-reader-page="${next}"]`);
  if(view&&image)view.scrollTo({top:image.offsetTop,behavior:'smooth'});
  const counter=document.querySelector('[data-reader-counter]')||document.querySelector('.reader-page-count');
  if(counter)counter.textContent=`${next+1} / ${total}`;
}
async function openMangaChapter(item, chapterIndex=0) {
  const chapter=(item.chapters||[])[chapterIndex];
  if(!chapter){state.reader={...state.reader,error:'У этого тайтла нет глав с доступными страницами.'};render();return;}
  state.reader={itemId:item.id,chapterIndex,chapter,chapters:item.chapters||[],pages:[],index:0,loading:true,error:'',title:item.title,chrome:true};
  // The reader is its own full-screen screen, never a block inside the video modal.
  state.modal={type:'reader',item};
  render();
  try {
    const result=await fetchChapterPages(chapter.id,{titleId:item.remangaId||item.id});
    if(state.reader.itemId!==item.id||state.reader.chapterIndex!==chapterIndex)return;
    if(!result.pages.length)throw new Error('Remanga не вернула страницы для этой главы');
    const pages=result.pages.map((page,index)=>({...page,index,fallback:page.fallback||pageFallbackUrl(page)}));
    state.reader={...state.reader,pages,baseUrl:result.baseUrl,loading:false,error:''};
    saveProgressEntry(item.id,{episode:Number(chapter.number)||chapterIndex+1,chapter:chapter.number});
  } catch(error) {
    state.reader={...state.reader,pages:[],loading:false,error:`Не удалось открыть главу: ${error.message||'ошибка сети'}`};
  }
  render();
}

/**
 * Full-screen reader: the chapter is one continuous strip of pages on a black
 * canvas, exactly like a native manga/webtoon reader. Controls float above it
 * and hide on a tap, so reading is just scrolling. Nothing of the catalogue or
 * the video player is visible behind it.
 */
function readerScreen(item){
  const reader=state.reader;
  const pages=reader.pages||[];
  const chapter=reader.chapter||null;
  const chapters=reader.chapters||[];
  const chrome=reader.chrome!==false;
  const hasPrev=reader.chapterIndex>0;
  const hasNext=reader.chapterIndex<chapters.length-1;
  const zoom=state.settings.readerZoom||'По ширине';
  const rtl=Boolean(state.settings.readerRtl);
  const title=esc(item.russianTitle||item.title||'');
  const head=`<header class="reader-top" ${chrome?'':'hidden'}>
      <button class="reader-round" data-reader-close aria-label="Закрыть читалку">${icon('back',20)}</button>
      <button class="reader-chip" data-reader-chapters aria-haspopup="dialog" aria-expanded="${Boolean(state.readerPanels?.chapters)}">${icon('book',16)} <b>${esc(chapter?.number||'—')}</b> ${icon('chevron',14)}</button>
      <button class="reader-round" data-reader-settings aria-label="Настройки чтения" aria-haspopup="dialog" aria-expanded="${Boolean(state.readerPanels?.settings)}">${icon('sliders',20)}</button>
    </header>
    <span class="reader-status" data-reader-status hidden></span>`;
  const body = reader.loading
    ? `<div class="reader-loading"><span class="loader"></span><b>Открываем главу ${esc(chapter?.number||'')}</b><small>Remanga отдаёт страницы напрямую в читалку</small></div>`
    : reader.error
      ? `<div class="reader-error"><b>${esc(reader.error)}</b><div class="reader-error-actions"><button class="secondary-btn small" data-reader-retry>Повторить</button><button class="secondary-btn small" data-reader-close>Закрыть</button></div></div>`
      : `<div class="reader-scroll zoom-${zoom==='Оригинал'?'original':zoom==='По ширине'?'width':'height'}" data-reader-scroll tabindex="0">${pages.map((entry,index)=>`<div class="reader-page" data-reader-page="${index}" data-page-url="${esc(readerPageUrl(entry))}" data-page-mirror="${esc(entry?.fallback||'')}" style="--page-ratio:${esc(entry?.ratio||'0.7')}"><span class="reader-page-hint">Страница ${index+1}</span></div>`).join('')}
        <div class="reader-end"><span class="reader-end-text">${hasNext?'Конец главы':'Конец манги'}</span>${hasNext?`<button class="primary-btn" data-reader-chapter="${reader.chapterIndex+1}">Следующая глава ${icon('chevron',16)}</button>`:'<button class="secondary-btn" data-reader-close>Закрыть</button>'}</div>
      </div>`;
  const footer=`<footer class="reader-bottom" ${chrome?'':'hidden'}>
      <button class="reader-round" data-reader-chapter="${reader.chapterIndex-1}" ${hasPrev?'':'disabled'} aria-label="Предыдущая глава">${icon('chevron',20)}</button>
      <span class="reader-pagebar"><span data-reader-progress></span></span>
      <span class="reader-counter" data-reader-counter>${pages.length?`1 / ${pages.length}`:''}</span>
      <button class="reader-round" data-reader-chapter="${reader.chapterIndex+1}" ${hasNext?'':'disabled'} aria-label="Следующая глава">${icon('chevron',20)}</button>
    </footer>`;
  const chapterPanel = state.readerPanels?.chapters ? `<div class="reader-panel" data-reader-panel>
      <div class="reader-panel-head"><span class="modal-overline">ГЛАВЫ · MANGADEX</span><small>${chapters.length} ${chapters.length===1?'глава':'глав'}</small><button class="close-btn" data-reader-panel-close aria-label="Закрыть">${icon('close',16)}</button></div>
      <div class="chapter-grid">${chapters.map((entry,index)=>`<button class="episode-chip chapter-chip ${index===reader.chapterIndex?'selected':''}" data-reader-chapter="${index}"><span>${esc(entry.number)}</span><small>${entry.pages} стр · ${esc((entry.language||'').toUpperCase())}</small></button>`).join('')}</div>
      <label class="secondary-btn small reader-pick">Выбрать файлы<input type="file" accept="image/*,.cbz,.zip" multiple data-reader-files></label>
    </div>` : '';
  const settingsPanel = state.readerPanels?.settings ? (()=>{
    const dark=state.readerTheme!=='light';
    return `<div class="reader-panel reader-settings" data-reader-panel>
      <div class="reader-panel-head"><span class="modal-overline">НАСТРОЙКИ ЧТЕНИЯ</span><button class="close-btn" data-reader-panel-close aria-label="Закрыть">${icon('close',16)}</button></div>
      <div class="reader-setting"><b>Масштаб страницы</b><div class="reader-segment">${['По ширине','По высоте','Оригинал'].map(value=>`<button class="${zoom===value?'selected':''}" data-reader-zoom="${value}">${value}</button>`).join('')}</div></div>
      <div class="reader-setting"><b>Порядок страниц</b><div class="reader-segment"><button class="${rtl?'':'selected'}" data-reader-order="ltr">Слева направо</button><button class="${rtl?'selected':''}" data-reader-order="rtl">Справа налево</button></div></div>
      <div class="reader-setting"><b>Фон</b><div class="reader-segment"><button class="${dark?'selected':''}" data-reader-theme="dark">Тёмный</button><button class="${dark?'':'selected'}" data-reader-theme="light">Светлый</button></div></div>
      <button class="text-link" data-reader-chapters>Все главы (${esc(chapter?.number||'—')} из ${chapters.length})</button>
    </div>`;
  })() : '';
  return `<div class="reader-screen ${chrome?'chrome-on':'chrome-off'} ${rtl?'rtl':''}" data-reader-view data-reader-canvas="${state.readerTheme==='light'?'light':'dark'}" tabindex="0">
    ${head}${body}${footer}${chapterPanel}${settingsPanel}
  </div>`;
}

const READER_THEME_KEY='anistream-reader-theme-v1';
function saveReaderTheme(){try{localStorage.setItem(READER_THEME_KEY,state.readerTheme);}catch{}}
function loadReaderTheme(){try{const value=localStorage.getItem(READER_THEME_KEY);if(value==='light'||value==='dark')state.readerTheme=value;}catch{}}

function readerPageUrl(page) { return safeUrl(page?.url) || pageFallbackUrl(page); }

async function loadLocalManga(event) {
  const files=Array.from(event.target.files||[]);
  if(!files.length)return;
  for(const page of state.reader.pages)URL.revokeObjectURL(page.url);
  state.reader={itemId:state.modal?.item?.id||'',pages:[],index:0,loading:true,error:''};render();
  try {
    const pages=[];
    for(const file of files){
      if(/\.(cbz|zip)$/i.test(file.name)){
        const JSZip=(await import('jszip')).default;const archive=await JSZip.loadAsync(file);
        const images=Object.values(archive.files).filter(entry=>!entry.dir&&/\.(jpe?g|png|webp|gif|avif)$/i.test(entry.name)).sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true,sensitivity:'base'}));
        for(const entry of images){const blob=await entry.async('blob');pages.push({name:entry.name,url:URL.createObjectURL(blob)});}
      } else if(file.type.startsWith('image/')) pages.push({name:file.name,url:URL.createObjectURL(file)});
    }
    state.reader={itemId:state.modal?.item?.id||'',pages,index:0,loading:false,error:pages.length?'':'В файле не найдено поддерживаемых изображений.'};
  } catch(error) { state.reader={itemId:state.modal?.item?.id||'',pages:[],index:0,loading:false,error:`Не удалось открыть файл: ${error.message||'ошибка архива'}`}; }
  render();
}
async function playProvidedMedia() {
  const input=document.querySelector('#media-url'),selector=document.querySelector('#media-source');
  const message=document.querySelector('.media-error'); const raw=input?.value.trim()||''; const mode=selector?.value||'auto';
  const video=getPlayerVideo(),embed=document.querySelector('#media-embed');
  if(!raw||!embed)return;
  if(activeHls){activeHls.destroy();activeHls=null;}
  video.pause();video.removeAttribute('src');video.load();video.style.display='none';embed.replaceChildren();
  let iframeUrl='';
  if(mode==='youtube'||mode==='auto')iframeUrl=youtubeEmbed(raw);
  if(!iframeUrl&&(mode==='vk'||mode==='auto'))iframeUrl=vkEmbed(raw);
  if(!iframeUrl&&(mode==='rutube'||mode==='auto'))iframeUrl=rutubeEmbed(raw);
  if(!iframeUrl&&(mode==='kodik'||mode==='auto'))iframeUrl=kodikEmbed(raw);
  if(!iframeUrl&&(mode==='amedia'||mode==='auto'))iframeUrl=amediaEmbed(raw);
  if(iframeUrl){
    const frame=document.createElement('iframe');frame.src=iframeUrl;frame.title='Встроенный видеоплеер';frame.allow='autoplay; encrypted-media; picture-in-picture; fullscreen';frame.allowFullscreen=true;frame.referrerPolicy='strict-origin-when-cross-origin';embed.append(frame);embed.style.display='block';
  } else {
    const url=safeUrl(raw);
    if(!url){if(message)message.textContent='Вставь корректную HTTPS-ссылку или ID YouTube-видео.';return;}
    if(['youtube','vk','rutube','kodik','amedia'].includes(mode)){if(message)message.textContent=mode==='youtube'?'Не удалось распознать YouTube ID/ссылку.':mode==='vk'?'Для VK вставь публичную ссылку на видео или video_ext.php.':mode==='rutube'?'Не удалось распознать публичную ссылку RuTube.':mode==='kodik'?'Нужна HTTPS-ссылка на страницу плеера с домена Kodik.':'Нужна HTTPS-ссылка на официальный домен Amediateka.';return;}
    embed.style.display='none';video.style.display='block';
    if(/\.m3u8(?:$|[?#])/i.test(url)){
      try { const Hls=(await import('hls.js')).default;if(Hls.isSupported()){activeHls=new Hls();activeHls.loadSource(url);activeHls.attachMedia(video);activeHls.on(Hls.Events.ERROR,(_,data)=>{if(data.fatal&&message)message.textContent='HLS-поток не удалось воспроизвести. Проверь CORS и прямую ссылку.';});}else{video.src=url;video.load();} } catch {video.src=url;video.load();}
    } else {video.src=url;video.load();}
    video.play().catch(()=>{});
  }
  document.querySelector('.owned-player-empty')?.classList.add('is-hidden');
  if(message)message.textContent='';
}
let activeHls=null;
/** Playlist bytes handed to hls.js as a local object URL (revoked on switch). */
let activeBlobUrl='';
function releasePlaylistBlob(){
  if(!activeBlobUrl)return;
  try { URL.revokeObjectURL(activeBlobUrl); } catch { /* already released */ }
  activeBlobUrl='';
}
function bindPlayerProgress(item){
  const video=getPlayerVideo();
  if(!video||!item)return;
  let lastSaved=0;
  const persist=()=>{
    if(!Number.isFinite(video.duration)||video.duration<=0)return;
    if(Date.now()-lastSaved<5000)return;
    lastSaved=Date.now();
    saveProgressEntry(item.id,{lastPosition:Math.floor(video.currentTime),duration:Math.floor(video.duration)});
  };
  video.addEventListener('timeupdate',persist);
  video.addEventListener('pause',persist);
  video.addEventListener('ended',()=>saveProgressEntry(item.id,{lastPosition:Math.floor(video.duration)||0,duration:Math.floor(video.duration)||0}));
}

/**
 * The HLS engine (hls.js with MSE).
 *
 * Why the manifest is fetched by the app itself first: the player used to call
 * `loadSource()` and wait, and when the WebView silently refused the request the
 * screen stayed on «Загружаем серию…» forever — no error, no clue. Now the
 * manifest is requested with an explicit deadline, so the three possible
 * outcomes are distinguishable and each gets its own honest message:
 *   • the playlist answers       → play it through hls.js;
 *   • it answers with 403/404    → the CDN refused the link (VBLL/VPN/region);
 *   • it never answers           → the network (or the WebView) blocked it.
 */
async function playStreamViaHls(url,{startAt=0}={}){
  const video=getPlayerVideo();
  if(activeHls){activeHls.destroy();activeHls=null;}
  releasePlaylistBlob();
  const fail=message=>{state.player={...state.player,status:'error',error:message};render();};
  const manifest=manifestUrl(url);
  const attemptId=(++playAttempt);
  try{
    state.player={...state.player,status:'loading',error:''};render();
    const Hls=(await import('hls.js')).default;
    let source=manifest;
    if(Hls.isSupported()){
      // The manifest is fetched by the app itself first, with a deadline.
      // hls.js used to call loadSource() and wait: when the WebView silently
      // refused the request the screen stayed on «Загружаем серию…» forever.
      // Now a refusal and a timeout are both visible, and the bytes that already
      // worked are handed to hls.js as a local playlist.
      let playlist='';
      try {
        playlist=await withDeadline(fetchPlaylistText(manifest),12000,'Манифест потока не ответил за 12 секунд');
      } catch(error) {
        if(error?.status) throw error;   // 403/404 is a definitive answer
        playlist='';                      // a timeout is not: let hls.js try
      }
      if(state.modal?.type!=='watch'&&!state.player.floating)return;
      if(attemptId!==playAttempt)return;
      if(playlist){
        // Kept until the next stream: revoking it earlier could pull the
        // playlist from under hls.js while it loads the first fragment.
        activeBlobUrl=URL.createObjectURL(new Blob([playlist],{type:'application/vnd.apple.mpegurl'}));
        source=activeBlobUrl;
      }
      let networkRetries=0;
      activeHls=new Hls(hlsConfig({maxBufferLength:30}));
      activeHls.loadSource(source);
      activeHls.attachMedia(video);
      activeHls.on(Hls.Events.MANIFEST_PARSED,()=>{
        // A late event from a stream the user already replaced must not touch
        // the state of the new one.
        if(attemptId!==playAttempt)return;
        state.player={...state.player,status:'ready',error:''};
        if(startAt>2)video.currentTime=startAt;
        video.play().catch(()=>{});
        render();
        bindPlayerProgress(state.modal?.item);
        watchStall(playlist ? 9000 : 18000, attemptId);
      });
      activeHls.on(Hls.Events.ERROR,(_event,data)=>{
        if(!data||!data.fatal||attemptId!==playAttempt)return;
        if(data.type===Hls.ErrorTypes.NETWORK_ERROR&&networkRetries<2){networkRetries+=1;activeHls.startLoad();return;}
        const details=data.details?` (${data.details})`:'';
        const reason=data.type===Hls.ErrorTypes.NETWORK_ERROR
          ? 'сегменты не загрузились — CDN не отдал видео'
          : data.type===Hls.ErrorTypes.MEDIA_ERROR
            ? 'устройство не приняло поток (кодек/контейнер)'
            : 'неизвестная ошибка потока';
        fail(`Поток не открылся: ${reason}${details}. Попробуйте серию в другом качестве или другой источник ниже.`);
      });
      bindPlayerProgress(state.modal?.item);
      // The playlist is cached, so if a frame does not appear soon the problem
      // is decoding, not the network — say that instead of spinning.
      watchStall(playlist ? 9000 : 18000, attemptId);
      return;
    }
    video.src=source;video.load();video.play().catch(()=>{});
    state.player={...state.player,status:'ready'};render();
    watchStall(15000,attemptId);
  }catch(error){
    const status=Number(error?.status)||0;
    if(status===401||status===403){
      fail('CDN AniLibria отказал в доступе к видео (403). Включите VPN с российским адресом и откройте серию снова.');
    } else if(status===404){
      fail('Этой серии больше нет на CDN AniLibria (404). Выберите другую серию.');
    } else if(error?.code==='TIMEOUT'){
      fail('Плеер не дождался ответа сети за 12 секунд. Проверьте подключение или включите VPN и нажмите на серию ещё раз.');
    } else {
      fail(`Не удалось запустить видео: ${error.message||'ошибка сети'}`);
    }
  }
}

/** Text of an HLS playlist, with the HTTP status attached to the error. */
async function fetchPlaylistText(url){
  const response=await fetch(url,{cache:'no-store',headers:{Accept:'application/vnd.apple.mpegurl,application/x-mpegURL,*/*'}});
  if(!response.ok)throw Object.assign(new Error(`HTTP ${response.status}`),{status:response.status});
  const text=await response.text();
  if(!/#EXTM3U/.test(text))throw Object.assign(new Error('Ответ CDN — не HLS-манифест'),{status:415});
  return text;
}

/**
 * The single <video> element used for in-app playback. It must survive
 * `render()`: rebuilding it dropped the attached MediaSource, so HLS started in
 * an element that was no longer in the document.
 */
function getPlayerVideo() {
  if(!playerVideo){
    playerVideo=document.createElement('video');
    playerVideo.id='owned-video';
    playerVideo.controls=true;
    playerVideo.setAttribute('playsinline','');
    playerVideo.setAttribute('preload','metadata');
    playerVideo.setAttribute('poster','/hero-cinematic.jpg');
  }
  return playerVideo;
}
let playerVideo=null;

/**
 * Floating player (picture-in-picture). The video element outlives the modal,
 * so it can be handed to the OS: on Android it keeps playing while the user is
 * in another app. WebViews without the API get the in-app floating window.
 */
async function enterFloatingPlayer(){
  const video=getPlayerVideo();
  if(!activeHls&&!video.currentSrc&&!video.getAttribute('src'))return false;
  if(document.pictureInPictureElement){await document.exitPictureInPicture?.().catch(()=>{});return true;}
  if(!document.pictureInPictureEnabled){showFloatingWindow();return true;}
  try {
    await video.requestPictureInPicture();
    state.player={...state.player,floating:true};
    return true;
  } catch(error) {
    showFloatingWindow();
    return true;
  }
}
function showFloatingWindow(){
  state.player={...state.player,floating:true};
  // Closing the modal must not stop playback in floating mode.
  state.floatingFocused=false;
  render();
}
async function leaveFloatingPlayer(){
  if(document.pictureInPictureElement)await document.exitPictureInPicture?.().catch(()=>{});
  state.player={...state.player,floating:false};
  render();
}

/** Stops the persistent player: it outlives the modal, so it must be silenced. */
function stopPlayback() {
  if(activeHls){activeHls.destroy();activeHls=null;}
  releasePlaylistBlob();
  if(document.pictureInPictureElement)document.exitPictureInPicture?.().catch(()=>{});
  state.player={...state.player,floating:false};
  if(!playerVideo)return;
  playerVideo.pause();
  playerVideo.removeAttribute('src');
  playerVideo.load();
}

/** Loads one HLS/MP4 URL into the in-app <video> element. */
async function playStream(url, { title='', startAt=0 } = {}) {
  const video=getPlayerVideo();
  if(!video)return;
  if(activeHls){activeHls.destroy();activeHls=null;}
  video.pause();video.removeAttribute('src');video.load();
  const showError=message=>{state.player={...state.player,status:'error',error:message};render();};
  if(!url){showError('Ссылка на видео не найдена.');return;}
  state.player={...state.player,status:'loading',error:'',embedUrl:''};
  render();
  // AniLibria URLs end with a query string (`...aa675.m3u8?countryIso=RU`) and
  // older links carry no extension at all, so HLS is detected by content, not
  // only by `.m3u8` in the path.
  const isHls=/\.m3u8(?:$|[?#])/i.test(url)||/\/media\/ts\//.test(url);
  const nativeHls=Boolean(video.canPlayType?.('application/vnd.apple.mpegurl'));
  const path=choosePlaybackPath({isHls,mseSupported:mseSupported(),nativeHls});
  try{
    if(path==='hlsjs'){
      await playStreamViaHls(url,{startAt});
    } else if(path==='native-hls'){
      video.src=url;video.load();
      if(startAt>2)video.currentTime=startAt;
      video.play().catch(()=>{});
      state.player={...state.player,status:'ready'};render();
      bindPlayerProgress(state.modal?.item);
      video.addEventListener('error',()=>{
        // Native path failed — retry through hls.js below.
        playStreamViaHls(url,{startAt});
      },{once:true});
      watchStall();
    } else {
      video.src=url;video.load();
      if(startAt>2)video.currentTime=startAt;
      video.play().catch(()=>{});
      state.player={...state.player,status:'ready'};render();
      watchStall();
    }
    bindPlayerProgress(state.modal?.item);
  }catch(error){showError(`Не удалось запустить видео: ${error.message||'ошибка'}`);}
}

/**
 * Turns a silent stall into a readable message.
 *
 * A WebView that never starts playing shows only the browser's broken-video
 * icon: no text, nothing to act on. If the stream has not produced a single
 * frame a few seconds after `play()`, the player says why instead.
 */
let stallTimer=null;
let playAttempt=0;
function watchStall(delay=9000,attempt=playAttempt){
  clearTimeout(stallTimer);
  stallTimer=setTimeout(()=>{
    if(attempt!==playAttempt)return;
    const video=getPlayerVideo();
    if(state.player.status!=='ready'||!video.paused)return;
    if(video.readyState>=2||video.currentTime>0)return;
    const code=video.error?.code;
    state.player={...state.player,status:'error',error:`${mediaErrorMessage(code)} Поток не начал воспроизводиться: устройство скачало манифест, но не декодировало видео. Попробуйте качество 720p/480p или другой источник ниже.`};
    render();
  },delay);
}

/** Prepares in-app playback for an AniLibria title and starts the episode. */
async function startAnilibriaPlayback(item, { anilibriaId, episodeIndex=0, startAt=0 } = {}) {
  const id=anilibriaId||item.anilibriaId;
  if(!id){state.player={...state.player,status:'error',error:'Нет данных воспроизведения для этого тайтла.'};render();return;}
  state.player={...state.player,itemId:item.id,episodeIndex,source:'AniLibria',status:'loading',error:'',embedUrl:''};
  render();
  try{
    const full=await fetchAnilibriaTitle(id);
    if(state.modal?.item?.id!==item.id)return;
    // Guard against a mismatched id/failed search: the release we loaded must
    // describe the same story as the card the user clicked.
    if(!isSameStory(item.russianTitle||item.title, full)){
      state.player={...state.player,status:'error',error:`AniLibria вернула другой тайтл: «${full.russianTitle||full.title}». Серии не запускаю, чтобы не подменить аниме.`};
      render();return;
    }
    const target=findItem(item.id);
    if(target){target.episodeList=full.episodeList;target.anilibriaId=id;target.playable=full.playable;if(!target.russianTitle)target.russianTitle=full.russianTitle;}
    const playableIndex=Math.max(0,Math.min(episodeIndex,full.episodeList.length-1));
    const episode=full.episodeList[playableIndex];
    state.player={...state.player,episodeIndex:playableIndex,status:'idle',error:''};
    render();
    if(!episode?.hls){state.player={...state.player,status:'error',error:'Для этой серии нет прямой ссылки.'};render();return;}
    saveProgressEntry(item.id,{episode:episode.number});
    await playStream(episode.hls,{title:item.title,startAt});
  }catch(error){
    state.player={...state.player,status:'error',error:`AniLibria: ${error.message||'ошибка загрузки'}`};
    render();
  }
}

/** Finds an in-app source for a card that has no AniLibria id yet. */
async function resolveInAppSource(item, { episodeIndex=0, startAt=0, preferSource='' } = {}) {
  state.player={...state.player,itemId:item.id,status:'loading',error:'',embedUrl:''};
  state.fallbackEpisodes=[];
  render();
  // The user picked this source in the catalogue: go straight there and never
  // swap it for another provider behind their back.
  if(preferSource==='RuTube'){
    const rutube=await findRutubeEpisodes(item.russianTitle||item.title);
    if(state.modal?.item?.id!==item.id)return;
    if(rutube.length){
      state.fallbackEpisodes=rutube;
      // The episode row above the video stage must describe the RuTube results,
      // not AniLibria's episode list of the same title.
      state.player={...state.player,status:'idle',error:'',source:'RuTube',episodeIndex:0,embedUrl:''};
      render();
      return;
    }
    state.player={...state.player,status:'error',source:'RuTube',error:'RuTube не нашёл серии для этого тайтла. Ниже — другие источники.'};
    render();
    return;
  }
  const matches=await findAnilibriaMatches(item.russianTitle||item.title);
  const exact=rankMatches(matches,item.russianTitle||item.title)[0];
  if(!exact){
    // AniLibria has no match: try RuTube episodes, which also play in-app.
    state.player={...state.player,status:'loading',error:''};render();
    const rutube=await findRutubeEpisodes(item.russianTitle||item.title);
    if(state.modal?.item?.id!==item.id)return;
    if(rutube.length){
      state.fallbackEpisodes=rutube;
      state.player={...state.player,status:'idle',error:''};
      render();
      return;
    }
    state.player={...state.player,status:'error',error:'Серии не нашлись ни в AniLibria, ни на RuTube. Ниже — официальные страницы и поиск.'};
    render();return;
  }
  await startAnilibriaPlayback(item,{anilibriaId:exact.anilibriaId,episodeIndex,startAt});
}

async function loadProviderLinks(item) {
  try {
    const links=await findKitsuStreaming(item);
    if(state.modal?.item?.id!==item.id)return;
    state.providerLinks=links;state.providerStatus='done';state.providerError='';render();
  } catch(error) {
    if(state.modal?.item?.id!==item.id)return;
    state.providerLinks=[];state.providerStatus='error';state.providerError=`Kitsu недоступен: ${error.message||'ошибка сети'}`;render();
  }
}
function saveProgressEntry(id, patch={}) {
  const item=findItem(id);
  if(!item)return;
  const previous=state.progress.find(entry=>entry.id===id)||{};
  state.progress=upsertProgress(state.progress,{
    ...previous,...item,
    id:item.id,
    title:item.title,
    russianTitle:item.russianTitle||previous.russianTitle||'',
    cover:item.cover,
    mediaType:item.mediaType,
    totalEpisodes:item.totalEpisodes||previous.totalEpisodes||0,
    episode:patch.episode??previous.episode??0,
    anilibriaId:item.anilibriaId??previous.anilibriaId??null,
    lastPosition:patch.lastPosition??previous.lastPosition??0,
    duration:patch.duration??previous.duration??0,
    playedAt:Date.now(),
  });
  writeProgress(localStorage,state.progress);
}
function resumeItem(id) {
  const entry=state.progress.find(item=>item.id===id);
  if(!entry)return;
  const item=findItem(id)||{...entry,type:entry.mediaType==='MANGA'?'Манга':'Аниме',format:'',rating:'—',year:'—',episodes:`${entry.totalEpisodes||'?'} серий`,genres:[],description:'',sources:[],source:'AniStream',isAdult:false};
  state.modal={type:'watch',item};state.providerLinks=[];state.providerStatus='done';state.providerError='';state.providerEmbed=null;state.vkSearchOpen=false;
  saveProgressEntry(id);
  render();
  loadProviderLinks(item);
}

function findItem(id) { return state.items.find(item=>item.id===id)||state.saved.get(id)||null; }
function toggleSaved(id) {
  const item=findItem(id); if(!item)return;
  if(state.saved.has(id))state.saved.delete(id);else state.saved.set(id,item);
  persistSaved();render();
}
function saveSettings() { try { localStorage.setItem(STORE.settings,JSON.stringify(state.settings)); } catch { /* optional */ } }
async function loadTmdbFeed(){
  state.tmdb={...state.tmdb,loading:true};
  try{
    const feed=await fetchTmdbFeed(state.settings.region||'RU');
    state.tmdb={region:(state.settings.region||'RU').toUpperCase(),items:feed.items,available:feed.available,loading:false,generatedAt:feed.generatedAt};
  }catch{
    state.tmdb={...state.tmdb,loading:false,available:false};
  }
  if(state.page==='home')render();
}
async function loadTmdbProviders(item){
  const key=item.id;
  if(state.tmdbProviders.has(key))return state.tmdbProviders.get(key);
  const result=await fetchTmdbTitle({tmdbId:item.tmdbId,malId:item.malId,anilistId:item.anilistId},{region:state.settings.region||'RU'});
  state.tmdbProviders.set(key,result);
  if(state.modal?.item?.id===item.id)render();
  return result;
}
function tmdbBadge(item){
  const names=item.providerNames||[];
  if(!names.length)return '';
  return `<span class="provider-pill">${icon('play',10)} ${esc(names.slice(0,2).join(' · '))}</span>`;
}

async function localizeItems(items,request){
  const anilistItems=items.filter(item=>item.anilistId&&!state.russianTitles.has(String(item.anilistId)));
  if(!anilistItems.length)return;
  const titleMap=await fetchRussianTitles(anilistItems);
  if(request!==state.requestId)return;
  if(!titleMap.size)return;
  for(const item of items){
    if(!item.anilistId)continue;
    const russian=titleMap.get(String(item.anilistId));
    if(russian)state.russianTitles.set(String(item.anilistId),russian);
    item.russianTitle=state.russianTitles.get(String(item.anilistId))||'';
  }
  render();
}

const wantsManga=()=>state.page==='manga'||(state.page!=='saved'&&['Манга','Ранобэ'].includes(state.filter));
/**
 * Confirms in the background which anime cards can actually be opened. A card
 * gets episodes (AniLibria) or is flagged `unplayable`, so the grid can hide it
 * without ever guessing: an unknown card is shown, a proven-dead one is not.
 */
let playabilityRun=0;
async function verifyPlayability(items){
  const run=++playabilityRun;
  const queue=items.filter(item=>item.mediaType!=='VIDEO'&&item.mediaType!=='MANGA'&&!item.playable&&!(item.episodeList||[]).some(episode=>episode?.hls)).slice(0,14);
  if(!queue.length)return;
  const CONCURRENCY=3;
  let cursor=0;
  const worker=async()=>{
    while(cursor<queue.length&&run===playabilityRun){
      const item=queue[cursor++];
      try {
        // Query = undefined keeps the id branch; a defined query with an id
        // would search by name and ignore the release we already know.
        const full=await fetchAnilibriaTitle(item.anilibriaId||undefined,{query:item.anilibriaId?undefined:(item.russianTitle||item.title)});
        if(run!==playabilityRun)return;
        if(full&&(full.episodeList||[]).some(episode=>episode?.hls)){
          const target=findItem(item.id);
          if(target){target.episodeList=full.episodeList;target.playable=true;target.anilibriaId=full.anilibriaId;if(!target.russianTitle)target.russianTitle=full.russianTitle;if(full.cover&&!target.cover)target.cover=full.cover;}
        } else item.unplayable=true;
      } catch { item.unplayable=true; }
      if(run===playabilityRun&&cursor%CONCURRENCY===0)render();
    }
  };
  await Promise.all(Array.from({length:Math.min(CONCURRENCY,queue.length)},worker));
  if(run===playabilityRun){
    writeCatalogCache(state.items,localStorage);
    render();
  }
}
/**
 * Loads the manga genre list once, on demand.
 *
 * The shelf opens before this resolves: a slow source must not hold back the
 * grid. A failure keeps the sheet usable — local colour/format filters still
 * work — and the state records why.
 */
function ensureMangaTags(signal){
  if(state.mangaTagsState==='loading'||state.mangaTagsState==='done')return;
  state.mangaTagsState='loading';
  fetchMangaTags({signal})
    .then(tags=>{
      state.mangaTags=(tags||[]).map(tag=>({...tag,label:tagLabel(tag.name)}));
      state.mangaTagsState=state.mangaTags.length?'done':'empty';
      if(state.modal?.type==='manga-filters')render();
    })
    .catch(()=>{
      state.mangaTagsState='error';
      if(state.modal?.type==='manga-filters')render();
    });
}

/** Genre filter names mapped to the ids the manga source expects. */
function mangaGenreIds(){
  if(!state.mangaGenres.length)return [];
  const byLabel=new Map((state.mangaTags||[]).map(tag=>[String(tag.name).toLowerCase(),tag.id]));
  return state.mangaGenres.map(genre=>byLabel.get(String(genre).toLowerCase())).filter(Boolean);
}
async function loadMangaResults({query,page,signal,request}){
  // The genre list is read once from the source; the sheet shows real categories.
  ensureMangaTags(signal);
  // Genre choice runs on Remanga itself (`categories`), so it applies to the
  // whole catalogue rather than to the page already in memory.
  const tagIds=[...mangaGenreIds(),...colorTagIds(state.mangaTags,state.mangaColor)];
  // A query is searched on Remanga; only the empty feed applies the filter
  // sheet, because a title that does not carry the genre tag would vanish.
  const searchLimit = 24;
  const searchOffset = (page - 1) * searchLimit;
  let result;
  try {
    result = await searchManga(query, { limit: searchLimit, offset: searchOffset, tagIds: query ? [] : tagIds });
  } catch (error) {
    if(request!==state.requestId)return;
    // Remanga answers only Russian addresses (DDoS-Guard); the message must say
    // what happened instead of looking like a broken catalogue.
    const friendly = /HTTP 403|HTTP 40[13]/.test(error.message||'')
      ? 'Remanga закрывает доступ не из России (DDoS-Guard). Включите VPN с российским адресом или откройте раздел из мобильной сети РФ.'
      : `Манга-источник Remanga недоступен: ${error.message || 'ошибка сети'}. Другие каталоги не подставляются — они не дают читаемых глав.`;
    state.items = [];
    state.hasNext = false;
    state.loading = false;
    state.sources = ['Remanga'];
    state.warning = friendly;
    state.error = '';
    state.sourceHealth = [{ name: 'Remanga', status: 'error', message: error.message || 'ошибка сети' }];
    render();
    return;
  }
  if(request!==state.requestId)return;
  let items=applyLocalMangaFilters(result.items,state);
  if(state.page==='manga'&&state.filter==='Ранобэ')items=items.filter(item=>item.type==='Ранобэ');
  state.items=page===1?items:[...state.items,...items.filter(item=>!state.items.some(old=>old.id===item.id))];
  state.pageNum=page;state.hasNext=result.hasNext;
  state.sources=['Remanga'];state.warning=query&&!items.length?'Remanga не нашла тайтл по этому запросу. Попробуйте другое название или автора.':'';
  state.sourceHealth=[{name:'Remanga',status:'ok',message:`Поиск по каталогу манги · ${result.total} тайтлов`}];
  if(page===1){writeCatalogCache(state.items,localStorage);state.catalogCacheInfo=describeCatalogCache(localStorage);}
}
async function loadMangaChapters(item){
  state.reader={...state.reader,itemId:item.id,loading:true,error:'',chapters:[],pages:[],index:0};
  render();
  try {
    const full=await fetchMangaTitle(item.remangaId||item.id);
    if(!full)throw new Error('Remanga не вернула тайтл');
    const target=findItem(item.id);
    if(target){target.chapters=full.chapters;target.episodeList=full.episodeList;target.readable=full.readable;if(!target.description||target.description.length<40)target.description=full.description;}
    state.reader={...state.reader,chapters:full.chapters,loading:false,error:full.chapters.length?'':'У тайтла нет глав на русском или английском языке.'};
    render();
    // The reader is its own screen now, so chapters must be picked up there too.
    if(full.chapters.length&&['watch','reader'].includes(state.modal?.type)&&state.modal.item.id===item.id)await openMangaChapter(findItem(item.id),0);
  } catch(error) {
    state.reader={...state.reader,loading:false,error:`Не удалось получить главы: ${error.message||'ошибка сети'}`};
    render();
  }
}
function findChapterIndex(item){
  const chapter=Number(state.progress.find(entry=>entry.id===item.id)?.chapter);
  if(!Number.isFinite(chapter))return 0;
  const index=(item.chapters||[]).findIndex(entry=>Number(entry.number)===chapter);
  return index<0?0:index;
}
async function loadCatalog(reset=true) {
  if(state.page==='saved') { state.loading=false;render();return; }
  // Paint the previous session's grid before any network call: on a RU mobile
  // network the sources need seconds, the user must not stare at skeletons.
  if(reset&&!state.items.length&&state.settings.cacheFirst!==false){
    const cache=readCatalogCache(localStorage);
    if(cache?.items.length){
      state.items=cache.items;
      state.cachedAt=cache.savedAt;
      state.loading=false;
      render();
      verifyPlayability(state.items).catch(()=>{});
    }
  }
  clearTimeout(searchTimer);
  if(controller)controller.abort();
  controller=new AbortController();
  const request=++state.requestId;
  if(reset){state.pageNum=1;state.items=[];state.hasNext=false;state.warning='';}
  state.loading=true;state.searchPending=false;state.error='';render();
  const page=reset?1:state.pageNum+1;
  // Hard UI deadline: even if a platform call hangs, the grid must resolve.
  const deadline=setTimeout(()=>{
    if(request!==state.requestId)return;
    if(!state.items.length){
      state.items=offlineShelf();
      state.warning='Каталоги не ответили за 20 секунд — показана встроенная подборка. Проверьте соединение и обновите экран.';
    }
    state.loading=false;
    render();
  },20000);
  try {
    let vkAccessToken='';
    try{vkAccessToken=await getVkAccessToken();state.vkConnected=isVkConnected();}
    catch(error){state.vkConnected=false;state.vkAuthStatus=error.message||'Авторизация VK истекла.';}
    const videoQuery=state.genreFilter?`${VIDEO_GENRE_TERMS[state.genreFilter]||state.genreFilter} аниме`:'';
    // The manga shelf has its own source (Remanga): metadata-only manga cards
    // from AniList cannot be read, so they must not fill this page.
    if(wantsManga()){await loadMangaResults({query:state.query.trim(),page,signal:controller.signal,request});return;}
    const result=await searchCatalog({query:state.query.trim(),filter:state.filter,adult:state.adult,page,signal:controller.signal,sourceFilter:state.sourceFilter,videoQuery,videoCredentials:{youtubeApiKey:state.settings.youtubeApiKey,vkAccessToken},refreshVkAccessToken});
    if(request!==state.requestId)return;
    state.items=reset?result.items:[...state.items,...result.items.filter(item=>!state.items.some(old=>old.id===item.id))];
    state.pageNum=page;state.hasNext=result.hasNext;state.sources=result.sources;state.sourceHealth=result.health;state.warning=result.warning;state.shelfUsed=Boolean(result.shelfUsed);
    if(page===1){
      writeCatalogCache(state.items,localStorage);
      state.catalogCacheInfo=describeCatalogCache(localStorage);
      verifyPlayability(state.items).catch(()=>{});
    }
    localizeItems(state.items,request).catch(()=>{});
  } catch(error) {
    if(error.name==='AbortError')return;
    state.error=error.message||'Не удалось связаться с источниками.';
  } finally {
    clearTimeout(deadline);
    if(request===state.requestId){state.loading=false;render();}
  }
}
async function runUpdateCheck() {
  state.updateCheck={status:'checking'};render();
  try { state.updateCheck={status:'checked',...await checkForUpdate()}; }
  catch(error) { state.updateCheck={status:'error',message:error.message||'Не удалось проверить GitHub.'}; }
  render();
}
async function installLatestUpdate() {
  const update=state.updateCheck;
  if(!update?.available)return;
  state.updateCheck={...update,notice:'Подготовка APK…'};render();
  try {
    const result=await installUpdate({apkUrl:update.apkUrl,sha256:update.sha256});
    state.updateCheck={...update,notice:result.permissionRequired?'Разреши AniStream устанавливать неизвестные приложения в настройках Android, вернись сюда и снова нажми «Скачать и установить».':'Установщик Android открыт. Подтверди обновление в системном окне.'};
  } catch(error) { state.updateCheck={...update,notice:`Не удалось установить APK: ${error.message||'ошибка'}`}; }
  render();
}

function keyShortcuts(e) {
  if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();document.querySelector('#search')?.focus();}
  if(e.key==='Escape'&&state.modal){state.modal=null;if(!state.player.floating)stopPlayback();render();}
}
render();
initializeVkAuth().then(connected=>{state.vkConnected=connected;if(state.modal?.type==='settings')render();}).catch(()=>{});
loadCatalog(true);
document.addEventListener('keydown',keyShortcuts);
// Android hardware back button: close the active modal instead of exiting the app.
// When the app goes to the background the floating player takes over, so a
// series keeps playing while the user is in another app.
CapacitorApp.addListener('appStateChange',({isActive})=>{
  if(isActive)return;
  const video=playerVideo;
  if(!video)return;
  const playing=Boolean(video.currentSrc||video.getAttribute('src'))&&!video.paused;
  if(!playing||state.modal?.item?.mediaType==='MANGA')return;
  if(state.settings.floatingPlayer===false)return;
  if(document.pictureInPictureEnabled&&!document.pictureInPictureElement)video.requestPictureInPicture?.().catch(()=>{});
  state.player={...state.player,floating:true,title:state.player.title||state.modal?.item?.title||''};
}).catch(()=>{});
CapacitorApp.addListener('backButton',()=>{
  if(state.modal){state.modal=null;if(!state.player.floating)stopPlayback();render();return;}
  if(state.page!=='home'){state.page='home';render();return;}
  CapacitorApp.exitApp();
}).catch(()=>{});
// The worker caches the shell (instant cold start) and manga pages. A new build
// takes over on the next launch; the current session is never interrupted.
if('serviceWorker' in navigator&&import.meta.env.PROD){
  window.addEventListener('load',()=>navigator.serviceWorker.register('/sw.js').catch(()=>{}));
  let reloadedForUpdate=false;
  navigator.serviceWorker.addEventListener('controllerchange',()=>{
    if(reloadedForUpdate)return;
    reloadedForUpdate=true;
    // A fresh worker claimed the page: one silent reload shows the new build.
    if(document.visibilityState==='visible')window.location.reload();
  });
}
