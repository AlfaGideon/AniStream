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
