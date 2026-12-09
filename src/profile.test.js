import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeNickname, profileInitials, avatarKind, checkImageFile, safeBackgroundUrl,
  backgroundStyle, accentById, watchStats, formatMinutes, achievements, dailyPick,
  MAX_NICKNAME,
} from './profile.js';

test('nickname is trimmed, single-line and bounded', () => {
  assert.equal(sanitizeNickname('  Гоша   Кот  '), 'Гоша Кот');
  assert.equal(sanitizeNickname('строка\nс переносом'), 'строка с переносом');
  assert.equal(sanitizeNickname('x'.repeat(80)).length, MAX_NICKNAME);
  assert.equal(sanitizeNickname(undefined), '');
});

test('initials fall back to AS, never to an empty circle', () => {
  assert.equal(profileInitials(''), 'AS');
  assert.equal(profileInitials('Nagi'), 'N');
  assert.equal(profileInitials('гоша кот'), 'ГК');
});

test('animated avatars stay animated', () => {
  assert.equal(avatarKind(''), 'initials');
  assert.equal(avatarKind('data:image/gif;base64,R0lGOD'), 'animated');
  assert.equal(avatarKind('data:image/webp;base64,UklGR'), 'animated');
  assert.equal(avatarKind('data:image/png;base64,iVBOR'), 'image');
  // A remote URL is not an avatar the profile owns.
  assert.equal(avatarKind('https://x/y.gif'), 'initials');
});

test('image files are refused with a readable reason', () => {
  assert.equal(checkImageFile({ type: 'application/pdf', size: 10 }).ok, false);
  assert.match(checkImageFile({ type: 'text/plain', size: 10 }).reason, /не картинка/i);
  assert.match(checkImageFile({ type: 'image/png', size: 0 }).reason, /пустой/i);
  assert.match(checkImageFile({ type: 'image/png', size: 5 * 1024 * 1024 }).reason, /МБ/);
  assert.equal(checkImageFile({ type: 'image/gif', size: 1024 }).ok, true);
  // The background may be larger than an avatar.
  assert.equal(checkImageFile({ type: 'image/jpeg', size: 2 * 1024 * 1024 }, { kind: 'background' }).ok, true);
});

test('only https/data backgrounds reach the CSS', () => {
  assert.equal(safeBackgroundUrl('javascript:alert(1)'), '');
  assert.equal(safeBackgroundUrl('http://x/y.jpg'), '');
  assert.equal(safeBackgroundUrl('https://x/y.jpg'), 'https://x/y.jpg');
  assert.match(backgroundStyle('https://x/y.jpg'), /url\("https:\/\/x\/y\.jpg"\)/);
  assert.match(backgroundStyle('https://x/y.jpg', { dim: 30 }), /rgba\(5,7,12,0\.30\)/);
  assert.equal(backgroundStyle(''), '');
  assert.equal(backgroundStyle('javascript:alert(1)'), '');
  // Quotes inside a data URL must not break out of the CSS url().
  const style = backgroundStyle('data:image/svg+xml,<svg onload="x">');
  assert.ok(!style.includes('"x"'), style);
});

test('accent palette always resolves', () => {
  assert.equal(accentById('violet').color, '#7c3aed');
  assert.equal(accentById('nope').id, 'blue');
  assert.equal(accentById(undefined).id, 'blue');
});

test('watch statistics count real values only', () => {
  const stats = watchStats([{ id: 'a', episode: 3, lastPosition: 600 }, { id: 'b', episode: '7', lastPosition: 300 }, null], [{}, {}]);
  assert.deepEqual(stats, { titles: 2, episodes: 10, minutes: 15, saved: 2 });
  assert.deepEqual(watchStats(undefined, undefined), { titles: 0, episodes: 0, minutes: 0, saved: 0 });
});

test('minutes are formatted the way a person says them', () => {
  assert.equal(formatMinutes(0), '—');
  assert.equal(formatMinutes(45), '45 мин');
  assert.equal(formatMinutes(120), '2 ч');
  assert.equal(formatMinutes(160), '2 ч 40 мин');
});

test('achievements unlock from real activity', () => {
  const locked = achievements({});
  assert.equal(locked.every(item => item.unlocked === false), true);
  const unlocked = achievements({ titles: 1, episodes: 50, saved: 5, minutes: 10 }, { nickname: 'Гоша', avatar: 'data:image/gif;base64,x', background: 'https://x/y.jpg' });
  assert.equal(unlocked.every(item => item.unlocked), true);
});

test('dailyPick is stable within a day and needs items', () => {
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const day = new Date(2026, 11, 8, 10);
  const sameDay = new Date(2026, 11, 8, 23);
  assert.equal(dailyPick(items, day).id, dailyPick(items, sameDay).id);
  assert.equal(dailyPick([], day), null);
  assert.ok(items.some(item => item.id === dailyPick(items, day).id));
});
