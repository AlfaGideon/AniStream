// Publish the probe report where the agent can read it.
//
// Artifact downloads go through blob storage, which the sandbox cannot reach.
// The GitHub REST API can be reached, so the report is posted as an issue
// comment (collapsed <details> block) instead.

import { readFile } from 'node:fs/promises';

const REPORT = process.env.PROBE_REPORT || 'probe/report.json';
const TITLE = 'Upstream probe reports';
const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
const repo = process.env.GITHUB_REPOSITORY;
const api = 'https://api.github.com';

if (!token || !repo) {
  console.error('GH_TOKEN / GITHUB_REPOSITORY are required');
  process.exit(1);
}

async function call(path, init = {}) {
  const response = await fetch(`${api}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'AniStream-Probe',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* empty body */ }
  if (!response.ok) throw new Error(`${init.method || 'GET'} ${path} -> ${response.status}: ${text.slice(0, 300)}`);
  return json;
}

const report = JSON.parse(await readFile(REPORT, 'utf8'));

// Find (or create) the tracking issue.
const issues = await call(`/repos/${repo}/issues?state=open&per_page=100`);
let issue = issues.find(entry => entry.title === TITLE && !entry.pull_request);
if (!issue) {
  issue = await call(`/repos/${repo}/issues`, {
    method: 'POST',
    body: JSON.stringify({ title: TITLE, body: 'Автоматические отчёты моста GitHub Actions → AniLibria / RuTube / Shikimori. Новый отчёт добавляется комментарием.' }),
  });
  console.log(`created issue #${issue.number}`);
}

const rows = report.results.map(result =>
  `| \`${result.name}\` | ${result.status} | ${result.ms} ms | ${result.cors?.allowOrigin || (result.error ? 'error' : '—')} | ${result.bytes ?? '—'} |`);
const table = ['| endpoint | status | time | CORS allow-origin | bytes |', '| --- | --- | --- | --- | --- |', ...rows].join('\n');

const failures = report.results.filter(result => !result.ok);
const notes = failures.length
  ? failures.map(result => `- \`${result.name}\`: ${result.error || `HTTP ${result.status}`}`).join('\n')
  : '- все эндпоинты ответили';

// Trim the raw JSON so the comment stays under the API limit.
let payload = JSON.stringify(report, null, 1);
const LIMIT = 55000;
if (payload.length > LIMIT) payload = `${payload.slice(0, LIMIT)}\n…обрезано (${payload.length} символов)`;

const body = [
  `## Probe ${report.generatedAt}`,
  '',
  `query \`${report.query}\` · rutube \`${report.rutubeQuery}\` · node ${report.runner?.node}`,
  '',
  table,
  '',
  '**Проблемы**',
  notes,
  '',
  '<details><summary>Полный отчёт (JSON)</summary>',
  '',
  '```json',
  payload,
  '```',
  '</details>',
].join('\n');

await call(`/repos/${repo}/issues/${issue.number}/comments`, {
  method: 'POST',
  body: JSON.stringify({ body }),
});
console.log(`comment posted to issue #${issue.number}`);
