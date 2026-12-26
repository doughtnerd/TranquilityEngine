//! The page's staging store through the calls a host makes (`scene_reserve`, `table_capacity`, `table_column_ptr`,
//! the handles, the log, `frame_open`, `packet_pack`): every table of the family is there, its columns sit where
//! `myco-wire`'s layout rule puts them (the rule the core's store and the host's views follow), a growth keeps every
//! row written, a row table hands out handles and logs written rows as the core's does, and a frame ends with the
//! worker's packet of what was written.

use render_abi::tables::section_flags;
use render_abi::{
    frame_flags, Capacities, Diagnostics, Drawable, FrameSettings, PacketHeader, PacketSection,
    Status, WireRecord, ABI_VERSION, FAMILY,
};
use render_page::Page;

fn desc(id: u32) -> &'static myco_wire::TableDesc {
    FAMILY
        .tables
        .iter()
        .find(|t| t.id == id)
        .expect("a table of the family")
}

#[test]
fn every_table_of_the_family_is_where_the_layout_rule_puts_it() {
    let mut page = Page::new();
    for (k, d) in FAMILY.tables.iter().enumerate() {
        let id = d.id;
        assert_eq!(page.capacity(id), 0);
        assert!(
            page.column_ptr(id, 0).is_null(),
            "no block before a reserve"
        );
        let rows = 5 + 7 * k as u32;
        assert_eq!(page.reserve(id, rows), Status::Ok);
        assert_eq!(page.capacity(id), rows);
        let base = page.column_ptr(id, 0) as usize;
        assert_eq!(
            base % d.block_align() as usize,
            0,
            "table {id}'s block alignment"
        );
        for c in 0..d.columns.len() {
            let at = page.column_ptr(id, c as u32) as usize;
            assert_eq!(
                (at - base) as u64,
                d.column_offset(c, rows),
                "table {id} column {c}"
            );
        }
        assert!(
            page.column_ptr(id, d.columns.len() as u32).is_null(),
            "past the last column"
        );
    }
    assert_eq!(desc(1).id, Drawable::DESC.id);
}

#[test]
fn a_growth_keeps_every_row_and_zeroes_the_new_ones() {
    let mut page = Page::new();
    let id = Drawable::DESC.id;
    assert_eq!(page.reserve(id, 3), Status::Ok);
    let world = |page: &mut Page| {
        let at = page
            .column_ptr(id, Drawable::world.index() as u32)
            .cast::<[f32; 16]>();
        // SAFETY: the world column holds `capacity` matrices.
        unsafe { std::slice::from_raw_parts_mut(at, page.capacity(id) as usize) }
    };
    let flags = |page: &mut Page| {
        let at = page
            .column_ptr(id, Drawable::flags.index() as u32)
            .cast::<u16>();
        // SAFETY: the flags column holds `capacity` rows.
        unsafe { std::slice::from_raw_parts_mut(at, page.capacity(id) as usize) }
    };
    for row in 0..3 {
        world(&mut page)[row] = [row as f32 + 0.5; 16];
        flags(&mut page)[row] = 0x100 + row as u16;
    }
    assert_eq!(
        page.reserve(id, 2),
        Status::Ok,
        "a smaller reserve keeps the table"
    );
    assert_eq!(page.capacity(id), 3);
    assert_eq!(page.reserve(id, 1000), Status::Ok);
    assert_eq!(page.capacity(id), 1000);
    for row in 0..3 {
        assert_eq!(world(&mut page)[row], [row as f32 + 0.5; 16]);
        assert_eq!(flags(&mut page)[row], 0x100 + row as u16);
    }
    assert!(world(&mut page)[3..].iter().all(|m| *m == [0.0; 16]));
    assert!(flags(&mut page)[3..].iter().all(|f| *f == 0));
}

#[test]
fn a_table_that_does_not_exist_answers_as_the_core_does() {
    let mut page = Page::new();
    assert_eq!(page.reserve(0, 10), Status::BadArgument);
    assert_eq!(page.reserve(99, 10), Status::BadArgument);
    assert_eq!(page.capacity(0), 0);
    assert!(page.column_ptr(99, 0).is_null());
    assert!(
        page.log_ptr(7).is_null(),
        "a table without handles has no log"
    );
}

/// `frame_begin` with room for `drawables` drawables, a log of `log_rows` and an arena of 64 KiB; `flags` in the
/// settings.
fn begin(page: &mut Page, frame: u32, drawables: u32, log_rows: u32, flags: u32) -> Status {
    let capacities = Capacities {
        drawables,
        log_rows,
        arena_bytes: 1 << 16,
        ..Capacities::default()
    };
    let settings = FrameSettings {
        frame,
        flags,
        ..FrameSettings::default()
    };
    page.frame_begin(&capacities, &settings)
}

/// Writes drawable `handle`'s world matrix as a host's writer does: the value, the row's `gen`, its transform bit in
/// `dirty`, and the row in the log when `dirty` was clear.
fn write_world(page: &mut Page, handle: u32, value: f32) {
    let id = Drawable::DESC.id;
    let row = (handle & ((1 << 22) - 1)) as usize;
    let rows = page.capacity(id) as usize;
    // SAFETY: each column holds `capacity` rows of its type; the log holds its count and `log_rows` rows.
    unsafe {
        let world = page
            .column_ptr(id, Drawable::world.index() as u32)
            .cast::<[f32; 16]>();
        std::slice::from_raw_parts_mut(world, rows)[row] = [value; 16];
        let gen = page
            .column_ptr(id, Drawable::gen.index() as u32)
            .cast::<u16>();
        std::slice::from_raw_parts_mut(gen, rows)[row] = (handle >> 22) as u16;
        let dirty = page.column_ptr(id, Drawable::dirty.index() as u32);
        let was = *dirty.add(row);
        // TRANSFORM, the drawable table's first dirty group
        *dirty.add(row) = was | 1;
        if was == 0 {
            let log = page.log_ptr(id).cast::<u32>();
            let count = log.read();
            log.add(1 + count as usize).write(row as u32);
            log.write(count + 1);
        }
    }
}

/// The packet's sections: (table, rows, flags).
fn sections(packet: &[u8]) -> Vec<(u32, u32, u32)> {
    let header = PacketHeader::decode(packet).unwrap();
    let mut at = PacketHeader::STRIDE as usize;
    let mut out = Vec::new();
    for _ in 0..header.section_count {
        let s = PacketSection::decode(&packet[at..]).unwrap();
        out.push((s.table, s.rows, s.flags));
        at += s.byte_length as usize;
    }
    assert_eq!(at, header.byte_length as usize);
    out
}

#[test]
fn a_frame_hands_out_handles_logs_the_writes_and_packs_them() {
    let mut page = Page::new();
    assert_eq!(begin(&mut page, 1, 8, 16, 0), Status::Ok);
    let id = Drawable::DESC.id;
    let mut handles = [0u32; 3];
    assert_eq!(page.alloc_batch(id, &mut handles), 3);
    assert_eq!(
        handles.map(|h| h & 0x3f_ffff),
        [1, 2, 3],
        "first-in-first-out from row 1"
    );
    for (k, &h) in handles.iter().enumerate() {
        write_world(&mut page, h, k as f32);
    }
    let mut out = vec![0u8; 1 << 16];
    let length = page.pack(&mut out) as usize;
    assert!(length > 0);
    let header = PacketHeader::decode(&out).unwrap();
    assert_eq!(
        (header.abi_version, header.frame, header.flags),
        (ABI_VERSION, 1, 0)
    );
    // the frame section, then one section of the three rows written for the first time (every group)
    assert_eq!(
        sections(&out[..length]),
        [(0, 0, section_flags::WHOLE), (id, 3, 0)]
    );

    // the next frame: one row moved, one freed
    page.frame_open();
    assert_eq!(begin(&mut page, 2, 8, 16, 0), Status::Ok);
    write_world(&mut page, handles[0], 9.0);
    page.free(id, handles[2]);
    let length = page.pack(&mut out) as usize;
    // a section of the freed row (no mask), then one of the moved row (its transform group)
    assert_eq!(sections(&out[..length])[1..], [(id, 1, 0), (id, 1, 0)]);

    // a full resync reads the table whole
    page.frame_open();
    assert_eq!(
        begin(&mut page, 3, 8, 16, frame_flags::FULL_RESYNC),
        Status::Ok
    );
    let length = page.pack(&mut out) as usize;
    let header = PacketHeader::decode(&out).unwrap();
    assert_eq!(header.flags, frame_flags::FULL_RESYNC);
    let whole = sections(&out[..length])[1];
    assert_eq!((whole.0, whole.2), (id, section_flags::WHOLE));

    let mut record = [0u8; Diagnostics::STRIDE as usize];
    assert_eq!(page.diagnostics(&mut record), Diagnostics::STRIDE);
    let d = Diagnostics::decode(&record).unwrap();
    assert_eq!(d.rows_live[1], 2, "two drawables live after the free");
}

#[test]
fn a_packet_that_does_not_fit_is_not_written() {
    let mut page = Page::new();
    assert_eq!(begin(&mut page, 1, 8, 16, 0), Status::Ok);
    let mut handles = [0u32; 2];
    assert_eq!(page.alloc_batch(Drawable::DESC.id, &mut handles), 2);
    write_world(&mut page, handles[0], 1.0);
    let mut small = [0u8; 64];
    assert_eq!(page.pack(&mut small), 0);
}

#[test]
fn frame_begin_refuses_more_view_rows_than_the_capacities_hold() {
    let mut page = Page::new();
    let settings = FrameSettings {
        view_count: 2,
        ..FrameSettings::default()
    };
    let capacities = Capacities {
        views: 1,
        ..Capacities::default()
    };
    assert_eq!(
        page.frame_begin(&capacities, &settings),
        Status::BadArgument
    );
}
