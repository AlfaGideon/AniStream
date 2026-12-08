// Does api.mangadex.org accept requests coming from the app WebView / a browser?
const UA_APP = 'AniStream/0.1 (https://github.com/AlfaGideon/AniStream)';
const UA_BROWSER = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
const UA_EMPTY = '';
const URL_SEARCH = 'https://api.mangadex.org/manga?limit=1&title=Frieren';

async function attempt(label, headers) {
  const started = Date.now();
  try {
    const res = await fetch(URL_SEARCH, { headers });
    const text = await res.text();
    return {
      label, status: res.status, ms: Date.now() - started,
      acao: res.headers.get('access-control-allow-origin'),
      acac: res.headers.get('access-control-allow-credentials'),
      allowHeaders: res.headers.get('access-control-allow-headers'),
      allowMethods: res.headers.get('access-control-allow-methods'),
      server: res.headers.get('server'), cfRay: res.headers.get('cf-ray') ? 'present' : null,
      body: text.slice(0, 120),
    };
  } catch (error) {
    return { label, status: 0, error: String(error?.cause?.code || error?.name || error), ms: Date.now() - started };
  }
}

const results = [];
results.push(await attempt('app-ua', { 'User-Agent': UA_APP, Accept: 'application/json' }));
results.push(await attempt('app-ua+origin', { 'User-Agent': UA_APP, Accept: 'application/json', Origin: 'https://alfagideon.github.io', Referer: 'https://alfagideon.github.io/' }));
results.push(await attempt('capacitor-origin', { 'User-Agent': UA_APP, Accept: 'application/json', Origin: 'http://localhost' }));
results.push(await attempt('browser-ua', { 'User-Agent': UA_BROWSER, Accept: 'application/json' }));
results.push(await attempt('browser-ua+origin', { 'User-Agent': UA_BROWSER, Accept: 'application/json', Origin: 'https://alfagideon.github.io' }));
results.push(await attempt('no-ua', { Accept: 'application/json', ...(UA_EMPTY ? { 'User-Agent': UA_EMPTY } : {}) }));
results.push(await attempt('preflight-options-origin', { 'User-Agent': UA_APP, Origin: 'https://alfagideon.github.io', 'Access-Control-Request-Method': 'POST' }));

// Cover CDN and page CDN, as a browser would request them (<img src>, no CORS).
const img = await fetch('https://uploads.mangadex.org/covers/64a93898-3c15-4285-b304-3f23a6d825c6/92590173-341d-407c-93c6-b87a273aa065.jpg.256.jpg', { headers: { 'User-Agent': UA_APP } }).catch(error => ({ status: 0, error }));
const imageProbe = { status: img.status, ctype: img.headers?.get?.('content-type') || img.error || null };

console.log(JSON.stringify({ results, imageProbe }, null, 1));

const token = process.env.GH_TOKEN;
const repo = process.env.GITHUB_REPOSITORY;
if (token && repo) {
  const api = 'https://api.github.com';
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'probe', 'Content-Type': 'application/json' };
  await fetch(`${api}/repos/${repo}/issues/7/comments`, { method: 'POST', headers, body: JSON.stringify({ body: `## Manga CORS probe ${new Date().toISOString()}\n\n\`\`\`json\n${JSON.stringify({ results, imageProbe }, null, 1)}\n\`\`\`` }) });
}
