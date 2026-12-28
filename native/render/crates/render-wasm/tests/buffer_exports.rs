//! The host's buffers and their readbacks (CM3, seam S0b; `src/exports/buffers.rs`), through the exports themselves.
//! Run in both builds: `cargo test -p render-wasm` (the default build, which has no device on the host) and
//! `cargo test -p render-wasm --features null-device` (the null build).
//!
//! A native test cannot hand an export an address of its own memory (they are the module's 32-bit addresses), so the
//! bytes a write gives and a take hands over are the host's tests' through the null build of the module
//! (`src/engine/render/core/HostBuffers.test.ts`); here: the handles, what is refused, and when an answer waits
//! (`readback_take` with no room says how many bytes wait and takes nothing).

use render_wasm::Status;

/// `render_device::buffer_usage`'s bits (WebGPU's).
const COPY_SRC: u32 = 0x0004;
const COPY_DST: u32 = 0x0008;

#[test]
fn before_core_init_a_status_says_so_and_a_handle_or_a_count_is_zero() {
    let not_initialised = Status::NotInitialised.code();
    assert_eq!(render_wasm::buffer_alloc(64, COPY_SRC), 0);
    assert_eq!(render_wasm::buffer_stage(64), 0);
    assert_eq!(render_wasm::buffer_write(1, 0, 0, 0), not_initialised);
    assert_eq!(render_wasm::buffer_free(1), not_initialised);
    assert_eq!(render_wasm::readback_request(1, 0, 4, 0), not_initialised);
    assert_eq!(render_wasm::readback_take(0, 0), 0);
}

#[test]
fn without_a_device_no_buffer_is_made_and_nothing_is_asked() {
    assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
    assert_eq!(render_wasm::buffer_alloc(64, COPY_SRC | COPY_DST), 0);
    assert_eq!(
        render_wasm::buffer_write(1, 0, 0, 0),
        Status::NoDevice.code()
    );
    assert_eq!(
        render_wasm::readback_request(1, 0, 4, 0),
        Status::NoDevice.code()
    );
    assert_eq!(render_wasm::buffer_free(1), Status::BadArgument.code());
    assert_eq!(render_wasm::readback_take(0, 0), 0);
    // the staging block is the module's memory, with or without a device: on a 4-byte boundary, kept while it is
    // large enough, given back for a length of 0, refused past its most
    let block = render_wasm::buffer_stage(100);
    assert_ne!(block, 0);
    assert_eq!(block % 4, 0);
    assert_eq!(render_wasm::buffer_stage(40), block);
    assert_eq!(render_wasm::buffer_stage(0), 0);
    assert_eq!(
        render_wasm::buffer_stage(render_wasm::STAGE_BYTES_MOST + 1),
        0
    );
    render_wasm::core_dispose();
}

#[cfg(feature = "null-device")]
mod on_the_null_device {
    use super::*;
    use render_wasm::{
        BUFFER_REFUSED_FOR_GOOD, HOST_BUFFERS, HOST_BUFFER_BYTES_MOST, HOST_CHANNEL,
        READBACK_HEADER_BYTES,
    };

    const STORAGE: u32 = 0x0080;

    fn core() {
        assert_eq!(render_wasm::core_init(0, 0), Status::Ok.code());
        assert_eq!(render_wasm::device_attach_null(), Status::Ok.code());
    }

    /// One frame of the device: its poll, then its end (the hybrid frame's call, with nothing planned).
    fn frame() {
        assert_eq!(render_wasm::execute(), Status::Ok.code());
    }

    #[test]
    fn a_buffer_is_a_handle_until_it_is_freed_and_a_size_or_usage_that_is_not_one_is_refused() {
        core();
        let buffer = render_wasm::buffer_alloc(64, COPY_SRC | COPY_DST);
        assert_ne!(buffer, 0);
        for (bytes, usage) in [
            (0, COPY_SRC),                          // no bytes
            (6, COPY_SRC),                          // not on a 4-byte boundary
            (HOST_BUFFER_BYTES_MOST + 4, COPY_SRC), // past the most
            (64, 0),                                // no usage
            (64, COPY_SRC | 0x0001),                // a map bit: the device maps its own buffers only
        ] {
            // for good (FX29, Q38): no device can make it, however often it is asked
            assert_eq!(
                render_wasm::buffer_alloc(bytes, usage),
                BUFFER_REFUSED_FOR_GOOD,
                "{bytes} bytes, usage {usage:#x}"
            );
        }
        // the answer is no handle: nothing takes it for a buffer
        let bad = Status::BadArgument.code();
        assert_eq!(render_wasm::buffer_free(BUFFER_REFUSED_FOR_GOOD), bad);
        // a write with no bytes is inside the buffer; one outside, off a boundary, or with a null address is not
        assert_eq!(render_wasm::buffer_write(buffer, 60, 0, 0), Status::Ok.code());
        assert_eq!(render_wasm::buffer_write(buffer, 68, 0, 0), bad);
        assert_eq!(render_wasm::buffer_write(buffer, 2, 0, 0), bad);
        assert_eq!(render_wasm::buffer_write(buffer, 0, 0, 16), bad);
        assert_eq!(render_wasm::buffer_write(buffer + 1, 0, 0, 0), bad); // no such buffer
        assert_eq!(render_wasm::buffer_free(buffer), Status::Ok.code());
        assert_eq!(render_wasm::buffer_free(buffer), bad); // the handle is over
        assert_eq!(render_wasm::buffer_write(buffer, 0, 0, 0), bad);
        // the slot is used again under another handle: the old one stays dead
        let again = render_wasm::buffer_alloc(64, COPY_SRC);
        assert_ne!(again, 0);
        assert_ne!(again, buffer);
        assert_eq!(again & 0xFFFF, buffer & 0xFFFF);
        assert_eq!(render_wasm::readback_request(buffer, 0, 4, 0), bad);
        render_wasm::core_dispose();
    }

    #[test]
    fn a_write_needs_copy_dst_and_a_readback_needs_copy_src() {
        core();
        let storage = render_wasm::buffer_alloc(16, STORAGE);
        assert_ne!(storage, 0);
        let bad = Status::BadArgument.code();
        assert_eq!(render_wasm::buffer_write(storage, 0, 0, 0), bad);
        assert_eq!(render_wasm::readback_request(storage, 0, 16, 0), bad);
        assert_eq!(render_wasm::readback_take(0, 0), 0); // nothing was asked
        render_wasm::core_dispose();
    }

    #[test]
    fn the_buffers_live_at_once_have_a_most() {
        core();
        let mut handles = Vec::new();
        for _ in 0..HOST_BUFFERS {
            let buffer = render_wasm::buffer_alloc(4, COPY_SRC);
            assert_ne!(buffer, 0);
            handles.push(buffer);
        }
        assert_eq!(render_wasm::buffer_alloc(4, COPY_SRC), 0);
        assert_eq!(render_wasm::buffer_free(handles[7]), Status::Ok.code());
        assert_ne!(render_wasm::buffer_alloc(4, COPY_SRC), 0);
        render_wasm::core_dispose();
    }

    #[test]
    fn a_readback_is_asked_in_one_frame_and_waits_to_be_taken_in_a_later_one() {
        core();
        let buffer = render_wasm::buffer_alloc(64, COPY_SRC | COPY_DST);
        let bad = Status::BadArgument.code();
        assert_eq!(render_wasm::readback_request(buffer, 0, 68, 3), bad); // past the buffer's end
        assert_eq!(render_wasm::readback_request(buffer, 2, 4, 3), bad); // off a boundary
        assert_eq!(render_wasm::readback_request(buffer, 0, 0, 3), bad); // no bytes
        assert_eq!(
            render_wasm::readback_request(buffer, 0, 4, HOST_CHANNEL),
            bad
        ); // not a host's channel
        assert_eq!(
            render_wasm::readback_request(buffer, 16, 32, 3),
            Status::Ok.code()
        );
        // never answered in the call, nor by the frame it was asked in: the null device answers at the second poll
        assert_eq!(render_wasm::readback_take(0, 0), 0);
        frame();
        assert_eq!(render_wasm::readback_take(0, 0), 0);
        frame();
        let waits = READBACK_HEADER_BYTES + 32;
        assert_eq!(render_wasm::readback_take(0, 0), waits);
        // with no room it is not taken: it waits still, until 8 frames have ended since it was asked
        for _ in 0..5 {
            frame();
            assert_eq!(render_wasm::readback_take(0, 0), waits);
        }
        frame();
        assert_eq!(render_wasm::readback_take(0, 0), 0, "dropped, not kept for ever");
        render_wasm::core_dispose();
    }

    #[test]
    fn a_readback_is_dropped_with_its_buffer_and_with_its_device() {
        core();
        let buffer = render_wasm::buffer_alloc(16, COPY_SRC);
        let other = render_wasm::buffer_alloc(16, COPY_SRC);
        assert_eq!(render_wasm::readback_request(buffer, 0, 16, 1), Status::Ok.code());
        assert_eq!(render_wasm::readback_request(other, 0, 8, 2), Status::Ok.code());
        frame();
        frame();
        // the oldest first; freeing its buffer drops it though it was answered, and the next one is the oldest
        assert_eq!(render_wasm::readback_take(0, 0), READBACK_HEADER_BYTES + 16);
        assert_eq!(render_wasm::buffer_free(buffer), Status::Ok.code());
        assert_eq!(render_wasm::readback_take(0, 0), READBACK_HEADER_BYTES + 8);
        // a new device: the buffers of the one before are gone with their readbacks, and their handles are dead
        assert_eq!(render_wasm::device_attach_null(), Status::Ok.code());
        assert_eq!(render_wasm::readback_take(0, 0), 0);
        assert_eq!(
            render_wasm::readback_request(other, 0, 8, 2),
            Status::BadArgument.code()
        );
        assert_eq!(render_wasm::buffer_free(other), Status::BadArgument.code());
        assert_ne!(render_wasm::buffer_alloc(16, COPY_SRC), 0);
        render_wasm::core_dispose();
    }

    #[test]
    fn a_handle_of_a_replaced_device_never_names_a_buffer_of_the_next_one() {
        core();
        let bad = Status::BadArgument.code();
        let freed = render_wasm::buffer_alloc(16, COPY_SRC | COPY_DST);
        assert_eq!(render_wasm::buffer_free(freed), Status::Ok.code());
        let before = [
            render_wasm::buffer_alloc(16, COPY_SRC | COPY_DST),
            render_wasm::buffer_alloc(16, COPY_SRC | COPY_DST),
        ];
        // two devices in a row, each filling the slots again before the owners of the first hear of it
        let mut old = before.to_vec();
        for _ in 0..2 {
            assert_eq!(render_wasm::device_attach_null(), Status::Ok.code());
            let now = [
                render_wasm::buffer_alloc(16, COPY_SRC | COPY_DST),
                render_wasm::buffer_alloc(16, COPY_SRC | COPY_DST),
            ];
            for &handle in &old {
                assert!(!now.contains(&handle), "{handle:#x} is given out again");
                assert_eq!(render_wasm::buffer_write(handle, 0, 0, 0), bad);
                assert_eq!(render_wasm::readback_request(handle, 0, 16, 1), bad);
                assert_eq!(render_wasm::buffer_free(handle), bad);
            }
            // the buffers a late free of the old handles would have ended are live
            for handle in now {
                assert_eq!(
                    render_wasm::buffer_write(handle, 0, 0, 0),
                    Status::Ok.code()
                );
            }
            old.extend(now);
        }
        render_wasm::core_dispose();
    }

    #[test]
    fn every_readback_slot_in_use_refuses_the_next_request_until_one_is_over() {
        core();
        let buffer = render_wasm::buffer_alloc(16, COPY_SRC);
        let mut asked = 0;
        while render_wasm::readback_request(buffer, 0, 4, asked) == Status::Ok.code() {
            asked += 1;
            assert!(asked <= 64, "the device's slots have a most");
        }
        assert_eq!(asked, 16); // `render_device::readback::READBACK_SLOTS`
        assert_eq!(
            render_wasm::readback_request(buffer, 0, 4, asked),
            Status::MemoryRefused.code()
        );
        // every one unanswered and untaken is over 8 frames on: room again
        for _ in 0..10 {
            frame();
        }
        assert_eq!(render_wasm::readback_take(0, 0), 0);
        assert_eq!(
            render_wasm::readback_request(buffer, 0, 4, 0),
            Status::Ok.code()
        );
        render_wasm::core_dispose();
    }
}
