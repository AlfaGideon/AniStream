// Guard rails for the routing rules that are easy to break by accident:
// a manga card must open the reader, an anime card must open the player, and
// the catalogue grid must only show cards that can actually be opened.
import test from 'node:test';
import assert from 'node:assert/strict';

const source = await import('node:fs').then(fs => fs.readFileSync(new URL('./main.js', import.meta.url), 'utf8'));

test('manga cards are routed to the reader, not to the video player', () => {
  assert.match(source, /if\(item\.mediaType==='MANGA'\)\{/);
  assert.match(source, /state\.reader=\{itemId:item\.id,chapters:item\.chapters\|\|\[\]/);
  assert.match(source, /openMangaChapter\(item,findChapterIndex\(item\)\)/);
});

test('the player modal never renders a <video> stage for a manga card', () => {
  assert.match(source, /const isMangaCard=t\.mediaType==='MANGA'/);
  assert.match(source, /\$\{isMangaCard\?'':`<div class="owned-player">/);
});

test('the grid hides only cards that are proven unopenable', () => {
  assert.match(source, /state\.settings\.playableOnly !== false/);
  // A card whose episodes are not resolved yet must stay visible: hiding it
  // emptied the whole catalogue (bundled shelf included).
  assert.match(source, /return item\.unplayable !== true;/);
  assert.match(source, /if \(item\.mediaType === 'MANGA'\) return item\.readable !== false && item\.unplayable !== true;/);
  assert.doesNotMatch(source, /return item\.playable \|\| \(item\.episodeList/);
});

test('playability is confirmed in the background, never guessed', () => {
  assert.match(source, /async function verifyPlayability\(items\)/);
  assert.match(source, /item\.unplayable=true/);
  assert.match(source, /target\.episodeList=full\.episodeList;target\.playable=true/);
});

test('the manga page uses its own source instead of metadata-only catalogues', () => {
  assert.match(source, /const wantsManga=\(\)=>state\.page==='manga'/);
  assert.match(source, /if\(wantsManga\(\)\)\{await loadMangaResults/);
  assert.match(source, /state\.sources=\['MangaDex'\]/);
});

test('settings expose every tab and switch', () => {
  for (const tab of ['general', 'playback', 'notifications', 'privacy']) {
    assert.ok(source.includes(`['${tab}'`), `settings tab ${tab} is missing`);
  }
  assert.match(source, /data-settings-tab/);
  for (const toggle of ['playableOnly', 'floatingPlayer', 'rememberPosition', 'readerRtl', 'autoplay', 'blur', 'notifications']) {
    assert.ok(source.includes(`toggle('${toggle}'`), `settings toggle ${toggle} is missing`);
  }
});

test('the floating player outlives the modal and is stopped explicitly', () => {
  assert.match(source, /async function enterFloatingPlayer\(\)/);
  assert.match(source, /document\.pictureInPictureEnabled/);
  assert.match(source, /state\.modal=null;if\(!state\.player\.floating\)stopPlayback\(\);render\(\);/);
  assert.match(source, /data-float-close/);
});

test('the catalogue paints from the local cache before any request', () => {
  assert.match(source, /const cache=readCatalogCache\(localStorage\)/);
  assert.match(source, /state\.items=cache\.items/);
  assert.match(source, /writeCatalogCache\(state\.items,localStorage\)/);
});
