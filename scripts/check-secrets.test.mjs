import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { scan } from './check-secrets.mjs';

// scan() accepts an explicit file list, so the test does not depend on git.
const root = mkdtempSync(join(tmpdir(), 'anistream-secrets-'));

const write = (name, text) => {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
  return name;
};

test('clean source files pass', () => {
  const file = write('clean.js', "export const key = process.env.ANISTREAM_SIGNING_KEY;\n");
  assert.deepEqual(scan(root, [file]), []);
});

test('hard-coded keystore password is reported', () => {
  const file = write('build.gradle', "storePassword 'hunter2'\n");
  const findings = scan(root, [file]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].rule, 'gradle-password');
});

test('base64 keystore blob and private key block are reported', () => {
  const blob = `const store = 'MII${'A'.repeat(120)}';\n`;
  const pem = '-----BEGIN PRIVATE KEY-----\n';
  const file = write('leak.js', blob + pem);
  const ids = scan(root, [file]).map(finding => finding.rule);
  assert.deepEqual(ids.sort(), ['keystore-base64', 'private-key']);
});

test('Google API key, GitHub token and TMDB read token are reported', () => {
  const file = write('keys.js', [
    `const youtube = 'AIza${'b'.repeat(35)}';`,
    `const gh = 'ghp_${'c'.repeat(36)}';`,
    `const tmdb = 'eyJ${'d'.repeat(20)}.${'e'.repeat(20)}.${'f'.repeat(20)}';`,
  ].join('\n'));
  assert.deepEqual(scan(root, [file]).map(finding => finding.rule).sort(), ['github-token', 'google-api-key', 'jwt']);
});

test('documentation and lock files are skipped', () => {
  const docs = write('scripts/check-secrets.mjs', "sk-[A-Za-z0-9]{32,}\n");
  const lock = write('package-lock.json', `{"x":"AIza${'g'.repeat(35)}"}`);
  assert.deepEqual(scan(root, [docs, lock]), []);
});
