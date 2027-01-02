//! Which decals each view shows, and their records (task D15a): the decal table's enabled rows in the World's order,
//! tested against each view the geometry pass draws, by its planes, its layers and the decal's distance fade. A pure
//! function of the frame's rows; the lists grow in [`Plan::reserve`] alone.

use alloc::vec::Vec;

use render_abi::tables::{decal_blend, decal_flags, material_surface, pass_kind, surface_flags};
use render_abi::{Decal, Material, Pass as PassRow, View};
use render_shader::frame::FIRST_SHADER_ID;
use render_shader::geometry::{MaterialValues, MATERIAL_BYTES};

use super::super::super::rect::{mip_bias, view_pixels};
use super::super::super::scene::{fill, own_targets, room, OwnTargets};
use super::super::ShaderWords;
use super::record::{self, DECAL_WORDS, VIEW_WORDS};
use crate::graph::GraphState;
use crate::scene::handles::index_of;
use crate::{Capacities, FrameContext};

/// The layers a decal's box is on (`decals.ts`' `DECAL_LAYERS`): every layer a World's camera may show, and none of the
/// four the engine keeps for its own.
const LAYERS: u32 = 0x0fff_ffff;

/// The words of a material's uniform (`DecalMaterial`): the geometry template's twenty, then which maps are bound.
pub const MATERIAL_WORDS: usize = MATERIAL_BYTES / 4 + 4;
/// The word that says whether the normal map is bound; the next, whether its green points down.
pub const MATERIAL_NORMAL_BOUND: usize = MATERIAL_BYTES / 4;
const MATERIAL_GREEN_DOWN: usize = MATERIAL_BYTES / 4 + 1;
/// Whether the base texture's alpha is left unread: an opaque material's covers its whole box.
const MATERIAL_ALPHA_UNREAD: usize = MATERIAL_BYTES / 4 + 2;

/// A decal a view shows: its record's place, and its fade there (the shader's `Shown`).
pub type Shown = [u32; 2];

/// Consecutive decals of a view with one material: one instanced draw.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Draw {
    /// The first of them in [`Plan::shown`], and how many.
    pub first: u32,
    pub count: u32,
    /// The material's place in [`Plan::materials`].
    pub material: u32,
}

/// A view the geometry pass draws this frame.
#[derive(Clone, Copy, Debug)]
pub struct Seen {
    /// Its target set: 0 the shared targets, `k` own set `k`.
    pub set: usize,
    /// Where it draws in the set's targets, in pixels from the top left: x, y, width, height.
    pub rect: [u32; 4],
    pub record: [u32; VIEW_WORDS],
    /// Its draws in [`Plan::draws`].
    pub first: u32,
    pub count: u32,
}

/// A material some decal of the frame draws with.
#[derive(Clone, Copy, Debug)]
pub struct Used {
    /// Its row of the material table.
    pub row: u32,
    /// Its shader and keywords: a registered shader's decals have a pipeline and a group of their own ([`super::graphs`]),
    /// which read none of the words and textures below; 0 is the built-in decal.
    pub shader: ShaderWords,
    pub words: [u32; MATERIAL_WORDS],
    /// Its base colour, normal and metal and roughness textures, and its samplers' bits.
    pub textures: [u32; 3],
    pub samplers: u32,
}

/// The frame's decals.
#[derive(Debug, Default)]
pub struct Plan {
    /// The views the geometry pass draws, in its order.
    pub views: Vec<Seen>,
    /// The records of the decals some view shows.
    pub records: Vec<[u32; DECAL_WORDS]>,
    pub shown: Vec<Shown>,
    pub draws: Vec<Draw>,
    pub materials: Vec<Used>,
    /// The enabled rows with something to show, lowest order first, a tie by row.
    sorted: Vec<u32>,
    /// By decal row: its place in `records` plus 1; 0 not looked at yet, [`NO_BOX`] a box with no inverse.
    record_of: Vec<u32>,
    /// By material row: its place in `materials` plus 1.
    material_of: Vec<u32>,
}

/// In `record_of`: the box has no inverse.
const NO_BOX: u32 = u32::MAX;

/// The decal and material columns the plan reads.
struct Columns<'a> {
    flags: &'a [u16],
    blend: &'a [u8],
    world: &'a [[f32; 16]],
    draw_distance: &'a [f32],
    fade_range: &'a [f32],
    order: &'a [f32],
    material: &'a [u32],
    color: &'a [[f32; 4]],
    uv: &'a [[f32; 4]],
    angle_fade: &'a [[f32; 2]],
    edge_fade: &'a [[f32; 3]],
    normal_blend: &'a [f32],
    shader: &'a [u32],
    surface_flags: &'a [u16],
}

/// Whether a decal row may show: enabled, and changing the surface (an additive decal adds light after the surface is
/// lit: ADR 0785 section 6.8, another pass's).
fn wanted(flags: u16, blend: u8) -> bool {
    const ON: u16 = decal_flags::LIVE | decal_flags::ENABLED;
    flags & ON == ON && blend != decal_blend::ADDITIVE
}

/// Whether any row of the frame may show, before any view is looked at.
pub fn any(frame: &FrameContext) -> bool {
    if frame.scene.rows(Decal::DESC.id) == 0 {
        return false;
    }
    let table = frame.scene.decals();
    // SAFETY: read between the plan that published the tables and the frame's last pass; nothing writes them.
    let (flags, blend) = unsafe { (table.column(Decal::flags), table.column(Decal::blend)) };
    flags.iter().zip(blend).any(|(&flags, &blend)| wanted(flags, blend))
}

/// What a decal reads of material row `row` (0: the default material; else one of the table's): its factors, its normal
/// map's strength and its UV transform, as `scene.rs` reads them of a surface's.
fn values(frame: &FrameContext, row: usize) -> MaterialValues {
    if row == 0 {
        return MaterialValues::default();
    }
    let table = frame.scene.materials();
    // SAFETY: as `any`'s.
    let radians = unsafe { table.column(Material::uv_rotation) }[row];
    let turn = f64::from(radians);
    // SAFETY: as `any`'s.
    unsafe {
        MaterialValues {
            base_colour: table.column(Material::base_color)[row],
            metal: table.column(Material::metallic)[row],
            roughness: table.column(Material::roughness)[row],
            normal_scale: table.column(Material::normal_scale)[row],
            uv_transform: table.column(Material::uv_transform)[row],
            uv_turn: MaterialValues::uv_turn_of(radians, libm::cos(turn) as f32, libm::sin(turn) as f32),
            ..MaterialValues::default()
        }
    }
}

impl Plan {
    /// Room for a frame of `capacities`: every decal in every view, each in a draw of its own.
    pub fn reserve(&mut self, capacities: &Capacities) -> bool {
        let decals = capacities.decals as usize;
        let views = capacities.views as usize;
        if decals == 0 {
            return true;
        }
        let materials = (capacities.materials as usize).max(1);
        room(&mut self.views, views)
            && room(&mut self.records, decals)
            && room(&mut self.shown, decals * views)
            && room(&mut self.draws, decals * views)
            && room(&mut self.materials, decals.min(materials))
            && room(&mut self.sorted, decals)
            && fill(&mut self.record_of, decals, 0)
            && fill(&mut self.material_of, materials, 0)
    }

    /// Whether a view of target set `set` shows a decal.
    pub fn shows_in(&self, set: usize) -> bool {
        self.views.iter().any(|view| view.set == set && view.count != 0)
    }

    /// The frame's decals over `graph`'s targets, whose own sets it answers. Allocates nothing.
    pub fn build(&mut self, frame: &FrameContext, graph: &GraphState) -> OwnTargets {
        self.views.clear();
        self.records.clear();
        self.shown.clear();
        self.draws.clear();
        self.materials.clear();
        self.sorted.clear();
        let (size, targets) = (graph.internal_size(), own_targets(frame, graph));
        if size.contains(&0) || !any(frame) || frame.scene.rows(PassRow::DESC.id) == 0 {
            return targets;
        }
        let (decals, materials) = (frame.scene.decals(), frame.scene.materials());
        // SAFETY: as `any`'s.
        let c = unsafe {
            Columns {
                flags: decals.column(Decal::flags),
                blend: decals.column(Decal::blend),
                world: decals.column(Decal::world),
                draw_distance: decals.column(Decal::draw_distance),
                fade_range: decals.column(Decal::fade_range),
                order: decals.column(Decal::order),
                material: decals.column(Decal::material),
                color: decals.column(Decal::color),
                uv: decals.column(Decal::uv),
                angle_fade: decals.column(Decal::angle_fade),
                edge_fade: decals.column(Decal::edge_fade),
                normal_blend: decals.column(Decal::normal_blend),
                shader: materials.column(Material::shader),
                surface_flags: materials.column(Material::surface_flags),
            }
        };
        self.sort(&c);
        self.record_of.fill(0);
        self.material_of.fill(0);

        let (passes, views) = (frame.scene.passes(), frame.scene.views());
        // SAFETY: as `any`'s.
        let (kinds, of, low, high) = unsafe {
            (
                passes.column(PassRow::kind),
                passes.column(PassRow::view),
                passes.column(PassRow::layer_mask_lo),
                passes.column(PassRow::layer_mask_hi),
            )
        };
        // SAFETY: as `any`'s.
        let (wants, rects, clip, matrix, projection, planes, scales) = unsafe {
            (
                views.column(View::geometry_targets),
                views.column(View::rect),
                views.column(View::view_projection),
                views.column(View::view_matrix),
                views.column(View::projection),
                views.column(View::planes),
                views.column(View::dr_scale),
            )
        };
        let view_rows = usize::from(frame.settings.view_count).min(rects.len());
        for p in 0..usize::from(frame.settings.pass_count).min(kinds.len()) {
            let v = usize::from(of[p]);
            if kinds[p] != pass_kind::GEOMETRY || v >= view_rows || wants[v] == 0 {
                continue;
            }
            let Some(rect) = view_pixels(rects[v], size) else {
                continue;
            };
            if self.views.len() == self.views.capacity() {
                break;
            }
            let set = targets.of(v as u32);
            let target = if set == 0 { size } else { targets.size(set) };
            let first = self.draws.len() as u32;
            if (u32::from(high[p]) << 16 | u32::from(low[p])) & LAYERS != 0 {
                self.look(&c, frame, &matrix[v], &planes[v]);
            }
            let bias = mip_bias(scales[v], frame.settings.texture_mip_bias);
            self.views.push(Seen {
                set,
                rect: if set == 0 { rect } else { [0, 0, target[0], target[1]] },
                record: record::view(&clip[v], &matrix[v], &projection[v], frame.settings.time as f32, target, bias),
                first,
                count: self.draws.len() as u32 - first,
            });
        }
        targets
    }

    /// The rows that may show, in the order they are drawn: a higher `order` over a lower, a later row over an earlier
    /// one of its order.
    fn sort(&mut self, c: &Columns<'_>) {
        for (row, (&flags, &blend)) in c.flags.iter().zip(c.blend).enumerate() {
            // a material no decal is drawn with (a built-in shader's but the first, one the host has not filled) shows
            // nothing
            let material = index_of(c.material[row]) as usize;
            let drawn = material == 0
                || (material < c.shader.len()
                    && (c.shader[material] == 0 || c.shader[material] >= FIRST_SHADER_ID)
                    && c.surface_flags[material] & surface_flags::CORE_COMPOSES != 0);
            if wanted(flags, blend)
                && c.color[row][3] > 0.0
                && drawn
                && row < self.record_of.len()
                && self.sorted.len() < self.sorted.capacity()
            {
                self.sorted.push(row as u32);
            }
        }
        let order = c.order;
        self.sorted.sort_unstable_by(|&a, &b| {
            order[a as usize].total_cmp(&order[b as usize]).then(a.cmp(&b))
        });
    }

    /// The decals the view of `matrix` and `planes` shows, after the views before it.
    fn look(&mut self, c: &Columns<'_>, frame: &FrameContext, matrix: &[f32; 16], planes: &[f32; 24]) {
        let camera = record::camera_world(matrix);
        let first_draw = self.draws.len();
        for at in 0..self.sorted.len() {
            let row = self.sorted[at] as usize;
            let world = &c.world[row];
            if record::outside(world, planes) {
                continue;
            }
            let away: [f32; 3] = core::array::from_fn(|axis| world[12 + axis] - camera[12 + axis]);
            let distance = libm::sqrtf(away.iter().map(|d| d * d).sum());
            let fade = record::distance_fade(distance, c.draw_distance[row], c.fade_range[row]);
            if fade <= 0.0 {
                continue;
            }
            let Some(record) = self.record(c, row) else {
                continue;
            };
            let material = self.material(frame, index_of(c.material[row]) as usize);
            if self.shown.len() == self.shown.capacity() || self.draws.len() == self.draws.capacity() {
                return;
            }
            let place = self.shown.len() as u32;
            self.shown.push([record, fade.to_bits()]);
            match self.draws[first_draw..].last_mut() {
                Some(draw) if draw.material == material => draw.count += 1,
                _ => self.draws.push(Draw { first: place, count: 1, material }),
            }
        }
    }

    /// The place of row `row`'s record, made the first time a view shows it.
    fn record(&mut self, c: &Columns<'_>, row: usize) -> Option<u32> {
        match self.record_of[row] {
            NO_BOX => return None,
            0 => {}
            place => return Some(place - 1),
        }
        let made = record::decal(&record::Row {
            flags: c.flags[row],
            blend: c.blend[row],
            world: &c.world[row],
            colour: c.color[row],
            uv: c.uv[row],
            angle_fade: c.angle_fade[row],
            edge_fade: c.edge_fade[row],
            normal_blend: c.normal_blend[row],
        });
        let Some(made) = made.filter(|_| self.records.len() < self.records.capacity()) else {
            self.record_of[row] = NO_BOX;
            return None;
        };
        self.records.push(made);
        self.record_of[row] = self.records.len() as u32;
        Some(self.records.len() as u32 - 1)
    }

    /// The place of material row `row` (0: the default material), taken the first time a decal draws with it.
    fn material(&mut self, frame: &FrameContext, row: usize) -> u32 {
        let known = self.material_of.get(row).copied().unwrap_or(0);
        if known != 0 {
            return known - 1;
        }
        let mut words = [0u32; MATERIAL_WORDS];
        let mut floats = [0.0f32; MATERIAL_BYTES / 4];
        values(frame, row).write(&mut floats);
        for (word, float) in words.iter_mut().zip(floats) {
            *word = float.to_bits();
        }
        let (mut textures, mut samplers, mut shader) = ([0; 3], 0, ShaderWords::default());
        if row != 0 {
            let table = frame.scene.materials();
            // SAFETY: as `any`'s; `sort` checked the row is one of the table's.
            unsafe {
                textures = [
                    table.column(Material::base_color_texture)[row],
                    table.column(Material::normal_texture)[row],
                    table.column(Material::metal_rough_texture)[row],
                ];
                samplers = u32::from(table.column(Material::sampler)[row]);
                // (the frame's features are plugins', whose code is the surfaces'; the model is the shader's own)
                shader = ShaderWords::of_material(
                    table.column(Material::shader)[row],
                    table.column(Material::keywords)[row],
                    [0; 2],
                    0,
                );
                if table.column(Material::surface)[row] == material_surface::OPAQUE {
                    words[MATERIAL_ALPHA_UNREAD] = 1.0f32.to_bits();
                }
                if table.column(Material::surface_flags)[row] & surface_flags::NORMAL_MAP_GREEN_DOWN != 0 {
                    words[MATERIAL_GREEN_DOWN] = 1.0f32.to_bits();
                }
            }
        }
        self.materials.push(Used { row: row as u32, shader, words, textures, samplers });
        let place = self.materials.len() as u32;
        if let Some(known) = self.material_of.get_mut(row) {
            *known = place;
        }
        place - 1
    }
}
