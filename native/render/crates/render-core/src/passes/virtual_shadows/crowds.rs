//! The crowds among the casters (CM4, task D8b3a).
//!
//! **A row an agent**, always a mover (an animated crowd never stands still). The rows follow the terrains', and stay an
//! agent's place in the frame's list, so the movers' list is the same from frame to frame. What a row holds is written
//! on the GPU ([`PLACE`], before the pages' other work), from the records the crowds' own passes read: which slot of
//! its archetype an agent shows is by its distance from the first camera, and a shadow is of what is shown.
//!
//! **A pair is a whole agent.** A cascade draws an agent in instances of `CROWD_STEP` corners, for its draw finds its
//! bin by the first vertex; a page's draw is told agent and bin by the row (`kinds/crowd_pull.wgsl`, PAGED), so it is
//! one instance of all the part's corners. A card turns to the light of the page's map.
//!
//! **The pages composed again** are those under the agents, joined by the cells of a grid over the crowd
//! ([`CELLS`]² boxes at most): an agent list has more agents than there are boxes to say.
//!
//! **Full.** Agents past the rows the casters and the terrains leave cast nothing; they are counted with the casters
//! that have no room.

use alloc::vec::Vec;

use render_abi::tables::{
    caster_key, crowd_archetype_flags, material_flags, material_surface, mesh_vertex_layout, surface_flags,
};
use render_abi::{Capacities, CrowdAgent, CrowdArchetype};

use super::casters::{Bins, CASTER_ROWS};
use super::raster::HASHED;
use crate::crowds::layout::*;
use crate::crowds::plan::{Bin as CrowdBin, Plan, AGENTS_MOST, ROWS_MOST};
use crate::graph::spec::{Bind, Binding, Dispatch, PassSpec, Source, Step};
use crate::kernels::vsm::layout::caster_flags as row_flags;
use crate::passes::kinds::tables::CasterTables;
use crate::passes::kinds::{key, Buffer, BufferSlot, Buffers, DrawRecord, ShaderWords, CASTER_COLOUR, CASTER_TURN};
use crate::passes::scene::room;
use crate::pipeline::keys::Pass;
use crate::FrameContext;

// The crowds' own buffers (`passes/kinds/crowd_shadow_cull.rs`).
pub const RECORDS: &str = "crowds.frame";
const BAKE: &str = "crowds.bake";
const PALETTES: &str = "crowds.palettes";
const CORNERS: &str = "crowds.corners";

/// What [`PLACE`] is told: `crowds.wgsl`'s words.
pub const PARAMS: &str = "vsm.crowd";
const BASE: usize = 3;
const AGENTS: usize = 4;
const BINS: usize = 8;
const PARAM_WORDS: usize = BINS + 2 * crate::crowds::plan::ARCHETYPES_MOST * CROWD_SLOTS as usize;
pub const PARAMS_BYTES: u64 = PARAM_WORDS as u64 * 4;

/// The grid's cells a side.
const CELLS: usize = 32;

pub const PLACE_KEY: u32 = 44;
/// After the generated kernels' records.
pub const PLACE_TEXT: &str = concat!(
    include_str!("../../../../../shaders/kinds/crowd_records.wgsl"),
    include_str!("../../../../../shaders/virtual_shadows/crowds.wgsl"),
);

/// A thread an agent: a repetition's count 1.
pub const PLACE: PassSpec<'static> = PassSpec {
    first_key: PLACE_KEY,
    bindings: &[
        Binding::new(1, Source::Graph(RECORDS), Bind::StorageRead),
        Binding::new(2, Source::Graph(CASTER_ROWS), Bind::StorageReadWrite),
        Binding::new(3, Source::Graph(PARAMS), Bind::StorageRead),
    ],
    steps: &[Step { entry: "place", dispatch: Dispatch::Count { counter: 1, per_group: 64 } }],
    module: PLACE_TEXT,
    ..PassSpec::compute("vsm.crowd_rows", "virtual_shadows/crowd_rows/kernel", Pass::VirtualShadows.id())
};

const EMPTY: [f32; 6] = [f32::INFINITY, f32::INFINITY, f32::INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY];

fn join(to: &mut [f32; 6], b: &[f32; 6]) {
    for axis in 0..3 {
        to[axis] = to[axis].min(b[axis]);
        to[axis + 3] = to[axis + 3].max(b[axis + 3]);
    }
}

#[derive(Debug, Default)]
pub struct Crowds {
    /// The agents that have a row this frame, and the box they stand in.
    pub agents: u32,
    pub bounds: [f32; 6],
    /// The bin of the maps' draws of each of the plan's; `u16::MAX`: it casts nothing.
    bins: Vec<u16>,
    cells: Vec<[f32; 6]>,
    words: Vec<u32>,
    sent: Vec<u32>,
}

impl Crowds {
    /// The rows a scene of `capacities` asks for.
    pub fn rows(capacities: &Capacities) -> usize {
        if capacities.crowd_archetypes == 0 {
            0
        } else {
            capacities.crowd_agents.min(AGENTS_MOST) as usize
        }
    }

    pub fn reserve(&mut self, capacities: &Capacities) -> bool {
        Self::rows(capacities) == 0
            || (room(&mut self.bins, (PARAM_WORDS - BINS) / 2)
                && room(&mut self.cells, CELLS * CELLS)
                && room(&mut self.words, PARAM_WORDS)
                && room(&mut self.sent, PARAM_WORDS))
    }

    pub fn idle(&mut self) {
        self.agents = 0;
    }

    /// Takes the frame's crowds, whose rows start at `base` and are `most` at most. Returns the agents left out.
    pub fn update(
        &mut self,
        plan: &Plan,
        frame: &FrameContext,
        tables: &CasterTables<'_>,
        buffers: &mut Buffers,
        bins: &mut Bins,
        number: u32,
        [base, most]: [usize; 2],
    ) -> u32 {
        self.agents = plan.agents.min(most as u32);
        let mut left_out = plan.agents - self.agents;
        self.bins.clear();
        for bin in plan.bins().iter().take(self.bins.capacity()) {
            let record = (bin.casters != 0).then(|| record(bin, tables, buffers)).flatten();
            let at = record.map_or(u16::MAX, |record| bins.of(&record, true, number));
            left_out += if record.is_some() && at == u16::MAX { bin.casters } else { 0 };
            self.bins.push(at);
        }
        let mut block = [0; CROWD_VIEW_WORDS];
        plan.view(frame, 0, &mut block);
        self.words.clear();
        self.words.extend_from_slice(&block[CROWD_VIEW_EYE..CROWD_VIEW_EYE + 3]);
        self.words.extend_from_slice(&[base as u32, self.agents, 0, 0, 0]);
        self.look(frame);
        left_out
    }

    /// The boxes of the agents that cast, by the grid's cells.
    fn look(&mut self, frame: &FrameContext) {
        self.cells.clear();
        self.bounds = EMPTY;
        let (agents, archetypes) = (frame.scene.crowd_agents(), frame.scene.crowd_archetypes());
        // SAFETY: read between the plan that published the tables and the frame's last pass; nothing writes them.
        let (at, of, flags, casts, size) = unsafe {
            (
                agents.column(CrowdAgent::position),
                agents.column(CrowdAgent::archetype),
                agents.column(CrowdAgent::flags),
                archetypes.column(CrowdArchetype::flags),
                archetypes.column(CrowdArchetype::size),
            )
        };
        const CASTS: u16 = crowd_archetype_flags::LIVE | crowd_archetype_flags::CASTS;
        // as `crowds.wgsl` has it
        let box_of = |agent: usize| {
            let row = usize::from(of[agent]);
            let shows = u32::from(flags[agent]) & (CROWD_HIDDEN | CROWD_AGENT_CASTS) == CROWD_AGENT_CASTS;
            if !shows || row == 0 || row >= ROWS_MOST || casts.get(row).is_none_or(|flags| flags & CASTS != CASTS) {
                return None;
            }
            let ([x, y, z], [radius, height]) = (at[agent], size[row]);
            let reach = radius.max(height * 0.5);
            Some([x - reach, y, z - reach, x + reach, y + height, z + reach])
        };
        for b in (0..self.agents as usize).filter_map(box_of) {
            join(&mut self.bounds, &b);
        }
        if self.bounds[0] > self.bounds[3] {
            return;
        }
        self.cells.resize(CELLS * CELLS, EMPTY);
        let cell = |b: &[f32; 6], axis: usize| {
            let (low, wide) = (self.bounds[axis], self.bounds[axis + 3] - self.bounds[axis]);
            let along = ((b[axis] + b[axis + 3]) * 0.5 - low) / wide.max(f32::MIN_POSITIVE);
            ((along * CELLS as f32) as usize).min(CELLS - 1)
        };
        for b in (0..self.agents as usize).filter_map(box_of) {
            let at = cell(&b, 2) * CELLS + cell(&b, 0);
            join(&mut self.cells[at], &b);
        }
    }

    /// The boxes whose pages are composed again.
    pub fn boxes(&self) -> impl Iterator<Item = &[f32; 6]> {
        self.cells.iter().filter(|b| self.agents != 0 && b[0] <= b[3])
    }

    /// The words to write before the rows are placed; none where the device has them (`new`: its buffer is another).
    pub fn send(&mut self, bins: &Bins, new: bool) -> Option<&[u32]> {
        if self.agents == 0 {
            return None;
        }
        self.words.truncate(BINS);
        for &at in &self.bins {
            let bin = bins.get(at).filter(|bin| bin.ready);
            let cutout = |bin: &super::casters::Bin| u32::from(bin.record.variant) & caster_key::CUTOUT != 0;
            let flags = bin.map_or(0, |bin| {
                let cutout = if cutout(bin) { row_flags::CUTOUT } else { 0 };
                row_flags::LIVE | row_flags::CASTS | row_flags::MOVER | cutout
            });
            self.words.extend_from_slice(&[u32::from(at), flags]);
        }
        if !new && self.words == self.sent {
            return None;
        }
        self.sent.clear();
        self.sent.extend_from_slice(&self.words);
        Some(&self.words)
    }

    /// What was sent did not arrive.
    pub fn refused(&mut self) {
        self.sent.clear();
    }
}

const _: () = assert!(BASE == 3 && AGENTS == 4);

/// The draw of `bin`'s agents in a page: the caster the crowds' kinds draw in a cascade (`passes/kinds/crowds.rs`'
/// `caster_draws`), all its corners from the first vertex.
fn record(bin: &CrowdBin, c: &CasterTables<'_>, buffers: &mut Buffers) -> Option<DrawRecord> {
    let mut graph = |name| buffers.slot(Buffer::Graph(name));
    let (kind, layout) = match bin.slot {
        CROWD_SLOT_CARD => (key::CROWD_CARDS, mesh_vertex_layout::POSITION_NORMAL_UV),
        slot if slot > CROWD_SLOT_FAR => (key::CROWD_ANIMATED, mesh_vertex_layout::POSITION_NORMAL_UV_COLOR),
        _ => (key::CROWDS, mesh_vertex_layout::POSITION_NORMAL_UV_COLOR),
    };
    // (the first is the cull's list, which a page's draw does not read)
    let records = graph(RECORDS);
    let data = [records, records, graph(BAKE)];
    let palettes = if kind == key::CROWDS { graph(PALETTES) } else { BufferSlot::NONE };
    let data = [data[0], data[1], data[2], palettes];
    let data = &data[..if kind == key::CROWDS { 4 } else { 3 }];

    let at = bin.material as usize;
    let shader = c.material_shader.words(at);
    let coded = shader.shader != 0 || shader.features != 0;
    let mut variant = caster_key::NORMAL | caster_key::UV;
    if bin.slot != CROWD_SLOT_CARD {
        variant |= u32::from(CASTER_COLOUR);
    }
    let mut tested = 0;
    if at != 0 {
        let bits = c.material_flags[at];
        if bits & material_flags::CASTS == 0 || (bits & material_flags::SHADOW_MOVES != 0 && !coded) {
            return None;
        }
        if bits & material_flags::DOUBLE_SIDED != 0 {
            variant |= caster_key::DOUBLE_SIDED;
        }
        if c.material_surface[at] == material_surface::CUTOUT && (c.material_texture[at] != 0 || coded) {
            variant |= caster_key::CUTOUT;
            let radians = c.material_rotation[at];
            if radians != 0.0 && radians.is_finite() {
                variant |= u32::from(CASTER_TURN);
            }
            if c.material_surface_flags[at] & surface_flags::HASHED_ALPHA != 0 {
                variant |= HASHED;
            }
            tested = bin.material;
        }
    }
    let record = DrawRecord::own(kind, graph(CORNERS), BufferSlot::NONE)
        .with_vertices(layout, 0, false)
        .with_indices(0, bin.corners)
        .with_data(data)
        .with_shader(shader)
        .with_surface(tested, variant as u16, 0);
    Some(if shader == ShaderWords::default() { record } else { record.with_own(bin.material) })
}
