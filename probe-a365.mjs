const note = (t, b) => console.log(`::notice title=${encodeURIComponent(t)}::${String(b).replace(/[\r\n]+/g, ' ').slice(0, 600)}`);
const UA = 'AniStream/0.1 (+https://github.com/AlfaGideon/AniStream)';
const mirrors = ['https://smotret-anime.app/api', 'https://anime365.ru/api', 'https://smotret-anime.online/api'];
for (const base of mirrors) {
  try {
    const r = await fetch(`${base}/series?query=фрирен&limit=1&fields[]=id&fields[]=title&fields[]=posterUrl`, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
    note(`series ${base}`, `${r.status} ${(await r.text()).slice(0, 200)}`);
  } catch (e) { note(`series ERR ${base}`, String(e?.cause?.code || e)); }
}
// full chain on the first mirror that answers
const base = mirrors[0];
const get = async (path) => {
  const r = await fetch(base + path, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const series = await get('/series?query=' + encodeURIComponent('Провожающая в последний путь Фрирен') + '&limit=1&fields[]=id&fields[]=title&fields[]=posterUrl&fields[]=numberOfEpisodes');
note('series body', JSON.stringify(series.json).slice(0, 300));
const id = series.json?.[0]?.id;
if (id) {
  const eps = await get(`/episodes?seriesId=${id}&limit=2&fields[]=id&fields[]=episodeInt&fields[]=episodeTitle`);
  note('episodes', `${eps.status} ${JSON.stringify(eps.json).slice(0, 300)}`);
  const epId = eps.json?.[0]?.id;
  if (epId) {
    const tr = await get(`/translations?episodeId=${epId}&limit=3&fields[]=id&fields[]=type&fields[]=embedUrl&fields[]=title`);
    note('translations', `${tr.status} ${JSON.stringify(tr.json).slice(0, 600)}`);
    const embed = tr.json?.[0]?.embedUrl;
    if (embed) {
      const page = await fetch(embed, { headers: { 'User-Agent': UA } });
      const html = await page.text();
      note('embed page', `${page.status} len=${html.length}`);
      const urls = [...html.matchAll(/https?:\\?\/\\?\/[^"'\\s]+?\\.(?:m3u8|mp4)[^"'\\s]*/g)].map(m => m[0].replace(/\\\//g, '/')).slice(0, 3);
      note('stream urls', urls.join(' | ') || 'none in HTML');
    }
  }
}
