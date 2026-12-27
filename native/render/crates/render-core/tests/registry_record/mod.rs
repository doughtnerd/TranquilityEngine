//! A writer of the registry's record (`render_core::passes::kinds::registry::record`) for the tests that register
//! through it, as the host's writer does (`src/engine/render/core/frame/shaderRegistry.ts`): the words, then the
//! text their offsets name.
#![allow(dead_code)]

use render_core::passes::kinds::registry::record::{self, entry_word, word};

/// One code entry.
pub struct Entry {
    slot: String,
    text: String,
    models: u32,
    layer: u32,
    reads: String,
    source: String,
    line: u32,
}

impl Entry {
    pub fn new(slot: &str, text: &str) -> Entry {
        Entry {
            slot: slot.to_owned(),
            text: text.to_owned(),
            models: 0,
            layer: 0,
            reads: String::new(),
            source: String::new(),
            line: 0,
        }
    }

    pub fn models(mut self, models: u32) -> Entry {
        self.models = models;
        self
    }

    pub fn layer(mut self, layer: u32) -> Entry {
        self.layer = layer;
        self
    }

    /// The context fields it reads, separated by commas.
    pub fn reads(mut self, reads: &str) -> Entry {
        self.reads = reads.to_owned();
        self
    }

    pub fn source(mut self, source: &str, line: u32) -> Entry {
        self.source = source.to_owned();
        self.line = line;
        self
    }
}

/// A record being written.
pub struct Record {
    kind: u32,
    id: u32,
    model: u32,
    name: String,
    owner: String,
    keywords: Vec<String>,
    entries: Vec<Entry>,
}

impl Record {
    /// A shader of `id` named `name`, its code `owner`'s.
    pub fn shader(id: u32, name: &str, owner: &str) -> Record {
        Record {
            kind: record::KIND_SHADER,
            id,
            model: 0,
            name: name.to_owned(),
            owner: owner.to_owned(),
            keywords: Vec::new(),
            entries: Vec::new(),
        }
    }

    /// A plugin of `owner` behind `feature` (empty: none).
    pub fn plugin(feature: &str, owner: &str) -> Record {
        Record {
            kind: record::KIND_PLUGIN,
            id: 0,
            model: 0,
            name: feature.to_owned(),
            owner: owner.to_owned(),
            keywords: Vec::new(),
            entries: Vec::new(),
        }
    }

    pub fn model(mut self, model: u32) -> Record {
        self.model = model;
        self
    }

    pub fn keyword(mut self, keyword: &str) -> Record {
        self.keywords.push(keyword.to_owned());
        self
    }

    pub fn entry(mut self, entry: Entry) -> Record {
        self.entries.push(entry);
        self
    }

    /// The record's bytes.
    pub fn bytes(&self) -> Vec<u8> {
        let words = record::HEADER_WORDS as usize
            + self.keywords.len() * record::KEYWORD_WORDS as usize
            + self.entries.len() * record::ENTRY_WORDS as usize;
        let mut head = vec![0u32; words];
        let mut tail: Vec<u8> = Vec::new();
        let mut put = |text: &str| -> (u32, u32) {
            let at = (words * 4 + tail.len()) as u32;
            tail.extend_from_slice(text.as_bytes());
            (at, text.len() as u32)
        };
        head[word::VERSION as usize] = record::VERSION;
        head[word::KIND as usize] = self.kind;
        head[word::ID as usize] = self.id;
        head[word::MODEL as usize] = self.model;
        (head[word::NAME as usize], head[word::NAME_LEN as usize]) = put(&self.name);
        (head[word::OWNER as usize], head[word::OWNER_LEN as usize]) = put(&self.owner);
        head[word::KEYWORDS as usize] = self.keywords.len() as u32;
        head[word::ENTRIES as usize] = self.entries.len() as u32;
        let mut at = record::HEADER_WORDS as usize;
        for keyword in &self.keywords {
            (head[at], head[at + 1]) = put(keyword);
            at += record::KEYWORD_WORDS as usize;
        }
        for entry in &self.entries {
            let mut pair = |offset: u32, text: &str| {
                let (place, len) = put(text);
                head[at + offset as usize] = place;
                head[at + offset as usize + 1] = len;
            };
            pair(entry_word::SLOT, &entry.slot);
            pair(entry_word::TEXT, &entry.text);
            pair(entry_word::READS, &entry.reads);
            pair(entry_word::SOURCE, &entry.source);
            head[at + entry_word::MODELS as usize] = entry.models;
            head[at + entry_word::LAYER as usize] = entry.layer;
            head[at + entry_word::LINE as usize] = entry.line;
            at += record::ENTRY_WORDS as usize;
        }
        let mut bytes: Vec<u8> = head.iter().flat_map(|word| word.to_le_bytes()).collect();
        bytes.extend_from_slice(&tail);
        bytes
    }
}
