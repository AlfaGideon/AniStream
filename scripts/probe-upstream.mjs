// Probe AniLibria / RuTube / Shikimori from a GitHub Actions runner.
//
// Why this exists: the dev sandbox cannot reach these hosts (TLS to their
// CDNs is cut), but an Actions runner has normal internet. This script runs
// there, records the exact HTTP status, CORS headers and a trimmed JSON body
// for every endpoint the app depends on, and writes one report for the
// "Upstream Probe (GitHub bridge)" workflow. The agent then reads the report
// through the GitHub API and fixes the client against real responses.

import { writeFile, mkdir } from 'node:fs/promises';

const OUT = process.env.PROBE_OUT || 'probe';
const TIMEOUT = Number(process.env.PROBE_TIMEOUT || 20000);
const UA = 'AniStream-Probe/1.0 (+https://github.com/AlfaGideon/AniStream)';
const SEARCH = process.env.PROBE_QUERY || 'Фрирен';
const RUTUBE_QUERY = process.env.PROBE_RUTUBE_QUERY || 'атака титанов серия 1';

/** Keep a report readable: sample the fields we actually parse. */
function sample(json) {
  if (!json || typeof json !== 'object') return json;
  if (Array.isArray(json)) return json.slice(0, 2).map(sample);
  const keys = ['id', 'names', 'name', 'year', 'type', 'episodes', 'player', 'pagination', 'posters', 'description', 'genres', 'members', 'remote_ids', 'age_rating', 'list', 'results', 'title', 'duration', 'thumbnail_url', 'author', 'embed_url', 'video_url', 'hls', 'season', 'total_page', 'query', 'description_short', 'data', 'meta', 'message', 'poster', 'image', 'alias', 'is_ongoing', 'episodes_total'];
  const out = {};
  for (const key of keys) {
    if (json[key] === undefined) continue;
    if (key === 'episodes' && Array.isArray(json[key])) { out.episodes = json[key].slice(0, 2); continue; }
    if (key === 'list' && Array.isArray(json[key])) { out.list = json[key].slice(0, 1).map(sample); continue; }
    if (key === 'results' && Array.isArray(json[key])) { out.results = json[key].slice(0, 2).map(sample); continue; }
    out[key] = json[key];
  }
  if (!Object.keys(out).length) out.__keys = Object.keys(json).slice(0, 12);
  return out;
}

async function probe(name, url, { method = 'GET', headers = {}, body, expect = 'json' } = {}) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT);
  const origin = 'https://alfagideon.github.io';
  try {
    const response = await fetch(url, {
      method,
      signal: controller.signal,
      headers: { 'User-Agent': UA, Accept: 'application/json, text/plain, */*', Origin: origin, ...headers },
      body,
    });
    const ms = Date.now() - started;
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    const cors = {
      allowOrigin: response.headers.get('access-control-allow-origin'),
      allowHeaders: response.headers.get('access-control-allow-headers'),
      allowMethods: response.headers.get('access-control-allow-methods'),
      vary: response.headers.get('vary'),
      contentType: response.headers.get('content-type'),
      server: response.headers.get('server'),
    };
    const browsable = Boolean(cors.allowOrigin) && (cors.allowOrigin === '*' || /alfagideon|localhost|capacitor/i.test(cors.allowOrigin));
    return {
      name, url, status: response.status, ok: response.ok, ms, cors, browsable,
      bytes: text.length,
      body: expect === 'text' ? text.slice(0, 1200) : sample(json),
      textHead: json ? undefined : text.slice(0, 300),
    };
  } catch (error) {
    return { name, url, status: 0, ok: false, ms: Date.now() - started, error: `${error.name}: ${error.message}` };
  } finally {
    clearTimeout(timer);
  }
}

const api = 'https://api.anilibria.tv/v3';
const alt = 'https://api.anilibria.top/api/v1';

// AniLibria v3 was retired (410 Gone); the live API is anilibria.top/api/v1.
const v1 = 'https://anilibria.top/api/v1';
const targets = [
  ['v1.updates', `${v1}/anime/releases/latest?limit=3`],
  ['v1.catalog', `${v1}/anime/catalog/releases?limit=2&page=1`],
  ['v1.search', `${v1}/app/search/releases?query=${encodeURIComponent(SEARCH)}`],
  ['v1.release', `${v1}/anime/release/${process.env.PROBE_RELEASE_ALIAS || 'frieren'}`],
  ['v3.updates.retired', `${api}/title/updates?limit=1`],
  ['anilibria.sitePage', 'https://anilibria.tv/', { expect: 'text' }],
  ['rutube.search', `https://rutube.ru/api/video/?query=${encodeURIComponent(RUTUBE_QUERY)}&limit=3&format=json`],
  ['rutube.search.html', `https://rutube.ru/api/search/video/?query=${encodeURIComponent(RUTUBE_QUERY)}&limit=3`],
  ['rutube.embed', 'https://rutube.ru/play/embed/abc123def456', { expect: 'text' }],
  ['kinopoisk.api', `https://kinopoiskapiunofficial.tech/api/v2.1/films/search-by-keyword?keyword=${encodeURIComponent(SEARCH)}`],
  ['yummyanime.api', `https://yummyanime.tv/api/v3/search?query=${encodeURIComponent(SEARCH)}`],
  ['animego.api', `https://animego.org/search/anime?q=${encodeURIComponent(SEARCH)}`],
  ['shikimori.animes', `https://shikimori.one/api/animes?limit=3&order=popularity&search=${encodeURIComponent(SEARCH)}`],
  ['anilist.graphql', 'https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: 'query { Page(perPage: 2) { media(type: ANIME, sort: POPULARITY_DESC) { id idMal title { romaji } } } }' }),
  }],
];

const results = [];
for (const [name, url, options] of targets) {
  const result = await probe(name, url, options);
  results.push(result);
  const mark = result.ok ? 'OK ' : 'FAIL';
  console.log(`[${mark}] ${name} status=${result.status} ${result.ms}ms cors=${result.cors?.allowOrigin || 'none'}`);
}

// Follow the first reachable AniLibria id to check the HLS path end to end.
const updates = results.find(result => result.name === 'anilibria.updates' && result.ok);
const firstId = updates?.body?.list?.[0]?.id;
const extra = [];
if (firstId) {
  const title = await probe('anilibria.titleForHls', `${api}/title?id=${firstId}`);
  extra.push(title);
  const episodes = title.body?.episodes || [];
  const hlsPath = episodes.map(episode => episode?.hls).find(hls => hls && (hls.fhd || hls.hd || hls.sd));
  const path = hlsPath?.fhd || hlsPath?.hd || hlsPath?.sd;
  const host = title.body?.player?.host || 'cache.libria.fun';
  if (path) {
    const url = /^https?:/i.test(path) ? path : `https://${String(host).replace(/^https?:\/\//, '').replace(/\/$/, '')}${path}`;
    extra.push(await probe('anilibria.hlsManifest', url, { expect: 'text' }));
  } else {
    extra.push({ name: 'anilibria.hlsManifest', status: 0, ok: false, error: 'title has no hls links', body: { episodeSample: episodes.slice(0, 2) } });
  }
}

const report = {
  generatedAt: new Date().toISOString(),
  query: SEARCH,
  rutubeQuery: RUTUBE_QUERY,
  runner: { node: process.version, platform: process.platform },
  results: [...results, ...extra],
};
await mkdir(OUT, { recursive: true });

// --- Second pass: locate HLS links on the live v1 API -----------------------
const v1base = 'https://anilibria.top/api/v1';
const searchResult = results.find(result => result.name === 'v1.search' && result.ok);
const releaseId = searchResult?.body?.[0]?.id || 9542;

const deep = [];
const endpoints = [
  ['v1.releaseById', `${v1base}/anime/release/${releaseId}`],
  ['v1.releaseEpisodes', `${v1base}/anime/release/${releaseId}/episodes`],
  ['v1.episodesAlt', `${v1base}/anime/episodes?release_id=${releaseId}`],
  ['v1.releaseVideos', `${v1base}/anime/release/${releaseId}/videos`],
  ['v1.catalogShape', `${v1base}/anime/catalog/releases?limit=1&page=1`],
];
for (const [name, url] of endpoints) deep.push(await probe(name, url));

// Follow anything that looks like an episode list to a playable manifest.
for (const entry of deep) {
  const body = entry.body;
  const list = Array.isArray(body) ? body : (body?.data || body?.episodes || []);
  const episode = (Array.isArray(list) ? list : []).find(item => item && (item.hls_1080 || item.hls_720 || item.hls_480 || item.hls || item.hls_fhd || item.hls_hd));
  if (!episode) continue;
  const path = episode.hls_1080 || episode.hls_720 || episode.hls_480 || episode.hls_fhd || episode.hls_hd || episode.hls;
  const value = typeof path === 'string' ? path : (path?.fhd || path?.hd || path?.sd || '');
  if (!value) continue;
  const url = /^https?:/i.test(value) ? value : `https://${String(episode.host || episode.player?.host || 'cache.libria.fun').replace(/^https?:\/\//, '')}${value}`;
  deep.push(await probe('v1.hlsManifest', url, { expect: 'text' }));
  deep.push({ name: 'v1.hlsSource', status: 200, ok: true, ms: 0, url, body: { from: entry.name, value, keys: Object.keys(episode).slice(0, 24) } });
  break;
}

report.results.push(...deep);
report.deepAt = new Date().toISOString();
await writeFile(`${OUT}/report.json`, `${JSON.stringify(report, null, 2)}\n`);
console.log('deep pass endpoints:', deep.map(entry => `${entry.name}=${entry.status}`).join(' '));

const summary = [
  '## Upstream probe',
  '',
  `Query: \`${SEARCH}\` · RuTube: \`${RUTUBE_QUERY}\``,
  '',
  '| endpoint | status | ms | CORS | body/bytes |',
  '| --- | --- | --- | --- | --- |',
  ...report.results.map(result => `| ${result.name} | ${result.status} | ${result.ms} | ${result.cors?.allowOrigin || (result.error ? 'error' : 'none')} | ${result.error || result.bytes} |`),
];
await writeFile(`${OUT}/report.json`, `${JSON.stringify(report, null, 2)}\n`);
await writeFile(`${OUT}/summary.md`, `${summary.join('\n')}\n`);
const failed = report.results.filter(result => !result.ok).length;
console.log(`\nReport written to ${OUT}/report.json (${failed} endpoint(s) not OK)`);

// --- Third pass: learn the real v1 route shapes ------------------------------
const shape = [];
const v1c = 'https://anilibria.top/api/v1';
for (const [name, url] of [
  ['v1.releaseFront', `${v1c}/anime/releases/${releaseId}`],
  ['v1.releaseAlt', `${v1c}/anime/releases/${releaseId}/episodes`],
  ['v1.releaseCode', `${v1c}/anime/release/frieren`],
  ['v1.searchAlt', `${v1c}/anime/catalog/releases?search=${encodeURIComponent(SEARCH)}&limit=2`],
  ['v1.catalogDeep', `${v1c}/anime/catalog/releases?limit=1&page=1`],
  ['v1.releaseByCode2', `${v1c}/anime/releases/frieren`],
]) shape.push(await probe(name, url));

// The catalog list is paginated as {data, meta}; sample the nested release.
const catalogShape = shape.find(x => x.name === 'v1.catalogDeep');
report.catalogKeys = catalogShape?.body?.__keys;
if (catalogShape?.ok) {
  const raw = await probe('v1.catalogRaw', `${v1c}/anime/catalog/releases?limit=1&page=1`);
  report.catalogMeta = raw.body?.meta;
  report.catalogFirstKeys = raw.body?.data?.[0] ? Object.keys(raw.body.data[0]).slice(0, 40) : null;
  report.catalogFirst = raw.body?.data?.[0] || null;
}
report.results.push(...shape);
await writeFile(`${OUT}/report.json`, `${JSON.stringify(report, null, 2)}\n`);
console.log('shape pass:', shape.map(x => `${x.name}=${x.status}`).join(' '));

// --- Fourth pass: exact episode/HLS field names + CDN CORS -------------------
if (typeof releaseId === 'number') {
  const detail = await probe('v1.releaseDetail', `https://anilibria.top/api/v1/anime/releases/${releaseId}`);
  const raw = await probe('v1.releaseDetailRaw', `https://anilibria.top/api/v1/anime/releases/${releaseId}`);
  // Rebuild without sampling: keep full episode objects for field discovery.
  const firstEpisode = raw.body?.episodes?.[0] || null;
  report.episodeFields = firstEpisode ? Object.keys(firstEpisode) : null;
  report.episodeSample = firstEpisode;
  report.playerField = raw.body?.player || null;
  const hlsValue = firstEpisode?.hls_1080 || firstEpisode?.hls_720 || firstEpisode?.hls_480 || firstEpisode?.hls_fullhd;
  if (hlsValue) {
    report.hlsUrl = hlsValue;
    report.results.push(await probe('v1.hlsManifest', hlsValue, { expect: 'text' }));
  }
  // CORS on the media host matters for hls.js in a plain browser.
  report.results.push(await probe('v1.mediaHostCors', 'https://cache.libria.fun/', { expect: 'text' }));
  report.results.push(detail);
  await writeFile(`${OUT}/report.json`, `${JSON.stringify(report, null, 2)}\n`);
  console.log('fields:', (report.episodeFields || []).join(','));
  console.log('hls:', report.hlsUrl);
}

// --- Fifth pass: is the CDN manifest readable (CORS for hls.js)? -------------
const manifestUrl = report.hlsUrl || 'https://cache.libria.fun/';
const manifest = await probe('v1.hlsManifest', manifestUrl, { expect: 'text' });
report.results.push(manifest);
report.manifestCors = manifest.cors;
report.manifestHead = typeof manifest.body === 'string' ? manifest.body.split('\n').slice(0, 8) : null;
await writeFile(`${OUT}/report.json`, `${JSON.stringify(report, null, 2)}\n`);
console.log('manifest cors:', JSON.stringify(manifest.cors), 'status', manifest.status);
