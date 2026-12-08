// Bundled catalogue snapshot.
//
// Russian mobile networks routinely cut AniList, Jikan and Kitsu, and a
// blocked TLS handshake can hang instead of failing. The app must never show
// an empty screen because of that, so a small curated shelf ships inside the
// bundle. Every entry carries Russian titles, which is what AniLibria search
// needs to locate a playable HLS source on the user's device.

/** @typedef {{malId:number,ru:string,en:string,year:number,episodes:number,genres:string[],rating:number,type:string}} Seed */

/** @type {Seed[]} */
export const OFFLINE_SEEDS = [
  { malId: 52991, ru: 'Провожающая в последний путь Фрирен', en: "Frieren: Beyond Journey's End", year: 2023, episodes: 28, genres: ['Приключения', 'Фэнтези', 'Драма'], rating: 9.3, type: 'Аниме' },
  { malId: 16498, ru: 'Атака титанов', en: 'Attack on Titan', year: 2013, episodes: 25, genres: ['Экшен', 'Драма', 'Фэнтези'], rating: 8.5, type: 'Аниме' },
  { malId: 44511, ru: 'Человек-бензопила', en: 'Chainsaw Man', year: 2022, episodes: 12, genres: ['Экшен', 'Ужасы', 'Комедия'], rating: 8.5, type: 'Аниме' },
  { malId: 40748, ru: 'Магическая битва', en: 'Jujutsu Kaisen', year: 2020, episodes: 24, genres: ['Экшен', 'Сверхъестественное'], rating: 8.6, type: 'Аниме' },
  { malId: 38000, ru: 'Клинок, рассекающий демонов', en: 'Demon Slayer: Kimetsu no Yaiba', year: 2019, episodes: 26, genres: ['Экшен', 'Фэнтези'], rating: 8.4, type: 'Аниме' },
  { malId: 5114, ru: 'Стальной алхимик: Братство', en: 'Fullmetal Alchemist: Brotherhood', year: 2009, episodes: 64, genres: ['Приключения', 'Драма', 'Фэнтези'], rating: 9.1, type: 'Аниме' },
  { malId: 9253, ru: 'Врата Штейна', en: 'Steins;Gate', year: 2011, episodes: 24, genres: ['Драма', 'Фантастика', 'Триллер'], rating: 9.0, type: 'Аниме' },
  { malId: 50265, ru: 'Семья шпиона', en: 'Spy x Family', year: 2022, episodes: 25, genres: ['Комедия', 'Экшен'], rating: 8.5, type: 'Аниме' },
  { malId: 52034, ru: 'Дети на сцене', en: 'Oshi no Ko', year: 2023, episodes: 11, genres: ['Драма', 'Музыка'], rating: 8.6, type: 'Аниме' },
  { malId: 37521, ru: 'Сага о Винланде', en: 'Vinland Saga', year: 2019, episodes: 24, genres: ['Экшен', 'Драма', 'Историческое'], rating: 8.7, type: 'Аниме' },
  { malId: 31240, ru: 'Re:Zero — Жизнь в ином мире с нуля', en: 'Re:ZERO -Starting Life in Another World-', year: 2016, episodes: 25, genres: ['Драма', 'Фэнтези', 'Триллер'], rating: 8.2, type: 'Аниме' },
  { malId: 21087, ru: 'Ванпанчмен', en: 'One Punch Man', year: 2015, episodes: 12, genres: ['Экшен', 'Комедия'], rating: 8.5, type: 'Аниме' },
  { malId: 31964, ru: 'Моя геройская академия', en: 'My Hero Academia', year: 2016, episodes: 13, genres: ['Экшен', 'Приключения'], rating: 8.0, type: 'Аниме' },
  { malId: 37999, ru: 'Госпожа Кагуя: В любви как на войне', en: 'Kaguya-sama: Love is War', year: 2019, episodes: 12, genres: ['Комедия', 'Романтика'], rating: 8.6, type: 'Аниме' },
  { malId: 11061, ru: 'Охотник х Охотник (2011)', en: 'Hunter x Hunter (2011)', year: 2011, episodes: 148, genres: ['Экшен', 'Приключения', 'Фэнтези'], rating: 9.0, type: 'Аниме' },
  { malId: 21507, ru: 'Моб Психо 100', en: 'Mob Psycho 100', year: 2016, episodes: 12, genres: ['Экшен', 'Комедия'], rating: 8.5, type: 'Аниме' },
  { malId: 1535, ru: 'Тетрадь смерти', en: 'Death Note', year: 2006, episodes: 37, genres: ['Триллер', 'Детектив', 'Сверхъестественное'], rating: 8.6, type: 'Аниме' },
  { malId: 21, ru: 'Ван-Пис', en: 'One Piece', year: 1999, episodes: 1100, genres: ['Экшен', 'Приключения', 'Комедия'], rating: 8.7, type: 'Аниме' },
  { malId: 20, ru: 'Наруто', en: 'Naruto', year: 2002, episodes: 220, genres: ['Экшен', 'Приключения'], rating: 7.9, type: 'Аниме' },
  { malId: 11757, ru: 'Мастера меча онлайн', en: 'Sword Art Online', year: 2012, episodes: 25, genres: ['Экшен', 'Приключения', 'Фэнтези'], rating: 7.2, type: 'Аниме' },
  { malId: 22319, ru: 'Токийский гуль', en: 'Tokyo Ghoul', year: 2014, episodes: 12, genres: ['Экшен', 'Ужасы', 'Драма'], rating: 7.8, type: 'Аниме' },
  { malId: 1735, ru: 'Наруто: Ураганные хроники', en: 'Naruto: Shippuuden', year: 2007, episodes: 500, genres: ['Экшен', 'Приключения'], rating: 8.2, type: 'Аниме' },
  { malId: 269, ru: 'Блич', en: 'Bleach', year: 2004, episodes: 366, genres: ['Экшен', 'Сверхъестественное'], rating: 7.9, type: 'Аниме' },
  { malId: 30, ru: 'Евангелион', en: 'Neon Genesis Evangelion', year: 1995, episodes: 26, genres: ['Драма', 'Фантастика', 'Меха'], rating: 8.3, type: 'Аниме' },
  { malId: 6547, ru: 'Ангельские ритмы!', en: 'Angel Beats!', year: 2010, episodes: 13, genres: ['Драма', 'Комедия'], rating: 8.0, type: 'Аниме' },
  { malId: 35849, ru: 'Дарлинг во Франксе', en: 'Darling in the FranXX', year: 2018, episodes: 24, genres: ['Драма', 'Фантастика', 'Меха'], rating: 7.3, type: 'Аниме' },
  { malId: 34599, ru: 'Ванпанчмен (2 сезон)', en: 'One Punch Man 2nd Season', year: 2019, episodes: 12, genres: ['Экшен', 'Комедия'], rating: 7.5, type: 'Аниме' },
  { malId: 4081, ru: 'Навсикая из Долины ветров', en: 'Nausicaä of the Valley of the Wind', year: 1984, episodes: 1, genres: ['Приключения', 'Фэнтези'], rating: 8.3, type: 'Аниме' },
];

/** Build a catalogue card from a bundled seed (no network involved). */
export function shelfItem(seed) {
  const ru = seed.ru;
  return {
    id: `shelf-${seed.malId}`,
    anilibriaId: null,
    anilistId: null,
    malId: seed.malId,
    kitsuId: null,
    title: ru,
    alt: seed.en,
    russianTitle: ru,
    type: seed.type,
    mediaType: 'ANIME',
    format: 'TV',
    year: String(seed.year),
    rating: Number(seed.rating).toFixed(1),
    episodes: `${seed.episodes} серий`,
    totalEpisodes: seed.episodes,
    genres: [...seed.genres],
    label: 'АНИМЕ · ПОДБОРКА',
    cover: '',
    banner: '',
    description: `${seed.en}. Карточка из встроенной подборки AniStream: каталоги сейчас недоступны, но тайтл открывается, и приложение попробует найти серии с озвучкой во встроенном плеере.`,
    url: `https://myanimelist.net/anime/${seed.malId}`,
    source: 'AniStream',
    sources: ['AniStream'],
    isAdult: false,
    trailer: null,
    relations: [],
    popularity: Math.round(seed.rating * 1000) + seed.episodes,
    titleKey: ru.toLowerCase(),
    playable: false,
    episodeList: [],
    voice: [],
    shelf: true,
  };
}

/** @returns {object[]} the bundled shelf as catalogue cards */
export function offlineShelf() {
  return OFFLINE_SEEDS.map(shelfItem);
}

/** Best-effort match of a live title to a bundled seed (for artwork/ids). */
export function findSeed(title = '') {
  const needle = String(title).trim().toLowerCase();
  if (!needle) return null;
  return OFFLINE_SEEDS.find(seed =>
    seed.ru.toLowerCase() === needle
    || seed.en.toLowerCase() === needle
    || seed.ru.toLowerCase().includes(needle)
    || seed.en.toLowerCase().includes(needle)) || null;
}
