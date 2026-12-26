//! An HLOD proxy's caster texel (task D24; ADR 0786 §2.4 "Shadows", the engine's `hlodCasterTexel`): a proxy casts
//! only into the cascades whose texel (the map's width in metres over its texels, from the cascade view's
//! orthographic matrix and map size) is at least its block's `caster_texel`; a texel of 0 casts into every cascade,
//! and a drawable of no block is never held back.

mod casters_host;

use casters_host::cull_host::common::{self, row};
use casters_host::cull_host::{cube, translation};
use casters_host::{capacities, Cascade, Host, CASCADE, DRAWABLE};
use render_abi::tables::{pass_which, static_block_flags};
use render_abi::{CascadeView, Drawable, StaticBlock};
use render_core::scene;

const STATIC_BLOCKS: u32 = 23;

/// An orthographic view-projection `width` metres wide (column-major; only its x row is read for the texel).
fn ortho(width: f32) -> [f32; 16] {
    let mut m = [0.0f32; 16];
    m[0] = 2.0 / width;
    m[5] = 2.0 / width;
    m[10] = 1.0;
    m[15] = 1.0;
    m
}

/// The cascade views' matrices and map sizes, after `begin` wrote their planes.
fn place(host: &mut Host, widths: &[f32]) {
    for (view, &width) in widths.iter().enumerate() {
        // SAFETY: `cell` checked the row.
        unsafe {
            common::cell::<[f32; 16]>(&mut host.core, CASCADE, CascadeView::view_projection.index(), view).write(ortho(width));
            common::cell::<u16>(&mut host.core, CASCADE, CascadeView::map_size.index(), view).write(1024);
        }
    }
}

fn write<T>(host: &mut Host, table: u32, column: usize, handle: u32, value: T, group: u8) {
    let log_rows = host.capacities.log_rows;
    common::write(&mut host.core, table, column, row(handle), value, group, log_rows);
}

/// A live static block on every layer whose proxies cast down to `texel` metres.
fn block(host: &mut Host, texel: f32) -> u32 {
    let handle = scene::try_alloc(&mut host.core.scene, STATIC_BLOCKS);
    assert_ne!(handle, 0);
    write(host, STATIC_BLOCKS, StaticBlock::flags.index(), handle, static_block_flags::LIVE | static_block_flags::PROXY, 1);
    write(host, STATIC_BLOCKS, StaticBlock::layer_mask.index(), handle, u32::MAX, 1);
    write(host, STATIC_BLOCKS, StaticBlock::caster_texel.index(), handle, texel, 1);
    handle
}

/// Drawable `handle` on layer 0 and a row of `block` (0: none).
fn of_block(host: &mut Host, handle: u32, block: u32) {
    write(host, DRAWABLE, Drawable::layer_mask.index(), handle, 1u32, common::group("FLAGS"));
    let block_row = if block == 0 { 0 } else { row(block) as u32 };
    write(host, DRAWABLE, Drawable::block.index(), handle, block_row, common::group("IDENTITY"));
}

#[test]
fn a_proxy_casts_only_into_the_cascades_whose_texel_reaches_its_own() {
    let mut caps = capacities(8, 4, 16, 32, 64);
    caps.static_blocks = 4;
    let mut host = Host::new(caps);
    let everything = || Cascade {
        planes: Vec::new(),
        size: [0.0; 4],
    };
    host.cascades = vec![everything(), everything()];
    // a near cascade 10 m wide (texel ~0.01 m) and a far one 1,000 m wide (texel ~0.98 m)
    let near = host.cascade_pass(0, pass_which::ALL, 0);
    let far = host.cascade_pass(1, pass_which::ALL, 0);
    host.begin();
    place(&mut host, &[10.0, 1000.0]);
    let batch = host.plain_batch(cube(0.5));
    let coarse = block(&mut host, 0.5);
    let every = block(&mut host, 0.0);
    let plain = host.caster(batch, translation(0.0, 0.0, 0.0), 0);
    let proxy = host.caster(batch, translation(1.0, 0.0, 0.0), 0);
    let anywhere = host.caster(batch, translation(2.0, 0.0, 0.0), 0);
    of_block(&mut host, plain, 0);
    of_block(&mut host, proxy, coarse);
    of_block(&mut host, anywhere, every);
    host.run();
    assert_eq!(host.drawn(near), [row(plain) as u32, row(anywhere) as u32], "the near cascade is finer than the proxy's texel");
    assert_eq!(host.drawn(far), [row(plain) as u32, row(proxy) as u32, row(anywhere) as u32]);

    // the far cascade narrowed below the proxy's texel (500 m: ~0.49 m a texel)
    host.begin();
    place(&mut host, &[10.0, 500.0]);
    host.run();
    assert_eq!(host.drawn(far), [row(plain) as u32, row(anywhere) as u32]);
}
