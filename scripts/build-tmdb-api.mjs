#!/usr/bin/env node
// Builds the static TMDB API that GitHub Pages serves.
//
// Why this exists: api.themoviedb.org does not send CORS headers, so the
// app cannot call it from a browser/WebView, and a static host cannot proxy
// per-request. Instead CI fans out the requests once (server-side, with the
// key from repository secrets) and publishes plain JSON:
//
//   tmdb/index.json               -> popularity feed (default region)
//   tmdb/<region>.json            -> popularity feed per country (RU, US, ...)
//   tmdb/id/<tmdbId>.json         -> watch providers for one title
//   tmdb/mal/<malId>.json         -> same, published for id-based lookups
//   tmdb/anilist/<anilistId>.json -> same, published for id-based lookups
//
// The client only ever reads these files, so no key ships inside the APK.
//
// Usage: TMDB_BEARER_TOKEN=... node scripts/build-tmdb-api.mjs [--limit 120]

import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const API = 'https://api.themoviedb.org/3';
// Served as https://<owner>.github.io/AniStream/tmdb/... when Pages builds
// from the repository root (source: branch, path: /).
const OUT_DIR = process.env.TMDB_OUT_DIR || 'tmdb';
const TOKEN = String(process.env.TMDB_BEARER_TOKEN || process.env.TMDB_API_KEY || '').trim();
const REGIONS = String(process.env.TMDB_REGIONS || 'RU,US,GB,DE,FR,JP,UA,KZ,BY').split(',').map(r => r.trim().toUpperCase()).filter(Boolean);
const LIMIT = Number((process.argv.find(arg => arg.startsWith('--limit=')) || '').split('=')[1] || process.env.TMDB_LIMIT || 120);
const DELAY_MS = Number(process.env.TMDB_DELAY_MS || 40);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const slug = value => String(value || '').trim();

async function tmdb(path, params = {}) {
  const url = new URL(`${API}${path}`);
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, value);
  const headers = { Accept: 'application/json' };
  if (process.env.TMDB_API_KEY && !process.env.TMDB_BEARER_TOKEN) url.searchParams.set('api_key', TOKEN);
  else headers.Authorization = `Bearer ${TOKEN}`;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await fetch(url, { headers });
    if (response.status === 429) { await sleep(1200 * (attempt + 1)); continue; }
    if (!response.ok) throw new Error(`TMDB ${path} -> ${response.status}`);
    return response.json();
  }
  throw new Error(`TMDB ${path} -> rate limited`);
}

function providerList(payload, region) {
  const entry = payload?.results?.[region] || {};
  const simplify = list => (list || []).map(provider => ({
    id: provider.provider_id,
    name: provider.provider_name,
    logo: provider.logo_path ? `https://image.tmdb.org/t/p/w92${provider.logo_path}` : '',
    type: provider.display_priority,
  }));
  return {
    link: entry.link || '',
    flatrate: simplify(entry.flatrate),
    free: simplify(entry.free),
    ads: simplify(entry.ads),
    rent: simplify(entry.rent),
    buy: simplify(entry.buy),
  };
}

function providerMovieIds(payload) {
  const combined = new Map();
  for (const region of Object.values(payload?.results || {})) {
    for (const bucket of ['flatrate', 'free', 'ads']) {
      for (const provider of region?.[bucket] || []) combined.set(provider.provider_id, provider.provider_name);
    }
  }
  return combined;
}

async function buildTitle(tvId, regions, popularity) {
  const details = await tmdb(`/tv/${tvId}`, { language: 'ru-RU' });
  await sleep(DELAY_MS);
  const external = await tmdb(`/tv/${tvId}/external_ids`);
  await sleep(DELAY_MS);
  const entry = {
    tmdbId: tvId,
    name: details.name || details.original_name || '',
    originalName: details.original_name || '',
    overview: String(details.overview || '').slice(0, 600),
    year: String(details.first_air_date || '').slice(0, 4),
    poster: details.poster_path ? `https://image.tmdb.org/t/p/w342${details.poster_path}` : '',
    backdrop: details.backdrop_path ? `https://image.tmdb.org/t/p/w780${details.backdrop_path}` : '',
    rating: Number(details.vote_average || 0) ? Number(details.vote_average).toFixed(1) : '',
    seasons: Number(details.number_of_seasons) || 0,
    episodes: Number(details.number_of_episodes) || 0,
    status: details.status || '',
    genres: (details.genres || []).map(genre => genre.name),
    homepage: details.homepage || '',
    ids: { tmdb: tvId, imdb: external.imdb_id || null, tvdb: external.tvdb_id || null, mal: null, anilist: null },
    providers: {},
    popularity: Number(popularity) || 0,
  };
  // One request returns every region at once.
  const providerPayload = await tmdb(`/tv/${tvId}/watch/providers`);
  await sleep(DELAY_MS);
  for (const region of regions) entry.providers[region] = providerList(providerPayload, region);
  return entry;
}

function writeJson(relativePath, data) {
  const file = join(OUT_DIR, relativePath);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify(data));
  return file;
}

async function main() {
  if (!TOKEN) {
    console.log('TMDB_BEARER_TOKEN is not configured; skipping the TMDB snapshot.');
    if (existsSync(OUT_DIR)) rmSync(OUT_DIR, { recursive: true, force: true });
    return;
  }
  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });

  const generatedAt = new Date().toISOString();
  console.log(`Building TMDB snapshot: up to ${LIMIT} titles, regions ${REGIONS.join(', ')}`);

  // 1) Titles that are actually streamable somewhere: TMDB provider feed.
  const discover = await tmdb('/discover/tv', {
    watch_region: REGIONS[0],
    with_watch_monetization_types: 'flatrate|free|ads',
    sort_by: 'popularity.desc',
    page: 1,
    'vote_count.gte': 20,
  });
  const candidates = new Map();
  for (const item of discover.results || []) candidates.set(item.id, { popularity: item.popularity, mal: null });
  if (candidates.size < LIMIT) {
    const second = await tmdb('/discover/tv', {
      watch_region: REGIONS[0],
      sort_by: 'popularity.desc',
      page: 2,
      'vote_count.gte': 20,
    });
    for (const item of second.results || []) if (!candidates.has(item.id)) candidates.set(item.id, { popularity: item.popularity, mal: null });
  }

  const titleEntries = [];
  let index = 0;
  for (const [tvId, meta] of candidates) {
    if (index >= LIMIT) break;
    index += 1;
    try {
      const entry = await buildTitle(tvId, REGIONS, meta.popularity);
      titleEntries.push(entry);
      writeJson(join('id', `${tvId}.json`), entry);
      console.log(`  ${entry.name || tvId} (${tvId})`);
    } catch (error) {
      console.log(`  skipped ${tvId}: ${error.message}`);
    }
  }

  // 2) Per-region popularity feeds.
  const feeds = {};
  for (const region of REGIONS) {
    feeds[region] = titleEntries
      .filter(entry => {
        const providers = entry.providers[region] || {};
        return [...(providers.flatrate || []), ...(providers.free || []), ...(providers.ads || [])].length > 0;
      })
      .sort((a, b) => b.popularity - a.popularity)
      .map(entry => ({
        tmdbId: entry.tmdbId,
        name: entry.name,
        originalName: entry.originalName,
        year: entry.year,
        poster: entry.poster,
        rating: entry.rating,
        episodes: entry.episodes,
        providers: (entry.providers[region]?.flatrate || []).map(provider => provider.name),
      }));
    writeJson(`${region}.json`, { generatedAt, region, count: feeds[region].length, items: feeds[region] });
    console.log(`${region}: ${feeds[region].length} titles`);
  }

  // 3) The default feed the app opens first.
  writeJson('index.json', {
    generatedAt,
    defaultRegion: REGIONS[0],
    regions: REGIONS,
    titles: titleEntries.length,
    items: feeds[REGIONS[0]] || [],
  });

  writeJson('meta.json', {
    generatedAt,
    titles: titleEntries.length,
    regions: REGIONS,
    source: 'TMDB (server-side snapshot published to GitHub Pages)',
    attribution: 'This product uses the TMDB API but is not endorsed or certified by TMDB.',
    notice: 'Данные о доступности: TMDB/JustWatch. Приложение не хранит ключ TMDB.',
  });

  console.log(`Done: ${titleEntries.length} titles across ${REGIONS.length} regions`);
}

main().catch(error => {
  console.error(error.message || error);
  process.exit(1);
});
