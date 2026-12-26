//! HLOD proxies as occluders (task D24; occlusion role 4, `PROXY`): a proxy occludes, as an `auto` occluder with its
//! occluder geometry, only while its static block shows it whole (live, on a shown layer, fade 0), and it need not be
//! a member of the selection (a proxy has no visibility slot). A row of a static block its block hides or fades does
//! not occlude, whatever its role.

mod occlusion_host;

use occlusion_host::common;
use occlusion_host::{capacities, cube, looking_z, placed, Host, DRAWABLE};
use render_abi::tables::static_block_flags;
use render_abi::{Capacities, Drawable, StaticBlock};
use render_core::occlusion::{role, Buffer, OcclusionRow, OcclusionTier};
use render_core::scene;

const STATIC_BLOCKS: u32 = 23;
const CUBE: u32 = 1;
const UNIT: [f32; 6] = [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5];
const NO_SLOT: u32 = u32::MAX;
const LIVE: u16 = static_block_flags::LIVE;

struct Scene {
    host: Host,
    wall: u32,
    behind: u32,
    block: u32,
}

fn write_block<T>(host: &mut Host, block: u32, column: usize, value: T) {
    let log_rows = host.capacities.log_rows;
    common::write(&mut host.core, STATIC_BLOCKS, column, common::row(block), value, 1, log_rows);
}

fn write_drawable<T>(host: &mut Host, handle: u32, column: usize, value: T, group: &str) {
    let log_rows = host.capacities.log_rows;
    common::write(&mut host.core, DRAWABLE, column, common::row(handle), value, common::group(group), log_rows);
}

impl Scene {
    /// A wall (a row of one static block, of role `role` and slot `slot`) between the eye and a cube behind it (an
    /// occludee of slot 0), the block live on every layer.
    fn new(role: u8, slot: u32) -> Scene {
        let mut host = Host::new(
            Capacities {
                static_blocks: 2,
                ..capacities(3, 1, 2)
            },
            true,
        );
        host.tier(OcclusionTier {
            buffer: Buffer::Low,
            budget: 10_000,
            views: 1,
        });
        let (positions, indices, neighbors) = cube();
        host.geometry(CUBE, &positions, &indices, &[0.0; 12], &neighbors, 0.0);
        host.occluder(1, &[CUBE], UNIT, true);
        host.begin(1);
        let block = scene::try_alloc(&mut host.core.scene, STATIC_BLOCKS);
        assert_ne!(block, 0);
        let wall = host.drawable(UNIT, placed([0.0, 0.0, 6.0], [14.0, 9.0, 0.5]), slot, 0);
        let behind = host.drawable(UNIT, placed([0.5, 0.3, 12.0], [1.0, 1.0, 1.0]), 0, 0);
        for (handle, r) in [(wall, role), (behind, role::OCCLUDEE)] {
            write_drawable(&mut host, handle, Drawable::layer_mask.index(), 1u32, "FLAGS");
            host.row(handle, OcclusionRow { role: r, bounds: true, occluder: 1 });
        }
        write_drawable(&mut host, wall, Drawable::block.index(), common::row(block) as u32, "IDENTITY");
        let mut s = Scene { host, wall, behind, block };
        s.set_block(LIVE, u32::MAX, 0.0);
        let (matrix, planes, input) = looking_z([0.0; 3], 16.0 / 9.0);
        s.host.view(0, 1, 0, matrix, planes, input);
        s.host.all_drawn(0);
        s
    }

    fn set_block(&mut self, flags: u16, layers: u32, fade: f32) {
        let b = self.block;
        write_block(&mut self.host, b, StaticBlock::flags.index(), flags);
        write_block(&mut self.host, b, StaticBlock::layer_mask.index(), layers);
        write_block(&mut self.host, b, StaticBlock::fade.index(), fade);
    }

    /// Plans a frame: whether the cube behind is occluded, and whether the wall was rasterised.
    fn plan(&mut self) -> (bool, bool) {
        self.host.plan();
        let behind = common::row(self.behind) as u32;
        let wall = common::row(self.wall) as u32;
        let out = (self.host.occluded(0).contains(&behind), self.host.occluders(0).contains(&wall));
        self.host.begin(1);
        self.host.all_drawn(0);
        out
    }
}

#[test]
fn a_proxy_outside_the_selection_occludes_while_its_block_shows_it_whole() {
    // the layout's constant, which the stage's `role::PROXY` equals
    let mut s = Scene::new(render_abi::tables::occlusion_role::PROXY, NO_SLOT);
    assert_eq!(s.plan(), (true, true), "whole: the proxy occludes the cube behind it");
    s.set_block(LIVE, u32::MAX, -0.5);
    assert_eq!(s.plan(), (false, false), "mid-crossfade (dissolving): no occluder");
    s.set_block(LIVE, 0, 0.0);
    assert_eq!(s.plan(), (false, false), "hidden by its block's layers");
    s.set_block(0, u32::MAX, 0.0);
    assert_eq!(s.plan(), (false, false), "its block not live");
    s.set_block(LIVE, u32::MAX, 0.0);
    assert_eq!(s.plan(), (true, true), "whole again");
}

#[test]
fn a_proxy_occludes_whatever_its_width_on_screen() {
    // A wall far thinner than two buffer pixels on its narrowest side (its depth): an `auto` row is no occluder, a
    // proxy is (`layouts.md` §12, `occlusion_role` 4: "whatever its width").
    for (r, slot, occludes) in [(role::AUTO, 1, false), (role::PROXY, NO_SLOT, true)] {
        let mut s = Scene::new(r, slot);
        let wall = s.wall;
        let thin = placed([0.0, 0.0, 6.0], [14.0, 9.0, 0.001]);
        write_drawable(&mut s.host, wall, Drawable::world.index(), thin, "TRANSFORM");
        assert_eq!(s.plan(), (occludes, occludes), "role {r}");
    }
}

#[test]
fn proxies_take_what_the_renderers_left_of_the_budget() {
    // Room for one cube: the renderer nearer the eye's edge (smaller on screen than the proxy) is taken, the proxy
    // after it finds no room (`OcclusionPass.gatherProxyOccluders` appends proxies after the renderers).
    let mut s = Scene::new(role::PROXY, NO_SLOT);
    s.host.tier(OcclusionTier {
        buffer: Buffer::Low,
        budget: 12,
        views: 1,
    });
    assert_eq!(s.plan(), (true, true), "alone, the proxy fits the budget");
    let small = s.host.drawable(UNIT, placed([0.0, 0.0, 8.0], [3.0, 3.0, 0.5]), 1, 0);
    write_drawable(&mut s.host, small, Drawable::layer_mask.index(), 1u32, "FLAGS");
    s.host.row(small, OcclusionRow { role: role::AUTO, bounds: true, occluder: 1 });
    s.host.all_drawn(0);
    s.host.plan();
    let occluders = s.host.occluders(0);
    assert!(occluders.contains(&(common::row(small) as u32)), "the renderer is taken: {occluders:?}");
    assert!(!occluders.contains(&(common::row(s.wall) as u32)), "the proxy finds no room: {occluders:?}");
}

#[test]
fn a_member_of_a_block_occludes_only_while_its_block_shows_it_whole() {
    let mut s = Scene::new(role::AUTO, 1);
    assert_eq!(s.plan(), (true, true));
    s.set_block(LIVE, 0, 0.0);
    assert_eq!(s.plan(), (false, false), "a row its block hides is no occluder");
    s.set_block(LIVE, u32::MAX, -0.25);
    assert_eq!(s.plan(), (false, false), "nor one its block fades");
}
