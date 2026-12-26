//! The readback ring every backend shares (CM3, seam S0b), through its own interface: a slot is claimed, on its way
//! once its encoder is submitted, readable once answered, free once taken; a readback given up while the platform
//! still maps its buffer keeps the slot until the platform answers; ids of ended readbacks name nothing; and the
//! rules a buffer copy, an indirect call and a readback are checked by.

use render_device::readback::{
    ReadbackRing, READBACK_BYTES_MOST, READBACK_KEEP_FRAMES, READBACK_SLOTS,
};
use render_device::{
    buffer_usage, indirect_check, shader_stage, storage_binding_valid, BindingType, BufferCopy,
    BufferId, BufferShape, DeviceError, EncoderId, ReadbackDesc, ReadbackState,
    DISPATCH_INDIRECT_BYTES, DRAW_INDEXED_INDIRECT_BYTES, DRAW_INDIRECT_BYTES,
};

fn desc(source: u32, frame: u32) -> ReadbackDesc {
    ReadbackDesc {
        source: BufferId(source),
        offset: 0,
        size: 64,
        channel: 3,
        frame,
    }
}

const ENCODER: EncoderId = EncoderId(11);

/// Claims a free slot for a readback of buffer `source`.
fn request(ring: &mut ReadbackRing, source: u32, frame: u32) -> (usize, render_device::ReadbackId) {
    let slot = ring.free_slot().unwrap();
    (slot, ring.request(slot, ENCODER, &desc(source, frame)))
}

#[test]
fn a_readback_goes_from_recorded_to_in_flight_to_ready_to_free() {
    let mut ring = ReadbackRing::new();
    let (slot, id) = request(&mut ring, 5, 9);
    assert!(!id.is_null());
    assert_eq!(ring.state(id), ReadbackState::Pending);
    assert!(!ring.in_flight(slot));
    assert_eq!(ring.next(), None);

    // Another encoder's submit leaves it recorded.
    let mut mapped = Vec::new();
    ring.submitted(EncoderId(12), |slot, _| mapped.push(slot));
    assert!(mapped.is_empty());
    ring.submitted(ENCODER, |slot, _| mapped.push(slot));
    assert_eq!(mapped, [slot]);
    assert!(ring.in_flight(slot));
    assert_eq!(ring.state(id), ReadbackState::Pending);
    assert_eq!(ring.take(id), None);

    assert!(ring.answered(slot));
    assert_eq!(ring.state(id), ReadbackState::Ready);
    let next = ring.next().unwrap();
    assert_eq!((next.id, next.channel, next.frame, next.size), (id, 3, 9, 64));
    assert_eq!(ring.desc(slot).source, BufferId(5));
    assert_eq!(ring.take(id), Some(slot));
    assert_eq!(ring.state(id), ReadbackState::Gone);
    assert_eq!(ring.take(id), None);
    assert_eq!(ring.dropped(), 0);

    // The slot's next readback has another id.
    let (again, other) = request(&mut ring, 5, 10);
    assert_eq!(again, slot);
    assert_ne!(other, id);
    assert_eq!(ring.state(id), ReadbackState::Gone);
}

#[test]
fn a_readback_given_up_while_it_is_mapped_keeps_its_slot_until_the_platform_answers() {
    let mut ring = ReadbackRing::new();
    let (slot, id) = request(&mut ring, 5, 0);
    ring.submitted(ENCODER, |_, _| {});
    ring.source_destroyed(BufferId(5));
    assert_eq!(ring.state(id), ReadbackState::Gone);
    assert_eq!(ring.dropped(), 1);
    // The platform is still mapping the slot's buffer: it is not handed to another readback.
    assert!(ring.in_flight(slot));
    assert_ne!(ring.free_slot(), Some(slot));
    // The answer is not wanted, and frees the slot.
    assert!(!ring.answered(slot));
    assert!(!ring.in_flight(slot));
    assert_eq!(ring.free_slot(), Some(slot));
    assert_eq!(ring.next(), None);

    // One the platform refuses is dropped; one cancelled is not counted.
    let (slot, id) = request(&mut ring, 6, 0);
    ring.submitted(ENCODER, |_, _| {});
    ring.failed(slot);
    assert_eq!(ring.state(id), ReadbackState::Gone);
    assert_eq!(ring.dropped(), 2);
    let (_, id) = request(&mut ring, 6, 0);
    ring.cancel(id);
    assert_eq!(ring.state(id), ReadbackState::Gone);
    assert_eq!(ring.dropped(), 2);
}

#[test]
fn a_readback_is_dropped_keep_frames_after_its_request_answered_or_not() {
    let mut ring = ReadbackRing::new();
    let (answered_slot, answered) = request(&mut ring, 1, 0);
    let (_, pending) = request(&mut ring, 2, 0);
    ring.submitted(ENCODER, |_, _| {});
    assert!(ring.answered(answered_slot));
    for _ in 1..READBACK_KEEP_FRAMES {
        ring.frame_end();
    }
    assert_eq!(ring.state(answered), ReadbackState::Ready);
    assert_eq!(ring.state(pending), ReadbackState::Pending);
    ring.frame_end();
    assert_eq!(ring.state(answered), ReadbackState::Gone);
    assert_eq!(ring.state(pending), ReadbackState::Gone);
    assert_eq!(ring.dropped(), 2);
    assert_eq!(ring.next(), None);
}

#[test]
fn every_slot_can_be_alive_at_once_and_no_more() {
    let mut ring = ReadbackRing::new();
    let ids: Vec<_> = (0..READBACK_SLOTS)
        .map(|at| request(&mut ring, at as u32 + 1, at as u32).1)
        .collect();
    assert_eq!(ring.free_slot(), None);
    ring.submitted(ENCODER, |_, _| {});
    // Answered in reverse: handed out in the order asked.
    for slot in (0..READBACK_SLOTS).rev() {
        assert!(ring.answered(slot));
    }
    for (at, &id) in ids.iter().enumerate() {
        let next = ring.next().unwrap();
        assert_eq!((next.id, next.frame), (id, at as u32));
        ring.take(id).unwrap();
    }
    ring.clear();
    assert_eq!(ring.free_slot(), Some(0));
}

#[test]
fn each_range_of_channels_takes_its_own_answers_oldest_first() {
    let mut ring = ReadbackRing::new();
    let mut ask = |ring: &mut ReadbackRing, channel: u32| {
        let slot = ring.free_slot().unwrap();
        let id = ring.request(
            slot,
            ENCODER,
            &ReadbackDesc {
                channel,
                ..desc(1, 0)
            },
        );
        (slot, id)
    };
    // Asked in this order: a pass's, a host's, a pass's, a host's.
    let asked = [7, 0x8000_0001, 9, 0x8000_0000].map(|channel| ask(&mut ring, channel));
    ring.submitted(ENCODER, |_, _| {});
    assert_eq!(ring.next_in(0x8000_0000, u32::MAX), None); // none answered yet
    for (slot, _) in asked {
        assert!(ring.answered(slot));
    }
    // The host's range does not wait behind the pass's answer asked before it, nor the pass's behind the host's.
    let host = ring.next_in(0x8000_0000, u32::MAX).unwrap();
    assert_eq!((host.id, host.channel), (asked[1].1, 0x8000_0001));
    assert_eq!(ring.next().unwrap().id, asked[0].1);
    ring.take(host.id).unwrap();
    assert_eq!(ring.next_in(0x8000_0000, u32::MAX).unwrap().id, asked[3].1);
    assert_eq!(ring.next_in(0, 0x7FFF_FFFF).unwrap().id, asked[0].1);
    // One channel alone, and a range nothing was asked under.
    assert_eq!(ring.next_in(9, 9).unwrap().id, asked[2].1);
    assert_eq!(ring.next_in(10, 0x7FFF_FFFF), None);
}

#[test]
fn a_buffer_copy_an_indirect_call_and_a_readback_are_checked_as_webgpu_checks_them() {
    let shape = |size, usage| BufferShape { size, usage };
    let source = shape(64, buffer_usage::COPY_SRC);
    let destination = shape(32, buffer_usage::COPY_DST);
    let copy = |source_offset, destination_offset, size| BufferCopy {
        source: BufferId(1),
        source_offset,
        destination: BufferId(2),
        destination_offset,
        size,
    };
    assert_eq!(copy(32, 0, 32).check(&source, &destination), Ok(()));
    for refused in [
        copy(0, 0, 0),
        copy(0, 0, 6),
        copy(2, 0, 4),
        copy(0, 2, 4),
        copy(36, 0, 32),
        copy(0, 4, 32),
        copy(u64::MAX - 3, 0, 8),
    ] {
        assert_eq!(
            refused.check(&source, &destination),
            Err(DeviceError::BadDescriptor),
            "{refused:?}"
        );
    }
    // The usages the wrong way round, and a copy onto the same buffer.
    assert_eq!(
        copy(0, 0, 4).check(&destination, &source),
        Err(DeviceError::BadDescriptor)
    );
    let both = shape(64, buffer_usage::COPY_SRC | buffer_usage::COPY_DST);
    let onto_itself = BufferCopy {
        destination: BufferId(1),
        ..copy(0, 32, 4)
    };
    assert_eq!(
        onto_itself.check(&both, &both),
        Err(DeviceError::BadDescriptor)
    );

    let args = shape(40, buffer_usage::INDIRECT);
    assert_eq!(indirect_check(&args, 24, DRAW_INDIRECT_BYTES), Ok(()));
    assert_eq!(indirect_check(&args, 20, DRAW_INDEXED_INDIRECT_BYTES), Ok(()));
    assert_eq!(indirect_check(&args, 28, DISPATCH_INDIRECT_BYTES), Ok(()));
    for (offset, bytes) in [
        (28, DRAW_INDIRECT_BYTES),
        (24, DRAW_INDEXED_INDIRECT_BYTES),
        (32, DISPATCH_INDIRECT_BYTES),
        (2, DISPATCH_INDIRECT_BYTES),
    ] {
        assert_eq!(
            indirect_check(&args, offset, bytes),
            Err(DeviceError::BadDescriptor),
            "offset {offset}, {bytes} bytes"
        );
    }
    assert_eq!(
        indirect_check(&shape(40, buffer_usage::STORAGE), 0, DRAW_INDIRECT_BYTES),
        Err(DeviceError::BadDescriptor)
    );

    let read = |offset, size| ReadbackDesc {
        source: BufferId(1),
        offset,
        size,
        channel: 0,
        frame: 0,
    };
    assert_eq!(read(0, 64).check(&source), Ok(()));
    assert_eq!(read(60, 4).check(&source), Ok(()));
    for refused in [read(0, 0), read(0, 68), read(2, 4), read(0, 2)] {
        assert_eq!(
            refused.check(&source),
            Err(DeviceError::BadDescriptor),
            "{refused:?}"
        );
    }
    assert_eq!(
        read(0, 4).check(&destination),
        Err(DeviceError::BadDescriptor)
    );
    let huge = shape(READBACK_BYTES_MOST * 2, buffer_usage::COPY_SRC);
    assert_eq!(read(0, READBACK_BYTES_MOST).check(&huge), Ok(()));
    assert_eq!(
        read(0, READBACK_BYTES_MOST + 4).check(&huge),
        Err(DeviceError::BadDescriptor)
    );
}

#[test]
fn a_read_write_storage_buffer_is_seen_from_the_fragment_and_compute_stages_only() {
    let storage = |read_only| BindingType::StorageBuffer {
        read_only,
        dynamic_offset: false,
        min_size: 0,
    };
    let all = shader_stage::VERTEX | shader_stage::FRAGMENT | shader_stage::COMPUTE;
    assert!(storage_binding_valid(&storage(true), all));
    assert!(storage_binding_valid(
        &storage(false),
        shader_stage::FRAGMENT | shader_stage::COMPUTE
    ));
    assert!(!storage_binding_valid(&storage(false), shader_stage::VERTEX));
    assert!(!storage_binding_valid(&storage(false), all));
    let uniform = BindingType::UniformBuffer {
        dynamic_offset: false,
        min_size: 0,
    };
    assert!(storage_binding_valid(&uniform, all));
}
