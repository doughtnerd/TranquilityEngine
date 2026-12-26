//! Chunks: WGSL modules with declared inputs and outputs (task D2; `api-and-models.md` sections 6.1 and 6.2).
//!
//! A [`Chunk`] is a named piece of WGSL that says what it **gives** (its outputs: the module-scope names it declares,
//! `fn`, `struct`, `const`, `override`, `var`, `alias`) and what it **needs** (its inputs: names some other chunk
//! gives). A [`Chunks`] set is checked once, when it is made:
//!
//! - every chunk's outputs are what its text declares at module scope, no more and no fewer (the text is scanned, both
//!   branches of a conditional alike), so a declaration never surprises its users;
//! - every output is given by one chunk only;
//! - every input is some chunk's output.
//!
//! A shader names the inputs its template needs, and [`Chunks::closure`] gives the chunks that provide them, with what
//! those need in turn, in a deterministic order (depth first over the inputs in the order they are listed; a chunk
//! once). WGSL's module-scope declarations may come in any order, so the order only fixes the bytes; the variant
//! composer (`crate::variant`) includes them in it. Chunks still use the composer's `#ifdef` and `#define`; `#include`
//! is left to the closure.

use alloc::borrow::Cow;
use alloc::string::String;
use alloc::vec::Vec;

use crate::compose::{is_module_name, Includes};
use crate::layout::is_identifier;

/// One chunk.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Chunk {
    pub name: Cow<'static, str>,
    pub text: Cow<'static, str>,
    pub inputs: Vec<Cow<'static, str>>,
    pub outputs: Vec<Cow<'static, str>>,
}

impl Chunk {
    /// A chunk of static text (an engine file, `include_str!`).
    pub fn new(
        name: &'static str,
        text: &'static str,
        inputs: &[&'static str],
        outputs: &[&'static str],
    ) -> Self {
        Chunk {
            name: Cow::Borrowed(name),
            text: Cow::Borrowed(text),
            inputs: inputs.iter().map(|s| Cow::Borrowed(*s)).collect(),
            outputs: outputs.iter().map(|s| Cow::Borrowed(*s)).collect(),
        }
    }

    /// A chunk of owned text (generated, or registered at load).
    pub fn owned(name: String, text: String, inputs: Vec<String>, outputs: Vec<String>) -> Self {
        Chunk {
            name: Cow::Owned(name),
            text: Cow::Owned(text),
            inputs: inputs.into_iter().map(Cow::Owned).collect(),
            outputs: outputs.into_iter().map(Cow::Owned).collect(),
        }
    }

    /// Whether it gives `name`.
    pub fn gives(&self, name: &str) -> bool {
        self.outputs.iter().any(|o| o == name)
    }
}

/// Why a set of chunks is refused, or a closure cannot be made.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ChunkError {
    /// A chunk's name is not a module name.
    BadName(String),
    /// Two chunks with one name.
    DuplicateChunk(String),
    /// A declared input or output that is not an identifier.
    BadSymbol { chunk: String, symbol: String },
    /// A declared output the text does not declare at module scope.
    NotDeclared { chunk: String, symbol: String },
    /// A module-scope declaration of the text that is not a declared output: its name and line.
    Undeclared {
        chunk: String,
        symbol: String,
        line: u32,
    },
    /// Two chunks give one name.
    GivenTwice {
        symbol: String,
        first: String,
        again: String,
    },
    /// An input no chunk gives; `chunk` is who needs it (empty for a closure's own inputs).
    Missing { chunk: String, symbol: String },
}

impl core::fmt::Display for ChunkError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            ChunkError::BadName(name) => write!(f, "`{name}` is not a module name"),
            ChunkError::DuplicateChunk(name) => write!(f, "two chunks are named `{name}`"),
            ChunkError::BadSymbol { chunk, symbol } => {
                write!(f, "{chunk}: `{symbol}` is not an identifier")
            }
            ChunkError::NotDeclared { chunk, symbol } => {
                write!(
                    f,
                    "{chunk}: says it gives `{symbol}`, but declares no `{symbol}`"
                )
            }
            ChunkError::Undeclared {
                chunk,
                symbol,
                line,
            } => write!(
                f,
                "{chunk}:{line}: declares `{symbol}`, which is not among its outputs"
            ),
            ChunkError::GivenTwice {
                symbol,
                first,
                again,
            } => write!(f, "`{symbol}` is given by both {first} and {again}"),
            ChunkError::Missing { chunk, symbol } if chunk.is_empty() => {
                write!(f, "no chunk gives `{symbol}`")
            }
            ChunkError::Missing { chunk, symbol } => {
                write!(f, "{chunk}: needs `{symbol}`, which no chunk gives")
            }
        }
    }
}

/// A checked set of chunks.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Chunks {
    chunks: Vec<Chunk>,
}

impl Chunks {
    /// The set of `chunks`, checked (the module notes).
    pub fn new(chunks: Vec<Chunk>) -> Result<Self, ChunkError> {
        for (i, chunk) in chunks.iter().enumerate() {
            if !is_module_name(&chunk.name) {
                return Err(ChunkError::BadName(chunk.name.clone().into_owned()));
            }
            if chunks[..i].iter().any(|c| c.name == chunk.name) {
                return Err(ChunkError::DuplicateChunk(chunk.name.clone().into_owned()));
            }
            for symbol in chunk.inputs.iter().chain(&chunk.outputs) {
                if !is_identifier(symbol) {
                    return Err(ChunkError::BadSymbol {
                        chunk: chunk.name.clone().into_owned(),
                        symbol: symbol.clone().into_owned(),
                    });
                }
            }
            let declared = declarations(&chunk.text);
            for output in &chunk.outputs {
                if !declared.iter().any(|(name, _)| name == output) {
                    return Err(ChunkError::NotDeclared {
                        chunk: chunk.name.clone().into_owned(),
                        symbol: output.clone().into_owned(),
                    });
                }
            }
            if let Some((name, line)) = declared.iter().find(|(name, _)| !chunk.gives(name)) {
                return Err(ChunkError::Undeclared {
                    chunk: chunk.name.clone().into_owned(),
                    symbol: String::from(*name),
                    line: *line,
                });
            }
            for output in &chunk.outputs {
                if let Some(first) = chunks[..i].iter().find(|c| c.gives(output)) {
                    return Err(ChunkError::GivenTwice {
                        symbol: output.clone().into_owned(),
                        first: first.name.clone().into_owned(),
                        again: chunk.name.clone().into_owned(),
                    });
                }
            }
        }
        for chunk in &chunks {
            for input in &chunk.inputs {
                if !chunks.iter().any(|c| c.gives(input)) {
                    return Err(ChunkError::Missing {
                        chunk: chunk.name.clone().into_owned(),
                        symbol: input.clone().into_owned(),
                    });
                }
            }
        }
        Ok(Chunks { chunks })
    }

    /// The chunks, in the order given.
    pub fn chunks(&self) -> &[Chunk] {
        &self.chunks
    }

    /// The chunk named `name`.
    pub fn get(&self, name: &str) -> Option<&Chunk> {
        self.chunks.iter().find(|c| c.name == name)
    }

    /// The chunk that gives `symbol`, by index.
    pub fn giver(&self, symbol: &str) -> Option<usize> {
        self.chunks.iter().position(|c| c.gives(symbol))
    }

    /// The chunks that give `inputs` and what they need in turn, by index: each chunk after the chunks giving its
    /// inputs (where there is no cycle), each once, depth first over the inputs in their order.
    pub fn closure<S: AsRef<str>>(&self, inputs: &[S]) -> Result<Vec<usize>, ChunkError> {
        let mut order = Vec::new();
        let mut seen = alloc::vec![false; self.chunks.len()];
        for input in inputs {
            let input = input.as_ref();
            let Some(giver) = self.giver(input) else {
                return Err(ChunkError::Missing {
                    chunk: String::new(),
                    symbol: String::from(input),
                });
            };
            self.visit(giver, &mut seen, &mut order);
        }
        Ok(order)
    }

    fn visit(&self, index: usize, seen: &mut [bool], order: &mut Vec<usize>) {
        if seen[index] {
            return;
        }
        seen[index] = true;
        for input in &self.chunks[index].inputs {
            // Checked in `new`: every input has a giver.
            if let Some(giver) = self.giver(input) {
                self.visit(giver, seen, order);
            }
        }
        order.push(index);
    }
}

impl Includes for Chunks {
    fn source(&self, name: &str) -> Option<&str> {
        self.get(name).map(|c| &*c.text)
    }
}

/// The module-scope declarations of `text`: each name and its 1-based line, in text order, each name once. Comments
/// and directive lines are skipped; a declaration is a line at brace and parenthesis depth 0 whose first word, after
/// any attributes, is `fn`, `struct`, `const`, `override`, `var` (with or without `<...>`) or `alias`.
pub fn declarations(text: &str) -> Vec<(&str, u32)> {
    let mut out: Vec<(&str, u32)> = Vec::new();
    let mut depth: i32 = 0;
    let mut in_block = 0u32;
    for (index, line) in text.lines().enumerate() {
        let number = index as u32 + 1;
        let trimmed = line.trim_start();
        if in_block == 0 && depth == 0 && !trimmed.starts_with('#') {
            if let Some(name) = declared_name(trimmed) {
                if !out.iter().any(|(n, _)| *n == name) {
                    out.push((name, number));
                }
            }
        }
        if trimmed.starts_with('#') {
            continue;
        }
        // Track depth and block comments over the line.
        let bytes = line.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if in_block > 0 {
                if bytes[i] == b'*' && bytes.get(i + 1) == Some(&b'/') {
                    in_block -= 1;
                    i += 2;
                    continue;
                }
                if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'*') {
                    in_block += 1;
                    i += 2;
                    continue;
                }
                i += 1;
                continue;
            }
            match bytes[i] {
                b'/' if bytes.get(i + 1) == Some(&b'/') => break,
                b'/' if bytes.get(i + 1) == Some(&b'*') => {
                    in_block += 1;
                    i += 1;
                }
                b'{' | b'(' => depth += 1,
                b'}' | b')' => depth -= 1,
                _ => {}
            }
            i += 1;
        }
    }
    out
}

/// The name a module-scope line declares, if it declares one.
fn declared_name(line: &str) -> Option<&str> {
    let mut rest = line;
    // Attributes: `@name` or `@name(...)`, any number.
    loop {
        rest = rest.trim_start();
        let Some(after) = rest.strip_prefix('@') else {
            break;
        };
        let end = after
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
            .unwrap_or(after.len());
        let mut tail = &after[end..];
        if let Some(args) = tail.strip_prefix('(') {
            let close = args.find(')')?;
            tail = &args[close + 1..];
        }
        rest = tail;
    }
    let word_end = rest
        .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .unwrap_or(rest.len());
    let (word, mut tail) = rest.split_at(word_end);
    match word {
        "fn" | "struct" | "const" | "override" | "alias" => {}
        "var" => {
            if let Some(after) = tail.strip_prefix('<') {
                tail = &after[after.find('>')? + 1..];
            }
        }
        _ => return None,
    }
    let tail = tail.trim_start();
    let end = tail
        .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .unwrap_or(tail.len());
    (end > 0).then(|| &tail[..end])
}
