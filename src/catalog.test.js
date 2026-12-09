import test from 'node:test';
import assert from 'node:assert/strict';
import { searchCatalog, searchSource, findKitsuStreaming, SOURCE_DETAILS, pickOfficialLinks } from './catalog.js';

const response = payload => ({ ok: true, status: 200, json: async () => payload });
const anilistItem = ({ id=1, idMal=77, isAdult=false }={}) => ({
  id, idMal, type: 'ANIME', format: 'TV', siteUrl: `https://anilist.co/anime/${id}`,
  description: '<b>A live catalog description.</b>', episodes: 12, chapters: null, volumes: null,
  averageScore: 88, popularity: 9000, seasonYear: 2024, genres: ['Action'], isAdult,
  bannerImage: null, title: { userPreferred: 'Example title', romaji: 'Example title', english: 'Example' },
  coverImage: { extraLarge: 'https://img.example/cover.jpg', large: null, color: null },
  trailer: null, relations: { edges: [] },
});

test('combines catalogue results and keeps the AniList entry for a shared MAL id', async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async url => {
    if (String(url).includes('graphql.anilist.co')) return response({ data: { Page: { pageInfo: { hasNextPage: true }, media: [anilistItem()] } } });
    if (String(url).includes('api.jikan.moe')) return response({ data: [{ mal_id: 77, type: 'TV', title: 'Duplicate', title_english: 'Duplicate', year: 2024, score: 8.1, episodes: 12, genres: [], images: { jpg: { image_url: 'https://img.example/mal.jpg' } }, url: 'https://myanimelist.net/anime/77' }], pagination: { has_next_page: true } });
    return response({ data: [], included: [], links: {} });
  };
  const result = await searchCatalog({ filter: 'Аниме', page: 1 });
  const live = result.items.filter(item => !item.shelf);
  assert.equal(live.length, 1);
  assert.equal(live[0].title, 'Example title');
  assert.equal(result.items[0].source, 'AniList');
  assert.deepEqual(live[0].sources, ['AniList', 'MyAnimeList · Jikan']);
  assert.equal(result.hasNext, true);
  assert.deepEqual(result.sources, ['AniList', 'MyAnimeList / Jikan', 'Kitsu', 'AniLibria']);
  assert.equal(result.health.filter(source => ['AniList','MyAnimeList / Jikan','Kitsu'].includes(source.name)).every(source => source.status === 'ok'), true);
  assert.equal(result.health.find(source => source.name === 'YouTube').status, 'skipped');
  assert.equal(result.health.find(source => source.name === 'VK Видео').status, 'skipped');
});

test('adds YouTube and VK video cards to the shared catalog when local credentials are configured', async t => {
  const originalFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=originalFetch;});
  const calls=[];
  globalThis.fetch=async (url,options={})=>{
    const href=String(url);calls.push({href,method:options.method,body:options.body,headers:options.headers||{}});
    if(href.includes('graphql.anilist.co'))return response({data:{Page:{pageInfo:{hasNextPage:false},media:[]}}});
    if(href.includes('api.jikan.moe'))return response({data:[],pagination:{has_next_page:false}});
    if(href.includes('kitsu.io'))return response({data:[],included:[],links:{}});
    if(href.includes('youtube/v3/search'))return response({items:[{id:{videoId:'abcdefghijk'},snippet:{title:'Example episode',channelTitle:'Studio',publishedAt:'2024-01-01T00:00:00Z',thumbnails:{high:{url:'https://img.example/video.jpg'}}}}]});
    if(href.includes('api.vk.ru/method/video.search')){assert.equal(options.headers.Authorization,'Bearer test-token');return response({response:{count:1,items:[{id:12,owner_id:-34,title:'Another episode',owner_name:'Channel',duration:125,player:'https://vk.com/video_ext.php?oid=-34&id=12',image:[{url:'https://img.example/vk.jpg'}]}]}});}
    throw new Error(`Unexpected URL ${href}`);
  };
  const result=await searchCatalog({query:'Example title',filter:'Все',page:1,videoCredentials:{youtubeApiKey:'test-key',vkAccessToken:'test-token'}});
  const videos=result.items.filter(item=>item.mediaType==='VIDEO');
  assert.equal(videos.length,2);
  assert.deepEqual(new Set(videos.map(item=>item.source)),new Set(['YouTube','VK Видео']));
  assert.equal(videos.find(item=>item.source==='YouTube').videoEmbedUrl,'https://www.youtube-nocookie.com/embed/abcdefghijk?autoplay=1&rel=0');
  assert.equal(videos.find(item=>item.source==='VK Видео').videoEmbedUrl,'https://vk.com/video_ext.php?oid=-34&id=12');
  assert.ok(calls.some(call=>call.href.includes('key=test-key')));
  const vkCall=calls.find(call=>call.href.includes('api.vk.ru/method/video.search'));
  assert.equal(vkCall.href.includes('test-token'),false);
  assert.equal(vkCall.headers.Authorization,'Bearer test-token');
  assert.equal(result.health.find(source=>source.name==='YouTube').status,'ok');
  assert.equal(result.health.find(source=>source.name==='VK Видео').status,'ok');
});

test('adult catalogue is requested only after the adult filter is selected', async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push(String(url));
    const body = JSON.parse(options.body);
    assert.equal(body.variables.isAdult, true);
    return response({ data: { Page: { pageInfo: { hasNextPage: false }, media: [anilistItem({ id: 3, idMal: null, isAdult: true })] } } });
  };
  const result = await searchCatalog({ filter: '18+', adult: true, page: 1 });
  assert.equal(calls.length, 1);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].isAdult, true);
  assert.equal(result.health.find(source => source.name === 'Kitsu').status, 'skipped');
});

test('returns a useful error if every metadata source is unavailable', async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async () => { throw new Error('offline'); };
  // Anime grids are backstopped by the bundled shelf, so the manga grid is
  // the place where a total outage must surface as an error.
  await assert.rejects(searchCatalog({ filter: 'Манга', page: 1 }), /offline|Failed to fetch|AniLibria|не ответил/);
});

test('keeps the catalogue alive when AniList is blocked but AniLibria answers', async t => {
  const { clearAnilibriaCache } = await import('./anilibria.js');
  clearAnilibriaCache();
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async url => {
    const href = String(url);
    if (href.includes('anilibria')) return response({ data: [{
      id: 9000, name: { main: 'Фрирен', english: 'Frieren' }, year: 2023, type: { value: 'TV' },
      poster: { src: '/p.jpg' }, genres: [], members: [], description: 'desc',
      episodes: [{ id: 'e1', ordinal: 1, name: 'Серия 1', hls_720: 'https://cache.libria.fun/v/720/a.m3u8' }],
    }] });
    throw new Error('Failed to fetch');
  };
  const result = await searchCatalog({ filter: 'Аниме', page: 1 });
  const live=result.items.filter(item=>!item.shelf);
  assert.equal(live.length, 1);
  assert.equal(live[0].source, 'AniLibria');
  assert.equal(result.items.find(item=>!item.shelf).playable, true);
  assert.match(result.warning, /AniList/);
});

test('merges AniLibria playback data into an AniList card with the same title', async t => {
  const { clearAnilibriaCache } = await import('./anilibria.js');
  clearAnilibriaCache();
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async url => {
    const href = String(url);
    if (href.includes('graphql.anilist.co')) return response({ data: { Page: { pageInfo: { hasNextPage: false }, media: [anilistItem()] } } });
    if (href.includes('anilibria')) return response({ data: [{
      id: 9000, name: { main: 'Example title', english: 'Example' }, year: 2024, type: { value: 'TV' },
      poster: { src: '/p.jpg' }, genres: [], members: [], description: 'desc',
      episodes: [{ id: 'e1', ordinal: 1, hls_720: 'https://cache.libria.fun/v/720/a.m3u8' }],
    }] });
    return response({ data: [], included: [], links: {}, pagination: { has_next_page: false } });
  };
  const result = await searchCatalog({ filter: 'Аниме', page: 1 });
  const item = result.items.find(entry => entry.malId === 77);
  assert.equal(item.source, 'AniList');
  assert.equal(item.anilibriaId, 9000);
  assert.equal(item.russianTitle, 'Example title');
  assert.equal(item.episodeList.length, 1);
  assert.ok(item.sources.includes('AniLibria'));
});

test('uses Kitsu public catalog data when it has an entry not returned by the other APIs', async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async url => {
    const href=String(url);
    if(href.includes('graphql.anilist.co')) return response({data:{Page:{pageInfo:{hasNextPage:false},media:[]}}});
    if(href.includes('api.jikan.moe')) return response({data:[],pagination:{has_next_page:false}});
    if(href.includes('kitsu.io')) return response({data:[{id:'1555',type:'anime',attributes:{canonicalTitle:'Naruto Shippuden',titles:{en:'Naruto: Shippuden'},posterImage:{large:'https://img.example/kitsu.jpg'},averageRating:'84.07',episodeCount:500,userCount:210000,nsfw:false,youtubeVideoId:'1dy2zPPrKD0',slug:'naruto-shippuden'},relationships:{streamingLinks:{links:{related:'https://kitsu.io/api/edge/anime/1555/streaming-links'}}}}],included:[{id:'44',type:'mappings',attributes:{externalSite:'myanimelist/anime',externalId:'1735'}}],links:{next:null}});
    throw new Error(`Unexpected URL ${href}`);
  };
  const { clearAnilibriaCache } = await import('./anilibria.js');
  clearAnilibriaCache();
  const result=await searchCatalog({filter:'Аниме',page:1});
  const live=result.items.filter(item=>!item.shelf);
  assert.equal(live.length,1);
  assert.equal(live[0].source,'Kitsu');
  // AniLibria is unreachable here and must not be glued onto an unrelated card
  assert.deepEqual(live[0].sources,['Kitsu']);
  assert.equal(live[0].anilibriaId,undefined);
  assert.equal(live[0].malId,1735);
  assert.equal(live[0].streamingUrl,'https://kitsu.io/api/edge/anime/1555/streaming-links');
});

test('never attaches an AniLibria release to a card about another anime', async t => {
  const { clearAnilibriaCache } = await import('./anilibria.js');
  clearAnilibriaCache();
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const GOBLIN = {
    id: 10338, name: { main: 'Я перевоплотился в гоблина, вопросы есть?' }, year: 2026, type: { value: 'TV' },
    poster: { src: '/p.jpg' }, genres: [], members: [], description: 'desc',
    episodes: [{ id: 'e1', ordinal: 1, hls_720: 'https://cache.libria.fun/v/720/a.m3u8' }],
  };
  globalThis.fetch = async url => {
    const href = String(url);
    if (href.includes('graphql.anilist.co')) return response({ data: { Page: { pageInfo: { hasNextPage: false }, media: [anilistItem({ id: 21, idMal: 21 })] } } });
    if (href.includes('api.jikan.moe')) return response({ data: [], pagination: { has_next_page: false } });
    if (href.includes('anilibria')) return response({ data: [GOBLIN] });
    return response({ data: [], included: [], links: {} });
  };
  const result = await searchCatalog({ filter: 'Аниме', page: 1 });
  const card = result.items.find(entry => entry.malId === 21);
  assert.equal(card.anilibriaId, undefined);
  assert.equal(card.playable, undefined);
  assert.deepEqual(card.episodeList, undefined);
  assert.ok(!card.sources.includes('AniLibria'));
});

test('a search keeps the AniLibria result playable instead of dropping it', async t => {
  const { clearAnilibriaCache } = await import('./anilibria.js');
  clearAnilibriaCache();
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const GOBLIN = {
    id: 10338, name: { main: 'Я перевоплотился в гоблина, вопросы есть?' }, year: 2026, type: { value: 'TV' },
    poster: { src: '/p.jpg' }, genres: [], members: [], description: 'desc',
    episodes: [{ id: 'e1', ordinal: 1, hls_720: 'https://cache.libria.fun/v/720/a.m3u8' }],
  };
  globalThis.fetch = async url => {
    const href = String(url);
    if (href.includes('graphql.anilist.co')) return response({ data: { Page: { pageInfo: { hasNextPage: false }, media: [] } } });
    if (href.includes('api.jikan.moe')) return response({ data: [], pagination: { has_next_page: false } });
    if (href.includes('/app/search/releases')) return response([GOBLIN]);
    if (href.includes('anilibria')) return response([]);
    return response({ data: [], included: [], links: {} });
  };
  const result = await searchCatalog({ query: 'гоблин', filter: 'Аниме', page: 1 });
  const card = result.items.find(entry => entry.anilibriaId === 10338);
  assert.ok(card, 'the matching AniLibria release must stay in the results');
  assert.equal(card.playable, true);
  assert.equal(card.episodeList.length, 1);
  assert.equal(card.episodeList[0].hls, 'https://cache.libria.fun/v/720/a.m3u8');
});

test('resolves official provider links and normalizes them to HTTPS', async t => {
  const originalFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=originalFetch;});
  globalThis.fetch=async url=>{
    assert.match(String(url),/streaming-links\?include=streamer/);
    return response({data:[{id:'971',attributes:{url:'http://www.crunchyroll.com/naruto',subs:['en'],dubs:['ja']},relationships:{streamer:{data:{id:'3'}}}}],included:[{id:'3',type:'streamers',attributes:{siteName:'Crunchyroll'}}]});
  };
  const links=await findKitsuStreaming({id:'kitsu-anime-1555',kitsuId:'1555',mediaType:'ANIME',streamingUrl:'https://kitsu.io/api/edge/anime/1555/streaming-links?include=streamer'});
  assert.equal(links.length,1);
  assert.equal(links[0].name,'Crunchyroll');
  assert.equal(links[0].url,'https://www.crunchyroll.com/naruto');
  assert.deepEqual(links[0].subs,['en']);
});

test('normalizes supported player URLs and rejects deceptive hosts', async () => {
  const { youtubeEmbed, vkEmbed, rutubeEmbed, kodikEmbed, amediaEmbed } = await import('./media-links.js');
  assert.equal(youtubeEmbed('https://youtu.be/1dy2zPPrKD0?t=3'), 'https://www.youtube-nocookie.com/embed/1dy2zPPrKD0?autoplay=1&rel=0');
  assert.equal(youtubeEmbed('https://www.youtube.com/watch?v=1dy2zPPrKD0'), 'https://www.youtube-nocookie.com/embed/1dy2zPPrKD0?autoplay=1&rel=0');
  assert.equal(youtubeEmbed('https://youtube.com.evil.example/watch?v=1dy2zPPrKD0'), '');
  assert.equal(vkEmbed('https://vk.com/video-123_456'), 'https://vk.com/video_ext.php?oid=-123&id=456');
  assert.equal(vkEmbed('https://evil.example/video-123_456'), '');
  assert.equal(rutubeEmbed('https://rutube.ru/video/1a2b3c4d5e6f77889900112233445566/'), 'https://rutube.ru/play/embed/1a2b3c4d5e6f77889900112233445566');
  assert.equal(rutubeEmbed('https://rutube.ru/play/embed/1a2b3c4d5e6f77889900112233445566'), 'https://rutube.ru/play/embed/1a2b3c4d5e6f77889900112233445566');
  assert.equal(rutubeEmbed('https://rutube.ru.evil.example/video/1a2b3c4d5e6f77889900112233445566'), '');
  assert.equal(kodikEmbed('https://kodik.info/serial/123'), 'https://kodik.info/serial/123');
  assert.equal(kodikEmbed('https://player.kodik.biz/embed/123'), 'https://player.kodik.biz/embed/123');
  assert.equal(kodikEmbed('https://kodik.info.evil.example/serial/123'), '');
  assert.equal(amediaEmbed('https://www.amediateka.ru/watch/123'), 'https://www.amediateka.ru/watch/123');
  assert.equal(amediaEmbed('http://amediateka.ru/watch/123'), '');
  assert.equal(amediaEmbed('https://amediateka.ru.evil.example/watch/123'), '');
});

test('builds an in-app VK Video search from a title without requiring a pasted link', async () => {
  const { vkVideoSearchUrl } = await import('./video-search.js');
  const url = new URL(vkVideoSearchUrl('Атака титанов'));
  assert.equal(url.origin, 'https://vk.com');
  assert.equal(url.pathname, '/video');
  assert.equal(url.searchParams.get('q'), 'Атака титанов');
  assert.equal(vkVideoSearchUrl('  '), '');
});

test('shows requested video adapters in the sources list separately from metadata APIs', () => {
  const players = new Map(SOURCE_DETAILS.filter(source => source.group === 'player').map(source => [source.name, source.statusLabel]));
  assert.ok(players.has('VK Видео'));
  assert.ok(players.has('Kodik'));
  assert.ok(players.has('Amediateka'));
  assert.ok(players.has('CDN / MP4 / WebM / HLS'));
  assert.equal(players.has('AniList'), false);
});

test('searches VK by the default anime category without requiring a title query', async t => {
  const originalFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=originalFetch;});
  let requestUrl='',requestHeaders={},requestParams;
  globalThis.fetch=async (url,options={})=>{
    requestUrl=String(url);requestHeaders=options.headers||{};requestParams=new URL(requestUrl).searchParams;
    assert.equal(options.method,undefined);
    assert.equal(requestHeaders.Authorization,'Bearer vk-user-token');
    return response({response:{count:1,items:[{id:91,owner_id:-240,title:'Anime from a community',owner_name:'Anime group',duration:80,player:'https://vk.com/video_ext.php?oid=-240&id=91',image:[{url:'https://img.example/anime.jpg'}]}]}});
  };
  const result=await searchCatalog({filter:'Видео',sourceFilter:'VK Видео',videoCredentials:{vkAccessToken:'vk-user-token'}});
  assert.match(requestUrl,/video\.search\?/);
  assert.equal(requestParams.get('q'),'аниме');
  assert.equal(result.items.length,1);
  assert.equal(result.items[0].source,'VK Видео');
  assert.equal(result.items[0].alt,'Anime group');
  assert.deepEqual(result.sources,['VK Видео']);
  assert.equal(result.health.find(source=>source.name==='VK Видео').status,'ok');
});

test('keeps unsupported video platforms explicit instead of falling back to another source', async t => {
  const originalFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=originalFetch;});
  globalThis.fetch=async()=>{throw new Error('should not fetch an unintegrated platform');};
  const result=await searchCatalog({filter:'Видео',sourceFilter:'Яндекс Видео'});
  assert.deepEqual(result.items,[]);
  assert.deepEqual(result.sources,[]);
  assert.match(result.health.find(source=>source.name==='Яндекс Видео').message,/официальный API/);
});

test('reports VK permission failures as a video-source status instead of “not used” or a catalog crash', async t => {
  const originalFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=originalFetch;});
  globalThis.fetch=async()=>response({error:{error_code:15,error_msg:'Access denied: no video.search permission'}});
  const result=await searchCatalog({filter:'Видео',sourceFilter:'VK Видео',videoQuery:'аниме разрешение api',videoCredentials:{vkAccessToken:'vk-user-token'}});
  assert.equal(result.items.length,0);
  assert.equal(result.health.find(source=>source.name==='VK Видео').status,'error');
  assert.match(result.health.find(source=>source.name==='VK Видео').message,/video\.search permission/);
  assert.match(result.warning,/Access denied: no video\.search permission/);
});

test('sends AniList a valid scalar MediaFormat for the novel filter', async t => {
  const originalFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=originalFetch;});
  let requestBody;
  globalThis.fetch=async(_url,options)=>{
    requestBody=JSON.parse(options.body);
    return response({data:{Page:{pageInfo:{hasNextPage:false},media:[{...anilistItem({id:99,idMal:null}),type:'MANGA',format:'NOVEL'}]}}});
  };
  const result=await searchCatalog({filter:'Ранобэ',sourceFilter:'AniList'});
  assert.match(requestBody.query,/\$format:MediaFormat/);
  assert.equal(requestBody.variables.format,'NOVEL');
  assert.equal(result.items[0].type,'Ранобэ');
});

test('automatically refreshes a VK token once after an IP-binding error', async t => {
  const originalFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=originalFetch;});
  const tokens=[];
  let refreshes=0;
  globalThis.fetch=async(url,options={})=>{
    if(!String(url).includes('api.vk.ru/method/video.search'))throw new Error(`Unexpected URL ${url}`);
    tokens.push(options.headers.Authorization.replace('Bearer ',''));
    if(tokens.length===1)return response({error:{error_code:5,error_msg:'User authorization failed: access_token was given to another ip address.'}});
    return response({response:{count:1,items:[{id:82,owner_id:-10,title:'Found after refresh',owner_name:'Test group',duration:60,player:'https://vk.com/video_ext.php?oid=-10&id=82'}]}});
  };
  const result=await searchCatalog({filter:'Видео',sourceFilter:'VK Видео',videoQuery:'ип смена vpn test',videoCredentials:{vkAccessToken:'old-ip-token'},refreshVkAccessToken:async()=>{refreshes++;return 'current-ip-token';}});
  assert.equal(refreshes,1);
  assert.deepEqual(tokens,['old-ip-token','current-ip-token']);
  assert.equal(result.items[0].title,'Found after refresh');
  assert.equal(result.health.find(source=>source.name==='VK Видео').status,'ok');
});

test('includes actual source failure reasons in the partial-results warning', async t => {
  const originalFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=originalFetch;});
  globalThis.fetch=async url=>{
    const href=String(url);
    if(href.includes('graphql.anilist.co'))throw new Error('AniList network denied');
    if(href.includes('api.jikan.moe'))throw new Error('Jikan HTTP 429');
    if(href.includes('kitsu.io'))return response({data:[],included:[],links:{}});
    if(href.includes('api.vk.ru/method/video.search'))return response({error:{error_code:5,error_msg:'User authorization failed: access_token was given to another ip address.'}});
    throw new Error(`Unexpected URL ${href}`);
  };
  const result=await searchCatalog({filter:'Аниме',videoQuery:'diagnostic-specific-query',videoCredentials:{vkAccessToken:'bound-token'}});
  assert.match(result.warning,/AniList network denied/);
  assert.match(result.warning,/Jikan HTTP 429/);
  assert.match(result.warning,/VK привязал access token к другому IP/);
});

test('does not reauthorize a VK ID token after VK error 1051 profile-type rejection', async t => {
  const originalFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=originalFetch;});
  let refreshCalls=0;
  globalThis.fetch=async()=>response({error:{error_code:1051,error_msg:'Method is not available for this profile type: method is unavailable with current profile type.'}});
  const result=await searchCatalog({filter:'Видео',sourceFilter:'VK Видео',videoQuery:'аниме profile type',videoCredentials:{vkAccessToken:'vkid-token'},refreshVkAccessToken:async()=>{refreshCalls++;return 'another-token';}});
  const health=result.health.find(source=>source.name==='VK Видео');
  assert.equal(result.items.length,0);
  assert.equal(refreshCalls,0);
  assert.equal(health.status,'error');
  assert.match(health.message,/тип профиля\/токена не поддерживает этот метод/);
  assert.match(result.warning,/тип профиля\/токена не поддерживает этот метод/);
});

test('keeps official streaming links and episodes from AniList', async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async url => {
    const href = String(url);
    if (href.includes('graphql.anilist.co')) return response({ data: { Page: { pageInfo: { hasNextPage: false }, media: [{
      ...anilistItem(),
      externalLinks: [
        { url: 'https://www.crunchyroll.com/series/1', site: 'Crunchyroll', type: 'STREAMING', language: 'en' },
        { url: 'https://www.kinopoisk.ru/series/1', site: 'Кинопоиск', type: 'STREAMING', language: 'ru' },
        { url: 'https://anilist.co/forum/1', site: 'Forum', type: 'OTHER', language: null },
        { url: 'http://insecure.example/x', site: 'Crunchyroll', type: 'STREAMING' },
      ],
      streamingEpisodes: [
        { title: 'Episode 1', site: 'Crunchyroll', thumbnail: 'https://img.example/1.jpg', url: 'https://www.crunchyroll.com/watch/1' },
        { title: 'Broken', site: 'X', thumbnail: null, url: 'not-a-url' },
      ],
      nextAiringEpisode: { episode: 3, airingAt: 1768000000 },
    }] } } });
    return response({ data: [], included: [], links: {}, pagination: { has_next_page: false } });
  };
  const result = await searchCatalog({ filter: 'Аниме', page: 1 });
  const item = result.items[0];
  assert.deepEqual(item.officialLinks.map(link => link.name), ['Crunchyroll', 'Кинопоиск']);
  assert.equal(item.streamingEpisodes.length, 1);
  assert.equal(item.streamingEpisodes[0].url, 'https://www.crunchyroll.com/watch/1');
  assert.deepEqual(item.nextEpisode, { episode: 3, airingAt: 1768000000 });
  assert.equal(item.totalEpisodes, 12);
});

test('pickOfficialLinks rejects unknown hosts and duplicates', () => {
  const links = pickOfficialLinks([
    { site: 'Crunchyroll', url: 'https://www.crunchyroll.com/a' },
    { site: 'Mirror', url: 'https://www.crunchyroll.com/a' },
    { site: 'Random', url: 'https://random.example/watch' },
    { site: 'Netflix', url: 'http://www.netflix.com/title/1' },
  ]);
  assert.deepEqual(links, [{ name: 'Crunchyroll', url: 'https://www.crunchyroll.com/a' }]);
});

test('queries RuTube public API and builds embeddable video cards', async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let rutubeUrl = '';
  globalThis.fetch = async url => {
    const href = String(url);
    if (href.includes('graphql.anilist.co')) return response({ data: { Page: { pageInfo: { hasNextPage: false }, media: [] } } });
    if (href.includes('api.jikan.moe')) return response({ data: [], pagination: { has_next_page: false } });
    if (href.includes('kitsu.io')) return response({ data: [], included: [], links: {} });
    if (href.includes('rutube.ru/api/video/')) {
      rutubeUrl = href;
      return response({ has_next: false, results: [{
        id: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6', title: 'Фрирен 1 серия', description: 'озвучка',
        duration: 1440, hits: 5000, created_ts: '2023-10-01T10:00:00', thumbnail_url: 'https://img.example/rt.jpg',
        author: { name: 'AniLibria' }, embed_url: 'https://rutube.ru/play/embed/a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6',
      }] });
    }
    throw new Error(`Unexpected URL ${href}`);
  };
  const result = await searchCatalog({ filter: 'Видео', query: 'Фрирен', page: 1, sourceFilter: 'RuTube' });
  const video = result.items.find(item => item.source === 'RuTube');
  assert.ok(video, 'RuTube card is present');
  assert.equal(video.videoEmbedUrl, 'https://rutube.ru/play/embed/a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6');
  assert.equal(video.cover, 'https://img.example/rt.jpg');
  assert.equal(video.episodes, '24:00');
  assert.match(rutubeUrl, /query=%D0%A4%D1%80%D0%B8%D1%80%D0%B5%D0%BD/);
  assert.equal(result.health.find(source => source.name === 'RuTube').status, 'ok');
});

test('never hangs when every source hangs (blocked RU network)', async t => {
  const { clearAnilibriaCache } = await import('./anilibria.js');
  clearAnilibriaCache();
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  // A blocked TLS handshake can leave requests pending forever.
  globalThis.fetch = () => new Promise(() => {});
  const started = Date.now();
  const result = await searchCatalog({ filter: 'Аниме', page: 1 });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 12000, `catalogue must settle fast, took ${elapsed}ms`);
  assert.ok(result.items.length >= 20, 'bundled shelf must fill the catalogue');
  assert.equal(result.shelfUsed, true);
  assert.equal(result.items[0].shelf, true);
  assert.ok(result.items.every(item => item.russianTitle), 'shelf cards need Russian titles');
});

test('bundled shelf fills the catalogue when every source is blocked', async t => {
  const { clearAnilibriaCache } = await import('./anilibria.js');
  clearAnilibriaCache();
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  const result = await searchCatalog({ filter: 'Аниме', page: 1 });
  assert.equal(result.shelfUsed, true);
  assert.ok(result.items.length >= 20);
  assert.ok(result.items.some(item => item.malId === 52991));
  assert.ok(result.warning.length > 0, 'user must be told that sources are down');
});

test('a single live result is topped up so the grid is never nearly empty', async t => {
  const { clearAnilibriaCache } = await import('./anilibria.js');
  clearAnilibriaCache();
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async url => {
    if (String(url).includes('graphql.anilist.co')) return response({ data: { Page: { pageInfo: { hasNextPage: false }, media: [anilistItem()] } } });
    throw new TypeError('Failed to fetch');
  };
  const result = await searchCatalog({ filter: 'Аниме', page: 1 });
  assert.equal(result.shelfUsed, true);
  assert.ok(result.items.length >= 12, 'grid must be filled, not nearly empty');
  assert.ok(result.items.some(item => !item.shelf), 'the live card must survive the top-up');
});

test('in-app source search: RuTube cards open in the built-in player', async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async url => {
    assert.match(String(url), /rutube\.ru\/api\/video\/\?/);
    return response({ results: [{ id: 'abcdef1234567890abcdef1234567890', title: 'Фрирен 1 серия', duration: 1440, thumbnail_url: 'https://img.example/1.jpg', author: { name: 'Канал' }, hits: 10 }] });
  };
  const result = await searchSource('RuTube', 'Фрирен');
  assert.equal(result.status, 'ok');
  assert.equal(result.items[0].videoEmbedUrl, 'https://rutube.ru/play/embed/abcdef1234567890abcdef1234567890');
  assert.equal(result.items[0].cover, 'https://img.example/1.jpg');
});

test('in-app source search is honest when a source has no open API', async () => {
  const crunchyroll = await searchSource('Crunchyroll', 'Фрирен');
  assert.equal(crunchyroll.status, 'unsupported');
  assert.match(crunchyroll.message, /Crunchyroll/);
  const youtube = await searchSource('YouTube', 'Фрирен', { youtubeApiKey: '' });
  assert.equal(youtube.status, 'needs-key');
  const empty = await searchSource('RuTube', '   ');
  assert.equal(empty.status, 'empty');
});
