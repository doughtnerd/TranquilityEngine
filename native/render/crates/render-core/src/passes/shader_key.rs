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
//! Code in a slot with contexts is placed where the template holds the slot (seam S0h: the four templates include
//! `composer/contexts` for a key with code and hold the slots of `render_shader::placed`'s table, written out in
//! `layouts.md`, "Slots as placed"). Code for a slot no template holds yet (the lighting slots until CM4, a
//! layer's until its task) is refused by name (`FrameError::NotPlaced`) and the key has no pipeline.
//!
//! **How it is handed in** (seam S0g; layout revision 12). The frame's registered shaders, features and plugins
//! reach [`registered`] through the kinds a pass already hands in: the kind that holds them answers
//! `Kind::shaders` (`fn shaders(&self) -> Option<Shaders<'_>> { Some(self.registered.view()) }`, one line in its
//! file), and `Kinds::shaders` gives the first kind's. A material's shader, keywords, features and shading model
//! reach a key through [`Of`]: they are four columns of its row (`Material.shader`, `keywords`, `features`,
//! `shading_model`), a kind that plans a draw of a material row gives the record the row's words
//! (`DrawRecord::with_shader(ShaderWords::of_material(..))`, as the mesh kinds do), [`Of::record`] reads them and
//! [`scene`] and [`caster`] write them into the full key. So a row that names a registered shader draws with that
//! shader's module in all four passes, and one that names what is not registered has no module and is not drawn.
//!
//! The caster templates hold the vertex slots and the alpha's (ruling R100: what moves a surface moves its shadow):
//! a registered shader's code is placed in all four templates, each taking the slots it holds, and a caster of it is
//! a module of its own.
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

use render_shader::frame::{
    Library, Request, Shaders, Template, WORD_FEATURES, WORD_KEYWORDS, WORD_MODELS, WORD_TEMPLATE,
};
use render_shader::geometry::GeometryVariant;
use render_shader::key::{ShaderKey, SHADER_KEY_BYTES};
use render_shader::Define;

use super::kinds::{DrawRecord, Kinds, ShaderWords};
use super::scene::VARIANT_BITS;
use crate::pipeline::keys::{FullKey, KeyTable};

/// What a draw's key is of beyond its pass's own bits: its kind (whose chunks fill the template's hooks), its
/// vertex streams (`mesh_streams`) and its material's shader words (the shader, its keywords, the features and the
/// shading models: the composer's key past its first word). The default is the plain mesh kind's with no stream,
/// of the built-in `lit` with nothing on: the colour pass's fill.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Of {
    pub kind: u8,
    pub streams: u16,
    pub shader: ShaderWords,
}

impl Of {
    /// What `record`'s key is of.
    pub(super) fn record(record: &DrawRecord) -> Self {
        Of {
            kind: record.kind,
            streams: record.streams,
            shader: record.shader,
        }
    }

    /// What `full` is of.
    fn full(full: &FullKey) -> Self {
        let words = &full.shader.features;
        Of {
            kind: full.kind,
            streams: full.streams,
            shader: ShaderWords {
                keywords: words[WORD_KEYWORDS],
                features: words[WORD_FEATURES],
                shader: full.shader.shader,
                // the set a record gives is eight bits wide ([`Self::write`] wrote it)
                models: words[WORD_MODELS] as u8,
            },
        }
    }

    /// Writes what the key is of into `full`: the kind, the streams, and the composer's key past its first word.
    fn write(&self, full: &mut FullKey) {
        full.kind = self.kind;
        full.streams = self.streams;
        full.shader.shader = self.shader.shader;
        full.shader.features[WORD_KEYWORDS] = self.shader.keywords;
        full.shader.features[WORD_FEATURES] = self.shader.features;
        full.shader.features[WORD_MODELS] = u64::from(self.shader.models);
    }
}

/// A scene pass's full key of the local value `local` (the variant in its low [`VARIANT_BITS`], then the scene
/// passes' shared three and the pass's own), for a draw of `of`, described with the layouts of `generation`: the
/// variant is the shader key's first features, the bits above it the key's `state`.
pub(super) fn scene(generation: u32, local: u32, of: Of) -> FullKey {
    let mut full = FullKey {
        generation,
        state: local >> VARIANT_BITS,
        ..FullKey::default()
    };
    of.write(&mut full);
    full.shader.features[WORD_TEMPLATE] = u64::from(local & ((1 << VARIANT_BITS) - 1));
    full
}

/// Whether the surfaces drawn with `shader` have lobes of their own (`Shaders::shapes_light`).
pub(super) fn shapes_light<K: Kinds>(shader: ShaderWords, kinds: &K) -> bool {
    let of = Of { shader, ..Of::default() };
    registered(kinds).shapes_light(&scene(0, 0, of).shader)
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
        ..FullKey::default()
    };
    of.write(&mut full);
    full.shader.features[WORD_TEMPLATE] = u64::from(local);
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

/// What the frame composes from beside the templates and the kinds' chunks: what the frame's kinds hold registered
/// (`Kinds::shaders`: the first kind's that holds any), else the built-in shaders alone. Borrowed: allocates nothing.
fn registered<K: Kinds>(kinds: &K) -> Shaders<'_> {
    kinds.shaders()
}

/// The number modules of one pass are shared by: `bits` (the bits of the key's first word that change the template's
/// text, below `shift`), and above them the chunks of the key's kind and whatever of the key past its first word
/// chooses a text (`Shaders::identity`: 0 for the default key, so the number is then the template's bits and the
/// kind's alone). Allocates nothing.
///
/// **A key the composer refuses** (a shader nobody registered, with no model named) has `identity` 0 as the default
/// key has: it is given [`REFUSED`] in its place, a number no module is ever kept under, so it is never drawn with
/// the default key's module that happens to be made already: it has no module, its pipeline fails and is counted.
fn module_of(shaders: &Shaders<'_>, bits: u64, shift: u32, full: &FullKey, hooks_hash: u64) -> u64 {
    let key = &full.shader;
    let mut identity = shaders.identity(key);
    if identity == 0 && (key.shader != 0 || key.features[WORD_KEYWORDS..] != [0; 3]) {
        identity = REFUSED;
    }
    bits ^ (hooks_hash ^ identity) << shift
}

/// What [`module_of`] gives a refused key in the place of the composer's identity ("refused", in ASCII).
const REFUSED: u64 = 0x7265_6675_7365_6400;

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

/// The most names a caster's bits define (`shadows/caster.rs`' `NAMES_MOST`).
const CASTER_NAMES_MOST: usize = 11;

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
/// (a set of another version is not read). **2** (seam S0h): the local maps' `POINT` and `OVER` moved from bits 11
/// and 12 of a caster key's first word to 14 and 15, above the casters' three reserved places; the scene passes'
/// recorded keys did not move (their state is the bits above the variant, shifted down, whatever the variant's
/// width). **3** (task D9s): the local maps have neither bit any more (a point light's face is drawn as a spot light's
/// map is), and their generation starts where the cascades' does.
const EXPORT_VERSION: u16 = 3;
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
    for (_, full) in table.iter(pass) {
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
    use render_abi::tables::shading_model;
    use render_shader::frame::{model_bit, Code, Plugin, Shader};
    use render_shader::frame::{COLOUR, GEOMETRY};
    use render_shader::kind::{Hook, Hooks};

    use super::super::kinds::{And, End, Kind};
    use super::super::shader;
    use super::*;
    use crate::pipeline::keys;

    #[test]
    fn the_passes_bits_sit_above_the_reserved_variant_bits_and_a_keys_state_is_what_it_was() {
        use super::super::scene::{KEY_COLOUR_BYTES, KEY_MIRRORED, KEY_SPLIT, PASS_KEY_BITS};
        // the variant keeps sixteen bits: the fifteen a variant has and the free one (seam S0h)
        assert_eq!(VARIANT_BITS, 16);
        assert_eq!(
            [KEY_MIRRORED, KEY_SPLIT, KEY_COLOUR_BYTES],
            [1 << 16, 1 << 17, 1 << 18]
        );
        assert_eq!(VARIANT_BITS + PASS_KEY_BITS, keys::LOCAL_BITS);
        // a full key's state is the bits above the variant, shifted down: what it was with eleven bits below
        let full = scene(3, KEY_MIRRORED | KEY_COLOUR_BYTES | 0x7ff, Of::default());
        assert_eq!((full.state, full.shader.features[WORD_TEMPLATE]), (0b101, 0x7ff));
        // the free bit is no variant's yet: a key asked with it is the key without it
        let reserved = u32::from(GeometryVariant::RESERVED);
        let with = scene(3, KEY_SPLIT | reserved | 0b11, Of::default());
        assert_eq!(scene_parts(&with), scene_parts(&scene(3, KEY_SPLIT | 0b11, Of::default())));
    }

    #[test]
    fn a_full_key_gives_back_what_it_was_made_of() {
        let of = Of {
            kind: 9,
            streams: 0x21,
            ..Of::default()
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
            "fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    kind.position = (*in).position + (*in).kind_offset;
    kind.previous = kind.position;
    return kind;
}
",
        )
        .with(
            Hook::CasterVertex,
            "fn kind_vertex(in: ptr<function, VertexIn>) -> KindVertex {
    var kind = kind_bound(*in);
    kind.position = (*in).position + (*in).kind_offset;
    return kind;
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

    /// Whether every line of `plain` is in `text`, in its order: `text` is `plain` with lines added.
    fn holds_in_order(text: &str, plain: &str) -> bool {
        let mut lines = text.lines();
        plain.lines().all(|line| lines.any(|other| other == line))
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
                &["NORMAL", "CUTOUT", "CLAMP", "FADE", "TURN", "HASHED", "FRAGMENT"][..],
            ),
            (
                "local_caster",
                LOCAL,
                &["NORMAL", "CUTOUT", "FADE", "TURN", "HASHED", "FRAGMENT"][..],
            ),
        ] {
            for set in 0..1u32 << names.len() {
                let mut on = [""; 8];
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
        assert_eq!(compared, 2 * (128 + 64));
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
        // the default key's text with lines added: the slots' contexts (a key with code has them) and the code
        assert!(holds_in_order(&glow_text, &plain) && !holds_in_order(&plain, &glow_text));
        assert!(glow_text.contains("GLOW_GAIN: f32 = 1.0") && glow_text.contains("struct SurfaceCtx {"));
        assert!(!plain.contains("struct SurfaceCtx {"));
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

    /// A registered shader's id: past the built-ins, and no count of what was loaded.
    const GLOW: u32 = 0x676c_6f77;

    static GLOW_CODE: [Code<'static>; 1] = [Code::new(Contribution::new(
        "asset",
        "fragment.definitions",
        "#ifdef KW_BRIGHT\nconst GLOW_GAIN: f32 = 4.0;\n#else\nconst GLOW_GAIN: f32 = 1.0;\n#endif",
        &[],
    ))];

    static GLOW_SHADERS: [Shader<'static>; 1] = [Shader {
        id: GLOW,
        name: "shaders/glow",
        model: ShadingModel::Default,
        keywords: &["KW_BRIGHT"],
        code: &GLOW_CODE,
    }];

    /// A kind that holds what is registered (one shader with one keyword) and draws nothing.
    struct Holder;

    impl Kind for Holder {
        const NAME: &'static str = "holder";

        fn shaders(&self) -> Option<Shaders<'_>> {
            Some(Shaders {
                shaders: &GLOW_SHADERS,
                features: &[],
                plugins: &[],
            })
        }
    }

    #[test]
    fn a_material_rows_words_are_its_records_and_its_keys_past_the_first_word() {
        // the row's columns as the composer's words: two `u32` a word, the low one first; a model by its bit
        let words = ShaderWords::of_material(GLOW, [1, 0x8000_0000], [3, 1], shading_model::HAIR);
        assert_eq!(
            words,
            ShaderWords {
                keywords: 1 | 1 << 63,
                features: 3 | 1 << 32,
                shader: GLOW,
                models: model_bit(ShadingModel::Hair),
            }
        );
        // a row of before revision 12 (zeros), and a model that is no composer model, leave the default
        let none = [0u32; 2];
        assert_eq!(
            ShaderWords::of_material(0, none, none, shading_model::DEFAULT),
            ShaderWords::default()
        );
        for model in [shading_model::IMPOSTOR, 8, 200] {
            assert_eq!(ShaderWords::of_material(0, none, none, model).models, 0);
        }
        for model in shading_model::UNLIT..=shading_model::SPRITE {
            assert_eq!(ShaderWords::of_material(0, none, none, model).models, 1 << model);
        }
        // a record carries them, and what its key is of reads them
        let record = DrawRecord::mesh(3, 1, 1)
            .with_vertices(0, 8, false)
            .with_shader(words);
        let of = Of::record(&record);
        assert_eq!((of.kind, of.streams, of.shader), (3, 8, words));
        // a scene pass's key and a caster's: the composer's key word for word, and taken apart again
        let variant = u32::from(GeometryVariant::NORMAL);
        let full = scene(5, 0b1 << VARIANT_BITS | variant, of);
        assert_eq!(full.shader.shader, GLOW);
        assert_eq!(
            full.shader.features,
            [
                u64::from(variant),
                words.keywords,
                words.features,
                u64::from(words.models)
            ]
        );
        assert_eq!(scene_parts(&full).3, of);
        let cast = caster(5, 0b11, of);
        assert_eq!(cast.shader.shader, GLOW);
        assert_eq!(cast.shader.features[WORD_KEYWORDS..], full.shader.features[WORD_KEYWORDS..]);
        assert_eq!(caster_parts(&cast), (5, 0b11, of));
        // a record with no words: the key every pass asked for before
        let plain = Of::record(&DrawRecord::mesh(3, 1, 1).with_vertices(0, 8, false));
        let before = scene(5, variant, plain);
        assert_eq!((before.shader.shader, before.shader.features), (0, [u64::from(variant), 0, 0, 0]));
        assert_ne!(scene(5, variant, of), before);
        assert_ne!(caster(5, 0b11, of), caster(5, 0b11, plain));
    }

    #[test]
    fn what_the_kinds_registered_composes_and_what_nobody_registered_has_no_module_nor_another_keys() {
        let kinds = And(Holder, End);
        // the table's first kind that holds any answers; a table of none: the built-in shaders alone
        assert_eq!(kinds.shaders().shaders.len(), 1);
        assert_eq!(And(Holder, And(Holder, End)).shaders().shaders[0].id, GLOW);
        assert!(End.shaders().shaders.is_empty());
        let variant = u32::from(GeometryVariant::NORMAL);
        let lit = scene(1, variant, Of::default());
        let bright = scene(
            1,
            variant,
            Of {
                shader: ShaderWords::of_material(GLOW, [1, 0], [0, 0], shading_model::DEFAULT),
                ..Of::default()
            },
        );
        let mut plain = String::new();
        assert!(scene_text(&GEOMETRY, &lit, &kinds, &mut plain));
        assert_eq!(plain, GeometryVariant::new(variant as u16).compose().unwrap().text());
        for template in [&GEOMETRY, &COLOUR] {
            let mut text = String::new();
            assert!(scene_text(template, &bright, &kinds, &mut text));
            assert!(text.contains("GLOW_GAIN: f32 = 4.0"), "{}", template.name);
        }
        assert_ne!(scene_module(&bright, &kinds), scene_module(&lit, &kinds));
        // a caster of it: the template's text with the shader's code in the slots the casters hold (seam S0h), a
        // module number of its own
        let cast = caster(1, 0, Of::full(&bright));
        let cast_lit = caster(1, 0, Of::default());
        let (mut text, mut text_lit) = (String::new(), String::new());
        assert!(caster_text("caster", shader::CASTER, &[], &cast, &kinds, &mut text));
        assert!(caster_text("caster", shader::CASTER, &[], &cast_lit, &kinds, &mut text_lit));
        assert!(text.contains("GLOW_GAIN: f32 = 4.0") && !text_lit.contains("GLOW_GAIN"));
        assert!(holds_in_order(&text, &text_lit));
        assert_ne!(caster_module(0, &cast, &kinds), caster_module(0, &cast_lit, &kinds));
        // with nothing registered the key has no module, and its number is never the default key's: the manager
        // looks a module up by its number first, and would draw the row with `lit`'s that is there already
        text.clear();
        assert!(!scene_text(&GEOMETRY, &bright, &End, &mut text));
        assert!(!caster_text("caster", shader::CASTER, &[], &cast, &End, &mut text));
        assert_ne!(scene_module(&bright, &End), scene_module(&lit, &End));
        assert_ne!(caster_module(0, &cast, &End), caster_module(0, &cast_lit, &End));
        // a keyword the shader has not, a feature the frame has not, a model no shader has: no module either
        for (word, bit) in [(WORD_KEYWORDS, 1u64 << 1), (WORD_FEATURES, 1), (WORD_MODELS, 1 << 7)] {
            let mut bad = bright;
            bad.shader.features[word] = bit;
            assert!(!scene_text(&GEOMETRY, &bad, &kinds, &mut text), "word {word}");
            assert_ne!(scene_module(&bad, &kinds), scene_module(&lit, &kinds), "word {word}");
        }
    }

    #[test]
    fn a_key_with_a_materials_words_is_recorded_whole_and_read_back_into_the_key_that_composes_its_shader() {
        let kinds = And(Holder, End);
        let g = keys::Pass::Gbuffer.id();
        let variant = u32::from(GeometryVariant::NORMAL);
        let words = ShaderWords::of_material(GLOW, [1, 0], [0, 0], shading_model::UNLIT);
        let record = DrawRecord::mesh(0, 1, 1).with_shader(words);
        let asked = [
            scene(5, variant, Of::default()),
            scene(5, variant, Of::record(&record)),
        ];
        let mut table = KeyTable::default();
        let numbers = asked.map(|full| table.key(g, &full).unwrap());
        assert_ne!(numbers[0], numbers[1], "a material's shader is a key of its own");
        let mut set = Vec::new();
        export_begin(&mut set);
        assert_eq!(export(g, &table, &kinds, &mut set), 2);
        let read: Vec<Recorded> = import(&set).unwrap().collect();
        assert_eq!(read.len(), 2);
        // the shader, its keyword and the model come back with the key
        let restored = FullKey {
            generation: 9,
            ..read[1].full
        };
        assert_eq!(restored.shader, asked[1].shader);
        assert_eq!(scene_parts(&restored).3.shader, words);
        // another session: the keys asked in the recorded order get the same numbers, and the restored key
        // composes the module the first session's did
        let mut next = KeyTable::default();
        for (recorded, number) in read.iter().zip(&numbers) {
            let full = FullKey {
                generation: 9,
                ..recorded.full
            };
            assert_eq!(next.key(recorded.pass, &full), Some(*number));
        }
        let (mut first, mut second) = (String::new(), String::new());
        assert!(scene_text(&GEOMETRY, &asked[1], &kinds, &mut first));
        assert!(scene_text(&GEOMETRY, &restored, &kinds, &mut second));
        assert!(first.contains("GLOW_GAIN: f32 = 4.0"));
        assert_eq!(first, second);
        assert_eq!(scene_module(&asked[1], &kinds), scene_module(&restored, &kinds));
    }

    #[test]
    fn a_tables_keys_are_recorded_less_their_generation_and_read_back_into_the_same_numbers_order() {
        let mut gbuffer = KeyTable::default();
        let mut shadows = KeyTable::default();
        let (g, s) = (keys::Pass::Gbuffer.id(), keys::Pass::Shadows.id());
        let skinned = Of {
            kind: 3,
            streams: 8,
            ..Of::default()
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
        other[4] = other[4].wrapping_add(1);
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
