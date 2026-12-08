import test from 'node:test';
import assert from 'node:assert/strict';
import { checkForUpdate, isTrustedApkUrl } from './app-update.js';

const json = payload => ({ ok: true, status: 200, json: async () => payload });
const manifest = { versionCode: 99, versionName: '0.1.99', apkUrl: 'https://github.com/AlfaGideon/AniStream/releases/download/v0.1.99/AniStream-0.1.99.apk', sha256: 'a'.repeat(64), signedWithPersistentKey: true };

test('trusted APK hosts: release assets and legacy raw links only', () => {
  assert.equal(isTrustedApkUrl(manifest.apkUrl), true);
  assert.equal(isTrustedApkUrl('https://raw.githubusercontent.com/AlfaGideon/AniStream/main/releases/AniStream-debug.apk'), true);
  assert.equal(isTrustedApkUrl('https://objects.githubusercontent.com/github-production-release-asset/x'), true);
  assert.equal(isTrustedApkUrl('https://evil.example/AniStream.apk'), false);
  assert.equal(isTrustedApkUrl('http://github.com/AlfaGideon/AniStream/releases/download/v1/x.apk'), false);
  assert.equal(isTrustedApkUrl('https://github.com/other/repo/releases/download/v1/x.apk'), false);
});

test('reads the manifest from the latest release download link', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const calls = [];
  globalThis.fetch = async url => { calls.push(String(url)); return json(manifest); };
  const result = await checkForUpdate();
  assert.equal(result.available, true);
  assert.equal(result.latestBuild, 99);
  assert.match(calls[0], /^https:\/\/github\.com\/AlfaGideon\/AniStream\/releases\/latest\/download\/latest\.json/);
});

test('falls back to the GitHub releases API when the download link fails', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const calls = [];
  globalThis.fetch = async url => {
    const href = String(url);
    calls.push(href);
    if (href.includes('/releases/latest/download/')) return { ok: false, status: 404, json: async () => ({}) };
    if (href.includes('api.github.com')) return json({ assets: [{ name: 'latest.json', browser_download_url: 'https://github.com/AlfaGideon/AniStream/releases/download/v0.1.99/latest.json' }] });
    return json(manifest);
  };
  const result = await checkForUpdate();
  assert.equal(result.latestVersion, '0.1.99');
  assert.ok(calls.some(call => call.includes('api.github.com')));
});
