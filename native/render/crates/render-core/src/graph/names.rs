//! The names of the resources f1's passes share through the frame graph (seam T14; frozen with their formats by seam
//! T17 at C6's merge, `docs/plans/2026-12-core-frame.md` section 8). A pass declares what it writes and reads by these
//! names, so the geometry, colour, tone-map and present passes never read each other's code.
//!
//! **Names only.** The formats, sizes and usages are T17's (a table in `core-frame.md` §3, then constants here). The
//! G-buffer's outputs are the geometry outputs `layouts.md` names in the view row's `geometry_targets` (view depth,
//! normals, linear velocity, blur velocity, reflectivity, albedo); which of them a frame makes is the view's.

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

#[cfg(test)]
mod tests {
    use super::ALL;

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
}
