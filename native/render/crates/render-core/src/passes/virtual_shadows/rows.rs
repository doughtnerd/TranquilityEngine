//! The words the kernels read besides the maps: a slot of parameters for the frame and one a view
//! (`kernels::vsm::layout::params`; `render/vsm/shadows.ts`' `writeCommon` and `markView`), and the rows of the views'
//! lights and of the frame's (`layout::light`; its `writeLights` and `writeForward`).
//!
//! **Rows run from the top here.** The core's targets hold a picture's first row at the top; Babylon's hold it at the
//! bottom (ADR 0810), and the kernels count their rows as the picture lies. So a view's y ray is the other way up
//! ([`ViewWords::write`]), and so are its lights' rectangles ([`texels`]).

use render_abi::VirtualShadows;

use super::locals::{LocalMap, Slot, ViewSlots, SLOTS};
use super::maps::{MapTable, Maps, SUN_LEVELS_MOST};
use super::page_math::{EVICT_FRAMES, LOCAL_ENTRIES};
use crate::kernels::vsm::layout::{light, params, NONE, TILE};
use crate::kernels::vsm::TIERS;
use crate::kernels::Tier;
use crate::passes::kinds::decals::camera_world;
use crate::passes::kinds::screen_pass::Lens;

/// The views a frame marks for, and the slots of parameters: the frame's, then a view's each.
pub const VIEWS: usize = 4;
pub const PARAM_SLOTS: usize = 1 + VIEWS;
/// The words of a slot, and of a light's row.
pub const SLOT: usize = params::WORDS as usize;
pub const LIGHT: usize = light::WORDS as usize;
/// The rows after the views': a light each of the frame's maps, for a lookup that belongs to no view.
pub const FORWARD_FIRST: usize = VIEWS * SLOTS;
const FORWARD: usize = 16;
pub const LIGHT_ROWS: usize = FORWARD_FIRST + FORWARD;
/// The tiles of 8 x 8 pixels a view has a mask of lights for: an 8K view's (7,680 x 4,320 is 518,400). The TypeScript has
/// 65,536 for all of a view, half of a 4K one's, whose lower half marked nothing (R107).
pub const TILES_MOST: u32 = 1 << 19;

/// A tier's settings, of the record and of the buffers the kernels were generated for.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Settings {
    /// Its place in the generated tiers.
    pub tier: usize,
    pub record: VirtualShadows,
}

impl Settings {
    /// `record`'s, when the kernels were generated for such a tier: its pools' sizes are baked into what their lists
    /// hold and how long the buffers are, so numbers of any other tier draw nothing.
    pub fn of(record: &VirtualShadows) -> Option<Settings> {
        let is = |tier: &Tier| {
            let pool = |name: &str| tier.texture(name).and_then(|made| made.size);
            let holds = |name: &str, bytes: u64| tier.buffer(name).is_some_and(|made| made.base == bytes);
            pool("vsm.static_pool") == Some([record.static_pool_width, record.static_pool_height].map(u32::from))
                && pool("vsm.composite_pool") == Some([record.composite_pool_width, record.composite_pool_height].map(u32::from))
                && holds("vsm.physical", u64::from(record.static_pages) * 8)
                && holds("vsm.pairs", u64::from(record.pairs) * 16)
        };
        let levels = usize::from(record.last_level.checked_sub(record.first_level)?) + 1;
        let tier = TIERS.iter().position(is)?;
        (levels == SUN_LEVELS_MOST && record.mark_stride != 0).then_some(Settings { tier, record: *record })
    }
}

/// What a frame's casters are to the maps (`casters.rs`).
#[derive(Clone, Copy, Debug)]
pub struct Casters {
    /// The rows of `vsm.casters` in use, of `vsm.mover_ids` and of `vsm.bins`.
    pub rows: u32,
    pub movers: u32,
    pub bins: u32,
    /// The boxes of `vsm.dirty`: each drops the pages it lies over (`dirty_kind::STILL`), or has them composed again
    /// (`dirty_kind::MOVER`).
    pub dirty: u32,
    /// More moved than the boxes had room for: every page is drawn again.
    pub overflowed: bool,
    /// The box they all stand in, least x, y, z then most, relative to the render origin; least over most: not known.
    pub bounds: [f32; 6],
}

impl Default for Casters {
    fn default() -> Self {
        let bounds = [1.0, 1.0, 1.0, -1.0, -1.0, -1.0];
        Casters { rows: 0, movers: 0, bins: 0, dirty: 0, overflowed: false, bounds }
    }
}

impl Casters {
    /// Takes `bounds` into the box they all stand in.
    pub fn join(&mut self, bounds: &[f32; 6]) {
        let none = self.bounds[0] > self.bounds[3];
        for axis in 0..3 {
            let (least, most) = (&bounds[axis], &bounds[axis + 3]);
            self.bounds[axis] = if none { *least } else { self.bounds[axis].min(*least) };
            self.bounds[axis + 3] = if none { *most } else { self.bounds[axis + 3].max(*most) };
        }
    }
}

/// What every slot says alike.
#[derive(Clone, Copy, Debug)]
pub struct Common<'a> {
    pub settings: &'a Settings,
    pub maps: &'a MapTable,
    pub casters: &'a Casters,
    /// The count of the frames the maps have lived, which the pages' ages are measured in.
    pub frame: u32,
    /// The pool's pressure.
    pub bias: f32,
    /// The pages the frame may draw at most.
    pub pages: u32,
}

impl Common<'_> {
    /// Writes a slot's; `view`: the view it is of, `None` for the frame's.
    pub fn write(&self, out: &mut [u32], view: Option<usize>) {
        let (record, maps) = (&self.settings.record, self.maps);
        let sun = maps.coarse().is_some();
        let entries = TIERS[self.settings.tier].buffer("vsm.page_table").map_or(0, |table| table.base / 8);
        out.fill(0);
        for (word, value) in [
            (params::SUN_BIAS, (record.lod_bias + self.bias).to_bits()),
            (params::LOCAL_BIAS, (record.local_lod_bias + self.bias).to_bits()),
            (params::PRESSURE_BIAS, self.bias.to_bits()),
            (params::FRAME, self.frame),
            (params::STRIDE, u32::from(record.mark_stride)),
            (params::VIEW, view.map_or(NONE, |view| view as u32)),
            (params::SUN_MAP, if sun { 0 } else { NONE }),
            (params::SUN_LEVELS, if sun { maps.sun_levels() as u32 } else { 0 }),
            (params::COARSE_LEVEL, maps.coarse().unwrap_or(NONE)),
            (params::MAPS, maps.rows() as u32),
            (params::ENTRIES, entries as u32),
            (params::PAGES_PER_FRAME, self.pages),
            (params::STATIC_PAGES, u32::from(record.static_pages)),
            (params::COMPOSITE_PAGES, u32::from(record.composite_pages)),
            (params::EVICT_FRAMES, EVICT_FRAMES),
            (params::CASTERS, self.casters.rows),
            (params::MOVERS, self.casters.movers),
            (params::DIRTY, self.casters.dirty),
            (params::BINS, self.casters.bins),
            (params::PAIR_CAPACITY, record.pairs),
            (params::ROW_ENTRIES, LOCAL_ENTRIES),
        ] {
            out[word as usize] = value;
        }
    }
}

/// A view's fog froxels, whose columns ask for the sun's pages the fog reads.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Froxels {
    /// Columns, rows and slices.
    pub size: [u32; 3],
    /// Where the slices begin and end, metres from the camera.
    pub ends: [f32; 2],
    /// The slices from one depth to twice it.
    pub doubling: f32,
}

/// What a view's slot says beside [`Common`].
#[derive(Clone, Copy, Debug)]
pub struct ViewWords<'a> {
    pub lens: &'a Lens,
    /// Its rectangle of its targets, pixels from the top left, and the targets' size.
    pub rect: [u32; 4],
    pub targets: [u32; 2],
    /// The height it would draw at without dynamic resolution: a page is as fine as the finest it draws at.
    pub height: f32,
    /// Its lights' slots in use, and its place among the views.
    pub lights: usize,
    pub place: usize,
    pub froxels: Option<Froxels>,
}

/// The tiles a view of `size` pixels has masks for, each way.
pub fn tiles(size: [u32; 2]) -> [u32; 2] {
    let [across, down] = size.map(|side| side.div_ceil(TILE));
    [across, down.min(TILES_MOST / across.max(1))]
}

impl ViewWords<'_> {
    pub fn write(&self, out: &mut [u32]) {
        let mut floats = |at: u32, values: &[f32]| {
            for (word, value) in out[at as usize..].iter_mut().zip(values) {
                *word = value.to_bits();
            }
        };
        let p = &self.lens.projection;
        let world = camera_world(&self.lens.view);
        floats(params::TO_WORLD, &world);
        // ndc = (x p[scale] + z p[slant] + p[offset]) / (z p[11] + p[15]), solved for x; y with its rows from the top
        let ray = |scale: usize, slant: usize, offset: usize, way: f32| {
            let s = p[scale];
            [-p[slant] / s, way * p[11] / s, -p[offset] / s, way * p[15] / s]
        };
        floats(params::RAY_X, &ray(0, 8, 12, 1.0));
        floats(params::RAY_Y, &ray(5, 9, 13, -1.0));
        floats(params::EYE, &[world[12], world[13], world[14], 1.0]);
        // a pixel's width: at a metre for a camera with a perspective, at any depth for one without
        let pixel = 2.0 / (p[5].abs() * self.height.max(1.0));
        let footprint = if self.lens.is_orthographic() { [0.0, pixel] } else { [pixel, 0.0] };
        floats(params::FOOTPRINT, &footprint);
        floats(params::FAR, &[self.lens.far]);
        // no caster is too small for the pages: they are every view's
        floats(params::MIN_SIZE, &[0.0]);
        // (a kernel divides by it; without froxels none runs that does)
        floats(params::FROXEL_DISTRIBUTION, &[self.froxels.map_or(1.0, |froxels| froxels.doubling)]);
        if let Some(froxels) = &self.froxels {
            floats(params::FROXEL_START, &froxels.ends);
            for (word, value) in (params::FROXEL_COLUMNS..).zip(froxels.size) {
                out[word as usize] = value;
            }
        }
        out[params::VIEWPORT as usize..][..4].copy_from_slice(&self.rect);
        let [across, down] = tiles([self.rect[2], self.rect[3]]);
        for (word, value) in [
            (params::DEPTH_WIDTH, self.targets[0]),
            (params::DEPTH_HEIGHT, self.targets[1]),
            (params::TILES_X, across),
            (params::TILES_Y, down),
            (params::LIGHTS, self.lights as u32),
            (params::FIRST_LIGHT, (self.place * SLOTS) as u32),
        ] {
            out[word as usize] = value;
        }
    }
}

/// Where a slot's light is in its view's targets: least x, y and most x, y (outside), in whole pixels from the top left
/// of the targets; nothing at all for one whose samples ask for its pages.
pub fn texels(slot: &Slot, rect: [u32; 4]) -> [f32; 4] {
    if slot.sampled {
        return [0.0; 4];
    }
    let [x, y, width, height] = rect.map(f64::from);
    let across = |ndc: f32| (f64::from(ndc) * 0.5 + 0.5) * width;
    let down = |ndc: f32| (0.5 - f64::from(ndc) * 0.5) * height;
    let [x0, y0, x1, y1, ..] = slot.seen;
    [
        x + libm::floor(across(x0)).max(0.0),
        y + libm::floor(down(y1)).max(0.0),
        x + libm::ceil(across(x1)).min(width),
        y + libm::ceil(down(y0)).min(height),
    ]
    .map(|side| side as f32)
}

/// A light's row: where its maps are; none for a light without.
fn light_row(out: &mut [u32], maps: Option<&Maps>, normal_bias: f32) {
    out.fill(0);
    let Some(maps) = maps else {
        out[light::FIRST_MAP as usize] = NONE;
        return;
    };
    for (word, value) in out[light::POSITION as usize..].iter_mut().zip(maps.sphere) {
        *word = value.to_bits();
    }
    out[light::NORMAL_BIAS as usize] = normal_bias.to_bits();
    out[light::FIRST_MAP as usize] = maps.first;
    out[light::KIND as usize] = maps.kind;
}

/// Writes a view's sixteen rows: a slot each, seen in `rect` of its targets.
pub fn view_lights(out: &mut [u32], slots: &ViewSlots, table: &MapTable, rect: [u32; 4]) {
    for (row, slot) in out.chunks_exact_mut(LIGHT).zip(slots.slots()) {
        let Some((slot, maps)) = slot.as_ref().and_then(|slot| Some((slot, table.of(slot.light)?))) else {
            light_row(row, None, 0.0);
            continue;
        };
        light_row(row, Some(&maps), slot.normal_bias);
        for (word, value) in row[light::RECT as usize..].iter_mut().zip(texels(slot, rect)) {
            *word = value.to_bits();
        }
        row[light::DEPTH_MIN as usize] = slot.seen[4].to_bits();
        row[light::DEPTH_MAX as usize] = slot.seen[5].to_bits();
        row[light::SOFTNESS as usize] = slot.softness.to_bits();
    }
}

/// Writes the rows of the frame's lights, in the order they were given their maps.
pub fn forward_lights<'a>(out: &mut [u32], mut lights: impl Iterator<Item = &'a LocalMap>, table: &MapTable) {
    for row in out.chunks_exact_mut(LIGHT) {
        let light = lights.next();
        let maps = light.and_then(|light| table.of(light.id));
        light_row(row, maps.as_ref(), light.map_or(0.0, |light| light.normal_bias));
    }
}
