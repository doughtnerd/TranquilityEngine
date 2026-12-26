//! The batching stage's rule 4 (task D24, `batch/mod.rs` "The rules"): a drawable of a static block (`Drawable.block`,
//! a row of the static block table, id 23) is listed only while its block is live and the block's `layer_mask` meets
//! its own, and an HLOD proxy's block that fades lists its rows in their batches' fading twins with the block's fade,
//! in the views and in the casters pass. A block written alone (no row of it written) changes the lists the same
//! frame: the stage does not make them from last frame's.

mod batch_host;

use batch_host::common;
use batch_host::{capacities, row, translation, Host, Input, FADES, KIND_CASTERS, KIND_VIEW, SEEN_ONLY};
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
