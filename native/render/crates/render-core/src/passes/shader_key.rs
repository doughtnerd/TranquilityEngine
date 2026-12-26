//! What a draw's pipeline key is made of, and the module it composes (CM3: seam S0e, then task D2's link): the one
//! place a record-drawing pass's **full key** (`pipeline::keys::FullKey`) is put together and taken apart, and the
//! one place its module's text and module key are made, for the two scene passes (geometry, colour) and the two
//! caster passes (cascades, local maps).
//!
//! A pass keeps its own bits (its `local` value: the template's variant, its raster and target bits) and asks this
//! file for the full key of `local` and what the draw is **of** ([`Of`]: its kind and its vertex streams). The full
//! key is what the pass's table interns (`KeyTable::key`) and what its pipeline source reads back ([`scene_parts`],
//! [`caster_parts`]) to describe the pipeline.
//!
//! # The composer's link
//!
//! `FullKey::shader` is the composer's key (`render_shader::frame`, "A key's words"): the first word the pass's
//! template bits, then the material shader's keywords, the frame's features and the shading models, and `shader` the
//! material's shader (0, the built-in `lit`, with every word past the first 0, is every key the passes ask for
//! today). A pass's pipeline source hands the full key and the frame's kinds to [`scene_text`] or [`caster_text`]
//! for the module's text and to [`scene_module`] or [`caster_module`] for the number modules are shared by; both
//! read the **whole** key, so a key with a registered shader, a keyword, a feature or another shading model
//! composes that module with no pass naming any of it. With the default key the text is what the pass composed
//! before the link (the scene passes: byte for byte; the casters: the lines their resolver gave, less its empty
//! ones) and the module key is the same number.
//!
//! # What the later tasks fill, and where (none of them in a pass's file)
//!
//! | task | what it hands in | where |
//! |---|---|---|
//! | D3′, a kind's vertex stage, vertex colours | the kind's chunks (`Kind::hooks`: `Hook::VertexInputs`, `Vertex`, `Varyings`, `CasterVertex`), a template bit and its `#ifdef` | its kind's file; the template and `render_shader::geometry` |
//! | D5a, a plugin file's shader text | a `frame::Plugin`: its code slot by slot (`frame::Code`, vertex and surface halves), behind a feature of `Shaders::features` | [`registered`] |
//! | D6, a shader graph | a `frame::Shader` (an id from `frame::FIRST_SHADER_ID`, stable across sessions) whose code is the graph's functions' bodies, one a slot of the surface half | [`registered`] |
//! | D18′, hair, eye, skin, glass | a `frame::Plugin` with no feature whose code is `Code::of(.., model_bit(model))` in the lighting slots, each with its `reads` (the G-buffer's fields and the slot's own: `fill::SLOT_RULES`); the material's model is the key's model word | `render_shader`, [`registered`] |
//! | D22, a user's shader asset | a `frame::Shader`: its text at `fragment.definitions`, its call in a surface slot, its `KW_*` keywords (bit `i` of the key's keyword word), the asset's file and line in each `Contribution` | [`registered`] |
//!
//! Code in a slot with contexts is placed once the template holds them (it includes `composer/contexts`: the
//! geometry template's move, task D3′); until then the composer refuses it by name and the key has no pipeline.
//!
//! **What is still to be handed in** (edits outside this file, each one line or a field): the frame's registered
//! shaders reach [`registered`] through the kinds a pass already hands in (`Kinds` gains a `shaders()` beside
//! `hooks()`); a material's shader, keywords and model reach a key through [`Of`] (`DrawRecord` gains the material's
//! `ShaderKey` words, [`Of::record`] reads them, [`scene`] and [`caster`] write them).
//!
//! # Keys across sessions (task D19's warm-up)
//!
//! A key's number is its place in a table, per session; what is recorded is the full key less its generation
//! ([`export`]: the pass, the kind with its chunks' hash, the streams, the state bits, the shader key), and it is
//! read back with [`import`], each key then asked of its pass's table with the generation of the day. The bits keep
//! their meaning as long as the tables they index are append-only, which is their rule.
//!
//! Composing allocates (a module is composed when its pipeline is first asked for, never in a steady frame); the
//! keys are pure data.

use alloc::string::String;
use alloc::vec::Vec;

use render_shader::frame::{Library, Request, Shaders, Template};
use render_shader::geometry::GeometryVariant;
use render_shader::key::{ShaderKey, SHADER_KEY_BYTES};
use render_shader::Define;

use super::kinds::{DrawRecord, Kinds};
use super::scene::VARIANT_BITS;
use crate::pipeline::keys::{self, FullKey, KeyTable};

/// What a draw's key is of beyond its pass's own bits: its kind (whose chunks fill the template's hooks) and its
/// vertex streams (`mesh_streams`). The default is the plain mesh kind's with no stream: the colour pass's fill.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Of {
    pub kind: u8,
    pub streams: u16,
}

impl Of {
    /// What `record`'s key is of.
    pub(super) fn record(record: &DrawRecord) -> Self {
        Of {
            kind: record.kind,
            streams: record.streams,
        }
    }

    /// What `full` is of.
    fn full(full: &FullKey) -> Self {
        Of {
            kind: full.kind,
            streams: full.streams,
        }
    }
}

/// A scene pass's full key of the local value `local` (the variant in its low [`VARIANT_BITS`], then the scene
/// passes' shared three and the pass's own), for a draw of `of`, described with the layouts of `generation`: the
/// variant is the shader key's first features, the bits above it the key's `state`.
pub(super) fn scene(generation: u32, local: u32, of: Of) -> FullKey {
    let mut full = FullKey {
        generation,
        state: local >> VARIANT_BITS,
        streams: of.streams,
        kind: of.kind,
        ..FullKey::default()
    };
    full.shader.features[0] = u64::from(local & ((1 << VARIANT_BITS) - 1));
    full
}

/// What [`scene`] was made of: the generation, the bits beyond the variant (as a local value has them), the variant,
/// and what the draw is of.
pub(super) fn scene_parts(full: &FullKey) -> (u32, u32, GeometryVariant, Of) {
    (
        full.generation,
        full.state << VARIANT_BITS,
        variant_of(full),
        Of::full(full),
    )
}

/// A shadow pass's full key of `local` (the draw's bits as the pass's keys order them, the bits that change the
/// shader's text lowest: the shader key's first features), for a caster of `of`, described with the layouts of
/// `generation`.
pub(super) fn caster(generation: u32, local: u32, of: Of) -> FullKey {
    let mut full = FullKey {
        generation,
        streams: of.streams,
        kind: of.kind,
        ..FullKey::default()
    };
    full.shader.features[0] = u64::from(local);
    full
}

/// What [`caster`] was made of: the generation, the local value, and what the caster is of.
pub(super) fn caster_parts(full: &FullKey) -> (u32, u32, Of) {
    (
        full.generation,
        full.shader.features[0] as u32,
        Of::full(full),
    )
}

/// The template's variant a scene pass's key holds in its first word.
fn variant_of(full: &FullKey) -> GeometryVariant {
    GeometryVariant::new(full.shader.features[0] as u16)
}

/// What the frame composes from beside the templates and the kinds (the module's notes, "What is still to be handed
/// in"): until the kinds hand in what was registered, the built-in shaders alone.
fn registered<K: Kinds>(_kinds: &K) -> Shaders<'static> {
    Shaders::BUILTIN
}

/// The number modules of one pass are shared by: `bits` (the bits of the key's first word that change the template's
/// text, below `shift`), and above them the chunks of the key's kind and whatever of the key past its first word
/// chooses a text (`Shaders::identity`: 0 for the default key, so the number is then the template's bits and the
/// kind's alone). Allocates nothing.
fn module_of(shaders: &Shaders<'_>, bits: u64, shift: u32, full: &FullKey, hooks_hash: u64) -> u64 {
    bits ^ (hooks_hash ^ shaders.identity(&full.shader)) << shift
}

/// The text of `full`'s module: `template` composed for the pass's `defines`, the chunks of the key's kind and the
/// key's shader (`render_shader::frame`). False for a key that has no module (the composer refuses it).
fn compose_into<K: Kinds>(
    shaders: &Shaders<'_>,
    template: &Template<'_>,
    defines: &[Define<'_>],
    full: &FullKey,
    kinds: &K,
    text: &mut String,
) -> bool {
    let hooks = kinds.hooks(full.kind);
    match shaders.compose(&Request {
        template,
        defines,
        hooks: &hooks,
        key: &full.shader,
    }) {
        Ok(module) => {
            text.push_str(module.text());
            true
        }
        Err(_) => false,
    }
}

/// A scene pass's module key of `full`: its variant, its kind's chunks and its shader (the handedness and the
/// generation choose an entry point and a layout, not a module).
pub(super) fn scene_module<K: Kinds>(full: &FullKey, kinds: &K) -> u64 {
    module_of(
        &registered(kinds),
        u64::from(variant_of(full).bits()),
        VARIANT_BITS,
        full,
        kinds.hooks(full.kind).hash(),
    )
}

/// A scene pass's module of `full`, onto `text`: `template` (the geometry template, or the colour pass's over it)
/// composed for the key.
pub(super) fn scene_text<K: Kinds>(
    template: &Template<'_>,
    full: &FullKey,
    kinds: &K,
    text: &mut String,
) -> bool {
    compose_into(
        &registered(kinds),
        template,
        &variant_of(full).defines(),
        full,
        kinds,
        text,
    )
}

/// The bits a shadow pass's module key keeps for the template's own (`bits`, the pass's `module_of`).
const CASTER_MODULE_BITS: u32 = 16;

/// A shadow pass's module key of `full`: `bits` (the bits of its local value that change the caster's text), its
/// kind's chunks and its shader.
pub(super) fn caster_module<K: Kinds>(bits: u32, full: &FullKey, kinds: &K) -> u64 {
    module_of(
        &registered(kinds),
        u64::from(bits),
        CASTER_MODULE_BITS,
        full,
        kinds.hooks(full.kind).hash(),
    )
}

/// The most names a caster's bits define.
const CASTER_NAMES_MOST: usize = 8;

/// A shadow pass's module of `full`, onto `text`: the caster template `source` (named `name` in the line map)
/// composed for the names the pass's bits define and the key.
pub(super) fn caster_text<K: Kinds>(
    name: &str,
    source: &str,
    names: &[&'static str],
    full: &FullKey,
    kinds: &K,
    text: &mut String,
) -> bool {
    if names.len() > CASTER_NAMES_MOST {
        return false;
    }
    let mut defines = [Define::on(""); CASTER_NAMES_MOST];
    for (define, name) in defines.iter_mut().zip(names) {
        *define = Define::on(name);
    }
    let template = Template {
        name,
        source,
        library: Library::Modules(&[]),
    };
    compose_into(
        &registered(kinds),
        &template,
        &defines[..names.len()],
        full,
        kinds,
        text,
    )
}

// ---------------------------------------------------------------------------------------------------------------------
// Keys across sessions.

/// What a recorded set of keys starts with: these four bytes, the format's version (u16), a record's bytes (u16) and
/// how many records follow (u32), little-endian.
const EXPORT_MAGIC: [u8; 4] = *b"MYKS";
/// The format's version: a change of a record's layout, or of what a pass's number or a state bit means, counts it up
/// (a set of another version is not read).
const EXPORT_VERSION: u16 = 1;
/// The bytes before the records.
const EXPORT_HEADER_BYTES: usize = 12;
/// One recorded key: the pass's range (u8), the kind (u8), the streams (u16), the state (u32), the hash of the
/// kind's chunks (u64), the shader key (`ShaderKey::bytes`).
const EXPORT_RECORD_BYTES: usize = 16 + SHADER_KEY_BYTES;

/// A recorded key read back: the pass's range, the full key with no generation (the reader gives it the generation
/// of its layouts when it asks its table for the key), and the hash of the chunks its kind had.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[allow(dead_code)]
pub(super) struct Recorded {
    pub pass: u8,
    pub full: FullKey,
    pub hooks: u64,
}

/// Starts a recorded set in `out` (emptied first). Follow it with each pass's [`export`].
// The warm-up (task D19) calls the three functions below; nothing of the frame does yet.
#[allow(dead_code)]
pub(super) fn export_begin(out: &mut Vec<u8>) {
    out.clear();
    out.extend_from_slice(&EXPORT_MAGIC);
    out.extend_from_slice(&EXPORT_VERSION.to_le_bytes());
    out.extend_from_slice(&(EXPORT_RECORD_BYTES as u16).to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
}

/// Adds every key `table` (the table of the pass whose range is `pass`) holds to the set begun in `out`, in the
/// order they were first asked for, and counts them in the set's head. Returns how many it added. Not a per-frame
/// path: it allocates `out`'s growth.
#[allow(dead_code)]
pub(super) fn export<K: Kinds>(pass: u8, table: &KeyTable, kinds: &K, out: &mut Vec<u8>) -> u32 {
    if out.len() < EXPORT_HEADER_BYTES || out[..4] != EXPORT_MAGIC {
        return 0;
    }
    let mut added = 0u32;
    for index in 1..=table.len() as u32 {
        // a key's number repeats ten bits of its first word: the table gives the key back for the one that fits
        let Some(full) = (0..=keys::ECHO_MASK).find_map(|echo| {
            table.full(keys::key_in(pass, index << keys::ECHO_BITS | echo)?)
        }) else {
            continue;
        };
        out.push(pass);
        out.push(full.kind);
        out.extend_from_slice(&full.streams.to_le_bytes());
        out.extend_from_slice(&full.state.to_le_bytes());
        out.extend_from_slice(&kinds.hooks(full.kind).hash().to_le_bytes());
        out.extend_from_slice(&full.shader.bytes());
        added += 1;
    }
    let mut count = [0u8; 4];
    count.copy_from_slice(&out[8..12]);
    let count = u32::from_le_bytes(count) + added;
    out[8..12].copy_from_slice(&count.to_le_bytes());
    added
}

/// The keys of a recorded set, in the order they were recorded; `None` for bytes that are no set of this version
/// (another magic, version or record length, or shorter than its count says). The reader skips a key whose kind is
/// not in the frame's table or has other chunks than `hooks` says, and one its pass refuses.
#[allow(dead_code)]
pub(super) fn import(bytes: &[u8]) -> Option<impl Iterator<Item = Recorded> + '_> {
    let head = bytes.get(..EXPORT_HEADER_BYTES)?;
    let u16_at = |at: usize| u16::from_le_bytes([head[at], head[at + 1]]);
    if head[..4] != EXPORT_MAGIC
        || u16_at(4) != EXPORT_VERSION
        || usize::from(u16_at(6)) != EXPORT_RECORD_BYTES
    {
        return None;
    }
    let count = u32::from_le_bytes([head[8], head[9], head[10], head[11]]) as usize;
    let records = bytes
        .get(EXPORT_HEADER_BYTES..)?
        .get(..count.checked_mul(EXPORT_RECORD_BYTES)?)?;
    Some(records.chunks_exact(EXPORT_RECORD_BYTES).map(|record| {
        let mut hooks = [0u8; 8];
        hooks.copy_from_slice(&record[8..16]);
        let mut shader = [0u8; SHADER_KEY_BYTES];
        shader.copy_from_slice(&record[16..]);
        Recorded {
            pass: record[0],
            full: FullKey {
                shader: ShaderKey::from_bytes(&shader),
                generation: 0,
                state: u32::from_le_bytes([record[4], record[5], record[6], record[7]]),
                streams: u16::from_le_bytes([record[2], record[3]]),
                kind: record[1],
            },
            hooks: u64::from_le_bytes(hooks),
        }
    }))
}

#[cfg(test)]
mod tests {
    use alloc::string::String;
    use alloc::vec::Vec;

    use render_shader::context::ShadingModel;
    use render_shader::fill::Contribution;
    use render_shader::frame::{model_bit, Code, Plugin, Shader, WORD_KEYWORDS, WORD_MODELS};
    use render_shader::frame::{COLOUR, GEOMETRY};
    use render_shader::kind::{Hook, Hooks};

    use super::super::kinds::End;
    use super::super::shader;
    use super::*;

    #[test]
    fn a_full_key_gives_back_what_it_was_made_of() {
        let of = Of {
            kind: 9,
            streams: 0x21,
        };
        // a scene pass's: the variant below, the pass's bits above
        let variant = (1 << VARIANT_BITS) - 3;
        let local = 0b101 << VARIANT_BITS | variant;
        let full = scene(7, local, of);
        assert_eq!(
            scene_parts(&full),
            (7, 0b101 << VARIANT_BITS, GeometryVariant::new(variant as u16), of)
        );
        assert_eq!((full.kind, full.streams, full.shader.shader), (9, 0x21, 0));
        // a caster's: its local value whole
        let full = caster(3, 0x1ff, of);
        assert_eq!(caster_parts(&full), (3, 0x1ff, of));
        // what a draw is of is part of the key
        assert_ne!(scene(7, local, of), scene(7, local, Of::default()));
        assert_ne!(caster(3, 0x1ff, of), caster(3, 0x1ff, Of::default()));
    }

    /// A kind's chunks of the test's own: a stream that moves the position, in the scene templates and the casters.
    const HOOKS: Hooks = Hooks::NONE
        .with(
            Hook::VertexInputs,
            "    @location(8) kind_offset: vec3f,\n",
        )
        .with(
            Hook::Vertex,
            "fn kind_vertex(in: ptr<function, VertexIn>, instance: Instance) -> vec3f {
    (*in).position = (*in).position + (*in).kind_offset;
    return (*in).position;
}
",
        )
        .with(
            Hook::CasterVertex,
            "fn kind_caster_vertex(in: ptr<function, VertexIn>, instance_index: u32) {
    (*in).position = (*in).position + (*in).kind_offset;
}
",
        );

    fn composed(
        shaders: &Shaders<'_>,
        template: &Template<'_>,
        defines: &[Define<'_>],
        hooks: &Hooks,
        key: &ShaderKey,
    ) -> Option<String> {
        shaders
            .compose(&Request {
                template,
                defines,
                hooks,
                key,
            })
            .ok()
            .map(|module| module.into_text())
    }

    #[test]
    fn the_default_keys_scene_modules_are_the_templates_variants_and_their_numbers_the_variants_bits() {
        let mut text = String::new();
        for bits in [0u32, 0b11, 0b111, 0x7ff, 0x133] {
            let full = scene(4, 0b101 << VARIANT_BITS | bits, Of::default());
            let variant = GeometryVariant::new(bits as u16);
            // the number: the variant alone (the state above it and the generation choose no module)
            assert_eq!(scene_module(&full, &End), u64::from(variant.bits()));
            text.clear();
            assert!(scene_text(&GEOMETRY, &full, &End, &mut text));
            assert_eq!(text, variant.compose().unwrap().text());
            text.clear();
            assert!(scene_text(&COLOUR, &full, &End, &mut text));
            assert_eq!(text, render_shader::colour::compose(variant).unwrap().text());
        }
    }

    /// `text` less its empty lines.
    fn lines_of(text: &str) -> Vec<&str> {
        text.lines().filter(|line| !line.is_empty()).collect()
    }

    #[test]
    fn a_casters_module_is_its_resolvers_lines_less_the_empty_ones_for_every_set_of_names_and_a_kind() {
        const LOCAL: &str = include_str!("../../../../shaders/local_caster.wgsl");
        let full = caster(2, 0, Of::default());
        let mut text = String::new();
        let mut compared = 0;
        for (name, source, names) in [
            (
                "caster",
                shader::CASTER,
                &["NORMAL", "CUTOUT", "CLAMP", "FADE", "TURN", "FRAGMENT"][..],
            ),
            (
                "local_caster",
                LOCAL,
                &["NORMAL", "CUTOUT", "FADE", "TURN", "POINT", "OVER", "FRAGMENT"][..],
            ),
        ] {
            for set in 0..1u32 << names.len() {
                let mut on = [""; 7];
                let mut count = 0;
                for (at, define) in names.iter().enumerate() {
                    if set & (1 << at) != 0 {
                        on[count] = *define;
                        count += 1;
                    }
                }
                text.clear();
                assert!(caster_text(name, source, &on[..count], &full, &End, &mut text));
                let resolved = shader::resolve(source, &on[..count]).unwrap();
                assert_eq!(lines_of(&text), lines_of(&resolved), "{name} {set:#b}");
                // the composer leaves out exactly the lines the resolver left empty in a line's place
                assert!(text.len() <= resolved.len());
                // with a kind's chunks: the same lines again
                let defines: Vec<Define<'_>> = on[..count].iter().map(|n| Define::on(n)).collect();
                let template = Template {
                    name,
                    source,
                    library: Library::Modules(&[]),
                };
                let with_kind = composed(
                    &Shaders::BUILTIN,
                    &template,
                    &defines,
                    &HOOKS,
                    &ShaderKey::new(0),
                )
                .unwrap();
                let resolved = shader::resolve_with(source, &on[..count], &HOOKS).unwrap();
                assert_eq!(lines_of(&with_kind), lines_of(&resolved), "{name} {set:#b}");
                compared += 2;
            }
        }
        assert_eq!(compared, 2 * (64 + 128));
        // a caster's module key: the pass's text bits alone for the default key
        assert_eq!(caster_module(0b10110, &full, &End), 0b10110);
    }

    #[test]
    fn a_key_past_the_default_composes_what_was_registered_and_is_a_module_of_its_own() {
        const GLOW: u32 = 0x676c_6f77;
        let code = [Code::new(Contribution::new(
            "asset",
            "fragment.definitions",
            "#ifdef KW_BRIGHT\nconst GLOW_GAIN: f32 = 4.0;\n#else\nconst GLOW_GAIN: f32 = 1.0;\n#endif",
            &[],
        ))];
        let hair = [Code::of(
            Contribution::new("hair", "fragment.definitions", "const HAIR_SHIFT: f32 = 0.1;", &[]),
            model_bit(ShadingModel::Hair),
        )];
        let shaders = Shaders {
            shaders: &[Shader {
                id: GLOW,
                name: "shaders/glow",
                model: ShadingModel::Default,
                keywords: &["KW_BRIGHT"],
                code: &code,
            }],
            features: &[],
            plugins: &[Plugin {
                feature: None,
                code: &hair,
            }],
        };
        let variant = GeometryVariant::new(GeometryVariant::NORMAL);
        let default = scene(1, u32::from(variant.bits()), Of::default());
        let mut glow = default;
        glow.shader.shader = GLOW;
        let mut bright = glow;
        bright.shader.features[WORD_KEYWORDS] = 1;
        let mut haired = default;
        haired.shader.features[WORD_MODELS] = u64::from(model_bit(ShadingModel::Hair));
        let text_of = |full: &FullKey| {
            let mut text = String::new();
            compose_into(&shaders, &GEOMETRY, &variant.defines(), full, &End, &mut text)
                .then_some(text)
        };
        let plain = text_of(&default).unwrap();
        assert_eq!(plain, variant.compose().unwrap().text());
        let glow_text = text_of(&glow).unwrap();
        assert!(glow_text.starts_with(&plain) && glow_text.contains("GLOW_GAIN: f32 = 1.0"));
        assert!(text_of(&bright).unwrap().contains("GLOW_GAIN: f32 = 4.0"));
        assert!(text_of(&haired).unwrap().contains("HAIR_SHIFT"));
        // four keys of one variant and one kind: four modules
        let bits = u64::from(variant.bits());
        let numbers =
            [default, glow, bright, haired].map(|full| module_of(&shaders, bits, VARIANT_BITS, &full, 0));
        assert_eq!(numbers[0], bits);
        for (at, number) in numbers.iter().enumerate() {
            assert_eq!(number & ((1 << VARIANT_BITS) - 1), bits);
            assert!(!numbers[..at].contains(number));
        }
        // a shader nobody registered has no module, in any pass
        let mut text = String::new();
        assert!(!scene_text(&GEOMETRY, &glow, &End, &mut text));
        assert!(!caster_text("caster", shader::CASTER, &[], &glow, &End, &mut text));
        assert!(text.is_empty());
    }

    #[test]
    fn a_tables_keys_are_recorded_less_their_generation_and_read_back_into_the_same_numbers_order() {
        let mut gbuffer = KeyTable::default();
        let mut shadows = KeyTable::default();
        let (g, s) = (keys::Pass::Gbuffer.id(), keys::Pass::Shadows.id());
        let skinned = Of {
            kind: 3,
            streams: 8,
        };
        let asked = [
            (g, scene(5, 0b11 << VARIANT_BITS | 0x7ff, Of::default())),
            (g, scene(5, 0x003, skinned)),
            (g, scene(5, 0x403, skinned)),
            (s, caster(9, 0x1fff, Of::default())),
            (s, caster(9, 0x0001, skinned)),
        ];
        let mut numbers = Vec::new();
        for (pass, full) in &asked {
            let table = if *pass == g { &mut gbuffer } else { &mut shadows };
            numbers.push(table.key(*pass, full).unwrap());
        }
        let mut set = Vec::new();
        export_begin(&mut set);
        assert_eq!(export(g, &gbuffer, &End, &mut set), 3);
        assert_eq!(export(s, &shadows, &End, &mut set), 2);
        assert_eq!(set.len(), EXPORT_HEADER_BYTES + 5 * EXPORT_RECORD_BYTES);
        // read back: each key whole but its generation, in the order asked
        let read: Vec<Recorded> = import(&set).unwrap().collect();
        assert_eq!(read.len(), asked.len());
        for (recorded, (pass, full)) in read.iter().zip(&asked) {
            assert_eq!(recorded.pass, *pass);
            assert_eq!(
                recorded.full,
                FullKey {
                    generation: 0,
                    ..*full
                }
            );
            assert_eq!(recorded.hooks, 0, "no kind in this frame fills a hook");
        }
        // another session: new tables, other generations; the keys asked in the recorded order get the same
        // numbers' indices, and the same full keys
        let mut gbuffer_next = KeyTable::default();
        let mut shadows_next = KeyTable::default();
        for (recorded, number) in read.iter().zip(&numbers) {
            let (table, generation) = if recorded.pass == g {
                (&mut gbuffer_next, 2)
            } else {
                (&mut shadows_next, 1)
            };
            let full = FullKey {
                generation,
                ..recorded.full
            };
            assert_eq!(table.key(recorded.pass, &full), Some(*number));
        }
        // a device restore re-stamps in place: the set recorded after it is the same bytes
        let restored = scene(6, 0b11 << VARIANT_BITS | 0x7ff, Of::default());
        assert_eq!(gbuffer.key(g, &restored), Some(numbers[0]));
        let mut again = Vec::new();
        export_begin(&mut again);
        export(g, &gbuffer, &End, &mut again);
        export(s, &shadows, &End, &mut again);
        assert_eq!(again, set);
        // bytes that are no set of this version are not read: cut short, another version, another magic
        assert!(import(&set[..set.len() - 1]).is_none());
        let mut other = set.clone();
        other[4] = 2;
        assert!(import(&other).is_none());
        other = set.clone();
        other[0] = b'X';
        assert!(import(&other).is_none());
        assert!(import(&[]).is_none());
        // an export onto bytes that are no begun set adds nothing
        let mut none = Vec::new();
        assert_eq!(export(g, &gbuffer, &End, &mut none), 0);
        assert!(none.is_empty());
    }
}
