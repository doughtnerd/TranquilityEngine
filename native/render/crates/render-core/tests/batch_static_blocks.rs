//! The batching stage's rule 4 (task D24, `batch/mod.rs` "The rules"): a drawable of a static block (`Drawable.block`,
//! a row of the static block table, id 23) is listed only while its block is live and the block's `layer_mask` meets
//! its own, and an HLOD proxy's block that fades lists its rows in their batches' fading twins with the block's fade,
//! in the views and in the casters pass. A block written alone (no row of it written) changes the lists the same
//! frame: the stage does not make them from last frame's.

mod batch_host;

use batch_host::common;
use batch_host::{capacities, row, translation, Host, Input, FADES, KIND_CASTERS, KIND_VIEW, SEEN_ONLY, THIN};
use render_abi::tables::{batch_flags, static_block_flags};
use render_abi::{Drawable, StaticBlock};
use render_core::scene;

const ALL_LAYERS: u32 = 0xFFFF_FFFF;
const STATIC_BLOCKS: u32 = 23;
const DRAWABLE: u32 = 1;

/// A host of one view with a view pass (0) and a casters pass (1), room for 16 drawables and 8 static blocks.
fn host() -> Host {
    let mut caps = capacities(16, 16, 1, 2, 16, 64, 32);
    caps.static_blocks = 9;
    let mut host = Host::new(caps, 1, 2);
    passes(&mut host);
    host
}

fn passes(host: &mut Host) {
    host.pass(0, KIND_VIEW, SEEN_ONLY, 0, ALL_LAYERS);
    host.pass(1, KIND_CASTERS, 0, 0, ALL_LAYERS);
}

fn write_block<T>(host: &mut Host, block: u32, column: usize, value: T) {
    // the static block table's one dirty group, `ALL`, is its bit 0
    let log_rows = host.capacities.log_rows;
    common::write(&mut host.core, STATIC_BLOCKS, column, common::row(block), value, 1, log_rows);
}

/// A new static block row: `flags`, `layer_mask` and `fade`.
fn block(host: &mut Host, flags: u16, layers: u32, fade: f32) -> u32 {
    let handle = scene::try_alloc(&mut host.core.scene, STATIC_BLOCKS);
    assert_ne!(handle, 0, "no static block row left");
    set_block(host, handle, flags, layers, fade);
    handle
}

fn set_block(host: &mut Host, block: u32, flags: u16, layers: u32, fade: f32) {
    write_block(host, block, StaticBlock::flags.index(), flags);
    write_block(host, block, StaticBlock::layer_mask.index(), layers);
    write_block(host, block, StaticBlock::fade.index(), fade);
}

/// Drawable `handle` a row of `block` (its row; 0: none), as the host's writer does (group `IDENTITY`).
fn set_drawable_block(host: &mut Host, handle: u32, block: u32) {
    let log_rows = host.capacities.log_rows;
    let block_row = if block == 0 { 0 } else { row(block) };
    common::write(
        &mut host.core,
        DRAWABLE,
        Drawable::block.index(),
        common::row(handle),
        block_row,
        common::group("IDENTITY"),
        log_rows,
    );
}

const LIVE: u16 = static_block_flags::LIVE;

#[test]
fn a_row_of_a_block_is_listed_while_the_block_is_live_and_its_layers_meet_the_row_s() {
    let mut host = host();
    let b = host.batch(batch_flags::CAST_SHADOW);
    let shown = block(&mut host, LIVE, ALL_LAYERS, 0.0);
    let hidden = block(&mut host, LIVE, 0, 0.0);
    let dead = block(&mut host, 0, ALL_LAYERS, 0.0);
    let other_layer = block(&mut host, LIVE, 0b10, 0.0);
    let free = host.drawable(FADES, b, translation(0.0, 0.0, 0.0));
    let of_shown = host.drawable(FADES, b, translation(1.0, 0.0, 0.0));
    let of_hidden = host.drawable(FADES, b, translation(2.0, 0.0, 0.0));
    let of_dead = host.drawable(FADES, b, translation(3.0, 0.0, 0.0));
    let narrow = host.drawable(FADES, b, translation(4.0, 0.0, 0.0));
    let wide = host.drawable(FADES, b, translation(5.0, 0.0, 0.0));
    set_drawable_block(&mut host, of_shown, shown);
    set_drawable_block(&mut host, of_hidden, hidden);
    set_drawable_block(&mut host, of_dead, dead);
    // the row's own layers against the block's: layer 0 alone misses the block's layer 1; layers 0 and 1 meet it
    set_drawable_block(&mut host, narrow, other_layer);
    host.set_layers(narrow, 0b01);
    set_drawable_block(&mut host, wide, other_layer);
    host.set_layers(wide, 0b11);
    // a drawable naming a row past the table is hidden too (its block is none of the table's)
    let past = host.drawable(FADES, b, translation(6.0, 0.0, 0.0));
    let log_rows = host.capacities.log_rows;
    common::write(&mut host.core, DRAWABLE, Drawable::block.index(), common::row(past), 1000u32, common::group("IDENTITY"), log_rows);
    host.plan();
    let want = vec![row(free) as u32, row(of_shown) as u32, row(wide) as u32];
    assert_eq!(host.rows_of(0, b), want, "the view pass");
    assert_eq!(host.rows_of(1, b), want, "the casters pass");
}

#[test]
fn a_fading_proxy_lists_its_rows_in_the_fading_twins_with_the_block_s_fade_in_views_and_casters() {
    let mut host = host();
    let (b, twin) = host.fading_batch(batch_flags::CAST_SHADOW);
    let lone = host.batch(batch_flags::CAST_SHADOW); // no twin
    let proxy = block(&mut host, LIVE | static_block_flags::PROXY, ALL_LAYERS, -0.25);
    let a = host.drawable(FADES, b, translation(0.0, 0.0, 0.0));
    let c = host.drawable(FADES, lone, translation(1.0, 0.0, 0.0));
    set_drawable_block(&mut host, a, proxy);
    set_drawable_block(&mut host, c, proxy);
    host.plan();
    for pass in [0, 1] {
        assert_eq!(host.listed(pass, twin), [(row(a) as u32, -0.25)], "pass {pass}");
        assert!(host.rows_of(pass, b).is_empty(), "pass {pass}");
        // a batch with no twin draws the row whole
        assert_eq!(host.rows_of(pass, lone), [row(c)], "pass {pass}");
    }

    // whole again (opacity 1): the batch itself (a range without `fade`, whose `inst_fade` is not written)
    host.begin();
    passes(&mut host);
    set_block(&mut host, proxy, LIVE | static_block_flags::PROXY, ALL_LAYERS, 0.0);
    host.plan();
    assert_eq!(host.rows_of(0, b), [row(a)]);
    assert!(host.rows_of(0, twin).is_empty());
}

#[test]
fn a_block_written_alone_changes_its_rows_lists_that_frame_and_the_frames_after() {
    let mut host = host();
    let b = host.batch(batch_flags::CAST_SHADOW | batch_flags::GPU_CULLED);
    let cell = block(&mut host, LIVE, ALL_LAYERS, 0.0);
    let a = host.drawable(FADES, b, translation(0.0, 0.0, 0.0));
    let other = host.drawable(FADES, b, translation(1.0, 0.0, 0.0));
    host.set_slot(a, 0);
    host.set_slot(other, 1);
    host.input(0, 0, Input::at(0));
    host.input(0, 1, Input::at(0));
    set_drawable_block(&mut host, a, cell);
    let both = vec![row(a) as u32, row(other) as u32];
    host.plan();
    assert_eq!(host.rows_of(0, b), both);

    // a quiet frame: the lists stand
    host.begin();
    passes(&mut host);
    host.plan();
    assert_eq!(host.rows_of(0, b), both);

    // the block alone is hidden: its row goes from the view and the casters, the other stays
    host.begin();
    passes(&mut host);
    set_block(&mut host, cell, LIVE, 0, 0.0);
    host.plan();
    assert_eq!(host.rows_of(0, b), [row(other) as u32]);
    assert_eq!(host.rows_of(1, b), [row(other) as u32]);

    // quiet again, and a view input changes for the other row only (the lists made from last frame's)
    host.begin();
    passes(&mut host);
    host.plan();
    assert_eq!(host.rows_of(0, b), [row(other) as u32]);
    host.begin();
    passes(&mut host);
    host.input(0, 1, Input::at(0).hidden(1));
    host.plan();
    assert_eq!(host.rows_of(0, b), Vec::<u32>::new(), "the pass lists only what it sees");

    // shown again; then freed: a freed block's rows list nothing
    host.begin();
    passes(&mut host);
    host.input(0, 1, Input::at(0));
    set_block(&mut host, cell, LIVE, ALL_LAYERS, 0.0);
    host.plan();
    assert_eq!(host.rows_of(0, b), both);
    host.begin();
    passes(&mut host);
    scene::free(&mut host.core.scene, STATIC_BLOCKS, cell);
    host.plan();
    assert_eq!(host.rows_of(0, b), [row(other) as u32]);
}

/// Every range of the last plan as its pass, batch row and instances (the drawable row, and the fade value in a
/// range of `twin`, whose batch has `fade`; the stream is not written for another).
fn lists(host: &mut Host, twin: u32) -> Vec<(u16, u32, Vec<(u32, u32)>)> {
    let twin = row(twin) as u32;
    host.ranges()
        .into_iter()
        .map(|r| {
            let instances = (r.first..r.first + r.count)
                .map(|at| (host.inst_row(at), if r.batch == twin { host.inst_fade(at).to_bits() } else { 0 }))
                .collect();
            (r.pass, r.batch, instances)
        })
        .collect()
}

#[test]
fn lists_made_after_block_writes_are_the_walk_s_frame_after_frame() {
    // Two cores, the same scene and changes; the second's batch row is written every frame (with what it holds), so
    // it walks every row each time while the first makes its lists from last frame's where it can.
    let mut hosts: Vec<(Host, u32, u32, Vec<u32>, Vec<u32>)> = (0..2)
        .map(|_| {
            let mut caps = capacities(48, 4, 1, 2, 4, 512, 32);
            caps.static_blocks = 9;
            let mut host = Host::new(caps, 1, 2);
            passes(&mut host);
            let (b, twin) = host.fading_batch(batch_flags::CAST_SHADOW);
            let blocks: Vec<u32> = (0..6).map(|_| block(&mut host, LIVE, ALL_LAYERS, 0.0)).collect();
            let rows: Vec<u32> = (0..40).map(|i| host.drawable(FADES, b, translation(i as f32, 0.0, 0.0))).collect();
            for (i, &r) in rows.iter().enumerate().skip(10) {
                set_drawable_block(&mut host, r, blocks[i % 6]);
            }
            host.plan();
            (host, b, twin, blocks, rows)
        })
        .collect();
    let mut random = batch_host::Sequence::new(7);
    let mut made_from_last = 0;
    for frame in 0..2000 {
        let what = random.below(10);
        let (pick, value) = (random.below(6) as usize, random.below(8));
        let row_pick = random.below(40) as usize;
        for (k, (host, b, _, blocks, rows)) in hosts.iter_mut().enumerate() {
            host.begin();
            passes(host);
            if k == 1 {
                host.set_batch_flags(*b, THIN | batch_flags::CAST_SHADOW);
            }
            let blk = blocks[pick];
            match what {
                // a proxy's fade moving, ending, starting
                0..=2 => set_block(host, blk, LIVE | static_block_flags::PROXY, ALL_LAYERS, -(value as f32) / 8.0),
                // a layer hidden or shown
                3 => set_block(host, blk, LIVE, if value < 4 { 0 } else { ALL_LAYERS }, 0.0),
                4 => set_block(host, blk, if value < 2 { 0 } else { LIVE }, 0b10 << (value % 2), 0.0),
                // a render-origin move: every block's bounds, nothing else
                5 | 6 => {
                    for (i, &other) in blocks.iter().enumerate() {
                        write_bounds(host, other, value as f32 + i as f32);
                    }
                }
                // a row given another block, or none
                7 => set_drawable_block(host, rows[row_pick], if value < 2 { 0 } else { blocks[value as usize % 6] }),
                // a row's own layers
                8 => host.set_layers(rows[row_pick], if value < 4 { 0b01 } else { 0b11 }),
                _ => {}
            }
            host.plan();
        }
        let (a, b) = hosts.split_at_mut(1);
        let (first, second) = (&mut a[0], &mut b[0]);
        if first.0.core.frame.batch.writes.asked < 40 {
            made_from_last += 1;
        }
        assert_eq!(lists(&mut first.0, first.2), lists(&mut second.0, second.2), "frame {frame} (change {what})");
    }
    assert!(made_from_last > 1000, "only {made_from_last} frames were made from last frame's lists");
}

/// Rows the list rules were asked about in the last plan, every pass's (`Writes::asked`).
fn asked(host: &Host) -> u32 {
    host.core.frame.batch.writes.asked
}

/// A World of 60 drawables beside an HLOD proxy of 2 rows and 3 cells of 1 row each: the view pass and the casters
/// pass. Returns the host, the proxy's block, the cells' blocks, the proxy's rows, the batch and its twin.
fn world() -> (Host, u32, [u32; 3], [u32; 2], u32, u32) {
    let mut caps = capacities(80, 4, 1, 2, 4, 512, 32);
    caps.static_blocks = 9;
    let mut host = Host::new(caps, 1, 2);
    passes(&mut host);
    let (b, twin) = host.fading_batch(batch_flags::CAST_SHADOW);
    for i in 0..60 {
        host.drawable(FADES, b, translation(i as f32, 0.0, 0.0));
    }
    let proxy = block(&mut host, LIVE | static_block_flags::PROXY, ALL_LAYERS, 0.0);
    let cells = [0; 3].map(|_| block(&mut host, LIVE, ALL_LAYERS, 0.0));
    let rows = [0; 2].map(|_| host.drawable(FADES, b, translation(0.0, 5.0, 0.0)));
    for &r in &rows {
        set_drawable_block(&mut host, r, proxy);
    }
    for &cell in &cells {
        let r = host.drawable(FADES, b, translation(0.0, 9.0, 0.0));
        set_drawable_block(&mut host, r, cell);
    }
    host.plan();
    host.begin();
    passes(&mut host);
    host.plan();
    (host, proxy, cells, rows, b, twin)
}

/// A block's bounds, as the host writes them at a render-origin move (every block's, relative to the new origin).
fn write_bounds(host: &mut Host, block: u32, x: f32) {
    write_block(host, block, StaticBlock::bounds.index(), [x, 0.0, 0.0, x + 1.0, 1.0, 1.0]);
}

#[test]
fn a_fading_proxy_asks_the_rules_about_its_own_rows_alone() {
    let (mut host, proxy, _, rows, b, twin) = world();
    for (frame, fade) in [-0.25f32, -0.5, -0.75].into_iter().enumerate() {
        host.begin();
        passes(&mut host);
        set_block(&mut host, proxy, LIVE | static_block_flags::PROXY, ALL_LAYERS, fade);
        host.plan();
        // its two rows, in each of the two passes; none of the 63 others
        assert!(asked(&host) <= 4, "frame {frame}: asked about {} rows", asked(&host));
        let want: Vec<(u32, f32)> = rows.iter().map(|&r| (row(r) as u32, fade)).collect();
        for pass in [0, 1] {
            assert_eq!(host.listed(pass, twin), want, "frame {frame}, pass {pass}");
            assert_eq!(host.rows_of(pass, b).len(), 63, "frame {frame}, pass {pass}");
        }
    }
    // whole: back in the batch itself, again by its own rows
    host.begin();
    passes(&mut host);
    set_block(&mut host, proxy, LIVE | static_block_flags::PROXY, ALL_LAYERS, 0.0);
    host.plan();
    assert!(asked(&host) <= 4, "whole: asked about {} rows", asked(&host));
    assert!(host.listed(0, twin).is_empty());
    assert_eq!(host.rows_of(0, b).len(), 65);
}

#[test]
fn a_render_origin_move_asks_the_rules_about_no_row() {
    let (mut host, proxy, cells, _, b, _) = world();
    let before = host.rows_of(0, b);
    host.begin();
    passes(&mut host);
    // every block's bounds rewritten, nothing the rules read
    for (i, &blk) in [proxy].iter().chain(&cells).enumerate() {
        write_bounds(&mut host, blk, 100.0 + i as f32);
    }
    host.plan();
    assert_eq!(asked(&host), 0);
    assert_eq!(host.rows_of(0, b), before);
    // and a cell hidden in the same frame as a move asks about that cell's row alone
    host.begin();
    passes(&mut host);
    for (i, &blk) in [proxy].iter().chain(&cells).enumerate() {
        write_bounds(&mut host, blk, 200.0 + i as f32);
    }
    set_block(&mut host, cells[1], LIVE, 0, 0.0);
    host.plan();
    assert!(asked(&host) <= 2, "asked about {} rows", asked(&host));
    assert_eq!(host.rows_of(0, b).len(), before.len() - 1);
}
