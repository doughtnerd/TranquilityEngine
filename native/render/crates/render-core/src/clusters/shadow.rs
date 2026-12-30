//! The clusters' shadow views (tasks D8b4 of CM3 and K49 of CM4; rulings R133 and R137): a view a shadow pass row
//! flagged `pass_flags::CLUSTERS`, culled by the kernels the cameras' views are culled by, as Babylon's
//! `clusterShadows.ts` does and as Unreal draws Nanite into its shadow views, every light's.
//!
//! - **A shadow view** is a pass row with the flag: a cascade's (the shadow plan sets it on every cascade row of a
//!   frame the clusters draw in, or on none: `render_plan::shadows`), or a local light's, a spot light's map or a
//!   point light's face, each face its own view ([`flag_local_rows`], which the casters stage calls once the plan's
//!   rows are there and before it lists the plain casters). [`CASCADE_VIEWS_MOST`] and [`LOCAL_VIEWS_MOST`] a frame.
//!   Its block ([`Shadows::view`]) is the cascade view row's: the row's planes, no occlusion test, the shadow bin set,
//!   and which casters the row takes ([`VIEW_CASTERS`]: all, still or moving, by the casters stage's own word for each
//!   instance, `casters::CastersOut::cluster_caster`). Its place among the frame's views is [`VIEWS_MOST`] plus its
//!   place here, whatever the cameras: its counters, sizes, queues, items, bins and slots of the draw list follow
//!   the cameras' in the same buffers, so the kernels are the cameras' own, word for word.
//!   - *A cascade's*: the box's six planes for a row whose layer may be kept, the camera's shadowed sides after them
//!     for a moving row, as `casters/cascades.rs` takes them (R113); orthographic; the layer's rule for small casters
//!     ([`VIEW_SIZE_FIXED`]: `threshold × near split`, R113a, the plain casters' `layer_big_enough` to the bit); and
//!     its texel ([`VIEW_TEXEL`]), under which an HLOD proxy does not cast into it, the plain proxies' rule
//!     (`casters/cascades.rs`, `casts_at`).
//!   - *A local light's* ([`VIEW_LOCAL`]): the face's six frustum planes, a perspective from the light, no rule for
//!     small casters (a local light's threshold is 0, for the plain casters too), and every proxy.
//!
//!   **The error is held to a texel of the map over the tier's LOD bias** ([`texel_error`]), at the caster's depth in a
//!   local map (`twin::error_pixels`): a bias of 1 draws a cluster whose error is under a texel, a finer tier's asks
//!   for less, a coarser tier's lets it reach more, as `clusterShadows.ts` has it. Nothing of a kept map's cut is the
//!   camera's, so a camera's movement never makes one stale; the bias is the one thing the cut is made from that no
//!   caster and no light carries, so a change of it lets every map the clusters drew into go ([`Shadows::find`]).
//! - **A shadow bin** ([`Bin`]) is what a caster's draw differs by: every solid caster (opaque, or a cutout with
//!   nothing to test) of a winding and a sidedness shares one, and a material whose caster is tested (a cutout's
//!   texture) or coded (its shader's or a plugin's code) has its own, by winding: the rules a mesh's caster is
//!   drawn by (`passes/kinds/mesh.rs`, `caster_range`), so a surface casts through its clusters exactly when its
//!   mesh would. A surface that casts nothing has no bin. Every shadow view has the frame's shadow bins
//!   ([`SHADOW_BINS_A_VIEW`] at most, the surplus counted), after the cameras' bins.
//! - **Room** ([`Shadows::find`], R133's fourth need): a shadow view's queues are not a fixed share. Each has what
//!   its layer and kind of row needed when its counters were last read back, half as much again, in powers of two
//!   between [`ROOM_LEAST`] and a camera view's rooms; a row never counted starts at [`ROOM_FIRST_CLUSTERS`] and
//!   [`ROOM_FIRST_VISIBLE`], a local light's at half of each. A row whose room was short (its counters say how many it
//!   dropped) has enough from the next frame, and the kind lets its map go so that it is drawn again with it
//!   (`clusters_early.rs`). Over them all the queues hold [`ITEMS_MOST`] items at most: a view past it has what is
//!   left, never less than [`ROOM_LEAST`].
//! - **What is kept between frames** of a map (its need, its wait for a page: [`Shadows::answer`]) is kept by the map's
//!   place ([`Row`]): a cascade's layer, a spot light's map, a point light's face. A local light's place is another
//!   light's when a light before it goes, so what is kept there is one light's, and is let go with it. The maps to
//!   draw again gather here until the kind tells the plan ([`Shadows::take_again`]).
//!
//! **A row without the flag** (a plain directional map's, a local light's past [`LOCAL_VIEWS_MOST`] or with no layer
//! of its array) keeps the plain meshes of clustered drawables in its list, and no view is made for it here.
//!
//! Allocates in [`Shadows::reserve`] alone.

use alloc::vec::Vec;

use render_abi::tables::{material_flags, material_surface, pass_flags, pass_kind, pass_which};
use render_abi::{Capacities, CascadeView, Pass};

use super::layout::*;
use super::plan::{ITEMS_A_VIEW, ROOM_CLUSTERS, ROOM_VISIBLE};
use crate::graph::names;
use crate::FrameContext;

/// A shadow view's error threshold at a LOD bias of 1, in the map's texels: a cluster whose error projects under one
/// texel is drawn, not refined (Babylon's `clusterShadows.ts`: "an error of one shadow texel").
pub const TEXEL_ERROR: f32 = 1.0;
/// The least room of a shadow view's queue, and the rooms of a row never counted: its clusters' queue and its
/// draw list.
pub const ROOM_LEAST: u32 = 1024;
pub const ROOM_FIRST_CLUSTERS: u32 = 16_384;
pub const ROOM_FIRST_VISIBLE: u32 = 8_192;
/// The items every shadow view of a frame has over them all: what the cascades' alone could take, each at a camera
/// view's rooms.
pub const ITEMS_MOST: u32 = CASCADE_VIEWS_MOST as u32 * (ROOM_CLUSTERS + ROOM_VISIBLE);
/// The cascade layers a frame has at most (4 cascaded lights of 4 cascades): a layer past it has no view.
pub const LAYERS_MOST: usize = 16;
/// The layers each of the two local arrays has (`passes::local_shadows`): a map past them is not drawn at all.
pub const LOCAL_LAYERS_MOST: usize = names::LOCAL_LAYERS as usize;
/// A point light's faces, its layers in their array.
const FACES: u32 = 6;
/// The places of the maps ([`Row::place`]): the cascades' layers, the spot lights' maps, the point lights' faces.
const PLACES: usize = LAYERS_MOST + 2 * LOCAL_LAYERS_MOST;
/// The draws of a layer's still or whole row in a row, none of them heard, that are each drawn again
/// ([`Shadows::unheard`]): as many as the frames a device keeps a readback (`READBACK_KEEP_FRAMES`). A device that
/// answered none of them is taken not to answer, and the layer is drawn again for its silence no more.
pub const UNHEARD_MOST: u8 = 8;

/// A shadow bin: the material row its casters are drawn with (0: solid, every such material's), whether they are
/// drawn from both sides, and whether their instances mirror.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Bin {
    pub material: u32,
    pub two_sided: bool,
    pub mirrored: bool,
}

/// The rooms of a shadow view's two queues, in items: the clusters its walk reaches and the clusters it draws.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Room {
    pub clusters: u32,
    pub visible: u32,
}

/// The map a shadow row draws into: layer `n` of `shadow.cascades`, or of the spot or the point lights' array.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Map {
    Cascade(u16),
    Spot(u16),
    Point(u16),
}

impl Default for Map {
    fn default() -> Self {
        Map::Cascade(0)
    }
}

/// What a shadow row is told apart by between frames: its map, the light row a local map is of (0 for a cascade's, whose
/// layers are let go by number), and whether it is a moving row (a row of every caster and a still row of a map are
/// never in one frame, and need alike).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Row {
    pub map: Map,
    pub light: u32,
    pub moving: bool,
}

impl Row {
    /// The map's place among those kept between frames; past [`PLACES`] for a map there is none of.
    fn place(&self) -> usize {
        let (first, layer, most) = match self.map {
            Map::Cascade(layer) => (0, layer, LAYERS_MOST),
            Map::Spot(layer) => (LAYERS_MOST, layer, LOCAL_LAYERS_MOST),
            Map::Point(layer) => (LAYERS_MOST + LOCAL_LAYERS_MOST, layer, LOCAL_LAYERS_MOST),
        };
        if usize::from(layer) < most {
            first + usize::from(layer)
        } else {
            PLACES
        }
    }

    /// What the plan is told to let go for the map at `place`, which light row `light` has.
    fn again(place: usize, light: u32) -> Again {
        if place < LAYERS_MOST {
            Again::Layer(place as u8)
        } else {
            // a spot light's one face, or a point light's
            let layer = (place - LAYERS_MOST) as u32;
            let face = layer.checked_sub(LOCAL_LAYERS_MOST as u32).map_or(0, |layer| layer % FACES);
            Again::Face { light, face: face as u8 }
        }
    }
}

/// A kept map to be drawn again, as the plan is told: a cascade layer (`ShadowPlanner::forget_layers`), or a face of a
/// light row's map (`ShadowPlanner::forget_local`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Again {
    Layer(u8),
    Face { light: u32, face: u8 },
}

/// What is kept of a map between frames.
#[derive(Clone, Copy, Debug, Default)]
struct Kept {
    /// What its rows needed when last counted, the still or whole one's and the moving one's; 0: never counted.
    needs: [Room; 2],
    /// The light row whose map it is (0 for a cascade's layer).
    light: u32,
    /// The draws of its still or whole row in a row nothing was heard of ([`Shadows::unheard`]).
    unheard: u8,
}

/// A bit a place.
#[derive(Clone, Copy, Debug, Default)]
struct Places([u32; PLACES.div_ceil(32)]);

impl Places {
    fn set(&mut self, place: usize) {
        self.0[place / 32] |= 1 << (place % 32);
    }

    fn clear(&mut self, place: usize) {
        self.0[place / 32] &= !(1 << (place % 32));
    }

    fn has(&self, place: usize) -> bool {
        self.0[place / 32] & 1 << (place % 32) != 0
    }

    fn add(&mut self, other: &Places) {
        for (word, other) in self.0.iter_mut().zip(other.0) {
            *word |= other;
        }
    }
}

/// A shadow view: its pass row, its cascade view row, the map it draws and which casters (`pass_which`), and
/// where its records are in the frame's buffers.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Slot {
    pub pass: u32,
    pub view: u32,
    pub map: Map,
    /// The light row a local map is of (0 for a cascade's).
    pub light: u32,
    pub which: u8,
    /// Its first bin of the frame (after the cameras' and the shadow views' before it).
    pub first_bin: u32,
    pub room: Room,
    /// Its first item of the queues' items, and its first slot of the draw list.
    pub first_item: u32,
    pub first_visible: u32,
}

impl Slot {
    /// Whether the row draws the movers over a kept layer: nothing kept counts on what it draws.
    pub fn moving(&self) -> bool {
        self.which == pass_which::MOVING
    }

    /// Whether it is a local light's.
    pub fn local(&self) -> bool {
        !matches!(self.map, Map::Cascade(_))
    }

    /// The cascade layer it draws, for a cascade's.
    pub fn layer(&self) -> Option<u16> {
        match self.map {
            Map::Cascade(layer) => Some(layer),
            _ => None,
        }
    }

    /// What is kept of it between frames.
    pub fn row(&self) -> Row {
        Row { map: self.map, light: self.light, moving: self.moving() }
    }
}

/// The material columns a shadow bin is found by.
pub struct Materials<'a> {
    pub flags: &'a [u8],
    pub surface: &'a [u8],
    pub texture: &'a [u32],
    pub shader: &'a [u32],
    pub features: &'a [[u32; 2]],
}

/// The frame's shadow views and bins, and the rooms kept between frames: see the module's notes.
#[derive(Debug)]
pub struct Shadows {
    views: Vec<Slot>,
    /// Flagged cascade rows past [`CASCADE_VIEWS_MOST`], or of a layer past [`LAYERS_MOST`]: no cluster casts there.
    /// (A local light's row is flagged only when it is a view: [`flag_local_rows`].)
    pub views_left_out: u32,
    /// Casting surfaces of the frame's instances whose bin is one past [`SHADOW_BINS_A_VIEW`]: they cast nothing.
    pub surfaces_without_bin: u32,
    bins: Vec<Bin>,
    /// By material row and winding: the frame it was last given a bin in (plus 1), and the bin.
    bin_of: Vec<[u32; 2]>,
    /// The solid bins, by sidedness and winding: as `bin_of`.
    solid: [[u32; 2]; 4],
    /// The shadow bins to come ([`Shadows::ahead_for`]), and the frame each was last noted in (plus 1): by material
    /// row and winding, and for the solid ones by sidedness and winding.
    ahead: Vec<Bin>,
    ahead_of: Vec<u32>,
    ahead_solid: [u32; 4],
    /// The frame (plus 1) a bin was last asked for in, drawn or to come.
    serial: u32,
    /// The views' error threshold in texels, last frame's until [`Self::find`]; 0: none yet ([`texel_error`]).
    error: f32,
    /// What is kept of each map, by place.
    kept: Vec<Kept>,
    /// Maps a still or whole row of the clusters drew into, since their light took the place.
    drawn: Places,
    /// Maps the plan is to draw again, until it is told ([`Self::take_again`]).
    again: Places,
    any_again: bool,
    /// Maps a still or whole row drew while it wanted a group the pool had not, and the store has not changed
    /// since (R137; [`Shadows::answer`]). And the store's version when last looked at ([`Shadows::store_at`]).
    waiting: Places,
    version_seen: u32,
    /// The maps whose wait is of a draw nothing was heard of ([`Shadows::unheard`]): no other draw's answer ends it.
    waiting_unheard: Places,
    /// The items and the draw list's slots the frame's shadow views have, over them all.
    items: u32,
    visible: u32,
}

impl Default for Shadows {
    fn default() -> Self {
        Shadows {
            views: Vec::new(),
            views_left_out: 0,
            surfaces_without_bin: 0,
            bins: Vec::new(),
            bin_of: Vec::new(),
            solid: [[0; 2]; 4],
            ahead: Vec::new(),
            ahead_of: Vec::new(),
            ahead_solid: [0; 4],
            serial: 0,
            error: 0.0,
            kept: Vec::new(),
            drawn: Places::default(),
            again: Places::default(),
            any_again: false,
            waiting: Places::default(),
            version_seen: 0,
            waiting_unheard: Places::default(),
            items: 0,
            visible: 0,
        }
    }
}

/// What a surface of material row `material` (0: none, a solid caster) casts as on an instance that mirrors or not:
/// whether its caster has a bin of its own (tested or coded), whether it is drawn from both sides, and whether its
/// winding parts it. `None` for a surface that casts nothing (the module's notes, "A shadow bin").
fn casts_as(c: &Materials<'_>, material: u32, mirrored: bool) -> Option<(bool, bool, bool)> {
    let at = material as usize;
    let mut two_sided = false;
    let mut own = false;
    if material != 0 {
        let (Some(&bits), Some(&surface)) = (c.flags.get(at), c.surface.get(at)) else {
            return None;
        };
        // its shader's code or a plugin's may move the caster or cut it (`mesh.rs`' `brings_code`)
        let coded = c.shader.get(at).is_some_and(|&shader| shader != 0)
            || c.features.get(at).is_some_and(|&features| features != [0, 0]);
        if bits & material_flags::CASTS == 0
            || (surface != material_surface::OPAQUE && surface != material_surface::CUTOUT)
            || (bits & material_flags::SHADOW_MOVES != 0 && !coded)
        {
            return None;
        }
        two_sided = bits & material_flags::DOUBLE_SIDED != 0;
        let tested = surface == material_surface::CUTOUT
            && (c.texture.get(at).is_some_and(|&texture| texture != 0) || coded);
        own = coded || tested;
    }
    // nothing is culled from both sides, so the winding does not part such casters
    Some((own, two_sided, mirrored && !two_sided))
}

/// The room a queue has for a need of `need` items: half as much again, a power of two, inside the bounds.
fn room_for(need: u32, first: u32, most: u32) -> u32 {
    if need == 0 {
        return first.min(most);
    }
    need.saturating_add(need / 2)
        .max(ROOM_LEAST)
        .min(most)
        .next_power_of_two()
        .min(most)
}

/// A shadow view's error threshold at the tier's LOD bias `lod_bias` (`FrameSettings.lod_bias`; 0, none written, is
/// 1), in the map's texels: [`TEXEL_ERROR`] over it (task K49, over ruling R151's one texel whatever the tier).
pub fn texel_error(lod_bias: f32) -> f32 {
    if lod_bias > 0.0 && lod_bias.is_finite() {
        TEXEL_ERROR / lod_bias
    } else {
        TEXEL_ERROR
    }
}

/// The rooms a row of `map` whose need was `need` has.
fn rooms(map: Map, need: Room) -> Room {
    // a light's map or face covers a room's worth of the scene where a cascade covers a street's
    let part = if matches!(map, Map::Cascade(_)) { 1 } else { 2 };
    Room {
        clusters: room_for(need.clusters, ROOM_FIRST_CLUSTERS / part, ROOM_CLUSTERS),
        visible: room_for(need.visible, ROOM_FIRST_VISIBLE / part, ROOM_VISIBLE),
    }
}

/// The map a pass row of `kind` with target layer `layer` draws, for a local light's drawing row.
fn local_map(kind: u8, layer: u16) -> Option<Map> {
    match kind {
        pass_kind::LOCAL_SPOT => Some(Map::Spot(layer)),
        pass_kind::LOCAL_POINT_FACE => Some(Map::Point(layer)),
        _ => None,
    }
}

/// Flags the frame's local shadow rows the clusters draw into (task K49): in the rows' order, each spot map's and point
/// face's drawing row whose view was written (`views`: the cascade view rows written) and whose layer its array has,
/// [`LOCAL_VIEWS_MOST`] of them. Any other row's flag stays 0, and its list keeps the plain meshes: **a map with no room
/// among the views is drawn whole by the meshes**, which are the same surface. The columns are the frame's pass rows,
/// as the shadow plan wrote them. For the casters stage, before it builds the rows' lists from the flags.
pub fn flag_local_rows(kinds: &[u8], pass_views: &[u16], target_layers: &[u16], views: u32, flags: &mut [u16]) {
    let mut room = LOCAL_VIEWS_MOST;
    for (p, flags) in flags.iter_mut().enumerate() {
        let Some(map) = local_map(kinds[p], target_layers[p]) else {
            continue;
        };
        let row = Row { map, ..Row::default() };
        if room != 0 && u32::from(pass_views[p]) < views && row.place() < PLACES {
            *flags |= pass_flags::CLUSTERS;
            room -= 1;
        }
    }
}

impl Shadows {
    /// Makes room for a frame at `capacities`. False when there is no memory.
    pub fn reserve(&mut self, capacities: &Capacities) -> bool {
        let materials = (capacities.materials as usize + 1) * 2;
        if self
            .bins
            .try_reserve_exact((SHADOW_BINS_A_VIEW as usize).saturating_sub(self.bins.len()))
            .is_err()
            || self
                .bin_of
                .try_reserve_exact(materials.saturating_sub(self.bin_of.len()))
                .is_err()
            || self
                .ahead
                // (every one there can be: `ahead_of`'s and `ahead_solid`'s, each noted once a frame)
                .try_reserve_exact((materials + 4).saturating_sub(self.ahead.len()))
                .is_err()
            || self
                .ahead_of
                .try_reserve_exact(materials.saturating_sub(self.ahead_of.len()))
                .is_err()
            || self.views.try_reserve_exact(SHADOW_VIEWS_MOST - self.views.len()).is_err()
            || self.kept.try_reserve_exact(PLACES - self.kept.len()).is_err()
        {
            return false;
        }
        self.kept.resize(PLACES, Kept::default());
        if self.bin_of.len() < materials {
            self.bin_of.resize(materials, [0; 2]);
        }
        if self.ahead_of.len() < materials {
            self.ahead_of.resize(materials, 0);
        }
        true
    }

    /// Starts a frame's plan: no view, no bin.
    pub fn begin(&mut self) {
        self.views.clear();
        self.views_left_out = 0;
        self.surfaces_without_bin = 0;
        self.bins.clear();
        self.ahead.clear();
        self.items = 0;
        self.visible = 0;
    }

    /// The frame's shadow views.
    pub fn views(&self) -> &[Slot] {
        &self.views
    }

    /// The frame's shadow bins: every shadow view's.
    pub fn bins(&self) -> &[Bin] {
        &self.bins
    }

    /// The bins of every shadow view of the frame.
    pub fn bins_total(&self) -> u32 {
        self.views.len() as u32 * self.bins.len() as u32
    }

    /// The items of the shadow views' queues, and their slots of the draw list, over them all.
    pub fn items(&self) -> u32 {
        self.items
    }

    pub fn visible(&self) -> u32 {
        self.visible
    }

    /// The shadow view of pass row `pass`.
    pub fn slot_of(&self, pass: u32) -> Option<usize> {
        self.views().iter().position(|slot| slot.pass == pass)
    }

    /// The shadow bin of a surface of material row `material` (0: none, a solid caster) on an instance that mirrors
    /// or not: [`NONE`] for a surface that casts nothing (the module's notes), and past [`SHADOW_BINS_A_VIEW`].
    /// `serial` is the frame's ([`super::plan::Plan::build`]'s).
    pub fn bin_for(&mut self, c: &Materials<'_>, material: u32, mirrored: bool, serial: u32) -> u32 {
        let at = material as usize;
        let Some((own, two_sided, mirrored)) = casts_as(c, material, mirrored) else {
            return NONE;
        };
        self.serial = serial;
        let known = if own {
            match self.bin_of.get_mut(at * 2 + usize::from(mirrored)) {
                Some(known) => known,
                None => return NONE,
            }
        } else {
            &mut self.solid[usize::from(two_sided) * 2 + usize::from(mirrored)]
        };
        if known[0] == serial {
            return known[1];
        }
        if self.bins.len() >= SHADOW_BINS_A_VIEW as usize || self.bins.len() == self.bins.capacity() {
            self.surfaces_without_bin += 1;
            return NONE;
        }
        *known = [serial, self.bins.len() as u32];
        let bin = known[1];
        self.bins.push(Bin {
            material: if own { material } else { 0 },
            two_sided,
            mirrored,
        });
        bin
    }

    /// Notes the shadow bin to come of a surface of material row `material` on an instance that mirrors or not,
    /// whose drawable casts and is not drawn by its clusters yet (FX35; `plan.rs`' notes, "A bin to come"): the
    /// bin [`Self::bin_for`] will give it. Nothing for a surface that casts nothing.
    pub fn ahead_for(&mut self, c: &Materials<'_>, material: u32, mirrored: bool, serial: u32) {
        let Some((own, two_sided, mirrored)) = casts_as(c, material, mirrored) else {
            return;
        };
        self.serial = serial;
        let stamp = if own {
            match self.ahead_of.get_mut(material as usize * 2 + usize::from(mirrored)) {
                Some(stamp) => stamp,
                None => return,
            }
        } else {
            &mut self.ahead_solid[usize::from(two_sided) * 2 + usize::from(mirrored)]
        };
        if *stamp == serial {
            return;
        }
        *stamp = serial;
        self.ahead.push(Bin {
            material: if own { material } else { 0 },
            two_sided,
            mirrored,
        });
    }

    /// The shadow bins to come: those [`Self::ahead_for`] noted that are no bin of the frame (whose draw asks for
    /// its pipeline itself).
    pub fn ahead(&self) -> impl Iterator<Item = &Bin> + '_ {
        self.ahead.iter().filter(|bin| {
            let winding = usize::from(bin.mirrored);
            let known = if bin.material != 0 {
                self.bin_of.get(bin.material as usize * 2 + winding).copied()
            } else {
                Some(self.solid[usize::from(bin.two_sided) * 2 + winding])
            };
            known.is_none_or(|known| known[0] != self.serial)
        })
    }

    /// Finds the frame's shadow views from its pass rows and gives each its rooms and its places after the
    /// cameras': `cameras` cluster views with `camera_bins` bins over them all. Nothing while the frame has no
    /// shadow bin (no instance casts). A tier's LOD bias that changed lets every map the clusters drew into go.
    pub fn find(&mut self, frame: &FrameContext, cameras: usize, camera_bins: u32) {
        self.views.clear();
        self.items = 0;
        self.visible = 0;
        let error = texel_error(frame.settings.lod_bias as f32);
        if error != self.error {
            self.error = error;
            let drawn = self.drawn;
            self.again.add(&drawn);
            self.any_again = true;
        }
        let scene = &frame.scene;
        if self.bins.is_empty() || scene.rows(CascadeView::DESC.id) == 0 {
            return;
        }
        let (passes, cascades) = (scene.passes(), scene.cascade_views());
        let pass_rows = usize::from(frame.settings.pass_count).min(passes.capacity() as usize);
        let cascade_rows =
            u32::from(frame.settings.cascade_count).min(scene.rows(CascadeView::DESC.id));
        // SAFETY: read between the plan that published the tables and the frame's last pass; nothing writes them.
        let (kinds, flags, which, views, targets, layers, lights) = unsafe {
            (
                &passes.column(Pass::kind)[..pass_rows],
                &passes.column(Pass::flags)[..pass_rows],
                &passes.column(Pass::which)[..pass_rows],
                &passes.column(Pass::view)[..pass_rows],
                &passes.column(Pass::target_layer)[..pass_rows],
                cascades.column(CascadeView::layer),
                cascades.column(CascadeView::light),
            )
        };
        let bins = self.bins.len() as u32;
        let (mut cascaded, mut local) = (0, 0);
        let mut first_item = cameras as u32 * ITEMS_A_VIEW;
        let mut first_visible = cameras as u32 * ROOM_VISIBLE;
        for p in 0..pass_rows {
            let view = u32::from(views[p]);
            if flags[p] & pass_flags::CLUSTERS == 0 || view >= cascade_rows {
                continue;
            }
            let (map, light, count, most) = match local_map(kinds[p], targets[p]) {
                Some(map) => (map, lights[view as usize], &mut local, LOCAL_VIEWS_MOST),
                None if kinds[p] == pass_kind::CASCADE => {
                    (Map::Cascade(u16::from(layers[view as usize])), 0, &mut cascaded, CASCADE_VIEWS_MOST)
                }
                None => continue,
            };
            let row = Row { map, light, moving: which[p] == pass_which::MOVING };
            let place = row.place();
            if *count == most || place >= self.kept.len() {
                self.views_left_out += 1;
                continue;
            }
            *count += 1;
            self.takes(place, light);
            if !row.moving {
                self.drawn.set(place);
            }
            let mut slot = Slot {
                pass: p as u32,
                view,
                map,
                light,
                which: which[p],
                first_bin: camera_bins + self.views.len() as u32 * bins,
                room: Room::default(),
                first_item,
                first_visible,
            };
            slot.room = rooms(map, self.kept[place].needs[usize::from(row.moving)]);
            // what is left of the items, less the least room of every view there may still be
            let to_come = (SHADOW_VIEWS_MOST - 1 - self.views.len()) as u32 * 2 * ROOM_LEAST;
            let left = ITEMS_MOST - to_come - (first_item - cameras as u32 * ITEMS_A_VIEW);
            while slot.room.clusters + slot.room.visible > left {
                slot.room = Room {
                    clusters: (slot.room.clusters / 2).max(ROOM_LEAST),
                    visible: (slot.room.visible / 2).max(ROOM_LEAST),
                };
            }
            first_item += slot.room.clusters + slot.room.visible;
            first_visible += slot.room.visible;
            self.views.push(slot);
        }
        self.items = first_item - cameras as u32 * ITEMS_A_VIEW;
        self.visible = first_visible - cameras as u32 * ROOM_VISIBLE;
    }

    /// Place `place` is the map of light row `light` from now on: what was kept there of another light's is let go.
    fn takes(&mut self, place: usize, light: u32) {
        if self.kept[place].light == light {
            return;
        }
        self.kept[place] = Kept { light, ..Kept::default() };
        for places in [&mut self.drawn, &mut self.again, &mut self.waiting, &mut self.waiting_unheard] {
            places.clear(place);
        }
    }

    /// Where `row`'s map is kept: `None` for a map there is no place for, and for one whose place is another light's now.
    fn place_of(&self, row: Row) -> Option<usize> {
        let place = row.place();
        self.kept.get(place).is_some_and(|kept| kept.light == row.light).then_some(place)
    }

    /// The map at `place` is to be drawn again.
    fn draw_again(&mut self, place: usize) {
        self.again.set(place);
        self.any_again = true;
    }

    /// The maps that are to be drawn again since this was last asked, each once.
    pub fn take_again(&mut self, mut tell: impl FnMut(Again)) {
        if !core::mem::take(&mut self.any_again) {
            return;
        }
        for (at, word) in self.again.0.iter_mut().enumerate() {
            let mut word = core::mem::take(word);
            while word != 0 {
                let place = at * 32 + word.trailing_zeros() as usize;
                word &= word - 1;
                tell(Row::again(place, self.kept[place].light));
            }
        }
    }

    /// The maps this frame's still and whole rows drew hold no cluster, or not all: each is to be drawn again. (A moving
    /// row's is not: nothing kept counts on it.)
    pub fn let_go(&mut self) {
        for n in 0..self.views.len() {
            let row = self.views[n].row();
            if let Some(place) = self.place_of(row).filter(|_| !row.moving) {
                self.draw_again(place);
            }
        }
    }

    /// What row `row` needed, from its counters: the clusters its walk reached (those the cut
    /// tested and those its queue had no room for) and the clusters it drew (and had no room for). The room its
    /// next view has follows from it.
    pub fn learn(&mut self, row: Row, counters: &[u32; COUNTERS_WORDS]) {
        if let Some(place) = self.place_of(row) {
            self.kept[place].needs[usize::from(row.moving)] = Room {
                clusters: counters[COUNTER_TESTED_CLUSTERS]
                    .saturating_add(counters[COUNTER_DROPPED_CLUSTERS])
                    .max(1),
                visible: counters[COUNTER_VISIBLE_CLUSTERS]
                    .saturating_add(counters[COUNTER_DROPPED_VISIBLE])
                    .max(1),
            };
        }
    }

    /// Takes the counters row `row` was answered: the row drew with the rooms `had` while the
    /// store's version was `drawn_at`, and the store's is `now`. Learns the row's need ([`Self::learn`]) and
    /// says **whether its kept map must be drawn again** ([`Self::take_again`]), which is what keeps a kept map true:
    ///
    /// - *no room*: a queue of the row dropped clusters while it had less than a camera view's room. The need just
    ///   learnt gives the next view of the row enough, so the map is drawn again with it. A row that had the most
    ///   there is drops what a redraw would drop again: said on the error ring, not redrawn.
    /// - *pages still arriving* (R137): the row drew a cluster whose refining group it wanted and the pool had not
    ///   ([`COUNTER_WANTED`]; the cut marks the page wanted, so a thing seen only by its shadow refines). If the
    ///   store has changed since the row drew, a page may be in: the map is drawn again now. If not, the map
    ///   **waits**, and [`Self::store_at`] lets it go when the store next changes. A row that wanted nothing absent
    ///   ends the wait: the map is kept from then. A pool that never lets the page in changes nothing in the
    ///   store, and costs no redraw.
    ///
    /// A draw nothing is answered of is [`Self::unheard`]'s. An answer for a map whose place is another light's now says
    /// nothing. A moving row lets nothing go: it is drawn again every frame it has movers, and nothing kept counts on it.
    pub fn answer(&mut self, row: Row, had: Room, drawn_at: u32, now: u32, counters: &[u32; COUNTERS_WORDS]) {
        self.learn(row, counters);
        let Some(place) = self.place_of(row).filter(|_| !row.moving) else {
            return;
        };
        // the device answers
        self.kept[place].unheard = 0;
        let short = (counters[COUNTER_DROPPED_CLUSTERS] != 0 && had.clusters < ROOM_CLUSTERS)
            || (counters[COUNTER_DROPPED_VISIBLE] != 0 && had.visible < ROOM_VISIBLE);
        if short {
            self.draw_again(place);
        }
        if counters[COUNTER_WANTED] == 0 {
            // (a wait of a draw nobody heard is not this draw's to end: `unheard`)
            if !self.waiting_unheard.has(place) {
                self.waiting.clear(place);
            }
        } else if drawn_at != now {
            self.draw_again(place);
        } else {
            self.waiting.set(place);
        }
    }

    /// Row `row` drew while the store's version was `drawn_at`, the store's is `now`, and
    /// **nothing will say what it counted** (the review's K64): its counters were not asked of the device (two
    /// answers on their way already, or its ring full), or the answer was dropped, came after the device keeps
    /// one, or did not fit. A kept map is as true as its last *heard* draw, so it is drawn again
    /// ([`Self::take_again`]):
    ///
    /// - for each of the first [`UNHEARD_MOST`] such draws of it in a row: the next draw may be asked
    ///   and heard, which is all a device that answers late needs (it is asked in two frames of its latency);
    /// - past them the device is taken **not to answer**, which ends the chain: the draw is held to have wanted a
    ///   page (R137's rule, with nothing to say otherwise). The map is drawn again now if the store has changed
    ///   since it drew; else it **waits**, and [`Self::store_at`] lets it go when the store next changes: one
    ///   draw for each change of the store, and none for the silence. Its rows keep the rooms they had: nothing
    ///   says what they need. An answer for the map ([`Self::answer`]) starts the count again, but does not end
    ///   this wait: the draw it is of is another.
    ///
    /// Nothing for a moving row, as in [`Self::answer`]. Allocates nothing.
    pub fn unheard(&mut self, row: Row, drawn_at: u32, now: u32) {
        let Some(place) = self.place_of(row).filter(|_| !row.moving) else {
            return;
        };
        if self.kept[place].unheard < UNHEARD_MOST {
            self.kept[place].unheard += 1;
            self.draw_again(place);
        } else if drawn_at != now {
            self.draw_again(place);
        } else {
            self.waiting.set(place);
            self.waiting_unheard.set(place);
        }
    }

    /// The store's version is `version`, looked at once a frame after the frame's answers: the maps that waited
    /// for a page ([`Self::answer`]) are drawn again when it is not the version last looked at, and wait no longer.
    pub fn store_at(&mut self, version: u32) {
        if version == self.version_seen {
            return;
        }
        self.version_seen = version;
        self.waiting_unheard = Places::default();
        let waited = core::mem::take(&mut self.waiting);
        self.again.add(&waited);
        self.any_again = true;
    }

    /// The room `row` would have now.
    pub fn room_of(&self, row: Row) -> Room {
        let need = self.place_of(row).map_or(Room::default(), |place| self.kept[place].needs[usize::from(row.moving)]);
        rooms(row.map, need)
    }

    /// Shadow view `n`'s block (`VIEW_*`): the module's notes. `cameras`: the frame's cluster views, whose queues
    /// its own follow; `instances`: the frame's cluster instances.
    pub fn view(
        &self,
        frame: &FrameContext,
        n: usize,
        cameras: usize,
        instances: u32,
        out: &mut [u32; VIEW_WORDS],
    ) {
        *out = [0; VIEW_WORDS];
        let at = self.views[n];
        let v = at.view as usize;
        let table = frame.scene.cascade_views();
        // SAFETY: as `find`'s; `find` found the row inside the table this frame.
        let (planes, count, clip, size, split, map_size, light, near) = unsafe {
            (
                &table.column(CascadeView::planes)[v],
                table.column(CascadeView::plane_count)[v],
                &table.column(CascadeView::view_projection)[v],
                table.column(CascadeView::caster_size)[v],
                table.column(CascadeView::split)[v],
                table.column(CascadeView::map_size)[v],
                &table.column(CascadeView::light_pos)[v],
                table.column(CascadeView::min_z)[v],
            )
        };
        // R113: a row whose layer may be kept tests the box's six planes alone, a moving row the camera's shadowed
        // sides after them too (as many as a view's block holds: fewer planes keep more, never less)
        let most = if at.moving() { MAX_PLANES } else { 6 };
        let count = u32::from(count).min(most);
        for k in 0..(count as usize * 4) {
            out[VIEW_PLANES + k] = planes[k].to_bits();
        }
        out[VIEW_PLANE_COUNT] = count;
        for k in 0..16 {
            out[VIEW_CLIP + k] = clip[k].to_bits();
        }
        out[VIEW_PIXEL_SCALE] = texels_a_metre(clip, map_size).to_bits();
        out[VIEW_PIXEL_ERROR] = self.error.to_bits();
        if at.local() {
            for k in 0..3 {
                out[VIEW_EYE + k] = light[k].to_bits();
            }
            out[VIEW_NEAR] = near.to_bits();
            out[VIEW_CORNER] = corner_cosine(clip).to_bits();
            out[VIEW_FLAGS] = VIEW_LOCAL;
        } else {
            for k in 0..3 {
                out[VIEW_EYE + k] = size[k].to_bits();
            }
            out[VIEW_NEAR] = split[0].to_bits();
            // R113a: the layer's rule, `render_plan::shadows::layer_big_enough` in the same arithmetic (no rule for
            // a threshold that is not above 0)
            let threshold = size[3];
            let least = if threshold > 0.0 { threshold * split[0] } else { 0.0 };
            out[VIEW_MIN_SIZE] = least.to_bits();
            // the plain proxies' rule, by the same number: a map of no size or a degenerate matrix holds none back
            let texel = crate::casters::cascade_texel(clip, map_size);
            out[VIEW_TEXEL] = if texel.is_finite() { texel.to_bits() } else { 0 };
            out[VIEW_FLAGS] = VIEW_ORTHOGRAPHIC | VIEW_SIZE_FIXED;
        }
        out[VIEW_BIN_SET] = BIN_SET_SHADOW;
        // who casts is the casters stage's to say, by the casters pass's layers: the instance's bits carry it
        out[VIEW_LAYERS] = u32::MAX;
        out[VIEW_VISIBLE_FIRST] = at.first_visible;
        out[VIEW_VISIBLE_CAPACITY] = at.room.visible;
        out[VIEW_FIRST_BIN] = at.first_bin;
        out[VIEW_FIRST_QUEUE] = (cameras + n) as u32 * QUEUES_A_VIEW;
        out[VIEW_INDEX] = (VIEWS_MOST + n) as u32;
        out[VIEW_INSTANCES] = instances;
        out[VIEW_BINS] = self.bins.len() as u32;
        out[VIEW_PHASE] = PHASE_EARLY;
        out[VIEW_CASTERS] = match at.which {
            pass_which::STILL => CASTERS_STILL,
            pass_which::MOVING => CASTERS_MOVING,
            _ => CASTERS_ALL,
        };
    }

    /// Shadow view `n`'s queues, empty: the clusters' and the visible queue have its rooms, and the late phase's
    /// three have none (a shadow view has no late phase).
    pub fn queues(&self, n: usize, out: &mut [u32; QUEUE_WORDS * QUEUES_A_VIEW as usize]) {
        *out = [0; QUEUE_WORDS * QUEUES_A_VIEW as usize];
        let at = self.views[n];
        let rooms = [at.room.clusters, at.room.visible, 0, 0, 0];
        let mut first = at.first_item;
        for (q, room) in rooms.into_iter().enumerate() {
            out[q * QUEUE_WORDS + QUEUE_FIRST] = first;
            out[q * QUEUE_WORDS + QUEUE_CAPACITY] = room;
            first += room;
        }
    }
}

/// The texels a metre spans in a cascade whose orthographic view-projection is `m` (column-major) on a `map_size`
/// map: the inverse of the casters stage's `cascade_texel` (the map's width in metres is 2 over the length of the
/// matrix's x row). For a local light's perspective, whose x row is as long as one over the tangent of its half angle:
/// the texels a metre across the axis spans one metre from the light. 0 for a map of no size or a degenerate matrix: every error is then under the threshold, and the
/// coarsest clusters are drawn.
pub fn texels_a_metre(m: &[f32; 16], map_size: u16) -> f32 {
    let scale = libm::sqrtf(m[0] * m[0] + m[4] * m[4] + m[8] * m[8]);
    if map_size == 0 || !(scale > 0.0) {
        return 0.0;
    }
    scale * f32::from(map_size) * 0.5
}

/// The cosine of the angle from the axis of a local light's map to its corner, by its view-projection `m` (column-major):
/// the tangents of its two half angles are one over the lengths of its x and y rows. 1 for a degenerate matrix, whose
/// error is no texel at all ([`texels_a_metre`]).
fn corner_cosine(m: &[f32; 16]) -> f32 {
    let row = |r: usize| m[r] * m[r] + m[4 + r] * m[4 + r] + m[8 + r] * m[8 + r];
    let (x, y) = (row(0), row(1));
    if !(x > 0.0 && y > 0.0) {
        return 1.0;
    }
    1.0 / libm::sqrtf(1.0 + 1.0 / x + 1.0 / y)
}
