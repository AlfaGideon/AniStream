// Downloads the freshly built wasm core that CI published to the "WASM core"
// issue and writes it to rust/wasm/anistream-core.wasm.
//
// The sandbox has no Rust toolchain, so CI is the only place the module is
// built; the workflow posts it as base64 in two comments (GitHub caps comment
// size), and this reassembles and verifies the byte count.
//
//   node scripts/fetch-wasm.mjs
import { writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const repo = process.env.GITHUB_REPOSITORY || 'AlfaGideon/AniStream';
const comments = JSON.parse(execSync(
  `gh api repos/${repo}/issues/5/comments --paginate`,
  { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
));
// The newest run posts a header ("parts=N") followed by N numbered parts.
// Earlier runs are still in the thread, so take the tail of the right length.
const header = comments[comments.length - 1 - (Number((comments[comments.length - 1].body.match(/part (\d+)\/(\d+)/) || [])[2] || 1) - 1)];
const count = Number((header.body.match(/parts=(\d+)/) || [])[1] || 1);
const parts = comments.slice(-count).map(entry => entry.body);
const declared = Number((header.body.match(/size=(\d+)/) || [])[1] || 0);
const base64 = parts
  .map(body => [...body.matchAll(/```(?:base64)?\n([A-Za-z0-9+/=\s]+)```/g)].map(m => m[1].replace(/\s+/g, '')).join(''))
  .join('');
const bytes = Buffer.from(base64, 'base64');
if (!declared || bytes.length !== declared) {
  console.error(`size mismatch: declared ${declared}, decoded ${bytes.length}`);
  process.exit(1);
}
writeFileSync('rust/wasm/anistream-core.wasm', bytes);
console.log(`wrote rust/wasm/anistream-core.wasm (${bytes.length} bytes)`);
