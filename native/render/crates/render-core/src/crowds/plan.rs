//! The crowds' frame, from the scene's rows (task D8c′): the views, the bins, the agents and their poses, in the
//! words the kernels read ([`super::layout`]); and the boxes the shadow plan is told of ([`CrowdFeed`]).
//!
//! - **A view** is a camera's geometry pass, or a shadow row that draws movers (a cascade, a spot map, a point face;
//!   every layer drawn whole or the movers' pass: an animated crowd never stands still, so no still list has it).
//!   LOD and the draw distance are measured from the first camera in every view, so a shadow is of the mesh drawn.
//! - **A bin** is an archetype and a LOD slot it has. A slot it has not draws the next nearer one, as Babylon's.
//! - **What is left out is counted**, by reason ([`LeftOut`]), and reported by `passes/kinds/crowd_shadow_cull.rs`.
//!
//! **`CrowdArchetype.meshes[slot]` is not a `MeshId`** (the column's name says so; the plan's report has it): the
//! geometry is the bake's, in one host buffer the core never reads, and the plan needs a part's corners and its
//! skeleton's joints to size the draws and the palettes. The host writes both there ([`MESH_CORNERS_MASK`],
//! [`MESH_JOINTS_SHIFT`]); 0 is still "no such slot".

use alloc::vec::Vec;

use render_abi::tables::{
    crowd_archetype_flags, frame_flags, material_surface, pass_kind, pass_which, surface_flags, FrameSettings,
};
use render_abi::{Capacities, CascadeView, CrowdAgent, CrowdArchetype, Material, Pass, View};
use render_plan::shadows::CasterFeed;

use super::layout::*;
use crate::casters::sources::CasterSource;
use crate::scene::handles::index_of;
use crate::scene::SceneOut;
use crate::FrameContext;

/// The archetype rows a frame has at most, row 0 (none) among them.
pub const ROWS_MOST: usize = 65;
/// The live archetypes of them.
pub const ARCHETYPES_MOST: usize = ROWS_MOST - 1;
/// The views (cameras and shadow rows) that draw crowds in a frame at most.
pub const VIEWS_MOST: usize = 48;
/// The bins over every view.
pub const BINS_MOST: usize = 1024;
/// The agents of a frame at most (the packed bin range of a view is this long at most, twice for the near tier).
pub const AGENTS_MOST: u32 = 65_536;
/// The draw list's words over every view: 16 MiB.
pub const LIST_MOST: u32 = 4 * 1024 * 1024;
/// The palettes' joints, two poses an agent: 96 MiB, and within a dispatch's 65,535 workgroups.
pub const JOINTS_MOST: u32 = 2 * 1024 * 1024;
/// The instances a bin's shadow draw has at most (an identity matrix each: 16 MiB).
pub const WORLDS_MOST: u32 = 262_144;

/// What a frame's crowds did not draw, by reason.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LeftOut {
    /// Agents of an archetype row past [`ROWS_MOST`], not live, or whose tier has no slot.
    pub agents: u32,
    /// Agents past [`AGENTS_MOST`] or whose palette did not fit [`JOINTS_MOST`].
    pub room: u32,
    /// Views past [`VIEWS_MOST`], [`BINS_MOST`] or [`LIST_MOST`].
    pub views: u32,
    /// Archetypes whose bake is not the frame's: a handle the host did not give, or another than the first's.
    pub bakes: u32,
    /// Slots whose material the core does not draw (blended, or not composed).
    pub materials: u32,
    /// Bins whose shadow would take more than [`WORLDS_MOST`] instances: they cast nothing.
    pub casters: u32,
}

/// An archetype's LOD slot, drawn once a view.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Bin {
    pub archetype: u32,
    pub slot: u32,
    pub material: u32,
    pub corners: u32,
    /// Instances an agent.
    pub chunks: u32,
    /// The agents that may draw in it, and those of them that cast.
    pub agents: u32,
    pub casters: u32,
}

impl Bin {
    /// Whether it draws in the shadow rows: some of its agents cast, and their instances fit [`WORLDS_MOST`].
    pub fn casts(&self) -> bool {
        self.casters != 0 && u64::from(self.casters) * u64::from(self.chunks) <= u64::from(WORLDS_MOST)
    }
}

/// A view that draws crowds: its view row (a camera's, or a cascade view's), its pass row, its first bin.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ViewSlot {
    pub view: u32,
    pub pass: u32,
    pub first_bin: u32,
}

/// The frame's crowds.
#[derive(Debug)]
pub struct Plan {
    /// The frame it was built for, plus 1; 0: none.
    built: u32,
    /// Cameras first, then the shadow rows.
    views: [ViewSlot; VIEWS_MOST],
    pub cameras: usize,
    pub view_count: usize,
    /// The bins every view has (a camera all of them, a shadow row those that cast).
    bins: [Bin; ARCHETYPES_MOST * CROWD_SLOTS as usize],
    bin_count: usize,
    /// By archetype row and wanted slot: the bin.
    bin_of: [[u32; CROWD_SLOTS as usize]; ROWS_MOST],
    pub agents: u32,
    /// Joints a palette has, and the agents that have one (counted as [`Self::write`] gives them out).
    pub stride: u32,
    pub skinned: u32,
    /// The draw list's words.
    pub list_words: u32,
    /// The bake's handle and its place among the frame's host buffers.
    pub bake: u32,
    pub left_out: LeftOut,
}

impl Default for Plan {
    fn default() -> Self {
        Plan {
            built: 0,
            views: [ViewSlot::default(); VIEWS_MOST],
            cameras: 0,
            view_count: 0,
            bins: [Bin::default(); ARCHETYPES_MOST * CROWD_SLOTS as usize],
            bin_count: 0,
            bin_of: [[CROWD_NONE; CROWD_SLOTS as usize]; ROWS_MOST],
            agents: 0,
            stride: 1,
            skinned: 0,
            list_words: 0,
            bake: 0,
            left_out: LeftOut::default(),
        }
    }
}

/// The frame's agents; 0 with no agent row, or no archetype row.
fn agent_rows(scene: &SceneOut, settings: &FrameSettings) -> usize {
    if scene.rows(CrowdArchetype::DESC.id) == 0 {
        return 0;
    }
    settings.crowd_agent_count.min(scene.rows(CrowdAgent::DESC.id)) as usize
}

/// The agents' columns.
#[derive(Clone, Copy)]
struct Agents<'a> {
    position: &'a [[f32; 3]],
    heading: &'a [f32],
    clips: &'a [u32],
    phases: &'a [u32],
    look: &'a [u32],
    archetype: &'a [u16],
    flags: &'a [u16],
}

impl<'a> Agents<'a> {
    /// The first `rows` rows of the frame's agent table ([`agent_rows`]).
    fn of(table: &'a CrowdAgent, rows: usize) -> Self {
        // SAFETY: read between the plan that published the tables and the frame's last pass; nothing writes them.
        unsafe {
            Agents {
                position: &table.column(CrowdAgent::position)[..rows],
                heading: &table.column(CrowdAgent::heading)[..rows],
                clips: &table.column(CrowdAgent::clips)[..rows],
                phases: &table.column(CrowdAgent::phases)[..rows],
                look: &table.column(CrowdAgent::look)[..rows],
                archetype: &table.column(CrowdAgent::archetype)[..rows],
                flags: &table.column(CrowdAgent::flags)[..rows],
            }
        }
    }

    fn tier(&self, i: usize) -> usize {
        (self.look[i] >> 16 & 0xff) as usize
    }
}

/// The archetypes' columns.
#[derive(Clone, Copy)]
struct Archetypes<'a> {
    flags: &'a [u16],
    meshes: &'a [[u32; 5]],
    material: &'a [u32],
    impostor: &'a [u32],
    lod1: &'a [f32],
    distance: &'a [f32],
    size: &'a [[f32; 2]],
    clips: &'a [u32],
}

impl<'a> Archetypes<'a> {
    fn of(table: &'a CrowdArchetype) -> Self {
        // SAFETY: as `Agents::of`'s.
        unsafe {
            Archetypes {
                flags: table.column(CrowdArchetype::flags),
                meshes: table.column(CrowdArchetype::meshes),
                material: table.column(CrowdArchetype::material),
                impostor: table.column(CrowdArchetype::impostor_material),
                lod1: table.column(CrowdArchetype::lod1),
                distance: table.column(CrowdArchetype::max_distance),
                size: table.column(CrowdArchetype::size),
                clips: table.column(CrowdArchetype::clips),
            }
        }
    }

    fn live(&self, row: usize) -> bool {
        row != 0
            && row < ROWS_MOST
            && self.flags.get(row).is_some_and(|&f| f & crowd_archetype_flags::LIVE != 0)
    }

    fn casts(&self, row: usize) -> bool {
        self.live(row) && self.flags[row] & crowd_archetype_flags::CASTS != 0
    }

    /// The nearest slot the archetype has at or before `slot`.
    fn slot(&self, row: usize, slot: usize) -> Option<usize> {
        (0..=slot).rev().find(|&s| {
            self.meshes[row][s] & MESH_CORNERS_MASK != 0
                && (s != CROWD_SLOT_CARD as usize || self.impostor[row] != 0)
        })
    }
}

/// The box an agent at `at` is culled and cast by: its size's, as wide as it is tall at least (a limb reaches past the
/// capsule).
fn agent_box(at: [f32; 3], size: [f32; 2]) -> [f32; 6] {
    let reach = size[0].max(size[1] * 0.5);
    [at[0] - reach, at[1], at[2] - reach, at[0] + reach, at[1] + size[1], at[2] + reach]
}

impl Plan {
    /// Whether the frame has agents and a pass to draw them in, without building.
    pub fn wanted(frame: &FrameContext) -> bool {
        frame.scene.rows(Pass::DESC.id) != 0
            && frame.scene.rows(View::DESC.id) != 0
            && agent_rows(&frame.scene, &frame.settings) != 0
    }

    /// Whether the frame draws crowds.
    pub fn draws(&self) -> bool {
        self.view_count != 0 && self.bin_count != 0
    }

    pub fn bins(&self) -> &[Bin] {
        &self.bins[..self.bin_count]
    }

    pub fn cameras(&self) -> &[ViewSlot] {
        &self.views[..self.cameras]
    }

    pub fn shadows(&self) -> &[ViewSlot] {
        &self.views[self.cameras..self.view_count]
    }

    /// The bins over every view.
    pub fn bins_total(&self) -> u32 {
        (self.view_count * self.bin_count) as u32
    }

    /// The most instances a shadow draw may have: the identity matrices the casters bind.
    pub fn worlds(&self) -> u32 {
        let casting = self.bins().iter().filter(|bin| bin.casts());
        casting.map(|bin| bin.casters * bin.chunks).max().unwrap_or(0)
    }

    /// Builds the frame's views and bins, once a frame. `given`: whether the host gave the buffer of a handle.
    pub fn build(&mut self, frame: &FrameContext, given: impl Fn(u32) -> bool) {
        let serial = frame.settings.frame.wrapping_add(1).max(1);
        if self.built == serial {
            return;
        }
        self.built = serial;
        (self.cameras, self.view_count, self.bin_count) = (0, 0, 0);
        (self.agents, self.stride, self.skinned, self.list_words, self.bake) = (0, 1, 0, 0, 0);
        self.left_out = LeftOut::default();
        self.bin_of = [[CROWD_NONE; CROWD_SLOTS as usize]; ROWS_MOST];
        let scene = &frame.scene;
        if !Self::wanted(frame) {
            return;
        }
        let (agent_table, archetype_table) = (scene.crowd_agents(), scene.crowd_archetypes());
        let agents = Agents::of(&agent_table, agent_rows(scene, &frame.settings));
        let c = Archetypes::of(&archetype_table);
        self.agents = (agents.flags.len() as u32).min(AGENTS_MOST);
        self.left_out.room = agents.flags.len() as u32 - self.agents;

        // the agents of each archetype and tier, and those that cast
        let mut tiers = [[[0u32; 2]; CROWD_SLOTS as usize]; ROWS_MOST];
        for i in 0..self.agents as usize {
            if u32::from(agents.flags[i]) & CROWD_HIDDEN != 0 {
                continue;
            }
            let (row, tier) = (usize::from(agents.archetype[i]), agents.tier(i));
            if row == 0 || row >= ROWS_MOST || !(1..CROWD_SLOTS as usize).contains(&tier) {
                self.left_out.agents += u32::from(tier != 0);
                continue;
            }
            tiers[row][tier][0] += 1;
            tiers[row][tier][1] += u32::from(agents.flags[i]) >> 1 & 1;
        }
        for (row, counts) in tiers.iter().enumerate() {
            if counts.iter().any(|count| count[0] != 0) {
                self.archetype_bins(frame, &c, row, counts, &given);
            }
        }
        if self.bin_count == 0 {
            return;
        }
        self.views_of(frame);
    }

    fn archetype_bins(
        &mut self,
        frame: &FrameContext,
        c: &Archetypes<'_>,
        row: usize,
        counts: &[[u32; 2]; CROWD_SLOTS as usize],
        given: &impl Fn(u32) -> bool,
    ) {
        let all: u32 = counts.iter().map(|count| count[0]).sum();
        if !c.live(row) {
            self.left_out.agents += all;
            return;
        }
        // one bake a frame: the first archetype's, as the host writes one for them all
        let bake = c.clips[row];
        if bake == 0 || !given(bake) || (self.bake != 0 && self.bake != bake) {
            self.left_out.bakes += 1;
            return;
        }
        self.bake = bake;
        let casts = c.casts(row);
        // the near tier is LOD0 or LOD1 by the distance, so both hold its agents
        for (slot, tier) in [(0, 1), (1, 1), (2, 2), (3, 3), (4, 4)] {
            let [agents, casters] = counts[tier];
            if agents == 0 {
                continue;
            }
            let Some(has) = c.slot(row, slot) else {
                self.left_out.agents += if slot == 1 { 0 } else { agents };
                continue;
            };
            let bin = match self.bins().iter().position(|b| b.archetype == row as u32 && b.slot == has as u32) {
                Some(bin) => bin,
                None => {
                    let word = c.meshes[row][has];
                    let material = index_of(if has == CROWD_SLOT_CARD as usize { c.impostor[row] } else { c.material[row] });
                    if !composed(frame, material) {
                        self.left_out.materials += 1;
                        continue;
                    }
                    let corners = word & MESH_CORNERS_MASK;
                    if has <= CROWD_SLOT_FAR as usize {
                        self.stride = self.stride.max(word >> MESH_JOINTS_SHIFT);
                    }
                    self.bins[self.bin_count] = Bin {
                        archetype: row as u32,
                        slot: has as u32,
                        material,
                        corners,
                        chunks: corners.div_ceil(CROWD_STEP),
                        ..Bin::default()
                    };
                    self.bin_count += 1;
                    self.bin_count - 1
                }
            };
            self.bin_of[row][slot] = bin as u32;
            // the near tier's agents once, where both its slots are one bin
            if slot != 1 || self.bin_of[row][0] != bin as u32 {
                self.bins[bin].agents += agents;
                self.bins[bin].casters += if casts { casters } else { 0 };
            }
        }
        for bin in self.bins[..self.bin_count].iter().filter(|bin| bin.archetype == row as u32) {
            if bin.casters != 0 && !bin.casts() {
                // its range of the list stays: the cull still fills it
                self.left_out.casters += 1;
            }
        }
    }

    fn views_of(&mut self, frame: &FrameContext) {
        let scene = &frame.scene;
        let passes = scene.passes();
        let rows = usize::from(frame.settings.pass_count).min(passes.capacity() as usize);
        // SAFETY: as `Agents::of`'s.
        let (kind, which, view) =
            unsafe { (passes.column(Pass::kind), passes.column(Pass::which), passes.column(Pass::view)) };
        let cascades = scene.rows(CascadeView::DESC.id).min(u32::from(frame.settings.cascade_count));
        for casters in [false, true] {
            let range: u32 = self.bins().iter().map(|b| if casters { b.casters } else { b.agents }).sum();
            for p in 0..rows {
                let at = u32::from(view[p]);
                let ours = if casters {
                    shadow_row(kind[p]) && which[p] != pass_which::STILL && at < cascades && range != 0
                } else {
                    kind[p] == pass_kind::GEOMETRY
                        && at < u32::from(frame.settings.view_count)
                        && !self.cameras().iter().any(|slot| slot.view == at)
                };
                if !ours {
                    continue;
                }
                let first_bin = self.bins_total();
                if self.view_count == VIEWS_MOST
                    || first_bin as usize + self.bin_count > BINS_MOST
                    || self.list_words + range > LIST_MOST
                {
                    self.left_out.views += 1;
                    continue;
                }
                self.views[self.view_count] = ViewSlot { view: at, pass: p as u32, first_bin };
                self.view_count += 1;
                self.list_words += range;
                if !casters {
                    self.cameras += 1;
                }
            }
        }
    }

    /// Writes the frame's records ([`CROWD_FRAME_WORDS`] on) into `out`, and what the agents show into `history`.
    pub fn write(&mut self, frame: &FrameContext, history: &mut History, out: &mut Vec<u32>) {
        out.clear();
        let scene = &frame.scene;
        if self.agents == 0 {
            return;
        }
        let (agent_table, archetype_table) = (scene.crowd_agents(), scene.crowd_archetypes());
        let agents = Agents::of(&agent_table, self.agents as usize);
        let c = Archetypes::of(&archetype_table);
        let shift = history.begin(&frame.settings);
        out.extend_from_slice(&[0; CROWD_FRAME_WORDS]);

        out[CROWD_FRAME_ARCHETYPES_AT] = out.len() as u32;
        for row in 0..ROWS_MOST {
            let mut words = [0u32; CROWD_ARCHETYPE_WORDS];
            words[..CROWD_SLOTS as usize].copy_from_slice(&self.bin_of[row]);
            if c.live(row) {
                words[CROWD_ARCHETYPE_RADIUS] = c.size[row][0].to_bits();
                words[CROWD_ARCHETYPE_HEIGHT] = c.size[row][1].to_bits();
                words[CROWD_ARCHETYPE_LOD1] = c.lod1[row].to_bits();
                words[CROWD_ARCHETYPE_DISTANCE] = c.distance[row].to_bits();
                words[CROWD_ARCHETYPE_FLAGS] = u32::from(c.flags[row]);
            }
            out.extend_from_slice(&words);
        }

        out[CROWD_FRAME_VIEWS_AT] = out.len() as u32;
        for slot in 0..self.view_count {
            out.extend(self.facing(frame, slot).map(f32::to_bits));
        }

        out[CROWD_FRAME_BINS_AT] = out.len() as u32;
        let mut first = 0;
        for slot in 0..self.view_count {
            for bin in self.bins() {
                let flags = geometry_flags(frame, bin.material);
                out.extend_from_slice(&[first, slot as u32, bin.archetype << 3 | bin.slot, bin.chunks, flags]);
                first += if slot < self.cameras { bin.agents } else { bin.casters };
            }
        }

        let agents_at = out.len();
        out[CROWD_FRAME_AGENTS_AT] = agents_at as u32;
        out[CROWD_FRAME_AGENTS] = self.agents;
        let palettes_most = JOINTS_MOST / (2 * self.stride);
        for i in 0..self.agents as usize {
            let row = usize::from(agents.archetype[i]);
            let mut flags = u32::from(agents.flags[i]);
            if row >= ROWS_MOST {
                flags |= CROWD_HIDDEN; // the kernels have no entry for it
            }
            let tier = agents.tier(i);
            let of = |slot: usize| {
                let bin = self.bin_of.get(row).map_or(CROWD_NONE, |bins| bins[slot]);
                self.bins[..self.bin_count].get(bin as usize)
            };
            let skins = match tier {
                0 => false,
                1 => of(0).is_some() || of(1).is_some(),
                2..=4 => of(tier).is_some_and(|bin| bin.slot <= CROWD_SLOT_FAR),
                _ => false,
            };
            let mut palette = CROWD_NONE;
            if skins && flags & CROWD_HIDDEN == 0 {
                if self.skinned < palettes_most {
                    palette = self.skinned;
                    self.skinned += 1;
                } else {
                    flags |= CROWD_HIDDEN;
                    self.left_out.room += 1;
                }
            }
            let new = Shown {
                position: agents.position[i],
                heading: agents.heading[i],
                clips: agents.clips[i],
                phases: agents.phases[i],
                blend: agents.look[i] & 0xff,
                hidden: flags & CROWD_HIDDEN != 0,
            };
            let turn = frame.settings.frame.wrapping_add(i as u32) % 2 == 0;
            let (now, before) = history.next(i, new, agents.flags[i], tier as u32 == CROWD_TIER_FAR && !turn, shift);
            let look = agents.look[i] & !0xff | now.blend;
            let (p, q) = (now.position, before.position);
            out.extend_from_slice(&[
                p[0].to_bits(), p[1].to_bits(), p[2].to_bits(), now.heading.to_bits(),
                q[0].to_bits(), q[1].to_bits(), q[2].to_bits(), before.heading.to_bits(),
                now.clips, now.phases, look, row as u32 | flags << 16,
                before.clips, before.phases, before.blend, palette,
            ]);
        }
        history.count = self.agents as usize;

        out[CROWD_FRAME_SKINNED_AT] = out.len() as u32;
        out[CROWD_FRAME_SKINNED] = self.skinned;
        out[CROWD_FRAME_STRIDE] = self.stride;
        for i in 0..self.agents {
            if out[agents_at + i as usize * CROWD_AGENT_WORDS + CROWD_AGENT_PALETTE] != CROWD_NONE {
                out.push(i);
            }
        }
    }

    /// The words [`Self::write`] writes at most.
    pub fn words_most(agents: u32) -> usize {
        CROWD_FRAME_WORDS
            + ROWS_MOST * CROWD_ARCHETYPE_WORDS
            + VIEWS_MOST * CROWD_FACING_WORDS
            + BINS_MOST * CROWD_BIN_WORDS
            + agents.min(AGENTS_MOST) as usize * (CROWD_AGENT_WORDS + 1)
    }

    /// What a card turns to in view `slot`: the camera's eye, a local light's place, the way back to the sun.
    fn facing(&self, frame: &FrameContext, slot: usize) -> [f32; 4] {
        let at = self.views[slot];
        if slot < self.cameras {
            let eye = eye_of(frame, at.view as usize);
            return [eye[0], eye[1], eye[2], 1.0];
        }
        let table = frame.scene.cascade_views();
        // SAFETY: as `Agents::of`'s; `views_of` found the rows inside the tables.
        let (dir, pos, kind) = unsafe {
            (
                table.column(CascadeView::light_dir)[at.view as usize],
                table.column(CascadeView::light_pos)[at.view as usize],
                frame.scene.passes().column(Pass::kind)[at.pass as usize],
            )
        };
        if kind == pass_kind::CASCADE {
            [-dir[0], -dir[1], -dir[2], 0.0]
        } else {
            [pos[0], pos[1], pos[2], 1.0]
        }
    }

    /// View `slot`'s block (`CROWD_VIEW_*`).
    pub fn view(&self, frame: &FrameContext, slot: usize, out: &mut [u32; CROWD_VIEW_WORDS]) {
        *out = [0; CROWD_VIEW_WORDS];
        let at = self.views[slot];
        let v = at.view as usize;
        let main = self.cameras().first().map_or(0, |camera| camera.view as usize);
        let eye = eye_of(frame, main);
        for k in 0..3 {
            out[CROWD_VIEW_EYE + k] = eye[k].to_bits();
        }
        out[CROWD_VIEW_FIRST_BIN] = at.first_bin;
        if slot < self.cameras {
            // SAFETY: as `Agents::of`'s.
            let planes = unsafe { frame.scene.views().column(View::planes)[v] };
            for k in 0..24 {
                out[CROWD_VIEW_PLANES + k] = planes[k].to_bits();
            }
            out[CROWD_VIEW_PLANE_COUNT] = 6;
            return;
        }
        let (table, passes) = (frame.scene.cascade_views(), frame.scene.passes());
        // SAFETY: as above.
        let (planes, count, size, split, layer, kind, which) = unsafe {
            (
                &table.column(CascadeView::planes)[v],
                table.column(CascadeView::plane_count)[v],
                table.column(CascadeView::caster_size)[v],
                table.column(CascadeView::split)[v],
                table.column(CascadeView::layer)[v],
                passes.column(Pass::kind)[at.pass as usize],
                passes.column(Pass::which)[at.pass as usize],
            )
        };
        // R113: the box's six planes, and the camera's sides after them in the movers' pass alone
        let most = if which == pass_which::MOVING { CROWD_PLANES } else { 6 };
        out[CROWD_VIEW_PLANE_COUNT] = u32::from(count).min(most);
        for k in 0..64 {
            out[CROWD_VIEW_PLANES + k] = planes[k].to_bits();
        }
        for k in 0..4 {
            out[CROWD_VIEW_SIZE + k] = size[k].to_bits();
        }
        out[CROWD_VIEW_NEAR] = split[0].to_bits();
        out[CROWD_VIEW_FLAGS] = CROWD_CASTERS;
        if kind == pass_kind::CASCADE && size[3] > 0.0 {
            // R113a: a cascade's layer by the layer's rule, a plain map by the eye's
            let cascaded = u32::from(layer) < render_plan::shadows::cascade_layers(&frame.settings);
            out[CROWD_VIEW_FLAGS] |= if cascaded { CROWD_RULE_LAYER } else { CROWD_RULE_EYE };
        }
    }
}

fn shadow_row(kind: u8) -> bool {
    matches!(kind, pass_kind::CASCADE | pass_kind::LOCAL_SPOT | pass_kind::LOCAL_POINT_FACE)
}

/// Whether the core draws material row `material` in the geometry pass (0: the default material).
fn composed(frame: &FrameContext, material: u32) -> bool {
    if material == 0 {
        return true;
    }
    let table = frame.scene.materials();
    // SAFETY: as `Agents::of`'s.
    let (surface, flags) = unsafe { (table.column(Material::surface), table.column(Material::surface_flags)) };
    let at = material as usize;
    surface.get(at).is_some_and(|&s| s == material_surface::OPAQUE || s == material_surface::CUTOUT)
        && flags[at] & surface_flags::CORE_COMPOSES != 0
}

/// The geometry flags the draws of material row `material` carry, as a mesh's (`passes/kinds/mesh.rs`): the row's, 0
/// for the default material.
fn geometry_flags(frame: &FrameContext, material: u32) -> u32 {
    if material == 0 {
        return 0;
    }
    // SAFETY: as `Agents::of`'s; a bin's material is a row `composed` found in the table.
    u32::from(unsafe { frame.scene.materials().column(Material::geometry_flags) }[material as usize])
}

/// Camera view `v`'s eye, origin-relative: the view matrix's translation back through its rotation.
fn eye_of(frame: &FrameContext, v: usize) -> [f32; 3] {
    // SAFETY: as `Agents::of`'s.
    let m = unsafe { frame.scene.views().column(View::view_matrix)[v] };
    [0, 1, 2].map(|k| -(m[k * 4] * m[12] + m[k * 4 + 1] * m[13] + m[k * 4 + 2] * m[14]))
}

/// What an agent showed in a frame.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Shown {
    position: [f32; 3],
    heading: f32,
    clips: u32,
    phases: u32,
    blend: u32,
    hidden: bool,
}

/// What the agents showed the frame before, by row: velocity's, and the far tier's every second frame.
#[derive(Debug, Default)]
pub struct History {
    rows: Vec<Shown>,
    count: usize,
    frame: u32,
    origin: [f64; 3],
}

impl History {
    pub fn reserve(&mut self, agents: u32) -> bool {
        let room = agents.min(AGENTS_MOST) as usize;
        if self.rows.try_reserve_exact(room.saturating_sub(self.rows.len())).is_err() {
            return false;
        }
        self.rows.resize(room.max(self.rows.len()), Shown::default());
        true
    }

    /// A frame starts: how far the origin moved since the last one written. Nothing is kept over a frame that was
    /// not written.
    fn begin(&mut self, settings: &FrameSettings) -> [f32; 3] {
        if self.count == 0 || self.frame.wrapping_add(1) != settings.frame {
            self.count = 0;
            self.origin = settings.render_origin;
        }
        self.frame = settings.frame;
        let shift = [0, 1, 2].map(|k| (settings.render_origin[k] - self.origin[k]) as f32);
        self.origin = settings.render_origin;
        shift
    }

    /// Agent `i`'s pose now and before, and keeps the first. `holds`: it shows its last pose again.
    fn next(&mut self, i: usize, mut now: Shown, flags: u16, holds: bool, shift: [f32; 3]) -> (Shown, Shown) {
        const NEW: u16 = render_abi::tables::crowd_agent_flags::NEW;
        let last = (i < self.count && flags & NEW == 0)
            .then(|| self.rows[i])
            .filter(|last| !last.hidden);
        let before = match last {
            Some(last) => {
                if holds {
                    (now.clips, now.phases, now.blend) = (last.clips, last.phases, last.blend);
                }
                last
            }
            // it reads still: where it is now, in last frame's space
            None => Shown { position: [0, 1, 2].map(|k| now.position[k] + shift[k]), ..now },
        };
        if let Some(row) = self.rows.get_mut(i) {
            *row = now;
        }
        (now, before)
    }
}

/// The boxes the crowds cast from, for the shadow plan (`casters/mod.rs` feeds it where the drawables' motion is
/// fed): an animated crowd is always a mover, so each frame its archetypes' boxes are told as movers and touched, and
/// the boxes of the frame before as touched, by which a map that keeps no still casters apart (a spot light's) is
/// drawn again once the crowd has left it.
///
/// **A box an archetype**: the union of its casting agents' boxes this frame ([`agent_box`]); one walk of the agent
/// rows, no allocation. An archetype row past [`ARCHETYPES_MOST`] is refused by [`Plan`] and is not told.
///
/// **After a gap** the last boxes are told only by the rule `casters/motion.rs` keeps its own by (the stage's frame
/// count, which stands still over a refused `frame_begin`): a frame the stage did not follow is one with the shadows
/// or the core frame off, and the shadow plan then keeps no map. They are moved with the render origin.
#[derive(Clone, Copy, Debug)]
pub struct CrowdFeed {
    boxes: [[f32; 6]; ROWS_MOST],
    /// Bit `row`: the row has a box.
    held: u128,
    /// The stage's frame count when the boxes were told, as `casters/motion.rs`' own.
    followed: u32,
    origin: [f64; 3],
}

impl Default for CrowdFeed {
    fn default() -> Self {
        CrowdFeed { boxes: [[0.0; 6]; ROWS_MOST], held: 0, followed: 0, origin: [0.0; 3] }
    }
}

/// The crowds are the caster feed's first source (`casters::sources`, CM3 seam S0i).
impl CasterSource for CrowdFeed {
    /// Two boxes an archetype on a list at most: where it is and where it was (`touched`).
    fn reserve(&self, capacities: &Capacities) -> usize {
        2 * capacities.crowd_archetypes as usize
    }

    /// The archetypes' boxes as the last [`CrowdFeed::feed`] found them: once it ran for a frame, that frame's casting
    /// agents' (before it runs, the frame's before: the boxes it then tells as touched). Allocates nothing.
    fn boxes(&self) -> impl Iterator<Item = &[f32; 6]> {
        self.boxes.iter().enumerate().filter(|(row, _)| self.held >> row & 1 != 0).map(|(_, b)| b)
    }

    /// Tells `feed` this frame's boxes and last frame's (`tick`: the caster stage's frame count). Nothing when there
    /// is neither.
    fn feed(&mut self, tick: u32, scene: SceneOut, settings: &FrameSettings, feed: &mut CasterFeed) {
        let core = settings.flags & frame_flags::CORE_FRAME != 0;
        let rows = if core { agent_rows(&scene, settings) } else { 0 };
        if self.held == 0 && rows == 0 {
            return;
        }
        if self.followed == tick.wrapping_sub(1) {
            let shift = [0, 1, 2].map(|k| (self.origin[k] - settings.render_origin[k]) as f32);
            for (row, mut b) in self.boxes.into_iter().enumerate() {
                if self.held >> row & 1 != 0 {
                    for k in 0..6 {
                        b[k] += shift[k % 3];
                    }
                    feed.touched(b);
                }
            }
        }
        (self.held, self.followed, self.origin) = (0, tick, settings.render_origin);
        if rows == 0 {
            return;
        }
        let (agent_table, archetype_table) = (scene.crowd_agents(), scene.crowd_archetypes());
        let agents = Agents::of(&agent_table, rows.min(AGENTS_MOST as usize));
        let c = Archetypes::of(&archetype_table);
        for i in 0..agents.flags.len() {
            let (flags, row) = (u32::from(agents.flags[i]), usize::from(agents.archetype[i]));
            if flags & (CROWD_HIDDEN | CROWD_AGENT_CASTS) != CROWD_AGENT_CASTS
                || !(1..CROWD_SLOTS as usize).contains(&agents.tier(i))
                || !c.casts(row)
            {
                continue;
            }
            let b = agent_box(agents.position[i], c.size[row]);
            let held = &mut self.boxes[row];
            if self.held >> row & 1 == 0 {
                self.held |= 1 << row;
                *held = b;
            } else {
                for k in 0..3 {
                    held[k] = held[k].min(b[k]);
                    held[k + 3] = held[k + 3].max(b[k + 3]);
                }
            }
        }
        for (row, b) in self.boxes.iter().enumerate() {
            if self.held >> row & 1 != 0 {
                feed.mover(*b);
                feed.local_mover(*b);
                feed.touched(*b);
            }
        }
    }
}
