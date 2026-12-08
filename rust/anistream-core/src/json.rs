//! Minimal JSON parser and writer helpers.
//!
//! The wasm build is no_std without an allocator, so this parser is zero-copy:
//! it produces a small flat tree of spans into the original input buffer. That
//! is all the catalogue/player logic needs (read ids, titles, hls links) and it
//! keeps the module tiny instead of pulling in serde.

use crate::vec::Vec;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Null,
    Bool,
    Number,
    String,
    Array,
    Object,
}

#[derive(Clone, Copy, Debug)]
pub struct Node {
    pub kind: Kind,
    pub start: usize,
    pub end: usize,
    /// First child / next sibling indices into the node arena (0 = none).
    pub first: usize,
    pub next: usize,
}

pub struct Json {
    pub nodes: Vec<Node>,
    source: &'static str,
}

pub const NONE: usize = 0;

impl Json {
    pub fn parse(source: &'static str) -> Option<Json> {
        let mut parser = Json { nodes: Vec::with_capacity(source.len() / 8 + 32), source };
        parser.nodes.push(Node { kind: Kind::Null, start: 0, end: 0, first: NONE, next: NONE });
        let mut index = 0usize;
        skip_ws(source, &mut index);
        let _root = parser.value(&mut index)?;
        if parser.truncated() {
            return None;
        }
        Some(Json { nodes: parser.nodes, source })
    }

    fn value(&mut self, index: &mut usize) -> Option<usize> {
        let source = self.source;
        skip_ws(source, index);
        let byte = *source.as_bytes().get(*index)?;
        match byte {
            b'{' => self.object(index),
            b'[' => self.array(index),
            b'"' => self.string(index),
            b't' | b'f' => self.literal(index),
            b'n' => self.literal(index),
            b'-' | b'0'..=b'9' => self.number(index),
            _ => None,
        }
    }

    fn push(&mut self, kind: Kind, start: usize, end: usize) -> usize {
        self.nodes.push(Node { kind, start, end, first: NONE, next: NONE });
        self.nodes.len() - 1
    }

    /// True when the node arena overflowed its slab: the tree is incomplete and
    /// must be treated as invalid instead of yielding half-parsed data.
    fn truncated(&self) -> bool {
        // When the slab cannot grow any further, `cap` stays at what was
        // allocated; a push beyond it was silently dropped.
        self.nodes.is_full()
    }

    fn object(&mut self, index: &mut usize) -> Option<usize> {
        let source = self.source;
        let start = *index;
        *index += 1;
        let node = self.push(Kind::Object, start, start);
        let mut last = NONE;
        loop {
            skip_ws(source, index);
            match source.as_bytes().get(*index)? {
                b'}' => { *index += 1; break; }
                b',' => { *index += 1; continue; }
                b'"' => {
                    let key = self.string(index)?;
                    skip_ws(source, index);
                    if source.as_bytes().get(*index)? != &b':' { return None; }
                    *index += 1;
                    let value = self.value(index)?;
                    // Key node's `first` points at its value.
                    self.nodes[key].first = value;
                    if last == NONE { self.nodes[node].first = key; } else { self.nodes[last].next = key; }
                    last = key;
                }
                _ => return None,
            }
        }
        self.nodes[node].end = *index;
        Some(node)
    }

    fn array(&mut self, index: &mut usize) -> Option<usize> {
        let source = self.source;
        let start = *index;
        *index += 1;
        let node = self.push(Kind::Array, start, start);
        let mut last = NONE;
        loop {
            skip_ws(source, index);
            match source.as_bytes().get(*index)? {
                b']' => { *index += 1; break; }
                b',' => { *index += 1; continue; }
                _ => {
                    let value = self.value(index)?;
                    if last == NONE { self.nodes[node].first = value; } else { self.nodes[last].next = value; }
                    last = value;
                }
            }
        }
        self.nodes[node].end = *index;
        Some(node)
    }

    fn string(&mut self, index: &mut usize) -> Option<usize> {
        let source = self.source;
        let start = *index;
        *index += 1;
        loop {
            match source.as_bytes().get(*index)? {
                b'\\' => { *index += 2; }
                b'"' => { *index += 1; break; }
                _ => { *index += 1; }
            }
        }
        Some(self.push(Kind::String, start + 1, *index - 1))
    }

    fn literal(&mut self, index: &mut usize) -> Option<usize> {
        let source = self.source;
        let start = *index;
        while let Some(byte) = source.as_bytes().get(*index) {
            if byte.is_ascii_alphanumeric() { *index += 1; } else { break; }
        }
        let text = &source[start..*index];
        let kind = if text == "null" { Kind::Null } else if text == "true" || text == "false" { Kind::Bool } else { return None };
        Some(self.push(kind, start, *index))
    }

    fn number(&mut self, index: &mut usize) -> Option<usize> {
        let source = self.source;
        let start = *index;
        while let Some(byte) = source.as_bytes().get(*index) {
            match byte {
                b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9' => { *index += 1; }
                _ => break,
            }
        }
        Some(self.push(Kind::Number, start, *index))
    }

    // ---- read helpers ----

    pub fn kind(&self, node: usize) -> Kind {
        self.nodes.get(node).map(|entry| entry.kind).unwrap_or(Kind::Null)
    }

    /// Raw (still escaped) text of a string/number node.
    pub fn raw(&self, node: usize) -> &'static str {
        match self.nodes.get(node) {
            Some(entry) => &self.source[entry.start..entry.end],
            None => "",
        }
    }

    /// Object member by key (0 when missing).
    pub fn get(&self, object: usize, key: &str) -> usize {
        if self.kind(object) != Kind::Object { return NONE; }
        // Node 0 is the null sentinel and a missing key also resolves to 0, so
        // every lookup is bounds-checked: a truncated list (the node arena is a
        // fixed slab) must not index past its end.
        let mut child = self.node(object).map(|entry| entry.first).unwrap_or(NONE);
        while let Some(entry) = self.node(child) {
            if entry.kind == Kind::String && self.raw(child).eq_ignore_ascii_case(key) {
                return entry.first;
            }
            if entry.next == child { break; }
            child = entry.next;
        }
        NONE
    }

    fn node(&self, index: usize) -> Option<&Node> {
        if index == NONE { return None; }
        self.nodes.get(index)
    }

    /// Follows a path like "name.main"; returns 0 when any step is missing.
    pub fn path(&self, start: usize, path: &str) -> usize {
        let mut node = start;
        for part in path.split('.') {
            if node == NONE { return NONE; }
            node = self.get(node, part);
        }
        node
    }

    pub fn items(&self, array: usize) -> ChildIter<'_> {
        if self.kind(array) != Kind::Array {
            return ChildIter { json: self, next: NONE };
        }
        ChildIter { json: self, next: self.nodes[array].first }
    }

    pub fn str_at(&self, node: usize) -> &'static str {
        if node == NONE { "" } else { self.raw(node) }
    }

    pub fn str_path(&self, start: usize, path: &str) -> &'static str {
        self.str_at(self.path(start, path))
    }

    pub fn num_path(&self, start: usize, path: &str) -> f64 {
        let node = self.path(start, path);
        if node == NONE { return 0.0; }
        self.raw(node).parse::<f64>().unwrap_or(0.0)
    }

    pub fn usize_path(&self, start: usize, path: &str) -> usize {
        let node = self.path(start, path);
        if node == NONE { return 0; }
        self.raw(node).parse::<usize>().unwrap_or(0)
    }

    pub fn truthy(&self, node: usize) -> bool {
        match self.kind(node) {
            Kind::Bool => self.raw(node) == "true",
            Kind::Number => self.raw(node).parse::<f64>().unwrap_or(0.0) != 0.0,
            Kind::String => !self.raw(node).is_empty(),
            _ => false,
        }
    }
}

pub struct ChildIter<'a> {
    json: &'a Json,
    next: usize,
}

impl<'a> Iterator for ChildIter<'a> {
    type Item = usize;
    fn next(&mut self) -> Option<usize> {
        if self.next == NONE { return None; }
        let current = self.next;
        self.next = self.json.nodes[current].next;
        Some(current)
    }
}

fn skip_ws(source: &str, index: &mut usize) {
    while let Some(byte) = source.as_bytes().get(*index) {
        if byte.is_ascii_whitespace() { *index += 1; } else { break; }
    }
}

// ---- writing ----

/// Escapes a string into `out`, returning the number of bytes written.
pub fn write_escaped(text: &str, out: &mut [u8]) -> usize {
    let mut written = 0usize;
    for byte in text.as_bytes() {
        let needs_escape = matches!(byte, b'"' | b'\\' | b'\n' | b'\r' | b'\t') || *byte < 0x20;
        if needs_escape {
            if written + 2 > out.len() { break; }
            out[written] = b'\\';
            out[written + 1] = match byte {
                b'"' => b'"',
                b'\\' => b'\\',
                b'\n' => b'n',
                b'\r' => b'r',
                b'\t' => b't',
                _ => b'?',
            };
            written += 2;
        } else {
            if written + 1 > out.len() { break; }
            out[written] = *byte;
            written += 1;
        }
    }
    written
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_nested_objects_and_arrays() {
        let source: &'static str = r#"{"id":9542,"name":{"main":"Фрирен","english":"Frieren"},"episodes":[{"ordinal":1,"hls_720":"https://cdn/1.m3u8"},{"ordinal":2}],"adult":false}"#;
        let json = Json::parse(source).unwrap();
        let root = 1;
        assert_eq!(json.usize_path(root, "id"), 9542);
        assert_eq!(json.str_path(root, "name.main"), "Фрирен");
        assert_eq!(json.str_path(root, "name.english"), "Frieren");
        assert_eq!(json.kind(json.path(root, "adult")), Kind::Bool);
        assert!(!json.truthy(json.path(root, "adult")));
        let episodes = json.path(root, "episodes");
        let list: Vec<usize> = json.items(episodes).collect();
        assert_eq!(list.len(), 2);
        assert_eq!(json.usize_path(list[0], "ordinal"), 1);
        assert_eq!(json.str_path(list[0], "hls_720"), "https://cdn/1.m3u8");
        assert_eq!(json.usize_path(list[1], "ordinal"), 2);
    }

    #[test]
    fn handles_escapes_and_missing_keys() {
        let source: &'static str = r#"{"t":"a \"quoted\" name","n":null}"#;
        let json = Json::parse(source).unwrap();
        assert_eq!(json.raw(json.path(1, "t")), "a \\\"quoted\\\" name");
        assert_eq!(json.path(1, "nope"), NONE);
        assert_eq!(json.kind(json.path(1, "n")), Kind::Null);
    }

    #[test]
    fn escapes_output() {
        let mut buffer = [0u8; 64];
        let written = write_escaped("a\"b\\c\nd", &mut buffer);
        assert_eq!(&buffer[..written], b"a\\\"b\\\\c\\nd");
    }
}
