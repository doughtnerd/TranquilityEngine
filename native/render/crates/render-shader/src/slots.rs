//! The slots of the engine's templates (`api-and-models.md` sections 6.2 and 6.3), as the composer knows them.
//!
//! **The contract is `src/engine/render/feature/slots.ts`** (`SLOTS`, task A11): the same 47 names, in the same order,
//! each with its stage and half. This table copies it and `tests/slots_contract.rs` reads that file and fails when the
//! two differ, so a slot added there must be added here.
//!
//! Composer v0 (task C5) only checks the marker lines: a line `//@slot <name>` (section 6.2) must name a slot of this
//! table, and stays in the text as the comment it is. Putting the contributions' code there, each in its own function,
//! is task D2's.

use alloc::string::String;

/// A slot's shader stage.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SlotStage {
    Vertex,
    Fragment,
}

/// A slot's half (section 6.3).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SlotHalf {
    Vertex,
    Surface,
    Lighting,
    Output,
}

/// One slot: its name, stage and half.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Slot {
    pub name: &'static str,
    pub stage: SlotStage,
    pub half: SlotHalf,
}

const fn vertex(name: &'static str) -> Slot {
    Slot {
        name,
        stage: SlotStage::Vertex,
        half: SlotHalf::Vertex,
    }
}
const fn surface(name: &'static str) -> Slot {
    Slot {
        name,
        stage: SlotStage::Fragment,
        half: SlotHalf::Surface,
    }
}
const fn lighting(name: &'static str) -> Slot {
    Slot {
        name,
        stage: SlotStage::Fragment,
        half: SlotHalf::Lighting,
    }
}
const fn output(name: &'static str) -> Slot {
    Slot {
        name,
        stage: SlotStage::Fragment,
        half: SlotHalf::Output,
    }
}

/// Every slot, in the order of `SLOTS` in `slots.ts`.
pub const SLOTS: [Slot; 47] = [
    vertex("vertex.definitions"),
    vertex("vertex.position"),
    vertex("vertex.world"),
    vertex("vertex.end"),
    surface("fragment.top"),
    surface("fragment.definitions"),
    surface("fragment.begin"),
    surface("fragment.metallicRoughness"),
    surface("fragment.beforeLights"),
    surface("fragment.alpha"),
    lighting("fragment.beforeFinalColor"),
    output("fragment.beforeFog"),
    output("fragment.beforeOutput"),
    output("fragment.end"),
    vertex("worldPosition"),
    vertex("previousPosition"),
    surface("albedoBlock"),
    surface("surfaceNormal"),
    surface("reflectivity"),
    surface("clearcoatNormal"),
    surface("reflectanceFactors"),
    lighting("probeReflection"),
    lighting("clearcoatRadiance"),
    lighting("lightShadow"),
    lighting("lightSkip"),
    lighting("lightTotals"),
    lighting("areaLighting"),
    lighting("areaSpecularFresnel"),
    output("geometryNormalAlpha"),
    output("linearVelocityBlue"),
    lighting("irradiance"),
    lighting("translucencyFront"),
    lighting("translucencyIrradiance"),
    lighting("directDiffuse"),
    lighting("directSpecular"),
    lighting("finalDiffuse"),
    surface("alphaTestCutoff"),
    surface("parallaxMaxSamples"),
    surface("parallaxIterations"),
    surface("clearcoatParams"),
    surface("sheenColor"),
    surface("sheenRoughness"),
    surface("subSurfaceIntensity"),
    surface("thicknessParam"),
    surface("refractionInfos"),
    surface("iridescenceParams"),
    surface("anisotropy"),
];

/// The slot named `name`.
pub fn slot(name: &str) -> Option<&'static Slot> {
    SLOTS.iter().find(|s| s.name == name)
}

/// The marker a template puts on a line of its own where a slot's code goes (section 6.2).
pub const SLOT_MARKER: &str = "//@slot";

impl SlotStage {
    /// The stage's name as `slots.ts` writes it.
    pub const fn name(self) -> &'static str {
        match self {
            SlotStage::Vertex => "vertex",
            SlotStage::Fragment => "fragment",
        }
    }
}

impl SlotHalf {
    /// The half's name as `slots.ts` writes it.
    pub const fn name(self) -> &'static str {
        match self {
            SlotHalf::Vertex => "vertex",
            SlotHalf::Surface => "surface",
            SlotHalf::Lighting => "lighting",
            SlotHalf::Output => "output",
        }
    }
}

/// The hash of the slot table the pack carries (`architecture.md` section 10: a pack written against another table is
/// refused): [`crate::fnv1a64`] of one line a slot, in table order, `<name> <stage> <half>\n`.
pub fn slot_table_hash() -> u64 {
    let mut lines = String::new();
    for slot in &SLOTS {
        lines.push_str(slot.name);
        lines.push(' ');
        lines.push_str(slot.stage.name());
        lines.push(' ');
        lines.push_str(slot.half.name());
        lines.push('\n');
    }
    crate::text::fnv1a64(lines.as_bytes())
}
