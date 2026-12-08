//! AniLibria release parser: turns the v1 API JSON into the internal card model.
//!
//! Written against responses captured from a GitHub Actions runner:
//!   GET https://anilibria.top/api/v1/anime/releases/latest?limit=N  -> [Release]
//!   GET https://anilibria.top/api/v1/anime/catalog/releases?search= -> { data: [Release], meta }
//!   GET https://anilibria.top/api/v1/anime/releases/{id}            -> Release + episodes
//!
//! Release:  { id, name:{main,english}, year, type:{value}, poster:{src}, alias,
//!             description, genres:[{name}], members:[{role:{value,description},nickname}],
//!             age_rating:{label,is_adult}, episodes:[{id,name,ordinal,preview:{src},
//!             hls_480,hls_720,hls_1080}] }

use crate::json::{write_escaped, Json, NONE};
use crate::vec::Vec;

pub const MAX_EPISODES: usize = 2000;

#[derive(Clone, Copy)]
pub struct Episode {
    pub number: u32,
    pub hls_480: usize,
    pub hls_720: usize,
    pub hls_1080: usize,
    pub name: usize,
}

#[derive(Clone, Copy)]
pub struct Release {
    pub id: u64,
    pub title: usize,
    pub alt: usize,
    pub year: u32,
    pub poster: usize,
    pub episode_count: u32,
    pub is_adult: bool,
    pub is_tv: bool,
    pub episodes_start: usize,
    pub episodes_len: usize,
}

/// Interns strings into one byte pool and returns `(offset << 16) | len`.
struct Pool {
    bytes: Vec<u8>,
}

impl Pool {
    fn new(capacity: usize) -> Pool { Pool { bytes: Vec::with_capacity(capacity) } }

    fn intern(&mut self, text: &str) -> usize {
        let offset = self.bytes.len();
        for byte in text.as_bytes() {
            self.bytes.push(*byte);
        }
        let len = self.bytes.len() - offset;
        if len > 0xFFFF { return 0; }
        (offset << 16) | len
    }

    fn get(&self, handle: usize) -> &[u8] {
        if handle == 0 { return &[]; }
        let offset = handle >> 16;
        let len = handle & 0xFFFF;
        let slice = self.bytes.as_slice();
        if offset + len > slice.len() { return &[]; }
        &slice[offset..offset + len]
    }
}

pub struct Catalog {
    releases: Vec<Release>,
    episodes: Vec<Episode>,
    pool: Pool,
}

impl Catalog {
    pub fn new(capacity: usize) -> Catalog {
        Catalog {
            releases: Vec::with_capacity(capacity),
            episodes: Vec::with_capacity(capacity * 4),
            pool: Pool::new(capacity * 512),
        }
    }

    pub fn text(&self, handle: usize) -> &str {
        core::str::from_utf8(self.pool.get(handle)).unwrap_or("")
    }

    pub fn push(&mut self, node: usize, json: &Json) {
        if node == NONE || json.usize_path(node, "id") == 0 { return; }
        let main = json.str_path(node, "name.main");
        let english = json.str_path(node, "name.english");
        let title = if main.is_empty() { english } else { main };
        if title.is_empty() { return; }

        let poster_raw = json.str_path(node, "poster.src");
        let poster = if poster_raw.starts_with("http") {
            self.pool.intern(poster_raw)
        } else if poster_raw.is_empty() {
            0
        } else {
            self.pool.intern(format_abs(poster_raw).as_str())
        };

        let episodes_start = self.episodes.len();
        let list = json.path(node, "episodes");
        let mut count = 0u32;
        for episode_node in json.items(list) {
            if self.episodes.len() - episodes_start >= MAX_EPISODES { break; }
            let number = json.usize_path(episode_node, "ordinal") as u32;
            let name = self.pool.intern(json.str_path(episode_node, "name"));
            self.episodes.push(Episode {
                number,
                hls_480: self.pool.intern(json.str_path(episode_node, "hls_480")),
                hls_720: self.pool.intern(json.str_path(episode_node, "hls_720")),
                hls_1080: self.pool.intern(json.str_path(episode_node, "hls_1080")),
                name,
            });
            count += 1;
        }

        let age_label = json.str_path(node, "age_rating.label");
        let is_adult = json.truthy(json.path(node, "age_rating.is_adult"));
        let type_value = json.str_path(node, "type.value");
        self.releases.push(Release {
            id: json.usize_path(node, "id") as u64,
            title: self.pool.intern(title),
            alt: self.pool.intern(if english.is_empty() { title } else { english }),
            year: json.usize_path(node, "year") as u32,
            poster,
            episode_count: if count > 0 { count } else { json.usize_path(node, "episodes_total") as u32 },
            is_adult: is_adult || age_label.contains("18"),
            is_tv: type_value.eq_ignore_ascii_case("TV"),
            episodes_start,
            episodes_len: count as usize,
        });
    }

    pub fn release_count(&self) -> usize { self.releases.len() }

    /// Drops the parsed releases while keeping the string pool intact.
    pub fn len_reset(&mut self) {
        self.releases = Vec::with_capacity(1);
        self.episodes = Vec::with_capacity(8);
    }

    /// True when at least one episode of the card carries an HLS link.
    pub fn any_playable(&self) -> bool {
        self.releases.as_slice().iter().any(|release| self.playable(release))
    }

    /// Writes only the `[episode, ...]` array of the first parsed release.
    pub fn write_episodes(&self, out: &mut Vec<u8>) {
        out.push(b'[');
        let mut first = true;
        for release in self.releases.as_slice().iter() {
            for index in 0..release.episodes_len {
                if let Some(episode) = self.episodes.get(release.episodes_start + index) {
                    if !first { out.push(b','); }
                    first = false;
                    out.push(b'{');
                    push_key(out, b"number");
                    write_num(out, episode.number as u64);
                    sep(out);
                    push_key(out, b"title");
                    push_escaped(out, self.text(episode.name));
                    sep(out);
                    push_key(out, b"hls");
                    push_escaped(out, self.best_hls(episode));
                    sep(out);
                    push_key(out, b"q1080");
                    push_escaped(out, self.text(episode.hls_1080));
                    sep(out);
                    push_key(out, b"q720");
                    push_escaped(out, self.text(episode.hls_720));
                    sep(out);
                    push_key(out, b"q480");
                    push_escaped(out, self.text(episode.hls_480));
                    out.push(b'}');
                }
            }
        }
        out.push(b']');
    }

    /// Case-insensitive "contains" over an interned string (age labels).
    pub fn text_contains(&self, handle: usize, needle: &str) -> bool {
        let haystack = self.text(handle).as_bytes();
        let needle = needle.as_bytes();
        if needle.len() > haystack.len() { return false; }
        for start in 0..=haystack.len() - needle.len() {
            if haystack[start..start + needle.len()].eq_ignore_ascii_case(needle) { return true; }
        }
        false
    }

    /// Adds a string to the pool (used by the detail parser) and returns its
    /// offset. `0` is the pool's "empty" sentinel, so the very first string must
    /// not land on offset 0: a single leading NUL keeps every handle non-zero.
    pub fn intern(&mut self, text: &str) -> usize {
        if self.pool.bytes.is_empty() {
            self.pool.bytes.push(0);
        }
        self.pool.intern(text)
    }

    fn playable(&self, release: &Release) -> bool {
        for index in 0..release.episodes_len {
            if let Some(episode) = self.episodes.get(release.episodes_start + index) {
                if self.text(episode.hls_1080).len() + self.text(episode.hls_720).len() + self.text(episode.hls_480).len() > 0 {
                    return true;
                }
            }
        }
        false
    }

    /// Card JSON (one object per release) appended to `out`.
    pub fn write(&self, out: &mut Vec<u8>) {
        out.push(b'[');
        for (index, release) in self.releases.as_slice().iter().enumerate() {
            if index > 0 { out.push(b','); }
            self.write_card(out, release);
        }
        out.push(b']');
    }

    fn write_card(&self, out: &mut Vec<u8>, release: &Release) {
        let mut buffer = [0u8; 4096];
        out.push(b'{');
        push_key(out, b"id");
        write_num(out, release.id);
        sep(out);
        push_key(out, b"anilibriaId");
        write_num(out, release.id);
        sep(out);
        push_key(out, b"source");
        // must be a JSON string, not a bare token
        push_escaped(out, "AniLibria");
        sep(out);
        push_key(out, b"title");
        push_escaped(out, self.text(release.title));
        sep(out);
        push_key(out, b"alt");
        push_escaped(out, self.text(release.alt));
        sep(out);
        push_key(out, b"russianTitle");
        push_escaped(out, self.text(release.title));
        sep(out);
        push_key(out, b"year");
        push_escaped(out, format_num(release.year as u64).as_str());
        sep(out);
        push_key(out, b"yearNum");
        write_num(out, release.year as u64);
        sep(out);
        push_key(out, b"poster");
        push_escaped(out, self.text(release.poster));
        sep(out);
        push_key(out, b"isAdult");
        push_bool(out, release.is_adult);
        sep(out);
        push_key(out, b"isTV");
        push_bool(out, release.is_tv);
        sep(out);
        push_key(out, b"totalEpisodes");
        write_num(out, release.episode_count as u64);
        sep(out);
        push_key(out, b"playable");
        push_bool(out, self.playable(release));
        sep(out);
        push_key(out, b"episodes");
        out.push(b'[');
        for index in 0..release.episodes_len {
            if let Some(episode) = self.episodes.get(release.episodes_start + index) {
                if index > 0 { out.push(b','); }
                let _ = &mut buffer;
                out.push(b'{');
                push_key(out, b"number");
                write_num(out, episode.number as u64);
                sep(out);
                push_key(out, b"title");
                push_escaped(out, self.text(episode.name));
                sep(out);
                push_key(out, b"hls");
                push_escaped(out, self.best_hls(episode));
                sep(out);
                push_key(out, b"q1080");
                push_escaped(out, self.text(episode.hls_1080));
                sep(out);
                push_key(out, b"q720");
                push_escaped(out, self.text(episode.hls_720));
                sep(out);
                push_key(out, b"q480");
                push_escaped(out, self.text(episode.hls_480));
                out.push(b'}');
            }
        }
        out.push(b']');
        out.push(b'}');
    }

    fn best_hls(&self, episode: &Episode) -> &str {
        for handle in [episode.hls_1080, episode.hls_720, episode.hls_480] {
            let value = self.text(handle);
            if !value.is_empty() { return value; }
        }
        ""
    }
}

/// Prefixes a relative AniLibria path with the site origin into `buffer`.
/// Returns the number of bytes written (no_std friendly, no allocation).
pub fn prefix_origin(path: &str, buffer: &mut [u8]) -> usize {
    let prefix = b"https://anilibria.top";
    let mut written = 0usize;
    for byte in prefix.iter() {
        if written < buffer.len() { buffer[written] = *byte; written += 1; }
    }
    if !path.starts_with('/') && written < buffer.len() { buffer[written] = b'/'; written += 1; }
    for byte in path.as_bytes() {
        if written < buffer.len() { buffer[written] = *byte; written += 1; }
    }
    written
}

/// Prefixes a relative AniLibria path with the site origin (no_std friendly).
fn format_abs(path: &str) -> TinyStr {
    let mut buffer = [0u8; 512];
    let prefix = b"https://anilibria.top";
    let mut written = 0usize;
    for byte in prefix.iter() {
        if written < buffer.len() { buffer[written] = *byte; written += 1; }
    }
    let needs_slash = !path.starts_with('/');
    if needs_slash && written < buffer.len() { buffer[written] = b'/'; written += 1; }
    for byte in path.as_bytes() {
        if written < buffer.len() { buffer[written] = *byte; written += 1; }
    }
    TinyStr { buffer, len: written }
}

pub struct TinyStr {
    buffer: [u8; 512],
    len: usize,
}

impl TinyStr {
    pub fn as_str(&self) -> &str {
        core::str::from_utf8(&self.buffer[..self.len]).unwrap_or("")
    }
}

pub fn format_num(value: u64) -> TinyStr {
    let mut buffer = [0u8; 24];
    let mut written = 0usize;
    let mut number = value;
    let mut digits = [0u8; 20];
    let mut count = 0usize;
    if number == 0 { digits[0] = b'0'; count = 1; }
    while number > 0 {
        digits[count] = b'0' + (number % 10) as u8;
        number /= 10;
        count += 1;
    }
    while count > 0 {
        count -= 1;
        buffer[written] = digits[count];
        written += 1;
    }
    TinyStr { buffer: [0u8; 512], len: written }.with_payload(&buffer[..written])
}

impl TinyStr {
    fn with_payload(mut self, payload: &[u8]) -> TinyStr {
        for (index, byte) in payload.iter().enumerate() {
            self.buffer[index] = *byte;
        }
        self
    }
}

/// Appends `,"key":` (the caller tracks the field count; value writers follow).
fn push_key(out: &mut Vec<u8>, key: &[u8]) {
    out.push(b'"');
    for byte in key { out.push(*byte); }
    out.push(b'"');
    out.push(b':');
}

/// Same as `push_key` but prefixed with a separator, so writers stay explicit.
fn sep(out: &mut Vec<u8>) {
    out.push(b',');
}

fn push_str(out: &mut Vec<u8>, text: &[u8]) {
    out.push(b'"');
    for byte in text { out.push(*byte); }
    out.push(b'"');
}

fn push_escaped(out: &mut Vec<u8>, text: &str) {
    let mut buffer = [0u8; 4096];
    let written = write_escaped(text, &mut buffer);
    out.push(b'"');
    for byte in &buffer[..written] { out.push(*byte); }
    out.push(b'"');
}

fn push_bool(out: &mut Vec<u8>, value: bool) {
    let text: &[u8] = if value { b"true" } else { b"false" };
    for byte in text { out.push(*byte); }
}

fn write_num(out: &mut Vec<u8>, value: u64) {
    let text = format_num(value);
    for byte in text.as_str().as_bytes() { out.push(*byte); }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::Json;

    // Shape captured from https://anilibria.top/api/v1/anime/releases/9542
    const PAYLOAD: &str = r#"[{"id":9542,"name":{"main":"Провожающая в последний путь Фрирен","english":"Sousou no Frieren"},"year":2023,"type":{"value":"TV"},"description":"desc","poster":{"src":"/storage/releases/posters/9542/p.jpg"},"alias":"sousou-no-frieren","age_rating":{"label":"16+","is_adult":false},"episodes":[{"id":"e1","name":"Конец приключений","ordinal":1,"hls_480":"https://cache.libria.fun/1/480/a.m3u8","hls_720":"https://cache.libria.fun/1/720/b.m3u8","hls_1080":"https://cache.libria.fun/1/1080/c.m3u8"},{"id":"e2","name":"Второй","ordinal":2}]},{"id":9556,"name":{"main":"Наруто"},"year":2002,"type":{"value":"TV"},"poster":{"src":"https://cdn/naruto.jpg"},"episodes":[]}]"#;

    fn cards(payload: &'static str) -> std::string::String {
        let json = Json::parse(payload).unwrap();
        let mut catalog = Catalog::new(8);
        let root = 1usize;
        let list = if json.kind(root) == crate::json::Kind::Array { root } else { json.path(root, "data") };
        for node in json.items(list) {
            catalog.push(node, &json);
        }
        let mut out = Vec::with_capacity(64 * 1024);
        catalog.write(&mut out);
        std::string::String::from_utf8(out.as_slice().to_vec()).unwrap()
    }

    /// Re-parses the produced JSON with the crate's own parser, which fails on
    /// any missing comma/quote. Keeps the writers honest.
    fn assert_valid_json(output: &str) {
        let leaked: &'static str = Box::leak(output.to_string().into_boxed_str());
        let json = crate::json::Json::parse(leaked).expect("output must be valid JSON");
        assert_eq!(json.kind(1), crate::json::Kind::Array);
    }

    #[test]
    fn parses_release_cards_with_episodes() {
        let output = cards(PAYLOAD);
        assert_valid_json(&output);
        assert!(output.starts_with('['));
        assert!(output.ends_with(']'));
        assert!(output.contains("\"anilibriaId\":9542"));
        assert!(output.contains("Провожающая в последний путь Фрирен"));
        assert!(output.contains("https://anilibria.top/storage/releases/posters/9542/p.jpg"));
        assert!(output.contains("\"playable\":true"));
        assert!(output.contains("\"hls\":\"https://cache.libria.fun/1/1080/c.m3u8\""));
        assert!(output.contains("\"q720\":\"https://cache.libria.fun/1/720/b.m3u8\""));
        assert!(output.contains("\"number\":2"));
        assert!(output.contains("\"isAdult\":false"));
        // second release: absolute poster kept, no episodes
        assert!(output.contains("\"anilibriaId\":9556"));
        assert!(output.contains("https://cdn/naruto.jpg"));
        assert!(output.contains("\"playable\":false"));
    }

    #[test]
    fn parses_wrapped_catalog_payload() {
        let wrapped: &'static str = r#"{"data":[{"id":1,"name":{"main":"Тест"},"episodes":[]}],"meta":{"pagination":{"total_page":2}}}"#;
        let output = cards(wrapped);
        assert_valid_json(&output);
        assert!(output.contains("\"anilibriaId\":1"));
        assert!(output.contains("Тест"));
    }
}
