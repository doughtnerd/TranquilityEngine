//! Where the frame's four templates hold each slot (seam S0h of milestone CM3; `layouts.md`, "Slots as placed").
//!
//! The slot table ([`crate::slots::SLOTS`]) is the engine's contract; this table says which of the frame's templates
//! ([`crate::frame::GEOMETRY`], [`COLOUR`](crate::frame::COLOUR), [`CASTER`](crate::frame::CASTER),
//! [`LOCAL_CASTER`](crate::frame::LOCAL_CASTER)) has a marker for each, in [`crate::slots::SLOTS`]' order. A slot no
//! template holds yet has no point in today's frame: its row says who brings the point ([`Placed::until`]), and code
//! for it is **refused by name** ([`crate::frame::FrameError::NotPlaced`]; the registry refuses it when it is
//! registered), never composed into nothing.
//!
//! A slot one template holds and another does not (the geometry outputs' two values, which the colour pass and the
//! casters have no target for) is not refused: one shader's code composes into four templates, and each takes the
//! slots it has (`crate::fill`: a slot whose marker is not in the variant's text gets nothing).
//!
//! `tests/slots_placed.rs` holds this table to the templates' text and to the document's rows.

/// The geometry pass's template (`geometry.wgsl`).
pub const IN_GEOMETRY: u8 = 1 << 0;
/// The colour pass's (`colour.wgsl`, with the geometry template as its library).
pub const IN_COLOUR: u8 = 1 << 1;
/// The cascades' caster (`caster.wgsl`).
pub const IN_CASTER: u8 = 1 << 2;
/// The local lights' caster (`local_caster.wgsl`).
pub const IN_LOCAL_CASTER: u8 = 1 << 3;

/// The two scene templates.
const SCENE: u8 = IN_GEOMETRY | IN_COLOUR;
/// The two casters.
const CASTERS: u8 = IN_CASTER | IN_LOCAL_CASTER;
/// All four.
const ALL: u8 = SCENE | CASTERS;

/// Who brings a lighting slot's point: the colour template lights with the sun and the ambient light alone until
/// milestone CM4's lighting (task D5b), which brings the light loop, the environment's terms and the G-buffer's
/// shading model and parameters the lighting contexts hold.
pub const UNTIL_LIGHTING: &str = "CM4 (D5b)";
/// Who brings a layer's point: the surface template has no clear coat, sheen, subsurface, iridescence, anisotropy or
/// parallax yet, so there is no layer input to read or loop bound to set. The task that adds a layer adds its slots.
pub const UNTIL_LAYERS: &str = "the layer's task";

/// One slot's place.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Placed {
    pub slot: &'static str,
    /// The templates that hold its marker (`IN_*`); 0: none yet.
    pub templates: u8,
    /// For a slot no template holds: who brings its point. Empty for a placed slot.
    pub until: &'static str,
}

const fn at(slot: &'static str, templates: u8) -> Placed {
    Placed {
        slot,
        templates,
        until: "",
    }
}

const fn later(slot: &'static str, until: &'static str) -> Placed {
    Placed {
        slot,
        templates: 0,
        until,
    }
}

/// Every slot's place, in [`crate::slots::SLOTS`]' order.
pub const PLACED: [Placed; 47] = [
    at("vertex.definitions", ALL),
    at("vertex.position", ALL),
    at("vertex.world", ALL),
    at("vertex.end", ALL),
    at("fragment.top", ALL),
    at("fragment.definitions", ALL),
    at("fragment.begin", ALL),
    at("fragment.metallicRoughness", SCENE),
    at("fragment.beforeLights", SCENE),
    at("fragment.alpha", ALL),
    later("fragment.beforeFinalColor", UNTIL_LIGHTING),
    at("fragment.beforeFog", IN_COLOUR),
    at("fragment.beforeOutput", SCENE),
    at("fragment.end", SCENE),
    at("worldPosition", ALL),
    at("previousPosition", SCENE),
    at("albedoBlock", ALL),
    at("surfaceNormal", SCENE),
    at("reflectivity", SCENE),
    later("clearcoatNormal", UNTIL_LAYERS),
    at("reflectanceFactors", SCENE),
    later("probeReflection", UNTIL_LIGHTING),
    later("clearcoatRadiance", UNTIL_LIGHTING),
    later("lightShadow", UNTIL_LIGHTING),
    later("lightSkip", UNTIL_LIGHTING),
    later("lightTotals", UNTIL_LIGHTING),
    later("areaLighting", UNTIL_LIGHTING),
    later("areaSpecularFresnel", UNTIL_LIGHTING),
    at("geometryNormalAlpha", IN_GEOMETRY),
    at("linearVelocityBlue", IN_GEOMETRY),
    later("irradiance", UNTIL_LIGHTING),
    later("translucencyFront", UNTIL_LIGHTING),
    later("translucencyIrradiance", UNTIL_LIGHTING),
    later("directDiffuse", UNTIL_LIGHTING),
    later("directSpecular", UNTIL_LIGHTING),
    later("finalDiffuse", UNTIL_LIGHTING),
    at("alphaTestCutoff", ALL),
    later("parallaxMaxSamples", UNTIL_LAYERS),
    later("parallaxIterations", UNTIL_LAYERS),
    later("clearcoatParams", UNTIL_LAYERS),
    later("sheenColor", UNTIL_LAYERS),
    later("sheenRoughness", UNTIL_LAYERS),
    later("subSurfaceIntensity", UNTIL_LAYERS),
    later("thicknessParam", UNTIL_LAYERS),
    later("refractionInfos", UNTIL_LAYERS),
    later("iridescenceParams", UNTIL_LAYERS),
    later("anisotropy", UNTIL_LAYERS),
];

/// The place of the slot named `name`.
pub fn placed(name: &str) -> Option<&'static Placed> {
    PLACED.iter().find(|p| p.slot == name)
}

/// Whether `text` holds the marker of the slot named `name` (a line `//@slot <name>`, as `crate::fill` reads it).
pub fn has_marker(text: &str, name: &str) -> bool {
    text.lines().any(|line| {
        line.trim_start_matches([' ', '\t'])
            .strip_prefix(crate::slots::SLOT_MARKER)
            .is_some_and(|rest| rest.starts_with([' ', '\t']) && rest.trim() == name)
    })
}
