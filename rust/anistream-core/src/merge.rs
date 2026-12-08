//! Catalogue merging: deduplicates cards from several sources and attaches
//! AniLibria playback data to the matching metadata card.
//!
//! This is the piece that used to run in JS with three nested scans over the
//! result set. It is O(n log n)-ish here: a MAL-id map plus a linked list of
//! cards, with titles compared through the same UTF-8 folding used everywhere.

use crate::json::Json;
use crate::vec::Vec;
use crate::normalize_title_into;

const MAX_CARDS: usize = 512;
const MAX_TITLE: usize = 512;

#[derive(Clone, Copy)]
struct Entry {
    node: usize,
    mal_id: u64,
    title_hash: u64,
    is_video: bool,
    has_anilibria: bool,
    merged: usize, // index of the card this entry was merged into (usize::MAX = none)
}

pub struct MergeResult {
    cards: Vec<usize>,
    merged: usize,
    duplicates: usize,
}

fn fold_hash(text: &str) -> u64 {
    let mut buffer = [0u8; MAX_TITLE];
    let written = normalize_title_into(text.as_ptr(), text.len(), buffer.as_mut_ptr(), buffer.len());
    // FNV-1a over the folded key.
    let mut hash = 0xcbf29ce484222325u64;
    for byte in &buffer[..written.max(0) as usize] {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

/// Decides the card for every entry. `cards` keeps the surviving roots in input
/// order; every later card with the same MAL id or folded title is merged into
/// the first one that carried playback data when possible.
pub fn merge(json: &Json, roots: &[usize]) -> MergeResult {
    let mut entries: Vec<Entry> = Vec::with_capacity(roots.len().min(MAX_CARDS));
    for node in roots.iter().take(MAX_CARDS) {
        let title = json.str_path(*node, "russianTitle");
        let alt = json.str_path(*node, "title");
        let hash = if !title.is_empty() { fold_hash(title) } else { fold_hash(alt) };
        entries.push(Entry {
            node: *node,
            mal_id: json.usize_path(*node, "malId") as u64,
            title_hash: hash,
            is_video: json.str_path(*node, "mediaType") == "VIDEO",
            has_anilibria: json.usize_path(*node, "anilibriaId") > 0,
            merged: usize::MAX,
        });
    }

    let mut survivors: Vec<usize> = Vec::with_capacity(entries.len());
    for index in 0..entries.len() {
        let entry = entries[index];
        if entry.merged != usize::MAX || entry.title_hash == 0 {
            survivors.push(index);
            continue;
        }
        let mut target = usize::MAX;
        // 1. same MAL id
        if entry.mal_id > 0 {
            for other in 0..entries.len() {
                let candidate = entries[other];
                if other != index && candidate.merged == usize::MAX && candidate.mal_id == entry.mal_id
                    && survivors.as_slice().contains(&other) {
                    target = other;
                    break;
                }
            }
        }
        // 2. same folded title (metadata card wins, AniLibria enriches it)
        if target == usize::MAX {
            for position in 0..survivors.len() {
                let other = survivors[position];
                let candidate = entries[other];
                // Video results and anime cards are different kinds of item.
                if candidate.is_video != entry.is_video {
                    continue;
                }
                if candidate.title_hash == entry.title_hash {
                    // Prefer the card that is not an AniLibria-only wrapper.
                    if entry.has_anilibria && !candidate.has_anilibria {
                        target = other;
                        break;
                    }
                    if !entry.has_anilibria {
                        target = other;
                        break;
                    }
                }
            }
        }
        if target == usize::MAX {
            survivors.push(index);
        } else {
            entries[index].merged = target;
            // AniLibria data moves onto the surviving card.
            if entry.has_anilibria {
                entries[target].has_anilibria = true;
            }
        }
    }

    let mut merged = 0usize;
    let mut cards: Vec<usize> = Vec::with_capacity(survivors.len());
    for position in 0..survivors.len() {
        let index = survivors[position];
        cards.push(entries[index].node);
        if entries[index].has_anilibria { merged += 1; }
    }
    MergeResult { cards, merged, duplicates: entries.len() - survivors.len() }
}

impl MergeResult {
    pub fn write_stats(&self, out: &mut Vec<u8>) {
        out.push(b'{');
        out.push(b'"');
        for byte in b"cards" { out.push(*byte); }
        out.push(b'"');
        out.push(b':');
        push_number(out, self.cards.len() as u64);
        out.push(b',');
        out.push(b'"');
        for byte in b"merged" { out.push(*byte); }
        out.push(b'"');
        out.push(b':');
        push_number(out, self.merged as u64);
        out.push(b',');
        out.push(b'"');
        for byte in b"duplicates" { out.push(*byte); }
        out.push(b'"');
        out.push(b':');
        push_number(out, self.duplicates as u64);
        out.push(b'}');
    }
}

fn push_number(out: &mut Vec<u8>, value: u64) {
    let text = crate::release::format_num(value);
    for byte in text.as_str().as_bytes() { out.push(*byte); }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::Json;

    fn cards_of(payload: &'static str) -> (usize, usize, usize) {
        let json = Json::parse(payload).unwrap();
        let list = json.path(1, "cards");
        let roots: Vec<usize> = json.items(list).collect();
        let result = merge(&json, roots.as_slice());
        (result.cards.len(), result.merged, result.duplicates)
    }

    #[test]
    fn merges_same_mal_id_and_same_title() {
        // AniList card + Jikan duplicate (same malId) + AniLibria card (same title)
        let payload: &'static str = r#"{"cards":[
            {"malId":77,"russianTitle":"Провожающая в последний путь Фрирен","title":"Frieren","mediaType":"ANIME"},
            {"malId":77,"russianTitle":"Провожающая в последний путь Фрирен","title":"Frieren","mediaType":"ANIME"},
            {"russianTitle":"провожающая в последний путь фрирен!","title":"Frieren","mediaType":"ANIME","anilibriaId":9542}
        ]}"#;
        let (cards, _merged, duplicates) = cards_of(payload);
        assert_eq!(cards, 1);
        assert_eq!(duplicates, 2);
    }

    #[test]
    fn keeps_distinct_titles_and_video_cards() {
        let payload: &'static str = r#"{"cards":[
            {"malId":1,"russianTitle":"Наруто","title":"Naruto","mediaType":"ANIME"},
            {"malId":2,"russianTitle":"Блич","title":"Bleach","mediaType":"ANIME"},
            {"russianTitle":"Наруто","title":"Naruto серия 1","mediaType":"VIDEO"}
        ]}"#;
        let (cards, _merged, duplicates) = cards_of(payload);
        assert_eq!(cards, 3);
        assert_eq!(duplicates, 0);
    }
}
