//! The pipeline keys' ranges, one a pass (seam T16 of `docs/plans/2026-12-core-frame.md`): which pass answers for a
//! key the manager holds. The manager never knows what a key means ([`super::PipelineSource`]); this table is how
//! one source, `render_core::passes`' dispatching source, finds the pass whose own file describes a key's pipeline,
//! so a pass adds pipelines by editing its own file only.
//!
//! **A key is `pass << 24 | local`.** The high byte is the pass's [`Pass::id`], the low 24 bits are the pass's own
//! ([`local`]). A pass makes its keys with [`key`] and reads them back with [`local`]; [`pass_of`] routes them.
//!
//! | Id | Pass | Keys | Who fills it |
//! |---|---|---|---|
//! | 0 | [`Pass::Cascades`] | `0x0000_0000..0x0100_0000` | as today: `caster_key` values (0 to 511) lie here unchanged; the cascade pass keeps its own pipelines (`pipeline_request`) until it moves onto the manager (C17) |
//! | 1 | [`Pass::Gbuffer`] | `0x0100_0000..0x0200_0000` | C7b, in `passes/gbuffer.rs` |
//! | 2 | [`Pass::Colour`] | `0x0200_0000..0x0300_0000` | F5, in `passes/colour.rs` |
//! | 3 | [`Pass::Tonemap`] | `0x0300_0000..0x0400_0000` | D11a′, in `passes/tonemap.rs` |
//! | 4 | [`Pass::Present`] | `0x0400_0000..0x0500_0000` | D23, in `passes/present.rs` |
//! | 5 | [`Pass::Shadows`] | `0x0500_0000..0x0600_0000` | C17, in `passes/shadows.rs` (seam S0a made the id and the stub) |
//! | 6 | [`Pass::LocalShadows`] | `0x0600_0000..0x0700_0000` | C7a, in `passes/local_shadows.rs` (seam S0a made the id and the stub) |
//! | 7 | [`Pass::Skin`] | `0x0700_0000..` | D14, in `passes/kinds/skin.rs` (CM3's seam S0c made ids 7 to 17 and their stubs) |
//! | 8 | [`Pass::InstanceCull`] | `0x0800_0000..` | F25, in `passes/kinds/instance_cull.rs` |
//! | 9 | [`Pass::Pyramid`] | `0x0900_0000..` | F25, in `passes/kinds/pyramid.rs` |
//! | 10 | [`Pass::ClustersEarly`] | `0x0a00_0000..` | D8b′, in `passes/kinds/clusters_early.rs` |
//! | 11 | [`Pass::ClustersLate`] | `0x0b00_0000..` | D8b′, in `passes/kinds/clusters_late.rs` |
//! | 12 | [`Pass::ClusterShadowCull`] | `0x0c00_0000..` | D8b′, in `passes/kinds/cluster_shadow_cull.rs` |
//! | 13 | [`Pass::CrowdShadowCull`] | `0x0d00_0000..` | D8c′, in `passes/kinds/crowd_shadow_cull.rs` |
//! | 14 | [`Pass::Crowds`] | `0x0e00_0000..` | D8c′, in `passes/kinds/crowds.rs` |
//! | 15 | [`Pass::Terrain`] | `0x0f00_0000..` | D17a, in `passes/kinds/terrain.rs` |
//! | 16 | [`Pass::TerrainDetails`] | `0x1000_0000..` | D17a, in `passes/kinds/terrain_details.rs` |
//! | 17 | [`Pass::HairPrepass`] | `0x1100_0000..` | D18′, in `passes/kinds/hair_prepass.rs` |
//! | 18 | [`Pass::Decals`] | `0x1200_0000..` | D15a (CM4), in `passes/kinds/decals/` |
//! | 19 | [`Pass::AmbientOcclusion`] | `0x1300_0000..` | D11c (CM4), in `passes/kinds/occlusion.rs` |
//! | 20 | [`Pass::ContactShadows`] | `0x1400_0000..` | D11c (CM4), in `passes/kinds/contact_shadows.rs` |
//! | 21 | [`Pass::VolumetricFog`] | `0x1500_0000..` | D12a (CM4), in `passes/froxels/` |
//! | 22 | [`Pass::VirtualShadows`] | `0x1600_0000..` | D8b2 (CM4), in `passes/virtual_shadows/` |
//! | 23 | [`Pass::Fog`] | `0x1700_0000..` | D12b (CM4), in `passes/fog/` |
//! | 24 | [`Pass::Sky`] | `0x1800_0000..` | D12b, in `passes/sky/` |
//! | 25 | [`Pass::Clouds`] | `0x1900_0000..` | D12b, in `passes/sky/` |
//! | 26 | [`Pass::DistanceField`] | `0x1a00_0000..` | D8c1 (CM4), in `passes/distance_field/mod.rs` |
//! | 27 | [`Pass::ManyLights`] | `0x1b00_0000..` | D8c2 (CM4), in `passes/many_lights/` |
//! | 28 | [`Pass::GlobalIllumination`] | `0x1c00_0000..` | D8c3 (CM4), in `passes/global_illumination/` |
//! | 29 | [`Pass::Temporal`] | `0x1d00_0000..` | D10′ (CM4), in `passes/temporal.rs` |
//! | 30 to 254 | none yet | | later passes ([`FIRST_FREE_ID`]): a variant of [`Pass`] and a kind's file each; a kind registered from outside the table (a test's) takes a range by its number ([`key_in`], [`range_of`]) |
//! | 255 | [`HOST_RANGE`], the host's passes | `0xff00_0000..` | the passes the host declares (`graph::spec::host`, `pass_declare`): sixteen keys a declaration, never used again. The layout names it too (`render_abi::tables::KEY_RANGE_HOST`), for the host's draw log |
//!
//! # The key of a draw, frozen for CM3 (seam S0c)
//!
//! A pass that draws the kinds' draw records (`passes/kinds`: the geometry, colour, cascade and local shadow passes,
//! and any pass a kind adds that draws them) needs more than 24 bits to say which pipeline a draw is of: the
//! template's variant, the pass's own raster bits and the layouts' generation filled all 24 before the kinds, and a
//! draw now also names its **kind** (whose chunks fill the template's hooks), its **vertex streams**
//! (`mesh_streams`, beside the eight layouts) and, from D2's link next wave, the composer's **shader key**
//! (`render_shader::key::ShaderKey`: a shader id and a 256-bit feature mask, 36 bytes packed). So such a pass's
//! `local` is not the bits themselves:
//!
//! **`local = index << 10 | echo`.** `index` (14 bits, from 1; 0 and `0x3fff` are never a draw's) is the place of the
//! draw's [`FullKey`] in the pass's own [`KeyTable`], which holds every full key the pass has asked for, each once;
//! `echo` (10 bits) repeats the low ten bits of the full key's first feature word (the template's variant bits
//! today), so a log or a test reads a draw's variant from the key alone, as before.
//!
//! **Why a table and not a wider key.** (1) Nothing wider than a table holds the 36-byte shader key: a `u64` key
//! would still need a table for it, and then be two mechanisms. (2) The 32-bit key is the ABI's: `warm_request`
//! takes 4-byte keys, `PipelineDone.key_hash` and the error ring's argument are `u32`, the draw log's `pipeline_key`
//! is `u32`, and layout revision 11 is frozen for this wave; a wider key would change four records and every
//! `PipelineSource`. (3) The manager, its index and its tests are untouched: it still holds `u32`s it never reads.
//! (4) Compute pipelines (seam S0b put them in the render key space) and the passes that draw no records (tone map,
//! present, a kind's compute passes) keep `local` as their own bits; nothing of theirs changed.
//!
//! **What follows from it.** An index is given in the order keys are first asked for, so a key's number is not the
//! same from run to run (it never was across devices: it held the layouts' generation); a recorded warm-up set must
//! name full keys, not numbers (D19 asks through the pass, which interns them). A table grows only when a key is
//! first asked for (a frame that makes a pipeline, never a steady one), from the room [`KeyTable::reserve`] took.
//!
//! **Devices.** A table holds one generation of layouts and a full table is said once: [`KeyTable`]'s notes (seam
//! S0e).
//!
//! Pure data but the table: no device.

use alloc::vec::Vec;
use core::ops::Range;

use render_abi::{Error, Status};
use render_device::{CullMode, FrontFace, RenderPipelineDesc, ShaderId, Topology};
use render_shader::key::ShaderKey;

use crate::results::{Results, SaidIn};

/// Bits of a key that are the pass's own.
pub const LOCAL_BITS: u32 = 24;
/// The mask of a key's own bits.
pub const LOCAL_MASK: u32 = (1 << LOCAL_BITS) - 1;
/// The first pass id no pass has: room for the passes after f1 (D1's pass kinds).
pub const FIRST_FREE_ID: u8 = 30;
/// The range of the passes the host declares (`graph::spec::host::HostPasses`): the last one, which no pass of the
/// engine's and no kind takes (the free ids are [`FIRST_FREE_ID`] to 254). It is no variant of [`Pass`]: no module of
/// the frame owns it, the host's table of passes answers for its keys. The layout's `KEY_RANGE_HOST`.
pub const HOST_RANGE: u8 = render_abi::tables::KEY_RANGE_HOST as u8;
/// The name of [`HOST_RANGE`], as a pass's name is its range's ([`Pass::name`]).
pub const HOST_RANGE_NAME: &str = "hostPasses";

/// The name of key range `id`: its pass's, or the host's passes'; `None` for a range nobody named.
pub const fn range_name(id: u8) -> Option<&'static str> {
    if id == HOST_RANGE {
        return Some(HOST_RANGE_NAME);
    }
    match Pass::from_id(id) {
        Some(pass) => Some(pass.name()),
        None => None,
    }
}

/// A pass that owns a range of pipeline keys.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum Pass {
    /// The main light's shadow cascades (the hybrid frame's, `passes/cascades.rs`).
    Cascades = 0,
    /// The core frame's geometry pass: every camera's G-buffer (C7b).
    Gbuffer = 1,
    /// The core frame's basic lit colour pass (F5).
    Colour = 2,
    /// Tone map and the finish's encode (D11a′).
    Tonemap = 3,
    /// Each camera's finish over the canvas (D23).
    Present = 4,
    /// The core frame's cascades: every cascaded light's, into `shadow.cascades`, with the cascade cache (C17).
    Shadows = 5,
    /// The core frame's local shadow maps: spot lights into `shadow.spot`, point lights' faces into `shadow.point`
    /// (C7a).
    LocalShadows = 6,
    /// The skin kernel: skinned and morphed vertices, written before the shadow maps (D14).
    Skin = 7,
    /// The GPU instance cull and its indirect arguments (F25).
    InstanceCull = 8,
    /// The depth pyramid, built after the geometry pass (F25).
    Pyramid = 9,
    /// The clusters' early pass: what last frame saw (D8b′).
    ClustersEarly = 10,
    /// The clusters' late pass: what the pyramid uncovers (D8b′).
    ClustersLate = 11,
    /// The clusters' cull for the shadow maps (D8b′).
    ClusterShadowCull = 12,
    /// The crowds' cull for the shadow maps (D8c′).
    CrowdShadowCull = 13,
    /// The crowds: their animation and their draws (D8c′).
    Crowds = 14,
    /// The terrain's patches (D17a).
    Terrain = 15,
    /// The terrain's details (D17a).
    TerrainDetails = 16,
    /// Hair's depth prepass (D18′; `PassKind::HairPrepass`).
    HairPrepass = 17,
    /// The decals' DBuffer, its resolve and the patched targets (D15a; `PassKind::Dbuffer`, `DecalResolve`).
    Decals = 18,
    /// The ambient occlusion before the opaque pass (D11c; `PassKind::Ao`).
    AmbientOcclusion = 19,
    /// The contact shadows' march (D11c; `PassKind::ContactShadows`).
    ContactShadows = 20,
    /// The volumetric fog's froxels (D12a; `PassKind::Volumetric`).
    VolumetricFog = 21,
    /// The virtual shadow maps' kernels (D8b2; ADR 0782).
    VirtualShadows = 22,
    /// The fog over the opaque surfaces and the sky (D12b; `PassKind::VolumetricApply`).
    Fog = 23,
    /// The sky behind the World, its tables and its bake (D12b, `passes/sky/`).
    Sky = 24,
    /// The volumetric clouds (D12b, `passes/sky/`).
    Clouds = 25,
    /// The global distance field's merge (D8c1).
    DistanceField = 26,
    /// Many lights sampled a pixel (CM4, task D8c2): the kernels, and the pass that lays them where a surface reads them.
    ManyLights = 27,
    /// Global illumination (CM4, task D8c3): the kernels, and the pass that lays them where a surface reads them.
    GlobalIllumination = 28,
    /// The temporal anti-aliasing (CM4, task D10′; `PassKind::Taa`).
    Temporal = 29,
}

/// Every pass with a range, by id.
pub const PASSES: [Pass; 30] = [
    Pass::Cascades,
    Pass::Gbuffer,
    Pass::Colour,
    Pass::Tonemap,
    Pass::Present,
    Pass::Shadows,
    Pass::LocalShadows,
    Pass::Skin,
    Pass::InstanceCull,
    Pass::Pyramid,
    Pass::ClustersEarly,
    Pass::ClustersLate,
    Pass::ClusterShadowCull,
    Pass::CrowdShadowCull,
    Pass::Crowds,
    Pass::Terrain,
    Pass::TerrainDetails,
    Pass::HairPrepass,
    Pass::Decals,
    Pass::AmbientOcclusion,
    Pass::ContactShadows,
    Pass::VolumetricFog,
    Pass::VirtualShadows,
    Pass::Fog,
    Pass::Sky,
    Pass::Clouds,
    Pass::DistanceField,
    Pass::ManyLights,
    Pass::GlobalIllumination,
    Pass::Temporal,
];

impl Pass {
    /// The key's high byte.
    #[inline]
    pub const fn id(self) -> u8 {
        self as u8
    }

    /// The pass's name, as the first part of its GPU objects' labels (ruling R24).
    pub const fn name(self) -> &'static str {
        match self {
            Pass::Cascades => "cascades",
            Pass::Gbuffer => "gbuffer",
            Pass::Colour => "colour",
            Pass::Tonemap => "tonemap",
            Pass::Present => "present",
            Pass::Shadows => "shadows",
            Pass::LocalShadows => "localShadows",
            Pass::Skin => "skin",
            Pass::InstanceCull => "instanceCull",
            Pass::Pyramid => "pyramid",
            Pass::ClustersEarly => "clustersEarly",
            Pass::ClustersLate => "clustersLate",
            Pass::ClusterShadowCull => "clusterShadowCull",
            Pass::CrowdShadowCull => "crowdShadowCull",
            Pass::Crowds => "crowds",
            Pass::Terrain => "terrain",
            Pass::TerrainDetails => "terrainDetails",
            Pass::HairPrepass => "hairPrepass",
            Pass::Decals => "decals",
            Pass::AmbientOcclusion => "ambientOcclusion",
            Pass::ContactShadows => "contactShadows",
            Pass::VolumetricFog => "volumetricFog",
            Pass::VirtualShadows => "virtualShadows",
            Pass::Fog => "fogOver",
            Pass::Sky => "sky",
            Pass::Clouds => "clouds",
            Pass::DistanceField => "distanceField",
            Pass::ManyLights => "manyLights",
            Pass::GlobalIllumination => "globalIllumination",
            Pass::Temporal => "temporal",
        }
    }

    /// The pass of id `id`; `None` for an id no pass has.
    pub const fn from_id(id: u8) -> Option<Pass> {
        if (id as usize) < PASSES.len() {
            Some(PASSES[id as usize])
        } else {
            None
        }
    }

    /// The pass's keys.
    pub const fn keys(self) -> Range<u32> {
        let first = (self.id() as u32) << LOCAL_BITS;
        first..first + (1 << LOCAL_BITS)
    }
}

/// The key of `pass`'s own value `local`; `None` when `local` does not fit in [`LOCAL_BITS`].
#[inline]
pub const fn key(pass: Pass, local: u32) -> Option<u32> {
    if local > LOCAL_MASK {
        None
    } else {
        Some(((pass.id() as u32) << LOCAL_BITS) | local)
    }
}

/// The key of range `id`'s own value `local`: [`key`] for a range by its number, which a kind registered from
/// outside the table (a test's, from [`FIRST_FREE_ID`] on) names its keys with. `None` when `local` does not fit.
#[inline]
pub const fn key_in(id: u8, local: u32) -> Option<u32> {
    if local > LOCAL_MASK {
        None
    } else {
        Some(((id as u32) << LOCAL_BITS) | local)
    }
}

/// The number of the range that holds `key`: its high byte.
#[inline]
pub const fn range_of(key: u32) -> u8 {
    (key >> LOCAL_BITS) as u8
}

/// The pass whose range holds `key`; `None` for a key in no pass's range.
#[inline]
pub const fn pass_of(key: u32) -> Option<Pass> {
    Pass::from_id((key >> LOCAL_BITS) as u8)
}

/// `key`'s own bits: what its pass made it of.
#[inline]
pub const fn local(key: u32) -> u32 {
    key & LOCAL_MASK
}

/// Bits of a draw's `local` that repeat its full key's first feature bits (the module's notes).
pub const ECHO_BITS: u32 = 10;
/// The mask of a draw's echo.
pub const ECHO_MASK: u32 = (1 << ECHO_BITS) - 1;
/// Bits of a draw's `local` that are its full key's place in the pass's table.
pub const INDEX_BITS: u32 = LOCAL_BITS - ECHO_BITS;
/// The full keys a table holds at most: the indices from 1 that are not all ones (a `local` of every bit set is
/// the draw log's "unknown").
pub const FULL_KEYS_MOST: usize = (1 << INDEX_BITS) - 2;

/// What a draw's pipeline is of, whole (the module's notes): the layout frozen for CM3.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct FullKey {
    /// The shader and its features: the composer's key (36 bytes packed, `ShaderKey::bytes`). Until D2 links the
    /// composer, a pass writes its template's variant bits as the first features and leaves the shader id 0.
    pub shader: ShaderKey,
    /// The generation of the layouts the pipeline is described with (a pass's own count; never 0 in a key asked
    /// for).
    pub generation: u32,
    /// The pass's own bits: the raster state the draw states (its handedness, the entry point of a split range) and
    /// the pass's options. Each pass's file says which.
    pub state: u32,
    /// The vertex streams the draw reads beside its mesh's layout (`mesh_streams` bits).
    pub streams: u16,
    /// The draw's kind (`passes::kinds`: [`crate::passes::kinds::Kind::KEY`]); 0 is the plain mesh template, no hook
    /// filled.
    pub kind: u8,
}

impl FullKey {
    /// The low [`ECHO_BITS`] of the first feature word: what the key's number repeats.
    #[inline]
    pub const fn echo(&self) -> u32 {
        self.shader.features[0] as u32 & ECHO_MASK
    }

    /// FNV-1a 64 over the key's fields: where the table looks for it.
    fn hash(&self) -> u64 {
        let mut hash = self.shader.hash();
        for word in [
            self.generation,
            self.state,
            u32::from(self.streams) | u32::from(self.kind) << 16,
        ] {
            for byte in word.to_le_bytes() {
                hash = (hash ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3);
            }
        }
        hash
    }
}

/// A pass's table of the full keys it has asked for (the module's notes): each once, at an index from 1 that the
/// key's number holds. Never forgets a key (a key the manager holds must keep its meaning).
///
/// **One generation.** Every key a table holds is of the generation last asked with ([`Self::key`]): a pass's
/// layouts are made again on each device (a new generation), every pipeline of the generation before is dead with
/// its layouts, and the keys in use are asked for again. Were the generation part of what makes a key new, each
/// device restore would add the pass's whole set again (a hundred restores of a pass with 164 pipelines in use fill
/// the table's [`FULL_KEYS_MOST`], after which no new pipeline of that pass is ever drawn; the manager, which keeps
/// a slot for every key it was asked for, grows with it). So a key asked with another generation **re-stamps every
/// key the table holds** and each keeps its number: the number now names the same pipeline described with the new
/// layouts, which is what the manager makes when the pass asks for it on the new device
/// (`Pipelines::request_on`; a key not asked for again stays forgotten there). Nothing is allocated.
///
/// **A full table is said once.** A key the table has no room for ([`FULL_KEYS_MOST`] reached, or no memory) is
/// `None` and its draw is skipped; [`Self::say_refused`] posts one error a World of the host's, through the error
/// ring as the other limits do: `code` [`Status::MemoryRefused`], `arg` [`refused_key`] of the pass's range.
#[derive(Debug, Default)]
pub struct KeyTable {
    /// The full keys; index `i` at `i - 1`.
    keys: Vec<FullKey>,
    /// Open addressing over `keys`: an index, or 0 for an empty place. A power of two long, at most half full.
    places: Vec<u32>,
    /// The generation every key held is of; 0 before the first.
    generation: u32,
    /// A key was refused for want of room since [`Self::say_refused`] was last called.
    refused: bool,
    /// And it has been said in the World `world`.
    said: bool,
    world: SaidIn,
}

/// The severity of a table's refusal in the error ring: the pass draws on, without the draws of the keys refused.
const ERROR_SEVERITY_PASS: u8 = 1;

/// What the error ring's record of a full table carries as its argument ([`KeyTable::say_refused`]): range `id`'s
/// key whose local value has every bit set, which no draw's key is (the draw log's "unknown").
pub const fn refused_key(id: u8) -> u32 {
    (id as u32) << LOCAL_BITS | LOCAL_MASK
}

impl KeyTable {
    /// Takes room for `keys` full keys (at most [`FULL_KEYS_MOST`]) without forgetting any: from a pass's `reserve`.
    /// False when there is no memory.
    pub fn reserve(&mut self, keys: usize) -> bool {
        let keys = keys.min(FULL_KEYS_MOST);
        if self.keys.try_reserve_exact(keys.saturating_sub(self.keys.len())).is_err() {
            return false;
        }
        let places = (keys.max(8) * 2).next_power_of_two();
        if places <= self.places.len() {
            return true;
        }
        let mut grown = Vec::new();
        if grown.try_reserve_exact(places).is_err() {
            return false;
        }
        grown.resize(places, 0);
        self.places = grown;
        for at in 0..self.keys.len() {
            self.place(at as u32 + 1);
        }
        true
    }

    /// How many full keys the table holds.
    pub fn len(&self) -> usize {
        self.keys.len()
    }

    /// Whether it holds none.
    pub fn is_empty(&self) -> bool {
        self.keys.is_empty()
    }

    /// Every full key the table holds with its number (range `id`'s), in the order they were first asked for: what
    /// a recorded set of keys is written from (`passes::shader_key::export`). Allocates nothing.
    pub fn iter(&self, id: u8) -> impl ExactSizeIterator<Item = (u32, &FullKey)> + '_ {
        self.keys.iter().enumerate().map(move |(at, full)| {
            // an index is at most `FULL_KEYS_MOST`, so the number fits its range
            let local = (at as u32 + 1) << ECHO_BITS | full.echo();
            ((u32::from(id) << LOCAL_BITS) | local, full)
        })
    }

    /// Puts index `index` at the first free place from its key's hash on.
    fn place(&mut self, index: u32) {
        let mask = self.places.len() - 1;
        let mut at = self.keys[index as usize - 1].hash() as usize & mask;
        while self.places[at] != 0 {
            at = (at + 1) & mask;
        }
        self.places[at] = index;
    }

    /// Every key held becomes one of `generation` and keeps its number (the type's notes, "One generation").
    /// Allocates nothing.
    fn renew(&mut self, generation: u32) {
        self.generation = generation;
        if self.keys.is_empty() {
            return;
        }
        for key in &mut self.keys {
            key.generation = generation;
        }
        self.places.fill(0);
        for at in 0..self.keys.len() {
            self.place(at as u32 + 1);
        }
    }

    /// Posts the table's refusal since the last call to `results`' error ring, once a World of the host's (the type's
    /// notes): from the pass's `execute`, or wherever its frame is at hand. `id` is the pass's range. Allocates
    /// nothing.
    pub fn say_refused(&mut self, id: u8, results: &mut Results) {
        self.said &= !self.world.moved(results);
        if core::mem::take(&mut self.refused) && !self.said {
            self.said = true;
            results.push_error(&Error {
                severity: ERROR_SEVERITY_PASS,
                code: Status::MemoryRefused as u16,
                text_id: 0,
                arg: refused_key(id),
            });
        }
    }

    /// The key (range `id`'s) of `full`: its number, the same every time it is asked for. A full key not yet in the
    /// table is added (the table grows when it has no room left: a frame that asks for a new pipeline, never a steady
    /// one). `None` when the table is full ([`FULL_KEYS_MOST`]) or there is no memory, which [`Self::say_refused`]
    /// then says. A key of another generation than the table's re-stamps the table first (the type's notes).
    pub fn key(&mut self, id: u8, full: &FullKey) -> Option<u32> {
        let key = self.intern(id, full);
        self.refused |= key.is_none();
        key
    }

    fn intern(&mut self, id: u8, full: &FullKey) -> Option<u32> {
        if full.generation != self.generation {
            self.renew(full.generation);
        }
        if self.places.is_empty() && !self.reserve(8) {
            return None;
        }
        let mask = self.places.len() - 1;
        let mut at = full.hash() as usize & mask;
        loop {
            match self.places[at] {
                0 => break,
                index if self.keys[index as usize - 1] == *full => {
                    return key_in(id, index << ECHO_BITS | full.echo());
                }
                _ => at = (at + 1) & mask,
            }
        }
        if self.keys.len() >= FULL_KEYS_MOST {
            return None;
        }
        if self.keys.len() == self.keys.capacity() || (self.keys.len() + 1) * 2 > self.places.len()
        {
            if !self.reserve((self.keys.len() * 2).max(16)) {
                return None;
            }
        }
        self.keys.push(*full);
        let index = self.keys.len() as u32;
        self.place(index);
        key_in(id, index << ECHO_BITS | full.echo())
    }

    /// The full key `key` names; `None` for a number the table did not give (another index, or another echo).
    pub fn full(&self, key: u32) -> Option<&FullKey> {
        let local = local(key);
        let index = (local >> ECHO_BITS) as usize;
        let full = self.keys.get(index.checked_sub(1)?)?;
        (full.echo() == local & ECHO_MASK).then_some(full)
    }
}

/// What a source answers in `describe` for a key it has no pipeline for. Never reached through the manager: such a
/// source answers false in `module_text` first, which fails the key before a pipeline is described. A vertex-only
/// descriptor with no layout and the entry `none`, which a device refuses.
pub const fn unmade(shader: ShaderId) -> RenderPipelineDesc<'static> {
    RenderPipelineDesc {
        label: "none",
        shader,
        vertex_entry: "none",
        fragment_entry: None,
        layouts: &[],
        vertex_buffers: &[],
        topology: Topology::TriangleList,
        cull: CullMode::None,
        front_face: FrontFace::Ccw,
        depth: None,
        color_targets: &[],
        samples: 1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_key_routes_to_the_pass_whose_range_holds_it() {
        for pass in PASSES {
            let keys = pass.keys();
            assert_eq!(Pass::from_id(pass.id()), Some(pass));
            assert_eq!(pass_of(keys.start), Some(pass), "{pass:?} first key");
            assert_eq!(pass_of(keys.end - 1), Some(pass), "{pass:?} last key");
            assert_eq!(key(pass, 0), Some(keys.start));
            assert_eq!(key(pass, LOCAL_MASK), Some(keys.end - 1));
            assert_eq!(key(pass, LOCAL_MASK + 1), None, "a local value too wide");
            assert_eq!(local(key(pass, 0x1234).unwrap()), 0x1234);
        }
        // the ranges are consecutive and do not overlap
        for pair in PASSES.windows(2) {
            assert_eq!(pair[0].keys().end, pair[1].keys().start);
        }
        assert_eq!(PASSES.len(), usize::from(FIRST_FREE_ID));
    }

    #[test]
    fn the_shadow_passes_have_ids_5_and_6() {
        // seam S0a: the core frame's cascades (C17) and local shadow maps (C7a), after CM1's four
        assert_eq!((Pass::Shadows.id(), Pass::LocalShadows.id()), (5, 6));
        assert_eq!(pass_of(0x0500_0000), Some(Pass::Shadows));
        assert_eq!(pass_of(0x06FF_FFFF), Some(Pass::LocalShadows));
        assert_eq!(
            (Pass::Shadows.name(), Pass::LocalShadows.name()),
            ("shadows", "localShadows")
        );
        // seam S0c (CM3): the kinds' modules took 7 to 17; the decals (D15a, CM4) 18; D11c's two (CM4) 19 and 20;
        // the volumetric fog (D12a, CM4) 21; the virtual shadow maps (D8b2, CM4) 22; D12b's three (CM4) 23 to 25;
        // the distance field (D8c1, CM4) 26; the many lights (D8c2, CM4) 27
        assert_eq!(FIRST_FREE_ID, 30);
        assert_eq!((Pass::Temporal.id(), Pass::Temporal.name()), (29, "temporal"));
        assert_eq!((Pass::Fog.id(), Pass::Sky.id(), Pass::Clouds.id()), (23, 24, 25));
        assert_eq!((Pass::DistanceField.id(), Pass::DistanceField.name()), (26, "distanceField"));
        assert_eq!((Pass::ManyLights.id(), Pass::ManyLights.name()), (27, "manyLights"));
        assert_eq!((Pass::GlobalIllumination.id(), Pass::GlobalIllumination.name()), (28, "globalIllumination"));
        assert_eq!((Pass::VolumetricFog.id(), Pass::VolumetricFog.name()), (21, "volumetricFog"));
        assert_eq!((Pass::Decals.id(), Pass::Decals.name()), (18, "decals"));
        assert_eq!((Pass::AmbientOcclusion.id(), Pass::ContactShadows.id()), (19, 20));
        assert_eq!((Pass::VirtualShadows.id(), Pass::VirtualShadows.name()), (22, "virtualShadows"));
        assert_eq!((Pass::Skin.id(), Pass::HairPrepass.id()), (7, 17));
        assert_eq!(pass_of(0x1100_0000), Some(Pass::HairPrepass));
    }

    #[test]
    fn a_full_key_keeps_its_number_and_reads_back_whole() {
        let mut table = KeyTable::default();
        assert!(table.reserve(4));
        let full = |variant: u64, kind: u8, streams: u16, generation: u32| FullKey {
            shader: ShaderKey {
                shader: 0,
                features: [variant, 0, 0, 0],
            },
            generation,
            state: 3,
            streams,
            kind,
        };
        let id = Pass::Gbuffer.id();
        let plain = table.key(id, &full(0x2a, 0, 0, 1)).unwrap();
        // the first key: index 1, the variant's bits echoed below it
        assert_eq!(plain, key(Pass::Gbuffer, 1 << ECHO_BITS | 0x2a).unwrap());
        assert_eq!(table.key(id, &full(0x2a, 0, 0, 1)), Some(plain), "asked again");
        // a kind, a stream mask and features past the echo each make another key
        let mut seen = alloc::vec![plain];
        for other in [
            full(0x2a, 1, 0, 1),
            full(0x2a, 0, 8, 1),
            full(0x2a | 1 << 40, 0, 0, 1),
        ] {
            let key = table.key(id, &other).unwrap();
            assert!(!seen.contains(&key), "{other:?}");
            assert_eq!(local(key) & ECHO_MASK, 0x2a);
            assert_eq!(table.full(key), Some(&other));
            seen.push(key);
        }
        // past its first room the table grows and keeps every number
        for variant in 0..200u64 {
            let key = table.key(id, &full(variant, 7, 0, 1)).unwrap();
            assert_eq!(table.full(key).unwrap().shader.features[0], variant);
        }
        assert_eq!(table.full(plain), Some(&full(0x2a, 0, 0, 1)));
        assert_eq!(table.len(), 204);
        // numbers the table never gave: a bare local (index 0), another echo, an index past the last
        assert_eq!(table.full(key(Pass::Gbuffer, 7).unwrap()), None);
        assert_eq!(table.full(plain ^ 1), None);
        assert_eq!(table.full(key(Pass::Gbuffer, 4000 << ECHO_BITS).unwrap()), None);
        // a kind from outside the table names its range by number
        assert_eq!(range_of(key_in(FIRST_FREE_ID, 5).unwrap()), FIRST_FREE_ID);
        assert_eq!(pass_of(key_in(FIRST_FREE_ID, 5).unwrap()), None);
    }

    #[test]
    fn a_table_gives_every_key_it_holds_with_its_number_in_the_order_asked() {
        let mut table = KeyTable::default();
        let id = Pass::Shadows.id();
        assert_eq!(table.iter(id).len(), 0);
        // variants whose echoes differ, a kind, a word past the first: 300 keys, past the table's first room
        let asked: alloc::vec::Vec<(u32, FullKey)> = (0..300u64)
            .map(|at| {
                let mut full = of(at * 7 % 1024, (at % 5) as u8, 3);
                full.shader.features[1] = at;
                (table.key(id, &full).unwrap(), full)
            })
            .collect();
        let held: alloc::vec::Vec<(u32, FullKey)> =
            table.iter(id).map(|(key, full)| (key, *full)).collect();
        assert_eq!(held, asked);
        // each number is the one the table reads back
        for (key, full) in table.iter(id) {
            assert_eq!(table.full(key), Some(full));
            assert_eq!(range_of(key), id);
        }
        // after a restore's re-stamp: the same numbers, the new generation
        let again = table.key(id, &FullKey { generation: 4, ..asked[0].1 }).unwrap();
        assert_eq!(again, asked[0].0);
        assert!(table.iter(id).zip(&asked).all(|((key, full), (number, was))| {
            key == *number && *full == FullKey { generation: 4, ..*was }
        }));
    }

    #[test]
    fn the_hosts_range_is_the_last_and_named() {
        assert_eq!(HOST_RANGE, 255);
        assert_eq!(range_name(HOST_RANGE), Some("hostPasses"));
        assert_eq!(range_name(Pass::Colour.id()), Some("colour"));
        // no pass and no free id is the host's, and a free id has no name
        assert_eq!(Pass::from_id(HOST_RANGE), None);
        for id in FIRST_FREE_ID..HOST_RANGE {
            assert_eq!(range_name(id), None);
        }
        assert!(PASSES.iter().all(|pass| pass.name() != HOST_RANGE_NAME));
    }

    /// A full key of `variant` and `kind`, of the layouts of `generation`.
    fn of(variant: u64, kind: u8, generation: u32) -> FullKey {
        FullKey {
            shader: ShaderKey {
                shader: 0,
                features: [variant, 0, 0, 0],
            },
            generation,
            state: 1,
            streams: 0,
            kind,
        }
    }

    /// The error ring's records since the ring was made.
    fn errors(results: &mut Results) -> alloc::vec::Vec<Error> {
        use render_abi::{RingHeader, WireRecord};
        let ring = crate::results::errors_ptr(results);
        assert!(!ring.is_null());
        // SAFETY: a ring starts with its header record, and its data follows `RING_DATA` bytes after the header;
        // nothing was acknowledged, so the records are the bytes from the data's start to the head.
        unsafe {
            let header = core::slice::from_raw_parts(ring, RingHeader::STRIDE as usize);
            let header = RingHeader::decode(header).unwrap();
            let data = core::slice::from_raw_parts(
                ring.add(crate::results::RING_DATA as usize),
                (header.head - header.tail) as usize,
            );
            data.chunks(Error::STRIDE as usize)
                .map(|record| Error::decode(record).unwrap())
                .collect()
        }
    }

    #[test]
    fn a_hundred_generations_of_the_same_keys_keep_their_numbers_and_add_none() {
        // seam S0e: a pass's layouts are made again on each device, and it asks for the keys it draws with again
        let mut table = KeyTable::default();
        let id = Pass::Colour.id();
        let first: alloc::vec::Vec<u32> = (0..164u64)
            .map(|variant| table.key(id, &of(variant, 3, 1)).unwrap())
            .collect();
        assert_eq!(table.len(), 164);
        for generation in 2..=101 {
            for (variant, &number) in first.iter().enumerate() {
                let full = of(variant as u64, 3, generation);
                assert_eq!(table.key(id, &full), Some(number), "generation {generation}");
                // the number names the pipeline of the new layouts
                assert_eq!(table.full(number), Some(&full));
            }
            assert_eq!(table.len(), 164, "generation {generation}: no key added");
        }
        // a key first asked for on a later device is new, once
        let late = table.key(id, &of(500, 3, 101)).unwrap();
        assert!(!first.contains(&late));
        assert_eq!(table.key(id, &of(500, 3, 102)), Some(late));
        assert_eq!(table.len(), 165);
        // and one the pass did not ask for again is still held, of the table's generation
        assert_eq!(table.full(first[7]), Some(&of(7, 3, 102)));
    }

    #[test]
    fn a_full_table_refuses_a_new_key_and_says_so_once() {
        let mut results = Results::default();
        assert!(crate::results::reserve(&mut results, &render_abi::Capacities::default()).is_ok());
        let mut table = KeyTable::default();
        let id = Pass::Gbuffer.id();
        for variant in 0..FULL_KEYS_MOST as u64 {
            assert!(table.key(id, &of(variant, 0, 1)).is_some(), "key {variant}");
        }
        assert_eq!(table.len(), FULL_KEYS_MOST);
        // nothing to say while every key had room
        table.say_refused(id, &mut results);
        assert_eq!(errors(&mut results), []);
        // one more: no number, and the keys held keep theirs
        assert_eq!(table.key(id, &of(FULL_KEYS_MOST as u64, 0, 1)), None);
        assert!(table.key(id, &of(12, 0, 1)).is_some());
        table.say_refused(id, &mut results);
        let said = Error {
            severity: 1,
            code: Status::MemoryRefused as u16,
            text_id: 0,
            arg: 0x01ff_ffff,
        };
        assert_eq!(refused_key(id), said.arg);
        assert_eq!(pass_of(said.arg), Some(Pass::Gbuffer));
        assert_eq!(errors(&mut results), [said]);
        // refused again, said no more
        assert_eq!(table.key(id, &of(FULL_KEYS_MOST as u64 + 1, 0, 1)), None);
        table.say_refused(id, &mut results);
        assert_eq!(errors(&mut results).len(), 1);
        // the host's World went (V7): the next one's refusal is said again, once, and not before it has one
        results.forget_said();
        table.say_refused(id, &mut results);
        assert_eq!(errors(&mut results).len(), 1);
        for _ in 0..2 {
            assert_eq!(table.key(id, &of(FULL_KEYS_MOST as u64 + 1, 0, 1)), None);
            table.say_refused(id, &mut results);
            assert_eq!(errors(&mut results), [said, said]);
        }
    }

    #[test]
    fn the_cascade_keys_are_unchanged_and_the_free_ids_route_nowhere() {
        // `caster_key` values today: nine flag bits
        for caster_key in [0u32, 1, 0x1ff] {
            assert_eq!(pass_of(caster_key), Some(Pass::Cascades));
            assert_eq!(local(caster_key), caster_key);
        }
        for id in FIRST_FREE_ID..=u8::MAX {
            assert_eq!(Pass::from_id(id), None);
            assert_eq!(pass_of(u32::from(id) << LOCAL_BITS), None);
        }
    }
}
