//! The core frame's exports (ADR 0834; seam T11 of `docs/plans/2026-12-core-frame.md`), through the crate's public
//! interface: declared last, each with its class, so the generated `EXPORT_CLASS` and `MAY_GROW` carry them. Exports
//! are not part of `ABI_VERSION` (the hash is of the layouts), so declaring them moved no table and no version: layout
//! revision 8 is task C16's, and its one export (`query_args_ptr`) comes after these (`revision8_additions.rs`).

use render_abi::exports::{Class, EXPORTS};

#[test]
fn the_core_frames_exports_are_declared_after_revision_7s_with_their_class() {
    let at = EXPORTS
        .iter()
        .position(|e| e.name == "execute_frame")
        .expect("execute_frame is declared");
    assert_eq!(
        EXPORTS[at - 1].name,
        "skin_palette_ptr",
        "revision 7's last export"
    );
    let tail: Vec<(&str, Class)> = EXPORTS[at..at + 8]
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
