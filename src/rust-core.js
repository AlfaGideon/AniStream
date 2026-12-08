// Thin JS bridge to the Rust core compiled to WebAssembly.
//
// The module (rust/anistream-core) is built on CI because the dev sandbox has
// no Rust toolchain; the bytes live in rust/wasm/anistream-core.wasm and are
// imported here as an asset. Everything degrades gracefully: if the module
// cannot be instantiated (old artifact, WASM disabled in an exotic WebView),
// the pure-JS fallbacks below keep the app working.

// Resolved by Vite (and by the test runner, which loads the bytes from disk).
// `?url` keeps the 5.6 KiB module out of the JS bundle.
const wasmUrl = import.meta.url.includes('/src/')
  ? new URL('../rust/wasm/anistream-core.wasm', import.meta.url).href
  : new URL('../rust/wasm/anistream-core.wasm?url', import.meta.url).href;

// Memory layout for calls: inputs at 8192+, destination buffer at 2048.
const DST = 2048;
const DST_CAP = 1024;
const INPUT_A = 4096;
const INPUT_B = 8192;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

let instance = null;
let memory = null;
let failed = false;

/** Instantiate the module once. Resolves to null when WASM is unavailable. */
export async function loadRustCore() {
  if (instance || failed) return instance;
  if (typeof window !== 'undefined') window.__rustCoreState = 'loading';
  if (typeof WebAssembly === 'undefined') { failed = true; return null; }
  try {
    // Instantiate from the URL so no giant base64 string ends up in the bundle.
    // Node (tests) has no fetchable URL here, so fall back to reading the file.
    let bytes;
    if (/\?url$/.test(wasmUrl) || /^https?:/.test(wasmUrl) && import.meta.url.includes('/assets/')) {
      const response = await fetch(wasmUrl);
      bytes = await response.arrayBuffer();
    } else {
      const { readFile } = await import('node:fs/promises');
      const { fileURLToPath } = await import('node:url');
      bytes = await readFile(fileURLToPath(wasmUrl.replace('?url', '')));
    }
    const { instance: created } = await WebAssembly.instantiate(bytes, {});
    instance = created.exports;
    memory = () => new Uint8Array(instance.memory.buffer);
    if (typeof window !== 'undefined') window.__rustCoreState = 'ready';
    return instance;
  } catch {
    failed = true;
    if (typeof window !== 'undefined') window.__rustCoreState = 'unavailable';
    return null;
  }
}

/** Copy a JS string into wasm memory at `offset` and return [ptr, len]. */
function putString(value, offset = 0) {
  const encoded = textEncoder.encode(String(value ?? ''));
  const view = memory();
  if (encoded.length + offset > view.length) {
    // Should never happen: inputs are short titles/urls.
    return [0, 0];
  }
  view.set(encoded, offset);
  return [offset, encoded.length];
}

function readScratch(length) {
  const view = memory();
  return textDecoder.decode(view.subarray(DST, DST + length));
}

/** Lowercase/punctuation-free title key, e.g. "Атака Титанов!" -> "атака титанов". */
export function normalizeTitle(value) {
  if (!instance) return jsNormalizeTitle(value);
  const [ptr, len] = putString(value, INPUT_B);
  const written = instance.normalize_title_into(ptr, len, DST, DST_CAP);
  if (written <= 0) return '';
  return readScratch(written);
}

/** True when two titles mean the same thing. */
export function sameTitle(a, b) {
  if (!instance) return normalizeTitle(a) === normalizeTitle(b);
  const [aPtr, aLen] = putString(a, INPUT_A);
  const [bPtr, bLen] = putString(b, INPUT_B);
  return instance.same_title(aPtr, aLen, bPtr, bLen) === 1;
}

/** 0 exact, 1 prefix, 2 substring, 3 no match (mirrors rankMatches). */
export function scoreMatch(query, title) {
  if (!instance) {
    const q = normalizeTitle(query);
    const t = normalizeTitle(title);
    if (!q || !t) return 3;
    if (q === t) return 0;
    if (t.startsWith(q)) return 1;
    return t.includes(q) ? 2 : 3;
  }
  const [qPtr, qLen] = putString(query, INPUT_A);
  const [tPtr, tLen] = putString(title, INPUT_B);
  return instance.score_match(qPtr, qLen, tPtr, tLen);
}

/** 1 = 1080p, 2 = 720p, 3 = 480p, 0 = none. */
export function pickQuality({ hls_1080, hls_720, hls_480 } = {}) {
  if (!instance) {
    if (hls_1080) return 1;
    if (hls_720) return 2;
    if (hls_480) return 3;
    return 0;
  }
  return instance.pick_quality(hls_1080 ? 1 : 0, hls_720 ? 1 : 0, hls_480 ? 1 : 0);
}

/** True when a URL points at an HLS manifest. */
export function looksLikeHls(url) {
  if (!instance) return /\.m3u8(?:$|[?#])/i.test(String(url || ''));
  const [ptr, len] = putString(url, INPUT_B);
  return instance.looks_like_hls(ptr, len) === 1;
}

/** First integer in a label ("Серия 07" -> 7). */
export function parseEpisodeNumber(label) {
  if (!instance) {
    const match = String(label || '').match(/\d+/);
    return match ? Number(match[0]) : 0;
  }
  const [ptr, len] = putString(label, INPUT_B);
  return instance.parse_episode_number(ptr, len);
}

/**
 * Parses an AniLibria v1 payload (bare array or `{ data: [...] }`) into card
 * objects. Runs in Rust: the JSON parser, text pool and card writer are all
 * wasm, which keeps large catalogue pages off the JS heap.
 * Returns null when wasm is unavailable so callers can use the JS mapper.
 */
export function parseAnilibriaCards(payload, { maxCards = 0 } = {}) {
  if (!instance) return null;
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const encoded = textEncoder.encode(text);
  const inputPtr = 65536;
  const outputPtr = 1024 * 1024; // room for ~200 cards
  const outputCap = 1024 * 1024;
  const view = memory();
  if (inputPtr + encoded.length > view.length) return null;
  view.set(encoded, inputPtr);
  const written = instance.anilibria_cards(inputPtr, encoded.length, outputPtr, outputCap, maxCards);
  if (written <= 0) return null;
  try {
    return JSON.parse(textDecoder.decode(memory().subarray(outputPtr, outputPtr + written)));
  } catch {
    return null;
  }
}

/**
 * Parses ONE full AniLibria release (`/anime/releases/{id}`) in Rust: title,
 * description with HTML stripped, genres, voice team, studio, age rating and
 * the whole episode list. Returns null when wasm is unavailable so the caller
 * can fall back to the JS mapper.
 */
export function parseAnilibriaDetail(payload) {
  if (!instance) return null;
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const encoded = textEncoder.encode(text);
  const inputPtr = 65536;
  const outputPtr = 1024 * 1024;
  const outputCap = 512 * 1024;
  const view = memory();
  if (inputPtr + encoded.length > view.length) return null;
  view.set(encoded, inputPtr);
  const written = instance.anilibria_detail(inputPtr, encoded.length, outputPtr, outputCap);
  if (written <= 0) return null;
  try {
    return JSON.parse(textDecoder.decode(memory().subarray(outputPtr, outputPtr + written)));
  } catch {
    return null;
  }
}

/**
 * Turns a MangaDex at-home response into absolute page URLs in Rust.
 * Returns `{ count, pages: [{ index, url, fallback }] }` or null without wasm.
 */
export function buildMangaPages(payload, { dataSaver = false } = {}) {
  if (!instance) return null;
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const encoded = textEncoder.encode(text);
  const inputPtr = 65536;
  const outputPtr = 1024 * 1024;
  const outputCap = 768 * 1024;
  const view = memory();
  if (inputPtr + encoded.length > view.length) return null;
  view.set(encoded, inputPtr);
  const written = instance.manga_pages(inputPtr, encoded.length, outputPtr, outputCap, dataSaver ? 1 : 0);
  if (written <= 0) return null;
  try {
    return JSON.parse(textDecoder.decode(memory().subarray(outputPtr, outputPtr + written)));
  } catch {
    return null;
  }
}

/**
 * Decides which catalogue cards the current tab may show.
 *
 * The rules (tab, playable-only, genre, year, minimal rating) used to run in
 * `visibleItems()` on every render. They live in the Rust core now; this reads
 * back a mask. Returns null when wasm is unavailable so the caller keeps the
 * JS implementation.
 */
export function filterCards({ filter = '', playableOnly = true, genre = '', year = '', minRating = 0, saved = false, mangaPage = false, items = [] } = {}) {
  if (!instance || !Array.isArray(items)) return null;
  const payload = JSON.stringify({
    filter: String(filter || ''),
    playableOnly: Boolean(playableOnly),
    genre: String(genre || ''),
    year: String(year || ''),
    minRating: Number(minRating) || 0,
    saved: Boolean(saved),
    mangaPage: Boolean(mangaPage),
    items: items.map(item => ({
      type: String(item?.type || ''),
      mediaType: String(item?.mediaType || ''),
      format: String(item?.format || ''),
      playable: Boolean(item?.playable),
      anilibriaId: Number(item?.anilibriaId) || 0,
      unplayable: item?.unplayable === true,
      readable: item?.readable !== false,
      isAdult: Boolean(item?.isAdult),
      genres: Array.isArray(item?.genres) ? item.genres.slice(0, 8) : [],
      year: String(item?.year || ''),
      rating: String(item?.rating ?? ''),
    })),
  });
  const encoded = textEncoder.encode(payload);
  const inputPtr = 65536;
  const outputPtr = 1024 * 1024;
  const outputCap = 512 * 1024;
  const view = memory();
  if (inputPtr + encoded.length > view.length) return null;
  view.set(encoded, inputPtr);
  const written = instance.filter_cards(inputPtr, encoded.length, outputPtr, outputCap);
  if (written <= 0) return null;
  try {
    return JSON.parse(textDecoder.decode(memory().subarray(outputPtr, outputPtr + written)));
  } catch {
    return null;
  }
}

/**
 * Deduplicates catalogue cards in Rust. Returns `{ cards, merged, duplicates }`
 * or null when wasm is unavailable (the JS merge stays as the fallback).
 */
export function mergeCatalogue(cards = []) {
  if (!instance || !Array.isArray(cards) || !cards.length) return null;
  const payload = JSON.stringify({
    cards: cards.map(card => ({
      malId: card.malId || 0,
      russianTitle: card.russianTitle || '',
      title: card.title || '',
      mediaType: card.mediaType || '',
      anilibriaId: card.anilibriaId || 0,
    })),
  });
  const encoded = textEncoder.encode(payload);
  const inputPtr = 65536;
  const outputPtr = 512 * 1024;
  if (inputPtr + encoded.length > memory().length) return null;
  memory().set(encoded, inputPtr);
  const written = instance.merge_cards(inputPtr, encoded.length, outputPtr, 65536);
  if (written <= 0) return null;
  try {
    const stats = JSON.parse(textDecoder.decode(memory().subarray(outputPtr, outputPtr + written)));
    return stats;
  } catch {
    return null;
  }
}

/** Counts playable episodes of an episode list. */
export function countPlayable(episodes = []) {
  if (!instance) return episodes.filter(episode => episode?.hls).length;
  const flags = Uint8Array.from(episodes, episode => (episode?.hls ? 1 : 0));
  // Flags go to the input area, away from the destination buffer.
  if (flags.length > INPUT_A - INPUT_B) return episodes.filter(episode => episode?.hls).length;
  memory().set(flags, INPUT_B);
  return instance.count_playable(INPUT_B, flags.length);
}

// ---- pure-JS fallbacks (identical semantics, used before/without wasm) ----

const CYRILLIC_UPPER = 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ';
const CYRILLIC_LOWER = 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя';

export function jsNormalizeTitle(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[а-яё]/g, char => (CYRILLIC_UPPER.includes(char.toUpperCase()) ? char : char))
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}
