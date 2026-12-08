//! One full AniLibria release, parsed for the title screen.
//!
//! The catalogue endpoint only ships a light card (id, title, poster, episodes).
//! Opening a title, though, needs the rest of the release: description, genres,
//! voice team, age rating, studio, the rating and the series aliases. That work
//! is string-heavy (HTML stripping, whitespace folding, list joining) and used
//! to run in JS on every card tap, so it lives here instead: one pass over the
//! JSON, one escaped JSON object out.

use crate::json::Json;
use crate::release::{format_num, prefix_origin, Catalog};
use crate::vec::Vec;

const MAX_GENRES: usize = 12;
const MAX_TEAM: usize = 10;

pub struct Detail {
    id: u64,
    title: usize,
    alt: usize,
    description: usize,
    poster: usize,
    genres: Vec<usize>,
    voices: Vec<usize>,
    studio: usize,
    age_label: usize,
    year: u32,
    rating: u32,
    is_adult: bool,
    is_tv: bool,
    episodes_total: u32,
    /// Episode data is written by the shared catalogue writer.
    cards: Catalog,
}

impl Detail {
    pub fn new() -> Detail {
        Detail {
            id: 0,
            title: 0,
            alt: 0,
            description: 0,
            poster: 0,
            genres: Vec::with_capacity(MAX_GENRES),
            voices: Vec::with_capacity(MAX_TEAM),
            studio: 0,
            age_label: 0,
            year: 0,
            rating: 0,
            is_adult: false,
            is_tv: true,
            episodes_total: 0,
            cards: Catalog::new(1),
        }
    }

    pub fn id(&self) -> u64 {
        self.id
    }

    /// Reads the release object at `node`. Returns false for an unusable payload.
    pub fn parse(&mut self, node: usize, json: &Json) -> bool {
        if node == crate::json::NONE || json.usize_path(node, "id") == 0 {
            return false;
        }
        let main = json.str_path(node, "name.main");
        let english = json.str_path(node, "name.english");
        let title = if main.is_empty() { english } else { main };
        if title.is_empty() {
            return false;
        }
        self.id = json.usize_path(node, "id") as u64;
        self.title = self.cards.intern(title);
        self.alt = self.cards.intern(if english.is_empty() { title } else { english });
        let poster_raw = json.str_path(node, "poster.src");
        self.poster = if poster_raw.starts_with("http") || poster_raw.is_empty() {
            self.cards.intern(poster_raw)
        } else {
            let mut buffer = [0u8; 512];
            let written = prefix_origin(poster_raw, &mut buffer);
            self.cards.intern(core::str::from_utf8(&buffer[..written]).unwrap_or(""))
        };
        let stripped = strip_markup(json.str_path(node, "description"));
        self.description = self.cards.intern(stripped.as_str());
        // AniLibria lists the studio among `members` with role "studio".
        let mut studio = "";
        for member in json.items(json.path(node, "members")) {
            let role = json.str_path(member, "role.value");
            if role.eq_ignore_ascii_case("studio") {
                studio = json.str_path(member, "name");
                if !studio.is_empty() {
                    break;
                }
            }
        }
        self.studio = self.cards.intern(studio);
        self.age_label = self.cards.intern(json.str_path(node, "age_rating.label"));
        self.year = json.usize_path(node, "year") as u32;
        // AniLibria reports the score out of 100 in `rating.average`.
        self.rating = json.usize_path(node, "rating.average") as u32;
        self.is_adult = json.truthy(json.path(node, "age_rating.is_adult")) || self.cards.text_contains(self.age_label, "18");
        self.is_tv = json.str_path(node, "type.value").eq_ignore_ascii_case("TV");
        self.episodes_total = json.usize_path(node, "episodes_total") as u32;

        self.genres.len_reset();
        let mut genre_count = 0usize;
        for genre in json.items(json.path(node, "genres")) {
            if genre_count >= MAX_GENRES {
                break;
            }
            genre_count += 1;
            let name = json.str_at(genre);
            if !name.is_empty() {
                let handle = self.cards.intern(name);
                self.genres.push(handle);
            }
        }
        self.voices.len_reset();
        let mut team_count = 0usize;
        for member in json.items(json.path(node, "members")) {
            if team_count >= MAX_TEAM {
                break;
            }
            team_count += 1;
            let name = json.str_path(member, "name");
            let role = json.str_path(member, "role.value");
            if name.is_empty() {
                continue;
            }
            let handle = if role.eq_ignore_ascii_case("voicing") || role.eq_ignore_ascii_case("dubbing") {
                self.cards.intern(name)
            } else {
                0
            };
            if handle != 0 {
                self.voices.push(handle);
            }
        }

        // Reuse the shared catalogue parser for the episode list.
        self.cards.len_reset();
        self.cards.push(node, json);
        true
    }

    fn genre_count(&self) -> usize { self.genres.len() }
    fn voice_count(&self) -> usize { self.voices.len() }
    fn genre_at(&self, index: usize) -> &str {
        match self.genres.get(index) { Some(handle) => self.cards.text(*handle), None => "" }
    }
    fn voice_at(&self, index: usize) -> &str {
        match self.voices.get(index) { Some(handle) => self.cards.text(*handle), None => "" }
    }

    /// Writes the full card JSON used by the title screen.
    pub fn write(&self, out: &mut Vec<u8>) {
        out.push(b'{');
        push_key(out, b"id");
        write_num(out, self.id);
        sep(out);
        push_key(out, b"anilibriaId");
        write_num(out, self.id);
        sep(out);
        push_key(out, b"source");
        push_escaped(out, "AniLibria");
        sep(out);
        push_key(out, b"title");
        push_escaped(out, self.cards.text(self.title));
        sep(out);
        push_key(out, b"alt");
        push_escaped(out, self.cards.text(self.alt));
        sep(out);
        push_key(out, b"russianTitle");
        push_escaped(out, self.cards.text(self.title));
        sep(out);
        push_key(out, b"description");
        push_escaped(out, self.cards.text(self.description));
        sep(out);
        push_key(out, b"poster");
        push_escaped(out, self.cards.text(self.poster));
        sep(out);
        push_key(out, b"cover");
        push_escaped(out, self.cards.text(self.poster));
        sep(out);
        push_key(out, b"year");
        push_escaped(out, format_num(self.year as u64).as_str());
        sep(out);
        push_key(out, b"yearNum");
        write_num(out, self.year as u64);
        sep(out);
        push_key(out, b"rating");
        if self.rating > 0 {
            let mut buffer = [0u8; 8];
            let whole = format_num((self.rating / 10) as u64);
            let fraction = format_num((self.rating % 10) as u64);
            let mut written = 0usize;
            for byte in whole.as_str().as_bytes() {
                if written < buffer.len() { buffer[written] = *byte; written += 1; }
            }
            buffer[written] = b'.';
            written += 1;
            for byte in fraction.as_str().as_bytes() {
                if written < buffer.len() { buffer[written] = *byte; written += 1; }
            }
            push_escaped(out, core::str::from_utf8(&buffer[..written]).unwrap_or("—"));
        } else {
            push_str(out, "—".as_bytes());
        }
        sep(out);
        push_key(out, b"ageLabel");
        push_escaped(out, self.cards.text(self.age_label));
        sep(out);
        push_key(out, b"studio");
        push_escaped(out, self.cards.text(self.studio));
        sep(out);
        push_key(out, b"isAdult");
        push_bool(out, self.is_adult);
        sep(out);
        push_key(out, b"isTV");
        push_bool(out, self.is_tv);
        sep(out);
        push_key(out, b"totalEpisodes");
        write_num(out, self.episodes_total as u64);
        sep(out);
        push_key(out, b"genres");
        write_handles(out, self.genre_count(), |index| self.genre_at(index));
        sep(out);
        push_key(out, b"voice");
        write_handles(out, self.voice_count(), |index| self.voice_at(index));
        sep(out);
        push_key(out, b"playable");
        push_bool(out, self.cards.any_playable());
        sep(out);
        push_key(out, b"episodeList");
        self.cards.write_episodes(out);
        out.push(b'}');
    }
}

fn write_handles<'a>(out: &mut Vec<u8>, count: usize, text: impl Fn(usize) -> &'a str) {
    out.push(b'[');
    for index in 0..count {
        if index > 0 {
            out.push(b',');
        }
        let value = text(index);
        push_escaped(out, value);
    }
    out.push(b']');
}

/// Strips HTML tags and folds whitespace: AniLibria descriptions contain `<br>`.
fn strip_markup(text: &str) -> TinyText {
    let mut buffer = [0u8; 4096];
    let mut written = 0usize;
    let mut inside_tag = false;
    let mut pending_space = false;
    for byte in text.as_bytes() {
        match *byte {
            b'<' => inside_tag = true,
            b'>' => {
                inside_tag = false;
                pending_space = written > 0;
            }
            b'\n' | b'\r' | b'\t' | b' ' if !inside_tag => pending_space = written > 0,
            other if !inside_tag => {
                if pending_space && written < buffer.len() {
                    buffer[written] = b' ';
                    written += 1;
                }
                pending_space = false;
                if written < buffer.len() {
                    buffer[written] = other;
                    written += 1;
                }
            }
            _ => {}
        }
    }
    TinyText { buffer, len: written }
}

struct TinyText {
    buffer: [u8; 4096],
    len: usize,
}

impl TinyText {
    fn as_str(&self) -> &str {
        core::str::from_utf8(&self.buffer[..self.len]).unwrap_or("")
    }
}

fn push_key(out: &mut Vec<u8>, key: &[u8]) {
    out.push(b'"');
    push_str(out, key);
    out.push(b'"');
    out.push(b':');
}

fn sep(out: &mut Vec<u8>) {
    out.push(b',');
}

fn push_str(out: &mut Vec<u8>, text: &[u8]) {
    for byte in text {
        out.push(*byte);
    }
}

fn write_num(out: &mut Vec<u8>, value: u64) {
    for byte in format_num(value).as_str().as_bytes() {
        out.push(*byte);
    }
}

fn push_bool(out: &mut Vec<u8>, value: bool) {
    push_str(out, if value { b"true" } else { b"false" });
}

/// Writes a JSON string: quotes included, control characters dropped.
fn push_escaped(out: &mut Vec<u8>, text: &str) {
    out.push(b'"');
    for byte in text.as_bytes() {
        match *byte {
            b'"' => {
                out.push(b'\\');
                out.push(b'"');
            }
            b'\\' => {
                out.push(b'\\');
                out.push(b'\\');
            }
            0..=0x1f => {}
            other => out.push(other),
        }
    }
    out.push(b'"');
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::Json;

    const PAYLOAD: &str = r#"{
      "id": 9542,
      "name": { "main": "Провожающая в последний путь Фрирен", "english": "Frieren: Beyond Journey's End" },
      "description": "История &quot;после&quot;.<br>Герои возвращаются домой.",
      "poster": { "src": "/uploads/poster.jpg" },
      "year": 2023,
      "type": { "value": "TV", "description": "Сериал" },
      "genres": ["Приключения", "Фэнтези", "Драма"],
      "members": [
        { "name": "Студия Madhouse", "role": { "value": "studio" } },
        { "name": "Озвучка AniLibria", "role": { "value": "voicing" } }
      ],
      "age_rating": { "label": "16+", "is_adult": false },
      "rating": { "average": 92 },
      "episodes_total": 28,
      "episodes": [
        { "ordinal": 1, "name": "Конец путешествия", "hls_1080": "https://cache.libria.fun/1/1080/a.m3u8", "hls_720": "https://cache.libria.fun/1/720/a.m3u8", "hls_480": "" },
        { "ordinal": 2, "name": "Ещё раз", "hls_1080": "", "hls_720": "", "hls_480": "https://cache.libria.fun/2/480/a.m3u8" }
      ]
    }"#;

    fn dump(json: &str) -> String {
        crate::vec::reset();
        let mut out = Vec::with_capacity(8192);
        detail_into_json(json, &mut out);
        String::from_utf8(out.as_slice().to_vec()).unwrap_or_default()
    }

    #[test]
    fn parses_a_real_release_into_a_full_card() {
        let json = dump(PAYLOAD);
        assert!(json.starts_with('{'));
        assert!(json.contains("\"anilibriaId\":9542"));
        assert!(json.contains("\"russianTitle\":\"Провожающая в последний путь Фрирен\""));
        assert!(json.contains("\"poster\":\"https://anilibria.top/uploads/poster.jpg\""));
        assert!(json.contains("\"year\":\"2023\""));
        assert!(json.contains("\"rating\":\"9.2\""));
        assert!(json.contains("\"ageLabel\":\"16+\""));
        assert!(json.contains("\"studio\":\"Студия Madhouse\""));
        assert!(json.contains("\"isAdult\":false"));
        assert!(json.contains("\"isTV\":true"));
        assert!(json.contains("\"genres\":[\"Приключения\",\"Фэнтези\",\"Драма\"]"));
        assert!(json.contains("\"voice\":[\"Озвучка AniLibria\"]"));
        assert!(json.contains("\"description\":\"История &quot;после&quot;. Герои возвращаются домой.\""));
        assert!(json.contains("\"playable\":true"));
        assert!(json.contains("\"hls\":\"https://cache.libria.fun/1/1080/a.m3u8\""));
        assert_eq!(json.matches("\"number\":").count(), 2);
    }

    #[test]
    fn rejects_a_payload_without_an_id_and_handles_adult_titles() {
        assert_eq!(dump("{}"), "null");
        assert_eq!(dump("[]"), "null");
        let adult = dump(r#"{"id":7,"name":{"main":"Adult"},"age_rating":{"label":"18+","is_adult":true},"episodes":[]}"#);
        assert!(adult.contains("\"isAdult\":true"));
        assert!(adult.contains("\"playable\":false"));
        assert!(adult.contains("\"genres\":[]"));
    }

    #[test]
    fn accepts_a_wrapped_data_object() {
        let wrapped = format!(r#"{{"data":{}}}"#, PAYLOAD);
        let json = dump(&wrapped);
        assert!(json.contains("\"anilibriaId\":9542"), "WRAPPED_OUT<<{}>>", json);
    }

    #[test]
    fn output_is_valid_json_for_the_parser() {
        // The crate's own JSON parser must be able to re-read what we wrote.
        let json = dump(PAYLOAD);
        let leaked: &'static str = Box::leak(json.clone().into_boxed_str());
        let parsed = match Json::parse(leaked) {
            Some(parsed) => parsed,
            None => panic!("PARSE_FAILED<<{}>>", leaked),
        };
        assert_eq!(parsed.usize_path(1, "anilibriaId"), 9542);
        assert_eq!(parsed.str_path(1, "ageLabel"), "16+");
    }

    fn detail_into_json(payload: &str, out: &mut Vec<u8>) {
        let leaked: &'static str = Box::leak(payload.to_string().into_boxed_str());
        let json = Json::parse(leaked).expect("fixture must parse");
        let root = 1usize;
        let node = if json.kind(root) == crate::json::Kind::Object && json.path(root, "data") != crate::json::NONE {
            json.path(root, "data")
        } else {
            root
        };
        let mut detail = Detail::new();
        if !detail.parse(node, &json) {
            for byte in b"null" {
                out.push(*byte);
            }
            return;
        }
        detail.write(out);
    }
}
