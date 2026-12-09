import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { vkEmbed } from './media-links.js';
import { fetchAnilibriaCatalog, findAnilibriaMatches, rankMatches, isSameStory } from './anilibria.js';
import { searchManga } from './remanga.js';
import { withDeadline } from './http.js';
import { offlineShelf, findSeed } from './offline-shelf.js';
import { mergeCatalogue } from './rust-core.js';

const ANILIST_URL = 'https://graphql.anilist.co';
const JIKAN_URL = 'https://api.jikan.moe/v4';
const KITSU_URL = 'https://kitsu.io/api/edge';
const PAGE_SIZE = 18;
const SOURCE_DEADLINE_MS = 9000;
// Fewer live titles than this and the bundled shelf tops the grid up.
const SHELF_MIN_ITEMS = 12;
const VIDEO_CACHE_TTL = 5 * 60 * 1000;
const videoSearchCache = new Map();

const MEDIA_QUERY = `query AniStreamCatalog($page:Int!, $search:String, $type:MediaType, $format:MediaFormat, $isAdult:Boolean!) {
  Page(page:$page, perPage:${PAGE_SIZE}) {
    pageInfo { currentPage hasNextPage total }
    media(search:$search, type:$type, format:$format, isAdult:$isAdult, sort:[POPULARITY_DESC]) {
      id idMal type format siteUrl description(asHtml:false) episodes chapters volumes averageScore popularity seasonYear genres isAdult bannerImage
      title { userPreferred romaji english native }
      coverImage { extraLarge large color }
      trailer { id site }
      nextAiringEpisode { episode airingAt }
      externalLinks { url site type language }
      streamingEpisodes { title thumbnail url site }
      relations { edges { relationType(version:2) node { id idMal type format isAdult siteUrl title { userPreferred romaji } coverImage { medium } } } }
    }
  }
}`;

function cleanText(value='') {
  return String(value).replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&#039;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
}
function normalizeTitle(value='') { return cleanText(value).toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); }
async function cachedVideoSearch(key,run) {
  const cached=videoSearchCache.get(key);
  if(cached&&cached.expires>Date.now())return cached.value;
  const value=await run();
  videoSearchCache.set(key,{value,expires:Date.now()+VIDEO_CACHE_TTL});
  return value;
}

// AniList already documents official streaming sites; keep only https URLs.
const OFFICIAL_LINK_HOSTS = /(crunchyroll\.com|netflix\.com|hulu\.com|disneyplus\.com|primevideo\.com|amazon\.[a-z.]+|hidive\.com|wakanim\.tv|bilibili\.tv|iq\.com|iqiyi\.com|vrv\.co|youtube\.com|tv\.apple\.com|microsoft\.com|kinopoisk\.ru|okko\.tv|ivi\.ru|amediateka\.ru|more\.tv|wink\.ru|kion\.ru|start\.ru|premier\.one)/i;
const OFFICIAL_LINK_SITES = /(crunchyroll|netflix|hulu|hidive|wakanim|bilibili|iqiyi|vrv|amazon|prime video|disney|apple tv|youtube|kinopoisk|okko|ivi|amediateka|more\.tv|wink|kion|start|premier)/i;
const httpsUrl = value => { try { const url = new URL(String(value || '')); return url.protocol === 'https:' ? url.href : ''; } catch { return ''; } };

export function pickOfficialLinks(links = []) {
  const seen = new Set();
  return links
    .map(link => ({ name: String(link?.site || '').replace(/\s+/g, ' ').trim(), url: httpsUrl(link?.url) }))
    .filter(link => link.url && !seen.has(link.url) && (OFFICIAL_LINK_SITES.test(link.name) || OFFICIAL_LINK_HOSTS.test(link.url)))
    .filter(link => seen.has(link.url) ? false : (seen.add(link.url), true))
    .slice(0, 8);
}

function mapAniList(media) {
  const isNovel = media.type === 'MANGA' && ['NOVEL', 'LIGHT_NOVEL'].includes(media.format);
  const kind = media.type === 'ANIME' ? 'Аниме' : isNovel ? 'Ранобэ' : 'Манга';
  const title = media.title?.userPreferred || media.title?.english || media.title?.romaji || 'Без названия';
  const streamingEpisodes = (media.streamingEpisodes || [])
    .map(episode => ({ title: cleanText(episode.title || ''), site: String(episode.site || ''), url: httpsUrl(episode.url), thumbnail: httpsUrl(episode.thumbnail) }))
    .filter(episode => episode.url)
    .slice(0, 100);
  const related = (media.relations?.edges || []).filter(edge => edge.node?.siteUrl && !edge.node.isAdult).slice(0, 8).map(edge => ({
    id: `anilist-${edge.node.id}`,
    title: edge.node.title?.userPreferred || edge.node.title?.romaji || 'Связанная история',
    relation: edge.relationType?.replaceAll('_', ' ').toLowerCase() || 'Связано',
    kind: edge.node.type === 'ANIME' ? 'Аниме' : ['NOVEL', 'LIGHT_NOVEL'].includes(edge.node.format) ? 'Ранобэ' : 'Манга',
    url: edge.node.siteUrl, image: edge.node.coverImage?.medium || '',
  }));
  return {
    id: `anilist-${media.id}`, anilistId: media.id, malId: media.idMal || null,
    title, alt: media.title?.english || media.title?.romaji || title,
    type: media.isAdult ? '18+' : kind, mediaType: media.type, format: media.format,
    year: media.seasonYear || '—', rating: media.averageScore ? (media.averageScore / 10).toFixed(1) : '—',
    episodes: media.type === 'ANIME' ? `${media.episodes || '?'} серий` : `${media.volumes || '?'} томов`,
    genres: media.genres || [], label: media.isAdult ? '18+' : media.averageScore >= 85 ? 'ВЫСОКИЙ РЕЙТИНГ' : kind.toUpperCase(),
    cover: media.coverImage?.extraLarge || media.coverImage?.large || '', banner: media.bannerImage || '',
    description: cleanText(media.description || 'Описание пока не добавлено.'),
    url: media.siteUrl, source: 'AniList', isAdult: Boolean(media.isAdult),
    trailer: media.trailer?.id ? { site: media.trailer.site, id: media.trailer.id } : null,
    relations: related, popularity: media.popularity || 0, titleKey: normalizeTitle(title),
    totalEpisodes: media.type === 'ANIME' ? Number(media.episodes) || null : Number(media.chapters) || null,
    nextEpisode: media.nextAiringEpisode ? { episode: Number(media.nextAiringEpisode.episode) || null, airingAt: Number(media.nextAiringEpisode.airingAt) || null } : null,
    officialLinks: pickOfficialLinks(media.externalLinks),
    streamingEpisodes,
  };
}

function mapJikan(item, kind) {
  const isNovel = ['Novel', 'Light Novel'].includes(item.type);
  const mediaType = kind === 'anime' ? 'ANIME' : 'MANGA';
  const title = item.title_english || item.title || item.title_japanese || 'Без названия';
  return {
    id: `jikan-${kind}-${item.mal_id}`, anilistId: null, malId: item.mal_id,
    title, alt: item.title || title,
    type: isNovel ? 'Ранобэ' : kind === 'anime' ? 'Аниме' : 'Манга', mediaType,
    format: item.type || '', year: item.year || item.published?.from?.slice(0, 4) || '—',
    rating: item.score ? Number(item.score).toFixed(1) : '—',
    episodes: kind === 'anime' ? `${item.episodes || '?'} серий` : `${item.volumes || '?'} томов`,
    genres: (item.genres || []).map(g => g.name),
    label: item.score >= 8.5 ? 'ВЫСОКИЙ РЕЙТИНГ' : kind === 'anime' ? 'АНИМЕ' : isNovel ? 'РАНОБЭ' : 'МАНГА',
    cover: item.images?.jpg?.large_image_url || item.images?.jpg?.image_url || '', banner: '',
    description: cleanText(item.synopsis || 'Описание пока не добавлено.'),
    url: item.url, source: 'MyAnimeList · Jikan', isAdult: false,
    trailer: item.trailer?.youtube_id ? { site: 'YouTube', id: item.trailer.youtube_id } : null,
    relations: [], popularity: item.members || 0, titleKey: normalizeTitle(title),
  };
}

function mapKitsu(resource, included=[]) {
  const a=resource.attributes||{};
  const isAnime=resource.type==='anime';
  const mediaType=isAnime?'ANIME':'MANGA';
  const subtype=String(a.subtype||'').toLowerCase();
  const isNovel=!isAnime&&['novel','lightnovel','light novel'].includes(subtype);
  const title=a.titles?.en||a.titles?.en_jp||a.canonicalTitle||a.titles?.ja_jp||'Без названия';
  const categoryIds=new Set((resource.relationships?.categories?.data||[]).map(x=>x.id));
  const genres=included.filter(x=>x.type==='categories'&&categoryIds.has(x.id)).map(x=>x.attributes?.title).filter(Boolean).slice(0,5);
  const mappings=included.filter(x=>x.type==='mappings'&&x.attributes?.externalSite?.startsWith('myanimelist/'));
  const malMapping=mappings.find(x=>x.attributes.externalSite===`myanimelist/${isAnime?'anime':'manga'}`);
  const rating=Number(a.averageRating||0);
  return {
    id:`kitsu-${resource.type}-${resource.id}`, kitsuId:resource.id, malId:malMapping?Number(malMapping.attributes.externalId)||null:null,
    anilistId:null, title, alt:a.titles?.en_jp||a.titles?.ja_jp||title,
    type:a.nsfw?'18+':isAnime?'Аниме':isNovel?'Ранобэ':'Манга', mediaType, format:a.subtype||'',
    year:a.startDate?.slice(0,4)||'—', rating:rating?(rating/10).toFixed(1):'—',
    episodes:isAnime?`${a.episodeCount||'?'} серий`:`${a.volumeCount||'?'} томов`,
    genres, label:a.nsfw?'18+':isAnime?'ANIME':isNovel?'РАНОБЭ':'MANGA',
    cover:a.posterImage?.large||a.posterImage?.original||a.posterImage?.medium||'',
    banner:a.coverImage?.large||a.coverImage?.original||'',
    description:cleanText(a.synopsis||a.description||'Описание пока не добавлено.'),
    url:`https://kitsu.io/${isAnime?'anime':'manga'}/${encodeURIComponent(a.slug||resource.id)}`,
    source:'Kitsu', isAdult:Boolean(a.nsfw),
    trailer:a.youtubeVideoId?{site:'YouTube',id:a.youtubeVideoId}:null,
    relations:[], popularity:a.userCount||0, titleKey:normalizeTitle(title),
    streamingUrl:resource.relationships?.streamingLinks?.links?.related||`${KITSU_URL}/${resource.type}/${resource.id}/streaming-links?include=streamer`,
  };
}

async function queryAniList({query,filter,adult,page,signal}) {
  const type=filter==='Аниме'?'ANIME':['Манга','Ранобэ'].includes(filter)?'MANGA':null;
  const format=filter==='Ранобэ'?'NOVEL':null;
  const response=await fetch(ANILIST_URL,{method:'POST',signal,headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({query:MEDIA_QUERY,variables:{page,search:query||null,type,format,isAdult:Boolean(adult)}})});
  if(!response.ok)throw new Error(`AniList ответил ${response.status}`);
  const json=await response.json();
  if(json.errors?.length)throw new Error(json.errors[0].message||'Ошибка AniList API');
  const result=json.data?.Page;
  return {items:(result?.media||[]).map(mapAniList),hasNext:Boolean(result?.pageInfo?.hasNextPage)};
}

async function queryJikan({query,filter,page,signal}) {
  if(filter==='18+'||!['Все','Аниме','Манга','Ранобэ'].includes(filter))return {items:[],hasNext:false};
  const kinds=filter==='Аниме'?['anime']:filter==='Манга'||filter==='Ранобэ'?['manga']:['anime','manga'];
  const results=await Promise.all(kinds.map(async kind=>{
    const params=new URLSearchParams({page:String(page),limit:String(PAGE_SIZE),order_by:'members',sort:'desc',sfw:'true'});
    if(query)params.set('q',query);
    if(filter==='Ранобэ'&&kind==='manga')params.set('type','lightnovel');
    const response=await fetch(`${JIKAN_URL}/${kind}?${params}`,{signal,headers:{Accept:'application/json'}});
    if(response.status===429)throw new Error('MyAnimeList/Jikan временно ограничил запросы. Подождите несколько секунд.');
    if(!response.ok)throw new Error(`Jikan ответил ${response.status}`);
    const json=await response.json();
    return {items:(json.data||[]).map(item=>mapJikan(item,kind)),hasNext:Boolean(json.pagination?.has_next_page)};
  }));
  return {items:results.flatMap(result=>result.items),hasNext:results.some(result=>result.hasNext)};
}

async function queryKitsu({query,filter,page,signal}) {
  if(filter==='18+'||!['Все','Аниме','Манга','Ранобэ'].includes(filter))return {items:[],hasNext:false};
  const kinds=filter==='Аниме'?['anime']:['Манга','Ранобэ'].includes(filter)?['manga']:['anime','manga'];
  const results=await Promise.all(kinds.map(async kind=>{
    const params=new URLSearchParams({'page[limit]':String(PAGE_SIZE),'page[offset]':String((page-1)*PAGE_SIZE),'sort':'-userCount','include':'categories,mappings'});
    if(query)params.set('filter[text]',query);
    if(filter==='Ранобэ'&&kind==='manga')params.set('filter[subtype]','lightnovel');
    const response=await fetch(`${KITSU_URL}/${kind}?${params}`,{signal,headers:{Accept:'application/vnd.api+json'}});
    if(response.status===429)throw new Error('Kitsu временно ограничил запросы. Попробуйте ещё раз через несколько секунд.');
    if(!response.ok)throw new Error(`Kitsu ответил ${response.status}`);
    const json=await response.json();
    return {items:(json.data||[]).map(item=>mapKitsu(item,json.included||[])),hasNext:Boolean(json.links?.next)};
  }));
  return {items:results.flatMap(result=>result.items),hasNext:results.some(result=>result.hasNext)};
}

function videoDuration(seconds=0) {
  const value=Number(seconds)||0;
  if(!value)return 'Видео';
  const hours=Math.floor(value/3600),minutes=Math.floor(value%3600/60),remaining=value%60;
  return hours?`${hours}:${String(minutes).padStart(2,'0')}:${String(remaining).padStart(2,'0')}`:`${minutes}:${String(remaining).padStart(2,'0')}`;
}

async function queryYouTubeVideos({query,apiKey,signal}) {
  const params=new URLSearchParams({part:'snippet',q:query,type:'video',maxResults:'12',safeSearch:'strict',key:apiKey});
  const response=await fetch(`https://www.googleapis.com/youtube/v3/search?${params}`,{signal,headers:{Accept:'application/json'}});
  const json=await response.json();
  if(!response.ok)throw new Error(json.error?.message||`YouTube Data API ответил ${response.status}`);
  return {items:(json.items||[]).filter(entry=>entry.id?.videoId).map(entry=>{
    const id=entry.id.videoId,snippet=entry.snippet||{};
    return {id:`youtube-video-${id}`,title:cleanText(snippet.title||'Видео YouTube'),alt:cleanText(snippet.channelTitle||''),type:'Видео',mediaType:'VIDEO',format:'YouTube',year:snippet.publishedAt?.slice(0,4)||'—',rating:'—',episodes:'Видео',genres:[cleanText(snippet.channelTitle||'YouTube')],label:'YOUTUBE',cover:snippet.thumbnails?.high?.url||snippet.thumbnails?.medium?.url||snippet.thumbnails?.default?.url||'',banner:'',description:cleanText(snippet.description||''),url:`https://www.youtube.com/watch?v=${encodeURIComponent(id)}`,videoEmbedUrl:`https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?autoplay=1&rel=0`,source:'YouTube',sources:['YouTube'],isAdult:false,trailer:null,relations:[],popularity:0,titleKey:normalizeTitle(snippet.title||id)};
  }),hasNext:false};
}

async function queryVkVideos({query,accessToken,signal}) {
  const params={q:query,v:'5.243',count:'12',sort:'2',adult:'0',extended:'1'};
  const headers={Accept:'application/json',Authorization:`Bearer ${accessToken}`};
  let json,status=200;
  if(Capacitor.isNativePlatform()){
    const response=await CapacitorHttp.get({url:'https://api.vk.ru/method/video.search',params,headers,connectTimeout:15000,readTimeout:20000});
    json=response.data;status=response.status;
  }else{
    const response=await fetch(`https://api.vk.ru/method/video.search?${new URLSearchParams(params)}`,{signal,headers});
    json=await response.json();status=response.status;
  }
  if(status<200||status>=300||json.error){
    const message=json.error?.error_msg||`VK API ответил ${status}`;
    if(Number(json.error?.error_code)===1051||/method is not available for this profile type|method is unavailable with current profile type/i.test(message)){
      const error=new Error('VK ID успешно авторизовал пользователя, но VK API отказал в video.search: тип профиля/токена не поддерживает этот метод (1051). Это ограничение типа ключа VK API, а не VPN и не обычная настройка доступа. Повторный вход или обновление токена не исправят его.');
      error.code='VK_METHOD_PROFILE_UNSUPPORTED';
      throw error;
    }
    if(/access[_ ]token.*(another|different|друг).*ip|ip.*(another|different|друг).*access[_ ]token/i.test(message)){
      const error=new Error('VK привязал access token к другому IP-адресу. Оставьте VPN подключённым к одному серверу и используйте одинаковый маршрут для AniStream и VK ID. Нажмите «Переподключить VK» в настройках и повторите поиск.');
      error.code='VK_TOKEN_IP_MISMATCH';
      throw error;
    }
    throw new Error(message);
  }
  const result=json.response||{};
  return {items:(result.items||[]).filter(video=>video.id&&video.owner_id).map(video=>{
    const id=String(video.id),owner=String(video.owner_id);
    const candidate=video.player||`https://vk.com/video_ext.php?oid=${encodeURIComponent(owner)}&id=${encodeURIComponent(id)}${video.access_key?`&hash=${encodeURIComponent(video.access_key)}`:''}`;
    const player=vkEmbed(candidate);
    const images=video.image||video.first_frame||[];
    return {id:`vk-video-${owner}-${id}`,title:cleanText(video.title||'Видео VK'),alt:cleanText(video.owner_name||''),type:'Видео',mediaType:'VIDEO',format:'VK Видео',year:'—',rating:'—',episodes:videoDuration(video.duration),genres:[cleanText(video.owner_name||'VK Видео')],label:'VK ВИДЕО',cover:images.at?.(-1)?.url||images.at?.(-1)?.with_padding||video.photo_320||'',banner:'',description:cleanText(video.description||''),url:`https://vk.com/video${owner}_${id}`,videoEmbedUrl:player,source:'VK Видео',sources:['VK Видео'],isAdult:false,trailer:null,relations:[],popularity:Number(video.views)||0,titleKey:normalizeTitle(video.title||id)};
  }).filter(video=>video.videoEmbedUrl),hasNext:false};
}

const RUTUBE_URL = 'https://rutube.ru/api';

export function rutubeVideoEmbed(videoId) {
  // Real RuTube ids are 32-char hex hashes, but accept any compact slug so a
  // shorter/older id still gets an embed URL instead of being dropped.
  const id = String(videoId || '').trim();
  return /^[a-z0-9_-]{6,}$/i.test(id) ? `https://rutube.ru/play/embed/${id}` : '';
}

export async function queryRutubeVideos({query,signal}) {
  const params = new URLSearchParams({ query, limit: '12', format: 'json' });
  const response = await fetch(`${RUTUBE_URL}/video/?${params}`, { signal, headers: { Accept: 'application/json' } });
  if (response.status === 429) throw new Error('RuTube временно ограничил запросы. Попробуйте через несколько секунд.');
  if (!response.ok) throw new Error(`RuTube ответил ${response.status}`);
  const json = await response.json();
  return {
    items: (json.results || []).map(video => {
      const frame = rutubeVideoEmbed(video.id) || (/^https:\/\//i.test(video.embed_url || '') ? video.embed_url : '');
      if (!frame) return null;
      return {
        id: `rutube-video-${video.id}`, title: cleanText(video.title || 'Видео RuTube'), alt: cleanText(video.author?.name || ''),
        type: 'Видео', mediaType: 'VIDEO', format: 'RuTube', year: String(video.created_ts || '').slice(0, 4) || '—', rating: '—',
        episodes: videoDuration(video.duration), genres: [cleanText(video.author?.name || 'RuTube')], label: 'RUTUBE',
        cover: httpsUrl(video.thumbnail_url), banner: '', description: cleanText(video.description || ''),
        url: `https://rutube.ru/video/${video.id}/`, videoEmbedUrl: frame, source: 'RuTube', sources: ['RuTube'],
        isAdult: false, trailer: null, relations: [], popularity: Number(video.hits) || 0, titleKey: normalizeTitle(video.title || video.id),
      };
    }).filter(Boolean),
    hasNext: Boolean(json.has_next),
  };
}

/**
 * In-app search for one source.
 *
 * «Найти вручную» used to be a row of external links, which sent the user to a
 * third-party website. The owner wants the search to happen inside the app, so
 * every button here returns cards that open in the built-in player or reader.
 * The order of the branches matters: RuTube and AniLibria both play in-app.
 */
export async function searchSource(source, query, { signal, youtubeApiKey = '', vkAccessToken = '' } = {}) {
  const trimmed = String(query || '').trim();
  if (!trimmed) return { source, items: [], status: 'empty', message: 'Пустой запрос.' };
  try {
    if (source === 'Remanga') {
      const result = await searchManga(trimmed, { limit: 12, signal });
      return { source, items: result.items, status: result.items.length ? 'ok' : 'empty', message: result.items.length ? '' : 'Remanga ничего не нашла по этому названию.' };
    }
    if (source === 'RuTube') {
      const result = await withDeadline(queryRutubeVideos({ query: trimmed, signal }), SOURCE_DEADLINE_MS, 'RuTube не ответил вовремя');
      return { source, items: result.items, status: result.items.length ? 'ok' : 'empty', message: result.items.length ? '' : 'RuTube ничего не нашёл по этому названию.' };
    }
    if (source === 'AniLibria') {
      const matches = rankMatches(await findAnilibriaMatches(trimmed, { signal }), trimmed).slice(0, 6);
      return { source, items: matches, status: matches.length ? 'ok' : 'empty', message: matches.length ? '' : 'AniLibria ничего не нашла по этому названию.' };
    }
    if (source === 'YouTube') {
      if (!youtubeApiKey) {
        return { source, items: [], status: 'needs-key', message: 'YouTube отдаёт поиск только через официальный Data API: добавьте ключ в настройках источника.' };
      }
      const result = await queryYouTubeVideos({ query: trimmed, apiKey: youtubeApiKey, signal });
      return { source, items: result.items, status: result.items.length ? 'ok' : 'empty', message: result.items.length ? '' : 'YouTube ничего не нашёл.' };
    }
    if (source === 'VK Видео') {
      if (!vkAccessToken) {
        return { source, items: [], status: 'needs-key', message: 'VK Видео отвечает на поиск после подключения VK ID в настройках.' };
      }
      const result = await queryVkVideos({ query: trimmed, accessToken: vkAccessToken, signal });
      return { source, items: result.items, status: result.items.length ? 'ok' : 'empty', message: result.items.length ? '' : 'VK Видео ничего не нашёл.' };
    }
    return { source, items: [], status: 'unsupported', message: `${source} не отдаёт открытый поиск, поэтому внутри приложения его нет.` };
  } catch (error) {
    return { source, items: [], status: 'error', message: `${source}: ${error.message || 'ошибка сети'}` };
  }
}

/**
 * Searches RuTube for episodes of a title so they can play in an in-app iframe.
 * Used as the playback fallback when AniLibria has no HLS source: RuTube
 * embeds are legal, work from Russia, and render inside the app.
 */
export async function findRutubeEpisodes(title, { signal } = {}) {
  const query = String(title || '').trim();
  if (!query) return [];
  try {
    const result = await withDeadline(queryRutubeVideos({ query: `${query} серия`, signal }), SOURCE_DEADLINE_MS, 'RuTube не ответил вовремя');
    return (result.items || []).slice(0, 12);
  } catch { return []; }
}

export async function searchCatalog({query='',filter='Все',adult=false,page=1,signal,videoCredentials={},sourceFilter='Все источники',videoQuery='',refreshVkAccessToken=null}) {
  const requests=[];
  const skipped=[];
  const allSources=sourceFilter==='Все источники';
  const catalogSources=allSources||sourceFilter==='Каталоги';
  const metadataAllowed=filter!=='Видео'&&sourceFilter!=='VK Видео'&&sourceFilter!=='YouTube'&&sourceFilter!=='RuTube'&&sourceFilter!=='Яндекс Видео';
  const videoOnlyFilter=filter==='Видео';
  const allowAniList=metadataAllowed&&(catalogSources||sourceFilter==='AniList'||(filter==='18+'&&allSources));
  const allowJikan=metadataAllowed&&filter!=='18+'&&(catalogSources||sourceFilter==='Jikan');
  const allowKitsu=metadataAllowed&&filter!=='18+'&&(catalogSources||sourceFilter==='Kitsu');
  if(allowAniList)requests.push({name:'AniList',run:queryAniList({query,filter,adult:filter==='18+'&&adult,page,signal})});
  if(allowJikan)requests.push({name:'MyAnimeList / Jikan',run:queryJikan({query,filter,page,signal})});
  if(allowKitsu)requests.push({name:'Kitsu',run:queryKitsu({query,filter,page,signal})});
  // AniLibria is the only source here that actually hosts video with Russian
  // dubbing, and it stays reachable when AniList/Jikan/Kitsu do not.
  const allowAnilibria=filter!=='18+'&&filter!=='Манга'&&filter!=='Ранобэ'&&(catalogSources||sourceFilter==='AniLibria');
  if(allowAnilibria)requests.push({name:'AniLibria',run:fetchAnilibriaCatalog({search:query,page,signal})});

  const explicitVideoSource=['VK Видео','YouTube','RuTube'].includes(sourceFilter);
  const allowVideo=filter!=='18+'&&(allSources||explicitVideoSource);
  const defaultVideoQuery=filter==='Манга'?'аниме манга':'аниме';
  const effectiveVideoQuery=String(query||videoQuery||defaultVideoQuery).trim();
  if(allowVideo&&page===1){
    const allowYouTube=allSources||sourceFilter==='YouTube';
    const allowVk=allSources||sourceFilter==='VK Видео';
    // RuTube needs no credentials, so it is only queried when it is meaningful:
    // the user opened the video feed or typed a search query.
    const allowRutube=(allSources||sourceFilter==='RuTube')&&(videoOnlyFilter||Boolean(String(query||'').trim()));
    if(allowYouTube){
      if(videoCredentials.youtubeApiKey)requests.push({name:'YouTube',run:cachedVideoSearch(`youtube:${normalizeTitle(effectiveVideoQuery)}`,()=>queryYouTubeVideos({query:effectiveVideoQuery,apiKey:videoCredentials.youtubeApiKey,signal}))});
      else skipped.push({name:'YouTube',status:'skipped',message:'Для карточек YouTube нужен API key; настройте его в настройках источника.'});
    }
    if(allowVk){
      if(videoCredentials.vkAccessToken)requests.push({name:'VK Видео',run:(async()=>{
        const cacheKey=`vk:${normalizeTitle(effectiveVideoQuery)}`;
        try{return await cachedVideoSearch(cacheKey,()=>queryVkVideos({query:effectiveVideoQuery,accessToken:videoCredentials.vkAccessToken,signal}));}
        catch(error){
          if(error.code!=='VK_TOKEN_IP_MISMATCH'||typeof refreshVkAccessToken!=='function')throw error;
          let refreshedToken='';
          try{refreshedToken=await refreshVkAccessToken();}
          catch(refreshError){throw new Error(`${error.message} Автообновление не помогло: ${refreshError.message}`);}
          if(!refreshedToken)throw error;
          return cachedVideoSearch(cacheKey,()=>queryVkVideos({query:effectiveVideoQuery,accessToken:refreshedToken,signal}));
        }
      })()});
      else skipped.push({name:'VK Видео',status:'skipped',message:'Подключите VK ID, чтобы искать видео по категории и названию.'});
    }
  if(allowVideo&&page===1&&allowRutube){
    requests.push({name:'RuTube',run:cachedVideoSearch(`rutube:${normalizeTitle(effectiveVideoQuery)}`,()=>queryRutubeVideos({query:effectiveVideoQuery,signal}))});
  }
  }
  if(sourceFilter==='Яндекс Видео')skipped.push({name:'Яндекс Видео',status:'skipped',message:'В приложении не подключён официальный API карточек Яндекс Видео.'});

  // A blocked mobile network can leave a fetch pending forever; with a hard
  // deadline every source settles, so the catalogue always renders.
  const settled=await Promise.all(requests.map(async request=>({
    name:request.name,
    result:await Promise.allSettled([withDeadline(request.run,SOURCE_DEADLINE_MS,`${request.name} не ответил за ${Math.round(SOURCE_DEADLINE_MS/1000)} с`)]).then(x=>x[0]),
  })));
  const successes=settled.filter(x=>x.result.status==='fulfilled');
  const failed=settled.filter(x=>x.result.status==='rejected');
  // The bundled shelf can always fill an anime grid, so an unreachable
  // metadata API must not turn the whole screen into an error.
  const shelfEligible=!videoOnlyFilter&&!['Манга','Ранобэ','18+'].includes(filter);
  if(!shelfEligible&&requests.length&&!successes.length&&requests.some(request=>['AniList','MyAnimeList / Jikan','Kitsu'].includes(request.name)))throw failed[0]?.result.reason||new Error('Подключённые каталоги недоступны.');
  const sourceResults=successes.map(x=>x.result.value);
  const items=[];
  const byMalId=new Map();
  const byTitle=new Map();
  const otherMetadataAvailable=successes.some(entry=>['AniList','MyAnimeList / Jikan','Kitsu'].includes(entry.name));
  for(const item of sourceResults.flatMap(result=>result.items)){
    item.sources=[...new Set([...(item.sources||[]),item.source].filter(Boolean))];
    if(item.isAdult&&!adult&&filter!=='18+')continue;
    if(filter==='18+'&&!item.isAdult)continue;
    if(filter==='Ранобэ'&&item.type!=='Ранобэ')continue;
    if(filter==='Видео'&&item.mediaType!=='VIDEO')continue;
    // AniLibria entries carry playback data, so they are merged into an
    // existing card but never become the card itself (that would duplicate
    // the same title across sources).
    // Match on MAL id, shared title, or — for AniLibria entries that carry no
    // MAL id — on the Russian title of an already-known card.
    // AniLibria releases are attached ONLY to a card that tells the same story.
    // The old fallback ("the only card without playback data") is what made
    // every poster open «Я перевоплотился в гоблина»: the single AniLibria
    // release was glued onto whichever card happened to come first.
    const match=item.mediaType==='VIDEO'?null:(item.malId&&byMalId.get(item.malId))||byTitle.get(`${item.mediaType}:${item.titleKey}`)||(item.anilibriaId?byTitle.get(`Аниме:${normalizeTitle(item.russianTitle||'')}`):null)
      ||(item.anilibriaId?items.find(existing=>existing.mediaType!=='VIDEO'&&isSameStory(item.russianTitle||item.title,existing)):null);
    if(match){
      match.sources=[...new Set([...(match.sources||[]),...(item.sources||[])])];
      match.streamingUrl ||= item.streamingUrl;
      match.kitsuId ||= item.kitsuId;
      if(!match.cover)match.cover=item.cover;
      if(!match.banner)match.banner=item.banner;
      if(!match.trailer)match.trailer=item.trailer;
      if(!match.genres?.length)match.genres=item.genres;
      if(item.officialLinks?.length){
        const seen=new Set((match.officialLinks||[]).map(link=>link.url));
        match.officialLinks=[...(match.officialLinks||[]),...item.officialLinks.filter(link=>!seen.has(link.url))].slice(0,10);
      }
      if(!match.streamingEpisodes?.length)match.streamingEpisodes=item.streamingEpisodes||[];
      if(!match.nextEpisode&&item.nextEpisode)match.nextEpisode=item.nextEpisode;
      if(!match.totalEpisodes&&item.totalEpisodes)match.totalEpisodes=item.totalEpisodes;
      if(match.shelf&&!match.cover&&item.cover)match.cover=item.cover;
      if(item.source==='AniLibria'){
        match.anilibriaId||=item.anilibriaId;
        match.episodeList||=item.episodeList;
        match.playable||=item.playable;
        match.voice||=item.voice;
        if(!match.russianTitle)match.russianTitle=item.russianTitle;
      }
      if(item.malId)byMalId.set(item.malId,match);
      continue;
    }
    // An AniLibria entry becomes its own card when it could not enrich an
    // existing one — including during a search, where it is exactly the result
    // the user asked for and the only card that can actually play.
    if(item.anilibriaId&&otherMetadataAvailable&&!String(query||'').trim())continue;
    items.push(item);
    if(item.malId)byMalId.set(item.malId,item);
    byTitle.set(`${item.mediaType}:${item.titleKey}`,item);
  }
  // Ask the Rust core how many distinct cards remain (dedupe by MAL id or
  // folded title). The JS pass above already merged playback data into cards,
  // so this only validates the result and gives the UI exact stats.
  const mergeStats=mergeCatalogue(items);
  if(mergeStats&&mergeStats.cards>0&&mergeStats.cards<items.length){
    // Drop the duplicates the core identified, keeping the enriched survivors.
    const seen=new Map();
    for(const item of items){
      const key=item.anilibriaId&&!item.malId?`al:${item.russianTitle}`:(item.malId?`mal:${item.malId}`:`title:${item.titleKey}:${item.mediaType}`);
      const existing=seen.get(key);
      if(!existing){seen.set(key,item);continue;}
      // keep the card that knows more (playback data, richer metadata)
      const score=entry=>(entry.anilibriaId?2:0)+(entry.source==='AniLibria'?0:1)+(entry.cover?1:0);
      if(score(item)>score(existing))seen.set(key,item);
    }
    items.length=0;
    items.push(...seen.values());
  }
  items.sort((a,b)=>b.popularity-a.popularity);
  // Last line of defence: if the metadata catalogues are unreachable (typical
  // for RU mobile networks) the catalogue shows the bundled shelf instead of
  // an empty screen. The shelf is clearly labelled and still opens the
  // in-app player search.
  // Fill the grid even when the live sources answered with only one or two
  // titles: a nearly empty catalogue is indistinguishable from a broken app.
  const shelfUsed=shelfEligible&&items.filter(item=>!item.shelf).length<SHELF_MIN_ITEMS;
  if(shelfUsed){
    // Skip a shelf card when the same title already arrived from a live source
    // (live AniLibria entries carry no malId, so titles must be compared too).
    const known=new Set(items.flatMap(item=>[item.id,item.malId].filter(Boolean)));
    const knownTitles=new Set(items.map(item=>normalizeTitle(item.russianTitle||item.title)));
    for(const item of offlineShelf()){
      if(known.has(item.id)||known.has(item.malId))continue;
      if(knownTitles.has(normalizeTitle(item.russianTitle||item.title)))continue;
      items.push(item);
    }
  }
  const health=[...settled.map(x=>({name:x.name,status:x.result.status==='fulfilled'?'ok':'error',message:x.result.status==='rejected'?String(x.result.reason?.message||x.result.reason):''})),...skipped];
  if(filter==='18+')health.push({name:'MyAnimeList / Jikan',status:'skipped',message:'18+ запрашивается только из AniList после подтверждения возраста.'},{name:'Kitsu',status:'skipped',message:'Публичный API Kitsu не отдаёт NSFW без авторизации.'});
  return {
    items,hasNext:sourceResults.some(result=>result.hasNext),
    sources:successes.map(x=>x.name),health,shelfUsed,mergeStats,
    warning:failed.length?`${failed.map(x=>`${x.name}: ${String(x.result.reason?.message||x.result.reason||'ошибка').slice(0,220)}`).join(' · ')}. Показаны результаты ответивших источников.`:'',
  };
}
export async function findKitsuStreaming(item,signal) {
  if(item.isAdult)return [];
  let resourceId=item.kitsuId;
  let resourceType=item.mediaType==='ANIME'?'anime':'manga';
  if(!resourceId){
    const params=new URLSearchParams({'filter[text]':item.title,'page[limit]':'8','include':'mappings'});
    const response=await fetch(`${KITSU_URL}/${resourceType}?${params}`,{signal,headers:{Accept:'application/vnd.api+json'}});
    if(!response.ok)throw new Error(`Kitsu поиск провайдера ответил ${response.status}`);
    const json=await response.json();
    const candidates=json.data||[];
    const matched=item.malId?candidates.find(candidate=>{
      const candidateMappingIds=new Set((candidate.relationships?.mappings?.data||[]).map(ref=>ref.id));
      return (json.included||[]).some(mapping=>mapping.type==='mappings'&&candidateMappingIds.has(mapping.id)&&mapping.attributes?.externalSite===`myanimelist/${resourceType}`&&mapping.attributes?.externalId===String(item.malId));
    })?.id:null;
    const fallback=candidates.find(candidate=>normalizeTitle(candidate.attributes?.canonicalTitle)===normalizeTitle(item.title))||candidates[0];
    resourceId=matched||fallback?.id;
  }
  if(!resourceId)return [];
  const url=item.streamingUrl||`${KITSU_URL}/${resourceType}/${resourceId}/streaming-links?include=streamer`;
  const response=await fetch(url,{signal,headers:{Accept:'application/vnd.api+json'}});
  if(!response.ok)throw new Error(`Kitsu-ссылки ответили ${response.status}`);
  const json=await response.json();
  const streamers=new Map((json.included||[]).filter(x=>x.type==='streamers').map(x=>[x.id,x.attributes?.siteName||'Официальный сервис']));
  return (json.data||[]).map(link=>{
    const raw=link.attributes?.url||'';
    const httpsUrl=raw.replace(/^http:/i,'https:');
    const streamerId=link.relationships?.streamer?.data?.id;
    let name=streamers.get(streamerId)||'';
    if(!name){try{name=new URL(httpsUrl).hostname.replace(/^www\./,'');}catch{name='Сервис просмотра';}}
    return {name,url:httpsUrl,subs:link.attributes?.subs||[],dubs:link.attributes?.dubs||[]};
  }).filter(link=>/^https:\/\//i.test(link.url));
}

export const SOURCE_DETAILS=[
  {name:'AniList',group:'catalog',description:'Каталог аниме и манги, рейтинги, связи, официальные страницы (externalLinks) и прямые ссылки на серии официальных плееров (streamingEpisodes).',url:'https://anilist.co',api:ANILIST_URL},
  {name:'MyAnimeList / Jikan',group:'catalog',description:'Дополнительные карточки и поиск каталога MyAnimeList. Не предоставляет эпизоды.',url:'https://myanimelist.net',api:`${JIKAN_URL}/anime`},
  {name:'Kitsu',group:'catalog',description:'Каталог аниме и манги; иногда публикует официальные страницы сервисов просмотра.',url:'https://kitsu.io',api:`${KITSU_URL}/anime`},
  {name:'AniLibria',group:'player',statusLabel:'Встроенный HLS',statusClass:'supported',description:'Русская озвучка и прямые HLS-ссылки на серии: видео воспроизводится внутри AniStream через hls.js, без перехода на сторонний сайт.',url:'https://anilibria.tv',api:'https://anilibria.top/api/v1/anime/releases/latest'},
  {name:'Shikimori',group:'catalog',statusLabel:'Русские названия',statusClass:'supported',description:'Публичный API Shikimori даёт русские названия и лицензионные имена, поэтому поиск по RuTube/VK/YouTube идёт по правильному запросу.',url:'https://shikimori.one',api:'https://shikimori.one/api/animes'},
  {name:'YouTube',group:'player',statusLabel:'Нужен Data API key',statusClass:'limited',description:'При настроенном YouTube Data API key поиск видео по названию добавляется в каталог; ролики открываются в встроенном YouTube player.',url:'https://www.youtube.com'},
  {name:'VK Видео',group:'player',statusLabel:'VK ID OAuth',statusClass:'limited',description:'После авторизации через VK ID приложение запрашивает официальный video.search; доступ зависит от прав, разрешённых VK этому приложению.',url:'https://vk.com/video'},
  {name:'RuTube',group:'player',statusLabel:'Публичный API',statusClass:'supported',description:'Поиск видео через публичный API rutube.ru/api/video и встроенный плеер play/embed; не требует ключей и авторизации.',url:'https://rutube.ru'},
  {name:'Kodik',group:'player',statusLabel:'Парсер страницы плеера',statusClass:'limited',description:'Встраивает HTTPS-страницу плеера с домена Kodik; автоматическое сканирование каталога и извлечение потоков не выполняются.',url:'https://kodik.info'},
  {name:'Jitsu / Jutsu',group:'player',statusLabel:'Нет адаптера',statusClass:'limited',description:'В этой сборке нет подтверждённого официального API/embed-интерфейса для автопоиска и воспроизведения.',url:''},
  {name:'Amediateka',group:'player',statusLabel:'Официальный плеер',statusClass:'limited',description:'Встраивает только официальный HTTPS URL; может потребоваться подписка, вход и разрешение сервиса на iframe.',url:'https://www.amediateka.ru'},
  {name:'CDN / MP4 / WebM / HLS',group:'player',statusLabel:'Прямой поток',statusClass:'supported',description:'HTML5 video для прямых MP4/WebM и HLS через hls.js. CDN — доставка потока, а не каталог для поиска.',url:''},
  {name:'Яндекс Видео',group:'player',statusLabel:'Агрегатор поиска',statusClass:'limited',description:'Индексирует страницы разных сайтов; сам не предоставляет единый поток или embed-плеер.',url:'https://yandex.ru/video'},
];
