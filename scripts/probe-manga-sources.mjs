// Which manga API works from a browser origin (CORS) without a bot challenge?
const UA_APP = 'AniStream/0.1 (+https://github.com/AlfaGideon/AniStream)';
const UA_BROWSER = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
const ORIGINS = ['https://alfagideon.github.io', 'http://localhost', 'capacitor://localhost'];

async function probe(url, headers) {
  const started = Date.now();
  try {
    const res = await fetch(url, { headers });
    const text = await res.text();
    return { status: res.status, ms: Date.now() - started, acao: res.headers.get('access-control-allow-origin'), ctype: res.headers.get('content-type'), sample: text.slice(0, 300) };
  } catch (error) {
    return { status: 0, ms: Date.now() - started, error: String(error?.cause?.code || error?.name || error) };
  }
}

const out = {};

// Remanga — Russian manga catalogue with chapter pages.
out.remanga = {};
out.remanga.search = await probe('https://api.remanga.org/api/search/catalog/?count=2&page=1&search=%D1%84%D1%80%D0%B8%D1%80%D0%B5%D0%BD', { 'User-Agent': UA_BROWSER, Accept: 'application/json', Origin: ORIGINS[0], Referer: 'https://remanga.org/' });
out.remanga.searchOriginLocalhost = await probe('https://api.remanga.org/api/search/catalog/?count=1&page=1&search=frieren', { 'User-Agent': UA_BROWSER, Accept: 'application/json', Origin: ORIGINS[1] });
out.remanga.title = await probe('https://api.remanga.org/api/titles/1380/', { 'User-Agent': UA_BROWSER, Accept: 'application/json', Origin: ORIGINS[0] });

// ComicK — MangaDex mirror with a simpler API.
out.comick = {};
out.comick.search = await probe('https://api.comick.io/v1.0/search?q=frieren&limit=2', { 'User-Agent': UA_BROWSER, Accept: 'application/json', Origin: ORIGINS[0] });
out.comick.searchAppUa = await probe('https://api.comick.io/v1.0/search?q=frieren&limit=2', { 'User-Agent': UA_APP, Accept: 'application/json' });

// MangaDex from an app UA and from a webview-ish UA with browser origin.
out.mangadex = {};
out.mangadex.appUaWithOrigin = await probe('https://api.mangadex.org/manga?limit=1&title=Frieren', { 'User-Agent': UA_APP, Accept: 'application/json', Origin: ORIGINS[0] });
out.mangadex.noUserAgent = await probe('https://api.mangadex.org/manga?limit=1&title=Frieren', { Accept: 'application/json', Origin: ORIGINS[0] });
out.mangadex.dataSaverNode = await probe('https://cmdxd98sb0x3yprd.mangadex.network/data/17be9c0beaeb8f91180e7015c051cf7a/1-766c3ee8c0f47ce66f3633240df7bf1a41e07ea3e00219281131890305301eee.png', { 'User-Agent': UA_APP });
out.mangadex.uploadsFallback = await probe('https://uploads.mangadex.org/data/17be9c0beaeb8f91180e7015c051cf7a/1-766c3ee8c0f47ce66f3633240df7bf1a41e07ea3e00219281131890305301eee.png', { 'User-Agent': UA_APP, Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' });

// Shikimori (RU metadata) — already reachable from CI, needs browser check too.
out.shikimori = await probe('https://shikimori.one/api/mangas?search=frieren&limit=1', { 'User-Agent': UA_BROWSER, Accept: 'application/json', Origin: ORIGINS[0] });

console.log(JSON.stringify(out, null, 1));

const token = process.env.GH_TOKEN;
const repo = process.env.GITHUB_REPOSITORY;
if (token && repo) {
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'probe', 'Content-Type': 'application/json' };
  await fetch(`https://api.github.com/repos/${repo}/issues/7/comments`, { method: 'POST', headers, body: JSON.stringify({ body: `## Manga sources probe ${new Date().toISOString()}\n\n\`\`\`json\n${JSON.stringify(out, null, 1)}\n\`\`\`` }) });
}
