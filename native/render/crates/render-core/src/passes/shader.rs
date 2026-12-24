//! The passes' shader text and its variants (`api-and-models.md` section 6.3; `proof-layouts.md` section 6).
//!
//! WGSL has no conditional text, and a pipeline's variant differs in what it declares (a vertex input the mesh does
//! not have cannot be declared), so the text carries three kinds of line that this file resolves before a module is
//! made: `#ifdef NAME`, `#else` and `#endif`, each alone on its line, nested at most [`DEPTH`] deep. Nothing else is
//! rewritten: the rest of the text reaches the device as it was written, so a line number in what the platform says
//! of a failed pipeline is the line of the resolved text, which keeps a cut line as an empty one.
//!
//! The text itself is `native/render/shaders/caster.wgsl`, built into the module; `shader_register` replaces it
//! (class A1), which is how a changed shader is tried without building the module again.

use alloc::string::String;

/// The caster shader as built in.
pub(super) const CASTER: &str = include_str!("../../../../shaders/caster.wgsl");

/// The name `shader_register` knows the caster shader by.
pub(super) const CASTER_NAME: &[u8] = b"caster";

/// How deep `#ifdef` may nest.
const DEPTH: usize = 8;

/// `source` with its conditional lines resolved for the names in `defined`: a line inside an `#ifdef` of a name
/// that is not defined (or inside the `#else` of one that is) becomes an empty line, and so does each conditional
/// line itself. `None` for text whose conditional lines do not pair, or nest deeper than [`DEPTH`], and when there
/// is no memory for the result.
pub(super) fn resolve(source: &str, defined: &[&str]) -> Option<String> {
    let mut out = String::new();
    out.try_reserve_exact(source.len() + 1).ok()?;
    // Whether each open `#ifdef` holds, innermost last.
    let mut open = [false; DEPTH];
    let mut depth = 0usize;
    for line in source.lines() {
        let trimmed = line.trim();
        if let Some(name) = trimmed.strip_prefix("#ifdef") {
            if depth == DEPTH {
                return None;
            }
            open[depth] = defined.contains(&name.trim());
            depth += 1;
        } else if trimmed == "#else" {
            if depth == 0 {
                return None;
            }
            open[depth - 1] = !open[depth - 1];
        } else if trimmed == "#endif" {
            if depth == 0 {
                return None;
            }
            depth -= 1;
        } else if open[..depth].iter().all(|&holds| holds) {
            out.push_str(line);
        }
        out.push('\n');
    }
    (depth == 0).then_some(out)
}

/// The shader text the passes compile: the built-in one until the host registers another.
#[derive(Debug, Default)]
pub(super) struct Source {
    registered: Option<String>,
    /// Counts registrations: a module made of an earlier text is made again.
    version: u32,
}

impl Source {
    pub fn text(&self) -> &str {
        self.registered.as_deref().unwrap_or(CASTER)
    }

    pub fn version(&self) -> u32 {
        self.version
    }

    /// Takes `source` as the caster shader from now on. False for text that is not UTF-8, whose conditional lines
    /// do not pair, or that there is no memory for; the text before stays.
    pub fn register(&mut self, source: &[u8]) -> bool {
        let Ok(text) = core::str::from_utf8(source) else {
            return false;
        };
        if resolve(text, &[]).is_none() {
            return false;
        }
        let mut kept = String::new();
        if kept.try_reserve_exact(text.len()).is_err() {
            return false;
        }
        kept.push_str(text);
        self.registered = Some(kept);
        self.version = self.version.wrapping_add(1);
        true
    }
}
