// Which playback path to use for a stream.
//
// Android WebView reports `canPlayType('application/vnd.apple.mpegurl')` as
// "maybe" on several devices (Samsung in particular) but then fails to play the
// manifest: the user sees the native "broken video" icon and no error text.
// hls.js with Media Source Extensions is the reliable path on Android, so it
// goes first whenever MSE is available; the native player is only preferred
// where MSE is missing (iOS Safari) or when hls.js is not supported.

/**
 * @param {{isHls:boolean, mseSupported:boolean, nativeHls:(boolean|string)}} input
 * @returns {'hlsjs'|'native-hls'|'native'}
 */
export function choosePlaybackPath({ isHls, mseSupported, nativeHls }) {
  if (!isHls) return 'native';
  // Trust MSE over canPlayType: WebView lies about HLS support.
  if (mseSupported) return 'hlsjs';
  return 'native-hls';
}

/**
 * The manifest URL that must be requested instead of a segment URL.
 *
 * hls.js accepts either, but a playlist host often refuses a bare WebView
 * request while the segments behind a playlist work: normalising to the
 * manifest removes that ambiguity.
 */
export function manifestUrl(url) {
  const value = String(url || '').trim();
  const match = value.match(/^(.*\/media\/ts\/[^/]+\/[^/]+\/)[^/?#]+\.ts(?:[?#].*)?$/i);
  if (match) return `${match[1]}index.m3u8`;
  const qualityFolder = value.match(/^(.*\/media\/ts\/[^/]+\/[^/]+\/)[^/?#]+\.m3u8(?:[?#].*)?$/i);
  if (qualityFolder) return `${qualityFolder[1]}index.m3u8`;
  return value;
}

/**
 * hls.js configuration for a WebView whose fetch/XHR is patched by
 * CapacitorHttp.
 *
 * CapacitorHttp replaces `window.fetch` and `XMLHttpRequest` with a bridge to
 * native networking. hls.js loads playlists and segments as text/bytes, and a
 * response that comes back as a base64 string (or one that never resolves
 * because the bridge expects JSON) leaves the player stuck on "Загружаем
 * серию…" forever. `xhrSetup` is a no-op shell here, but the explicitly
 * conservative loader settings — no worker, no parallel fragment loading and a
 * short retry ladder — keep every request on one code path that is easy to
 * watch, and `loadTimeout` turns a silent stall into a fatal error.
 */
export function hlsConfig({ native = false, maxBufferLength = 30 } = {}) {
  return {
    maxBufferLength,
    enableWorker: false,
    lowLatencyMode: false,
    startLevel: -1,
    fragLoadingMaxRetry: 3,
    manifestLoadingMaxRetry: 3,
    levelLoadingMaxRetry: 3,
    fragLoadingMaxRetryTimeout: 8000,
    manifestLoadingMaxRetryTimeout: 8000,
    levelLoadingMaxRetryTimeout: 8000,
    loadPolicy: undefined,
    captureError: undefined,
    ...(native ? {} : {}),
  };
}

/** Human message for a MediaError, so a failure is never just an icon. */
export function mediaErrorMessage(code) {
  switch (Number(code)) {
    case 1: return 'Воспроизведение прервано.';
    case 2: return 'Ошибка сети при загрузке потока — проверьте подключение.';
    case 3: return 'Поток повреждён или формат не поддерживается устройством.';
    case 4: return 'Устройство не поддерживает этот поток (HLS/кодек).';
    default: return 'Поток не открылся.';
  }
}

/** True when the device can play HLS through Media Source Extensions. */
export function mseSupported(scope = globalThis) {
  try {
    const source = scope.MediaSource || scope.ManagedMediaSource;
    if (!source || typeof source.isTypeSupported !== 'function') return false;
    // hls.js feeds fMP4 built from the TS segments; that is what MSE must take.
    return source.isTypeSupported('video/mp4; codecs="avc1.42E01E,mp4a.40.2"');
  } catch {
    return false;
  }
}
