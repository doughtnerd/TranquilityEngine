//! The clusters' shadow views (task D8b4 of CM3; rulings R133 and R137): a view a cascade pass row flagged
//! `pass_flags::CLUSTERS`, culled by the kernels the cameras' views are culled by, as Babylon's `clusterShadows.ts`
//! does and as Unreal draws Nanite into its shadow views.
//!
//! - **A shadow view** is a pass row of kind `CASCADE` with the flag (the shadow plan sets it on every cascade row
//!   of a frame the clusters draw in, or on none: `render_plan::shadows`), [`SHADOW_VIEWS_MOST`] a frame. Its block
//!   ([`Shadows::view`]) is the cascade view row's: the row's planes (the box's six for a row whose layer may be
//!   kept, the camera's shadowed sides after them for a moving row, as `casters/cascades.rs` takes them: R113),
//!   orthographic, **an error of one shadow texel** (`VIEW_PIXEL_SCALE` the layer's texels a metre,
//!   [`TEXEL_ERROR`]), the layer's rule for small casters ([`VIEW_SIZE_FIXED`]: `threshold × near split`, R113a,
//!   the plain casters' `layer_big_enough` to the bit), no occlusion test, the shadow bin set, and which casters
//!   the row takes ([`VIEW_CASTERS`]: all, still or moving, by the casters stage's own word for each instance,
//!   `casters::CastersOut::cluster_caster`). Its place among the frame's views is [`VIEWS_MOST`] plus its place
//!   here, whatever the cameras: its counters, sizes, queues, items, bins and slots of the draw list follow the
//!   cameras' in the same buffers, so the kernels are the cameras' own, word for word.
//! - **A shadow bin** ([`Bin`]) is what a caster's draw differs by: every solid caster (opaque, or a cutout with
//!   nothing to test) of a winding and a sidedness shares one, and a material whose caster is tested (a cutout's
//!   texture) or coded (its shader's or a plugin's code) has its own, by winding: the rules a mesh's caster is
//!   drawn by (`passes/kinds/mesh.rs`, `caster_range`), so a surface casts through its clusters exactly when its
//!   mesh would. A surface that casts nothing has no bin. Every shadow view has the frame's shadow bins
//!   ([`SHADOW_BINS_A_VIEW`] at most, the surplus counted), after the cameras' bins.
//! - **Room** ([`Shadows::find`], R133's fourth need): a shadow view's queues are not a fixed share. Each has what
//!   its layer and kind of row needed when its counters were last read back, half as much again, in powers of two
//!   between [`ROOM_LEAST`] and a camera view's rooms; a row never counted starts at [`ROOM_FIRST_CLUSTERS`] and
//!   [`ROOM_FIRST_VISIBLE`]. A row whose room was short (its counters say how many it dropped) has enough from the
//!   next frame, and the kind lets its layer go so that it is drawn again with it (`clusters_early.rs`).
//!
//! **Cascades only.** A plain directional map and a local light's map or face carry no flag (the plan's rule), so
//! their lists keep the plain meshes of clustered drawables and no view is made for them here.
//!
//! Allocates in [`Shadows::reserve`] alone.

use alloc::vec::Vec;

use render_abi::tables::{material_flags, material_surface, pass_flags, pass_kind, pass_which};
use render_abi::{Capacities, CascadeView, Pass};

use super::layout::*;
use super::plan::{ITEMS_A_VIEW, ROOM_CLUSTERS, ROOM_VISIBLE};
use crate::FrameContext;

/// A shadow view's error threshold, in the layer's texels: a cluster whose error projects under one texel is
/// drawn, not refined (Babylon's `clusterShadows.ts`: "an error of one shadow texel").
pub const TEXEL_ERROR: f32 = 1.0;
/// The least room of a shadow view's queue, and the rooms of a row never counted: its clusters' queue and its
/// draw list.
pub const ROOM_LEAST: u32 = 1024;
pub const ROOM_FIRST_CLUSTERS: u32 = 16_384;
pub const ROOM_FIRST_VISIBLE: u32 = 8_192;
/// The cascade layers a frame has at most (4 cascaded lights of 4 cascades): a layer past it has no view.
pub const LAYERS_MOST: usize = 16;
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

/// A shadow view: its pass row, its cascade view row, the layer it draws and which casters (`pass_which`), and
/// where its records are in the frame's buffers.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Slot {
    pub pass: u32,
    pub view: u32,
    pub layer: u8,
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

    /// The row's place among the rooms kept between frames: its layer, and whether it is a moving row (a row of
    /// every caster and a still row of a layer are never in one frame, and need alike).
    pub fn key(&self) -> usize {
        usize::from(self.layer) * 2 + usize::from(self.moving())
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
    views: [Slot; SHADOW_VIEWS_MOST],
    count: usize,
    /// Flagged cascade rows past [`SHADOW_VIEWS_MOST`], or of a layer past [`LAYERS_MOST`]: no cluster casts there.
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
    /// By [`Slot::key`]: what the row needed when last counted; 0: never counted.
    needs: [Room; LAYERS_MOST * 2],
    /// Layers a still or whole row drew while it wanted a group the pool had not, and the store has not changed
    /// since (R137; [`Shadows::answer`]). And the store's version when last looked at ([`Shadows::store_at`]).
    waiting: u32,
    version_seen: u32,
    /// By layer: the draws of its still or whole row in a row nothing was heard of ([`Shadows::unheard`]). And
    /// the layers whose wait is of such a draw: no other draw's answer ends it.
    unheard: [u8; LAYERS_MOST],
    waiting_unheard: u32,
    /// The items and the draw list's slots the frame's shadow views have, over them all.
    items: u32,
    visible: u32,
}

impl Default for Shadows {
    fn default() -> Self {
        Shadows {
            views: [Slot::default(); SHADOW_VIEWS_MOST],
            count: 0,
            views_left_out: 0,
            surfaces_without_bin: 0,
            bins: Vec::new(),
            bin_of: Vec::new(),
            solid: [[0; 2]; 4],
            ahead: Vec::new(),
            ahead_of: Vec::new(),
            ahead_solid: [0; 4],
            serial: 0,
            needs: [Room::default(); LAYERS_MOST * 2],
            waiting: 0,
            version_seen: 0,
            unheard: [0; LAYERS_MOST],
            waiting_unheard: 0,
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
        {
            return false;
        }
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
        self.count = 0;
        self.views_left_out = 0;
        self.surfaces_without_bin = 0;
        self.bins.clear();
        self.ahead.clear();
        self.items = 0;
        self.visible = 0;
    }

    /// The frame's shadow views.
    pub fn views(&self) -> &[Slot] {
        &self.views[..self.count]
    }

    /// The frame's shadow bins: every shadow view's.
    pub fn bins(&self) -> &[Bin] {
        &self.bins
    }

    /// The bins of every shadow view of the frame.
    pub fn bins_total(&self) -> u32 {
        self.count as u32 * self.bins.len() as u32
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
    /// shadow bin (no instance casts).
    pub fn find(&mut self, frame: &FrameContext, cameras: usize, camera_bins: u32) {
        self.count = 0;
        self.items = 0;
        self.visible = 0;
        let scene = &frame.scene;
        if self.bins.is_empty() || scene.rows(CascadeView::DESC.id) == 0 {
            return;
        }
        let (passes, cascades) = (scene.passes(), scene.cascade_views());
        let pass_rows = usize::from(frame.settings.pass_count).min(passes.capacity() as usize);
        let cascade_rows =
            u32::from(frame.settings.cascade_count).min(scene.rows(CascadeView::DESC.id));
        // SAFETY: read between the plan that published the tables and the frame's last pass; nothing writes them.
        let (kinds, flags, which, views, layers) = unsafe {
            (
                &passes.column(Pass::kind)[..pass_rows],
                &passes.column(Pass::flags)[..pass_rows],
                &passes.column(Pass::which)[..pass_rows],
                &passes.column(Pass::view)[..pass_rows],
                cascades.column(CascadeView::layer),
            )
        };
        let bins = self.bins.len() as u32;
        let mut first_item = cameras as u32 * ITEMS_A_VIEW;
        let mut first_visible = cameras as u32 * ROOM_VISIBLE;
        for p in 0..pass_rows {
            if kinds[p] != pass_kind::CASCADE || flags[p] & pass_flags::CLUSTERS == 0 {
                continue;
            }
            let view = u32::from(views[p]);
            if view >= cascade_rows {
                continue;
            }
            let layer = layers[view as usize];
            if self.count == SHADOW_VIEWS_MOST || usize::from(layer) >= LAYERS_MOST {
                self.views_left_out += 1;
                continue;
            }
            let mut slot = Slot {
                pass: p as u32,
                view,
                layer,
                which: which[p],
                first_bin: camera_bins + self.count as u32 * bins,
                room: Room::default(),
                first_item,
                first_visible,
            };
            let need = self.needs[slot.key()];
            slot.room = Room {
                clusters: room_for(need.clusters, ROOM_FIRST_CLUSTERS, ROOM_CLUSTERS),
                visible: room_for(need.visible, ROOM_FIRST_VISIBLE, ROOM_VISIBLE),
            };
            first_item += slot.room.clusters + slot.room.visible;
            first_visible += slot.room.visible;
            self.views[self.count] = slot;
            self.count += 1;
        }
        self.items = first_item - cameras as u32 * ITEMS_A_VIEW;
        self.visible = first_visible - cameras as u32 * ROOM_VISIBLE;
    }

    /// What the row of [`Slot::key`] `key` needed, from its counters: the clusters its walk reached (those the cut
    /// tested and those its queue had no room for) and the clusters it drew (and had no room for). The room its
    /// next view has follows from it.
    pub fn learn(&mut self, key: usize, counters: &[u32; COUNTERS_WORDS]) {
        if let Some(need) = self.needs.get_mut(key) {
            *need = Room {
                clusters: counters[COUNTER_TESTED_CLUSTERS]
                    .saturating_add(counters[COUNTER_DROPPED_CLUSTERS])
                    .max(1),
                visible: counters[COUNTER_VISIBLE_CLUSTERS]
                    .saturating_add(counters[COUNTER_DROPPED_VISIBLE])
                    .max(1),
            };
        }
    }

    /// Takes the counters a row of [`Slot::key`] `key` was answered: the row drew with the rooms `had` while the
    /// store's version was `drawn_at`, and the store's is `now`. Learns the row's need ([`Self::learn`]) and
    /// returns **the layers a kept map must draw again** (bits by layer; `ShadowPlanner::forget_layers`), which is
    /// what keeps a kept layer true:
    ///
    /// - *no room*: a queue of the row dropped clusters while it had less than a camera view's room. The need just
    ///   learnt gives the next view of the row enough, so the layer is drawn again with it. A row that had the most
    ///   there is drops what a redraw would drop again: said on the error ring, not redrawn.
    /// - *pages still arriving* (R137): the row drew a cluster whose refining group it wanted and the pool had not
    ///   ([`COUNTER_WANTED`]; the cut marks the page wanted, so a thing seen only by its shadow refines). If the
    ///   store has changed since the row drew, a page may be in: the layer is drawn again now. If not, the layer
    ///   **waits**, and [`Self::store_at`] lets it go when the store next changes. A row that wanted nothing absent
    ///   ends the wait: the layer is kept from then. A pool that never lets the page in changes nothing in the
    ///   store, and costs no redraw.
    ///
    /// A draw nothing is answered of is [`Self::unheard`]'s.
    ///
    /// A moving row answers 0: it is drawn again every frame it has movers, and nothing kept counts on it.
    pub fn answer(
        &mut self,
        key: usize,
        had: Room,
        drawn_at: u32,
        now: u32,
        counters: &[u32; COUNTERS_WORDS],
    ) -> u32 {
        if key >= self.needs.len() {
            return 0;
        }
        self.learn(key, counters);
        if key & 1 != 0 {
            return 0;
        }
        let layer = 1u32 << (key / 2);
        // the device answers
        self.unheard[key / 2] = 0;
        let mut forget = 0;
        let short = (counters[COUNTER_DROPPED_CLUSTERS] != 0 && had.clusters < ROOM_CLUSTERS)
            || (counters[COUNTER_DROPPED_VISIBLE] != 0 && had.visible < ROOM_VISIBLE);
        if short {
            forget |= layer;
        }
        if counters[COUNTER_WANTED] == 0 {
            // (a wait of a draw nobody heard is not this draw's to end: `unheard`)
            self.waiting &= !layer | self.waiting_unheard;
        } else if drawn_at != now {
            forget |= layer;
        } else {
            self.waiting |= layer;
        }
        forget
    }

    /// A row of [`Slot::key`] `key` drew while the store's version was `drawn_at`, the store's is `now`, and
    /// **nothing will say what it counted** (the review's K64): its counters were not asked of the device (two
    /// answers on their way already, or its ring full), or the answer was dropped, came after the device keeps
    /// one, or did not fit. A kept layer is as true as its last *heard* draw, so the layers returned are drawn
    /// again, as [`Self::answer`]'s are:
    ///
    /// - the layer, for each of the first [`UNHEARD_MOST`] such draws of it in a row: the next draw may be asked
    ///   and heard, which is all a device that answers late needs (it is asked in two frames of its latency);
    /// - past them the device is taken **not to answer**, which ends the chain: the draw is held to have wanted a
    ///   page (R137's rule, with nothing to say otherwise). The layer is drawn again now if the store has changed
    ///   since it drew; else it **waits**, and [`Self::store_at`] lets it go when the store next changes: one
    ///   draw for each change of the store, and none for the silence. Its rows keep the rooms they had: nothing
    ///   says what they need. An answer for the layer ([`Self::answer`]) starts the count again, but does not end
    ///   this wait: the draw it is of is another.
    ///
    /// A moving row answers 0, as in [`Self::answer`]. Allocates nothing.
    pub fn unheard(&mut self, key: usize, drawn_at: u32, now: u32) -> u32 {
        if key >= self.needs.len() || key & 1 != 0 {
            return 0;
        }
        let layer = 1u32 << (key / 2);
        let count = &mut self.unheard[key / 2];
        if *count < UNHEARD_MOST {
            *count += 1;
            return layer;
        }
        if drawn_at != now {
            return layer;
        }
        self.waiting |= layer;
        self.waiting_unheard |= layer;
        0
    }

    /// The store's version is `version`, looked at once a frame after the frame's answers: the layers that waited
    /// for a page ([`Self::answer`]) when it is not the version last looked at, which wait no longer.
    pub fn store_at(&mut self, version: u32) -> u32 {
        let changed = version != self.version_seen;
        self.version_seen = version;
        if changed {
            self.waiting_unheard = 0;
            core::mem::take(&mut self.waiting)
        } else {
            0
        }
    }

    /// The room the row of `key` would have now.
    pub fn room_of(&self, key: usize) -> Room {
        let need = self.needs.get(key).copied().unwrap_or_default();
        Room {
            clusters: room_for(need.clusters, ROOM_FIRST_CLUSTERS, ROOM_CLUSTERS),
            visible: room_for(need.visible, ROOM_FIRST_VISIBLE, ROOM_VISIBLE),
        }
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
        let (planes, count, clip, size, split, map_size) = unsafe {
            (
                &table.column(CascadeView::planes)[v],
                table.column(CascadeView::plane_count)[v],
                &table.column(CascadeView::view_projection)[v],
                table.column(CascadeView::caster_size)[v],
                table.column(CascadeView::split)[v],
                table.column(CascadeView::map_size)[v],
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
        for k in 0..3 {
            out[VIEW_EYE + k] = size[k].to_bits();
        }
        out[VIEW_PIXEL_SCALE] = texels_a_metre(clip, map_size).to_bits();
        out[VIEW_PIXEL_ERROR] = TEXEL_ERROR.to_bits();
        out[VIEW_NEAR] = split[0].to_bits();
        // R113a: the layer's rule, `render_plan::shadows::layer_big_enough` in the same arithmetic (no rule for
        // a threshold that is not above 0)
        let threshold = size[3];
        let least = if threshold > 0.0 { threshold * split[0] } else { 0.0 };
        out[VIEW_MIN_SIZE] = least.to_bits();
        out[VIEW_FLAGS] = VIEW_ORTHOGRAPHIC | VIEW_SIZE_FIXED;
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
/// matrix's x row). 0 for a map of no size or a degenerate matrix: every error is then under the threshold, and the
/// coarsest clusters are drawn.
pub fn texels_a_metre(m: &[f32; 16], map_size: u16) -> f32 {
    let scale = libm::sqrtf(m[0] * m[0] + m[4] * m[4] + m[8] * m[8]);
    if map_size == 0 || !(scale > 0.0) {
        return 0.0;
    }
    scale * f32::from(map_size) * 0.5
}
