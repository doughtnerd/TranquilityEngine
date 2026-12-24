//! A host for the scene's tests: it writes rows the way the TypeScript writer does (ruling R40), through the
//! addresses `table_column_ptr` and `log_ptr` give, and nothing else.

#![allow(dead_code)]

use render_abi::{Drawable, WireRecord};
use render_core::{frame, scene, Capacities, Core, FrameSettings, Status};

/// The drawable table's id.
pub const DRAWABLE: u32 = 1;
/// The batch table's id.
pub const BATCH: u32 = 2;

/// The mask bit of the drawable's dirty group `name`: group `i` of the layout is bit `1 << i`.
pub fn group(name: &str) -> u8 {
    let at = Drawable::DESC
        .groups
        .iter()
        .position(|group| *group == name)
        .unwrap_or_else(|| panic!("the drawable has no dirty group {name}"));
    1 << at
}

/// Every group of the drawable.
pub fn all_groups() -> u8 {
    ((1u32 << Drawable::DESC.groups.len()) - 1) as u8
}

pub fn clock() -> u64 {
    0
}

pub fn core() -> Core {
    Core::new(&[], clock).unwrap()
}

/// `frame_begin` with `capacities`, numbered `number`.
pub fn begin(core: &mut Core, capacities: &Capacities, number: u32) -> Status {
    begin_with(core, capacities, number, 0)
}

/// `frame_begin` with `capacities` and the frame flags `flags`.
pub fn begin_with(core: &mut Core, capacities: &Capacities, number: u32, flags: u32) -> Status {
    let settings = FrameSettings {
        frame: number,
        flags,
        ..FrameSettings::default()
    };
    frame::frame_begin(core, capacities, &settings)
}

/// A handle's row.
pub fn row(handle: u32) -> usize {
    scene::handles::index_of(handle) as usize
}

/// The address of row `row` of column `column` of `table`.
pub fn cell<T>(core: &mut Core, table: u32, column: usize, row: usize) -> *mut T {
    let base = scene::column_ptr(&mut core.scene, table, column as u32);
    assert!(!base.is_null(), "table {table} has no column {column}");
    assert!((row as u32) < scene::capacity(&core.scene, table));
    // SAFETY: the row is inside the column.
    unsafe { base.cast::<T>().add(row) }
}

pub fn read<T: Copy>(core: &mut Core, table: u32, column: usize, row: usize) -> T {
    // SAFETY: `cell` checked the row, and the tests name each column with its own row type.
    unsafe { cell::<T>(core, table, column, row).read() }
}

/// A write as the host's writer makes it: the value in place, the group's bit in the row's `dirty` byte and, when the
/// byte was zero, the row in the table's log. A full log still counts the row. `log_rows` is the log's capacity, which
/// the host knows because it asked for it.
pub fn write<T>(
    core: &mut Core,
    table: u32,
    column: usize,
    row: usize,
    value: T,
    group: u8,
    log_rows: u32,
) {
    // SAFETY: `cell` checked the row, and the log is `1 + log_rows` words.
    unsafe {
        cell::<T>(core, table, column, row).write(value);
        let dirty = cell::<u8>(core, table, 0, row);
        let old = dirty.read();
        dirty.write(old | group);
        if old == 0 {
            let log = scene::log_ptr(&mut core.scene, table).cast::<u32>();
            assert!(!log.is_null(), "table {table} has no log");
            let count = log.read();
            if count < log_rows {
                log.add(1 + count as usize).write(row as u32);
            }
            log.write(count + 1);
        }
    }
}

/// The count at the head of `table`'s log.
pub fn logged(core: &mut Core, table: u32) -> u32 {
    let log = scene::log_ptr(&mut core.scene, table).cast::<u32>();
    if log.is_null() {
        0
    } else {
        // SAFETY: a log has at least its count.
        unsafe { log.read() }
    }
}

/// A matrix whose every entry is `value`: enough to tell one write from another.
pub fn matrix(value: f32) -> [f32; 16] {
    [value; 16]
}

/// Writes `world` of the drawable `handle` names.
pub fn write_world(core: &mut Core, handle: u32, value: f32, log_rows: u32) {
    write(
        core,
        DRAWABLE,
        Drawable::world.index(),
        row(handle),
        matrix(value),
        group("TRANSFORM"),
        log_rows,
    );
}

pub fn world(core: &mut Core, handle: u32) -> [f32; 16] {
    read(core, DRAWABLE, Drawable::world.index(), row(handle))
}

pub fn prev_world(core: &mut Core, handle: u32) -> [f32; 16] {
    read(core, DRAWABLE, Drawable::prev_world.index(), row(handle))
}

/// The rows of `table` the last plan read as written, and their masks.
pub fn written(core: &Core, table: u32) -> Vec<(u32, u8)> {
    let written = core.frame.scene.written(table);
    // SAFETY: read between the plan that published it and the next `frame_begin`.
    unsafe {
        written
            .rows()
            .iter()
            .copied()
            .zip(written.masks().iter().copied())
            .collect()
    }
}

/// The diagnostics record as the host reads it.
pub fn diagnostics(core: &mut Core) -> render_abi::Diagnostics {
    let mut bytes = [0u8; render_abi::Diagnostics::STRIDE as usize];
    assert_eq!(
        render_core::results::diagnostics(core, &mut bytes),
        render_abi::Diagnostics::STRIDE
    );
    render_abi::Diagnostics::decode(&bytes).unwrap()
}
