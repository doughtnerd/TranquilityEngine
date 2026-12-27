//! The rings and the diagnostics record, as a host reads them (`api-and-models.md` section 3.6, ruling R45): each
//! ring's header at the address `results_ptr` or `errors_ptr` gives, in **bytes**, the records behind it read by the
//! rule `results.rs` states, and `results_ack` / `errors_ack`.

mod common;

use common::*;
use render_abi::{CoreConfig, Counters, Error, FrameDone, PassTime, RingHeader, WireRecord};
use render_core::results::{self, ERROR_RING_BYTES, RESULT_RING_BYTES, RING_DATA};
use render_core::{Capacities, Core, Status};

/// A ring's header, decoded from the address the export gives.
fn header(at: *mut u8) -> RingHeader {
    assert!(!at.is_null());
    // SAFETY: a ring starts with its header record.
    let bytes = unsafe { std::slice::from_raw_parts(at, RingHeader::STRIDE as usize) };
    RingHeader::decode(bytes).unwrap()
}

/// Reads a ring the way the host does: from `tail` to `head`, a zero opcode or fewer than 4 bytes before the end
/// meaning "continue at 0". Returns each record's opcode and bytes, oldest first.
fn read_ring(at: *mut u8) -> Vec<(u16, Vec<u8>)> {
    let RingHeader {
        head,
        mut tail,
        capacity,
        ..
    } = header(at);
    // SAFETY: the data is `capacity` bytes, `RING_DATA` bytes after the header.
    let data = unsafe { std::slice::from_raw_parts(at.add(RING_DATA as usize), capacity as usize) };
    let mut records = Vec::new();
    while tail != head {
        let at = tail as usize;
        let opcode = if capacity - tail < 4 {
            0
        } else {
            u16::from_le_bytes([data[at], data[at + 1]])
        };
        if opcode == 0 {
            tail = 0;
            continue;
        }
        let stride = render_abi::FAMILY
            .records
            .iter()
            .find(|record| record.opcode == opcode)
            .expect("a record of the render family")
            .stride;
        records.push((opcode, data[at..at + stride as usize].to_vec()));
        tail += stride;
        if tail == capacity {
            tail = 0;
        }
        assert!(tail < capacity, "a record was split across the end");
    }
    records
}

fn core_with(config: CoreConfig) -> Core {
    let mut core = Core::new(&config.encode(), clock).unwrap();
    assert_eq!(begin(&mut core, &Capacities::default(), 1), Status::Ok);
    core
}

fn pass_time(frame: u32) -> PassTime {
    PassTime {
        pass_name: 7,
        micros: 1000 + frame,
        frame,
    }
}

#[test]
fn the_rings_are_made_by_the_first_frame_at_the_configured_sizes() {
    let mut core = Core::new(&[], clock).unwrap();
    // no ring before the first `frame_begin`, and a record pushed then goes nowhere
    assert!(results::results_ptr(&mut core.frame.results).is_null());
    assert!(results::errors_ptr(&mut core.frame.results).is_null());
    assert!(!core.frame.results.push(&pass_time(0)));
    assert_eq!(core.config, CoreConfig::default());

    assert_eq!(begin(&mut core, &Capacities::default(), 1), Status::Ok);
    let ring = results::results_ptr(&mut core.frame.results);
    let errors = results::errors_ptr(&mut core.frame.results);
    // the defaults, in bytes; both empty
    assert_eq!(
        header(ring),
        RingHeader {
            head: 0,
            tail: 0,
            capacity: RESULT_RING_BYTES,
            lost: 0
        }
    );
    assert_eq!(header(errors).capacity, ERROR_RING_BYTES);
    // a later frame keeps them where they are
    assert_eq!(begin(&mut core, &Capacities::default(), 2), Status::Ok);
    assert_eq!(results::results_ptr(&mut core.frame.results), ring);

    // the configuration's sizes, kept on the core
    let config = CoreConfig {
        result_ring_bytes: 4096,
        error_ring_bytes: 1024,
        ..CoreConfig::default()
    };
    let mut core = core_with(config);
    assert_eq!(core.config, config);
    assert_eq!(
        header(results::results_ptr(&mut core.frame.results)).capacity,
        4096
    );
    assert_eq!(
        header(results::errors_ptr(&mut core.frame.results)).capacity,
        1024
    );
}

#[test]
fn the_host_reads_records_from_tail_to_head_and_acknowledges_them() {
    let mut core = core_with(CoreConfig::default());
    assert!(core.frame.results.push(&pass_time(1)));
    assert!(core.frame.results.push(&FrameDone {
        frame: 1,
        gpu_micros: 16_000
    }));
    assert!(core.frame.results.push(&pass_time(2)));

    let ring = results::results_ptr(&mut core.frame.results);
    // head is in bytes: the three records' strides
    assert_eq!(header(ring).head, 2 * PassTime::STRIDE + FrameDone::STRIDE);
    let records = read_ring(ring);
    assert_eq!(
        records
            .iter()
            .map(|(opcode, _)| *opcode)
            .collect::<Vec<_>>(),
        [PassTime::OPCODE, FrameDone::OPCODE, PassTime::OPCODE]
    );
    assert_eq!(PassTime::decode(&records[0].1).unwrap(), pass_time(1));
    assert_eq!(FrameDone::decode(&records[1].1).unwrap().gpu_micros, 16_000);
    assert_eq!(PassTime::decode(&records[2].1).unwrap(), pass_time(2));

    // two read: the tail moves past them, in bytes
    results::results_ack(&mut core.frame.results, 2);
    assert_eq!(header(ring).tail, PassTime::STRIDE + FrameDone::STRIDE);
    assert_eq!(read_ring(ring).len(), 1);
    // acknowledging more than there is empties the ring and stops there
    results::results_ack(&mut core.frame.results, 10);
    let empty = header(ring);
    assert_eq!(empty.head, empty.tail);
    assert_eq!(empty.lost, 0);
}

#[test]
fn a_full_results_ring_drops_its_oldest_records_and_never_splits_one() {
    let config = CoreConfig {
        result_ring_bytes: 256,
        ..CoreConfig::default()
    };
    let mut core = core_with(config);
    let ring = results::results_ptr(&mut core.frame.results);
    // records of two strides, far more than fit: the ring wraps many times
    let mut pushed = Vec::new();
    for frame in 0..500u32 {
        if frame % 3 == 0 {
            assert!(core.frame.results.push(&Counters {
                frame,
                kind: 1,
                values: [frame; 8],
            }));
        } else {
            assert!(core.frame.results.push(&pass_time(frame)));
        }
        pushed.push(frame);
        let records = read_ring(ring);
        // what is in the ring is the newest records, whole and in order
        let frames: Vec<u32> = records
            .iter()
            .map(|(opcode, bytes)| {
                if *opcode == Counters::OPCODE {
                    Counters::decode(bytes).unwrap().frame
                } else {
                    PassTime::decode(bytes).unwrap().frame
                }
            })
            .collect();
        assert_eq!(frames, pushed[pushed.len() - frames.len()..]);
        // and every record pushed is either in the ring or counted lost
        assert_eq!(
            header(ring).lost as usize + frames.len(),
            pushed.len(),
            "after {frame}"
        );
    }
    assert!(header(ring).lost > 400);
    assert_eq!(diagnostics(&mut core).results_lost, header(ring).lost);
}

#[test]
fn a_full_error_ring_keeps_its_first_errors_and_counts_the_rest() {
    let config = CoreConfig {
        error_ring_bytes: 256,
        ..CoreConfig::default()
    };
    let mut core = core_with(config);
    let ring = results::errors_ptr(&mut core.frame.results);
    let error = |code: u16| Error {
        severity: 2,
        code,
        text_id: 9,
        arg: u32::from(code),
    };
    let mut kept = 0;
    while core.frame.results.push_error(&error(kept)) {
        kept += 1;
    }
    assert!(kept > 4, "a 256-byte ring holds several errors");
    for code in 0..10 {
        assert!(!core.frame.results.push_error(&error(1000 + code)));
    }
    // the first errors are the ones that stayed; the eleven that did not fit are counted
    let records = read_ring(ring);
    let codes: Vec<u16> = records
        .iter()
        .map(|(_, bytes)| Error::decode(bytes).unwrap().code)
        .collect();
    assert_eq!(codes, (0..kept).collect::<Vec<_>>());
    assert_eq!(header(ring).lost, 11);
    assert_eq!(diagnostics(&mut core).errors_lost, 11);
    // every one of them was reported, kept or lost (layout revision 12): what a host that shows a code once counts by
    assert_eq!(
        diagnostics(&mut core).errors_reported,
        u32::from(kept) + 11
    );

    // once the host has read some there is room again
    results::errors_ack(&mut core.frame.results, 3);
    assert!(core.frame.results.push_error(&error(77)));
    assert_eq!(
        diagnostics(&mut core).errors_reported,
        u32::from(kept) + 12
    );
    let codes: Vec<u16> = read_ring(ring)
        .iter()
        .map(|(_, bytes)| Error::decode(bytes).unwrap().code)
        .collect();
    assert_eq!(codes.first(), Some(&3));
    assert_eq!(codes.last(), Some(&77));
}

#[test]
fn diagnostics_is_one_record_and_needs_room_for_it() {
    let mut core = core();
    let mut short = [0u8; 16];
    assert_eq!(results::diagnostics(&mut core, &mut short), 0);
    let record = diagnostics(&mut core);
    assert_eq!(record.rows_live, [0; 16]);
    assert_eq!(record.memory_bytes, 0);
    assert_eq!(record.grow_count, 0);

    // the rows the last frame used, by table id, for the tables that have no handles
    let capacities = Capacities {
        views: 4,
        passes: 8,
        cascades: 4,
        vis_slots: 10,
        ..Capacities::default()
    };
    let settings = render_core::FrameSettings {
        frame: 1,
        view_count: 2,
        pass_count: 5,
        cascade_count: 3,
        ..Default::default()
    };
    assert_eq!(
        render_core::frame::frame_begin(&mut core, &capacities, &settings),
        Status::Ok
    );
    render_core::frame::plan(&mut core);
    let record = diagnostics(&mut core);
    assert_eq!(record.rows_live[6..10], [20, 2, 5, 3]);
    // the rings and the tables are counted
    assert!(record.memory_bytes >= RESULT_RING_BYTES + ERROR_RING_BYTES);
    assert!(record.grow_count >= 2);
}
