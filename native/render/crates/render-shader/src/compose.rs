//! The composer, version 0 (task C5; `api-and-models.md` sections 6.2 and 6.4): one root module's text, the defines
//! of a variant and the modules it may include, in; one WGSL text, its line map and its hash, out.
//!
//! # Directives
//!
//! A directive is a line whose first character that is not a space or a tab is `#` (WGSL has no `#`, so no WGSL line
//! is mistaken for one). It is alone on its line; a trailing `// comment` is allowed. The directive lines and the lines
//! of branches not taken are left out of the text given out; the line map says where every line given out came from.
//!
//! - `#include <name>`: the module `name` (a pack name: `common/view`, no `.wgsl`), **once per composition**: a module
//!   included again, from anywhere, adds nothing (a diamond gives each module once). Including a module that is being
//!   included (a cycle) and naming a module the source does not have are errors at the `#include` line.
//! - `#include <name>[count]`, the **unrolled include** (section 6.4; task D2): the module `name` `count` times in a
//!   row (`count` an integer or a define's name, 0 to [`UNROLL_MOST`]), each copy with every [`UNROLL_INDEX`] of its
//!   text written as the copy's index from 0 (in its directives too: `#ifdef LIGHT{X}`). It is given every time it is
//!   asked for (not once per composition), and each copy's lines map to the module's own. The frame's templates loop
//!   over the view's lights (section 6.3); this is for a feature that unrolls the loop where a measurement says so.
//! - `#define NAME [value]`: `value` is an integer (decimal, or hexadecimal after `0x`; 1 when left out). Defines
//!   live in one table for the whole composition, so a define made in an included module holds after the `#include`.
//!   Defining a name again with the same value is allowed; with another value it is an error (the variant's own
//!   defines count as earlier definitions).
//! - `#ifdef NAME`, `#ifndef NAME`, `#if <condition>`, `#elif <condition>`, `#else`, `#endif`: nested freely; each
//!   file closes what it opens. The condition is [`crate::expr`]'s: a name that is not defined is an error where its
//!   value is needed. Lines inside a branch not taken are not read, except to pair conditionals: a `#define` or an
//!   `#include` there does nothing, and its argument is not checked.
//!
//! Where section 6.4 is silent, the plainest form was chosen: **defines are not substituted into WGSL text** (they
//! select lines; a value a shader needs is written as a WGSL `const` in a branch), there is no `#undef`, and no
//! arithmetic in conditions. The one substitution is the unrolled include's index.
//!
//! # Slots
//!
//! A line `//@slot <name>` (section 6.2) must name a slot of [`crate::slots::SLOTS`] (the table of `slots.ts`). It
//! stays in the text, a comment; composer v0 puts no contribution there (task D2 does).
//!
//! # Out
//!
//! Every text read is normalised first ([`crate::text::normalise`]: `\n` line endings, no byte-order mark) and every
//! line given out ends with `\n`, so the output, and the hash of it that keys the pipeline cache (section 6.5), are the
//! same bytes on every platform and every run: no hash map, no clock, no address is read. The output then passes the
//! composer's own check ([`crate::check`]), whose fault is reported at the source file and line.
//!
//! **Not a per-frame path.** Composition runs when a pipeline is first asked for (section 6.6), at most a few hundred
//! times at a tier change, never in a frame's work; it allocates the output text, the line map and a few small tables.

use alloc::borrow::ToOwned;
use alloc::string::String;
use alloc::vec::Vec;
use core::fmt;

use crate::check::{check, FaultKind};
use crate::expr::{evaluate, parse_integer, ExprError, Values};
use crate::slots::{slot, SLOT_MARKER};
use crate::text::{fnv1a64, needs_normalising, normalise};

/// What an unrolled include's text names its copy's index by (Babylon's, whose per-light includes are written so).
pub const UNROLL_INDEX: &str = "{X}";
/// The most copies an unrolled include gives.
pub const UNROLL_MOST: i64 = 64;

/// How deep includes may nest (a module including a module ...). Far past what a shader needs; it bounds recursion.
pub const INCLUDE_DEPTH: usize = 32;

/// One define of a variant: a name and its value (1 for a feature that is simply on).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Define<'a> {
    pub name: &'a str,
    pub value: i64,
}

impl<'a> Define<'a> {
    /// `name` with the value 1: a feature that is on.
    pub const fn on(name: &'a str) -> Self {
        Define { name, value: 1 }
    }

    /// `name` with `value`.
    pub const fn new(name: &'a str, value: i64) -> Self {
        Define { name, value }
    }
}

/// Where the composer finds an included module's text by its name.
pub trait Includes {
    /// The text of the module `name`, if there is one.
    fn source(&self, name: &str) -> Option<&str>;
}

/// Modules as `(name, text)` pairs (the tests' and the build tool's form).
impl Includes for [(&str, &str)] {
    fn source(&self, name: &str) -> Option<&str> {
        self.iter().find(|(n, _)| *n == name).map(|(_, text)| *text)
    }
}

/// No module to include: a root that includes nothing.
pub struct NoIncludes;

impl Includes for NoIncludes {
    fn source(&self, _name: &str) -> Option<&str> {
        None
    }
}

/// Whether `name` is a module name: 1 to 255 bytes of ASCII letters, digits, `_`, `-`, `.` and `/`; segments between
/// `/` not empty, not `.` and not `..`. The pack's names and `#include`'s follow it.
pub fn is_module_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b'/'))
        && name
            .split('/')
            .all(|segment| !segment.is_empty() && segment != "." && segment != "..")
}

/// A stretch of output lines that come, in order, from consecutive lines of one module.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LineRun {
    /// The first output line of the run (1-based).
    pub out_first: u32,
    /// The module's index in [`Composed::modules`].
    pub module: u32,
    /// The module's line that gave `out_first` (1-based).
    pub src_first: u32,
    /// How many lines the run holds.
    pub count: u32,
}

/// A source module and line: where an output line came from, or where an error is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SourceLine<'a> {
    pub module: &'a str,
    pub line: u32,
}

/// A composed module.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Composed {
    text: String,
    hash: u64,
    modules: Vec<String>,
    runs: Vec<LineRun>,
}

impl Composed {
    /// The WGSL text: normalised, every line ending in `\n`.
    pub fn text(&self) -> &str {
        &self.text
    }

    /// The text, owned.
    pub fn into_text(self) -> String {
        self.text
    }

    /// The stable hash of [`Self::text`] ([`crate::text_hash`]): the pipeline cache's key for the module.
    pub fn hash(&self) -> u64 {
        self.hash
    }

    /// The modules that gave lines or were read, the root first, then in the order they were first included.
    pub fn modules(&self) -> &[String] {
        &self.modules
    }

    /// The line map, in output order.
    pub fn line_runs(&self) -> &[LineRun] {
        &self.runs
    }

    /// Where output line `out_line` (1-based, as naga and Tint count) came from.
    pub fn source_line(&self, out_line: u32) -> Option<SourceLine<'_>> {
        let index = self
            .runs
            .partition_point(|run| run.out_first <= out_line)
            .checked_sub(1)?;
        let run = &self.runs[index];
        let offset = out_line - run.out_first;
        (offset < run.count).then(|| SourceLine {
            module: &self.modules[run.module as usize],
            line: run.src_first + offset,
        })
    }
}

/// Why a module could not be composed, and where: the module and its 1-based line (0 when the fault is in the
/// variant's defines, not in a file).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ComposeError {
    pub module: String,
    pub line: u32,
    pub kind: ComposeErrorKind,
}

/// What is wrong.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ComposeErrorKind {
    /// `#include` names a module the source does not have (or the root itself is not there).
    MissingInclude(String),
    /// `#include` names a module that is being included: the chain, from that module to it again.
    IncludeCycle(Vec<String>),
    /// Includes nest deeper than [`INCLUDE_DEPTH`].
    IncludeTooDeep,
    /// A directive that is not one of the composer's.
    UnknownDirective(String),
    /// A directive whose argument is not what it takes.
    Malformed(&'static str),
    /// An `#if` or `#elif` condition that could not be evaluated.
    Condition(ExprError),
    /// `#elif`, `#else` or `#endif` with no open conditional in the file, or after the `#else` of one.
    Unpaired(&'static str),
    /// A conditional opened on this line has no `#endif` in its file.
    Unterminated,
    /// A name defined again with another value. `earlier_at` is where it was first defined (`None`: by the variant).
    Redefined {
        name: String,
        value: i64,
        earlier: i64,
        earlier_at: Option<(String, u32)>,
    },
    /// A define whose value is not an integer.
    NotInteger(String),
    /// A variant define whose name is not a name.
    BadDefineName(String),
    /// A `//@slot` line names no slot of the slot table.
    UnknownSlot(String),
    /// The composed text fails the composer's own check ([`crate::check`]).
    Wgsl(FaultKind),
}

impl fmt::Display for ComposeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.line == 0 {
            write!(f, "{}: ", self.module)?;
        } else {
            write!(f, "{}:{}: ", self.module, self.line)?;
        }
        match &self.kind {
            ComposeErrorKind::MissingInclude(name) => write!(f, "no module named `{name}`"),
            ComposeErrorKind::IncludeCycle(chain) => {
                write!(f, "include cycle: ")?;
                for (i, name) in chain.iter().enumerate() {
                    if i > 0 {
                        write!(f, " -> ")?;
                    }
                    write!(f, "{name}")?;
                }
                Ok(())
            }
            ComposeErrorKind::IncludeTooDeep => {
                write!(f, "includes nest deeper than {INCLUDE_DEPTH}")
            }
            ComposeErrorKind::UnknownDirective(word) => write!(f, "`#{word}` is not a directive"),
            ComposeErrorKind::Malformed(what) => write!(f, "{what}"),
            ComposeErrorKind::Condition(ExprError::Syntax(why)) => {
                write!(f, "in the condition: {why}")
            }
            ComposeErrorKind::Condition(ExprError::Undefined(name)) => {
                write!(
                    f,
                    "`{name}` is not defined (test it with `defined({name})` first)"
                )
            }
            ComposeErrorKind::Unpaired(directive) => {
                write!(f, "`#{directive}` has no open conditional to belong to")
            }
            ComposeErrorKind::Unterminated => {
                write!(f, "this conditional has no `#endif` in its file")
            }
            ComposeErrorKind::Redefined {
                name,
                value,
                earlier,
                earlier_at,
            } => {
                write!(f, "`{name}` is defined again as {value}, but was {earlier}")?;
                match earlier_at {
                    Some((module, line)) => write!(f, " (defined at {module}:{line})"),
                    None => write!(f, " (a define of the variant)"),
                }
            }
            ComposeErrorKind::NotInteger(name) => {
                write!(f, "the value of `{name}` is not an integer")
            }
            ComposeErrorKind::BadDefineName(name) => write!(f, "`{name}` is not a define name"),
            ComposeErrorKind::UnknownSlot(name) => {
                write!(f, "`{name}` is not a slot of the slot table (slots.ts)")
            }
            ComposeErrorKind::Wgsl(fault) => write!(f, "{fault}"),
        }
    }
}

/// Composes the module `root_name`, whose text is `root_text`, for the variant `defines`, finding what it includes
/// in `includes`.
pub fn compose<I: Includes + ?Sized>(
    root_name: &str,
    root_text: &str,
    defines: &[Define<'_>],
    includes: &I,
) -> Result<Composed, ComposeError> {
    let mut composer = Composer {
        includes,
        text: String::new(),
        out_lines: 0,
        modules: Vec::new(),
        runs: Vec::new(),
        defines: Vec::new(),
        stack: Vec::new(),
    };
    composer.modules.push(root_name.to_owned());
    for define in defines {
        if !is_define_name(define.name) {
            return Err(composer.error(
                0,
                0,
                ComposeErrorKind::BadDefineName(define.name.to_owned()),
            ));
        }
        composer.define(define.name, define.value, None, 0, 0)?;
    }
    composer.stack.push(0);
    composer.module(0, root_text)?;
    if let Err(fault) = check(&composer.text) {
        let (module, line) = composer.source_of(fault.line).unwrap_or_default();
        return Err(composer.error(module, line, ComposeErrorKind::Wgsl(fault.kind)));
    }
    let hash = fnv1a64(composer.text.as_bytes());
    Ok(Composed {
        text: composer.text,
        hash,
        modules: composer.modules,
        runs: composer.runs,
    })
}

/// Whether `name` is a define name: a letter or `_`, then letters, digits and `_`.
fn is_define_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    bytes
        .next()
        .is_some_and(|b| b.is_ascii_alphabetic() || b == b'_')
        && bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

/// A define in the composition's table.
struct Entry {
    name: String,
    value: i64,
    /// The module index and line that defined it; `None` for the variant's own.
    at: Option<(u32, u32)>,
}

/// An open conditional of the file being read.
struct Conditional {
    /// Whether the lines around it are taken.
    outer: bool,
    /// Whether its current branch is taken (only ever with `outer`).
    taking: bool,
    /// Whether one of its branches has been taken.
    taken: bool,
    /// Whether its `#else` has been read.
    after_else: bool,
    /// Where it opened.
    line: u32,
}

struct Composer<'i, I: Includes + ?Sized> {
    includes: &'i I,
    text: String,
    out_lines: u32,
    modules: Vec<String>,
    runs: Vec<LineRun>,
    defines: Vec<Entry>,
    /// The modules being read, outermost first (indices into `modules`).
    stack: Vec<u32>,
}

impl<I: Includes + ?Sized> Values for Composer<'_, I> {
    fn value(&self, name: &str) -> Option<i64> {
        self.defines
            .iter()
            .find(|e| e.name == name)
            .map(|e| e.value)
    }
}

impl<I: Includes + ?Sized> Composer<'_, I> {
    fn error(&self, module: u32, line: u32, kind: ComposeErrorKind) -> ComposeError {
        ComposeError {
            module: self.modules[module as usize].clone(),
            line,
            kind,
        }
    }

    /// The module and line output line `out_line` came from.
    fn source_of(&self, out_line: u32) -> Option<(u32, u32)> {
        let index = self
            .runs
            .partition_point(|run| run.out_first <= out_line)
            .checked_sub(1)?;
        let run = &self.runs[index];
        let offset = out_line - run.out_first;
        (offset < run.count).then_some((run.module, run.src_first + offset))
    }

    fn define(
        &mut self,
        name: &str,
        value: i64,
        at: Option<(u32, u32)>,
        module: u32,
        line: u32,
    ) -> Result<(), ComposeError> {
        if let Some(entry) = self.defines.iter().find(|e| e.name == name) {
            if entry.value == value {
                return Ok(());
            }
            let earlier_at = entry.at.map(|(m, l)| (self.modules[m as usize].clone(), l));
            let kind = ComposeErrorKind::Redefined {
                name: name.to_owned(),
                value,
                earlier: entry.value,
                earlier_at,
            };
            return Err(self.error(module, line, kind));
        }
        self.defines.push(Entry {
            name: name.to_owned(),
            value,
            at,
        });
        Ok(())
    }

    /// Gives out `line` of `module`.
    fn emit(&mut self, module: u32, line_number: u32, line: &str) {
        self.text.push_str(line);
        self.text.push('\n');
        self.out_lines += 1;
        if let Some(run) = self.runs.last_mut() {
            if run.module == module && run.src_first + run.count == line_number {
                run.count += 1;
                return;
            }
        }
        self.runs.push(LineRun {
            out_first: self.out_lines,
            module,
            src_first: line_number,
            count: 1,
        });
    }

    /// Reads the module `module` (on top of the stack), whose text is `text`.
    fn module(&mut self, module: u32, text: &str) -> Result<(), ComposeError> {
        let normalised;
        let text = if needs_normalising(text) {
            normalised = normalise(text);
            normalised.as_str()
        } else {
            text
        };
        let body = text.strip_suffix('\n').unwrap_or(text);
        let mut open: Vec<Conditional> = Vec::new();
        if !text.is_empty() {
            for (index, line) in body.split('\n').enumerate() {
                let number = index as u32 + 1;
                let taking = open.last().is_none_or(|c| c.taking);
                let trimmed = line.trim_start_matches([' ', '\t']);
                if let Some(directive) = trimmed.strip_prefix('#') {
                    self.directive(module, number, directive, taking, &mut open)?;
                } else if taking {
                    if let Some(rest) = trimmed.strip_prefix(SLOT_MARKER) {
                        self.slot_marker(module, number, rest)?;
                    }
                    self.emit(module, number, line);
                }
            }
        }
        match open.last() {
            Some(conditional) => {
                Err(self.error(module, conditional.line, ComposeErrorKind::Unterminated))
            }
            None => Ok(()),
        }
    }

    fn slot_marker(&self, module: u32, line: u32, rest: &str) -> Result<(), ComposeError> {
        if !rest.is_empty() && !rest.starts_with([' ', '\t']) {
            // `//@slots ...` and the like: a comment, not a marker.
            return Ok(());
        }
        let name = rest.trim();
        if name.is_empty() {
            return Err(self.error(
                module,
                line,
                ComposeErrorKind::Malformed("`//@slot` takes a slot name"),
            ));
        }
        match slot(name) {
            Some(_) => Ok(()),
            None => Err(self.error(module, line, ComposeErrorKind::UnknownSlot(name.to_owned()))),
        }
    }

    fn directive(
        &mut self,
        module: u32,
        line: u32,
        directive: &str,
        taking: bool,
        open: &mut Vec<Conditional>,
    ) -> Result<(), ComposeError> {
        let word_end = directive
            .bytes()
            .position(|b| !b.is_ascii_alphabetic())
            .unwrap_or(directive.len());
        let (word, rest) = directive.split_at(word_end);
        if !rest.is_empty() && !rest.starts_with([' ', '\t']) && !rest.starts_with("//") {
            return Err(self.error(
                module,
                line,
                ComposeErrorKind::UnknownDirective(directive.trim_end().to_owned()),
            ));
        }
        let argument = match rest.find("//") {
            Some(comment) => &rest[..comment],
            None => rest,
        }
        .trim();
        let malformed = |this: &Self, what: &'static str| {
            Err(this.error(module, line, ComposeErrorKind::Malformed(what)))
        };
        match word {
            "ifdef" | "ifndef" => {
                if !is_define_name(argument) {
                    return malformed(self, "`#ifdef` and `#ifndef` take one define name");
                }
                let holds = self.value(argument).is_some() == (word == "ifdef");
                open.push(Conditional {
                    outer: taking,
                    taking: taking && holds,
                    taken: holds,
                    after_else: false,
                    line,
                });
            }
            "if" => {
                let holds = taking && self.condition(module, line, argument)?;
                open.push(Conditional {
                    outer: taking,
                    taking: holds,
                    taken: holds,
                    after_else: false,
                    line,
                });
            }
            "elif" => {
                let Some(top) = open.last() else {
                    return Err(self.error(module, line, ComposeErrorKind::Unpaired("elif")));
                };
                if top.after_else {
                    return Err(self.error(module, line, ComposeErrorKind::Unpaired("elif")));
                }
                let holds = top.outer && !top.taken && self.condition(module, line, argument)?;
                let top = open.last_mut().expect("checked above");
                top.taking = holds;
                top.taken |= holds;
            }
            "else" => {
                if !argument.is_empty() {
                    return malformed(self, "`#else` takes nothing");
                }
                match open.last_mut() {
                    Some(top) if !top.after_else => {
                        top.taking = top.outer && !top.taken;
                        top.taken = true;
                        top.after_else = true;
                    }
                    _ => return Err(self.error(module, line, ComposeErrorKind::Unpaired("else"))),
                }
            }
            "endif" => {
                if !argument.is_empty() {
                    return malformed(self, "`#endif` takes nothing");
                }
                if open.pop().is_none() {
                    return Err(self.error(module, line, ComposeErrorKind::Unpaired("endif")));
                }
            }
            "define" if taking => {
                let (name, value) = match argument.split_once([' ', '\t']) {
                    Some((name, value)) => (name, value.trim()),
                    None => (argument, ""),
                };
                if !is_define_name(name) {
                    return malformed(
                        self,
                        "`#define` takes a define name and an optional integer",
                    );
                }
                let value = if value.is_empty() {
                    1
                } else {
                    match parse_integer(value) {
                        Some(value) => value,
                        None => {
                            return Err(self.error(
                                module,
                                line,
                                ComposeErrorKind::NotInteger(name.to_owned()),
                            ))
                        }
                    }
                };
                self.define(name, value, Some((module, line)), module, line)?;
            }
            "include" if taking => {
                // `<name>`, or `<name>[count]`: the unrolled include
                let (argument, times) = match argument.split_once('>') {
                    Some((name, times)) if !times.trim().is_empty() => {
                        (&argument[..=name.len()], Some(times.trim()))
                    }
                    _ => (argument, None),
                };
                let Some(name) = argument.strip_prefix('<').and_then(|a| a.strip_suffix('>'))
                else {
                    return malformed(self, "`#include` takes a module name in angle brackets: `#include <common/view>`");
                };
                if !is_module_name(name) {
                    return malformed(self, "`#include <...>` names no valid module name");
                }
                match times {
                    None => self.include(module, line, name)?,
                    Some(times) => {
                        let count = times
                            .strip_prefix('[')
                            .and_then(|t| t.strip_suffix(']'))
                            .map(str::trim)
                            .and_then(|count| parse_integer(count).or_else(|| self.value(count)));
                        let Some(count) = count.filter(|count| (0..=UNROLL_MOST).contains(count))
                        else {
                            return malformed(self, "an unrolled `#include <...>[count]` takes an integer or a define's name, from 0 to 64");
                        };
                        self.unroll(module, line, name, count as u32)?;
                    }
                }
            }
            // In a branch not taken: read only to pair conditionals.
            "define" | "include" => {}
            _ => {
                return Err(self.error(
                    module,
                    line,
                    ComposeErrorKind::UnknownDirective(word.to_owned()),
                ))
            }
        }
        Ok(())
    }

    fn condition(&self, module: u32, line: u32, text: &str) -> Result<bool, ComposeError> {
        evaluate(text, self).map_err(|e| self.error(module, line, ComposeErrorKind::Condition(e)))
    }

    fn include(&mut self, module: u32, line: u32, name: &str) -> Result<(), ComposeError> {
        if let Some(from) = self
            .stack
            .iter()
            .position(|&m| self.modules[m as usize] == name)
        {
            let mut chain: Vec<String> = self.stack[from..]
                .iter()
                .map(|&m| self.modules[m as usize].clone())
                .collect();
            chain.push(name.to_owned());
            return Err(self.error(module, line, ComposeErrorKind::IncludeCycle(chain)));
        }
        if self.modules.iter().any(|m| m == name) {
            return Ok(());
        }
        if self.stack.len() >= INCLUDE_DEPTH {
            return Err(self.error(module, line, ComposeErrorKind::IncludeTooDeep));
        }
        let includes = self.includes;
        let Some(text) = includes.source(name) else {
            return Err(self.error(
                module,
                line,
                ComposeErrorKind::MissingInclude(name.to_owned()),
            ));
        };
        let index = self.modules.len() as u32;
        self.modules.push(name.to_owned());
        self.stack.push(index);
        self.module(index, text)?;
        self.stack.pop();
        Ok(())
    }

    /// The unrolled include (the module's notes): `name`'s text `count` times, [`UNROLL_INDEX`] in copy `i` written
    /// as `i`.
    fn unroll(&mut self, module: u32, line: u32, name: &str, count: u32) -> Result<(), ComposeError> {
        if let Some(from) = self
            .stack
            .iter()
            .position(|&m| self.modules[m as usize] == name)
        {
            let mut chain: Vec<String> = self.stack[from..]
                .iter()
                .map(|&m| self.modules[m as usize].clone())
                .collect();
            chain.push(name.to_owned());
            return Err(self.error(module, line, ComposeErrorKind::IncludeCycle(chain)));
        }
        if self.stack.len() >= INCLUDE_DEPTH {
            return Err(self.error(module, line, ComposeErrorKind::IncludeTooDeep));
        }
        let includes = self.includes;
        let Some(text) = includes.source(name) else {
            return Err(self.error(
                module,
                line,
                ComposeErrorKind::MissingInclude(name.to_owned()),
            ));
        };
        let index = match self.modules.iter().position(|m| m == name) {
            Some(index) => index as u32,
            None => {
                self.modules.push(name.to_owned());
                self.modules.len() as u32 - 1
            }
        };
        let mut copy = String::new();
        let mut number = [0u8; 2];
        for i in 0..count {
            // `i` in decimal (at most two digits: `UNROLL_MOST`)
            let digits = if i < 10 {
                number[0] = b'0' + i as u8;
                &number[..1]
            } else {
                number = [b'0' + (i / 10) as u8, b'0' + (i % 10) as u8];
                &number[..]
            };
            copy.clear();
            let mut rest = text;
            while let Some(at) = rest.find(UNROLL_INDEX) {
                copy.push_str(&rest[..at]);
                copy.push_str(core::str::from_utf8(digits).unwrap_or("0"));
                rest = &rest[at + UNROLL_INDEX.len()..];
            }
            copy.push_str(rest);
            self.stack.push(index);
            self.module(index, &copy)?;
            self.stack.pop();
        }
        Ok(())
    }
}
