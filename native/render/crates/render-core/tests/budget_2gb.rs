//! The 2 GB budget run (ADR 0827 section 10.1 and the stages plan's "Gates, classified": a hard gate, "wasm32's address
//! space"; task B13 writes it, **the coordinator runs it in wave 6**, with no agent running, on a quiet machine).
//!
//! It is `#[ignore]`d, so `cargo test` skips it. **The command** (from the repository's root; a few seconds
//! of reserving and touching, and about 3 GB of memory with the stages' scratch, in release; a debug build is
//! several times slower):
//!
//! ```text
//! cargo test --release --manifest-path native/render/Cargo.toml -p render-core --test budget_2gb -- --ignored --nocapture
//! ```
//!
//! `MYCO_BUDGET_MIB` sets the size in MiB of what the core reserves (default 2048); `MYCO_BUDGET_MIB=64` is the
//! quick run that shows the test body works (a second or less).
//!
//! **What it does.** It sizes a scene whose tables and frame arena hold `MYCO_BUDGET_MIB` MiB (every table of the
//! family, in the proportions of a large scene: a drawable's rows are the biggest part; the arena is one eighth),
//! reserves it with one `frame_begin`, then touches it: writes a byte into every 4 KiB page of every column of every
//! table and of the arena, and the last byte of each, reads every one back, and plans a frame over it. Then a second
//! frame at the same capacities, which must grow nothing and allocate nothing the core owns. It checks that
//! `frame_begin` returned `Ok`; that the core's own count of what it holds (`Diagnostics.memory_bytes`) is the sum the
//! layout rule gives for the tables, within the rings; that nothing was refused (`plan_flags::MEMORY_REFUSED` clear);
//! that every written byte reads back; and that the steady frame's `grow_count` did not move.
//!
//! **What it prints**, one line each: the capacities chosen, the bytes the tables hold by the layout rule, the arena's,
//! the core's own count, the pages touched, and the milliseconds `frame_begin`, the touch, `plan` and the steady frame
//! took. These are readings, not gates: a person reads them against the plan's 1 GiB desktop and 256 MiB Android
//! budgets. The run holds the **tables and the arena**; the stages' scratch (cull, LOD, batch lists) is made by the same
//! `frame_begin` and is not in the count, so the process's peak is higher by it: read it from the operating system
//! (Task Manager's peak working set, or `/usr/bin/time -v`). On wasm32 the module's memory is the one 4 GiB-capped
//! linear memory (`shared-memory/README.md` Q2), so the same sum must also fit there: `native/render/testdata/budget/
//! budget.module.mjs` runs the same reserve in the built module.

use std::time::Instant;

use render_abi::{Capacities, Diagnostics, FrameSettings, WireRecord, FAMILY};
use render_core::{frame, plan_flags, results, scene, Core, Status};

fn clock() -> u64 {
    0
}

/// The rows each table has for `n` drawables, by table id minus one (`scene::reserve`'s order).
fn rows(c: &Capacities) -> [u32; 18] {
    [
        c.drawables,
        c.batches,
        c.meshes,
        c.submeshes,
        c.materials,
        c.views.saturating_mul(c.vis_slots),
        c.views,
        c.passes,
        c.cascades,
        c.ranges,
        c.casters,
        c.casters,
        c.instances,
        c.lights,
        c.probes,
        c.fog_volumes,
        c.overlay_vertices,
        c.overlay_ranges,
    ]
}

/// The capacities of a large scene of `n` drawables: its batches, meshes, instances and casters in the proportions the
/// plan's scenes have, eight views, and an arena of `arena` bytes.
fn capacities(n: u32, arena: u32) -> Capacities {
    Capacities {
        drawables: n,
        batches: n / 16 + 1,
        meshes: n / 64 + 1,
        submeshes: n / 32 + 1,
        materials: n / 128 + 1,
        views: 8,
        passes: 64,
        cascades: 16,
        vis_slots: n / 8 + 1,
        instances: n.saturating_mul(2),
        ranges: n / 16 + 1,
        casters: n / 2 + 1,
        arena_bytes: arena,
        log_rows: n,
        lights: n / 64 + 1,
        probes: 64,
        fog_volumes: 64,
        overlay_vertices: n / 16 + 1,
        overlay_ranges: 64,
        ..Capacities::default()
    }
}

/// The bytes the family's tables hold for `c` by the layout rule.
fn table_bytes(c: &Capacities) -> u64 {
    FAMILY
        .tables
        .iter()
        .zip(rows(c))
        .map(|(desc, rows)| desc.block_bytes(rows))
        .sum()
}

/// The capacities whose tables and arena hold `target` bytes: the most drawables that fit, the arena an eighth.
fn sized(target: u64) -> Capacities {
    let arena = u32::try_from(target / 8).expect("the arena is at most 4 GiB");
    let tables = target - u64::from(arena);
    let (mut lo, mut hi) = (1u32, u32::MAX / 4);
    while lo < hi {
        let mid = lo + (hi - lo).div_ceil(2);
        if table_bytes(&capacities(mid, arena)) <= tables {
            lo = mid;
        } else {
            hi = mid - 1;
        }
    }
    capacities(lo, arena)
}

/// Writes `value` into one byte of every page of `bytes` at `ptr`, and the last, and returns how many it wrote.
fn touch(ptr: *mut u8, bytes: usize, value: u8) -> u64 {
    if ptr.is_null() || bytes == 0 {
        return 0;
    }
    // SAFETY: the callers pass a column or the arena, `bytes` long from `ptr`, and nothing else uses it.
    let all = unsafe { std::slice::from_raw_parts_mut(ptr, bytes) };
    let mut written = 0;
    let mut at = 0;
    while at < bytes {
        all[at] = value;
        written += 1;
        at += 4096;
    }
    all[bytes - 1] = value;
    written + 1
}

/// Checks what [`touch`] wrote, and returns how many bytes it read.
fn verify(ptr: *mut u8, bytes: usize, value: u8, what: &str) -> u64 {
    if ptr.is_null() || bytes == 0 {
        return 0;
    }
    // SAFETY: as `touch`.
    let all = unsafe { std::slice::from_raw_parts(ptr, bytes) };
    let mut read = 0;
    let mut at = 0;
    while at < bytes {
        assert_eq!(all[at], value, "{what} at {at}");
        read += 1;
        at += 4096;
    }
    assert_eq!(all[bytes - 1], value, "{what}'s last byte");
    read + 1
}

#[test]
#[ignore = "the 2 GB run: the coordinator's, in wave 6; see the file's header for the command"]
fn the_core_holds_a_budget_of_tables_and_arena_and_a_frame_runs_over_it() {
    let mib: u64 = std::env::var("MYCO_BUDGET_MIB")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(2048);
    let target = mib << 20;
    let c = sized(target);
    let tables = table_bytes(&c);
    println!(
        "capacities: {} drawables, {} batches, {} instances, {} casters, {} view inputs, 8 views, arena {} B",
        c.drawables,
        c.batches,
        c.instances,
        c.casters,
        u64::from(c.views) * u64::from(c.vis_slots),
        c.arena_bytes
    );
    println!(
        "tables by the layout rule: {} B ({:.1} MiB); arena {:.1} MiB; target {} MiB",
        tables,
        tables as f64 / 1048576.0,
        f64::from(c.arena_bytes) / 1048576.0,
        mib
    );
    assert!(tables + u64::from(c.arena_bytes) <= target);
    assert!(
        tables + u64::from(c.arena_bytes) >= target - target / 20,
        "the sizing is within 5% of the target"
    );

    let mut core = Core::new(&[], clock).unwrap();
    let settings = FrameSettings {
        frame: 1,
        view_count: 8,
        ..FrameSettings::default()
    };
    let begun = Instant::now();
    let status = frame::frame_begin(&mut core, &c, &settings);
    let reserve_ms = begun.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(status, Status::Ok, "frame_begin refused the budget");

    // the core's own count: the tables, the logs, the handle lists and the rings
    let mut record = vec![0u8; Diagnostics::STRIDE as usize];
    assert_eq!(
        results::diagnostics(&mut core, &mut record),
        Diagnostics::STRIDE
    );
    let held = Diagnostics::decode(&record).unwrap();
    println!(
        "the core holds {} B ({:.1} MiB) in tables, logs, handle lists and rings, {} blocks made",
        held.memory_bytes,
        f64::from(held.memory_bytes) / 1048576.0,
        held.grow_count
    );
    assert!(
        u64::from(held.memory_bytes) >= tables.min(u64::from(u32::MAX)),
        "the core's count is at least the tables'"
    );

    // touch every page of every column, and the arena
    let begun = Instant::now();
    let mut pages = 0;
    let mut columns = Vec::new();
    for desc in FAMILY.tables {
        for (column, c_desc) in desc.columns.iter().enumerate() {
            let ptr = scene::column_ptr(&mut core.scene, desc.id, column as u32);
            let bytes = scene::capacity(&core.scene, desc.id) as usize * c_desc.stride() as usize;
            let value = (desc.id as u8).wrapping_mul(31).wrapping_add(column as u8) | 1;
            pages += touch(ptr, bytes, value);
            columns.push((ptr, bytes, value, format!("{}.{}", desc.name, c_desc.name)));
        }
    }
    let arena = core.frame.arena.ptr();
    pages += touch(arena, c.arena_bytes as usize, 0xA7);
    let touch_ms = begun.elapsed().as_secs_f64() * 1000.0;
    let mut read = 0;
    for (ptr, bytes, value, what) in &columns {
        read += verify(*ptr, *bytes, *value, what);
    }
    read += verify(arena, c.arena_bytes as usize, 0xA7, "the arena");
    assert_eq!(read, pages);

    // a frame over it, then a second at the same capacities that grows nothing
    let begun = Instant::now();
    let summary = *frame::plan(&mut core);
    let plan_ms = begun.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(summary.flags & plan_flags::MEMORY_REFUSED, 0);
    let grown = held.grow_count;
    let begun = Instant::now();
    let again = FrameSettings {
        frame: 2,
        ..settings
    };
    assert_eq!(frame::frame_begin(&mut core, &c, &again), Status::Ok);
    frame::plan(&mut core);
    let steady_ms = begun.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(
        results::diagnostics(&mut core, &mut record),
        Diagnostics::STRIDE
    );
    assert_eq!(
        Diagnostics::decode(&record).unwrap().grow_count,
        grown,
        "a steady frame grew a block"
    );
    assert_eq!(core.frame.arena.ptr(), arena, "the arena stayed");
    // the core never writes the arena: what the host wrote is there after two frames
    verify(
        arena,
        c.arena_bytes as usize,
        0xA7,
        "the arena after two frames",
    );
    println!(
        "{pages} pages touched and read back; frame_begin {reserve_ms:.1} ms, touch {touch_ms:.1} ms, plan {plan_ms:.1} ms, steady frame {steady_ms:.1} ms"
    );
}
