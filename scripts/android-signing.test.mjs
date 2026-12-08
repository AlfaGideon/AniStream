import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, rmSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const script = new URL('./android-signing.mjs', import.meta.url).pathname;

function run(env) {
  const dir = mkdtempSync(join(tmpdir(), 'anistream-signing-'));
  const out = execFileSync(process.execPath, [script], {
    env: { PATH: process.env.PATH, SIGNING_KEYSTORE_PATH: join(dir, 'key.p12'), SIGNING_ENV_FILE: join(dir, 'signing.env'), ...env },
    encoding: 'utf8',
  });
  const keystore = join(dir, 'key.p12');
  const envFile = join(dir, 'signing.env');
  const result = {
    stdout: out,
    keystoreExists: existsSync(keystore),
    keystoreBytes: existsSync(keystore) ? readFileSync(keystore).toString('base64') : '',
    envFile: existsSync(envFile) ? readFileSync(envFile, 'utf8') : '',
  };
  rmSync(dir, { recursive: true, force: true });
  return result;
}

const keystoreBase64 = Buffer.from('fake-keystore-bytes').toString('base64');

test('single piped secret produces all four values and the keystore file', () => {
  const result = run({ ANISTREAM_SIGNING_KEY: `${keystoreBase64}|storeSecret|anistream|keySecret` });
  assert.match(result.stdout, /ANISTREAM_SIGNING_READY=true/);
  assert.equal(result.keystoreExists, true);
  assert.equal(result.keystoreBytes, keystoreBase64);
  assert.equal(result.envFile, 'ANISTREAM_KEYSTORE_PASSWORD=storeSecret\nANISTREAM_KEY_ALIAS=anistream\nANISTREAM_KEY_PASSWORD=keySecret\n');
  assert.equal(result.stdout.includes('storeSecret'), false, 'passwords never reach the log');
});

test('newline separated and base64-wrapped single secrets also work', () => {
  const newline = run({ ANISTREAM_SIGNING_KEY: [keystoreBase64, 'p1', 'alias-newline', 'p2'].join('\n') });
  assert.match(newline.envFile, /ANISTREAM_KEY_ALIAS=alias-newline/);
  const wrapped = run({ ANISTREAM_SIGNING_KEY: Buffer.from(`${keystoreBase64}|p1|alias-wrapped|p2`).toString('base64') });
  assert.match(wrapped.envFile, /ANISTREAM_KEY_ALIAS=alias-wrapped/);
});

test('granular secrets still work as a fallback', () => {
  const result = run({
    ANISTREAM_KEYSTORE_BASE64: keystoreBase64,
    ANISTREAM_KEYSTORE_PASSWORD: 'gp1',
    ANISTREAM_KEY_ALIAS: 'granular',
    ANISTREAM_KEY_PASSWORD: 'gp2',
  });
  assert.match(result.stdout, /ANISTREAM_SIGNING_READY=true/);
  assert.match(result.envFile, /ANISTREAM_KEY_ALIAS=granular/);
});

test('missing or partial secrets disable signing instead of failing the build', () => {
  const none = run({});
  assert.match(none.stdout, /ANISTREAM_SIGNING_READY=false/);
  assert.equal(none.keystoreExists, false);
  const partial = run({ ANISTREAM_SIGNING_KEY: 'not-enough-parts' });
  assert.match(partial.stdout, /ANISTREAM_SIGNING_READY=false/);
});
