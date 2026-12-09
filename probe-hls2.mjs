// Does hls.js — the engine the app actually uses — load an AniLibria stream?
const latest = await (await fetch('https://anilibria.top/api/v1/anime/releases/latest?limit=6')).json();
const items = Array.isArray(latest) ? latest : (latest.data || []);
let pick = null, ep = null;
for (const release of items) {
  const full = await (await fetch(`https://anilibria.top/api/v1/anime/releases/${release.id}`)).json();
  const episodes = full.episodes || [];
  const withHls = episodes.find(e => e.hls_1080 || e.hls_720 || e.hls_480);
  if (withHls) { pick = full; ep = withHls; break; }
}
console.log(`::notice title=release::${pick ? pick.id + ' ' + (pick.name?.main || '') : 'НЕТ РЕЛИЗА С HLS'}`);
if (!pick) process.exit(0);
console.log(`::notice title=episode::${JSON.stringify({ id: ep.id, ordinal: ep.ordinal, hls_1080: !!ep.hls_1080, hls_720: !!ep.hls_720, hls_480: !!ep.hls_480 })}`);
const url = ep.hls_1080 || ep.hls_720 || ep.hls_480;
console.log(`::notice title=url::${url.slice(0, 200)}`);
const res = await fetch(url, { headers: { Accept: '*/*' } });
const text = await res.text();
console.log(`::notice title=manifest::${res.status} ${res.headers.get('content-type')} ${res.headers.get('access-control-allow-origin')} bytes=${text.length}`);
const head = text.split('\n').filter(l => l.startsWith('#EXT')).slice(0, 6).join(' | ');
console.log(`::notice title=tags::${head.slice(0, 220)}`);
const first = text.split('\n').find(l => l && !l.startsWith('#'));
if (first) {
  const seg = new URL(first, url).href;
  const r2 = await fetch(seg, { headers: { Accept: '*/*', Range: 'bytes=0-1023' } });
  console.log(`::notice title=segment::${r2.status} ${r2.headers.get('content-type')} len=${(await r2.arrayBuffer()).byteLength}`);
}
// search shape used by the app when a card has no release id
const s = await fetch(`https://anilibria.top/api/v1/app/search/releases?query=${encodeURIComponent('Фрирен')}`);
const sj = await s.json();
const list = Array.isArray(sj) ? sj : (sj.data || []);
console.log(`::notice title=search::${s.status} n=${list.length} first=${list[0]?.name?.main || list[0]?.id}`);
