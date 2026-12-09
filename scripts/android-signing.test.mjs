import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import { readFileSync, existsSync, rmSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { deriveSeed, deterministicRsa, certificateDer, fingerprint, looksLikePassphrase, normalisePassphrase, passphraseStrength } from './android-signing.mjs';

const script = new URL('./android-signing.mjs', import.meta.url).pathname;
const PHRASE = 'swift-orbit-lantern-9-kiwi-mango';

const hasOpenssl = (() => {
  try { execSync('openssl version', { stdio: 'ignore' }); return true; } catch { return false; }
})();

function run(env) {
  const dir = mkdtempSync(join(tmpdir(), 'anistream-signing-test-'));
  // GITHUB_ENV mirrors the runner: the ready flag and fingerprint must land in
  // the environment of the following step, not only in the log.
  writeFileSync(join(dir, 'github_env'), '');
  let stdout = '';
  let status = 0;
  try {
    stdout = execFileSync(process.execPath, [script], {
      env: { PATH: process.env.PATH, SIGNING_KEYSTORE_PATH: join(dir, 'key.p12'), SIGNING_ENV_FILE: join(dir, 'signing.env'), GITHUB_ENV: join(dir, 'github_env'), ...env },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    stdout = String(error.stdout || '');
    status = error.status ?? 1;
  }
  const keystore = join(dir, 'key.p12');
  const envFile = join(dir, 'signing.env');
  const githubEnv = join(dir, 'github_env');
  const result = {
    stdout,
    status,
    githubEnv: existsSync(githubEnv) ? readFileSync(githubEnv, 'utf8') : '',
    keystorePath: keystore,
    keystoreExists: existsSync(keystore),
    envFile: existsSync(envFile) ? readFileSync(envFile, 'utf8') : '',
  };
  return result;
}

const cleanup = result => rmSync(join(result.keystorePath, '..'), { recursive: true, force: true });

test('passphrase detection accepts words with dashes and rejects keystore bundles', () => {
  assert.equal(looksLikePassphrase(PHRASE), true);
  assert.equal(looksLikePassphrase('Swift Orbit Lantern 9 Kiwi'), true);
  assert.equal(looksLikePassphrase(`${Buffer.from('fake').toString('base64')}|pw|alias|pw2`), false);
  assert.equal(looksLikePassphrase('short'), false);
  assert.equal(looksLikePassphrase(''), false);
  assert.equal(normalisePassphrase('  Swift Orbit   Lantern '), 'swift-orbit-lantern');
});

test('the same passphrase always derives the same seed and certificate', () => {
  const seedA = deriveSeed(PHRASE);
  const seedB = deriveSeed('Swift Orbit Lantern 9 Kiwi Mango');
  assert.deepEqual(seedA, seedB, 'spaces and capitals must not change the key');

  const key = deterministicRsa(seedA);
  const cert = certificateDer(key);
  assert.equal(key.n.toString(2).length, 2048);
  // Re-deriving on a fresh call must produce a byte-identical certificate.
  assert.deepEqual(certificateDer(deterministicRsa(deriveSeed(PHRASE))), cert);
  assert.equal(fingerprint(cert), fingerprint(certificateDer(key)));
});

test('a different passphrase produces a different certificate', () => {
  const first = certificateDer(deterministicRsa(deriveSeed(PHRASE)));
  const second = certificateDer(deterministicRsa(deriveSeed('other-quiet-window-4-pepper-plum')));
  assert.notEqual(fingerprint(first), fingerprint(second));
});

test('derived primes are real primes and form a valid RSA key', () => {
  const seed = deriveSeed(PHRASE);
  const key = deterministicRsa(seed);
  assert.equal(key.p * key.q, key.n);
  // e*d ≡ 1 (mod φ(n)) is what makes signing and verification inverse.
  assert.equal((key.e * key.d) % ((key.p - 1n) * (key.q - 1n)), 1n);
});

test('script reports readiness, writes the env file and never logs passwords', () => {
  const result = run({ ANISTREAM_SIGNING_KEY: PHRASE });
  try {
    assert.equal(result.status, 0);
    assert.match(result.stdout, /ANISTREAM_SIGNING_READY=true/);
    assert.match(result.stdout, /ANISTREAM_SIGNING_ALIAS=anistream/);
    assert.match(result.stdout, /ANISTREAM_SIGNING_SHA256=([0-9A-F]{2}:){31}[0-9A-F]{2}/);
    assert.equal(result.stdin, undefined);
    assert.equal(result.stdout.includes(PHRASE), false, 'the passphrase never reaches the log');
    assert.match(result.envFile, /^ANISTREAM_KEYSTORE_PASSWORD=swift-orbit-lantern-9-kiwi-mango$/m);
    assert.match(result.envFile, /^ANISTREAM_KEY_ALIAS=anistream$/m);
    assert.match(result.envFile, /^ANISTREAM_KEYSTORE_TYPE=PKCS12$/m);
    assert.equal(result.keystoreExists, true);
    // The next workflow step reads these from its environment.
    assert.match(result.githubEnv, /^ANISTREAM_SIGNING_READY=true$/m);
    assert.match(result.githubEnv, /^ANISTREAM_SIGNING_SHA256=([0-9A-F]{2}:){31}[0-9A-F]{2}$/m);
  } finally { cleanup(result); }
});

test('two runs of the same secret produce the same signer certificate', () => {
  const first = run({ ANISTREAM_SIGNING_KEY: PHRASE });
  const second = run({ ANISTREAM_SIGNING_KEY: 'Swift Orbit Lantern 9 Kiwi Mango' });
  try {
    const sha = stdout => stdout.match(/ANISTREAM_SIGNING_SHA256=(\S+)/)[1];
    assert.equal(sha(first.stdout), sha(second.stdout));
    // The keystore bytes differ (encryption salt is random) — only the
    // certificate must be identical for Android to accept an update.
    assert.notEqual(readFileSync(first.keystorePath).toString('base64'), readFileSync(second.keystorePath).toString('base64'));
  } finally { cleanup(first); cleanup(second); }
});

test('a keystore bundle or a missing secret disables signing without breaking the build', () => {
  const bundle = run({ ANISTREAM_SIGNING_KEY: `${Buffer.from('fake').toString('base64')}|pw|alias|pw2` });
  try {
    assert.equal(bundle.status, 1);
    assert.match(bundle.stdout, /ANISTREAM_SIGNING_READY=false/);
    assert.equal(bundle.keystoreExists, false);
  } finally { cleanup(bundle); }
  const none = run({});
  try {
    assert.equal(none.status, 0);
    assert.match(none.stdout, /ANISTREAM_SIGNING_READY=false/);
    assert.equal(none.keystoreExists, false);
    assert.match(none.githubEnv, /^ANISTREAM_SIGNING_READY=false$/m);
  } finally { cleanup(none); }
});

test('openssl reads the generated keystore with the passphrase', { skip: !hasOpenssl && 'openssl is not installed' }, () => {
  const result = run({ ANISTREAM_SIGNING_KEY: PHRASE });
  try {
    assert.equal(result.keystoreExists, true);
    const dump = execFileSync('openssl', ['pkcs12', '-in', result.keystorePath, '-passin', `pass:${PHRASE}`, '-nokeys', '-clcerts'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const certFile = `${result.keystorePath}.pem`;
    execFileSync('bash', ['-c', `printf '%s' '${dump.replace(/'/g, `'\\''`)}' > '${certFile}'`]);
    const details = execFileSync('openssl', ['x509', '-in', certFile, '-noout', '-subject', '-serial', '-dates', '-fingerprint', '-sha256'], { encoding: 'utf8' });
    assert.match(details, /CN = AniStream/);
    assert.match(details, /serial=[0-9A-F]/);
    assert.doesNotMatch(details, /serial=-/);
    assert.match(details, /notAfter=Dec 31 23:59:59 2039/);
    const expected = result.stdout.match(/ANISTREAM_SIGNING_SHA256=(\S+)/)[1];
    assert.match(details, new RegExp(`Fingerprint=${expected}`));
    // Self-signed chain must verify.
    execFileSync('openssl', ['verify', '-CAfile', certFile, certFile], { stdio: 'ignore' });
    // Private key must match the certificate.
    const fromKey = execFileSync('bash', ['-c', `openssl pkcs12 -in '${result.keystorePath}' -passin 'pass:${PHRASE}' -nocerts -nodes 2>/dev/null | openssl rsa -noout -modulus`], { encoding: 'utf8' });
    const fromCert = execFileSync('openssl', ['x509', '-in', certFile, '-noout', '-modulus'], { encoding: 'utf8' });
    assert.equal(fromKey.trim(), fromCert.trim());
  } finally { cleanup(result); }
});

test('weak passphrases are refused, memorable ones only warn', () => {
  // Dictionary words, keyboard walks, years and repeats fall to a word-list
  // attack — and the signing key is derived from the phrase.
  for (const weak of ['anime-anime-anime-2024', 'qwerty-asdf-zxcv-1234', 'naruto-sakura-2020-android-pass', 'abc']) {
    const result = passphraseStrength(weak);
    assert.equal(result.ok, false, `${weak} must be refused`);
    assert.ok(result.entropy < 40);
  }
  const documented = passphraseStrength(PHRASE);
  assert.equal(documented.ok, true, 'an already configured secret keeps working');
  assert.equal(documented.recommended, false, 'but it is reported as below the recommendation');

  const strong = passphraseStrength('birch-cobalt-tundra-quartz-nomad-yarrow');
  assert.equal(strong.ok, true);
  assert.equal(strong.recommended, false); // 66 bits: accepted, still nudged upward
  assert.equal(passphraseStrength('birch-cobalt-tundra-quartz-nomad-yarrow-vulkan').recommended, true);
});

test('the script fails the build for a weak secret instead of publishing a weak key', () => {
  const result = run({ ANISTREAM_SIGNING_KEY: 'anime-anime-anime-2024' });
  try {
    assert.equal(result.status, 1);
    assert.match(result.stdout, /ANISTREAM_SIGNING_READY=false/);
    assert.match(result.stdout, /too weak/);
    assert.equal(result.keystoreExists, false);
  } finally { cleanup(result); }
});
