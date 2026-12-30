//! The names of the resources f1's passes share through the frame graph (seam T14; frozen with their formats by seam
//! T17 at C6's merge, `docs/plans/2026-12-core-frame.md` section 8). A pass declares what it writes and reads by these
//! names, so the geometry, colour, tone-map and present passes never read each other's code.
//!
//! **Names and formats, frozen (seam T17).** Every one is the surface's size and single-sampled in f1; the table is
//! also in `core-frame.md` §3. The formats are the ones Babylon's frame makes (`geometryPasses.ts`, read by tasks F28
//! and C15), so a capture compares target for target. The G-buffer's outputs are the geometry outputs `layouts.md`
//! names in the view row's `geometry_targets` (view depth, normals, linear velocity, blur velocity, reflectivity,
//! albedo); which of them a frame makes is the view's. A pass that owns a name creates it with [`format`]'s answer and
//! never another: a reader builds its pipelines against these.

use render_device::{texture_usage, TextureFormat};

use super::declare::TextureDecl;

/// The depth buffer the geometry pass lays and the colour pass tests against (less-or-equal).
pub const DEPTH: &str = "depth";
/// Linear view depth (a colour target, beside the depth buffer).
pub const GBUFFER_VIEW_DEPTH: &str = "gbuffer.view_depth";
/// View-space normals; alpha the geometry flags.
pub const GBUFFER_NORMAL: &str = "gbuffer.normal";
/// Linear (screen-space) velocity.
pub const GBUFFER_VELOCITY: &str = "gbuffer.velocity";
/// The motion blur's velocity.
pub const GBUFFER_BLUR_VELOCITY: &str = "gbuffer.blur_velocity";
/// Reflectivity (metal and roughness, as Babylon's geometry renderer writes it).
pub const GBUFFER_REFLECTIVITY: &str = "gbuffer.reflectivity";
/// Albedo.
pub const GBUFFER_ALBEDO: &str = "gbuffer.albedo";
/// The lit, linear HDR colour the colour pass writes and the tone map reads.
pub const SCENE_COLOUR: &str = "scene_colour";
/// The tone-mapped, encoded picture of a camera: what present draws over the canvas.
pub const FINISH: &str = "finish";

// The lighting inputs a pass works out before the lit passes (CM4, seam S3; `passes/lighting`): a pass that makes a
// texture under one of these names has it bound in the frame's lighting group (group 3), a view's own instance for
// that view's targets where there is one. Their layers are what `layouts.md` section 27 says; which layer holds what
// is in the view's `Lighting` row.

/// The reflection probes' cubes, six layers a cube, prefiltered down their levels (a cube array).
pub const CAPTURE_CUBES: &str = "lighting.capture_cubes";
/// The cookies and the lights' profiles (a 2D array).
pub const LIGHT_ATLAS: &str = "lighting.light_atlas";
/// What a pass worked out a pixel, `Rgba16Float` (a 2D array): occlusion, contact shadows, a virtual map's mask, many
/// lights, global illumination, planar reflections.
pub const SCREEN_LIGHT: &str = "lighting.screen_light";
/// The fog's froxels, integrated from the eye, `Rgba16Float` (3D).
pub const FROXELS: &str = "lighting.froxels";
/// The probe volumes' atlas, `Rgba16Float` (3D).
pub const IRRADIANCE_VOLUME: &str = "lighting.irradiance_volume";
/// The local lights, a record a light: a buffer, as the three below (storage the lit fragment reads).
pub const LIGHT_RECORDS: &str = "lighting.lights";
/// The clusters' ranges, then the references they name, of every view.
pub const CLUSTERS: &str = "lighting.clusters";
/// The local shadow maps, a record a map.
pub const LIGHT_SHADOWS: &str = "lighting.light_shadows";
/// The probes', planar probes', probe volumes' and cookies' records.
pub const CAPTURES: &str = "lighting.captures";

/// Every shared name with its format, in the order the frame makes them.
///
/// - `gbuffer.view_depth` is `R32Float`; a device that cannot filter 32-bit float makes it `R16Float` (the pass that
///   owns it decides from the device's caps and says so in its key).
/// - `gbuffer.velocity` is `Rg16Float`; `Rgba16Float` when the camera upscales and the reactive mask rides in it
///   (CM6).
/// - `finish` is 8-bit (`rgba8unorm`): the tone map writes the sRGB-encoded picture, and present draws it over the
///   canvas (task D23's fullscreen draw in each camera's viewport). It is never copied: WebGPU refuses a copy from
///   `rgba8unorm` to a `bgra8unorm` surface.
pub const FORMATS: [(&str, TextureFormat); 9] = [
    (DEPTH, TextureFormat::Depth32Float),
    (GBUFFER_VIEW_DEPTH, TextureFormat::R32Float),
    (GBUFFER_NORMAL, TextureFormat::Rgba16Float),
    (GBUFFER_VELOCITY, TextureFormat::Rg16Float),
    (GBUFFER_BLUR_VELOCITY, TextureFormat::Rgba16Float),
    (GBUFFER_REFLECTIVITY, TextureFormat::Rgba8Unorm),
    (GBUFFER_ALBEDO, TextureFormat::Rgba8Unorm),
    (SCENE_COLOUR, TextureFormat::Rgba16Float),
    (FINISH, TextureFormat::Rgba8Unorm),
];

/// Every shared name, in the order the frame makes them.
pub const ALL: [&str; 9] = [
    DEPTH,
    GBUFFER_VIEW_DEPTH,
    GBUFFER_NORMAL,
    GBUFFER_VELOCITY,
    GBUFFER_BLUR_VELOCITY,
    GBUFFER_REFLECTIVITY,
    GBUFFER_ALBEDO,
    SCENE_COLOUR,
    FINISH,
];

// The shadow maps (CM2, seam S0b; ruling R80). Unlike f1's targets these are not the surface's size: each is a
// persistent array whose size comes from the tier's shadow map size and whose layers come from the frame's lights,
// both given to its declaration ([`shadow_cascades`] and the rest), so a tier change or another light count remakes it
// (and loses what it held: a cache starts again). Their formats are those of Babylon's shadow generators, so the
// harness (H1) compares layer for layer.

/// The cascaded suns' depth: one layer a cascade of a cascaded light, light-major (layer `light * cascades +
/// cascade`, [`cascade_layer`]), `Depth32Float`. Drawn one layer at a time, kept across frames (the cascade cache
/// keeps a layer whose casters did not change), sampled as a `D2Array` with a comparison sampler (PCF, PCSS).
///
/// Babylon's path: each cascaded light's `CascadedShadowGenerator` makes a map of `numCascades` layers at `mapSize`
/// whose depth attachment is a `depth32float` array, the texture PCF and PCSS read
/// (`@babylonjs/core/Lights/Shadows/cascadedShadowGenerator.pure.js` 563 to 565, `createDepthStencilTexture`'s default
/// format 14, `TEXTUREFORMAT_DEPTH32_FLOAT`; at most `MAX_CASCADES_COUNT` 4, line 851); its size is the tier's map size,
/// at least 1024 for a directional light (`src/engine/render/babylon/lighting.ts` 137 to 143); cascades are drawn
/// into it per layer (`cascadeCache.ts`). Babylon also gives the map an `rgba16float` colour attachment that PCF and
/// PCSS never read: the core draws depth only (the hybrid's cascade pass does, `passes/cascades.rs`).
///
/// It also holds the frame's plain directional maps (task C18), a layer each after the cascades'
/// ([`shadow_cascades_with_plain`]): Babylon's `ShadowGenerator` of a directional light that is not cascaded makes a 2D
/// `depth32float` map of the same size rule (`lighting.ts`' `localShadowMapSize`: at least 1024), which PCF and PCSS read
/// as the cascades' are read; one array keeps the colour pass's bindings and the cascade pass's contract as they are.
pub const SHADOW_CASCADES: &str = "shadow.cascades";
/// The cascade cache's saved layers: what a layer's still casters drew, copied whole before movers are drawn over it
/// and copied back to restore it (R80), `Depth32Float` at the cascades' size, one layer a saved cascade.
///
/// Babylon's path: `src/engine/render/babylon/cascadeCopy.ts` (head: "a layer is saved by copying it whole (WebGPU
/// can't copy part of a depth texture)"; `copyTextureToTexture` into a texture of the map's own depth format, one a
/// layer movers enter). A separate resource rather than more layers of [`SHADOW_CASCADES`], so the cache can change how
/// many it keeps without remaking (and losing) the cascades.
pub const SHADOW_CASCADES_SAVED: &str = "shadow.cascades.saved";
// The local lights' maps (task D9s, rulings R162 and R107): **an array a kind**, projected depth in both, every map of a
// kind the tier's size (render_plan's `map_size`: half the tier's shadow map size for a spot map, a quarter for a point
// face, at least `LOCAL_MIN_SIZE`). One array a kind is one binding a kind in the frame's lighting group, whatever the
// lights are. Why arrays and not one atlas: WebGPU copies a depth texture only by whole subresource and a render pass
// loads or clears a whole attachment, so a light kept in a rectangle of a shared texture could not be cleared, saved or
// restored alone; a layer can.

/// The spot lights' maps: one layer a shadowed spot light, `Depth32Float`, kept across frames (a map whose casters did
/// not change keeps what it drew), sampled as a `D2Array` with a comparison sampler.
pub const SHADOW_SPOT: &str = "shadow.spot";
/// The point lights' faces: six layers a shadowed point light (cube `light`, faces in WebGPU's order, laid out as a
/// cube lookup reads them: [`super::Subresource::face`]), `Depth32Float` holding each face's projected depth, kept
/// across frames, sampled as a cube array.
pub const SHADOW_POINT: &str = "shadow.point";
/// The point faces' cache: what each face's still casters drew, copied in after they are drawn and copied back into a
/// face that has movers (R80), `Depth32Float`, as many layers as [`SHADOW_POINT`].
pub const SHADOW_POINT_SAVED: &str = "shadow.point.saved";

/// The cascaded lights a frame shadows at most (C17's widened scope: up to four cascaded suns).
pub const MAX_CASCADED_LIGHTS: u32 = 4;
/// The cascades of one light at most (Babylon's `CascadedShadowGenerator.MAX_CASCADES_COUNT`).
pub const MAX_CASCADES: u32 = 4;
/// A directional light's map is at least this wide (ADR 0719; `lighting.ts`'s `DIRECTIONAL_MIN_MAP`).
pub const CASCADE_MIN_SIZE: u32 = 1024;
/// A local light's map is at least this wide (`lighting.ts`'s `localShadowMapSize`).
pub const LOCAL_MIN_SIZE: u32 = 256;
/// The layers one kind's array holds at most: WebGPU's `maxTextureArrayLayers` that every device has (256), so 256
/// spot lights or 42 point lights. A light past it has no map (`passes/local_shadows.rs`, "Limits").
pub const LOCAL_LAYERS: u32 = 256;

/// The shadow maps' names with their formats, in the order the frame makes them.
pub const SHADOW_FORMATS: [(&str, TextureFormat); 5] = [
    (SHADOW_CASCADES, TextureFormat::Depth32Float),
    (SHADOW_CASCADES_SAVED, TextureFormat::Depth32Float),
    (SHADOW_SPOT, TextureFormat::Depth32Float),
    (SHADOW_POINT, TextureFormat::Depth32Float),
    (SHADOW_POINT_SAVED, TextureFormat::Depth32Float),
];

/// The uses a persistent shadow map is made with from its first frame: drawn, sampled, and copied both ways. Declared
/// up front because a texture whose uses grow is made again, and a persistent one would lose what it holds.
const SHADOW_USAGE: u32 = texture_usage::RENDER_ATTACHMENT
    | texture_usage::TEXTURE_BINDING
    | texture_usage::COPY_SRC
    | texture_usage::COPY_DST;

/// A persistent square shadow array, `size` wide, of `layers` layers (at least 1).
const fn shadow_array(size: u32, layers: u32) -> TextureDecl {
    let layers = if layers == 0 { 1 } else { layers };
    TextureDecl::fixed(TextureFormat::Depth32Float, size, size)
        .layers(layers)
        .usage(SHADOW_USAGE)
        .persistent()
}

/// A cascaded light's map width on a tier whose shadow map size is `map_size` (`Graphics` `SHADOW_MAP_SIZE`: 512 low
/// to 4096 ultra): at least [`CASCADE_MIN_SIZE`].
pub const fn cascade_size(map_size: u32) -> u32 {
    if map_size > CASCADE_MIN_SIZE {
        map_size
    } else {
        CASCADE_MIN_SIZE
    }
}

/// The width of a kind's local maps for the size `asked` the plan gives them: at least [`LOCAL_MIN_SIZE`].
const fn local_size(asked: u32) -> u32 {
    if asked > LOCAL_MIN_SIZE {
        asked
    } else {
        LOCAL_MIN_SIZE
    }
}

/// The layer of `cascade` of cascaded light `light` in [`SHADOW_CASCADES`], of a frame whose lights have `cascades`
/// cascades each.
pub const fn cascade_layer(light: u32, cascades: u32, cascade: u32) -> u32 {
    light * cascades + cascade
}

/// [`SHADOW_CASCADES`] for `lights` cascaded lights of `cascades` cascades each, on a tier whose shadow map size is
/// `map_size`.
pub const fn shadow_cascades(map_size: u32, lights: u32, cascades: u32) -> TextureDecl {
    shadow_array(
        cascade_size(map_size),
        lights * cascades,
    )
}

/// [`SHADOW_CASCADES`] of `cascade_layers` cascades' layers and `plain` plain directional maps' after them (task C18:
/// a directional light that is not cascaded this frame has one layer, `render_plan::shadows::cascade_layers` on), on a
/// tier whose shadow map size is `map_size`.
pub const fn shadow_cascades_with_plain(
    map_size: u32,
    cascade_layers: u32,
    plain: u32,
) -> TextureDecl {
    shadow_array(
        cascade_size(map_size),
        cascade_layers + plain,
    )
}

/// [`SHADOW_CASCADES_SAVED`] with room for `layers` saved cascades, at the cascades' size.
pub const fn shadow_cascades_saved(map_size: u32, layers: u32) -> TextureDecl {
    shadow_array(cascade_size(map_size), layers)
}

/// [`SHADOW_SPOT`] of `layers` layers (a layer a spot light) of maps `size` wide.
pub const fn shadow_spot(size: u32, layers: u32) -> TextureDecl {
    shadow_array(local_size(size), layers)
}

/// [`SHADOW_POINT`], or its cache [`SHADOW_POINT_SAVED`], of `layers` layers (six a point light) of faces `size` wide.
pub const fn shadow_point(size: u32, layers: u32) -> TextureDecl {
    shadow_array(local_size(size), layers)
}

/// The format `name` is made with, or `None` for a name that is not shared.
pub fn format(name: &str) -> Option<TextureFormat> {
    FORMATS
        .iter()
        .chain(SHADOW_FORMATS.iter())
        .find(|(shared, _)| *shared == name)
        .map(|&(_, format)| format)
}

#[cfg(test)]
mod tests {
    use super::super::declare::{Lifetime, Size};
    use super::*;

    #[test]
    fn every_shadow_name_is_distinct_from_every_other_name_and_has_its_prefix() {
        let names = ALL
            .iter()
            .chain(SHADOW_FORMATS.iter().map(|(name, _)| name));
        let all: [&str; 9 + SHADOW_FORMATS.len()] =
            core::array::from_fn(|at| *names.clone().nth(at).unwrap());
        for (at, name) in all.iter().enumerate() {
            assert!(all[..at].iter().all(|other| other != name), "{name} twice");
        }
        for (name, held) in SHADOW_FORMATS {
            assert!(name.starts_with("shadow."), "{name}");
            assert_eq!(format(name), Some(held));
        }
    }

    #[test]
    fn a_local_kind_is_one_array_of_projected_depth_and_a_faces_cache_is_like_it() {
        for size in [256u32, 512, 1024, 2048] {
            for decl in [shadow_spot(size, 12), shadow_point(size, 12)] {
                assert_eq!(
                    (decl.size, decl.layers, decl.format, decl.lifetime),
                    (
                        Size::Fixed {
                            width: size,
                            height: size
                        },
                        12,
                        TextureFormat::Depth32Float,
                        Lifetime::Persistent
                    )
                );
                assert_eq!(decl.usage, SHADOW_USAGE);
            }
        }
        // a face is copied whole into its cache, so both are of one format (WebGPU's rule)
        assert_eq!(format(SHADOW_POINT), format(SHADOW_POINT_SAVED));
        // nothing is narrower than the least a local map has
        assert_eq!(shadow_spot(64, 1).size, shadow_spot(LOCAL_MIN_SIZE, 1).size);
        // an array fits every device's layers: 256 spots or 42 point lights
        assert_eq!(LOCAL_LAYERS / 6, 42);
    }

    #[test]
    fn the_shadow_maps_take_babylons_sizes_from_the_tier_and_their_layers_from_the_lights() {
        // the tiers' map sizes (`SHADOW_MAP_SIZE`): low, medium, high, ultra
        assert_eq!(
            [512, 1024, 2048, 4096].map(cascade_size),
            [1024, 1024, 2048, 4096]
        );
        let cascades = shadow_cascades(2048, MAX_CASCADED_LIGHTS, MAX_CASCADES);
        assert_eq!(cascades.layers, 16);
        assert_eq!(
            cascades.size,
            Size::Fixed {
                width: 2048,
                height: 2048
            }
        );
        assert_eq!(cascades.format, TextureFormat::Depth32Float);
        assert_eq!(cascades.lifetime, Lifetime::Persistent);
        assert_eq!(cascades.usage, SHADOW_USAGE);
        assert_eq!(cascade_layer(2, 4, 1), 9);
        assert_eq!(
            shadow_spot(1, 0).layers,
            1,
            "an array of no lights is one layer"
        );
        assert_eq!(
            shadow_cascades_saved(512, 2).size,
            Size::Fixed {
                width: 1024,
                height: 1024
            }
        );
    }

    #[test]
    fn every_name_is_distinct_and_a_gbuffer_name_has_its_prefix() {
        for (at, name) in ALL.iter().enumerate() {
            assert!(!name.is_empty());
            assert!(ALL[..at].iter().all(|other| other != name), "{name} twice");
            assert!(
                !name.contains('.') || name.starts_with("gbuffer."),
                "{name}: only the G-buffer's outputs are grouped"
            );
        }
    }

    #[test]
    fn every_name_has_one_format_in_the_same_order() {
        for (at, name) in ALL.iter().enumerate() {
            assert_eq!(FORMATS[at].0, *name);
            assert_eq!(format(name), Some(FORMATS[at].1));
        }
        assert_eq!(format("not shared"), None);
    }
}
