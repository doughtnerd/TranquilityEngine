//! The core frame's shadow plan (task F8 of milestone CM2; layout revision 10, `layouts.md` section 11, ruling R79):
//! on a frame with `frame_flags::CORE_FRAME`, [`plan_shadows`] writes every cascade view row (table 9) from row 0 and
//! appends the casters' pass row and the shadow pass rows (table 8) after the host's, by the contract
//! `render-core/src/passes/shadows.rs` heads with. Babylon's path is the reference for every value:
//!
//! - a cascaded light's cascades are `CascadedShadowGenerator`'s as the engine configures it (`babylon/shadowPasses.ts`:
//!   stabilised, `lambda` from `FrameSettings.cascade_lambda`, `shadowMaxZ` the tier's `shadow_distance`, the depth clamp
//!   on unless the light's filter is PCSS, WebGPU's half-Z depth), with the cascade cache's guard ([`views`]), fitted to
//!   the casters' box the engine gives Babylon ([`CasterBox`]). Where Babylon is wrong it is not followed (R107, fix round
//!   2 of CM3): the ball a cascade is fitted to is a function of the lens and the splits ([`views::Followed::ball`]), its
//!   depth range is a tenth of the radius deeper than the casters at each end, and an orthographic view's splits (and
//!   any whose near is not above 0) are even; so a cascade is Babylon's within stated bounds (`tests/cascade_bits.rs`),
//!   its splits on a perspective view to the bit; the row's
//!   other values are the hybrid writer's (`babylon/coreCascades.ts`' `writeRows`: the near plane opened, the camera's
//!   position and the small-caster threshold, the normal bias grown by the cascade's texel, `light_dir`);
//!   a cascade's planes are its six, then the followed camera's sides the light does not shine in through on a frame
//!   of one view row (`shadowCulling.ts`' `shadowedSides`, `plane_count` up to 10), which only its moving list tests,
//!   in the core and before the cache sees the movers (Babylon's cache is given the boxes its moving list kept); a
//!   still list and a list of every caster test the six alone, so a kept layer holds every caster in its box whatever
//!   the cache's history (R113; Babylon's list of every caster tests the sides too);
//! - a casting directional light that is not cascaded this frame (every one on a tier of one cascade or with no
//!   `MAIN` view, those past `cascaded_lights` otherwise; at most [`PLAIN_MAPS_MOST`]) has a **plain map**, as
//!   `lighting.ts`' `fitShadowArea` and a `ShadowGenerator` make it ([`views::fit_directional_shadow`],
//!   [`views::plain_view`]): a layer of `shadow.cascades` from [`cascade_layers`] on, drawn whole every frame (pass kind
//!   2, `which` all; Babylon caches no plain map), never `CACHED`, no split; its casters clamped to its depth range as a
//!   cascade's are, or, for PCSS, all inside it (S5, not as Babylon, which clips one nearer the sun than the box);
//! - a spot light's view and a point light's six faces are `ShadowGenerator.getTransformMatrix`'s, near 0.05 m and far
//!   the light's range (`babylon/lighting.ts`' `LOCAL_SHADOW_NEAR`); without a range, the camera's (a spot light's
//!   projection as `SpotLight` takes it, its depth values `getDepthMinZ`'s and `getDepthMaxZ`'s; none without a
//!   camera). A point light's faces are **WebGPU's cube's** ([`views::POINT_FACES`]: +X, -X, +Y, -Y, +Z, -Z), each
//!   drawn upright (no `FLIP_Y`), so that a cube lookup along a direction reads the texel that direction is drawn to
//!   (task D9s, ruling R162); Babylon draws the two ±Y faces in the other order and every face upside down. **Every
//!   map of a kind is the tier's size**: a local light's own `shadow_size_log2` is not taken (one array a kind; the
//!   local shadow pass says so of a light that has one);
//! - what each layer draws, saves and restores is the cascade cache's decision ([`cache`]).
//!
//! **Order.** Cascade view rows: the cascaded lights (`light_flags::CASCADED`, at most `FrameSettings.cascaded_lights`),
//! the main light first, the rest in light row order, a light's cascades nearest first; then the plain maps, the main
//! light first, the rest in light row order; then the local lights in light row order (a spot light one row, a point
//! light six). Pass rows from `ShadowIn::pass_first`: the casters' row (kind
//! 1), then a light at a time, in cascade view row order, each of its layers' rows in [`cache::Draw`]'s order. A core
//! frame writes them in two calls: [`plan_casters_row`] before batching (which lists it), [`plan_shadow_rows`] once
//! the frame's casters are in the feed ([`ShadowPlanner::feed`]), so the cache decides on this frame's casters.
//!
//! **Budgets.** A light whose rows do not all fit in the cascade view table or the pass table is left out whole and
//! counted ([`ShadowOut::left_out`], kept as [`ShadowPlanner::left_out`], which the core's casters stage says once in
//! its error ring); nothing is written past a table.
//!
//! **Memory.** [`ShadowPlanner::reserve`] grows the kept state and the caster feed; [`plan_shadows`] allocates nothing.

extern crate alloc;

use alloc::vec::Vec;

use render_abi::tables::{
    cascade_flags, frame_flags, light_flags, light_kind, pass_flags, pass_kind, pass_which, shadow_filter,
    shadow_quality, shadow_target, tier_flags, view_flags, CascadeView, Light, Pass, View,
    CASCADED_LIGHTS_MOST, CASCADES_MOST,
};
use render_abi::{Capacities, FrameSettings, Status};

mod babylon;
mod cache;
mod pow;
mod views;

pub use views::CasterBox;

use crate::views::math::sqrt;
use babylon::{frustum_planes, Mat};
use cache::{decide, CachedCascade, Draw, FaceCache, Wanted};
use views::{
    cascade, cascade_planes, fit_directional_shadow, light_direction, plain_near, plain_view,
    point_face, shadow_max_z, shadowed_sides, splits, spot_view, CascadeIn, FitIn, Followed,
    LocalView, Split,
};

/// `lighting.ts`' `LOCAL_SHADOW_NEAR`: a local light's shadow camera starts this far from it, in metres.
pub const LOCAL_SHADOW_NEAR: f64 = 0.05;
/// A directional light's map is at least this wide (`DIRECTIONAL_MIN_MAP`).
pub const DIRECTIONAL_MIN_MAP: u32 = 1024;
/// A spot or point light's map is at least this wide (`localShadowMapSize`).
pub const LOCAL_MIN_MAP: u32 = 256;
/// The engine's `lambda` (`shadowPasses.ts`), for a `cascade_lambda` that says nothing.
pub const DEFAULT_LAMBDA: f64 = 0.8;

/// The plain directional maps a frame draws at most (task C18): one each for the casting directional lights that are
/// not cascaded this frame (every one on a tier of one cascade or with no `MAIN` view; those past the tier's
/// `cascaded_lights` otherwise), the main light first, the rest in light row order. Babylon gives every such light a
/// `ShadowGenerator` with no limit; the core's bound is this, its maps layers of `shadow.cascades` after the cascades'
/// ([`cascade_layers`]), so at most `cascade_layers + PLAIN_MAPS_MOST` (20) layers and as many caster passes a frame.
/// A light past it has no map and is counted as left out.
pub const PLAIN_MAPS_MOST: usize = 4;

/// The layers of `shadow.cascades` the cascades take, the plain maps' first layer: `cascaded_lights × shadow_cascades`
/// (each clamped to 1 to 4) on a tier of more than one cascade, 0 on a tier of one (Babylon cascades nothing there:
/// `lighting.ts` asks for cascades only when `shadowCascades > 1`). The plan and the cascade pass both size by it.
pub fn cascade_layers(settings: &FrameSettings) -> u32 {
    if settings.shadow_cascades <= 1 {
        return 0;
    }
    let lights = (settings.cascaded_lights as u32).clamp(1, SLOTS as u32);
    let cascades = (settings.shadow_cascades as u32).clamp(1, CASCADES as u32);
    lights * cascades
}

/// The share of a Light's depth bias a plain map's row holds while its casters are clamped (`DEPTH_CLAMP`, S5). The
/// caster shader (`shaders/caster.wgsl`) adds half the row's bias in the vertex stage and, where the fragment stage
/// writes the clamped depth, the whole of it again: 1.5 times the row's, and 0.5 times that of an unclamped map. A third
/// of the Light's keeps a plain map's bias what it was before it was clamped, half the Light's.
const CLAMPED_BIAS: f32 = 1.0 / 3.0;

const SLOTS: usize = CASCADED_LIGHTS_MOST as usize;
const CASCADES: usize = CASCADES_MOST as usize;
/// The planes a cascade view row holds at most (`CascadeView.planes`: 16): its six and the camera's four sides.
const ROW_PLANES: usize = 10;
/// Layer masks of a pass that draws every layer.
const EVERY_LAYER: u16 = 0xFFFF;

/// The casters' changes the caches read, fed by the caller once a frame ([`ShadowPlanner::feed`]), world-space
/// `min xyz, max xyz`: for the cascades, the boxes of still casters that changed (came, moved, settled) and of the
/// casters that move, by the cascades' mover rule (`casterMotion.ts`: settle times that double); for a point light's
/// faces, the same by the local maps' rule (`localShadows.ts`' `SETTLE_FRAMES`, never doubled); for a map that keeps no
/// still casters apart (a spot light's), the boxes where a caster was touched this frame (came, went, moved, rewritten,
/// or always moves), what changes such a map's key in Babylon.
#[derive(Debug, Default)]
pub struct CasterFeed {
    changed: Vec<[f32; 6]>,
    movers: Vec<[f32; 6]>,
    local_changed: Vec<[f32; 6]>,
    local_movers: Vec<[f32; 6]>,
    touched: Vec<[f32; 6]>,
    /// More than the reserve held: every layer is drawn again (nothing is known about the boxes left out).
    overflow: bool,
}

/// Pushes `b` onto `list` within its reserve; false when it has no room.
fn note(list: &mut Vec<[f32; 6]>, b: [f32; 6]) -> bool {
    if list.len() < list.capacity() {
        list.push(b);
        true
    } else {
        false
    }
}

impl CasterFeed {
    /// Empties the feed for the next frame's boxes.
    pub fn clear(&mut self) {
        self.changed.clear();
        self.movers.clear();
        self.local_changed.clear();
        self.local_movers.clear();
        self.touched.clear();
        self.overflow = false;
    }

    /// A still caster whose box changed (the cascades' rule).
    pub fn changed(&mut self, b: [f32; 6]) {
        self.overflow |= !note(&mut self.changed, b);
    }

    /// A moving caster's box (the cascades' rule).
    pub fn mover(&mut self, b: [f32; 6]) {
        self.overflow |= !note(&mut self.movers, b);
    }

    /// A still caster whose box changed, by the local maps' rule.
    pub fn local_changed(&mut self, b: [f32; 6]) {
        self.overflow |= !note(&mut self.local_changed, b);
    }

    /// A moving caster's box, by the local maps' rule.
    pub fn local_mover(&mut self, b: [f32; 6]) {
        self.overflow |= !note(&mut self.local_movers, b);
    }

    /// Where a caster was touched this frame: came, went, moved, rewritten, or always moves.
    pub fn touched(&mut self, b: [f32; 6]) {
        self.overflow |= !note(&mut self.touched, b);
    }
}

/// A cascaded light's kept state, by its slot.
#[derive(Clone, Copy, Debug)]
struct Sun {
    /// The light's row in the light table; `u32::MAX`: the slot is free.
    light: u32,
    /// What redraws the light's cascades when it changes (`cascadeCache.ts`' settings: bias, normal bias, kernel,
    /// threshold), hashed.
    settings: u32,
    caches: [CachedCascade; CASCADES],
    /// The cascades as drawn, which a kept cascade's row keeps.
    drawn: [Option<views::Cascade>; CASCADES],
}

impl Default for Sun {
    fn default() -> Self {
        Sun {
            light: u32::MAX,
            settings: 0,
            caches: [CachedCascade::new(0, 0, 1); CASCADES],
            drawn: [None; CASCADES],
        }
    }
}

/// A local light's kept state, by its light row.
#[derive(Clone, Copy, Debug, Default)]
struct Local {
    /// What redraws all its faces when it changes: kind, position, direction, range, angle, size, biases, hashed; 0
    /// for a row that had no map.
    key: u32,
    faces: [FaceCache; 6],
    /// The faces (bit `n`: face `n`) the local shadow pass could not finish ([`ShadowPlanner::forget_local`]): their
    /// caches let go at the next [`plan_shadow_rows`].
    forget: u8,
}

/// What the shadow plan keeps from frame to frame: the cascades' and faces' caches and the caster feed.
#[derive(Debug, Default)]
pub struct ShadowPlanner {
    /// The frame's signature the caches are valid for (device epoch, tier values, the shadowed lights): any change
    /// lets everything go.
    signature: Option<u32>,
    suns: [Sun; SLOTS],
    locals: Vec<Local>,
    feed: CasterFeed,
    /// The `shadow.cascades` layers whose draw the cascade pass could not finish ([`Self::forget_layers`]), bit `n`
    /// layer `n`: their caches let go at the next [`plan_shadow_rows`].
    forget: u32,
    /// The shadowed lights the last [`plan_shadow_rows`] left out because their rows did not fit
    /// ([`ShadowOut::left_out`]): what the core says once (`render-core`'s casters stage).
    left_out: u32,
    /// [`ShadowIn::clusters`] as the last [`plan_shadow_rows`] of a core frame was given it: a change of it is a
    /// change of what every cascade's layer holds (its clustered casters went from their plain meshes to their
    /// clusters, or back), so that plan lets every cascade's cache go.
    clusters: bool,
}

impl ShadowPlanner {
    /// Grows the kept state for `capacities` (a light row each; the feed a caster row each) and for `sources` more
    /// boxes on each of the feed's lists: what the casters with no caster row are told by in a frame at most (the
    /// caller's sources say how many: the crowds, two boxes an archetype, where it is and where it was;
    /// `render-core`'s `casters::sources`, CM3 seam S0i). The only place the plan allocates;
    /// [`Status::MemoryRefused`] when the memory is refused (what was kept stays).
    pub fn reserve(&mut self, capacities: &Capacities, sources: usize) -> Status {
        let lights = capacities.lights as usize;
        if self.locals.len() < lights {
            if self
                .locals
                .try_reserve_exact(lights - self.locals.len())
                .is_err()
            {
                return Status::MemoryRefused;
            }
            self.locals.resize(lights, Local::default());
        }
        let boxes = (capacities.casters as usize).saturating_add(sources);
        for list in [
            &mut self.feed.changed,
            &mut self.feed.movers,
            &mut self.feed.local_changed,
            &mut self.feed.local_movers,
            &mut self.feed.touched,
        ] {
            if list.capacity() < boxes && list.try_reserve_exact(boxes - list.len()).is_err() {
                return Status::MemoryRefused;
            }
        }
        Status::Ok
    }

    /// The caster feed the next [`plan_shadows`] reads.
    pub fn feed(&mut self) -> &mut CasterFeed {
        &mut self.feed
    }

    /// The cascade pass drew layers `layers` of `shadow.cascades` (bit `n`: layer `n`) without all their casters (a
    /// pipeline or a cutout's texture not ready yet, a refused device), or what a restore copied into them was not
    /// kept: Babylon's `CachedCascade.drew(false)`. Their caches are let go at the next plan, which draws them again.
    pub fn forget_layers(&mut self, layers: u32) {
        self.forget |= layers;
    }

    /// The local shadow pass (task C7a) drew face `face` of light row `light`'s map (0 for a spot light, a point
    /// light's in `POINT_FACES`' order) without all its casters, or what a restore copied into it was not kept, or the
    /// device refused the frame: as [`Self::forget_layers`] for a cascade, the face's cache is let go at the next plan,
    /// which draws it again. A row or face the plan keeps nothing for is passed over.
    pub fn forget_local(&mut self, light: u32, face: u8) {
        if let Some(kept) = self.locals.get_mut(light as usize) {
            kept.forget |= 1u8.checked_shl(u32::from(face)).unwrap_or(0) & 0x3F;
        }
    }

    /// The frame the last [`plan_shadow_rows`] planned was not drawn (its graph did not compile, so no shadow pass ran):
    /// every cascade and every local face it planned is let go at the next plan, as [`Self::forget_layers`] and
    /// [`Self::forget_local`] let one go, so none is kept as drawn without having been.
    pub fn forget_all(&mut self) {
        self.forget = u32::MAX;
        for kept in self.locals.iter_mut() {
            kept.forget = 0x3F;
        }
    }

    /// How many shadowed lights the last [`plan_shadow_rows`] left out whole because their rows did not fit the cascade
    /// view table or the pass table ([`ShadowOut::left_out`]); 0 before the first.
    pub fn left_out(&self) -> u32 {
        self.left_out
    }
}

/// What [`plan_shadows`] reads.
#[derive(Clone, Copy, Debug)]
pub struct ShadowIn<'a> {
    pub settings: &'a FrameSettings,
    /// The light table (14), every row reserved.
    pub lights: &'a Light,
    /// The view table (7) and its rows written this frame (`FrameSettings.view_count`).
    pub views: &'a View,
    pub view_rows: u32,
    /// The first pass row after the host's (`FrameSettings.pass_count`).
    pub pass_first: u32,
    /// The casters' box in the world, origin-relative (`min`, `max`), as [`CasterBox`] makes it from the casting
    /// drawables (the box Babylon's cascades are fitted to, to the bit); `None` when nothing casts.
    pub casters: Option<([f64; 3], [f64; 3])>,
    /// The device the maps live on (a new one holds none of them).
    pub epoch: u32,
    /// Whether the clusters can draw this frame (task D8b4; `passes/shadows.rs`' contract of a shadow row's
    /// `flags`): every cascade's draw rows (all, still and moving) are flagged `pass_flags::CLUSTERS`, or none is.
    /// The kind that draws the clusters' casters says how it is known (`render-core`'s `clusters::can_draw`).
    pub clusters: bool,
    /// The lights whose shadows are read of the virtual shadow maps' pages this frame.
    pub paged: Paged<'a>,
}

/// The lights that need no map of their own: their shadows are read of the virtual shadow maps' pages this frame (task
/// D8b3b; `render-core`'s `passes/virtual_shadows/served.rs` says which). They get no row here, so no layer, and count as
/// lights that cast none.
#[derive(Clone, Copy, Debug, Default)]
pub struct Paged<'a> {
    /// The directional light's row of the light table; 0: none.
    pub sun: u32,
    /// The spot and point lights' rows.
    pub locals: &'a [u32],
}

impl Paged<'_> {
    fn has(&self, row: usize) -> bool {
        row != 0 && (self.sun as usize == row || self.locals.iter().any(|&light| light as usize == row))
    }
}

/// What [`plan_shadows`] wrote.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ShadowOut {
    /// Cascade view rows `0..cascades`.
    pub cascades: u32,
    /// Pass rows `pass_first..pass_first + passes`.
    pub passes: u32,
    /// Shadowed lights left out because their rows did not fit.
    pub left_out: u32,
}

/// FNV-1a over UTF-16 code units, as `core/hash.ts`' `fnv1aUtf16` (the adapter's pass keys), fed piece by piece.
struct Key(u32);

impl Key {
    fn new() -> Self {
        Key(0x811c_9dc5)
    }
    fn text(mut self, s: &str) -> Self {
        for c in s.encode_utf16() {
            self.0 = (self.0 ^ c as u32).wrapping_mul(0x0100_0193);
        }
        self
    }
    fn number(mut self, n: u32) -> Self {
        let mut digits = [0u8; 10];
        let mut k = 0;
        let mut v = n;
        loop {
            digits[k] = b'0' + (v % 10) as u8;
            k += 1;
            v /= 10;
            if v == 0 {
                break;
            }
        }
        while k > 0 {
            k -= 1;
            self.0 = (self.0 ^ digits[k] as u32).wrapping_mul(0x0100_0193);
        }
        self
    }
    fn word(mut self, w: u32) -> Self {
        self.0 = (self.0 ^ w).wrapping_mul(0x0100_0193);
        self
    }
}

/// A directional light's map size before the rule for its kind: its own `shadow_size_log2`, or the tier's.
fn base_size(own_log2: u8, tier_log2: u8) -> u32 {
    let log2 = if own_log2 != 0 { own_log2 } else { tier_log2 };
    1u32 << log2.min(15)
}

/// The map size of a light of `kind` (`lighting.ts`' `localShadowMapSize`, ADR 0719's directional minimum).
fn map_size(kind: u8, base: u32) -> u32 {
    match kind {
        light_kind::DIRECTIONAL => base.max(DIRECTIONAL_MIN_MAP),
        light_kind::SPOT => (base / 2).max(LOCAL_MIN_MAP),
        _ => (base / 4).max(LOCAL_MIN_MAP),
    }
    .min(1 << 15)
}

/// `shadowKernel(softness)`'s normal-bias texels (`NORMAL_BIAS_TEXELS`): low 1, medium 1.5, high 2. The boundaries are
/// `f32` literals compared with the table's `f32`, so 0.15 and 0.6 themselves fall in medium, as ADR 0688 says ("below
/// 0.15 low, up to 0.6 medium"; task C22 checked it: the harness's copy compared with the `f64` 0.6 and put it in high).
fn kernel_texels(softness: f32, pcss: bool) -> f64 {
    if pcss {
        return 1.5;
    }
    if softness < 0.15 {
        1.0
    } else if softness <= 0.6 {
        1.5
    } else {
        2.0
    }
}

/// `cascadeNormalBias(normalBias, projectionScaleX, mapSize, kernel)`.
fn cascade_normal_bias(normal_bias: f64, scale_x: f64, size: f64, texels: f64) -> f64 {
    let scale = scale_x.abs();
    if !(scale > 0.0) || !(size > 0.0) {
        return normal_bias;
    }
    normal_bias + (texels * 2.0) / (scale * size)
}

/// A value of `FrameSettings` that is finite, above 0 and at most 1, else `default`. The `f32` is read as the
/// shortest decimal that rounds to it, the number the host wrote (`0.8`, not `0.800000011920929`): Babylon's
/// generator is given that number as a JavaScript `f64`.
fn share_or(v: f32, default: f64) -> f64 {
    if v.is_finite() && v > 0.0 && v <= 1.0 {
        decimal(v)
    } else {
        default
    }
}

/// `v` as the `f64` of its shortest round-trip decimal (`core::fmt`'s `Display` of an `f32`, parsed back as `f64`).
fn decimal(v: f32) -> f64 {
    use core::fmt::Write;
    struct Text {
        bytes: [u8; 64],
        len: usize,
    }
    impl Write for Text {
        fn write_str(&mut self, s: &str) -> core::fmt::Result {
            let end = self.len + s.len();
            if end > self.bytes.len() {
                return Err(core::fmt::Error);
            }
            self.bytes[self.len..end].copy_from_slice(s.as_bytes());
            self.len = end;
            Ok(())
        }
    }
    let mut text = Text {
        bytes: [0; 64],
        len: 0,
    };
    if write!(text, "{v}").is_err() {
        return v as f64;
    }
    core::str::from_utf8(&text.bytes[..text.len])
        .ok()
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(v as f64)
}

/// A box against inward planes: false when it is wholly behind one.
fn box_in_planes(b: &[f32; 6], planes: &[[f64; 4]]) -> bool {
    planes.iter().all(|p| {
        let x = if p[0] >= 0.0 { b[3] } else { b[0] } as f64;
        let y = if p[1] >= 0.0 { b[4] } else { b[1] } as f64;
        let z = if p[2] >= 0.0 { b[5] } else { b[2] } as f64;
        p[0] * x + p[1] * y + p[2] * z + p[3] >= 0.0
    })
}

/// **The small-caster rule of a cascade layer** (R113a): whether a caster of world box `b` (min x, y, z, max
/// x, y, z) is big enough for the cascade whose split begins `near` metres along the followed view (the row's
/// `split[0]`), at the tier's `threshold` (radius over distance, `FrameSettings.shadow_caster_threshold`; not above 0:
/// no rule). A function of the layer and the caster alone: the caster's radius (half its box's diagonal) at least
/// `threshold × near`, the eye-based rule (`vis_cull::Size`) at the cascade's design distance, its near split: the
/// nearest receiver that reads this layer, where a shadow the layer holds is seen at its largest. A caster today's rule
/// keeps within the slice (its distance at least `near`) is kept; one whose shadow, read at `near` or beyond, is under
/// the threshold is dropped. In the layer's texels: the radius at least `threshold × near × map size / (2 ×
/// half-width)`. The camera's eye, which moves within the cache's guard while the layer is kept, plays no part. The
/// rule of every pass of a cascade, the moving one too (a mover drawn over the kept layer and the same mover in the
/// layer drawn whole are one shadow). A plain map, drawn every frame and never kept, is held to the eye-based rule: its
/// row's `caster_size` is the eye and the threshold, which the casters stage culls its list by (`vis_cull::Size`).
///
/// `r² ≥ (t × near)²` in 32-bit arithmetic as the core's casters stage computes it (`render-core`
/// `casters/cascades.rs`), so the plan and the core agree to the bit.
#[inline]
pub fn layer_big_enough(b: &[f32; 6], near: f32, threshold: f32) -> bool {
    if !(threshold > 0.0) {
        return true;
    }
    let (ex, ey, ez) = (
        (b[3] - b[0]) * 0.5,
        (b[4] - b[1]) * 0.5,
        (b[5] - b[2]) * 0.5,
    );
    let least = threshold * near;
    ex * ex + ey * ey + ez * ez >= least * least
}

/// **How far along the camera's view a plain sun map reaches** (task C23; ADR 0719 §2): the distance whose frustum
/// [`fit_directional_shadow`] is given, the tier's `distance` while the bounding sphere of the view out to it is at
/// most `area` wide, else the distance whose sphere is exactly that wide. Read the same way as the fit reads its
/// input (`distance` at least 1, `area` at least 1, the aspect at least 0.01).
///
/// Without it the fit, capped at `area`, kept the centre of the uncapped sphere: on a view whose sphere out to the
/// shadow distance is wider than the light's `shadowArea` (High's 120 m against the default 20 m, Low's 30 m too) the
/// box sat at the far end of the view, 120 m (30 m) ahead of the camera and 20 m wide, and nothing near the camera
/// was in the map: no caster, no receiver, only a caster reaching that far (a ground block). A shadow distance says
/// how far shadows reach *from the camera* (Unity's `Shadow Distance`, Unreal's `Dynamic Shadow Distance`: the
/// shadowed range starts at the camera; from memory, not re-read), and `shadowArea` caps the box's width: so a capped
/// map covers the view from the camera out to the distance it can hold at that width, and shadows end there, nearer
/// than the tier's distance, rather than beginning there.
///
/// The sphere's radius is linear in the distance (`d · c`; `c = √k` once its centre reaches `d`, else `(1 + k) / 2`,
/// `k = tan_h² + tan_v²`), so the reach is `area / (2c)` when that is nearer.
pub fn plain_reach(tan_v: f64, aspect: f64, distance: f64, area: f64) -> f64 {
    let d = if distance > 1.0 { distance } else { 1.0 };
    let tan_h = tan_v * if aspect > 0.01 { aspect } else { 0.01 };
    let k = tan_h * tan_h + tan_v * tan_v;
    let c = if k >= 1.0 { sqrt(k) } else { (1.0 + k) / 2.0 };
    let widest = (if area > 1.0 { area } else { 1.0 }) / 2.0;
    if c > 0.0 && d * c > widest {
        widest / c
    } else {
        d
    }
}

/// The pass rows' writer: the columns of table 8 and the next row.
struct Passes<'a> {
    kind: &'a mut [u8],
    which: &'a mut [u8],
    flags: &'a mut [u16],
    view: &'a mut [u16],
    lo: &'a mut [u16],
    hi: &'a mut [u16],
    key: &'a mut [u32],
    target_slot: &'a mut [u16],
    target_layer: &'a mut [u16],
    source_slot: &'a mut [u16],
    source_layer: &'a mut [u16],
    load: &'a mut [u8],
    group: &'a mut [u8],
    graph_target: &'a mut [u8],
    next: usize,
}

/// One pass row's values.
#[derive(Clone, Copy)]
struct Row {
    kind: u8,
    which: u8,
    /// `pass_flags`: 0, or `CLUSTERS` on a cascade's draw rows (the module's contract in `passes/shadows.rs`).
    flags: u16,
    view: u16,
    target: u8,
    layer: u16,
    source: u16,
    load: bool,
    key: u32,
}

impl Passes<'_> {
    fn room(&self) -> usize {
        self.kind.len().saturating_sub(self.next)
    }

    fn push(&mut self, r: Row) {
        let i = self.next;
        self.kind[i] = r.kind;
        self.which[i] = r.which;
        self.flags[i] = r.flags;
        self.view[i] = r.view;
        self.lo[i] = EVERY_LAYER;
        self.hi[i] = EVERY_LAYER;
        self.key[i] = r.key;
        self.target_slot[i] = 0;
        self.target_layer[i] = r.layer;
        self.source_slot[i] = 0;
        self.source_layer[i] = r.source;
        self.load[i] = r.load as u8;
        self.group[i] = 0;
        self.graph_target[i] = r.target;
        self.next += 1;
    }

    /// A layer's rows for `draw`: `draw_kind` draws (2, 3 or 4), saves and restores into `target`'s cache. `flags`
    /// is each draw row's (all, still and moving alike; a save's and a restore's are 0): no part of a row's key.
    fn layer(&mut self, draw: &Draw, draw_kind: u8, flags: u16, target: u8, layer: u16, view: u16) {
        let name = match draw_kind {
            pass_kind::CASCADE => "cascade:",
            pass_kind::LOCAL_SPOT => "spot:",
            _ => "point:",
        };
        let drawn = |which: u8, load: bool| Row {
            kind: draw_kind,
            which,
            flags,
            view,
            target,
            layer,
            source: 0,
            load,
            key: Key::new()
                .text(name)
                .number(layer as u32)
                .text(":")
                .number(which as u32)
                .0,
        };
        let copy = |kind: u8| Row {
            kind,
            which: pass_which::ALL,
            flags: 0,
            view,
            target,
            layer,
            source: layer,
            load: false,
            key: Key::new()
                .text(if kind == pass_kind::CACHE_SAVE {
                    "save:"
                } else {
                    "restore:"
                })
                .text(name)
                .number(layer as u32)
                .0,
        };
        if draw.all {
            self.push(drawn(pass_which::ALL, false));
        }
        if draw.still {
            self.push(drawn(pass_which::STILL, false));
        }
        if draw.save {
            self.push(copy(pass_kind::CACHE_SAVE));
        }
        if draw.restore {
            self.push(copy(pass_kind::CACHE_RESTORE));
        }
        if draw.moving {
            self.push(drawn(pass_which::MOVING, true));
        }
    }
}

/// The cascade view rows' writer.
struct Views<'a> {
    light: &'a mut [u32],
    layer: &'a mut [u8],
    plane_count: &'a mut [u8],
    flags: &'a mut [u16],
    map_size: &'a mut [u16],
    texture_slot: &'a mut [u16],
    view_projection: &'a mut [[f32; 16]],
    planes: &'a mut [[f32; 64]],
    caster_size: &'a mut [[f32; 4]],
    depth_bias: &'a mut [f32],
    normal_bias: &'a mut [f32],
    min_z: &'a mut [f32],
    max_z: &'a mut [f32],
    light_dir: &'a mut [[f32; 4]],
    light_pos: &'a mut [[f32; 4]],
    split: &'a mut [[f32; 2]],
    next: usize,
}

/// One cascade view row's values.
struct ViewRow {
    light: u32,
    layer: u8,
    flags: u16,
    map_size: u16,
    transform: Mat,
    /// The first `plane_count` are the row's.
    planes: [[f64; 4]; ROW_PLANES],
    plane_count: u8,
    caster_size: [f32; 4],
    depth_bias: f32,
    normal_bias: f32,
    min_z: f32,
    max_z: f32,
    light_dir: [f64; 3],
    light_pos: [f32; 4],
    split: [f32; 2],
}

impl Views<'_> {
    fn room(&self) -> usize {
        self.light.len().saturating_sub(self.next)
    }

    fn push(&mut self, r: &ViewRow) -> u16 {
        let i = self.next;
        self.light[i] = r.light;
        self.layer[i] = r.layer;
        let count = (r.plane_count as usize).min(ROW_PLANES);
        self.plane_count[i] = count as u8;
        self.flags[i] = r.flags;
        self.map_size[i] = r.map_size;
        self.texture_slot[i] = 0;
        self.view_projection[i] = r.transform;
        let mut planes = [0.0f32; 64];
        for (k, p) in r.planes[..count].iter().enumerate() {
            for (a, v) in p.iter().enumerate() {
                planes[k * 4 + a] = *v as f32;
            }
        }
        self.planes[i] = planes;
        self.caster_size[i] = r.caster_size;
        self.depth_bias[i] = r.depth_bias;
        self.normal_bias[i] = r.normal_bias;
        self.min_z[i] = r.min_z;
        self.max_z[i] = r.max_z;
        self.light_dir[i] = [
            r.light_dir[0] as f32,
            r.light_dir[1] as f32,
            r.light_dir[2] as f32,
            0.0,
        ];
        self.light_pos[i] = r.light_pos;
        self.split[i] = r.split;
        self.next += 1;
        i as u16
    }
}

/// A view's six planes as a row's.
fn six(planes: [[f64; 4]; 6]) -> ([[f64; 4]; ROW_PLANES], u8) {
    let mut out = [[0.0; 4]; ROW_PLANES];
    out[..6].copy_from_slice(&planes);
    (out, 6)
}

/// The view the cascades follow (the first with `view_flags::MAIN`) and the one the casters' levels are of (the first
/// with `view_flags::CASTERS`, else the main one, else row 0), of the frame's view rows.
fn followed_views(input: &ShadowIn<'_>) -> (Option<usize>, usize) {
    let view_rows = input.view_rows.min(input.views.capacity()) as usize;
    // SAFETY: read only, the host writes nothing during the call.
    let vflags = unsafe { &input.views.column(View::flags)[..view_rows] };
    let main = vflags.iter().position(|f| f & view_flags::MAIN != 0);
    let casters = vflags
        .iter()
        .position(|f| f & view_flags::CASTERS != 0)
        .or(main)
        .unwrap_or(0);
    (main, casters)
}

/// Writes the casters' pass row (kind 1, which batching lists and the casters stage reads first) at
/// `input.pass_first`, on a core frame with room for it, and returns how many rows it wrote (0 or 1). Run before
/// batching; [`plan_shadow_rows`] writes the shadow rows after it once the casters stage has classified the frame's
/// casters. Allocates nothing.
pub fn plan_casters_row(input: &ShadowIn<'_>, passes: &Pass) -> u32 {
    if input.settings.flags & frame_flags::CORE_FRAME == 0 {
        return 0;
    }
    let at = input.pass_first as usize;
    if at >= passes.capacity() as usize {
        return 0;
    }
    let (_, casters_view) = followed_views(input);
    // SAFETY: as `plan_shadow_rows`'.
    let mut p = unsafe {
        Passes {
            kind: &mut passes.column_mut(Pass::kind)[at..],
            which: &mut passes.column_mut(Pass::which)[at..],
            flags: &mut passes.column_mut(Pass::flags)[at..],
            view: &mut passes.column_mut(Pass::view)[at..],
            lo: &mut passes.column_mut(Pass::layer_mask_lo)[at..],
            hi: &mut passes.column_mut(Pass::layer_mask_hi)[at..],
            key: &mut passes.column_mut(Pass::key_hash)[at..],
            target_slot: &mut passes.column_mut(Pass::target_slot)[at..],
            target_layer: &mut passes.column_mut(Pass::target_layer)[at..],
            source_slot: &mut passes.column_mut(Pass::source_slot)[at..],
            source_layer: &mut passes.column_mut(Pass::source_layer)[at..],
            load: &mut passes.column_mut(Pass::load_mask)[at..],
            group: &mut passes.column_mut(Pass::group)[at..],
            graph_target: &mut passes.column_mut(Pass::graph_target)[at..],
            next: 0,
        }
    };
    p.push(Row {
        kind: pass_kind::CASTERS,
        which: pass_which::ALL,
        flags: 0,
        view: casters_view as u16,
        target: shadow_target::IMPORT,
        layer: 0,
        source: 0,
        load: false,
        key: Key::new().text("casters").0,
    });
    1
}

/// Writes the frame's casters' row, cascade view rows and shadow pass rows (the module's notes) and returns what it
/// wrote: [`plan_casters_row`], then [`plan_shadow_rows`] after it. Allocates nothing. Off a core frame it writes
/// nothing.
pub fn plan_shadows(
    planner: &mut ShadowPlanner,
    input: &ShadowIn<'_>,
    passes: &Pass,
    cascade_views: &CascadeView,
) -> ShadowOut {
    let written = plan_casters_row(input, passes);
    let rest = ShadowIn {
        pass_first: input.pass_first + written,
        ..*input
    };
    let mut out = plan_shadow_rows(planner, &rest, passes, cascade_views);
    out.passes += written;
    out
}

/// Writes the frame's cascade view rows from row 0 and its shadow pass rows from `input.pass_first` (the casters' row
/// is [`plan_casters_row`]'s, written before) with the cascade cache's decisions over this frame's caster feed, and
/// returns what it wrote. Allocates nothing. Off a core frame it writes nothing.
pub fn plan_shadow_rows(
    planner: &mut ShadowPlanner,
    input: &ShadowIn<'_>,
    passes: &Pass,
    cascade_views: &CascadeView,
) -> ShadowOut {
    let s = input.settings;
    let mut forget = core::mem::take(&mut planner.forget);
    planner.left_out = 0;
    if s.flags & frame_flags::CORE_FRAME == 0 {
        return ShadowOut::default();
    }
    // D8b4: the clusters draw into every cascade of the frame or into none, and a frame where that changes draws
    // every cascade whole (a kept layer would hold its clustered casters the other way: twice, or not at all)
    if planner.clusters != input.clusters {
        planner.clusters = input.clusters;
        forget = u32::MAX;
    }
    let cluster_flags = if input.clusters {
        pass_flags::CLUSTERS
    } else {
        0
    };
    let pass_first = (input.pass_first as usize).min(passes.capacity() as usize);
    // SAFETY: the columns are the tables', each slice the only one of its column while this runs, and the host does
    // not write inside a call into the core.
    let mut p = unsafe {
        Passes {
            kind: &mut passes.column_mut(Pass::kind)[pass_first..],
            which: &mut passes.column_mut(Pass::which)[pass_first..],
            flags: &mut passes.column_mut(Pass::flags)[pass_first..],
            view: &mut passes.column_mut(Pass::view)[pass_first..],
            lo: &mut passes.column_mut(Pass::layer_mask_lo)[pass_first..],
            hi: &mut passes.column_mut(Pass::layer_mask_hi)[pass_first..],
            key: &mut passes.column_mut(Pass::key_hash)[pass_first..],
            target_slot: &mut passes.column_mut(Pass::target_slot)[pass_first..],
            target_layer: &mut passes.column_mut(Pass::target_layer)[pass_first..],
            source_slot: &mut passes.column_mut(Pass::source_slot)[pass_first..],
            source_layer: &mut passes.column_mut(Pass::source_layer)[pass_first..],
            load: &mut passes.column_mut(Pass::load_mask)[pass_first..],
            group: &mut passes.column_mut(Pass::group)[pass_first..],
            graph_target: &mut passes.column_mut(Pass::graph_target)[pass_first..],
            next: 0,
        }
    };
    // SAFETY: as above.
    let mut v = unsafe {
        Views {
            light: cascade_views.column_mut(CascadeView::light),
            layer: cascade_views.column_mut(CascadeView::layer),
            plane_count: cascade_views.column_mut(CascadeView::plane_count),
            flags: cascade_views.column_mut(CascadeView::flags),
            map_size: cascade_views.column_mut(CascadeView::map_size),
            texture_slot: cascade_views.column_mut(CascadeView::texture_slot),
            view_projection: cascade_views.column_mut(CascadeView::view_projection),
            planes: cascade_views.column_mut(CascadeView::planes),
            caster_size: cascade_views.column_mut(CascadeView::caster_size),
            depth_bias: cascade_views.column_mut(CascadeView::depth_bias),
            normal_bias: cascade_views.column_mut(CascadeView::normal_bias),
            min_z: cascade_views.column_mut(CascadeView::min_z),
            max_z: cascade_views.column_mut(CascadeView::max_z),
            light_dir: cascade_views.column_mut(CascadeView::light_dir),
            light_pos: cascade_views.column_mut(CascadeView::light_pos),
            split: cascade_views.column_mut(CascadeView::split),
            next: 0,
        }
    };

    // The view the cascades follow (the first `MAIN`).
    let view_rows = input.view_rows.min(input.views.capacity()) as usize;
    // SAFETY: read only, the host writes nothing during the call.
    let (vflags, vmatrix, vproj, vnear, vfar) = unsafe {
        (
            &input.views.column(View::flags)[..view_rows],
            &input.views.column(View::view_matrix)[..view_rows],
            &input.views.column(View::projection)[..view_rows],
            &input.views.column(View::near)[..view_rows],
            &input.views.column(View::far)[..view_rows],
        )
    };
    let (main, _) = followed_views(input);
    let one_view = view_rows == 1;
    let mut out = ShadowOut::default();
    let followed = main.map(|m| {
        Followed::of_row(
            &vmatrix[m],
            &vproj[m],
            vnear[m],
            vfar[m],
            vflags[m] & view_flags::ORTHOGRAPHIC != 0,
        )
    });

    if s.shadow_quality == shadow_quality::OFF || s.shadow_map_log2 == 0 {
        planner.signature = None;
        out.passes = p.next as u32;
        return out;
    }

    // The shadowed lights: the cascaded ones by slot (main first), then the local ones in row order.
    let lights = input.lights;
    let rows = lights.capacity() as usize;
    // SAFETY: read only.
    let (lflags, lkind, lpos, ldir, langles, lfilter, lsize, lcount, lparams) = unsafe {
        (
            lights.column(Light::flags),
            lights.column(Light::kind),
            lights.column(Light::position_range),
            lights.column(Light::direction),
            lights.column(Light::spot_angles),
            lights.column(Light::shadow_filter),
            lights.column(Light::shadow_size_log2),
            lights.column(Light::cascade_count),
            lights.column(Light::shadow_params),
        )
    };
    let casting = light_flags::LIVE | light_flags::ENABLED | light_flags::CASTS_SHADOWS;
    let own = |r: usize| !input.paged.has(r);
    let tier_cascades = (s.shadow_cascades as usize).clamp(1, CASCADES);
    let most_suns = (s.cascaded_lights as usize).clamp(1, SLOTS);
    let mut suns = [0u32; SLOTS];
    let mut sun_count = 0;
    // Babylon cascades only with a camera and on a tier of more than one cascade (`lighting.ts`)
    if followed.is_some() && s.shadow_cascades > 1 {
        let cascaded = |r: usize| {
            lflags[r] & (casting | light_flags::CASCADED) == casting | light_flags::CASCADED
                && lkind[r] == light_kind::DIRECTIONAL
                && own(r)
        };
        let first_main = (0..rows).find(|&r| cascaded(r) && lflags[r] & light_flags::MAIN != 0);
        if let Some(m) = first_main {
            suns[0] = m as u32;
            sun_count = 1;
        }
        for r in 0..rows {
            if sun_count == most_suns {
                break;
            }
            if cascaded(r) && Some(r) != first_main {
                suns[sun_count] = r as u32;
                sun_count += 1;
            }
        }
    }
    // The plain maps (task C18): every other casting directional light, as Babylon gives each a `ShadowGenerator`,
    // the main light first, at most `PLAIN_MAPS_MOST` (those past it counted as left out).
    let mut plains = [0u32; PLAIN_MAPS_MOST];
    let mut plain_count = 0;
    let mut plains_past = 0u32;
    {
        let plain = |r: usize| {
            lflags[r] & casting == casting
                && lkind[r] == light_kind::DIRECTIONAL
                && own(r)
                && !suns[..sun_count].contains(&(r as u32))
        };
        let first_main = (0..rows).find(|&r| plain(r) && lflags[r] & light_flags::MAIN != 0);
        let order = first_main
            .into_iter()
            .chain((0..rows).filter(|&r| Some(r) != first_main));
        for r in order {
            if !plain(r) {
                continue;
            }
            if plain_count == PLAIN_MAPS_MOST {
                plains_past += 1;
            } else {
                plains[plain_count] = r as u32;
                plain_count += 1;
            }
        }
    }
    let local = |r: usize| {
        lflags[r] & (casting | light_flags::SHADOW_LEFT) == casting
            && (lkind[r] == light_kind::SPOT || lkind[r] == light_kind::POINT)
            && own(r)
    };

    // The signature: the device, the tier's values, which lights cast and with what maps.
    let mut sig = Key::new()
        .word(input.epoch)
        .word(s.shadow_map_log2 as u32)
        // the raw values, as the cascade pass reads them to remake its arrays
        .word(s.shadow_cascades as u32)
        .word(s.cascaded_lights as u32)
        .word(s.cascade_lambda.to_bits())
        .word((s.shadow_distance as f32).to_bits())
        .word(s.shadow_quality as u32)
        .word((s.tier_flags & tier_flags::SOFT_SHADOWS) as u32);
    for &sun in &suns[..sun_count] {
        let r = sun as usize;
        sig = sig.word(sun).word(lsize[r] as u32).word(lcount[r] as u32);
    }
    // the plain maps are layers of the cascades' array: another count or size remakes it
    sig = sig.word(plain_count as u32);
    for &light in &plains[..plain_count] {
        sig = sig.word(light).word(lsize[light as usize] as u32);
    }
    for r in 0..rows {
        if local(r) {
            sig = sig
                .word(r as u32)
                .word(lkind[r] as u32);
        }
    }
    if planner.signature != Some(sig.0) || planner.feed.overflow {
        planner.signature = Some(sig.0);
        for sun in planner.suns.iter_mut() {
            *sun = Sun::default();
        }
        for l in planner.locals.iter_mut() {
            *l = Local::default();
        }
    }
    let (changed, movers) = (&planner.feed.changed[..], &planner.feed.movers[..]);
    let (local_changed, local_movers, touched) = (
        &planner.feed.local_changed[..],
        &planner.feed.local_movers[..],
        &planner.feed.touched[..],
    );
    let soft = s.tier_flags & tier_flags::SOFT_SHADOWS != 0;
    // Not on an orthographic view, where a far caster is as large as a near one: the rule holds a radius against a
    // distance (a near split, which there may be 0 or below it: S7; or the eye's), and would leave out one in plain sight.
    let threshold = if followed.is_some_and(|c| c.orthographic) {
        0.0
    } else {
        s.shadow_caster_threshold
    };

    // Cascades.
    if let Some(cam) = followed {
        let lambda = if cam.orthographic {
            0.0
        } else {
            share_or(s.cascade_lambda, DEFAULT_LAMBDA)
        };
        let max_z = shadow_max_z(s.shadow_distance, cam.near, cam.far);
        let far = if cam.far != 0.0 { cam.far } else { max_z };
        let camera_range = far - cam.near;
        for (slot, &sun) in suns[..sun_count].iter().enumerate() {
            let r = sun as usize;
            let count = if lcount[r] != 0 {
                (lcount[r] as usize).min(tier_cascades)
            } else {
                tier_cascades
            };
            let passes_most = count * 3;
            if v.room() < count || p.room() < passes_most {
                out.left_out += 1;
                continue;
            }
            let size = map_size(
                light_kind::DIRECTIONAL,
                base_size(lsize[r], s.shadow_map_log2),
            );
            let pcss = lfilter[r] == shadow_filter::PCSS && soft;
            let params = lparams[r];
            let texels = kernel_texels(params[2], pcss);
            let settings = Key::new()
                .word(params[0].to_bits())
                .word(params[1].to_bits())
                .word((texels * 2.0) as u32)
                .word(threshold.to_bits())
                .word(pcss as u32)
                .0;
            let kept = &mut planner.suns[slot];
            if kept.light != sun {
                *kept = Sun::default();
                kept.light = sun;
                for i in 0..count {
                    kept.caches[i] = CachedCascade::new(size, i as u32, count as u32);
                }
                kept.settings = settings;
            } else if kept.settings != settings {
                kept.settings = settings;
                for c in kept.caches[..count].iter_mut() {
                    c.forget();
                }
            }
            // the layers the cascade pass could not finish last frame (`drew(false)`): drawn again
            for (i, c) in kept.caches[..count].iter_mut().enumerate() {
                let layer = slot * tier_cascades + i;
                if layer < 32 && forget & (1 << layer) != 0 {
                    c.forget();
                }
            }
            let d = ldir[r];
            let dir = light_direction([d[0] as f64, d[1] as f64, d[2] as f64]);
            // the camera's sides the light does not shine in through (`shadowCulling.ts`' `shadowedSides`), which a
            // cascade's moving list alone tests after its box (R113: a layer that may be kept, drawn by its still list
            // or its list of every caster, holds every caster its box holds; the movers are drawn over a restored copy
            // and used in their frame only): Babylon's while one view reads the map (`frameGraph.ts`' `oneView`), here
            // a frame of one view row
            let mut sides = [[0.0; 4]; 4];
            let side_count = if one_view {
                shadowed_sides(&cam, [d[0] as f64, d[1] as f64, d[2] as f64], &mut sides)
            } else {
                0
            };
            let parts = splits(cam.near, cam.far, max_z, lambda, count);
            let mut flags = cascade_flags::FLIP_Y;
            if !pcss {
                flags |= cascade_flags::DEPTH_CLAMP;
            }
            let caster_size = if threshold > 0.0 {
                [
                    cam.eye[0] as f32,
                    cam.eye[1] as f32,
                    cam.eye[2] as f32,
                    threshold,
                ]
            } else {
                [0.0; 4]
            };
            for (i, part) in parts[..count].iter().enumerate() {
                let want = cascade(
                    &cam,
                    &CascadeIn {
                        split: *part,
                        light_dir: dir,
                        map_size: size as f64,
                        casters: input.casters,
                        pcss,
                        guard: true,
                    },
                );
                let cache = &mut kept.caches[i];
                cache.changed(changed);
                let stays = cache.place(&Wanted {
                    view: want.view,
                    centre: want.centre,
                    radius: want.max[0] / (1.0 + cache::GUARD),
                    near: want.min[2],
                    far: want.max[2],
                    casters: want.casters,
                    clamped: !pcss,
                });
                let drawn = match (stays, kept.drawn[i]) {
                    (true, Some(was)) => was,
                    _ => {
                        kept.drawn[i] = Some(want);
                        want
                    }
                };
                let (mut planes, mut plane_count) = six(cascade_planes(&drawn.transform));
                for side in &sides[..side_count] {
                    planes[plane_count as usize] = *side;
                    plane_count += 1;
                }
                let tested = &planes[..plane_count as usize];
                let split = split_of(part, cam.near, camera_range);
                // the movers the cascade's moving list takes: inside its planes (the box's and the camera's shadowed
                // sides) and big enough by the layer's small-caster rule, the one rule of every pass of a cascade
                // (R113a); and the ones its list of every caster takes, by the box's planes alone (R113) and the same
                // rule, which say whether a layer drawn whole drew a mover
                let (first, draw) = decide(
                    cache,
                    movers,
                    |b| box_in_planes(b, tested) && layer_big_enough(b, split[0], caster_size[3]),
                    |b| {
                        box_in_planes(b, &planes[..6])
                            && layer_big_enough(b, split[0], caster_size[3])
                    },
                );
                let layer = (slot * tier_cascades + i) as u8;
                let row = v.push(&ViewRow {
                    light: sun,
                    layer,
                    flags: flags
                        | if first == cache::First::Nothing {
                            cascade_flags::CACHED
                        } else {
                            0
                        },
                    map_size: size as u16,
                    transform: drawn.transform,
                    planes,
                    plane_count,
                    caster_size,
                    depth_bias: params[0],
                    normal_bias: cascade_normal_bias(
                        params[1] as f64,
                        drawn.projection[0] as f64,
                        size as f64,
                        texels,
                    ) as f32,
                    // `DirectionalLight.getDepthMinZ` and `getDepthMaxZ` on WebGPU (half-Z, forward depth)
                    min_z: 0.0,
                    max_z: 1.0,
                    light_dir: dir,
                    light_pos: [0.0; 4],
                    split,
                });
                p.layer(
                    &draw,
                    pass_kind::CASCADE,
                    cluster_flags,
                    shadow_target::CASCADES,
                    layer as u16,
                    row,
                );
            }
        }
    }

    // Plain directional maps (task C18): `lighting.ts`' `fitShadowArea` and `ShadowGenerator`, layers of
    // `shadow.cascades` from `cascade_layers`, drawn whole every frame (Babylon keeps no cache for them).
    let plain_first = cascade_layers(s) as usize;
    out.left_out += plains_past;
    for (k, &light) in plains[..plain_count].iter().enumerate() {
        let r = light as usize;
        if v.room() < 1 || p.room() < 1 {
            out.left_out += 1;
            continue;
        }
        let size = map_size(
            light_kind::DIRECTIONAL,
            base_size(lsize[r], s.shadow_map_log2),
        );
        let pcss = lfilter[r] == shadow_filter::PCSS && soft;
        let params = lparams[r];
        let area = if params[3] as f64 > 1.0 {
            params[3] as f64
        } else {
            1.0
        };
        let d = ldir[r];
        let raw = [d[0] as f64, d[1] as f64, d[2] as f64];
        let (centre, half) = match followed {
            Some(cam) if !cam.orthographic => {
                let e = |i: usize| cam.view[i] as f64;
                // `tan(fovY / 2)`: the projection's y scale is its reciprocal
                let tan_v = 1.0 / cam.sy as f64;
                let aspect = cam.sy as f64 / cam.sx as f64;
                fit_directional_shadow(&FitIn {
                    eye: cam.eye,
                    // the view's third axis (Babylon's `getDirectionToRef(FORWARD)`)
                    forward: [e(2), e(6), e(10)],
                    tan_v,
                    aspect,
                    distance: plain_reach(tan_v, aspect, s.shadow_distance, area),
                    max_width: area,
                    direction: raw,
                    map_size: size as f64,
                })
            }
            _ => {
                let pr = lpos[r];
                ([pr[0] as f64, pr[1] as f64, pr[2] as f64], area / 2.0)
            }
        };
        // A caster nearer the sun than the box shadows it all the same (S5 of CM3's reviews; a plain `ShadowGenerator`
        // clips it, R107): clamped to the near plane as a cascade's is, or, for PCSS, which reads how far off it is,
        // inside a depth range that begins before it.
        let mut view = plain_view(centre, half, area, raw, 0.0);
        let mut flags = cascade_flags::FLIP_Y;
        let depth_bias = if pcss {
            let depth = view.projection[10];
            let near = plain_near(&view, half, input.casters);
            view = plain_view(centre, half, area, raw, near);
            // the same distance in metres, whatever the range
            params[0] * (view.projection[10] / depth)
        } else {
            flags |= cascade_flags::DEPTH_CLAMP;
            params[0] * CLAMPED_BIAS
        };
        let (planes, plane_count) = six(cascade_planes(&view.transform));
        let layer = plain_first + k;
        let row = v.push(&ViewRow {
            light,
            layer: layer as u8,
            flags,
            map_size: size as u16,
            transform: view.transform,
            planes,
            plane_count,
            caster_size: match followed {
                Some(cam) if threshold > 0.0 => [
                    cam.eye[0] as f32,
                    cam.eye[1] as f32,
                    cam.eye[2] as f32,
                    threshold,
                ],
                _ => [0.0; 4],
            },
            depth_bias,
            normal_bias: cascade_normal_bias(
                params[1] as f64,
                1.0 / half,
                size as f64,
                kernel_texels(params[2], pcss),
            ) as f32,
            min_z: 0.0,
            max_z: 1.0,
            light_dir: view.direction,
            light_pos: [0.0; 4],
            split: [0.0; 2],
        });
        let every = Draw {
            all: true,
            ..Draw::default()
        };
        // (a plain map's clustered casters are their plain meshes: the clusters draw into cascades only)
        p.layer(
            &every,
            pass_kind::CASCADE,
            0,
            shadow_target::CASCADES,
            layer as u16,
            row,
        );
    }

    // Local lights.
    // Without a range, the camera's depth: a spot light's projection takes it as it is (`SpotLight`; a far of 0 an
    // infinite one), its depth values and a point light's projection through `getDepthMinZ` and `getDepthMaxZ`
    // (`minZ || 0`, `maxZ || 10000`). Without a camera Babylon sets no spot projection: no map.
    let (cam_near, cam_far) = match followed {
        Some(c) => (c.near, c.far),
        None => (0.0, 0.0),
    };
    let depth_far = if cam_far != 0.0 { cam_far } else { 10_000.0 };
    let (mut spots, mut points) = (0u32, 0u32);
    for r in 0..rows {
        let kept = planner.locals.get_mut(r);
        if !local(r) {
            if let Some(k) = kept {
                k.key = 0;
            }
            continue;
        }
        let Some(kept) = kept else { continue };
        let spot = lkind[r] == light_kind::SPOT;
        if spot && lpos[r][3] <= 0.0 && followed.is_none() {
            kept.key = 0;
            continue;
        }
        let faces = if spot { 1 } else { 6 };
        if v.room() < faces || p.room() < faces * 3 {
            out.left_out += 1;
            kept.key = 0;
            continue;
        }
        let size = map_size(lkind[r], base_size(0, s.shadow_map_log2));
        let pr = lpos[r];
        let d = ldir[r];
        let params = lparams[r];
        let pos = [pr[0] as f64, pr[1] as f64, pr[2] as f64];
        let range = pr[3] as f64;
        // the projection's range, then the depth values' (`ShadowGenerator`'s `depthValues`)
        let ((near, far), (depth_near, depth_far)) = if range > 0.0 {
            ((LOCAL_SHADOW_NEAR, range), (LOCAL_SHADOW_NEAR, range))
        } else if spot {
            ((cam_near, cam_far), (cam_near, depth_far))
        } else {
            ((cam_near, depth_far), (cam_near, depth_far))
        };
        let key = Key::new()
            .word(lkind[r] as u32 + 1)
            .word(pr[0].to_bits())
            .word(pr[1].to_bits())
            .word(pr[2].to_bits())
            .word(pr[3].to_bits())
            .word(if spot { d[0].to_bits() } else { 0 })
            .word(if spot { d[1].to_bits() } else { 0 })
            .word(if spot { d[2].to_bits() } else { 0 })
            .word(if spot { langles[r][0].to_bits() } else { 0 })
            .word(size)
            // without a range the projection and the depth values are the camera's (above): a kept face drawn with
            // another camera's near and far would be read through this one's (R113, a kept map a function of its view)
            .word(if range > 0.0 { 0 } else { (near as f32).to_bits() })
            .word(if range > 0.0 { 0 } else { (far as f32).to_bits() })
            .word(if range > 0.0 { 0 } else { (depth_far as f32).to_bits() })
            .0
            | 1;
        if kept.key != key {
            kept.key = key;
            for f in kept.faces.iter_mut() {
                f.forget();
            }
        }
        // the faces the local shadow pass could not finish last frame (`forget_local`): drawn again
        let forgotten = core::mem::take(&mut kept.forget);
        for (face, f) in kept.faces.iter_mut().enumerate() {
            if forgotten & (1 << face) != 0 {
                f.forget();
            }
        }
        let (place, target, draw_kind, flag) = if spot {
            spots += 1;
            (
                spots - 1,
                shadow_target::SPOT,
                pass_kind::LOCAL_SPOT,
                cascade_flags::LOCAL_SPOT,
            )
        } else {
            points += 1;
            (
                points - 1,
                shadow_target::POINT,
                pass_kind::LOCAL_POINT_FACE,
                cascade_flags::LOCAL_POINT,
            )
        };
        for face in 0..faces {
            let view: LocalView = if spot {
                spot_view(
                    pos,
                    [d[0] as f64, d[1] as f64, d[2] as f64],
                    langles[r][0] as f64,
                    near,
                    far,
                )
            } else {
                point_face(pos, face, near, far)
            };
            let (planes, plane_count) = six(frustum_planes(&view.transform));
            let tested = &planes[..6];
            let reaches = |boxes: &[[f32; 6]]| boxes.iter().any(|b| box_in_planes(b, tested));
            // `localShadowFrame`'s rules (task C19): a point face by the local maps' mover rule (moved within the
            // settle frames, never doubled); a spot map, which keeps no still casters apart, drawn whole on a frame a
            // caster within its reach came, went or moved (its key), and not on one a mover only stands in it
            let draw = if spot {
                kept.faces[face].decide(reaches(touched), false, false)
            } else {
                kept.faces[face].decide(reaches(local_changed), reaches(local_movers), true)
            };
            let layer = place as usize * faces + face;
            let row = v.push(&ViewRow {
                light: r as u32,
                layer: layer.min(255) as u8,
                // a cube is drawn the way up its lookup reads it; a spot map as every other render target
                flags: if spot { cascade_flags::FLIP_Y } else { 0 }
                    | flag
                    | if draw.kept() {
                        cascade_flags::CACHED
                    } else {
                        0
                    },
                map_size: size as u16,
                transform: view.transform,
                planes,
                plane_count,
                caster_size: [0.0; 4],
                depth_bias: params[0],
                normal_bias: params[1],
                min_z: depth_near as f32,
                max_z: depth_far as f32,
                light_dir: view.direction,
                light_pos: pr,
                split: [0.0; 2],
            });
            p.layer(&draw, draw_kind, 0, target, layer as u16, row);
        }
    }

    out.cascades = v.next as u32;
    out.passes = p.next as u32;
    planner.left_out = out.left_out;
    out
}

/// A cascade's split as the row holds it: its near and far in metres along the followed view's +Z.
fn split_of(part: &Split, near: f64, camera_range: f64) -> [f32; 2] {
    [
        (part.prev * camera_range + near) as f32,
        (part.brk * camera_range + near) as f32,
    ]
}
