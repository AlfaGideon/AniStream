// One HTTP entry point for every API call.
//
// In the APK the request goes through CapacitorHttp (native networking), which
// ignores CORS and can reach hosts that do not send Access-Control-Allow-Origin
// (Shikimori, AniLibria, RuTube). In the browser it falls back to fetch, where
// such hosts may be blocked by CORS — callers handle that gracefully.

import { Capacitor, CapacitorHttp } from '@capacitor/core';

const NATIVE = () => Capacitor.isNativePlatform();

/**
 * @returns {Promise<any>} parsed JSON
 * @throws {Error} with `status` and `body` when the server answers non-2xx
 */
export async function requestJson(url, { method = 'GET', headers = {}, data, signal, timeout = 15000 } = {}) {
  if (NATIVE()) {
    const response = await CapacitorHttp.request({
      url,
      method,
      headers: { Accept: 'application/json', ...headers },
      data,
      connectTimeout: timeout,
      readTimeout: timeout,
    });
    if (response.status < 200 || response.status >= 300) {
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      error.body = response.data;
      throw error;
    }
    // Capacitor returns parsed JSON for JSON responses, a string otherwise.
    if (typeof response.data === 'string') {
      try { return JSON.parse(response.data); } catch { return response.data; }
    }
    return response.data;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const forward = () => controller.abort();
  if (signal) signal.addEventListener('abort', forward, { once: true });
  try {
    const response = await fetch(url, {
      method,
      headers: { Accept: 'application/json', ...headers },
      body: data ? JSON.stringify(data) : undefined,
      signal: controller.signal,
    });
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      try { error.body = await response.text(); } catch { /* no body */ }
      throw error;
    }
    return await response.json();
  } catch (error) {
    if (error.name === 'AbortError') throw Object.assign(new Error('Таймаут запроса'), { code: 'TIMEOUT' });
    // A browser blocks cross-origin calls that send no CORS headers (Remanga,
    // Shikimori). Capacitor can still perform the request through the native
    // layer, which is not subject to CORS, so retry there before giving up.
    if (canRetryNatively(error)) return nativeJson(url, { method, headers, data, timeout });
    throw error;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', forward);
  }
}

/** A CORS/network failure that native networking may still solve. */
function canRetryNatively(error) {
  if (error?.status) return false; // the server answered: CORS is not the issue
  const text = `${error?.name || ''} ${error?.message || ''}`.toLowerCase();
  return error instanceof TypeError || /failed to fetch|networkerror|load failed|cors/.test(text);
}

/** Same contract as the native branch above, used as the browser fallback. */
async function nativeJson(url, { method, headers, data, timeout }) {
  const response = await CapacitorHttp.request({
    url,
    method,
    headers: { Accept: 'application/json', ...headers },
    data,
    connectTimeout: timeout,
    readTimeout: timeout,
  });
  if (response.status < 200 || response.status >= 300) {
    const error = new Error(`HTTP ${response.status}`);
    error.status = response.status;
    error.body = response.data;
    throw error;
  }
  if (typeof response.data === 'string') {
    try { return JSON.parse(response.data); } catch { return response.data; }
  }
  return response.data;
}

/**
 * Hard timeout around any promise. A blocked mobile network can leave a
 * request pending forever, which used to freeze the catalogue on its
 * skeleton screen; this guarantees every call settles.
 */
export function withDeadline(promise, ms = 9000, message = 'Источник не ответил вовремя') {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error(message), { code: 'TIMEOUT' })), ms);
    Promise.resolve(promise).then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); },
    );
  });
}

/** Try several base hosts in order; the first that answers wins. */
export async function firstWorking(bases, run, { onError } = {}) {
  let lastError = null;
  for (const base of bases) {
    try { return await run(base); }
    catch (error) { lastError = error; onError?.(base, error); }
  }
  throw lastError || new Error('Нет доступных хостов');
}
