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
/// Packed texels a pixel, `Rgba32Uint` (a 2D array): the resolved decals, a virtual map's local mask.
pub const SCREEN_BITS: &str = "lighting.screen_bits";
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
// The local lights' maps (task C20, ruling R101 read with R107): **an array a size class.** Each shadowed spot or point
// light's map is the size the plan wrote in its cascade view rows (`map_size`: the light's own `shadow_size_log2`, else
// the tier's map size; a spot map half of it, a point face a quarter, at least `LOCAL_MIN_SIZE`, render_plan's
// `map_size`), so the sizes are powers of two. Each power of two from `LOCAL_MIN_SIZE` to the kind's largest is a size
// class with arrays of its own, a layer a spot light or six a point light: [`local_class`] says a size's class,
// [`class_size`] a class's size. Why arrays and not one atlas: WebGPU copies a depth texture only by whole subresource
// and a render pass loads or clears a whole attachment, so a light kept in a rectangle of a shared texture could not be
// cleared, saved or restored alone; a layer can. Godot's positional shadow atlas does the same in one texture (four
// quadrants, each cut into cells of one size, a light given the cell size nearest what it asks for and a smaller one
// when its quadrant is full), and Unreal gives each point light a cube of its own resolution; the classes are those
// cells, as layers (`passes/local_shadows.rs`' notes, "Sizes", say what is from documentation and what from memory).

/// The spot lights' maps, a name a size class (`shadow.spot.<size>`): one layer a shadowed spot light of the class,
/// `Depth32Float`, kept across frames (a map whose casters did not change keeps what it drew), sampled as a `D2Array`
/// with a comparison sampler.
///
/// Babylon's path: a spot light's `ShadowGenerator` (PCF or PCSS, `shadowPasses.ts` `shadowFilter`) makes a 2D map
/// whose depth attachment, `depth32float`, is what those filters read (`@babylonjs/core/Lights/Shadows/
/// shadowGenerator.js` 693 to 694); its size is `localShadowMapSize` (`lighting.ts` 137 to 140: `max(256, mapSize / 2)`).
pub const SHADOW_SPOT: [&str; SPOT_CLASSES] = [
    "shadow.spot.256",
    "shadow.spot.512",
    "shadow.spot.1024",
    "shadow.spot.2048",
];
/// The point lights' faces, a name a size class (`shadow.point.<size>`): six layers a shadowed point light of the class
/// (cube `light`, faces in WebGPU's order: [`super::Subresource::face`]), `Rgba16Float` holding the distance metric in
/// red, kept across frames, sampled as a cube (`Subresource::cube`) or a cube array.
///
/// Babylon's path: a point light's `ShadowGenerator` makes a cube render target of its texture type, half float first
/// (`shadowGenerator.js` 659 to 663: `textureHalfFloatRender` and linear filtering, which WebGPU has), RGBA (the engine
/// never asks for the red format, line 693), filtered by Poisson or not at all, which read the distance it holds
/// (`clusterShadows.ts` 150 to 152, `localShadows.ts`: "a point light's distance cube", "in half float"); its size is
/// `max(256, mapSize / 4)` (`lighting.ts` 138).
pub const SHADOW_POINT: [&str; POINT_CLASSES] =
    ["shadow.point.256", "shadow.point.512", "shadow.point.1024"];
/// The depth buffer a point light's face of a class is drawn with (the distances it keeps are in [`SHADOW_POINT`]),
/// `Depth32Float` at the class's size, one layer, alive for the frame: cleared at each face's draw, never read after.
///
/// Babylon's path: the cube's `depth32float` depth-stencil texture (`shadowGenerator.js` 694), which nothing samples
/// for these filters; a face's movers are drawn over the cache blended by the minimum, "so no depth buffer needs
/// restoring" (`localShadows.ts` head).
pub const SHADOW_POINT_DEPTH: [&str; POINT_CLASSES] = [
    "shadow.point.256.depth",
    "shadow.point.512.depth",
    "shadow.point.1024.depth",
];
/// The point faces' cache of a class: what each face's still casters drew, copied in after they are drawn and copied
/// back into a face that has movers (R80), `Rgba16Float`, as many layers as the class's [`SHADOW_POINT`].
///
/// Babylon's path: the cache cube `${map.name}_static` of the map's own type and format (`localShadows.ts` 391 to 400),
/// written face by face by a draw (`cubeFaceCopy.ts`), which a whole-layer copy replaces here (same format, size and
/// face order).
pub const SHADOW_POINT_SAVED: [&str; POINT_CLASSES] = [
    "shadow.point.256.saved",
    "shadow.point.512.saved",
    "shadow.point.1024.saved",
];

/// The cascaded lights a frame shadows at most (C17's widened scope: up to four cascaded suns).
pub const MAX_CASCADED_LIGHTS: u32 = 4;
/// The cascades of one light at most (Babylon's `CascadedShadowGenerator.MAX_CASCADES_COUNT`).
pub const MAX_CASCADES: u32 = 4;
/// A directional light's map is at least this wide (ADR 0719; `lighting.ts`'s `DIRECTIONAL_MIN_MAP`).
pub const CASCADE_MIN_SIZE: u32 = 1024;
/// A local light's map is at least this wide (`lighting.ts`'s `localShadowMapSize`): the smallest size class.
pub const LOCAL_MIN_SIZE: u32 = 256;
/// The spot maps' size classes: 256, 512, 1024 and 2048 (the largest a tier gives a spot light: ultra's 4096 halved).
/// A spot light that asks for more is drawn at 2048, and the pass says so (`passes/local_shadows.rs`, "Limits").
pub const SPOT_CLASSES: usize = 4;
/// The point faces' size classes: 256, 512 and 1024 (the largest a tier gives a point light: ultra's 4096 quartered;
/// a point light of 2048 would hold 6 × 2048² half-float RGBA texels, 192 MiB, and as much again in its cache).
pub const POINT_CLASSES: usize = 3;
/// The layers one class's array holds at most: WebGPU's `maxTextureArrayLayers` that every device has (256), so 256
/// spot lights or 42 point lights a class. A light past it takes the next smaller class with room, or none (the pass's
/// notes, "Limits").
pub const LOCAL_LAYERS: u32 = 256;

/// The shadow maps' names with their formats, in the order the frame makes them (a local kind's classes smallest
/// first).
pub const SHADOW_FORMATS: [(&str, TextureFormat); 2 + SPOT_CLASSES + 3 * POINT_CLASSES] = [
    (SHADOW_CASCADES, TextureFormat::Depth32Float),
    (SHADOW_CASCADES_SAVED, TextureFormat::Depth32Float),
    (SHADOW_SPOT[0], TextureFormat::Depth32Float),
    (SHADOW_SPOT[1], TextureFormat::Depth32Float),
    (SHADOW_SPOT[2], TextureFormat::Depth32Float),
    (SHADOW_SPOT[3], TextureFormat::Depth32Float),
    (SHADOW_POINT[0], TextureFormat::Rgba16Float),
    (SHADOW_POINT[1], TextureFormat::Rgba16Float),
    (SHADOW_POINT[2], TextureFormat::Rgba16Float),
    (SHADOW_POINT_DEPTH[0], TextureFormat::Depth32Float),
    (SHADOW_POINT_DEPTH[1], TextureFormat::Depth32Float),
    (SHADOW_POINT_DEPTH[2], TextureFormat::Depth32Float),
    (SHADOW_POINT_SAVED[0], TextureFormat::Rgba16Float),
    (SHADOW_POINT_SAVED[1], TextureFormat::Rgba16Float),
    (SHADOW_POINT_SAVED[2], TextureFormat::Rgba16Float),
];

/// The uses a persistent shadow map is made with from its first frame: drawn, sampled, and copied both ways. Declared
/// up front because a texture whose uses grow is made again, and a persistent one would lose what it holds.
const SHADOW_USAGE: u32 = texture_usage::RENDER_ATTACHMENT
    | texture_usage::TEXTURE_BINDING
    | texture_usage::COPY_SRC
    | texture_usage::COPY_DST;

/// A persistent square shadow array of `format`, `size` wide, of `layers` layers (at least 1).
const fn shadow_array(format: TextureFormat, size: u32, layers: u32) -> TextureDecl {
    let layers = if layers == 0 { 1 } else { layers };
    TextureDecl::fixed(format, size, size)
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

/// The size class of a local map `size` texels wide, before its kind's largest class: the power of two at or below it,
/// counted from [`LOCAL_MIN_SIZE`] (0 for 256 and anything smaller, 1 for 512, …). The plan's sizes are powers of two;
/// one that is not is drawn at the class below it.
pub const fn local_class(size: u32) -> usize {
    if size <= LOCAL_MIN_SIZE {
        0
    } else {
        (size.ilog2() - LOCAL_MIN_SIZE.ilog2()) as usize
    }
}

/// The width of a local map of size class `class` ([`local_class`]).
pub const fn class_size(class: usize) -> u32 {
    LOCAL_MIN_SIZE << class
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
        TextureFormat::Depth32Float,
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
        TextureFormat::Depth32Float,
        cascade_size(map_size),
        cascade_layers + plain,
    )
}

/// [`SHADOW_CASCADES_SAVED`] with room for `layers` saved cascades, at the cascades' size.
pub const fn shadow_cascades_saved(map_size: u32, layers: u32) -> TextureDecl {
    shadow_array(TextureFormat::Depth32Float, cascade_size(map_size), layers)
}

/// Size class `class`'s [`SHADOW_SPOT`] of `layers` layers (a layer a spot light).
pub const fn shadow_spot(class: usize, layers: u32) -> TextureDecl {
    shadow_array(TextureFormat::Depth32Float, class_size(class), layers)
}

/// Size class `class`'s [`SHADOW_POINT`] of `layers` layers (six a point light).
pub const fn shadow_point(class: usize, layers: u32) -> TextureDecl {
    shadow_array(TextureFormat::Rgba16Float, class_size(class), layers)
}

/// Size class `class`'s [`SHADOW_POINT_DEPTH`]: one layer at the class's size, for the frame.
pub const fn shadow_point_depth(class: usize) -> TextureDecl {
    let size = class_size(class);
    TextureDecl::fixed(TextureFormat::Depth32Float, size, size)
}

/// Size class `class`'s [`SHADOW_POINT_SAVED`] of `layers` layers, as many as its [`SHADOW_POINT`].
pub const fn shadow_point_saved(class: usize, layers: u32) -> TextureDecl {
    shadow_array(TextureFormat::Rgba16Float, class_size(class), layers)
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
    fn a_local_size_class_is_a_power_of_two_from_256_and_each_class_names_its_size() {
        assert_eq!(
            [1, 255, 256, 511, 512, 1024, 2048, 4096, 32768].map(local_class),
            [0, 0, 0, 0, 1, 2, 3, 4, 7]
        );
        for class in 0..SPOT_CLASSES {
            let size = class_size(class);
            assert_eq!(local_class(size), class);
            assert_eq!(
                SHADOW_SPOT[class],
                alloc::format!("shadow.spot.{size}").as_str()
            );
            let spot = shadow_spot(class, 3);
            assert_eq!(
                (spot.size, spot.layers, spot.format, spot.lifetime),
                (
                    Size::Fixed {
                        width: size,
                        height: size
                    },
                    3,
                    TextureFormat::Depth32Float,
                    Lifetime::Persistent
                )
            );
        }
        assert_eq!(class_size(SPOT_CLASSES - 1), 2048);
        for class in 0..POINT_CLASSES {
            let size = class_size(class);
            let square = Size::Fixed {
                width: size,
                height: size,
            };
            assert_eq!(
                SHADOW_POINT[class],
                alloc::format!("shadow.point.{size}").as_str()
            );
            assert_eq!(
                SHADOW_POINT_SAVED[class],
                alloc::format!("shadow.point.{size}.saved").as_str()
            );
            assert_eq!(
                SHADOW_POINT_DEPTH[class],
                alloc::format!("shadow.point.{size}.depth").as_str()
            );
            for decl in [shadow_point(class, 12), shadow_point_saved(class, 12)] {
                assert_eq!(
                    (decl.size, decl.layers, decl.format, decl.lifetime),
                    (square, 12, TextureFormat::Rgba16Float, Lifetime::Persistent)
                );
            }
            let depth = shadow_point_depth(class);
            assert_eq!(
                (depth.size, depth.layers, depth.lifetime),
                (square, 1, Lifetime::Frame)
            );
        }
        assert_eq!(class_size(POINT_CLASSES - 1), 1024);
        // a class's array fits every device's layers: 256 spots or 42 point lights
        assert_eq!(LOCAL_LAYERS / 6, 42);
    }

    #[test]
    fn the_shadow_maps_take_babylons_sizes_from_the_tier_and_their_layers_from_the_lights() {
        // the tiers' map sizes (`SHADOW_MAP_SIZE`): low, medium, high, ultra
        assert_eq!(
            [512, 1024, 2048, 4096].map(cascade_size),
            [1024, 1024, 2048, 4096]
        );
        // the tiers' local sizes (half for a spot, a quarter for a point face, at least 256: the plan's) each have a
        // class of their own
        for map_size in [512u32, 1024, 2048, 4096] {
            let spot = (map_size / 2).max(LOCAL_MIN_SIZE);
            let point = (map_size / 4).max(LOCAL_MIN_SIZE);
            assert_eq!(class_size(local_class(spot)), spot);
            assert!(local_class(spot) < SPOT_CLASSES);
            assert_eq!(class_size(local_class(point)), point);
            assert!(local_class(point) < POINT_CLASSES);
        }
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
