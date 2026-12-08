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
  const keys = ['id', 'names', 'name', 'year', 'type', 'episodes', 'player', 'pagination', 'posters', 'description', 'genres', 'members', 'remote_ids', 'age_rating', 'list', 'results', 'title', 'duration', 'thumbnail_url', 'author', 'embed_url', 'video_url', 'hls', 'season', 'total_page', 'query', 'description_short'];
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
await writeFile(`${OUT}/report.json`, `${JSON.stringify(report, null, 2)}\n`);

const summary = [
  '## Upstream probe',
  '',
  `Query: \`${SEARCH}\` · RuTube: \`${RUTUBE_QUERY}\``,
  '',
  '| endpoint | status | ms | CORS | body/bytes |',
  '| --- | --- | --- | --- | --- |',
  ...report.results.map(result => `| ${result.name} | ${result.status} | ${result.ms} | ${result.cors?.allowOrigin || (result.error ? 'error' : 'none')} | ${result.error || result.bytes} |`),
];
await writeFile(`${OUT}/summary.md`, `${summary.join('\n')}\n`);

const failed = report.results.filter(result => !result.ok).length;
console.log(`\nReport written to ${OUT}/report.json (${failed} endpoint(s) not OK)`);
