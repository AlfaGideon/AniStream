// Deterministic Android signing key derived from one passphrase.
//
// The secret ANISTREAM_SIGNING_KEY is a memorable passphrase — 5–6 words with
// dashes, e.g. "swift-orbit-lantern-9-kiwi-mango" — not a base64 keystore.
//
// Why determinism matters: Android only installs an update over the previous
// build when the signer certificate is byte-identical. A randomly generated key
// would make every build a different signer. So the passphrase is stretched
// into a key pair with fixed parameters, and the certificate uses a fixed
// serial and a fixed validity window: same phrase → same certificate forever.
//
// Derivation (re-implementable without this file):
//   seed = PBKDF2-HMAC-SHA256(passphrase, "anistream-signing-v1", 210000, 32)
//   RSA  = 2048 bit, primes from HMAC-SHA256(seed, "p:<n>") / ("q:<n>"),
//          accepted when probable-prime (Miller–Rabin, 24 fixed bases)
//   cert = self-signed X.509, CN=AniStream, serial = SHA-256(n)[0..8],
//          validity 2020-01-01 … 2039-12-31, SHA-256 with RSA
//   p12  = PKCS#12 wrapped by `openssl pkcs12 -export`, alias "anistream",
//          store and key password = the passphrase itself
//
// The keystore file is rebuilt on every run (its encryption salt is random —
// irrelevant, only the key and certificate must stay identical) and is
// git-ignored. Passwords are never printed.
//
// Usage: ANISTREAM_SIGNING_KEY="swift-orbit-lantern-9-kiwi-mango" node scripts/android-signing.mjs

import { createHash, createHmac, pbkdf2Sync } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const SALT = 'anistream-signing-v1';
const ITERATIONS = 210000;
const KEY_BITS = 2048;
export const ALIAS = 'anistream';

// Resolved against the repository root so the path stays valid both for this
// script (runs from the root) and for Gradle (runs from android/).
const OUT_KEYSTORE = resolve(process.env.SIGNING_KEYSTORE_PATH || 'android/app/anistream-signing.p12');

/** Trims, lowercases and turns spaces into dashes so typing style cannot split the key. */
export function normalisePassphrase(raw) {
  return String(raw || '').trim().toLowerCase().replace(/\s+/g, '-').replace(/-{2,}/g, '-');
}

/** A word passphrase, as opposed to the old base64 keystore bundle. */
export function looksLikePassphrase(value) {
  const text = String(value || '').trim();
  if (text.length < 8) return false;
  if (/[|\n\r\t]/.test(text)) return false;
  return /^[\p{L}\p{N}][\p{L}\p{N}\-_. ]*$/u.test(text);
}

const COMMON_WORDS = new Set([
  'anime', 'anistream', 'android', 'apple', 'qwerty', 'qwertyui', 'password', 'parol', 'pass', 'secret',
  'admin', 'root', 'love', 'loveyou', 'hello', 'privet', 'moscow', 'moskva', 'russia', 'sakura',
  'naruto', 'goku', 'luffy', 'onepiece', 'bleach', 'tokyo', 'ghoul', 'attack', 'titan', 'demon',
  'slayer', 'hero', 'academia', 'jujutsu', 'kaisen', 'frieren', 'chainsaw', 'man', 'spy', 'family',
  'test', 'testtest', 'letmein', 'welcome', 'superman', 'batman', 'internet', 'computer', 'samsung',
  'github', 'google', 'yandex', 'mail', 'telegram', 'vkvideo', 'rutube', 'anilibria', 'signing', 'keystore',
]);

/**
 * Estimates how hard the passphrase would be to guess.
 *
 * The signing key is *derived* from the phrase, so whoever learns the phrase
 * can rebuild the private key. "Five memorable words" is not enough on its own:
 * a phrase made of dictionary words, years and keyboard patterns falls to a
 * word-list attack in minutes. The estimate is deliberately conservative and
 * only affects the decision to refuse, never the derived key bytes.
 *
 * @returns {{entropy:number, words:number, ok:boolean, problems:string[]}}
 */
export function passphraseStrength(raw) {
  const normalised = normalisePassphrase(raw);
  const words = normalised.split('-').filter(Boolean);
  const problems = [];
  const lower = normalised.toLowerCase();

  // Count characters that actually add entropy: letters, digits and a few symbols.
  const digits = (normalised.match(/\d/g) || []).length;
  const separators = (normalised.match(/[-_.]/g) || []).length;
  const letters = normalised.replace(/[^\p{L}]/gu, '').length;

  let entropy = 0;
  if (words.length >= 4) {
    // Dictionary-word phrase: log2(vocabulary) per word is optimistic, use 11 bits
    // (≈2000 common words) and subtract for predictable words.
    const predictable = words.filter(word => COMMON_WORDS.has(word) || /^\d{1,4}$/.test(word)).length;
    entropy = (words.length - predictable) * 11 + predictable * 3;
  } else {
    // Character-based estimate: ~4.7 bits/char for mixed lowercase+digits.
    entropy = letters * 3.3 + digits * 3.3 + separators * 1;
  }

  // Penalties for structures an attacker tries first.
  if (/^(?:\d{4}|\d{6}|\d{8})$/.test(normalised)) { entropy = 12; problems.push('только цифры'); }
  if (/(.)\1{2,}/.test(normalised)) { entropy -= 8; problems.push('повторяющиеся символы'); }
  if (/^(?:qwerty|asdf|zxcv|1234|abcdef)/.test(lower)) { entropy -= 10; problems.push('клавиатурная последовательность'); }
  if (/(?:19|20)\d{2}(?:$|-)/.test(normalised)) { entropy -= 6; problems.push('год в конце'); }
  if (predictableWords(words).length) { problems.push('предсказуемые слова (' + predictableWords(words).join(', ') + ')'); }
  if (letters < 10) problems.push('меньше 10 букв');

  // Two thresholds. Below 40 bits the phrase is a dictionary attack away from
  // the private key, so the build refuses. Between 40 and 70 bits it still
  // works (an existing secret must not break overnight) but the run warns.
  const rounded = Math.max(0, Math.round(entropy));
  return {
    entropy: rounded,
    words: words.length,
    ok: rounded >= 40 && letters >= 8,
    recommended: rounded >= 70,
    problems: [...new Set(problems)],
  };
}

function predictableWords(words) {
  return words.filter(word => COMMON_WORDS.has(word) || /^\d{1,4}$/.test(word)).slice(0, 4);
}

/** 32-byte seed: PBKDF2-HMAC-SHA256 over the normalised passphrase. */
export function deriveSeed(passphrase) {
  return pbkdf2Sync(normalisePassphrase(passphrase), SALT, ITERATIONS, 32, 'sha256');
}

// --- deterministic RSA -----------------------------------------------------

const SMALL_PRIMES = (() => {
  const primes = [];
  for (let n = 3; primes.length < 2000; n += 2) {
    if (primes.every(prime => n % prime !== 0)) primes.push(n);
  }
  return primes;
})();

export function modPow(base, exponent, modulus) {
  let result = 1n;
  let value = base % modulus;
  let power = exponent;
  while (power > 0n) {
    if (power & 1n) result = (result * value) % modulus;
    value = (value * value) % modulus;
    power >>= 1n;
  }
  return result;
}

export function modInverse(value, modulus) {
  let [oldR, r] = [((value % modulus) + modulus) % modulus, modulus];
  let [oldS, s] = [1n, 0n];
  while (r !== 0n) {
    const quotient = oldR / r;
    [oldR, r] = [r, oldR - quotient * r];
    [oldS, s] = [s, oldS - quotient * s];
  }
  return oldR === 1n ? ((oldS % modulus) + modulus) % modulus : null;
}

/** Miller–Rabin with bases derived from the number, so no randomness is involved. */
export function isProbablePrime(candidate, rounds = 24) {
  if (candidate < 2n) return false;
  for (const prime of SMALL_PRIMES) {
    const big = BigInt(prime);
    if (candidate === big) return true;
    if (candidate % big === 0n) return false;
  }
  let d = candidate - 1n;
  let s = 0n;
  while (d % 2n === 0n) { d /= 2n; s += 1n; }
  for (let round = 0; round < rounds; round += 1) {
    const digest = createHash('sha256').update(`${candidate}:${round}`).digest();
    const base = (BigInt(`0x${digest.toString('hex')}`) % (candidate - 3n)) + 2n;
    let x = modPow(base, d, candidate);
    if (x === 1n || x === candidate - 1n) continue;
    let witnessedComposite = true;
    for (let step = 1n; step < s; step += 1n) {
      x = (x * x) % candidate;
      if (x === candidate - 1n) { witnessedComposite = false; break; }
    }
    if (witnessedComposite) return false;
  }
  return true;
}

const toBigInt = buffer => (buffer.length ? BigInt(`0x${buffer.toString('hex')}`) : 0n);

/** Prime of `bits` bits derived from the seed and a label; same seed → same prime. */
function derivePrime(seed, label, bits) {
  const words = Math.ceil(bits / 256);
  const top = 1n << BigInt(bits - 1);
  const mask = (1n << BigInt(bits)) - 1n;
  for (let counter = 0; counter < 200000; counter += 1) {
    const blocks = [];
    for (let index = 0; index < words; index += 1) {
      blocks.push(createHmac('sha256', seed).update(`${label}:${counter}:${index}`).digest());
    }
    const candidate = (toBigInt(Buffer.concat(blocks)) & mask) | top | 1n;
    if (isProbablePrime(candidate)) return candidate;
  }
  throw new Error(`Could not derive a prime for ${label}`);
}

/** Deterministic RSA-2048 key pair derived from the seed. */
export function deterministicRsa(seed) {
  const e = 65537n;
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const p = derivePrime(seed, `p:${attempt}`, KEY_BITS / 2);
    const q = derivePrime(seed, `q:${attempt}`, KEY_BITS / 2);
    if (p === q) continue;
    const n = p * q;
    if (n.toString(2).length !== KEY_BITS) continue;
    const d = modInverse(e, (p - 1n) * (q - 1n));
    if (!d) continue;
    return { n, e, d, p, q, bytes: KEY_BITS / 8 };
  }
  throw new Error('Could not derive an RSA key from the passphrase.');
}

// --- DER / PEM output ------------------------------------------------------

function derLength(length) {
  if (length < 0x80) return Buffer.from([length]);
  const bytes = [];
  for (let value = length; value > 0; value = Math.floor(value / 256)) bytes.unshift(value & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

const der = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
};
const sequence = (...parts) => der(0x30, ...parts);
const setOf = (...parts) => der(0x31, ...parts);
const octetString = value => der(0x04, Buffer.isBuffer(value) ? value : Buffer.from(value));

const bigIntBytes = (value, length) => Buffer.from(value.toString(16).padStart(length * 2, '0'), 'hex');

const integerFrom = (value, length = 0) => {
  let hex = value.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  if (parseInt(hex.slice(0, 2), 16) & 0x80) hex = `00${hex}`;
  const bytes = Buffer.from(hex, 'hex');
  return der(0x02, length ? Buffer.concat([Buffer.alloc(Math.max(0, length - bytes.length)), bytes]) : bytes);
};
const integer = value => integerFrom(value);
const utf8 = value => der(0x0c, Buffer.from(String(value), 'utf8'));
const oid = hex => der(0x06, Buffer.from(hex, 'hex'));
const NULL = Buffer.from([0x05, 0x00]);

const OID_RSA = '2a864886f70d010101';
const OID_SHA256_RSA = '2a864886f70d01010b';
const OID_CN = '550403';
const OID_O = '55040a';
const OID_BASIC_CONSTRAINTS = '551d13';

const pem = (label, derBytes) => {
  const base64 = derBytes.toString('base64').match(/.{1,64}/g).join('\n');
  return `-----BEGIN ${label}-----\n${base64}\n-----END ${label}-----\n`;
};

/** PKCS#8 (unencrypted) private key, so openssl can read it. */
export function pkcs8Der(key) {
  return sequence(
    integer(0n),
    sequence(oid(OID_RSA), NULL),
    octetString(sequence(
      integer(0n),
      integer(key.n),
      integer(key.e),
      integer(key.d),
      integer(key.p),
      integer(key.q),
      integer(key.d % (key.p - 1n)),
      integer(key.d % (key.q - 1n)),
      integer(modInverse(key.q, key.p)),
    )),
  );
}

/** SubjectPublicKeyInfo — identical bytes appear in the certificate. */
export function spkiDer(key) {
  return sequence(
    sequence(oid(OID_RSA), NULL),
    der(0x03, Buffer.concat([Buffer.from([0x00]), sequence(integer(key.n), integer(key.e))])),
  );
}

function distinguishedName(name) {
  return sequence(
    setOf(sequence(oid(OID_CN), utf8(name))),
    setOf(sequence(oid(OID_O), utf8('AniStream'))),
  );
}

/** Self-signed X.509 certificate with fixed serial and validity window. */
export function certificateDer(key, subject = 'AniStream') {
  // X.509 serials must be positive DER integers; a leading 0x80 byte would read
  // as negative, so the high bit is cleared.
  const serial = Buffer.from(createHash('sha256').update(bigIntBytes(key.n, key.bytes)).digest().subarray(0, 8));
  serial[0] &= 0x7f;
  if (serial[0] === 0) serial[0] = 0x01;
  const algorithm = sequence(oid(OID_SHA256_RSA), NULL);
  const validity = sequence(
    der(0x17, Buffer.from('200101000000Z', 'ascii')),
    der(0x17, Buffer.from('391231235959Z', 'ascii')),
  );
  const extensions = der(0xa3, sequence(
    sequence(oid(OID_BASIC_CONSTRAINTS), der(0x01, Buffer.from([0xff])), octetString(sequence())),
  ));
  const tbs = sequence(
    der(0xa0, integer(2n)),
    der(0x02, serial),
    algorithm,
    distinguishedName(subject),
    validity,
    distinguishedName(subject),
    spkiDer(key),
    extensions,
  );
  // SHA-256 DigestInfo + PKCS#1 v1.5 padding, then RSA with the private exponent.
  const digestInfo = Buffer.concat([
    Buffer.from('3031300d060960864801650304020105000420', 'hex'),
    createHash('sha256').update(tbs).digest(),
  ]);
  const padding = Buffer.alloc(key.bytes - digestInfo.length - 3, 0xff);
  const block = Buffer.concat([Buffer.from([0x00, 0x01]), padding, Buffer.from([0x00]), digestInfo]);
  const signature = bigIntBytes(modPow(toBigInt(block), key.d, key.n), key.bytes);
  return sequence(tbs, algorithm, der(0x03, Buffer.concat([Buffer.from([0x00]), signature])));
}

/** SHA-256 fingerprint of the certificate, formatted like keytool prints it. */
export function fingerprint(certDer) {
  return createHash('sha256').update(certDer).digest('hex').toUpperCase().match(/.{2}/g).join(':');
}

/** Builds the keystore with openssl; returns its fingerprint. */
export function writeKeystore(passphrase) {
  const normalised = normalisePassphrase(passphrase);
  const seed = deriveSeed(normalised);
  const key = deterministicRsa(seed);
  const certDer = certificateDer(key);
  const workdir = join(tmpdir(), `anistream-signing-${process.pid}-${Date.now()}`);
  mkdirSync(workdir, { recursive: true });
  const keyPath = join(workdir, 'key.pem');
  const certPath = join(workdir, 'cert.pem');
  try {
    writeFileSync(keyPath, pem('PRIVATE KEY', pkcs8Der(key)));
    writeFileSync(certPath, pem('CERTIFICATE', certDer));
    mkdirSync(dirname(OUT_KEYSTORE), { recursive: true });
    execFileSync('openssl', [
      'pkcs12', '-export',
      '-inkey', keyPath,
      '-in', certPath,
      '-name', ALIAS,
      '-passout', `pass:${normalised}`,
      '-keypbe', 'AES-256-CBC', '-certpbe', 'AES-256-CBC', '-macalg', 'sha256',
      '-out', OUT_KEYSTORE,
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
  return fingerprint(certDer);
}

/**
 * Prints a line and, inside GitHub Actions, also exports it to the next steps.
 * Values here are never secret: a boolean, the fixed alias and the public
 * certificate fingerprint.
 */
function announce(line) {
  console.log(line);
  const envFile = process.env.GITHUB_ENV;
  if (!envFile) return;
  try {
    appendFileSync(envFile, `${line}\n`);
  } catch {
    // A missing GITHUB_ENV only means this is a local run.
  }
}

function selfCheck(passphrase) {
  try {
    execFileSync('openssl', ['pkcs12', '-in', OUT_KEYSTORE, '-passin', `pass:${passphrase}`, '-noout', '-info'], { stdio: ['ignore', 'pipe', 'pipe'] });
    return 'ok';
  } catch (error) {
    return `openssl rejected the keystore: ${String(error.stderr || error.message).split('\n')[0]}`;
  }
}

function main() {
  const raw = String(process.env.ANISTREAM_SIGNING_KEY || '').trim();
  if (!raw) {
    announce('ANISTREAM_SIGNING_READY=false');
    console.log('::warning::Signing key is not configured. Add ANISTREAM_SIGNING_KEY (a word passphrase) to enable in-place OTA updates.');
    process.exit(0);
  }
  if (!looksLikePassphrase(raw)) {
    announce('ANISTREAM_SIGNING_READY=false');
    console.log('::error::ANISTREAM_SIGNING_KEY must be a word passphrase (5–6 words, e.g. swift-orbit-lantern-9-kiwi-mango). A base64 keystore bundle is no longer accepted.');
    process.exit(1);
  }
  const strength = passphraseStrength(raw);
  announce(`ANISTREAM_SIGNING_ENTROPY=${strength.entropy}`);
  if (!strength.ok) {
    announce('ANISTREAM_SIGNING_READY=false');
    console.log(`::error::The signing passphrase is too weak to protect the key (≈${strength.entropy} bits, need 40). Problems: ${strength.problems.join('; ') || 'too short'}. Use 6+ unrelated random words, e.g. birch-cobalt-tundra-quartz-nomad-yarrow.`);
    process.exit(1);
  }
  if (!strength.recommended) {
    console.log(`::warning::Signing passphrase strength ≈${strength.entropy} bits. Anyone who learns this phrase can rebuild the signing key; 6+ unrelated words (≈70+ bits) are recommended.`);
  }
  const passphrase = normalisePassphrase(raw);
  try {
    const sha256 = writeKeystore(passphrase);
    const envFile = process.env.SIGNING_ENV_FILE;
    if (envFile) {
      writeFileSync(envFile, [
        `ANISTREAM_KEYSTORE_PASSWORD=${passphrase}`,
        `ANISTREAM_KEY_ALIAS=${ALIAS}`,
        `ANISTREAM_KEY_PASSWORD=${passphrase}`,
        `ANISTREAM_KEYSTORE_TYPE=PKCS12`,
        // Relative to the repository root: Gradle runs from android/, so the
        // workflow prefixes it with ../ before passing -PsigningStoreFile.
        `ANISTREAM_KEYSTORE_PATH=${OUT_KEYSTORE}`,
        `ANISTREAM_KEYSTORE_REL=${relative(process.cwd(), OUT_KEYSTORE)}`,
      ].join('\n') + '\n', { mode: 0o600 });
    }
    // The ready flag and the fingerprint have to reach the following steps as
    // real environment variables. Printing them alone was not enough: the APK
    // step read an empty ANISTREAM_SIGNING_READY and silently built a debug
    // signed APK even though the secret was configured correctly.
    announce('ANISTREAM_SIGNING_READY=true');
    announce(`ANISTREAM_SIGNING_ALIAS=${ALIAS}`);
    announce(`ANISTREAM_SIGNING_SHA256=${sha256}`);
    const check = selfCheck(passphrase);
    announce(`ANISTREAM_SIGNING_SELFCHECK=${check}`);
    if (check !== 'ok') {
      announce('ANISTREAM_SIGNING_READY=false');
      console.log(`::error::Generated keystore is unreadable: ${check}`);
      process.exit(1);
    }
  } catch (error) {
    announce('ANISTREAM_SIGNING_READY=false');
    console.log(`::error::Could not build the signing keystore: ${error.message}`);
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
