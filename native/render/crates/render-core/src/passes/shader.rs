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
//!
//! **A kind's hooks** (seam S0c; [`render_shader::kind`]). A conditional whose name starts with `KIND_` is a hook
//! conditional: it holds when the kind's [`Hooks`] fill the hook of that define (never, for a `KIND_` name that is no
//! hook's), whatever `defined` says; its `#ifdef`, `#else` and `#endif` lines and the lines of its branch not taken give
//! **no line at all** (not an empty one), so a text resolved with no hook filled is the text it was before the hooks.
//! `#include <kind/...>` gives no line of its own: where lines are kept it gives the hook's chunk, its lines resolved by
//! the same rules (an `#ifdef` of an ordinary name inside it works as anywhere else, and counts toward its own
//! [`DEPTH`]), once per resolution as the composer includes a module once; it gives nothing when the hook is not
//! filled or where an ordinary conditional cuts the lines around it. An `#include` of any other name fails the text
//! where its line would be kept, and gives nothing where a conditional cuts it.
//!
//! **The composer's slots** (seam S0h; `render_shader::frame`). A conditional whose name starts with `SLOTS` is the
//! composer's: a template holds its slots' contexts and markers under one, and only the composer, with a key that
//! selects code, defines it. This resolver has no code to place, so such a conditional never holds here, whatever
//! `defined` says, and it gives no line at all, as an unfilled hook's: a text resolved here is the text it was before
//! the slots.

use alloc::string::String;

use render_shader::kind::{Hook, Hooks};

/// The caster shader as built in.
pub(super) const CASTER: &str = include_str!("../../../../shaders/caster.wgsl");

/// The name `shader_register` knows the caster shader by.
pub(super) const CASTER_NAME: &[u8] = b"caster";

/// How deep `#ifdef` may nest.
const DEPTH: usize = 8;

/// `source` with its conditional lines resolved for the names in `defined`: a line inside an `#ifdef` of a name
/// that is not defined (or inside the `#else` of one that is) becomes an empty line, and so does each conditional
/// line itself. `None` for text whose conditional lines do not pair, or nest deeper than [`DEPTH`], and when there
/// is no memory for the result. With no kind: [`resolve_with`] of [`Hooks::NONE`].
pub(super) fn resolve(source: &str, defined: &[&str]) -> Option<String> {
    resolve_with(source, defined, &Hooks::NONE)
}

/// [`resolve`] for a kind whose chunks are `hooks`: the `KIND_` conditionals and `#include <kind/...>` lines resolved
/// by the rule of this file's head.
pub(super) fn resolve_with(source: &str, defined: &[&str], hooks: &Hooks) -> Option<String> {
    let mut out = String::new();
    let chunks: usize = Hook::ALL
        .iter()
        .filter_map(|&hook| hooks.get(hook))
        .map(|text| text.len() + 1)
        .sum();
    out.try_reserve_exact(source.len() + 1 + chunks).ok()?;
    let mut included = [false; Hook::ALL.len()];
    resolve_into(source, defined, hooks, &mut included, &mut out)?;
    Some(out)
}

/// What a line gives where it stands.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Gives {
    /// The line itself.
    Line,
    /// An empty line: an ordinary conditional cuts it.
    Empty,
    /// No line: a hook conditional's branch not taken holds it.
    Nothing,
}

/// One open `#ifdef`: whether it is a hook's, and whether its current branch holds.
#[derive(Clone, Copy)]
struct Open {
    hook: bool,
    holds: bool,
}

/// What a line inside the conditionals `open` gives.
fn gives(open: &[Open]) -> Gives {
    if open.iter().any(|o| o.hook && !o.holds) {
        Gives::Nothing
    } else if open.iter().any(|o| !o.holds) {
        Gives::Empty
    } else {
        Gives::Line
    }
}

/// Resolves `source` onto `out`; `included` marks the hooks whose chunks were given already.
fn resolve_into(
    source: &str,
    defined: &[&str],
    hooks: &Hooks,
    included: &mut [bool; Hook::ALL.len()],
    out: &mut String,
) -> Option<()> {
    let mut open = [Open {
        hook: false,
        holds: false,
    }; DEPTH];
    let mut depth = 0usize;
    for line in source.lines() {
        let trimmed = line.trim();
        // What the line gives: a directive's empty line, or the line; `None` for no line.
        let given = if let Some(name) = trimmed.strip_prefix("#ifdef") {
            if depth == DEPTH {
                return None;
            }
            let name = name.trim();
            // a hook's conditional or the composer's slots': no line of its own, none for its branch not taken
            let slots = name.starts_with("SLOTS");
            let hook = slots || name.starts_with("KIND_");
            let holds = if slots {
                false
            } else if hook {
                Hook::of_define(name).is_some_and(|hook| hooks.get(hook).is_some())
            } else {
                defined.contains(&name)
            };
            let around = gives(&open[..depth]);
            open[depth] = Open { hook, holds };
            depth += 1;
            (!hook && around != Gives::Nothing).then_some("")
        } else if trimmed == "#else" || trimmed == "#endif" {
            if depth == 0 {
                return None;
            }
            let this = open[depth - 1];
            let around = gives(&open[..depth - 1]);
            if trimmed == "#else" {
                open[depth - 1].holds = !this.holds;
            } else {
                depth -= 1;
            }
            (!this.hook && around != Gives::Nothing).then_some("")
        } else if let Some(argument) = trimmed.strip_prefix("#include") {
            let name = argument.trim().strip_prefix('<')?.strip_suffix('>')?;
            if gives(&open[..depth]) == Gives::Line {
                let hook = Hook::of_module(name)?;
                if !included[hook.index()] {
                    if let Some(chunk) = hooks.get(hook) {
                        included[hook.index()] = true;
                        resolve_into(chunk, defined, hooks, included, out)?;
                    }
                }
            }
            None
        } else {
            match gives(&open[..depth]) {
                Gives::Line => Some(line),
                Gives::Empty => Some(""),
                Gives::Nothing => None,
            }
        };
        if let Some(text) = given {
            out.push_str(text);
            out.push('\n');
        }
    }
    (depth == 0).then_some(())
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

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec::Vec;
    use render_shader::fnv1a64;

    const LOCAL_CASTER: &str = include_str!("../../../../shaders/local_caster.wgsl");

    /// The text pinned before the kinds' hooks: `resolve` of the cascades' caster for every subset of its `#ifdef`
    /// names. (Taken again over the lines that are not empty, from the same sources, before `HASHED` was filled; and by
    /// task FX6 for the world normal's cofactors, with NORMAL alone: `fn world_normal` and its note, and the normal
    /// bias's three lines that divided each axis by its squared length made one call. Before it
    /// `0xc3e3_6e8e_fbf6_559d` and `0x46c0_a3e4_67f5_8605`.)
    const CASTER_DIGEST: u64 = 0x2fc6_a561_4087_cb39;
    /// The same for the local lights' caster.
    const LOCAL_CASTER_DIGEST: u64 = 0x00ec_af54_ae31_a26d;

    /// The names of `text`'s `#ifdef` lines that are not a kind's hooks nor the composer's slots' (neither holds by
    /// being defined here), sorted, once each. A name whose `#ifdef` lines are all inside the first branch of a
    /// conditional of the composer's slots is left out too: this resolver gives nothing there, so defining it changes
    /// no text (the casters' `ATTRIBUTES` and its streams, task D3′). Such a conditional's `#else` branch holds here.
    fn ifdef_names(text: &str) -> Vec<&str> {
        let mut names: Vec<&str> = Vec::new();
        // each open conditional: whether this resolver gives nothing in its current branch
        let mut open: Vec<(bool, bool)> = Vec::new();
        for line in text.lines().map(str::trim) {
            if let Some(name) = line.strip_prefix("#ifdef") {
                let name = name.trim();
                let slots = name.starts_with("SLOTS");
                let inside = open.iter().any(|&(_, dropped)| dropped);
                if !inside && !slots && !name.starts_with("KIND_") {
                    names.push(name);
                }
                open.push((slots, slots));
            } else if line == "#else" {
                if let Some(top) = open.last_mut() {
                    top.1 = false;
                }
            } else if line == "#endif" {
                open.pop();
            }
        }
        names.sort_unstable();
        names.dedup();
        names
    }

    /// The core frame's own names, which no hybrid key defines, filled since the pins: left out of the subsets.
    const FILLED_SINCE: [&str; 2] = ["HASHED", "PAGED"];

    /// FNV-1a 64 over the lines of `resolve(text, subset)` that are not empty (a conditional added since leaves empty
    /// lines in the hybrid's text, nothing else) for every subset of its names but [`FILLED_SINCE`]'s, in increasing
    /// mask order; a `None` is the byte 0xff.
    fn digest_of_every_subset(text: &str) -> u64 {
        let mut names = ifdef_names(text);
        names.retain(|name| !FILLED_SINCE.contains(name));
        assert!(names.len() <= 10, "{names:?}");
        let mut bytes = Vec::new();
        for mask in 0u32..(1 << names.len()) {
            let subset: Vec<&str> = names
                .iter()
                .enumerate()
                .filter(|(at, _)| mask & (1 << at) != 0)
                .map(|(_, name)| *name)
                .collect();
            match resolve(text, &subset) {
                Some(out) => {
                    for line in filled_lines(&out) {
                        bytes.extend_from_slice(line.as_bytes());
                        bytes.push(b'\n');
                    }
                }
                None => bytes.push(0xff),
            }
        }
        fnv1a64(&bytes)
    }

    #[test]
    fn the_casters_resolve_to_the_text_pinned_before_the_hooks() {
        let caster = digest_of_every_subset(CASTER);
        let local = digest_of_every_subset(LOCAL_CASTER);
        assert_eq!(
            (caster, local),
            (CASTER_DIGEST, LOCAL_CASTER_DIGEST),
            "caster {caster:#018x}, local caster {local:#018x} ({:?}, {:?})",
            ifdef_names(CASTER),
            ifdef_names(LOCAL_CASTER)
        );
    }

    // A kind's caster hooks (the chunks of `render-shader/tests/kind_hooks.rs`'s test kind, which that test validates
    // with naga through the composer).
    const VERTEX_INPUTS: &str = "    @location(8) kind_offset: vec3f,
    @location(9) kind_weight: f32,
";
    const CASTER_VERTEX: &str =
        "fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    kind.position = (*in).position + (*in).kind_offset * (*in).kind_weight;
#ifdef NORMAL
    kind.normal = normalize((*in).normal + (*in).kind_offset);
#endif
    return kind;
}
";
    const KIND: Hooks = Hooks::NONE
        .with(Hook::VertexInputs, VERTEX_INPUTS)
        .with(Hook::CasterVertex, CASTER_VERTEX);

    /// `text`'s lines that are not empty.
    fn filled_lines(text: &str) -> Vec<&str> {
        text.lines()
            .filter(|line| !line.trim().is_empty())
            .collect()
    }

    #[test]
    fn a_kinds_caster_hooks_give_the_composers_lines_less_the_empty_ones() {
        let cascades: [&[&str]; 4] = [
            &[],
            &["NORMAL"],
            &["NORMAL", "CUTOUT", "TURN", "FRAGMENT"],
            &["CUTOUT", "CLAMP", "FADE", "FRAGMENT"],
        ];
        let local: [&[&str]; 4] = [
            &[],
            &["NORMAL"],
            &["NORMAL", "CUTOUT", "TURN", "FRAGMENT"],
            &["CUTOUT", "FADE", "FRAGMENT"],
        ];
        for (module, text, sets) in [
            ("caster", CASTER, cascades),
            ("local_caster", LOCAL_CASTER, local),
        ] {
            for names in sets {
                for hooks in [
                    KIND,
                    Hooks::NONE.with(Hook::VertexInputs, VERTEX_INPUTS),
                    Hooks::NONE,
                ] {
                    let resolved = resolve_with(text, names, &hooks).expect("pairs");
                    let mut defines: Vec<render_shader::Define<'_>> = names
                        .iter()
                        .map(|name| render_shader::Define::on(name))
                        .collect();
                    let mut kind = [render_shader::Define::on(""); 6];
                    let count = hooks.defines(&mut kind);
                    defines.extend_from_slice(&kind[..count]);
                    let composed =
                        render_shader::compose(module, text, &defines, &hooks).expect("composes");
                    assert_eq!(
                        filled_lines(&resolved),
                        filled_lines(composed.text()),
                        "{module} {names:?}"
                    );
                    let caster_vertex = hooks.get(Hook::CasterVertex).is_some();
                    assert_eq!(
                        resolved.contains(
                            "fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {"
                        ),
                        caster_vertex
                    );
                    // the vertex contract (`render_shader::kind`): the struct, the kind's vertex read once, and
                    // the worlds bound at the instance index read by `kind_bound` alone
                    for line in [
                        "struct KindVertex {",
                        "fn kind_bound(in: VertexIn) -> KindVertex {",
                        "    let kind = kind_vertex(&in);",
                        "    let world = kind.world;",
                        "fn project(vertex: VertexIn, side: u32) -> VertexOut {",
                    ] {
                        assert_eq!(resolved.contains(line), caster_vertex, "{module} {names:?}: {line}");
                    }
                    let reads = resolved.matches("worlds[in.instance]").count();
                    assert_eq!(reads == 1, caster_vertex, "{module} {names:?}: {reads} reads");
                    assert_eq!(
                        resolved.contains("fn project(in: VertexIn, world: mat4x4f)"),
                        !caster_vertex
                    );
                    assert_eq!(
                        resolved.contains("@location(8) kind_offset: vec3f,"),
                        !hooks.is_empty()
                    );
                    assert_eq!(
                        resolved.contains("kind.normal = normalize"),
                        caster_vertex && names.contains(&"NORMAL"),
                        "the chunk's own conditional"
                    );
                    assert!(!resolved.contains("KIND_"));
                    assert!(!resolved.contains("#include"));
                    if hooks.is_empty() {
                        assert_eq!(Some(resolved), resolve(text, names));
                    }
                }
            }
        }
    }

    #[test]
    fn hook_lines_give_no_line_and_ordinary_cut_lines_an_empty_one() {
        let text = "a
#ifdef KIND_SURFACE
#include <kind/surface>
#ifdef X
x
#endif
#else
plain
#ifdef X
y
#endif
#endif
#ifdef KIND_NO_HOOK
never
#endif
b
";
        // no hook: the `#else` branch's lines, its ordinary conditional's lines as empty lines
        assert_eq!(resolve(text, &[]).unwrap(), "a\nplain\n\n\n\nb\n");
        assert_eq!(resolve(text, &["X"]).unwrap(), "a\nplain\n\ny\n\nb\n");
        let hooks = Hooks::NONE.with(Hook::Surface, "s1\n#ifdef X\nsx\n#endif\n");
        assert_eq!(
            resolve_with(text, &[], &hooks).unwrap(),
            "a\ns1\n\n\n\n\n\n\nb\n"
        );
        assert_eq!(
            resolve_with(text, &["X"], &hooks).unwrap(),
            "a\ns1\n\nsx\n\n\nx\n\nb\n"
        );
        // a chunk is given once, as the composer includes a module once
        let twice =
            "#ifdef KIND_SURFACE\n#include <kind/surface>\n#include <kind/surface>\n#endif\n";
        assert_eq!(
            resolve_with(twice, &[], &Hooks::NONE.with(Hook::Surface, "s")).unwrap(),
            "s\n"
        );
        // the pairing rules hold for hook conditionals and inside chunks; other includes fail the text
        assert_eq!(resolve_with("#ifdef KIND_SURFACE\n", &[], &hooks), None);
        let unpaired = Hooks::NONE.with(Hook::Surface, "#ifdef X\n");
        assert_eq!(
            resolve_with(
                "#ifdef KIND_SURFACE\n#include <kind/surface>\n#endif\n",
                &[],
                &unpaired
            ),
            None
        );
        assert_eq!(resolve("#include <common/view>\n", &[]), None);
        assert_eq!(resolve("#include <kind/nothing>\n", &[]), None);
    }
}
