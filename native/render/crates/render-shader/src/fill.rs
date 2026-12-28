//! Slots filled with the plugins' contributions (`api-and-models.md` sections 6.2 and 6.3; task D2).
//!
//! A template marks a slot with a line `//@slot <name>` (composer v0 checks the name). A [`Contribution`] is one
//! owner's WGSL for one slot. Each slot has a rule ([`SLOT_RULES`], in [`crate::slots::SLOTS`]' order) that says how
//! its code is placed ([`SlotKind`]) and which contexts it sees ([`crate::context`]):
//!
//! - [`SlotKind::Definitions`]: module-scope text (helper functions, constants), written as it is.
//! - [`SlotKind::Statement`]: the body of `fn <owner>__<slot>(<contexts>)`, each context a `ptr<function, Ctx>`
//!   named as the context's `var`; the marker gets the call `<owner>__<slot>(&surface);` (the template holds a
//!   `var surface: SurfaceCtx` there).
//! - [`SlotKind::Value`]: the body of `fn <owner>__<slot>(<contexts>, value: T) -> T`; the marker gets
//!   `<target> = <owner>__<slot>(&surface, <target>);`, so the owners chain.
//!
//! The functions go at the end of the module (WGSL's module-scope order is free), so each owner sees only its
//! contexts and the module's globals; the calls go at the marker, at its indentation, in **layer order, then the order
//! the contributions are given** (the owners' order: plugin order, ADR 0130 `after`; `slots.ts`'s `layer`). A slot whose
//! marker is not in the variant's text (its branch not taken) gets nothing. A slot with no contribution keeps its
//! marker line alone, so a template with no contributions composes to the bytes composer v0 gives.
//!
//! **Reads** (section 6.3, R8): a contribution's `reads` must be fields of its slot's contexts; in a lighting slot,
//! whose contexts are the G-buffer's, the pixel's and its own (never the surface's), the text is also scanned for
//! `<context>.<field>`, and a field the text reads that `reads` does not list is refused. So lighting code written
//! once runs forward and in a deferred resolve alike.
//!
//! The line map names the contributor's source and line for each line of its function and of its call.

use alloc::string::String;
use alloc::vec::Vec;
use core::fmt::Write;

use crate::compose::{Composed, LineRun};
use crate::context::{
    writes_own_varying, Context, OWN_LANES, AREA, COAT, ENV, GBUFFER, LIGHT, PIXEL, SURFACE, TOTALS, TRANSLUCENCY, VERTEX,
};
use crate::layout::is_identifier;
use crate::slots::{slot, SlotHalf, SLOT_MARKER};

/// How a slot's code is placed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SlotKind {
    /// Module-scope text.
    Definitions,
    /// A function of the slot's contexts, called at the marker.
    Statement,
    /// A function of the contexts and a value of WGSL type `ty`, giving the new value of the template's variable
    /// `target`.
    Value {
        ty: &'static str,
        target: &'static str,
    },
}

/// A slot's rule: how its code is placed and what it sees.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SlotRule {
    pub slot: &'static str,
    pub kind: SlotKind,
    /// The contexts its function takes, in parameter order.
    pub contexts: &'static [Context],
}

const fn defs(slot: &'static str) -> SlotRule {
    SlotRule {
        slot,
        kind: SlotKind::Definitions,
        contexts: &[],
    }
}
const fn vert(slot: &'static str) -> SlotRule {
    SlotRule {
        slot,
        kind: SlotKind::Statement,
        contexts: &[VERTEX],
    }
}
const fn surf(slot: &'static str) -> SlotRule {
    SlotRule {
        slot,
        kind: SlotKind::Statement,
        contexts: &[SURFACE],
    }
}
const fn value(slot: &'static str, ty: &'static str, target: &'static str) -> SlotRule {
    SlotRule {
        slot,
        kind: SlotKind::Value { ty, target },
        contexts: &[SURFACE],
    }
}
const fn lit(slot: &'static str, contexts: &'static [Context]) -> SlotRule {
    SlotRule {
        slot,
        kind: SlotKind::Statement,
        contexts,
    }
}

/// Every slot's rule, in [`crate::slots::SLOTS`]' order. The contexts of the lighting slots are `slots.ts`'s (the G-buffer's, the
/// pixel's and the slot's own); the kinds and the value slots' targets are the design's (section 6.3: "exact argument
/// sets are fixed in task D2 by reading each pattern"; reading `pbrInjection.ts`' patterns is what remains).
pub const SLOT_RULES: [SlotRule; 47] = [
    defs("vertex.definitions"),
    vert("vertex.position"),
    vert("vertex.world"),
    vert("vertex.end"),
    defs("fragment.top"),
    defs("fragment.definitions"),
    surf("fragment.begin"),
    surf("fragment.metallicRoughness"),
    surf("fragment.beforeLights"),
    surf("fragment.alpha"),
    lit("fragment.beforeFinalColor", &[GBUFFER, PIXEL, TOTALS, ENV]),
    surf("fragment.beforeFog"),
    surf("fragment.beforeOutput"),
    surf("fragment.end"),
    vert("worldPosition"),
    vert("previousPosition"),
    surf("albedoBlock"),
    surf("surfaceNormal"),
    surf("reflectivity"),
    surf("clearcoatNormal"),
    surf("reflectanceFactors"),
    lit("probeReflection", &[GBUFFER, PIXEL, ENV]),
    lit("clearcoatRadiance", &[GBUFFER, PIXEL, ENV, COAT]),
    lit("lightShadow", &[GBUFFER, PIXEL, LIGHT]),
    lit("lightSkip", &[GBUFFER, PIXEL, LIGHT]),
    lit("lightTotals", &[GBUFFER, PIXEL, TOTALS]),
    lit("areaLighting", &[GBUFFER, PIXEL, LIGHT, AREA]),
    lit("areaSpecularFresnel", &[GBUFFER, PIXEL, LIGHT, AREA]),
    value("geometryNormalAlpha", "f32", "normal_alpha"),
    value("linearVelocityBlue", "f32", "velocity_blue"),
    lit("irradiance", &[GBUFFER, PIXEL, ENV]),
    lit("translucencyFront", &[GBUFFER, PIXEL, ENV, TRANSLUCENCY]),
    lit(
        "translucencyIrradiance",
        &[GBUFFER, PIXEL, ENV, TRANSLUCENCY],
    ),
    lit("directDiffuse", &[GBUFFER, PIXEL, LIGHT, TOTALS]),
    lit("directSpecular", &[GBUFFER, PIXEL, LIGHT, TOTALS]),
    lit("finalDiffuse", &[GBUFFER, PIXEL, TOTALS, ENV]),
    value("alphaTestCutoff", "f32", "cutoff"),
    value("parallaxMaxSamples", "i32", "parallax_max_samples"),
    value("parallaxIterations", "i32", "parallax_iterations"),
    surf("clearcoatParams"),
    surf("sheenColor"),
    surf("sheenRoughness"),
    surf("subSurfaceIntensity"),
    surf("thicknessParam"),
    surf("refractionInfos"),
    surf("iridescenceParams"),
    surf("anisotropy"),
];

/// The rule of the slot named `name`.
pub fn rule(name: &str) -> Option<&'static SlotRule> {
    SLOT_RULES.iter().find(|r| r.slot == name)
}

/// One owner's code for one slot.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Contribution<'a> {
    /// The plugin: a letter, then letters, digits, `_` and `-` (a `-` becomes `_` in the function's name).
    pub owner: &'a str,
    pub slot: &'a str,
    /// The WGSL: a function's body, or module-scope text for a [`SlotKind::Definitions`] slot.
    pub wgsl: &'a str,
    /// The context fields it reads (section 6.3; required in a lighting slot).
    pub reads: &'a [&'a str],
    /// Its place among the slot's contributions: lower first; the given order among equals.
    pub layer: u32,
    /// Where `wgsl` comes from, for the line map: a file or asset name, and the line its first line is on (1-based).
    pub source: &'a str,
    pub line: u32,
}

impl<'a> Contribution<'a> {
    /// `owner`'s `wgsl` for `slot`, reading `reads`, at layer 0, its source named after the owner and slot, line 1.
    pub const fn new(owner: &'a str, slot: &'a str, wgsl: &'a str, reads: &'a [&'a str]) -> Self {
        Contribution {
            owner,
            slot,
            wgsl,
            reads,
            layer: 0,
            source: owner,
            line: 1,
        }
    }
}

/// Why contributions could not be placed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FillError {
    /// A contribution names a slot the table does not have.
    UnknownSlot { owner: String, slot: String },
    /// An owner name that cannot make a function name.
    BadOwner(String),
    /// One owner contributes to one slot twice.
    Twice { owner: String, slot: String },
    /// A `reads` name that is no field of the slot's contexts.
    ReadsOutside {
        owner: String,
        slot: String,
        name: String,
    },
    /// In a lighting slot, the text reads `<context>.<field>` and `reads` does not list the field.
    UnlistedRead {
        owner: String,
        slot: String,
        name: String,
    },
    /// Two owners' vertex code writes one own varying (`own0`, `own1`): the later would take the earlier's value.
    OwnVaryingTwice {
        first: String,
        second: String,
        name: &'static str,
    },
}

impl core::fmt::Display for FillError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            FillError::UnknownSlot { owner, slot } => {
                write!(f, "{owner}: `{slot}` is not a slot")
            }
            FillError::BadOwner(owner) => write!(f, "`{owner}` cannot name a slot's function"),
            FillError::Twice { owner, slot } => {
                write!(f, "{owner} contributes to `{slot}` twice")
            }
            FillError::ReadsOutside { owner, slot, name } => write!(
                f,
                "{owner} in `{slot}`: `{name}` is not in the slot's context (a lighting slot reads only what a G-buffer could hold)"
            ),
            FillError::UnlistedRead { owner, slot, name } => {
                write!(f, "{owner} in `{slot}`: reads `{name}` without listing it in `reads`")
            }
            FillError::OwnVaryingTwice { first, second, name } => {
                write!(f, "{first} and {second} both write `vertex.{name}`, which has one writer")
            }
        }
    }
}

/// Text with its line map, as it is written.
pub(crate) struct Lines {
    pub text: String,
    pub runs: Vec<LineRun>,
    pub modules: Vec<String>,
    out_lines: u32,
}

impl Lines {
    pub fn new(modules: Vec<String>, capacity: usize) -> Self {
        Lines {
            text: String::with_capacity(capacity),
            runs: Vec::new(),
            modules,
            out_lines: 0,
        }
    }

    /// The index of `module` in the list, added when new.
    pub fn module(&mut self, module: &str) -> u32 {
        match self.modules.iter().position(|m| m == module) {
            Some(i) => i as u32,
            None => {
                self.modules.push(String::from(module));
                (self.modules.len() - 1) as u32
            }
        }
    }

    pub fn emit(&mut self, module: u32, line_number: u32, line: &str) {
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
}

/// Checks `contributions` against the rules (slots, owners, reads, one writer an own varying), whatever the template.
pub fn check_contributions(contributions: &[Contribution<'_>]) -> Result<(), FillError> {
    for (i, c) in contributions.iter().enumerate() {
        let Some(rule) = rule(c.slot) else {
            return Err(FillError::UnknownSlot {
                owner: String::from(c.owner),
                slot: String::from(c.slot),
            });
        };
        if !is_owner(c.owner) {
            return Err(FillError::BadOwner(String::from(c.owner)));
        }
        if contributions[..i]
            .iter()
            .any(|e| e.slot == c.slot && function_owner(e.owner).eq(function_owner(c.owner)))
        {
            return Err(FillError::Twice {
                owner: String::from(c.owner),
                slot: String::from(c.slot),
            });
        }
        for name in c.reads {
            if !rule.contexts.iter().any(|ctx| ctx.field(name).is_some()) {
                return Err(FillError::ReadsOutside {
                    owner: String::from(c.owner),
                    slot: String::from(c.slot),
                    name: String::from(*name),
                });
            }
        }
        let lighting = slot(c.slot).is_some_and(|s| s.half == SlotHalf::Lighting);
        if lighting {
            for ctx in rule.contexts {
                for field in field_reads(c.wgsl, ctx.var) {
                    if !c.reads.contains(&field) {
                        return Err(FillError::UnlistedRead {
                            owner: String::from(c.owner),
                            slot: String::from(c.slot),
                            name: String::from(field),
                        });
                    }
                }
            }
        }
    }
    for (lane, name) in OWN_LANES.into_iter().enumerate() {
        let mut writers = contributions
            .iter()
            .filter(|c| in_vertex_half(c.slot) && writes_own_varying(c.wgsl, lane))
            .map(|c| c.owner);
        let Some(first) = writers.next() else {
            continue;
        };
        if let Some(second) = writers.find(|owner| *owner != first) {
            return Err(FillError::OwnVaryingTwice {
                first: String::from(first),
                second: String::from(second),
                name,
            });
        }
    }
    Ok(())
}

/// Whether `slot`'s code runs in the vertex stage: its function takes the vertex context. (`vertex.definitions` is
/// module-scope text, which the surface slots read too.)
pub(crate) fn in_vertex(slot: &str) -> bool {
    rule(slot).is_some_and(|r| r.contexts.iter().any(|ctx| ctx.name == VERTEX.name))
}

/// Whether `slot`'s text may write the vertex context: a vertex slot's, or the vertex half's module-scope text
/// (a helper the slot's code calls).
fn in_vertex_half(slot: &str) -> bool {
    slot == "vertex.definitions" || in_vertex(slot)
}

/// `composed` with `contributions` placed (the module notes). `contributions` must have passed
/// [`check_contributions`].
pub(crate) fn fill(composed: &Composed, contributions: &[Contribution<'_>]) -> Lines {
    fill_guarded(composed, contributions, &[])
}

/// [`fill`], each contribution's call under its guard: `guards[i]`, a WGSL condition, wraps contribution `i`'s call
/// as `if (<condition>) { <call> }` (the frame's shading models, `crate::frame`: code for one model in a variant
/// that shades several). No guard for a contribution past the list's end; a definitions slot has no call to guard.
pub(crate) fn fill_guarded(
    composed: &Composed,
    contributions: &[Contribution<'_>],
    guards: &[Option<&str>],
) -> Lines {
    let mut lines = Lines::new(composed.modules().to_vec(), composed.text().len() + 256);
    // The contributions in placing order: layer, then given order (a stable sort of indices).
    let mut order: Vec<usize> = (0..contributions.len()).collect();
    order.sort_by_key(|&i| contributions[i].layer);
    // The contributions whose marker was met, in the order their calls were written.
    let mut placed: Vec<usize> = Vec::new();
    let mut runs = composed.line_runs().iter();
    let mut run = runs.next();
    let mut call = String::new();
    for (index, line) in composed.text().lines().enumerate() {
        let out_line = index as u32 + 1;
        while run.is_some_and(|r| out_line >= r.out_first + r.count) {
            run = runs.next();
        }
        let (module, src_line) = run
            .map(|r| (r.module, r.src_first + (out_line - r.out_first)))
            .unwrap_or((0, 0));
        lines.emit(module, src_line, line);
        let trimmed = line.trim_start_matches([' ', '\t']);
        let Some(rest) = trimmed.strip_prefix(SLOT_MARKER) else {
            continue;
        };
        if !rest.starts_with([' ', '\t']) {
            continue;
        }
        let name = rest.trim();
        let Some(rule) = rule(name) else { continue };
        let indent = &line[..line.len() - trimmed.len()];
        for &i in &order {
            let c = &contributions[i];
            if c.slot != name || placed.contains(&i) {
                continue;
            }
            placed.push(i);
            let source = lines.module(c.source);
            call.clear();
            call.push_str(indent);
            let guard = guards.get(i).copied().flatten();
            if let Some(condition) = guard {
                let _ = write!(call, "if ({condition}) {{ ");
            }
            let mut args = String::new();
            for (n, ctx) in rule.contexts.iter().enumerate() {
                if n > 0 {
                    args.push_str(", ");
                }
                args.push('&');
                args.push_str(ctx.var);
            }
            match rule.kind {
                SlotKind::Definitions => continue,
                SlotKind::Statement => {
                    let _ = write!(call, "{}({args});", function_name(c));
                }
                SlotKind::Value { target, .. } => {
                    let sep = if args.is_empty() { "" } else { ", " };
                    let _ = write!(
                        call,
                        "{target} = {}({args}{sep}{target});",
                        function_name(c)
                    );
                }
            }
            if guard.is_some() {
                call.push_str(" }");
            }
            lines.emit(source, c.line, &call);
        }
    }
    // The functions and definitions, in the order their markers placed them.
    for &i in &placed {
        let c = &contributions[i];
        let rule = rule(c.slot).expect("checked");
        let source = lines.module(c.source);
        lines.emit(source, c.line, "");
        let body_lines = c.wgsl.lines().count() as u32;
        let last = c.line + body_lines.saturating_sub(1);
        if rule.kind == SlotKind::Definitions {
            for (n, text) in c.wgsl.lines().enumerate() {
                lines.emit(source, c.line + n as u32, text.trim_end_matches('\r'));
            }
            continue;
        }
        let mut header = String::new();
        let _ = write!(header, "fn {}(", function_name(c));
        for (n, ctx) in rule.contexts.iter().enumerate() {
            if n > 0 {
                header.push_str(", ");
            }
            let _ = write!(header, "{}: ptr<function, {}>", ctx.var, ctx.name);
        }
        match rule.kind {
            SlotKind::Value { ty, .. } => {
                let sep = if rule.contexts.is_empty() { "" } else { ", " };
                let _ = write!(header, "{sep}value: {ty}) -> {ty} {{");
            }
            _ => header.push_str(") {"),
        }
        lines.emit(source, c.line, &header);
        for (n, text) in c.wgsl.lines().enumerate() {
            let text = text.trim_end_matches('\r');
            if text.is_empty() {
                lines.emit(source, c.line + n as u32, "");
            } else {
                let mut indented = String::with_capacity(text.len() + 4);
                indented.push_str("    ");
                indented.push_str(text);
                lines.emit(source, c.line + n as u32, &indented);
            }
        }
        lines.emit(source, last, "}");
    }
    lines
}

/// `<owner>__<slot>`, a `-` of the owner and a `.` of the slot made `_`.
fn function_name(c: &Contribution<'_>) -> String {
    let mut name: String = function_owner(c.owner).collect();
    name.push_str("__");
    name.extend(c.slot.chars().map(|ch| if ch == '.' { '_' } else { ch }));
    name
}

/// `owner` as a WGSL name holds it: a `-` made `_`.
pub(crate) fn function_owner(owner: &str) -> impl Iterator<Item = char> + '_ {
    owner.chars().map(|ch| if ch == '-' { '_' } else { ch })
}

/// An owner: a letter, then letters, digits, `_` and `-`, with no `__` once a `-` is made `_`, and not ending in `_`
/// (which would make `__` before the slot's name ambiguous).
fn is_owner(owner: &str) -> bool {
    let name: String = function_owner(owner).collect();
    owner.starts_with(|c: char| c.is_ascii_alphabetic())
        && owner
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        && !name.contains("__")
        && !name.ends_with('_')
        && is_identifier(&name)
}

/// The fields `text` reads as `<var>.<field>` (also `(*<var>).<field>`), each once, in text order. Comments are
/// skipped.
fn field_reads<'t>(text: &'t str, var: &str) -> Vec<&'t str> {
    let mut out: Vec<&str> = Vec::new();
    for line in text.lines() {
        let code = match line.find("//") {
            Some(at) => &line[..at],
            None => line,
        };
        let bytes = code.as_bytes();
        let mut from = 0;
        while let Some(at) = code[from..].find(var) {
            let start = from + at;
            let end = start + var.len();
            from = end;
            let before_ok = start == 0 || {
                let b = bytes[start - 1];
                !(b.is_ascii_alphanumeric() || b == b'_')
            };
            if !before_ok {
                continue;
            }
            let mut rest = &code[end..];
            if let Some(r) = rest.strip_prefix(')') {
                // `(*var).field`
                if start >= 2 && &code[start - 2..start] == "(*" {
                    rest = r;
                } else {
                    continue;
                }
            }
            let Some(rest) = rest.strip_prefix('.') else {
                continue;
            };
            let len = rest
                .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                .unwrap_or(rest.len());
            if len > 0 && !out.contains(&&rest[..len]) {
                out.push(&rest[..len]);
            }
        }
    }
    out
}
