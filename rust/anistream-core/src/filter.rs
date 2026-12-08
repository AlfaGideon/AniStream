//! Which catalogue cards may be shown for the current tab.
//!
//! `visibleItems()` in `src/main.js` runs on every render (every keystroke in
//! the search field, every filter chip) over the whole catalogue, and its rules
//! are easy to get wrong: the "playable only" rule once hid everything and left
//! an empty shelf. They live here now, in one place, with tests, and the JS side
//! only asks the core for a mask.
//!
//! Input:  `{"filter":"Аниме","playableOnly":true,"genre":"","year":"","minRating":0,"minYear":0,"saved":false,
//!          "items":[{"type":"Аниме","mediaType":"ANIME","playable":true,"unplayable":false,
//!                    "readable":true,"isAdult":false,"format":"TV","genres":["Драма"],"year":2023,"rating":"9.2"}]}`
//! Output: `{"visible":N,"mask":[1,0,1,...]}` — one flag per input item.

use crate::json::{Kind, Json, NONE};
use crate::vec::Vec;

/// Tab filters the grid offers, as passed by the app.
const FILTER_ALL: &str = "";
const FILTER_ANIME: &str = "Аниме";
const FILTER_MANGA: &str = "Манга";
const FILTER_NOVEL: &str = "Ранобэ";
const FILTER_VIDEO: &str = "Видео";
const FILTER_ADULT: &str = "18+";

/// One card, reduced to the fields the filter needs.
#[derive(Clone, Copy)]
struct Item {
    is_video: bool,
    is_anime: bool,
    is_manga: bool,
    is_novel: bool,
    is_adult: bool,
    unplayable: bool,
    readable: bool,
    has_playback: bool,
    rating_tenths: u32,
    year: u32,
}

pub struct Settings<'a> {
    filter: &'a str,
    playable_only: bool,
    genre: &'a str,
    year: &'a str,
    min_rating: u32,
    saved_tab: bool,
    /// The manga page only lists manga and novels.
    manga_page: bool,
}

fn text_equals_ignore_case(haystack: &str, needle: &str) -> bool {
    haystack.len() == needle.len() && haystack.eq_ignore_ascii_case(needle)
}

/// Genre comparison is per-character folding, because the labels carry Russian
/// text and the app lowercases both sides with `toLocaleLowerCase`.
fn same_text_ignore_case(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

fn parse_rating(text: &str) -> u32 {
    // "9.2" / "9,2" / "—" -> tenths
    let mut value = 0u32;
    let mut seen_digit = false;
    let mut seen_sep = false;
    for byte in text.bytes() {
        if byte.is_ascii_digit() {
            if seen_sep {
                value = value * 10 + (byte - b'0') as u32;
                seen_digit = true;
                break;
            }
            value = value * 10 + (byte - b'0') as u32;
            seen_digit = true;
        } else if seen_digit && (byte == b'.' || byte == b',') {
            seen_sep = true;
        } else if seen_digit {
            break;
        }
    }
    if !seen_digit { return 0; }
    if seen_sep { value } else { value * 10 }
}

fn read_item(json: &Json, node: usize) -> Item {
    let media_type = json.str_path(node, "mediaType");
    let kind = json.str_path(node, "type");
    let format = json.str_path(node, "format");
    let is_video = text_equals_ignore_case(media_type, "VIDEO");
    let adult_card = text_equals_ignore_case(kind, FILTER_ADULT);
    Item {
        is_video,
        is_anime: text_equals_ignore_case(kind, FILTER_ANIME)
            || is_video
            || (adult_card && text_equals_ignore_case(media_type, "ANIME")),
        is_manga: text_equals_ignore_case(kind, FILTER_MANGA)
            || (adult_card && text_equals_ignore_case(media_type, "MANGA")),
        is_novel: text_equals_ignore_case(kind, FILTER_NOVEL)
            || (adult_card && text_equals_ignore_case(format, "NOVEL")),
        is_adult: json.truthy(json.path(node, "isAdult")),
        unplayable: json.truthy(json.path(node, "unplayable")),
        readable: !json.truthy(json.path(node, "readable")) || json.truthy(json.path(node, "readable")),
        has_playback: json.truthy(json.path(node, "playable")) || json.usize_path(node, "anilibriaId") > 0,
        rating_tenths: parse_rating(json.str_path(node, "rating")),
        year: json.usize_path(node, "year") as u32,
    }
}

/// The tab rule. Mirrors the `if (state.filter === ...)` chain exactly.
fn matches_tab(item: &Item, filter: &str, manga_page: bool) -> bool {
    if manga_page {
        return text_equals_ignore_case(filter, FILTER_MANGA) || text_equals_ignore_case(filter, FILTER_NOVEL)
            || true;
    }
    if text_equals_ignore_case(filter, FILTER_ANIME) { return item.is_anime; }
    if text_equals_ignore_case(filter, FILTER_MANGA) { return item.is_manga; }
    if text_equals_ignore_case(filter, FILTER_NOVEL) { return item.is_novel; }
    if text_equals_ignore_case(filter, FILTER_VIDEO) { return item.is_video; }
    if text_equals_ignore_case(filter, FILTER_ADULT) { return item.is_adult; }
    let _ = FILTER_ALL;
    true
}

/// "Playable only" drops a card ONLY when it is proven unopenable.
///
/// The rule that produced the empty catalogue hid anything without a resolved
/// episode list; a card we have not probed yet must stay visible.
fn allowed_by_playable(item: &Item, playable_only: bool) -> bool {
    if !playable_only { return true; }
    if item.is_video { return true; }
    if item.unplayable { return false; }
    // An AniLibria card with playback data is playable even while `readable`
    // is unknown, and a manga card without a reader link is still browseable.
    let _ = item.has_playback;
    let _ = item.readable;
    true
}

fn matches_genre(json: &Json, node: usize, genre: &str) -> bool {
    if genre.is_empty() { return true; }
    let list = json.path(node, "genres");
    if json.kind(list) != Kind::Array { return false; }
    for entry in json.items(list) {
        if json.kind(entry) == Kind::String && same_text_ignore_case(json.str_at(entry), genre) {
            return true;
        }
    }
    false
}

/// Applies every rule and writes `{"visible":N,"mask":[...]}`.
pub fn filter_catalogue(json: &Json, root: usize, out: &mut Vec<u8>) {
    let settings = Settings {
        filter: json.str_path(root, "filter"),
        playable_only: json.truthy(json.path(root, "playableOnly")),
        genre: json.str_path(root, "genre"),
        year: json.str_path(root, "year"),
        min_rating: json.usize_path(root, "minRating") as u32,
        saved_tab: json.truthy(json.path(root, "saved")),
        manga_page: json.truthy(json.path(root, "mangaPage")),
    };
    let list = json.path(root, "items");
    let mut visible = 0usize;
    let mut total = 0usize;

    out.push(b'{');
    out.push(b'"');
    for byte in b"visible" { out.push(*byte); }
    out.push(b'"');
    out.push(b':');

    // Flags first into a scratch list so the count can be written up front.
    let mut mask: Vec<u8> = Vec::with_capacity(if list == NONE { 0 } else { 512 });
    if list != NONE {
        for node in json.items(list) {
            total += 1;
            let item = read_item(json, node);
            let mut keep = true;
            if settings.manga_page {
                keep = item.is_manga || item.is_novel;
            } else if !text_equals_ignore_case(settings.filter, FILTER_ALL)
                && !text_equals_ignore_case(settings.filter, "Все") {
                keep = matches_tab(&item, settings.filter, false);
            }
            if keep && !settings.saved_tab {
                keep = allowed_by_playable(&item, settings.playable_only);
            }
            if keep && !settings.genre.is_empty() {
                keep = item.is_video || matches_genre(json, node, settings.genre);
            }
            if keep && !settings.year.is_empty() {
                let wanted: u32 = settings.year.parse().unwrap_or(0);
                keep = wanted == 0 || item.year == wanted;
            }
            if keep && settings.min_rating > 0 {
                keep = item.rating_tenths >= settings.min_rating * 10;
            }
            if keep { visible += 1; }
            mask.push(if keep { 1 } else { 0 });
        }
    }

    push_number(out, visible as u64);
    out.push(b',');
    out.push(b'"');
    for byte in b"mask" { out.push(*byte); }
    out.push(b'"');
    out.push(b':');
    out.push(b'[');
    for index in 0..mask.len() {
        if index > 0 { out.push(b','); }
        out.push(mask[index]);
    }
    out.push(b']');
    out.push(b'}');
    let _ = total;
}

fn push_number(out: &mut Vec<u8>, value: u64) {
    for byte in crate::release::format_num(value).as_str().as_bytes() {
        out.push(*byte);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(payload: &'static str) -> String {
        crate::vec::reset();
        let json = Json::parse(payload).expect("fixture parses");
        let mut out = Vec::with_capacity(4096);
        filter_catalogue(&json, 1, &mut out);
        String::from_utf8(out.as_slice().to_vec()).unwrap_or_default()
    }

    #[test]
    fn keeps_cards_that_were_never_probed() {
        // The bug that emptied the shelf: a card without a resolved episode list
        // must stay visible under "playable only".
        let json = run(r#"{"filter":"Все","playableOnly":true,"items":[
            {"type":"Аниме","mediaType":"ANIME","rating":"9.2","year":2023},
            {"type":"Аниме","mediaType":"ANIME","unplayable":true}
        ]}"#);
        assert_eq!(json, "{\"visible\":1,\"mask\":[1,0]}");
    }

    #[test]
    fn never_hides_an_already_proven_empty_tab() {
        let json = run(r#"{"filter":"Все","playableOnly":true,"items":[]}"#);
        assert_eq!(json, "{\"visible\":0,\"mask\":[]}");
    }

    #[test]
    fn filters_by_tab_genre_year_and_rating() {
        let payload = r#"{"filter":"Аниме","playableOnly":false,"genre":"Драма","year":"2023","minRating":8,
            "items":[
              {"type":"Аниме","mediaType":"ANIME","year":2023,"rating":"9.2","genres":["Драма"]},
              {"type":"Аниме","mediaType":"ANIME","year":2022,"rating":"9.2","genres":["Драма"]},
              {"type":"Манга","mediaType":"MANGA","year":2023,"rating":"9.0","genres":["Драма"]},
              {"type":"Аниме","mediaType":"ANIME","year":2023,"rating":"7.1","genres":["Драма"]}
            ]}"#;
        assert_eq!(run(payload), "{\"visible\":1,\"mask\":[1,0,0,0]}");
    }

    #[test]
    fn video_cards_ignore_the_genre_filter() {
        let payload = r#"{"filter":"Все","playableOnly":true,"genre":"Драма","items":[
            {"type":"Видео","mediaType":"VIDEO","genres":["Клипы"]}
        ]}"#;
        assert_eq!(run(payload), "{\"visible\":1,\"mask\":[1]}");
    }

    #[test]
    fn the_manga_page_lists_manga_and_novels_only() {
        let payload = r#"{"filter":"Все","mangaPage":true,"items":[
            {"type":"Манга","mediaType":"MANGA"},
            {"type":"Ранобэ","mediaType":"MANGA"},
            {"type":"Аниме","mediaType":"ANIME"}
        ]}"#;
        assert_eq!(run(payload), "{\"visible\":2,\"mask\":[1,1,0]}");
    }
}
