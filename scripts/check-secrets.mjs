#!/usr/bin/env node
// Guard against committed credentials.
//
// The repository must never carry a keystore, its passwords or a service token:
// the signing key lives in the `ANISTREAM_SIGNING_KEY` secret, the TMDB key in
// `TMDB_BEARER_TOKEN`, and the YouTube key is entered by the user on the device.
// This script scans every tracked file and fails the build when something that
// looks like a key shows up, so a leaked file is caught before the APK is built
// and published.
//
// Usage: node scripts/check-secrets.mjs [--root .]

import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const BINARY_EXT = /\.(png|jpe?g|webp|gif|ico|wasm|apk|aab|jar|ttf|woff2?|p12|jks|keystore|zip)$/i;
const SKIP_PATH = /(^|\/)(node_modules|dist|build|\.git)\//;

// Each rule pairs a readable reason with the pattern that betrays the secret.
export const RULES = [
  { id: 'private-key', reason: 'PEM private key block', pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { id: 'keystore-base64', reason: 'base64 keystore blob (PKCS#12/pkcs8 starts with MII)', pattern: /\bMII[A-Za-z0-9+/]{80,}={0,2}/ },
  { id: 'gradle-password', reason: 'hard-coded keystore password in Gradle', pattern: /(?:storePassword|keyPassword)\s*(?:[=:]\s*)?['"][^'"]+['"]/ },
  { id: 'google-api-key', reason: 'Google API key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'github-token', reason: 'GitHub token', pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/ },
  { id: 'slack-token', reason: 'Slack token', pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
  { id: 'openai-key', reason: 'OpenAI-style key', pattern: /\bsk-[A-Za-z0-9]{32,}\b/ },
  { id: 'jwt', reason: 'JSON Web Token (TMDB v4 read token looks like this)', pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
];

/** Files that are legitimately allowed to contain the words above. */
const ALLOWED = new Set([
  'scripts/check-secrets.mjs',
  'scripts/check-secrets.test.mjs',
  'package-lock.json',
]);

function trackedFiles(root) {
  try {
    return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter(Boolean);
  } catch {
    return [];
  }
}

/** Returns `[{file, rule, line, snippet}]` for every suspicious line. */
export function scan(root = '.', files = trackedFiles(root)) {
  const findings = [];
  for (const file of files) {
    if (ALLOWED.has(file) || SKIP_PATH.test(file) || BINARY_EXT.test(file)) continue;
    const absolute = join(root, file);
    let text;
    try {
      if (statSync(absolute).size > 2 * 1024 * 1024) continue;
      text = readFileSync(absolute, 'utf8');
    } catch { continue; }
    if (text.includes('\0')) continue;
    text.split('\n').forEach((line, index) => {
      for (const rule of RULES) {
        if (rule.pattern.test(line)) {
          findings.push({ file, line: index + 1, rule: rule.id, reason: rule.reason, snippet: line.trim().slice(0, 120) });
        }
      }
    });
  }
  return findings;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = (process.argv.find(arg => arg.startsWith('--root=')) || '--root=.').split('=')[1];
  const findings = scan(root);
  if (!findings.length) {
    console.log('check-secrets: tracked files carry no keys.');
  } else {
    for (const item of findings) console.error(`${item.file}:${item.line} — ${item.reason}\n  ${item.snippet}`);
    console.error(`\ncheck-secrets: ${findings.length} suspicious line(s). Move secrets to GitHub Actions secrets.`);
    process.exit(1);
  }
}
