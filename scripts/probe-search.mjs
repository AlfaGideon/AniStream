// Which query parameter actually filters AniLibria v1?
const API = 'https://anilibria.top/api/v1';
const QUERY = process.env.PROBE_QUERY || 'Геншин';
const UA = 'AniStream-Probe/1.0';

async function get(path) {
  const res = await fetch(`${API}${path}`, { headers: { 'User-Agent': UA, Accept: 'application/json', Origin: 'https://alfagideon.github.io' } });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  const list = Array.isArray(json) ? json : (json?.data || []);
  const first = list?.[0];
  return {
    path, status: res.status,
    count: Array.isArray(list) ? list.length : 0,
    total: json?.meta?.pagination?.total_page ?? json?.meta?.total ?? null,
    firstTitle: first?.name?.main || first?.name || null,
    firstId: first?.id ?? null,
  };
}

const variants = [
  `/app/search/releases?query=${encodeURIComponent(QUERY)}`,
  `/anime/catalog/releases?f[search]=${encodeURIComponent(QUERY)}&limit=3`,
  `/anime/catalog/releases?search=${encodeURIComponent(QUERY)}&limit=3`,
  `/anime/catalog/releases?query=${encodeURIComponent(QUERY)}&limit=3`,
  `/anime/catalog/releases?title=${encodeURIComponent(QUERY)}&limit=3`,
  `/anime/catalog/releases?q=${encodeURIComponent(QUERY)}&limit=3`,
  `/anime/catalog/releases?limit=3`,
  `/app/search/releases?query=${encodeURIComponent('Фрирен')}`,
  `/app/search/releases?query=${encodeURIComponent('Наруто')}`,
];

const results = [];
for (const path of variants) results.push(await get(path));
console.log(JSON.stringify({ query: QUERY, results }, null, 1));

// Publish where the agent can read it.
const token = process.env.GH_TOKEN;
const repo = process.env.GITHUB_REPOSITORY;
if (token && repo) {
  const api = 'https://api.github.com';
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'probe', 'Content-Type': 'application/json' };
  const issues = await (await fetch(`${api}/repos/${repo}/issues?state=all&per_page=100`, { headers })).json();
  let issue = issues.find(entry => entry.title === 'Search probe' && !entry.pull_request);
  if (!issue) {
    issue = await (await fetch(`${api}/repos/${repo}/issues`, { method: 'POST', headers, body: JSON.stringify({ title: 'Search probe', body: 'Проверка параметров поиска AniLibria v1.' }) })).json();
  }
  await fetch(`${api}/repos/${repo}/issues/${issue.number}/comments`, {
    method: 'POST', headers,
    body: JSON.stringify({ body: `## Search probe ${new Date().toISOString()}\n\n\`\`\`json\n${JSON.stringify({ query: QUERY, results }, null, 1)}\n\`\`\`` }),
  });
}
