//! The crowds' draws (task D8c′; `crate::crowds` says how a frame goes), and the cameras' cull before the geometry
//! pass: [`CAMERA_CULL`], a dispatch a view inside one pass (R112). The records, the palettes and the shadow rows'
//! cull are `super::CrowdShadowCull`'s, before the shadow passes.
//!
//! **This kind plans every tier's draws**, one indirect draw a bin a view in the geometry pass, again in the colour
//! pass over the depth it laid (R104), and in the shadow rows that draw movers. A bin of the vertex-animated tier or
//! of the cards has that kind's key (`super::CrowdAnimated`, `super::CrowdCards`), whose chunks and data layout its
//! pipelines take; the skinned tiers' are here. Every tier casts (R107 item 3: Babylon casts the skinned one alone).
//!
//! **A material with code of its own** (a registered shader, a plugin's feature) draws and casts a crowd with its
//! code, but a displacement by its vertex code moves nothing (ruling R132, [`tier_hooks`]), and cuts its shadow as it
//! cuts a mesh's (`super::mesh`, "A material with code of its own"): a cutout with no base colour texture runs its
//! code over the white fallback's alpha. The casters' `ATTRIBUTES` is never asked for: what it declares is the vertex
//! slots', and a crowd's UV set comes from its bake.

use render_abi::tables::{
    caster_key, material_flags, material_surface, mesh_vertex_layout, pass_name, surface_flags,
};
use render_device::{ComputePipelineDesc, Device, ShaderId};
use render_shader::geometry::{GeometryVariant, MATERIAL_TEXTURES};

use super::crowd_shadow_cull::{
    cull_bindings, cull_repeats, Seen, ARGS, BAKE, CAMERA_VIEWS, CORNERS, CULL_STEP, FRAME, INSTANCE, LIST,
    PALETTE_ROWS, WORLDS,
};
use super::mesh::{brings_code, CASTER_HASHED};
use super::{
    key, Buffer, BufferSlot, Call, CasterPlan, CasterTables, DataLayout, DrawRecord, Hook, Hooks, Instances, Kind, Run, Setup,
    ShaderWords, StreamLayout, ViewPlan, BASE_MAP, CASTER_COLOUR, CASTER_TURN,
};
use crate::crowds::kernels;
use crate::crowds::layout::*;
use crate::crowds::plan::{self, Bin, Plan};
use crate::gpu::Label;
use crate::graph::spec::{Args, PassSpec, SpecRun};
use crate::graph::GraphState;
use crate::passes::CoreFrame;
use crate::pipeline::keys::Pass;
use crate::{Capacities, FrameContext, Status};

pub const CAMERA_CULL_LABEL: &str = "crowdCull/kernel/agents";

/// The cameras' cull.
pub static CAMERA_CULL: PassSpec<'static> = PassSpec {
    first_key: 0,
    bindings: &cull_bindings(CAMERA_VIEWS),
    steps: &[CULL_STEP],
    module: kernels::CULL,
    ..PassSpec::compute("crowdCull", CAMERA_CULL_LABEL, Pass::Crowds.id())
};

/// The crowds.
#[derive(Debug, Default)]
pub struct Crowds {
    plan: Plan,
    seen: Seen,
    cull: SpecRun,
}

/// The bit of a material's maps (`ViewPlan::maps`) that is its normal map.
const NORMAL_MAP: u8 = {
    let mut at = 0;
    while MATERIAL_TEXTURES[at].variant != GeometryVariant::NORMAL_MAP {
        at += 1;
    }
    1 << at
};

/// `record`, a caster's draw of `bin`'s agents, with what their material makes of it; `None`: it casts nothing. A cascade's
/// draw and a virtual page's (`passes/virtual_shadows/crowds.rs`) are both this.
pub(in crate::passes) fn dressed(record: DrawRecord, bin: &Bin, c: &CasterTables<'_>) -> Option<DrawRecord> {
    let at = bin.material as usize;
    let shader = c.material_shader.words(at);
    let coded = brings_code(&shader);
    let mut variant = caster_key::NORMAL | caster_key::UV;
    if bin.slot != CROWD_SLOT_CARD {
        variant |= u32::from(CASTER_COLOUR);
    }
    let mut tested = 0;
    if at != 0 {
        let bits = c.material_flags[at];
        // a material that casts nothing, and a moving shadow whose code the row does not name (the host's, R48); one with
        // code casts, as a mesh of it does (R100), here where the crowd places it
        if bits & material_flags::CASTS == 0 || (bits & material_flags::SHADOW_MOVES != 0 && !coded) {
            return None;
        }
        if bits & material_flags::DOUBLE_SIDED != 0 {
            variant |= caster_key::DOUBLE_SIDED;
        }
        // a cutout tests its texture, or runs its own code over the white fallback's alpha
        if c.material_surface[at] == material_surface::CUTOUT && (c.material_texture[at] != 0 || coded) {
            variant |= caster_key::CUTOUT;
            let radians = c.material_rotation[at];
            if radians != 0.0 && radians.is_finite() {
                variant |= u32::from(CASTER_TURN);
            }
            if c.material_surface_flags[at] & surface_flags::HASHED_ALPHA != 0 {
                variant |= CASTER_HASHED;
            }
            tested = bin.material;
        }
    }
    let record = record.with_shader(shader).with_surface(tested, variant as u16, 0);
    Some(if shader == ShaderWords::default() { record } else { record.with_own(bin.material) })
}

/// A bin's record, but for its instances and its surface.
fn record(bin: &Bin, global: u32, slots: &mut dyn FnMut(Buffer) -> BufferSlot) -> DrawRecord {
    let (kind, layout) = match bin.slot {
        CROWD_SLOT_CARD => (key::CROWD_CARDS, mesh_vertex_layout::POSITION_NORMAL_UV),
        slot if slot > CROWD_SLOT_FAR => (key::CROWD_ANIMATED, mesh_vertex_layout::POSITION_NORMAL_UV_COLOR),
        _ => (key::CROWDS, mesh_vertex_layout::POSITION_NORMAL_UV_COLOR),
    };
    let mut data = [LIST, FRAME, BAKE].map(|name| slots(Buffer::Graph(name)));
    let palettes = if kind == key::CROWDS { slots(Buffer::Graph(PALETTE_ROWS)) } else { BufferSlot::NONE };
    let all = [data[0], data[1], data[2], palettes];
    let data = if kind == key::CROWDS { &all[..] } else { &mut data[..] };
    DrawRecord::own(kind, slots(Buffer::Graph(CORNERS)), BufferSlot::NONE)
        .with_vertices(layout, 0, false)
        // the agents drawn are counted on the GPU alone
        .with_call(Call::Indirect {
            buffer: slots(Buffer::Graph(ARGS)),
            offset: global * (CROWD_ARGS_WORDS * 4) as u32,
            triangles: 0,
        })
        .with_data(data)
}

/// The hooks of a tier's kind of draws: its vertex stage in the scene passes (`vertex`) and in the shadow maps
/// (`caster`). Each says what the agent's vertex is from the crowds' records alone (`render_shader::kind`, the vertex
/// contract): a material's vertex code runs for the varyings it writes, shown the agent's matrix, and moves nothing
/// (ruling R132, which the templates hold in one place each).
pub(super) const fn tier_hooks(vertex: &'static str, caster: &'static str) -> Hooks {
    Hooks::NONE
        .with(Hook::VertexInputs, kernels::VERTEX_INPUTS)
        .with(Hook::Vertex, vertex)
        .with(Hook::CasterVertex, caster)
}

impl Crowds {
    /// The module of the core frame its passes are declared before.
    pub const BEFORE: Pass = Pass::Gbuffer;

    /// The frame's crowds, and what was left out.
    pub fn plan(&self) -> &Plan {
        &self.plan
    }
}

impl Kind for Crowds {
    const NAME: &'static str = Pass::Crowds.name();
    const KEY: u8 = key::CROWDS;
    const PASS_NAME: u32 = pass_name::CROWDS;
    const KEYS: Option<u8> = Some(Pass::Crowds.id());

    fn reserve(&mut self, capacities: &Capacities) -> bool {
        capacities.crowd_agents == 0
            || capacities.crowd_archetypes == 0
            || self.cull.reserve(&CAMERA_CULL, plan::VIEWS_MOST, 0)
    }

    fn passes_wanted(&self, before: Pass, _graph: &GraphState, frame: &FrameContext) -> usize {
        if before == Self::BEFORE && Plan::wanted(frame) {
            CAMERA_CULL.passes()
        } else {
            0
        }
    }

    fn setup(&mut self, before: Pass, setup: &mut Setup<'_>) {
        // built already where a camera's draws were planned; the shadow passes plan their casters after this
        let seen = &self.seen;
        self.plan.build(setup.frame, |handle| seen.given(handle).is_some());
        if before != Self::BEFORE {
            return;
        }
        self.seen.take(setup.host);
        self.cull.idle();
        let cameras = self.plan.cameras().len();
        if self.plan.draws() && cameras != 0 {
            let repeats = cull_repeats(cameras, self.plan.agents);
            let args = Args { repeats: &repeats[..cameras], rows: [0; 4], given: &[], first: 0 };
            self.cull.setup(&CAMERA_CULL, setup, &args);
        }
    }

    fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        self.cull.execute(&CAMERA_CULL, run, frame)
    }

    fn view_draws(&mut self, plan: &mut ViewPlan<'_>) {
        let seen = &self.seen;
        self.plan.build(plan.frame, |handle| seen.given(handle).is_some());
        let Some(slot) = self.plan.cameras().iter().find(|slot| slot.view as usize == plan.view) else {
            return;
        };
        let c = plan.tables;
        for (b, bin) in self.plan.bins().iter().enumerate() {
            let at = bin.material as usize;
            let mut variant = GeometryVariant::NORMAL | GeometryVariant::UV;
            if bin.slot != CROWD_SLOT_CARD {
                variant |= GeometryVariant::VERTEX_COLOR; // the tint
            }
            let (mut maps, mut required) = (0u8, 0u8);
            if at != 0 {
                let cutout = c.material_surface[at] == material_surface::CUTOUT;
                if cutout {
                    variant |= GeometryVariant::CUTOUT;
                    if c.material_surface_flags[at] & surface_flags::HASHED_ALPHA != 0 {
                        variant |= GeometryVariant::ALPHA_HASHED;
                    }
                }
                if c.material_flags[at] & material_flags::DOUBLE_SIDED != 0 {
                    variant |= GeometryVariant::TWO_SIDED;
                }
                if c.material_surface_flags[at] & surface_flags::NORMAL_MAP_GREEN_DOWN != 0 {
                    variant |= GeometryVariant::NORMAL_MAP_GREEN_DOWN;
                }
                // the frame is the agent's (`crowd_scene.wgsl`)
                if c.material_surface_flags[at] & surface_flags::NORMAL_MAP_OBJECT_SPACE != 0 {
                    variant |= GeometryVariant::NORMAL_MAP_OBJECT_SPACE;
                }
                maps = plan.maps(bin.material);
                for (texture, handles) in c.material_textures.iter().enumerate() {
                    if handles.get(at).is_none_or(|&handle| handle == 0) {
                        maps &= !(1 << texture);
                    }
                }
                if cutout && c.material_textures[0].get(at).is_some_and(|&handle| handle != 0) {
                    required = BASE_MAP;
                    maps |= BASE_MAP;
                }
                // The skinned tiers hand the model's tangents turned with the joints (the bake's
                // `BAKE_PART_TANGENT`; the review's K18), so a tangent-space normal map is read in the model's own
                // frame, and in the derivatives' where its meshes have none (the vertex hands 0, which the
                // templates test a fragment: `KIND_OWN_TANGENT`). A vertex animation's texel and a card have none.
                let object_space = variant & GeometryVariant::NORMAL_MAP_OBJECT_SPACE != 0;
                if bin.slot <= CROWD_SLOT_FAR && maps & NORMAL_MAP != 0 && !object_space {
                    variant |= GeometryVariant::TANGENT;
                }
            }
            let instance = plan.buffer(Buffer::Graph(INSTANCE));
            let record = record(bin, slot.first_bin + b as u32, &mut |buffer| plan.buffer(buffer))
                .with_instances(Instances::Buffers { buffers: [instance, BufferSlot::NONE], first: 0, count: 1 })
                .with_surface(bin.material, variant, 0)
                .with_shader(c.material_shader.words(at))
                .with_maps(maps, required);
            plan.push(record);
        }
    }

    fn caster_draws(&mut self, plan: &mut CasterPlan<'_>) {
        let Some(slot) = self.plan.shadows().iter().find(|slot| slot.pass as usize == plan.row) else {
            return;
        };
        let c = plan.tables;
        for (b, bin) in self.plan.bins().iter().enumerate() {
            if !bin.casts() {
                continue;
            }
            let worlds = plan.buffer(Buffer::Graph(WORLDS));
            let record = record(bin, slot.first_bin + b as u32, &mut |buffer| plan.buffer(buffer))
                .with_instances(Instances::Buffers { buffers: [worlds, BufferSlot::NONE], first: 0, count: 1 });
            let Some(record) = dressed(record, bin, c) else {
                continue;
            };
            // (a caster the list is full for is left out and counted there)
            plan.push(record);
        }
    }

    fn hooks(&self) -> Hooks {
        tier_hooks(kernels::SKINNED_VERTEX, kernels::SKINNED_CASTER)
    }

    fn stream_layout(&self, _streams: u16) -> StreamLayout {
        StreamLayout::ONE_VERTEX
    }

    /// The draw list, the frame's records, the bake, the palettes.
    fn data_layout(&self) -> DataLayout {
        DataLayout::buffers(4)
    }

    fn pipeline_module_key(&self, key: u32) -> u64 {
        CAMERA_CULL.module_key(key).unwrap_or(0)
    }

    fn pipeline_module_text(&self, key: u32, text: &mut alloc::string::String) -> bool {
        CAMERA_CULL.module_text(key, text)
    }

    fn pipeline_label(&self, key: u32) -> Label<'_> {
        CAMERA_CULL
            .label(key)
            .unwrap_or(Label::new(Self::NAME, "none", "none"))
    }

    fn pipeline_is_compute(&self, key: u32) -> bool {
        CAMERA_CULL.is_compute(key)
    }

    fn pipeline_describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        self.cull.describe_compute(&CAMERA_CULL, key, shader, make)
    }
}
