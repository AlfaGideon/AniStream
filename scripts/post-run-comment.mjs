// Post a log file as an issue comment so the agent can read CI output.
// (Run logs and artifacts are served from blob storage, which the sandbox
// cannot reach; the REST API is reachable.)
import { readFile } from 'node:fs/promises';

const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
const repo = process.env.GITHUB_REPOSITORY;
const title = process.env.COMMENT_ISSUE_TITLE || 'CI logs';
const file = process.env.COMMENT_FILE || '/tmp/ci.log';
const heading = process.env.COMMENT_HEADING || 'CI output';
const api = 'https://api.github.com';

async function call(path, init = {}) {
  const response = await fetch(`${api}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'AniStream-CI',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${init.method || 'GET'} ${path} -> ${response.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

let log = '';
try { log = await readFile(file, 'utf8'); } catch { log = '(no log file)'; }
if (log.length > 50000) {
  // Keep both the head (setup) and the tail (errors).
  log = `${log.slice(0, 12000)}\n\n…обрезано…\n\n${log.slice(-36000)}`;
}

const issues = await call(`/repos/${repo}/issues?state=open&per_page=100`);
let issue = issues.find(entry => entry.title === title && !entry.pull_request);
if (!issue) {
  issue = await call(`/repos/${repo}/issues`, {
    method: 'POST',
    body: JSON.stringify({ title, body: 'Автоматические логи CI (мост GitHub Actions → агент).' }),
  });
}

const body = [`## ${heading}`, '', `run ${process.env.GITHUB_RUN_ID || '?'} · ${new Date().toISOString()}`, '', '```', log, '```'].join('\n');
await call(`/repos/${repo}/issues/${issue.number}/comments`, { method: 'POST', body: JSON.stringify({ body }) });
console.log(`posted ${log.length} chars to issue #${issue.number}`);
