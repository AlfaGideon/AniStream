// Page images for the manga reader.
//
// The chapter page nodes (mangadex.network) do not send CORS headers, so in the
// APK the webview refused every one of them: all <img> stayed blank and the
// reader showed only "Конец главы". JSON had the same problem and is solved by
// native networking (CapacitorHttp); images get the same treatment — the bytes
// are fetched natively and handed to the webview as a local blob URL.
//
// Capacitor returns `responseType: 'blob' | 'arraybuffer'` bodies as a base64
// string, both on Android and in its web fallback, so they are decoded here.
//
// In a plain browser there is nothing to fix and the original URL is used.

import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { toBytes, guessMime } from './image-bytes.js';

const MAX_CACHED = 60;
/** url -> { objectUrl, revoke } */
const cache = new Map();
const inflight = new Map();

const native = () => Capacitor.isNativePlatform();

function remember(url, entry) {
  cache.set(url, entry);
  if (cache.size <= MAX_CACHED) return;
  const oldest = cache.keys().next().value;
  const dropped = cache.get(oldest);
  cache.delete(oldest);
  try { dropped?.revoke?.(); } catch { /* already released */ }
}

/**
 * A URL the webview can display for one page: the original in a browser, a blob
 * built from natively fetched bytes in the APK.
 * @throws when the page could not be downloaded, so the caller can try a mirror
 */
export async function resolvePageImage(url, { headers = {} } = {}) {
  if (!url) throw new Error('Нет адреса страницы');
  if (!native()) return url;
  const cached = cache.get(url);
  if (cached) return cached.objectUrl;
  if (inflight.has(url)) return inflight.get(url);

  const task = (async () => {
    const response = await CapacitorHttp.request({
      url,
      method: 'GET',
      responseType: 'blob',
      connectTimeout: 20000,
      readTimeout: 40000,
      headers: { Accept: 'image/*', ...headers },
    });
    if (!response || response.status < 200 || response.status >= 300) {
      throw Object.assign(new Error(`HTTP ${response?.status || 0}`), { status: response?.status || 0 });
    }
    const blob = toBytes(response.data);
    if (!blob.size) throw new Error('Пустая страница');
    const typed = blob.type ? blob : new Blob([blob], { type: guessMime(url) });
    const objectUrl = URL.createObjectURL(typed);
    remember(url, { objectUrl, revoke: () => URL.revokeObjectURL(objectUrl) });
    return objectUrl;
  })();

  inflight.set(url, task);
  try {
    return await task;
  } finally {
    inflight.delete(url);
  }
}

/** Drops every cached page (chapter change, cache clear, reader closed). */
export function releasePageImages() {
  for (const entry of cache.values()) {
    try { entry.revoke?.(); } catch { /* already released */ }
  }
  cache.clear();
}
