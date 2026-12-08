//! Manga reader core.
//!
//! Opening a chapter meant building every page URL in JS. A MangaDex at-home
//! response gives a node base, a chapter hash and file names; the reader then
//! needs absolute URLs plus a mirror for when a mangadex.network node is down.
//! The JSON parser here is zero-copy, so the file names are just slices into the
//! input buffer and the URLs are written straight to the output — no JS heap
//! churn for a 200-page chapter.

use crate::json::Json;
use crate::release::format_num;
use crate::vec::Vec;

const MAX_PAGES: usize = 512;
const MAX_URL: usize = 1400;
const MIRROR: &str = "https://uploads.mangadex.org";

#[derive(Clone, Copy)]
struct Page {
    name: &'static str,
    /// Saved bandwidth variant (`data-saver`) instead of the full image.
    saved: bool,
}

pub struct Chapter {
    base: &'static str,
    hash: &'static str,
    pages: Vec<Page>,
}

impl Chapter {
    pub fn new() -> Chapter {
        Chapter { base: "", hash: "", pages: Vec::with_capacity(64) }
    }

    /// Reads `{ baseUrl, chapter: { hash, data: [...], dataSaver: [...] } }`.
    pub fn parse(&mut self, node: usize, json: &Json, data_saver: bool) -> bool {
        if node == crate::json::NONE {
            return false;
        }
        let base = json.str_path(node, "baseUrl");
        let hash = json.str_path(node, "chapter.hash");
        if base.is_empty() || hash.is_empty() {
            return false;
        }
        let list = if data_saver {
            json.path(node, "chapter.dataSaver")
        } else {
            json.path(node, "chapter.data")
        };
        self.base = base;
        self.hash = hash;
        self.pages = Vec::with_capacity(32);
        for file in json.items(list) {
            if self.pages.len() >= MAX_PAGES {
                break;
            }
            let name = json.str_at(file);
            if name.is_empty() {
                continue;
            }
            self.pages.push(Page { name, saved: data_saver });
        }
        !self.pages.is_empty()
    }

    pub fn page_count(&self) -> usize {
        self.pages.len()
    }

    fn folder(&self, page: &Page) -> &'static str {
        if page.saved { "data-saver" } else { "data" }
    }

    /// `{"count":N,"pages":[{"index":0,"url":"…","fallback":"…"}…]}`
    pub fn write(&self, out: &mut Vec<u8>) {
        out.push(b'{');
        push_key(out, b"count");
        write_num(out, self.pages.len() as u64);
        out.push(b',');
        push_key(out, b"pages");
        out.push(b'[');
        for index in 0..self.pages.len() {
            if let Some(page) = self.pages.get(index) {
                if index > 0 {
                    out.push(b',');
                }
                out.push(b'{');
                push_key(out, b"index");
                write_num(out, index as u64);
                out.push(b',');
                push_key(out, b"url");
                self.write_url(out, self.base, page);
                out.push(b',');
                push_key(out, b"fallback");
                self.write_url(out, MIRROR, page);
                out.push(b'}');
            }
        }
        out.push(b']');
        out.push(b'}');
    }

    fn write_url(&self, out: &mut Vec<u8>, base: &str, page: &Page) {
        let mut buffer = [0u8; MAX_URL];
        let mut written = 0usize;
        let mut push = |text: &str| {
            for byte in text.as_bytes() {
                if written < buffer.len() {
                    buffer[written] = *byte;
                    written += 1;
                }
            }
        };
        push(base);
        if !base.ends_with('/') {
            push("/");
        }
        push(self.folder(page));
        push("/");
        push(self.hash);
        push("/");
        push(page.name);
        push_escaped(out, core::str::from_utf8(&buffer[..written]).unwrap_or(""));
    }
}

fn push_key(out: &mut Vec<u8>, key: &[u8]) {
    out.push(b'"');
    for byte in key {
        out.push(*byte);
    }
    out.push(b'"');
    out.push(b':');
}

fn write_num(out: &mut Vec<u8>, value: u64) {
    for byte in format_num(value).as_str().as_bytes() {
        out.push(*byte);
    }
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

    fn render(payload: &str, data_saver: bool) -> String {
        crate::vec::reset();
        let leaked: &'static str = Box::leak(payload.to_string().into_boxed_str());
        let json = Json::parse(leaked).expect("fixture parses");
        let mut chapter = Chapter::new();
        assert!(chapter.parse(1, &json, data_saver));
        let mut out = Vec::with_capacity(8 * 1024);
        chapter.write(&mut out);
        String::from_utf8(out.as_slice().to_vec()).unwrap_or_default()
    }

    const PAYLOAD: &str = r#"{
      "baseUrl": "https://cmdxd98sb0x3yprd.mangadex.network",
      "chapter": {
        "hash": "17be9c0b",
        "data": ["1-a.png", "2-b.png", "3-c.png"],
        "dataSaver": ["1-a.jpg"]
      }
    }"#;

    #[test]
    fn builds_absolute_page_urls_and_mirrors() {
        let json = render(PAYLOAD, false);
        assert!(json.contains("\"count\":3"));
        assert!(json.contains("\"url\":\"https://cmdxd98sb0x3yprd.mangadex.network/data/17be9c0b/1-a.png\""));
        assert!(json.contains("\"url\":\"https://cmdxd98sb0x3yprd.mangadex.network/data/17be9c0b/3-c.png\""));
        assert!(json.contains("\"fallback\":\"https://uploads.mangadex.org/data/17be9c0b/2-b.png\""));
        assert!(json.contains("\"index\":2"));
    }

    #[test]
    fn honours_the_data_saver_folder() {
        let json = render(PAYLOAD, true);
        assert!(json.contains("\"count\":1"));
        assert!(json.contains("/data-saver/17be9c0b/1-a.jpg"));
        assert!(json.contains("\"fallback\":\"https://uploads.mangadex.org/data-saver/17be9c0b/1-a.jpg\""));
    }

    #[test]
    fn rejects_incomplete_payloads() {
        crate::vec::reset();
        let broken = r#"{"baseUrl":"","chapter":{"hash":"h","data":["1.png"]}}"#;
        let leaked: &'static str = Box::leak(broken.to_string().into_boxed_str());
        let json = Json::parse(leaked).expect("fixture parses");
        let mut chapter = Chapter::new();
        assert!(!chapter.parse(1, &json, false));
        assert_eq!(chapter.page_count(), 0);
    }

    #[test]
    fn a_trailing_slash_on_the_base_is_not_doubled() {
        let json = render(r#"{"baseUrl":"https://node.example/","chapter":{"hash":"h","data":["1.png"]}}"#, false);
        assert!(json.contains("\"url\":\"https://node.example/data/h/1.png\""));
    }

    #[test]
    fn output_reparses_as_json() {
        let json = render(PAYLOAD, false);
        let leaked: &'static str = Box::leak(json.into_boxed_str());
        let parsed = Json::parse(leaked).expect("reader output must parse");
        assert_eq!(parsed.usize_path(1, "count"), 3);
    }
}
