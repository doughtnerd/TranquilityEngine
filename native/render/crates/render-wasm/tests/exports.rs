//! The exports as the host calls them, on the native build: what they answer before `core_init`, and the core's
//! lifetime. (Addresses mean nothing on a 64-bit host, so calls that read records through one are checked against
//! the built module instead: `native/render/tests/smoke.test.mjs`.)
//!
//! The module's core is one a thread, and each test here runs on its own.

use render_wasm::Status;

#[test]
fn before_core_init_a_status_says_so_and_an_address_or_a_count_is_zero() {
    let not_initialised = Status::NotInitialised.code();
    assert_eq!(render_wasm::scene_reserve(1, 64), not_initialised);
    assert_eq!(render_wasm::execute(), not_initialised);
    assert_eq!(render_wasm::execute_seam(0, 0), not_initialised);

    assert_eq!(render_wasm::plan(), 0);
    assert_eq!(render_wasm::arena_ptr(), 0);
    assert_eq!(render_wasm::table_column_ptr(1, 0), 0);
    assert_eq!(render_wasm::table_try_alloc(1), 0);
    assert_eq!(render_wasm::scene_create(0), 0);
    assert_eq!(render_wasm::results_ptr(), 0);
    assert_eq!(render_wasm::errors_ptr(), 0);
    assert_eq!(render_wasm::packet_pack(0, 0), 0);
    assert_eq!(render_wasm::diagnostics(0, 0), 0);

    // these have no result and must not fault
    render_wasm::table_free(1, 1);
    render_wasm::frame_open();
    render_wasm::results_ack(1);
    render_wasm::errors_ack(1);
    render_wasm::packet_apply(0, 0);
    assert_eq!(render_wasm::mesh_commit(1), 1, "refused nothing");
    render_wasm::core_dispose();
}

#[test]
fn the_static_blocks_are_there_without_a_core() {
    assert_ne!(render_wasm::panic_ptr(), 0);
    assert_ne!(render_wasm::args_ptr(), 0);
    assert_eq!(render_wasm::abi_version(), render_abi::ABI_VERSION);
}

#[test]
fn a_core_is_made_once_and_can_be_made_again_after_it_is_disposed() {
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    assert_eq!(
        render_wasm::core_init(0, 0),
        Status::AlreadyInitialised.code()
    );

    // with a core, the answers come from the stages: no device is attached, and no records were given
    assert_eq!(render_wasm::execute(), Status::NoDevice.code());
    assert_eq!(render_wasm::frame_begin(0, 0), Status::BadArgument.code());
    // the window opens with a core and without a frame, twice, and does not fault
    render_wasm::frame_open();
    render_wasm::frame_open();

    render_wasm::core_dispose();
    assert_eq!(render_wasm::execute(), Status::NotInitialised.code());
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    render_wasm::core_dispose();
}

#[test]
fn layout_revision_7s_exports_answer_what_not_built_answers() {
    // before a core: a status export says so, an address or a count is 0
    let not_initialised = Status::NotInitialised.code();
    assert_eq!(render_wasm::execute_group(1), not_initialised);
    assert_eq!(render_wasm::occlusion_geometry(1, 0), not_initialised);
    assert_eq!(render_wasm::occlusion_occluder(1, 0), not_initialised);
    assert_eq!(render_wasm::occlusion_block(0), not_initialised);
    assert_eq!(render_wasm::lights_block(0, 0), not_initialised);
    assert_eq!(render_wasm::local_casters(0), not_initialised);
    assert_eq!(render_wasm::seam_masks_ptr(), 0);
    assert_eq!(render_wasm::batch_writes(), 0);
    assert_eq!(render_wasm::batch_written(0, 0), 0);
    assert_eq!(render_wasm::skin_palette_ptr(), 0);

    // with a core: the stubs answer `NotImplemented` (the design's status for a body that does not exist yet), the
    // group call first wants a device, and the masks block waits for a `frame_begin` with a pass
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    let not_implemented = Status::NotImplemented.code();
    assert_eq!(render_wasm::execute_group(1), Status::NoDevice.code());
    // B25: the occlusion exports are built; a record at no address, or no block address, is refused
    assert_eq!(
        render_wasm::occlusion_geometry(1, 0),
        Status::BadArgument.code()
    );
    assert_eq!(
        render_wasm::occlusion_occluder(1, 0),
        Status::BadArgument.code()
    );
    assert_eq!(render_wasm::occlusion_block(0), Status::BadArgument.code());
    // B24: the light lists' reader is built; a null address is refused
    assert_eq!(render_wasm::lights_block(0, 0), Status::BadArgument.code());
    assert_eq!(render_wasm::local_casters(0), not_implemented);
    assert_eq!(render_wasm::seam_masks_ptr(), 0);
    assert_eq!(render_wasm::batch_writes(), 0);
    assert_eq!(render_wasm::skin_palette_ptr(), 0);
    render_wasm::core_dispose();
}

#[test]
fn a_texture_slot_is_released_inside_the_capacity_and_only_with_a_device() {
    // Layout revision 6, task B20: `seam_texture_release`'s statuses in the order they are decided.
    assert_eq!(
        render_wasm::seam_texture_release(1),
        Status::NotInitialised.code()
    );
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    // No `frame_begin` yet, so `Capacities.import_slots` is 0: the backend's default number of slots.
    let slots = render_wgpu::DEFAULT_IMPORT_SLOTS;
    assert_eq!(
        render_wasm::seam_texture_release(slots),
        Status::BadArgument.code(),
        "a slot at the capacity"
    );
    assert_eq!(
        render_wasm::seam_texture_release(u32::MAX),
        Status::BadArgument.code()
    );
    // inside it: refused only for want of a device (the slots are the device's)
    for slot in [0, 1, slots - 1] {
        assert_eq!(
            render_wasm::seam_texture_release(slot),
            Status::NoDevice.code()
        );
    }
    render_wasm::core_dispose();
}
