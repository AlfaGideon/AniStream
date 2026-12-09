import test from 'node:test';
import assert from 'node:assert/strict';
import { toBytes, guessMime } from './image-bytes.js';

test('decodes the base64 body CapacitorHttp returns for images', async () => {
  // A one-pixel PNG, base64 — exactly the shape Capacitor hands back.
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const blob = toBytes(png);
  assert.equal(blob.size, 70);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  assert.equal(bytes[0], 0x89);
  assert.equal(String.fromCharCode(bytes[1], bytes[2], bytes[3]), 'PNG');
});

test('passes a real Blob through untouched', () => {
  const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
  assert.equal(toBytes(blob), blob);
});

test('rejects an empty body so the reader can fall back to a mirror', () => {
  assert.throws(() => toBytes(''), /Пустой ответ/);
  assert.throws(() => toBytes(null), /Пустой ответ/);
});

test('guesses the content type from the file name', () => {
  assert.equal(guessMime('https://x/data/h/1.png'), 'image/png');
  assert.equal(guessMime('https://x/data/h/1.webp'), 'image/webp');
  assert.equal(guessMime('https://x/data/h/1.jpg'), 'image/jpeg');
  assert.equal(guessMime('https://x/data/h/1'), 'image/jpeg');
  assert.equal(guessMime('https://x/data/h/1.a.png?token=1'), 'image/png');
});
