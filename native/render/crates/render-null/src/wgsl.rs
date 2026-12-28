//! What a shader module's text says of its entry points: the locations each stage takes and gives. Enough for the rules
//! of WebGPU a pipeline is held to between its stages, its vertex buffers and its targets; it is no compiler, and reads
//! nothing of a function's body or of a type.
//!
//! The text is read once, when its module is made. What it can't read (a location that is no number, a text with no
//! entry point) is taken as right.

use alloc::string::String;
use alloc::vec::Vec;

use render_device::{RenderPipelineDesc, Topology};

use crate::rules::{limits, must, Checked, Rule};

/// The fragment stage's built-in inputs that take the place of a variable between the stages.
const COUNTED: [&str; 6] = [
    "front_facing",
    "sample_index",
    "sample_mask",
    "primitive_index",
    "subgroup_invocation_id",
    "subgroup_size",
];

/// What crosses one side of an entry point.
#[derive(Clone, Copy, Debug, Default)]
struct Crossing {
    /// Bit `n`: a variable at location `n`.
    locations: u64,
    /// The built-in values of [`COUNTED`].
    counted: u32,
    /// Whether a location is not known.
    unknown: bool,
}

impl Crossing {
    fn join(&mut self, other: Crossing) {
        self.locations |= other.locations;
        self.counted += other.counted;
        self.unknown |= other.unknown;
    }

    fn count(self) -> u32 {
        self.locations.count_ones()
    }

    /// Whether every location is below the most variables there may be.
    fn low(self) -> bool {
        self.locations >> limits::MAX_INTER_STAGE_SHADER_VARIABLES == 0
    }
}

/// One entry point. Its parameters' and its result's structures are named until the text is read whole.
#[derive(Debug)]
struct Entry {
    name: String,
    stage: String,
    input: Crossing,
    output: Crossing,
}

/// A shader module.
#[derive(Debug)]
pub(crate) struct Module {
    /// Whether it has any text: one with none does not compile.
    pub(crate) has_text: bool,
    entries: Vec<Entry>,
}

impl Module {
    pub(crate) fn of(text: &str) -> Self {
        Module {
            has_text: !text.trim().is_empty(),
            entries: Reader::read(text),
        }
    }

    /// The entry point `name` of `stage`; `None` where the module's are not known.
    fn entry(&self, name: &str, stage: &str) -> Checked<Option<&Entry>> {
        let found = self
            .entries
            .iter()
            .find(|entry| entry.name == name && entry.stage == stage);
        must(found.is_some() || self.entries.is_empty(), Rule::EntryPoint)?;
        Ok(found)
    }

    pub(crate) fn compute_check(&self, entry: &str) -> Checked {
        self.entry(entry, "compute").map(|_| ())
    }

    /// Whether the pipeline `desc` asks for goes with its stages.
    pub(crate) fn render_check(&self, desc: &RenderPipelineDesc<'_>) -> Checked {
        let Some(vertex) = self.entry(desc.vertex_entry, "vertex")? else {
            return Ok(());
        };
        let fed = desc
            .vertex_buffers
            .iter()
            .flat_map(|buffer| buffer.attributes)
            .fold(0u64, |fed, attribute| {
                fed | 1u64.checked_shl(attribute.location).unwrap_or(0)
            });
        must(vertex.input.locations & !fed == 0, Rule::VertexInputs)?;
        let most = limits::MAX_INTER_STAGE_SHADER_VARIABLES;
        let points = u32::from(desc.topology == Topology::PointList);
        must(
            vertex.output.low() && vertex.output.count() + points <= most,
            Rule::InterStageVariables,
        )?;
        let Some(name) = desc.fragment_entry else {
            return Ok(());
        };
        let Some(fragment) = self.entry(name, "fragment")? else {
            return Ok(());
        };
        must(
            fragment.input.low() && fragment.input.count() + fragment.input.counted <= most,
            Rule::InterStageVariables,
        )?;
        must(
            vertex.output.unknown || fragment.input.locations & !vertex.output.locations == 0,
            Rule::InterStageMatch,
        )?;
        let written = (0u32..)
            .zip(desc.color_targets)
            .filter(|(_, target)| target.write_mask != 0)
            .all(|(at, _)| fragment.output.locations >> at & 1 == 1);
        must(written || fragment.output.unknown, Rule::FragmentOutputs)
    }
}

/// Reads a text's structures and entry points, one token after another.
struct Reader<'a> {
    rest: &'a str,
}

impl<'a> Reader<'a> {
    fn read(text: &'a str) -> Vec<Entry> {
        let mut reader = Reader { rest: text };
        let mut structs: Vec<(&str, Crossing)> = Vec::new();
        // each with the types of its parameters and of its result
        let mut found: Vec<(Entry, Vec<&str>, Option<&str>)> = Vec::new();
        let mut stage = None;
        while let Some(token) = reader.next() {
            match token {
                "@" => {
                    if let Some(named @ ("vertex" | "fragment" | "compute")) = reader.next() {
                        stage = Some(named);
                    }
                }
                "struct" => {
                    if let (Some(name), Some("{")) = (reader.next(), reader.next()) {
                        let (crossing, _) = reader.members("}");
                        structs.push((name, crossing));
                    }
                }
                "fn" => {
                    let (Some(name), Some("(")) = (reader.next(), reader.next()) else {
                        continue;
                    };
                    let (input, takes) = reader.members(")");
                    let (output, gives) = reader.result();
                    if let Some(stage) = stage.take() {
                        let entry = Entry {
                            name: String::from(name),
                            stage: String::from(stage),
                            input,
                            output,
                        };
                        found.push((entry, takes, gives));
                    }
                }
                _ => {}
            }
        }
        let named = |name: &str| {
            structs
                .iter()
                .find(|(held, _)| *held == name)
                .map_or(Crossing::default(), |&(_, crossing)| crossing)
        };
        found
            .into_iter()
            .map(|(mut entry, takes, gives)| {
                for name in takes {
                    entry.input.join(named(name));
                }
                if let Some(name) = gives {
                    entry.output.join(named(name));
                }
                entry
            })
            .collect()
    }

    /// The members of a structure or the parameters of a function, up to `close`: what they are attributed with, and
    /// the first word of each one's type.
    fn members(&mut self, close: &str) -> (Crossing, Vec<&'a str>) {
        let (mut crossing, mut types) = (Crossing::default(), Vec::new());
        let mut depth = 0;
        while let Some(token) = self.next() {
            match token {
                _ if depth == 0 && token == close => break,
                "@" => self.attribute(&mut crossing),
                "(" | "<" | "[" => depth += 1,
                ")" | ">" | "]" => depth -= 1,
                ":" if depth == 0 => {
                    if let Some(name) = self.next() {
                        types.push(name);
                    }
                }
                _ => {}
            }
        }
        (crossing, types)
    }

    /// A function's result, up to its body: what it is attributed with, and the first word of its type.
    fn result(&mut self) -> (Crossing, Option<&'a str>) {
        let (mut crossing, mut name) = (Crossing::default(), None);
        while let Some(token) = self.next() {
            match token {
                "{" => break,
                "@" => self.attribute(&mut crossing),
                "-" | ">" => {}
                _ => {
                    name.get_or_insert(token);
                }
            }
        }
        (crossing, name)
    }

    /// One attribute, whose `@` was read.
    fn attribute(&mut self, crossing: &mut Crossing) {
        let name = self.next();
        if !self.rest_starts_with_open() {
            return;
        }
        let mut depth = 0;
        let mut first = None;
        let mut tokens = 0;
        while let Some(token) = self.next() {
            match token {
                "(" => depth += 1,
                ")" => depth -= 1,
                _ => {
                    first.get_or_insert(token);
                }
            }
            tokens += 1;
            if depth == 0 {
                break;
            }
        }
        match (name, first) {
            (Some("location"), Some(at)) => {
                let number = at.trim_end_matches(['u', 'i']).parse::<u32>().ok();
                match number.and_then(|at| 1u64.checked_shl(at)) {
                    // the number alone between its brackets
                    Some(bit) if tokens == 3 => crossing.locations |= bit,
                    _ => crossing.unknown = true,
                }
            }
            (Some("builtin"), Some(value)) if COUNTED.contains(&value) => crossing.counted += 1,
            _ => {}
        }
    }

    fn rest_starts_with_open(&mut self) -> bool {
        self.skip();
        self.rest.starts_with('(')
    }

    /// Passes over blanks and comments (a block comment holds others).
    fn skip(&mut self) {
        loop {
            self.rest = self.rest.trim_start();
            if self.rest.starts_with("//") {
                self.rest = self.rest.find('\n').map_or("", |end| &self.rest[end..]);
            } else if self.rest.starts_with("/*") {
                let mut depth = 0;
                let mut at = 0;
                let bytes = self.rest.as_bytes();
                while at < bytes.len() {
                    match bytes.get(at..at + 2) {
                        Some(b"/*") => {
                            depth += 1;
                            at += 2;
                        }
                        Some(b"*/") => {
                            depth -= 1;
                            at += 2;
                        }
                        _ => at += 1,
                    }
                    if depth == 0 {
                        break;
                    }
                }
                self.rest = self.rest.get(at..).unwrap_or("");
            } else {
                return;
            }
        }
    }

    /// The next word or sign.
    fn next(&mut self) -> Option<&'a str> {
        self.skip();
        let first = self.rest.chars().next()?;
        let word = |c: char| c == '_' || c.is_alphanumeric();
        let end = if word(first) {
            self.rest.find(|c| !word(c)).unwrap_or(self.rest.len())
        } else {
            first.len_utf8()
        };
        let (token, rest) = self.rest.split_at(end);
        self.rest = rest;
        Some(token)
    }
}
