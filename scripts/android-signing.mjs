#!/usr/bin/env node
// Turns ONE repository secret into the four values Gradle needs.
//
// ANISTREAM_SIGNING_KEY holds the keystore as base64 together with its
// passwords, so the repository never has to carry four separate secrets that
// can drift apart (a classic cause of "wrong password" / "key not found").
//
// Accepted single-secret formats:
//   1) KEYSTORE_BASE64|STORE_PASSWORD|KEY_ALIAS|KEY_PASSWORD
//   2) base64 of the same four values separated by |
//   3) the values on separate lines, first line being KEYSTORE_BASE64
//
// Optional overrides keep everything working for anyone who still prefers
// the granular secrets: ANISTREAM_KEYSTORE_BASE64, ANISTREAM_KEYSTORE_PASSWORD,
// ANISTREAM_KEY_ALIAS, ANISTREAM_KEY_PASSWORD.
//
// Usage (in CI, with ANISTREAM_SIGNING_KEY exported):
//   node scripts/android-signing.mjs >> "$GITHUB_ENV"
// Prints KEY=value lines; on any problem it prints ANISTREAM_SIGNING_READY=false
// and never leaks the secret itself.

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const OUT_KEYSTORE = process.env.SIGNING_KEYSTORE_PATH || 'android/app/anistream-signing.p12';

function parseUnified(raw) {
  const value = String(raw || '').trim();
  if (!value) return null;
  const looksLikeBase64Blob = !value.includes('|') && (() => {
    try { return Buffer.from(value, 'base64').toString('utf8').includes('|'); } catch { return false; }
  })();
  const payload = looksLikeBase64Blob ? Buffer.from(value, 'base64').toString('utf8') : value;
  const parts = payload
    .split(/\||\n/)
    .map(part => part.trim())
    .filter(Boolean);
  if (parts.length < 4) return null;
  const [keystore, storePassword, alias, keyPassword] = parts;
  if (!/^[A-Za-z0-9+/=\r\n]+$/.test(keystore)) return null;
  return { keystore, storePassword, alias, keyPassword };
}

function parseGranular() {
  const keystore = String(process.env.ANISTREAM_KEYSTORE_BASE64 || '').trim();
  const storePassword = String(process.env.ANISTREAM_KEYSTORE_PASSWORD || '').trim();
  const alias = String(process.env.ANISTREAM_KEY_ALIAS || '').trim();
  const keyPassword = String(process.env.ANISTREAM_KEY_PASSWORD || '').trim();
  if (!keystore || !storePassword || !alias || !keyPassword) return null;
  return { keystore, storePassword, alias, keyPassword };
}

const signing = parseUnified(process.env.ANISTREAM_SIGNING_KEY) || parseGranular();

if (!signing) {
  console.log('ANISTREAM_SIGNING_READY=false');
  console.log('::warning::Signing key is not configured. Add ANISTREAM_SIGNING_KEY (keystore|storePassword|alias|keyPassword) to enable in-place OTA updates.');
  process.exit(0);
}

try {
  mkdirSync(dirname(OUT_KEYSTORE), { recursive: true });
  writeFileSync(OUT_KEYSTORE, Buffer.from(signing.keystore, 'base64'));
} catch (error) {
  console.log('ANISTREAM_SIGNING_READY=false');
  console.log(`::error::Could not decode ANISTREAM_SIGNING_KEY: ${error.message}`);
  process.exit(1);
}

// Values may contain characters that break shell/GITHUB_ENV syntax; pass them
// through a temporary file that the workflow reads, never through the log.
const out = process.env.SIGNING_ENV_FILE;
if (out) {
  writeFileSync(out, [
    `ANISTREAM_KEYSTORE_PASSWORD=${signing.storePassword}`,
    `ANISTREAM_KEY_ALIAS=${signing.alias}`,
    `ANISTREAM_KEY_PASSWORD=${signing.keyPassword}`,
  ].join('\n') + '\n', { mode: 0o600 });
}
console.log('ANISTREAM_SIGNING_READY=true');
console.log(`Signing keystore written to ${OUT_KEYSTORE} for alias "${signing.alias}".`);
