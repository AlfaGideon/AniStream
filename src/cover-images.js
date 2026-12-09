// Catalogue covers, fetched the same way chapter pages are.
//
// In the APK a plain <img src="https://…"> is a raw WebView request: it carries
// no Referer, no custom headers, and some poster hosts (AniLibria static,
// Remanga) answer it with 403 — the grid then showed only the handful of covers
// that happened to be cached, and every other card stayed a grey box. Here the
// bytes are downloaded through native networking (which can send the headers
// the host wants) and handed back to the WebView as a local blob URL.
//
// In a browser nothing is patched: the original URL is returned untouched.

import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { toBytes, guessMime } from './image-bytes.js';

const MAX_CACHED = 220;
/** url -> { objectUrl, revoked } */
const cache = new Map();
const inflight = new Map();
let inFlightCount = 0;
const MAX_PARALLEL = 4;

/** Typed blob for downloaded bytes (kept separate so it can be unit-tested). */
export function describeBytes(blob, url = '') {
  return blob?.type ? blob : new Blob([blob], { type: guessMime(url) });
}
const queue = [];

export const nativeCovers = () => Capacitor.isNativePlatform();

/** Hosts that reject a bare WebView request unless it looks like the site. */
export function refererFor(url) {
  try {
    const host = new URL(url).hostname;
    if (/(^|\.)anilibria\.top$|(^|\.)libria\.fun$/.test(host)) return 'https://anilibria.top/';
    if (/(^|\.)remanga\.org$/.test(host)) return 'https://remanga.org/';
    if (/(^|\.)anixart\.tv$|(^|\.)anixmirai\.com$/.test(host)) return 'https://anixart.tv/';
    return '';
  } catch { return ''; }
}

function trimCache() {
  while (cache.size > MAX_CACHED) {
    const oldest = cache.keys().next().value;
    const entry = cache.get(oldest);
    cache.delete(oldest);
    try { entry?.revoke?.(); } catch { /* already released */ }
  }
}

function schedule(task) {
  return new Promise((resolve, reject) => {
    queue.push({ task, resolve, reject });
    pump();
  });
}

function pump() {
  while (inFlightCount < MAX_PARALLEL && queue.length) {
    const job = queue.shift();
    inFlightCount += 1;
    Promise.resolve()
      .then(job.task)
      .then(job.resolve, job.reject)
      .finally(() => { inFlightCount -= 1; pump(); });
  }
}

async function download(url) {
  const referer = refererFor(url);
  const headers = { Accept: 'image/*' };
  if (referer) headers.Referer = referer;
  const response = await CapacitorHttp.request({
    url,
    method: 'GET',
    responseType: 'blob',
    connectTimeout: 12000,
    readTimeout: 25000,
    headers,
  });
  if (!response || response.status < 200 || response.status >= 300) {
    throw Object.assign(new Error(`HTTP ${response?.status || 0}`), { status: response?.status || 0 });
  }
  const blob = describeBytes(toBytes(response.data), url);
  if (!blob.size) throw new Error('Пустое изображение');
  return blob;
}

/**
 * A displayable URL for one cover.
 * @returns {Promise<string>} object URL in the APK, the original URL otherwise
 */
export function resolveCoverImage(url) {
  const value = String(url || '');
  if (!value || !nativeCovers()) return Promise.resolve(value);
  const cached = cache.get(value);
  if (cached) return Promise.resolve(cached.objectUrl);
  if (inflight.has(value)) return inflight.get(value);

  const task = schedule(async () => {
    const objectUrl = URL.createObjectURL(await download(value));
    cache.set(value, { objectUrl, revoke: () => URL.revokeObjectURL(objectUrl) });
    trimCache();
    return objectUrl;
  });

  inflight.set(value, task);
  task.catch(() => { inflight.delete(value); });
  return task;
}

/** Releases every cached cover (settings reset, catalogue switch). */
export function releaseCovers() {
  for (const entry of cache.values()) {
    try { entry.revoke?.(); } catch { /* already released */ }
  }
  cache.clear();
  inflight.clear();
}
