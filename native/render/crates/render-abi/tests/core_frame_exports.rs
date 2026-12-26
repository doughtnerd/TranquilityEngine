//! The core frame's exports (ADR 0834; seam T11 of `docs/plans/2026-12-core-frame.md`), through the crate's public
//! interface: declared last, each with its class, so the generated `EXPORT_CLASS` and `MAY_GROW` carry them. Exports
//! are not part of `ABI_VERSION` (the hash is of the layouts), so declaring them moved no table and no version: layout
//! revision 8 is task C16's.

use render_abi::exports::{Class, EXPORTS};

#[test]
fn the_core_frames_exports_are_declared_last_with_their_class() {
    let n = EXPORTS.len();
    let tail: Vec<(&str, Class)> = EXPORTS[n - 8..]
        .iter()
        .map(|e| (e.name, e.class))
        .collect();
    assert_eq!(
        tail,
        [
            ("execute_frame", Class::A2),
            ("present_surface_attach", Class::A2),
            ("present_surface_configure", Class::A2),
            ("present_surface_release", Class::A2),
            ("warm_request", Class::A1),
            ("warm_progress", Class::A0),
            ("draw_log", Class::A0),
            ("device_attach_null", Class::A2),
        ]
    );
}
