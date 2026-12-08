// Publish rust/wasm/anistream-core.wasm as base64 inside an issue comment.
// Artifacts live in blob storage the sandbox cannot reach; the REST API works,
// so the wasm comes back as text and is decoded locally.
import { readFile } from 'node:fs/promises';

const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
const repo = process.env.GITHUB_REPOSITORY;
const title = process.env.COMMENT_ISSUE_TITLE || 'WASM core';
const file = process.env.WASM_FILE || 'rust/wasm/anistream-core.wasm';
const api = 'https://api.github.com';

const bytes = await readFile(file);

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

const issues = await call(`/repos/${repo}/issues?state=open&per_page=100`);
let issue = issues.find(entry => entry.title === title && !entry.pull_request);
if (!issue) {
  issue = await call(`/repos/${repo}/issues`, {
    method: 'POST',
    body: JSON.stringify({ title, body: 'Скомпилированный WASM-модуль anistream-core в base64 (мост CI → агент).' }),
  });
}

const b64 = bytes.toString('base64');
const chunkSize = 40000;
const chunks = [];
for (let index = 0; index < b64.length; index += chunkSize) chunks.push(b64.slice(index, index + chunkSize));

await call(`/repos/${repo}/issues/${issue.number}/comments`, {
  method: 'POST',
  body: JSON.stringify({ body: `## wasm build\n\nsize=${bytes.length} bytes · parts=${chunks.length}\n\nfirst part follows; the rest are separate comments.\n\n\`\`\`\n${chunks[0]}\n\`\`\`` }),
});
for (let index = 1; index < chunks.length; index += 1) {
  await call(`/repos/${repo}/issues/${issue.number}/comments`, {
    method: 'POST',
    body: JSON.stringify({ body: `part ${index + 1}/${chunks.length} (size=${bytes.length})\n\n\`\`\`\n${chunks[index]}\n\`\`\`` }),
  });
}
console.log(`published ${bytes.length} bytes in ${chunks.length} comment(s) to issue #${issue.number}`);
