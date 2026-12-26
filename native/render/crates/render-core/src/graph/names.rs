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

use render_device::TextureFormat;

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

/// The format `name` is made with, or `None` for a name that is not shared.
pub fn format(name: &str) -> Option<TextureFormat> {
    FORMATS
        .iter()
        .find(|(shared, _)| *shared == name)
        .map(|&(_, format)| format)
}

#[cfg(test)]
mod tests {
    use super::{format, ALL, FORMATS};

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
