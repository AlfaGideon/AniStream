// Binary bodies of HTTP responses, shared by the image loader.
//
// CapacitorHttp returns `responseType: 'blob' | 'arraybuffer'` payloads as a
// base64 string (both natively and in its web fallback), while a browser test
// or a plain fetch hands over a real Blob. Decoding that difference is pure
// logic, so it lives here and is covered by unit tests.

/** @returns {Blob} */
export function toBytes(data) {
  if (data instanceof Blob) return data;
  if (data instanceof ArrayBuffer) return new Blob([data]);
  if (ArrayBuffer.isView(data)) return new Blob([data.buffer]);
  if (typeof data !== 'string' || !data) throw new Error('Пустой ответ страницы');
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes]);
}

/** Content type from a file extension; manga hosts serve jpg/png/webp. */
export function guessMime(url) {
  const ext = String(url).split('?')[0].split('.').pop()?.toLowerCase();
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'avif') return 'image/avif';
  return 'image/jpeg';
}

/** JPEG magic bytes, so a downloaded page can be checked before display. */
export function looksLikeImage(blob) {
  if (!blob || !blob.size) return false;
  const type = blob.type || '';
  if (type.startsWith('image/')) return true;
  return blob.size > 64;
}
