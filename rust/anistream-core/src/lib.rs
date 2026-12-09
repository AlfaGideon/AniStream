//! AniStream core — the hot path of catalogue + player decisions.
//!
//! Same code in two shapes:
//!   * default (std)  — used by `cargo test` and host tooling;
//!   * `--features wasm` (no_std) — exported C ABI compiled to WebAssembly.
//!
//! The ABI is **stateless**: every call takes explicit source and destination
//! pointers, so there is no global scratch buffer, no .bss to be re-initialised
//! by the linker, and the module compiles to a few kilobytes.
//!
//! Exported functions:
//!   abi_version() -> i32
//!   normalize_title_into(src_ptr, src_len, dst_ptr, dst_cap) -> written_len
//!   same_title(a_ptr, a_len, b_ptr, b_len) -> 1 | 0        (raw, un-normalized)
//!   score_match(query_ptr, q_len, title_ptr, t_len) -> 0..=3
//!   pick_quality(has_1080, has_720, has_480) -> 1|2|3|0
//!   looks_like_hls(ptr, len) -> 1 | 0
//!   parse_episode_number(ptr, len) -> number | 0
//!   count_playable(ptr, len) -> count
//!   anilibria_detail(json_ptr, len, dst, cap) -> written_len
//!   manga_pages(json_ptr, len, dst, cap, data_saver) -> written_len
//!   filter_cards(json_ptr, len, dst, cap) -> written_len

#![cfg_attr(feature = "wasm", no_std)]

#[cfg(feature = "wasm")]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo) -> ! {
    loop {}
}

pub mod detail;
pub mod filter;
pub mod json;
pub mod merge;
pub mod reader;
pub mod release;
pub mod vec;

fn slice(ptr: *const u8, len: usize) -> &'static [u8] {
    if ptr.is_null() || len == 0 {
        return &[];
    }
    // SAFETY: callers pass a valid range inside the module's linear memory.
    unsafe { core::slice::from_raw_parts(ptr, len) }
}

fn slice_mut(ptr: *mut u8, len: usize) -> &'static mut [u8] {
    if ptr.is_null() || len == 0 {
        return &mut [];
    }
    // SAFETY: callers pass a valid, non-overlapping range they own.
    unsafe { core::slice::from_raw_parts_mut(ptr, len) }
}

fn ascii_lower(byte: u8) -> u8 {
    if byte.is_ascii_uppercase() { byte + 32 } else { byte }
}

#[no_mangle]
pub extern "C" fn abi_version() -> i32 {
    4
}

/// Writes the normalized key of a title into `dst` and returns its length.
///
/// Cyrillic is folded at UTF-8 level. Trail bytes are 0x80..=0xBF, so А-Я
/// (U+0410..U+042F) crosses the lead-byte boundary when lowercased:
///   А(0xD0 0x90)..П(0xD0 0x9F) -> а..п (0xD0 0xB0..0xBF)
///   Р(0xD0 0xA0)..Я(0xD0 0xAF) -> р..я (0xD1 0x80..0x8F)
/// Ё/ё are folded to е so "Ёлка" and "елка" compare equal. Everything that is
/// not a letter or digit becomes a single space; leading/trailing spaces are
/// dropped.
#[no_mangle]
pub extern "C" fn normalize_title_into(src_ptr: *const u8, src_len: usize, dst_ptr: *mut u8, dst_cap: usize) -> i32 {
    let input = slice(src_ptr, src_len);
    if input.is_empty() || dst_ptr.is_null() || dst_cap == 0 {
        return 0;
    }
    let dst = slice_mut(dst_ptr, dst_cap);
    let mut written = 0usize;
    let mut pending_space = false;

    macro_rules! push {
        ($byte:expr) => {{
            if written < dst.len() {
                dst[written] = $byte;
                written += 1;
            }
        }};
    }

    let mut i = 0usize;
    while i < input.len() {
        let byte = input[i];
        if byte == 0xD0 || byte == 0xD1 {
            if i + 1 >= input.len() {
                break;
            }
            let trail = input[i + 1];
            let mapped = match (byte, trail) {
                (0xD0, 0x81) | (0xD1, 0x91) => Some((0xD0u8, 0xB5u8)),
                (0xD0, t) if (0x90..=0x9F).contains(&t) => Some((0xD0u8, t + 0x20)),
                (0xD0, t) if (0xA0..=0xAF).contains(&t) => Some((0xD1u8, t - 0x20)),
                (0xD0, t) if (0xB0..=0xBF).contains(&t) => Some((0xD0u8, t)),
                (0xD1, t) if (0x80..=0x8F).contains(&t) => Some((0xD1u8, t)),
                _ => None,
            };
            if let Some((lead, trail_byte)) = mapped {
                if pending_space && written > 0 {
                    push!(b' ');
                }
                pending_space = false;
                push!(lead);
                push!(trail_byte);
                i += 2;
                continue;
            }
            // Other Cyrillic (e.g. Ukrainian letters): copy verbatim.
            if pending_space && written > 0 {
                push!(b' ');
            }
            pending_space = false;
            push!(byte);
            push!(trail);
            i += 2;
            continue;
        }
        if byte.is_ascii_alphanumeric() {
            if pending_space && written > 0 {
                push!(b' ');
            }
            pending_space = false;
            push!(ascii_lower(byte));
        } else {
            // ASCII punctuation, spaces and any other UTF-8 byte act as separators.
            pending_space = written > 0;
        }
        i += 1;
    }
    written as i32
}

/// Normalizes `text` into a stack buffer; returns the key as a slice.
fn normalize_stack(text: &[u8], buffer: &mut [u8; 512]) -> usize {
    let written = normalize_title_into(text.as_ptr(), text.len(), buffer.as_mut_ptr(), buffer.len());
    if written < 0 { 0 } else { written as usize }
}

/// 1 when two raw titles normalize to the same key.
#[no_mangle]
pub extern "C" fn same_title(a_ptr: *const u8, a_len: usize, b_ptr: *const u8, b_len: usize) -> i32 {
    let mut left = [0u8; 512];
    let mut right = [0u8; 512];
    let left_len = normalize_stack(slice(a_ptr, a_len), &mut left);
    let right_len = normalize_stack(slice(b_ptr, b_len), &mut right);
    if left_len == 0 || left_len != right_len {
        return 0;
    }
    for index in 0..left_len {
        if left[index] != right[index] {
            return 0;
        }
    }
    1
}

/// Match ranking: 0 exact, 1 prefix, 2 substring, 3 no match.
#[no_mangle]
pub extern "C" fn score_match(query_ptr: *const u8, q_len: usize, title_ptr: *const u8, t_len: usize) -> i32 {
    let mut query = [0u8; 512];
    let mut title = [0u8; 512];
    let q_n = normalize_stack(slice(query_ptr, q_len), &mut query);
    let t_n = normalize_stack(slice(title_ptr, t_len), &mut title);
    if q_n == 0 || t_n == 0 {
        return 3;
    }
    if t_n == q_n {
        return if query[..q_n] == title[..q_n] { 0 } else { 3 };
    }
    if t_n > q_n && query[..q_n] == title[..q_n] {
        return 1;
    }
    let mut start = 0usize;
    while start + q_n <= t_n {
        if query[..q_n] == title[start..start + q_n] {
            return 2;
        }
        start += 1;
    }
    3
}

/// Best available quality: 1 = 1080p, 2 = 720p, 3 = 480p, 0 = none.
#[no_mangle]
pub extern "C" fn pick_quality(has_1080: i32, has_720: i32, has_480: i32) -> i32 {
    if has_1080 > 0 { return 1; }
    if has_720 > 0 { return 2; }
    if has_480 > 0 { return 3; }
    0
}

/// 1 when the URL looks like an HLS manifest.
#[no_mangle]
pub extern "C" fn looks_like_hls(ptr: *const u8, len: usize) -> i32 {
    let url = slice(ptr, len);
    if url.len() < 5 {
        return 0;
    }
    let mut index = 0usize;
    while index + 5 <= url.len() {
        let window = &url[index..index + 5];
        if window[0] == b'.'
            && (window[1] == b'm' || window[1] == b'M')
            && window[2] == b'3'
            && (window[3] == b'u' || window[3] == b'U')
            && window[4] == b'8'
        {
            return 1;
        }
        index += 1;
    }
    0
}

/// First integer in the string ("Серия 07" -> 7), 0 when there is none.
#[no_mangle]
pub extern "C" fn parse_episode_number(ptr: *const u8, len: usize) -> i32 {
    let text = slice(ptr, len);
    let mut value = 0i32;
    let mut seen = false;
    for &byte in text {
        if byte.is_ascii_digit() {
            value = value.saturating_mul(10).saturating_add((byte - b'0') as i32);
            seen = true;
        } else if seen {
            break;
        }
    }
    if seen { value } else { 0 }
}

/// Counts non-zero flags in a buffer (1 byte per episode).
#[no_mangle]
pub extern "C" fn count_playable(ptr: *const u8, len: usize) -> i32 {
    let flags = slice(ptr, len);
    let mut total = 0i32;
    for &flag in flags {
        if flag != 0 { total += 1; }
    }
    total
}

#[cfg(test)]
mod tests {
    use super::*;

    fn normalize(text: &str) -> String {
        let mut buffer = [0u8; 512];
        let written = normalize_title_into(text.as_ptr(), text.len(), buffer.as_mut_ptr(), buffer.len()) as usize;
        String::from_utf8_lossy(&buffer[..written]).to_string()
    }

    #[test]
    fn folds_cyrillic_case() {
        assert_eq!(normalize("ПРОВОЖАЮЩАЯ"), "провожающая");
        assert_eq!(normalize("Фрирен"), "фрирен");
        assert_eq!(normalize("Атака Титанов"), "атака титанов");
        assert_eq!(normalize("Русский Язык"), "русский язык");
    }

    #[test]
    fn folds_yo_and_punctuation() {
        assert_eq!(normalize("Ёлка"), "елка");
        assert_eq!(normalize("  Фрирен!  "), "фрирен");
        assert_eq!(normalize("Провожающая — в последний путь"), "провожающая в последний путь");
    }

    #[test]
    fn matches_same_title_ignoring_punctuation() {
        let a = "Атака титанов";
        let b = "атака  ТИТАНОВ!";
        assert_eq!(same_title(a.as_ptr(), a.len(), b.as_ptr(), b.len()), 1);
        let c = "Наруто";
        assert_eq!(same_title(a.as_ptr(), a.len(), c.as_ptr(), c.len()), 0);
    }

    #[test]
    fn ranks_exact_prefix_and_substring() {
        assert_eq!(score_match("фрирен".as_ptr(), 6, "Фрирен".as_ptr(), 6), 0);
        assert_eq!(score_match("фрирен".as_ptr(), 6, "Фрирен 2".as_ptr(), 8), 1);
        assert_eq!(score_match("фрирен".as_ptr(), 6, "Провожающая в последний путь Фрирен".as_ptr(), 67), 2);
        assert_eq!(score_match("фрирен".as_ptr(), 6, "Наруто".as_ptr(), 6), 3);
    }

    #[test]
    fn picks_best_quality() {
        assert_eq!(pick_quality(1, 1, 1), 1);
        assert_eq!(pick_quality(0, 1, 1), 2);
        assert_eq!(pick_quality(0, 0, 1), 3);
        assert_eq!(pick_quality(0, 0, 0), 0);
    }

    #[test]
    fn detects_hls_and_episode_numbers() {
        let hls = "https://cache.libria.fun/v/1/720/a.m3u8?x=1";
        let mp4 = "https://cdn/video.mp4";
        assert_eq!(looks_like_hls(hls.as_ptr(), hls.len()), 1);
        assert_eq!(looks_like_hls(mp4.as_ptr(), mp4.len()), 0);
        assert_eq!(parse_episode_number("Серия 07".as_ptr(), "Серия 07".len()), 7);
        assert_eq!(parse_episode_number("Серия".as_ptr(), "Серия".len()), 0);
    }

    #[test]
    fn counts_playable_flags() {
        let flags = [1u8, 0, 1, 1];
        assert_eq!(count_playable(flags.as_ptr(), flags.len()), 3);
    }
}

/// Parses an AniLibria v1 release payload into card JSON.
///
/// Accepts either a bare array (`/anime/releases/latest`) or an object with a
/// `data` array (`/anime/catalog/releases`). Writes escaped JSON to `dst` and
/// returns the number of bytes written, or a negative code on failure:
///   -1 invalid JSON, -2 output buffer too small.
#[no_mangle]
pub extern "C" fn anilibria_cards(src_ptr: *const u8, src_len: usize, dst_ptr: *mut u8, dst_cap: usize, max_cards: u32) -> i32 {
    if src_len == 0 || dst_ptr.is_null() || dst_cap == 0 {
        return -1;
    }
    vec::reset();
    let source = match core::str::from_utf8(slice(src_ptr, src_len)) {
        Ok(text) => text,
        Err(_) => return -1,
    };
    let json = match json::Json::parse(source) {
        Some(parsed) => parsed,
        None => return -1,
    };

    let root = 1usize;
    let list = if json.kind(root) == json::Kind::Array {
        root
    } else {
        json.path(root, "data")
    };
    if list == json::NONE {
        return -1;
    }

    let cap = if max_cards == 0 { 64 } else { max_cards.min(256) as usize };
    let mut catalog = release::Catalog::new(cap);
    for node in json.items(list) {
        if catalog.release_count() >= cap { break; }
        catalog.push(node, &json);
    }

    let mut out = vec::Vec::from_raw(dst_ptr, dst_cap);
    catalog.write(&mut out);
    let written = out.len();
    if written >= dst_cap { return -2; }
    written as i32
}

/// Parses ONE full AniLibria release into the card the title screen needs.
///
/// `/anime/releases/{id}` returns description, genres, voice team, age rating,
/// studio and the episode list; the catalogue endpoint does not. Running this
/// in the core keeps the per-tap string work (HTML stripping, JSON escaping)
/// out of JS. Returns bytes written, or a negative code:
///   -1 invalid JSON, -2 output buffer too small, -3 not a release object.
#[no_mangle]
pub extern "C" fn anilibria_detail(src_ptr: *const u8, src_len: usize, dst_ptr: *mut u8, dst_cap: usize) -> i32 {
    if src_len == 0 || dst_ptr.is_null() || dst_cap == 0 {
        return -1;
    }
    vec::reset();
    let source = match core::str::from_utf8(slice(src_ptr, src_len)) {
        Ok(text) => text,
        Err(_) => return -1,
    };
    let json = match json::Json::parse(source) {
        Some(parsed) => parsed,
        None => return -1,
    };
    let root = 1usize;
    let node = if json.kind(root) == json::Kind::Object && json.path(root, "data") != json::NONE {
        json.path(root, "data")
    } else {
        root
    };
    let mut detail = detail::Detail::new();
    if !detail.parse(node, &json) {
        return -3;
    }
    let mut out = vec::Vec::from_raw(dst_ptr, dst_cap);
    detail.write(&mut out);
    let written = out.len();
    if written >= dst_cap {
        return -2;
    }
    written as i32
}

/// Turns a MangaDex at-home response into absolute page URLs.
///
/// Input: `{ baseUrl, chapter: { hash, data, dataSaver } }`, `data_saver` != 0
/// picks the lighter images. Output: `{ count, pages:[{index,url,fallback}] }`.
/// Returns bytes written, or -1 invalid JSON, -2 buffer too small.
#[no_mangle]
pub extern "C" fn manga_pages(src_ptr: *const u8, src_len: usize, dst_ptr: *mut u8, dst_cap: usize, data_saver: i32) -> i32 {
    if src_len == 0 || dst_ptr.is_null() || dst_cap == 0 {
        return -1;
    }
    vec::reset();
    let source = match core::str::from_utf8(slice(src_ptr, src_len)) {
        Ok(text) => text,
        Err(_) => return -1,
    };
    let json = match json::Json::parse(source) {
        Some(parsed) => parsed,
        None => return -1,
    };
    let mut chapter = reader::Chapter::new();
    if !chapter.parse(1, &json, data_saver != 0) {
        return -1;
    }
    let mut out = vec::Vec::from_raw(dst_ptr, dst_cap);
    chapter.write(&mut out);
    let written = out.len();
    if written >= dst_cap {
        return -2;
    }
    written as i32
}

/// Merges catalogue cards coming from several sources.
///
/// Input: `{"cards":[card, ...]}` where each card is the app's item shape
/// (malId, russianTitle, title, mediaType, anilibriaId). Output: stats with the
/// surviving card count, how many carried AniLibria playback data and how many
/// duplicates were removed. The JS side keeps the card objects themselves, so
/// no large payload crosses the boundary twice.
#[no_mangle]
pub extern "C" fn merge_cards(src_ptr: *const u8, src_len: usize, dst_ptr: *mut u8, dst_cap: usize) -> i32 {
    if src_len == 0 || dst_ptr.is_null() || dst_cap == 0 { return -1; }
    vec::reset();
    let source = match core::str::from_utf8(slice(src_ptr, src_len)) {
        Ok(text) => text,
        Err(_) => return -1,
    };
    let json = match json::Json::parse(source) {
        Some(parsed) => parsed,
        None => return -1,
    };
    let list = json.path(1, "cards");
    if list == json::NONE { return -1; }
    let roots: vec::Vec<usize> = json.items(list).collect();
    let result = merge::merge(&json, roots.as_slice());
    let mut out = vec::Vec::from_raw(dst_ptr, dst_cap);
    result.write_stats(&mut out);
    out.len() as i32
}

/// Which catalogue cards the current tab may show.
///
/// Input: `{filter, playableOnly, genre, year, minRating, saved, mangaPage, items:[card]}`.
/// Output: `{visible, mask:[0|1, ...]}` — one flag per input card, in order.
/// Returns bytes written, or -1 invalid JSON / -2 buffer too small.
#[no_mangle]
pub extern "C" fn filter_cards(src_ptr: *const u8, src_len: usize, dst_ptr: *mut u8, dst_cap: usize) -> i32 {
    if src_len == 0 || dst_ptr.is_null() || dst_cap == 0 { return -1; }
    vec::reset();
    let source = match core::str::from_utf8(slice(src_ptr, src_len)) {
        Ok(text) => text,
        Err(_) => return -1,
    };
    let json = match json::Json::parse(source) {
        Some(parsed) => parsed,
        None => return -1,
    };
    let mut out = vec::Vec::from_raw(dst_ptr, dst_cap);
    filter::filter_catalogue(&json, 1, &mut out);
    let written = out.len();
    if written >= dst_cap { return -2; }
    written as i32
}
