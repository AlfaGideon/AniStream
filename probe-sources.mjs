const targets = [
  ['aniliberty-mirror', 'https://api.aniliberty.top/api/v1/anime/releases/latest?limit=1'],
  ['anixart', 'https://api.anixart.tv/release/random'],
  ['anixart-search', 'https://api.anixart.tv/search/releases/1?query=%D1%84%D1%80%D0%B8%D1%80%D0%B5%D0%BD'],
  ['yummyanime', 'https://yummy-anime.ru/api/catalog?keyword=%D1%84%D1%80%D0%B8%D1%80%D0%B5%D0%BD'],
  ['animevost', 'https://api.animevost.org/v1/last/1'],
  ['sovetromantica', 'https://api.sovetromantica.com/anime/?page_size=1'],
  ['anilibria-mirror2', 'https://anilibria.top/api/v1/anime/releases/9542'],
];
for (const [name, url] of targets) {
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'AniStream/1.0' } });
    const text = await res.text();
    console.log(`::notice title=${name}::${res.status} ${(text || '').slice(0, 220).replace(/\s+/g, ' ')}`);
  } catch (error) {
    console.log(`::notice title=${name} ERR::${String(error.message).slice(0, 160)}`);
  }
}
