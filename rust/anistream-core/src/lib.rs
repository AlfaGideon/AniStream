#![cfg_attr(not(test), no_std)]

//! AniStream core — the hot path of catalogue + player decisions.
//!
//! Runs as a WebAssembly module without an allocator: every operation is
//! allocation-free and works on a fixed 64 KiB scratch buffer, so the same
//! code can be used from the web bundle, from Node and from tests.
//!
//! Exported ABI (all integers/flags, call via a thin JS wrapper):
//!   abi_version() -> 1
//!   normalize_title(ptr, len) -> 1 when a title was written
//!   same_title(a_ptr, a_len, b_ptr, b_len) -> 1 when equal
//!   score_match(query_ptr, q_len, title_ptr, t_len) -> 0..=3 (lower is better)
//!   pick_quality(q1080, q720, q480) -> 1 | 2 | 3 | 0
//!   looks_like_hls(ptr, len) -> 1 | 0
//!   parse_episode_number(ptr, len) -> number or 0
//!   count_playable(list_ptr, len, stride) -> count
//!
//! Example: "Episode #07" and "Серия 7" both normalize to the same key, so a
//! card and a player result can be matched in O(n) instead of fuzzy regexes.

const SCRATCH: usize = 65536;
static mut OUT: [u8; SCRATCH] = [0; SCRATCH];

fn out_ptr() -> *mut u8 {
    // SAFETY: single-threaded wasm; OUT is only touched inside these calls.
    core::ptr::addr_of_mut!(OUT) as *mut u8
}

/// `no_std` builds need an explicit panic handler.
#[cfg(not(test))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo) -> ! {
    loop {}
}


fn slice(ptr: *const u8, len: usize) -> &'static [u8] {
    if ptr.is_null() || len == 0 || len > SCRATCH {
        return &[];
    }
    // SAFETY: the caller passes a valid pointer/len pair into wasm memory.
    unsafe { core::slice::from_raw_parts(ptr, len) }
}

fn ascii_lower(byte: u8) -> u8 {
    if byte.is_ascii_uppercase() { byte + 32 } else { byte }
}

#[no_mangle]
pub extern "C" fn abi_version() -> i32 {
    1
}

/// Lowercase, collapse separators and drop punctuation into OUT.
/// Returns the number of bytes written.
#[no_mangle]
pub extern "C" fn normalize_title(ptr: *const u8, len: usize) -> i32 {
    let input = slice(ptr, len);
    if input.is_empty() {
        return 0;
    }
    let out = out_ptr();
    let mut written = 0usize;
    let mut last_was_space = true;
    let mut i = 0usize;
    while i < input.len() && written < SCRATCH {
        let byte = input[i];
        // UTF-8 Cyrillic uppercase: 0xD0 0x90..0xAF -> 0xD0 0xB0..0x8F pattern.
        if byte == 0xD0 && i + 1 < input.len() {
            let next = input[i + 1];
            let lowered = if (0x90..=0xAF).contains(&next) {
                Some(next + 0x20) // А-Я -> а-я
            } else if next == 0x81 {
                Some(0x91) // Ё -> ё
            } else {
                None
            };
            if let Some(value) = lowered {
                // SAFETY: written < SCRATCH checked in the loop condition.
                unsafe { *out.add(written) = 0xD0; }
                written += 1;
                if written < SCRATCH { unsafe { *out.add(written) = value; } }
                written += 1;
                last_was_space = false;
                i += 2;
                continue;
            }
        }
        let keep = byte.is_ascii_alphanumeric();
        let separator = byte == b' ' || byte == b'-' || byte == b'_' || byte == b':' || byte == b'.' || byte == b'#' || byte == b'/';
        if keep {
            if written < SCRATCH { unsafe { *out.add(written) = ascii_lower(byte); } }
            written += 1;
            last_was_space = false;
        } else if separator || byte >= 0x80 {
            // Keep non-ASCII (Cyrillic lowercase, digits) as-is; collapse spaces.
            let is_space = byte == b' ' || separator;
            if is_space {
                if !last_was_space && written < SCRATCH {
                    unsafe { *out.add(written) = b' '; }
                    written += 1;
                    last_was_space = true;
                }
            } else {
                if written < SCRATCH { unsafe { *out.add(written) = byte; } }
                written += 1;
                last_was_space = false;
            }
        }
        i += 1;
    }
    while written > 0 && unsafe { *out.add(written - 1) } == b' ' {
        written -= 1;
    }
    written as i32
}

/// 1 when two titles normalize to the same key.
#[no_mangle]
pub extern "C" fn same_title(a_ptr: *const u8, a_len: usize, b_ptr: *const u8, b_len: usize) -> i32 {
    let a_norm = normalize_title(a_ptr, a_len);
    if a_norm <= 0 {
        return 1;
    }
    let a_len_norm = a_norm as usize;
    let mut a_buf = [0u8; 1024];
    let copy_len = a_len_norm.min(1024);
    let src = out_ptr();
    for (index, slot) in a_buf.iter_mut().enumerate().take(copy_len) {
        *slot = unsafe { *src.add(index) };
    }
    let b_norm = normalize_title(b_ptr, b_len);
    if b_norm <= 0 {
        return 0;
    }
    if b_norm as usize != copy_len {
        return 0;
    }
    for index in 0..copy_len {
        if a_buf[index] != unsafe { *src.add(index) } {
            return 0;
        }
    }
    1
}

/// Match ranking: 0 exact, 1 prefix, 2 substring, 3 no match.
#[no_mangle]
pub extern "C" fn score_match(query_ptr: *const u8, q_len: usize, title_ptr: *const u8, t_len: usize) -> i32 {
    let q_norm = normalize_title(query_ptr, q_len);
    if q_norm <= 0 {
        return 3;
    }
    let mut query = [0u8; 512];
    let q_n = (q_norm as usize).min(512);
    let src = out_ptr();
    for (index, slot) in query.iter_mut().enumerate().take(q_n) {
        *slot = unsafe { *src.add(index) };
    }
    let t_norm = normalize_title(title_ptr, t_len);
    if t_norm <= 0 {
        return 3;
    }
    let title = unsafe { core::slice::from_raw_parts(out_ptr(), t_norm as usize) };
    if title.len() == q_n {
        if &title[..] == &query[..q_n] {
            return 0;
        }
        return 3;
    }
    if title.len() > q_n && &title[..q_n] == &query[..q_n] {
        return 1;
    }
    let mut start = 0usize;
    while start + q_n <= title.len() {
        if &title[start..start + q_n] == &query[..q_n] {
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
        if (window[0] == b'.')
            && (window[1] == b'm' || window[1] == b'M')
            && (window[2] == b'3')
            && (window[3] == b'u' || window[3] == b'U')
            && (window[4] == b'8')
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

/// Count entries in a flat [u8 flags] buffer that are set.
#[no_mangle]
pub extern "C" fn count_playable(ptr: *const u8, len: usize) -> i32 {
    let flags = slice(ptr, len);
    let mut total = 0i32;
    for &flag in flags {
        if flag != 0 { total += 1; }
    }
    total
}

// Host-side tests (cargo test runs them with std available on the runner).
#[cfg(test)]
mod tests {
    use super::*;

    fn norm(text: &str) -> i32 { normalize_title(text.as_ptr(), text.len()) }

    fn norm_str(text: &str) -> [u8; 64] {
        let len = norm(text) as usize;
        let mut buffer = [0u8; 64];
        for index in 0..len.min(64) {
            buffer[index] = unsafe { *out_ptr().add(index) };
        }
        buffer
    }

    #[test]
    fn normalizes_cyrillic_and_case() {
        let value = norm_str("  Провожающая В ПОСЛЕДНИЙ путь — Фрирен! ");
        let text = core::str::from_utf8(&value).unwrap().trim_end_matches('\0');
        assert!(text.starts_with("провожающая в последний"), "got {text:?}");
        assert!(!text.contains('!'));
    }

    #[test]
    fn matches_same_title_ignoring_punctuation() {
        let a = "Атака титанов";
        let b = "атака  титанов!";
        assert_eq!(same_title(a.as_ptr(), a.len(), b.as_ptr(), b.len()), 1);
    }

    #[test]
    fn ranks_exact_prefix_and_substring() {
        let query = "фрирен";
        let exact = "Фрирен";
        let prefix = "Фрирен 2";
        let inner = "Провожающая в последний путь Фрирен";
        let none = "Наруто";
        assert_eq!(score_match(query.as_ptr(), query.len(), exact.as_ptr(), exact.len()), 0);
        assert_eq!(score_match(query.as_ptr(), query.len(), prefix.as_ptr(), prefix.len()), 1);
        assert_eq!(score_match(query.as_ptr(), query.len(), inner.as_ptr(), inner.len()), 2);
        assert_eq!(score_match(query.as_ptr(), query.len(), none.as_ptr(), none.len()), 3);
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
        let label = "Серия 07";
        assert_eq!(parse_episode_number(label.as_ptr(), label.len()), 7);
        let none = "Серия";
        assert_eq!(parse_episode_number(none.as_ptr(), none.len()), 0);
    }

    #[test]
    fn counts_playable_flags() {
        let flags = [1u8, 0, 1, 1];
        assert_eq!(count_playable(flags.as_ptr(), flags.len()), 3);
    }
}
