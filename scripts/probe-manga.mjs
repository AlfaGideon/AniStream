// Which manga source can AniStream actually read from?
//
// The RU mobile network cuts a lot of hosts, so every candidate is measured
// for: DNS/TLS reachability, response shape, and whether page images come from
// a CDN whose URLs we can fetch directly (the reader needs real image URLs).
const UA = 'AniStream-Probe/1.0 (+https://github.com/AlfaGideon/AniStream)';

const TIMEOUT_MS = 12000;

async function timed(name, url, init = {}) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal, headers: { 'User-Agent': UA, Accept: 'application/json', ...(init.headers || {}) } });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { name, status: res.status, ms: Date.now() - started, ctype: res.headers.get('content-type'), json, text };
  } catch (error) {
    return { name, status: 0, ms: Date.now() - started, error: String(error?.cause?.code || error?.name || error) };
  } finally {
    clearTimeout(timer);
  }
}

const report = {};

// 1. MangaDex@Home API — the modern, documented source.
{
  const search = await timed('mangadex.search', `https://api.mangadex.org/manga?limit=3&title=${encodeURIComponent('Фрирен')}&includes[]=cover_art&contentRating[]=safe&contentRating[]=suggestive&order[relevance]=desc`);
  const entries = search.json?.data || [];
  report.mangadex = {
    status: search.status, ms: search.ms, error: search.error || null,
    total: search.json?.total ?? null,
    titles: entries.map(entry => ({
      id: entry.id,
      title: entry.attributes?.title?.ru || entry.attributes?.title?.en || Object.values(entry.attributes?.title || {})[0],
      year: entry.attributes?.year,
      status: entry.attributes?.status,
      available: entry.attributes?.availableTranslatedLanguages?.slice(0, 6),
      cover: entry.relationships?.find(rel => rel.type === 'cover_art')?.attributes?.fileName || null,
      tags: (entry.attributes?.tags || []).slice(0, 3).map(tag => tag.attributes?.name?.en),
    })),
  };

  // Chapter feed for the first title: the reader needs chapter ids and pages.
  const first = entries[0];
  if (first) {
    const feed = await timed('mangadex.feed', `https://api.mangadex.org/manga/${first.id}/feed?limit=3&translatedLanguage[]=ru&translatedLanguage[]=en&order[chapter]=asc&includes[]=scanlation_group`);
    const chapters = feed.json?.data || [];
    report.mangadex.feed = {
      status: feed.status, ms: feed.ms, total: feed.json?.total ?? null,
      chapters: chapters.map(ch => ({ id: ch.id, chapter: ch.attributes?.chapter, lang: ch.attributes?.translatedLanguage, pages: ch.attributes?.pages, group: ch.relationships?.[0]?.attributes?.name })),
    };
    const chapter = chapters[0];
    if (chapter) {
      const pages = await timed('mangadex.pages', `https://api.mangadex.org/at-home/server/${chapter.id}`);
      report.mangadex.pages = {
        status: pages.status, ms: pages.ms,
        baseUrl: pages.json?.baseUrl || null,
        hash: pages.json?.chapter?.hash || null,
        dataSample: pages.json?.chapter?.data?.slice(0, 2) || [],
        dataSaverSample: pages.json?.chapter?.dataSaver?.slice(0, 2) || [],
      };
      // Can the CDN image itself be fetched without special headers?
      if (pages.json?.baseUrl && pages.json?.chapter?.hash && pages.json?.chapter?.data?.[0]) {
        const imageUrl = `${pages.json.baseUrl}/data/${pages.json.chapter.hash}/${pages.json.chapter.data[0]}`;
        const image = await timed('mangadex.image', imageUrl, { headers: { Accept: 'image/*' } });
        report.mangadex.image = { url: imageUrl.replace(/\/[^/]+\.(jpg|png|webp)$/i, '/<page>'), status: image.status, ms: image.ms, bytes: image.text.length };
      }
    }
  }
}

// 2. MangaDex requires no key, but check whether a UA block happens for a
// browser-like UA too (Android WebView sends a Chrome UA).
{
  const browser = await timed('mangadex.browserUA', 'https://api.mangadex.org/manga?limit=1&title=Frieren', {
    headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Mobile Safari/537.36', Accept: 'application/json', Origin: 'https://alfagideon.github.io', Referer: 'https://alfagideon.github.io/' },
  });
  report.mangadex.browserUa = { status: browser.status, ms: browser.ms, error: browser.error || null, total: browser.json?.total ?? null };
}

// 3. RanobeDB / Shikimori / AniList as text sources (light novel chapters).
{
  const shikimori = await timed('shikimori.manga', 'https://shikimori.one/api/mangas?search=%D0%A4%D1%80%D0%B8%D1%80%D0%B5%D0%BD&limit=2');
  report.shikimori = { status: shikimori.status, ms: shikimori.ms, error: shikimori.error || null, count: Array.isArray(shikimori.json) ? shikimori.json.length : null, russian: shikimori.json?.[0]?.russian || null };
  const ranobe = await timed('ranobedb', 'https://ranobedb.org/api/books?q=frieren&limit=2');
  report.ranobedb = { status: ranobe.status, ms: ranobe.ms, error: ranobe.error || null, sample: ranobe.text.slice(0, 160) };
}

// 4. AniList manga metadata (already used for anime; confirms MAL ids to map).
{
  const anilist = await timed('anilist.manga', 'https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: 'query($s:String){Page(perPage:2){media(search:$s,type:MANGA,sort:POPULARITY_DESC){id idMal title{userPreferred} chapters volumes}}}', variables: { s: 'Frieren' } }),
  });
  report.anilist = { status: anilist.status, ms: anilist.ms, error: anilist.error || null, media: anilist.json?.data?.Page?.media || [] };
}

console.log(JSON.stringify(report, null, 1));

const token = process.env.GH_TOKEN;
const repo = process.env.GITHUB_REPOSITORY;
if (token && repo) {
  const api = 'https://api.github.com';
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'probe', 'Content-Type': 'application/json' };
  const issues = await (await fetch(`${api}/repos/${repo}/issues?state=all&per_page=100`, { headers })).json();
  let issue = issues.find(entry => entry.title === 'Manga probe' && !entry.pull_request);
  if (!issue) {
    issue = await (await fetch(`${api}/repos/${repo}/issues`, { method: 'POST', headers, body: JSON.stringify({ title: 'Manga probe', body: 'Проверка источников манги для встроенной читалки.' }) })).json();
  }
  await fetch(`${api}/repos/${repo}/issues/${issue.number}/comments`, {
    method: 'POST', headers,
    body: JSON.stringify({ body: `## Manga probe ${new Date().toISOString()}\n\n\`\`\`json\n${JSON.stringify(report, null, 1)}\n\`\`\`` }),
  });
  console.log(`published to issue #${issue.number}`);
}
