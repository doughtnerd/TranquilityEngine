//! The `Lighting` row (binding 0, one a view): everything the lit fragment branches on, as `lighting/group.wgsl` reads
//! it. One struct, whose bytes are the uniform's ([`LightingRow::bytes`]); `tests/colour_constants.rs` holds each
//! member's offset to naga's.
//!
//! Each input has its members and one packer that writes them (`render-core/src/passes/lighting/<input>.rs`). What a
//! frame has not is told by a clear flag ([`flag`]), a count of 0 or a layer of [`ABSENT_LAYER`]: [`LightingRow::NONE`]
//! is a frame with no light at all.

use super::SHADOW_LIGHTS;

/// The directional lights a view is lit by at most: as many as have cascades.
pub const SUNS: usize = SHADOW_LIGHTS;
/// The layer number of a term nothing worked out this frame ([`LightingRow::screen_shadow`] and its two neighbours).
pub const ABSENT_LAYER: i32 = -1;

/// Bits of [`LightingRow::flags`]. A chunk of the shader reads its own and answers "absent" with it clear, so an input
/// a frame has not costs the test.
pub mod flag {
    /// Babylon's SPECULARTERM: a light's specular colour is not black. Clear, no light has a specular term.
    pub const SPECULAR: u32 = 1 << 0;
    /// `sky_cube` and [`super::LightingRow::environment`] hold the environment.
    pub const ENVIRONMENT: u32 = 1 << 1;
    /// `lights` and `clusters` hold this frame's local lights.
    pub const CLUSTERED: u32 = 1 << 2;
    /// Some of them are area lights.
    pub const AREA: u32 = 1 << 3;
    /// `light_atlas` holds cookies.
    pub const COOKIES: u32 = 1 << 4;
    /// `light_atlas` holds the lights' profiles (IES).
    pub const PROFILES: u32 = 1 << 5;
    /// `light_shadows`, `spot_shadows` and `point_shadows` hold this frame's local shadow maps.
    pub const LOCAL_SHADOWS: u32 = 1 << 6;
    /// `captures` and `capture_cubes` hold reflection probes.
    pub const CAPTURES: u32 = 1 << 7;
    /// `captures` and `irradiance_volume` hold probe volumes.
    pub const PROBE_VOLUMES: u32 = 1 << 8;
    /// The World has a distance fog ([`super::LightingRow::fog`]).
    pub const FOG_DISTANCE: u32 = 1 << 9;
    /// The World has a height fog ([`super::LightingRow::height_fog`]).
    pub const FOG_HEIGHT: u32 = 1 << 10;
    /// `froxels` holds this view's volumetric fog.
    pub const FROXELS: u32 = 1 << 11;
    /// `shadow_cascades` and `spot_shadows` hold the virtual shadow maps' pools for the view's surfaces
    /// ([`super::bind::SHADOW_PAGES`]): the view has no masks of them, or no light has a map of its own.
    pub const PAGES: u32 = 1 << 12;
    /// The World has global illumination: no surface is lit by a lightmap, whose lights shine.
    pub const GLOBAL_ILLUMINATION: u32 = 1 << 13;
}

/// One directional light (`struct Sun`, 48 bytes).
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sun {
    /// xyz: the direction the light travels (minus the direction to it), world space, of any length but 0: the shader
    /// normalises it and reads its length as the light's distance, as Babylon does. w: Babylon's `Light.radius`.
    pub direction: [f32; 4],
    /// rgb: the light's linear colour times its intensity. w: 0.
    pub radiance: [f32; 4],
    /// x: its row in the light table, 0 for the default rig's. y: its slot in the `Shadows` block plus one, 0 for a
    /// light without a map ([`super::sun_shadow_of`]), [`super::pages::PAGED`] for one whose shadow is of the virtual shadow
    /// maps' pages. z: the layers it lights. w: [`super::LightRecord::pair`]:
    /// its channel of the contact shadows plus one, its cookie's record plus one; 0 for none.
    pub which: [u32; 4],
}

impl Sun {
    /// Babylon's default `Light.radius` (light.js 252), which the engine never sets.
    pub const RADIUS: f32 = 0.00001;
    /// No light, of a direction that can be normalised.
    pub const NONE: Sun = Sun { direction: [0.0, -1.0, 0.0, 0.0], radiance: [0.0; 4], which: [0; 4] };
}

/// The environment's light (`struct EnvironmentLight`, 176 bytes; its module's own layout, `passes/environment/`).
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EnvironmentLight {
    /// rgb of each: irradiance over π, against 1, y, z, x, xy, yz, 3z² − 1, xz, x² − y² of the turned normal. w: 0.
    pub harmonics: [[f32; 4]; 9],
    /// x, y: the rotation's cosine and sine: a world direction `d` is looked up at `(d.x·x − d.z·y, d.y, d.x·y +
    /// d.z·x)`. z: what the light is multiplied by, 0 for no environment. w: the side of `sky_cube`, texels.
    pub turn: [f32; 4],
    /// x: the last level of `sky_cube`; a roughness whose square is `a` is at level `0.8 · log2(side · a)`. yzw: 0.
    pub levels: [f32; 4],
}

impl EnvironmentLight {
    /// No environment.
    pub const NONE: EnvironmentLight =
        EnvironmentLight { harmonics: [[0.0; 4]; 9], turn: [1.0, 0.0, 0.0, 0.0], levels: [0.0; 4] };
}

/// The row (`struct Lighting`). Every member is of `vec4`s, so it is laid out in WGSL as here.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LightingRow {
    /// *(lights)* The directional lights, `counts[0]` of them, the frame's main one first.
    pub suns: [Sun; SUNS],
    /// *(lights)* The ambient lights that do not light every layer: x the first one's record in `lights`, y how many.
    /// zw: 0.
    pub ambient_masked: [u32; 4],
    /// *(lights)* rgb: the linear colours times the intensities of the ambient lights that light every layer, summed:
    /// irradiance over π, the same from every direction. w: 0.
    pub ambient_radiance: [f32; 4],
    /// x: bits of [`flag`], each packer's own. y: *(lights)* the directional lights in `suns`. z: *(clusters)* the
    /// view's local lights. w: the view's row in the view table.
    pub counts: [u32; 4],
    /// *(clusters)* xyz: the clusters across, up and in depth. w: the word of `clusters` where the view's begin.
    pub clusters: [u32; 4],
    /// *(clusters)* x: the place of the first reference in `clusters` (two a word). y: the first slice of the view
    /// that is in `clusters`, z: how many are; the others hold no light. w: the lights without end, which the first
    /// references name and no cluster does.
    pub cluster_refs: [u32; 4],
    /// *(clusters)* A view depth's slice is `floor(ln(depth) · x + y)`, held to the grid. zw: 0.
    pub cluster_scale: [f32; 4],
    /// *(environment)* The environment's light.
    pub environment: EnvironmentLight,
    /// *(captures)* Records in `captures`: x reflection probes, y planar probes, z probe volumes, w cookies.
    pub captures: [u32; 4],
    /// *(captures)* The first record of each, as in `captures`.
    pub capture_first: [u32; 4],
    /// *(fog)* rgb: the fog's linear colour. w: Babylon's fog mode (0 none, 2 exponential squared, 3 linear).
    pub fog_colour: [f32; 4],
    /// *(fog)* x, y: linear fog's start and end, metres. z: exponential fog's density, with PBR's power undone (ADR
    /// 0708). w: how far the sky fades to the fog.
    pub fog: [f32; 4],
    /// *(fog)* Height fog: its density, its base height (metres, origin-relative), its falloff. w: 1 for an orthographic
    /// view, whose ways are side by side.
    pub height_fog: [f32; 4],
    /// *(fog)* rgb: height fog's linear colour. w: 0.
    pub height_fog_colour: [f32; 4],
    /// *(fog)* x: 1 for a fog the frame's lights light (`fog_flags::LIT`), y: how forward it turns a sun's (Henyey and
    /// Greenstein's g). z: the first of the view's fog volumes in `captures`, w: how many it has.
    pub fog_light: [f32; 4],
    /// *(volumes)* The view's froxels: x the depth they begin at, y the scale of their slices' logarithm, z the depth
    /// they end at (metres along the view's axis; `shaders/fog/grid.wgsl`); w their first column in the volume times
    /// 256, and the pixels a froxel covers.
    pub froxels: [f32; 4],
    /// *(sky)* The shadow of the sky's clouds, whose map is level 0 of `lighting_luts` ([`super::table`]): xy its middle
    /// (origin-relative x and z), z 1 over its side in metres, 0 with none; w which of `suns` it is of.
    pub clouds: [f32; 4],
    /// *(sky)* xy: how far a ray of that sun goes aside a metre up; z: the height of the World's origin over the ground.
    /// w: 0.
    pub cloud_sun: [f32; 4],
    /// *(screen)* Layers of `screen_light`: x ambient occlusion, y contact shadows (a light a channel), z the virtual
    /// shadow maps' masks of the sun and the first eight slots. Each is [`ABSENT_LAYER`] where nothing made it. w: the view's
    /// place among those the masks are of, or [`ABSENT_LAYER`].
    pub screen_shadow: [i32; 4],
    /// *(screen)* Layers of `screen_light`: x the many lights' diffuse, y their specular, z global illumination's
    /// irradiance, w its radiance.
    pub screen_indirect: [i32; 4],
    /// *(screen)* Layers of `screen_light`: x the planar reflections, z the virtual shadow maps' masks of the other eight
    /// slots. y: the layer of `screen_bits` with the resolved decals. w: an `f32`'s bits, how wide a pixel is a metre away,
    /// metres, for the lookups in the pages; below 0, how wide it is at any distance in a view without a perspective.
    pub screen_other: [i32; 4],
    /// The view's rectangle in its target, pixels: x, y, width, height.
    pub rect: [f32; 4],
}

/// Bytes of the row (`struct Lighting`).
pub const LIGHTING_BYTES: usize = core::mem::size_of::<LightingRow>();

const _: () = {
    // vectors alone and nothing between them: no byte is padding ([`LightingRow::bytes`])
    assert!(LIGHTING_BYTES == 48 * SUNS + 16 * 31);
};

impl LightingRow {
    /// No light, no fog, no term worked out before.
    pub const NONE: LightingRow = LightingRow {
        suns: [Sun::NONE; SUNS],
        ambient_masked: [0; 4],
        ambient_radiance: [0.0; 4],
        counts: [0; 4],
        clusters: [0; 4],
        cluster_refs: [0; 4],
        cluster_scale: [0.0; 4],
        environment: EnvironmentLight::NONE,
        captures: [0; 4],
        capture_first: [0; 4],
        fog_colour: [0.0; 4],
        fog: [0.0; 4],
        height_fog: [0.0; 4],
        height_fog_colour: [0.0; 4],
        fog_light: [0.0; 4],
        froxels: [0.0; 4],
        clouds: [0.0; 4],
        cloud_sun: [0.0; 4],
        screen_shadow: [ABSENT_LAYER; 4],
        screen_indirect: [ABSENT_LAYER; 4],
        screen_other: [ABSENT_LAYER; 4],
        rect: [0.0; 4],
    };

    /// The row as the uniform holds it (little-endian, as every device and wasm are).
    pub fn bytes(&self) -> &[u8; LIGHTING_BYTES] {
        // SAFETY: the struct is `repr(C)` of 4-byte numbers with no padding (asserted above), so all its bytes are
        // initialised; the array has its size and no alignment, and borrows `self`.
        unsafe { &*core::ptr::from_ref(self).cast::<[u8; LIGHTING_BYTES]>() }
    }
}
