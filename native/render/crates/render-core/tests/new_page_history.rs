//! What a core keeps of the page before when a packet says the page is a new one (`packet_flags::NEW_PAGE`; the
//! register's D30 and D31): nothing by group row or by view key. The page made again hands out rows from the first
//! and numbers the cameras in the order it meets them, so a row and a view key name other things than they did.
//! And of a group whose row the same page used again before the worker heard of its free (D35): nothing either.
//!
//! Through the packet interface alone: a page's core written as the TypeScript writes it and packed, a worker's core
//! that applies the packets and plans, and the levels it publishes.

mod lod_host;

use lod_host::{camera, capacities, common, group, Host, Seen, VIEW};
use render_abi::tables::{lod_group_flags, packet_flags, tier_flags};
use render_abi::{frame_flags, LodGroup as Row, PacketHeader, View, ViewParams, WireRecord};
use render_core::lod::{LodGroup, LodView, NO_LEVEL};
use render_core::scene::{self, packet};
use render_core::{frame, Capacities, Core, FrameSettings, Status};

const LOD_GROUP: u32 = 19;
const VIEW_PARAMS: u32 = 20;
/// Table 19's one dirty group, `ALL`.
const ALL: u8 = 1;
const RESYNC: u32 = frame_flags::FULL_RESYNC;

fn caps() -> Capacities {
    capacities(6, 2)
}

/// A page: the core the World writes, whose frames cross as packets.
struct Page(Host);

impl Page {
    fn new() -> Page {
        Page(Host::new(caps(), false))
    }

    /// One frame of the page as its packet: the views (key and input), then `writes`.
    fn frame(
        &mut self,
        number: u32,
        flags: u32,
        views: &[(u32, LodView)],
        writes: impl FnOnce(&mut Host),
    ) -> Vec<u8> {
        self.frame_of(number, flags | frame_flags::LOD_SELECT, views, writes)
    }

    /// The same with `flags` alone: a frame whose levels the core does not select, unless they say so.
    fn frame_of(
        &mut self,
        number: u32,
        flags: u32,
        views: &[(u32, LodView)],
        writes: impl FnOnce(&mut Host),
    ) -> Vec<u8> {
        let host = &mut self.0;
        let settings = FrameSettings {
            frame: number,
            flags,
            view_count: views.len() as u16,
            time: f64::from(number) * 0.1,
            fade_time: f64::from(number) * 0.1,
            lod_bias: 1.0,
            tier_flags: tier_flags::LOD_CROSSFADE,
            ..FrameSettings::default()
        };
        assert_eq!(
            frame::frame_begin(&mut host.core, &host.capacities, &settings),
            Status::Ok
        );
        for (v, (key, input)) in views.iter().enumerate() {
            let core = &mut host.core;
            // SAFETY (each write): `cell` checked the row; each column is named with its own type.
            unsafe {
                common::cell::<u32>(core, VIEW, View::key_hash.index(), v).write(*key);
                common::cell::<[f64; 3]>(core, VIEW_PARAMS, ViewParams::eye.index(), v)
                    .write(input.position);
                common::cell::<f64>(core, VIEW_PARAMS, ViewParams::fov_y.index(), v)
                    .write(input.fov_y);
            }
        }
        writes(host);
        let mut out = vec![0u8; 1 << 20];
        let length = packet::pack(&mut host.core, &mut out) as usize;
        assert_ne!(length, 0, "the packet did not fit");
        out.truncate(length);
        out
    }
}

/// A new row of the page's table 19 holding `g`; its handle.
fn add_group(host: &mut Host, g: &LodGroup) -> u32 {
    let handle = scene::try_alloc(&mut host.core.scene, LOD_GROUP);
    assert_ne!(handle, 0);
    let (row, log_rows) = (common::row(handle), host.capacities.log_rows);
    let core = &mut host.core;
    common::write(core, LOD_GROUP, Row::flags.index(), row, lod_group_flags::LIVE, ALL, log_rows);
    common::write(core, LOD_GROUP, Row::sphere.index(), row, g.sphere, ALL, log_rows);
    common::write(core, LOD_GROUP, Row::size.index(), row, g.size, ALL, log_rows);
    common::write(core, LOD_GROUP, Row::heights.index(), row, g.heights, ALL, log_rows);
    common::write(core, LOD_GROUP, Row::count.index(), row, g.count, ALL, log_rows);
    common::write(core, LOD_GROUP, Row::force_level.index(), row, g.force_level, ALL, log_rows);
    common::write(core, LOD_GROUP, Row::fade_duration.index(), row, g.fade_duration, ALL, log_rows);
    handle
}

impl Page {
    /// `older` and `newer`, two packets of this page the worker took neither of, as one.
    fn merge(&mut self, older: &[u8], newer: &[u8]) -> Vec<u8> {
        let mut merged = vec![0u8; 1 << 20];
        let length = packet::merge(&mut self.0.core, older, newer, &mut merged) as usize;
        assert_ne!(length, 0, "the merge failed");
        merged.truncate(length);
        merged
    }
}

/// The worker's core: it applies packets and plans, and selects the levels.
struct Worker(Host);

impl Worker {
    fn new() -> Worker {
        Worker(Host::new(caps(), false))
    }

    fn frame(&mut self, bytes: &[u8]) {
        let core: &mut Core = &mut self.0.core;
        let (capacities, settings) = packet::frame_records(bytes).expect("a packet's records");
        assert_eq!(frame::frame_begin(core, &capacities, &settings), Status::Ok);
        assert!(packet::apply(core, bytes));
        frame::plan(core);
    }

    fn seen(&self, view: u32, drawable: u32) -> Seen {
        self.0.seen(view, drawable)
    }
}

/// `packet` as the first a page made again sends.
fn of_a_new_page(mut packet: Vec<u8>) -> Vec<u8> {
    let mut header = PacketHeader::decode(&packet).unwrap();
    header.flags |= packet_flags::NEW_PAGE;
    header.encode_into(&mut packet).unwrap();
    packet
}

/// A group two units high whose level is 0 from a height of 0.5 on, then 1, that crossfades over a second; at `z`
/// from a camera at the origin it is `1 / z` high.
fn fading(z: f32) -> LodGroup {
    LodGroup {
        fade_duration: 1.0,
        ..group([0.0, 0.0, z], 1.0, 2.0, &[0.5, 0.01])
    }
}

const EYE: [f64; 3] = [0.0; 3];

/// What a drawable shows at `level` with no crossfade.
fn still_at(seen: Seen, level: u8) {
    assert_eq!(
        (seen.level, seen.fade_level, seen.fade_bits, seen.fading),
        (level, NO_LEVEL, 0, false)
    );
}

/// A worker that drew one far group (level 1) for two frames, and the drawable's handle.
fn worker_of_a_far_group() -> (Worker, u32) {
    let (mut page, mut worker) = (Page::new(), Worker::new());
    let views = [(1, camera(EYE))];
    let mut old = 0;
    let bytes = page.frame(1, 0, &views, |host| {
        let row = common::row(add_group(host, &fading(4.0))) as u32;
        old = host.drawable(row, false);
    });
    worker.frame(&bytes);
    worker.frame(&page.frame(2, 0, &views, |_| {}));
    still_at(worker.seen(0, old), 1);
    (worker, old)
}

#[test]
fn a_group_of_a_new_page_starts_at_its_own_level_with_no_fade_from_the_group_that_had_its_row() {
    let (mut worker, old) = worker_of_a_far_group();
    // the page is made again; its first group, in the old one's row, is near: level 0
    let mut page = Page::new();
    let views = [(1, camera(EYE))];
    let mut new = 0;
    let bytes = page.frame(3, RESYNC, &views, |host| {
        let row = common::row(add_group(host, &fading(1.5))) as u32;
        new = host.drawable(row, false);
    });
    assert_eq!(new, old, "the new page hands out the same row");
    worker.frame(&of_a_new_page(bytes));
    still_at(worker.seen(0, new), 0);
    worker.frame(&page.frame(4, 0, &views, |_| {}));
    still_at(worker.seen(0, new), 0);
}

#[test]
fn a_group_of_a_new_page_inside_the_hysteresis_band_takes_the_level_its_height_gives() {
    let (mut worker, _) = worker_of_a_far_group();
    // 0.51 high: level 0 by its height, and within a tenth of the threshold, where a group that was at 1 stays
    let mut page = Page::new();
    let views = [(1, camera(EYE))];
    let mut new = 0;
    let bytes = page.frame(3, RESYNC, &views, |host| {
        let row = common::row(add_group(host, &fading(1.0 / 0.51))) as u32;
        new = host.drawable(row, false);
    });
    worker.frame(&of_a_new_page(bytes));
    still_at(worker.seen(0, new), 0);
}

#[test]
fn a_merged_packet_of_a_new_page_forgets_the_levels_too() {
    let (mut worker, _) = worker_of_a_far_group();
    let mut page = Page::new();
    let views = [(1, camera(EYE))];
    let mut new = 0;
    let older = of_a_new_page(page.frame(3, RESYNC, &views, |host| {
        let row = common::row(add_group(host, &fading(1.5))) as u32;
        new = host.drawable(row, false);
    }));
    let newer = page.frame(4, 0, &views, |_| {});
    worker.frame(&page.merge(&older, &newer));
    still_at(worker.seen(0, new), 0);
}

#[test]
fn cameras_whose_keys_a_new_page_swapped_do_not_take_each_others_levels() {
    let (mut page, mut worker) = (Page::new(), Worker::new());
    // one group between two cameras: near the first (level 0), far from the second (level 1)
    let (near, far) = (camera([0.0, 0.0, 2.5]), camera([0.0, 0.0, 0.0]));
    let make = |host: &mut Host| {
        let row = common::row(add_group(host, &fading(4.0))) as u32;
        host.drawable(row, false)
    };
    let mut shown = 0;
    worker.frame(&page.frame(1, 0, &[(1, near), (2, far)], |host| shown = make(host)));
    still_at(worker.seen(0, shown), 0);
    still_at(worker.seen(1, shown), 1);
    // the new page met the cameras in the other order: each has the key the other had
    let mut page = Page::new();
    let bytes = page.frame(2, RESYNC, &[(2, near), (1, far)], |host| {
        make(host);
    });
    worker.frame(&of_a_new_page(bytes));
    still_at(worker.seen(0, shown), 0);
    still_at(worker.seen(1, shown), 1);
}

#[test]
fn a_resync_of_the_page_the_worker_knows_keeps_the_levels() {
    let (mut page, mut worker) = (Page::new(), Worker::new());
    let mut shown = 0;
    let bytes = page.frame(1, 0, &[(1, camera(EYE))], |host| {
        let row = common::row(add_group(host, &fading(4.0))) as u32;
        shown = host.drawable(row, false);
    });
    worker.frame(&bytes);
    // the camera came near: the level changes, and its crossfade starts though the packet is whole
    let bytes = page.frame(2, RESYNC, &[(1, camera([0.0, 0.0, 2.5]))], |_| {});
    worker.frame(&bytes);
    let seen = worker.seen(0, shown);
    assert_eq!((seen.level, seen.fade_level, seen.fading), (0, 1, true));
}

/// How the free of a row and its next object reach a worker that took no packet between the two.
#[derive(Clone, Copy, Debug)]
enum Reuse {
    /// The two frames' packets merged.
    Merged,
    /// The same, the older of them with every table whole.
    MergedOverWhole,
    /// Both lost, and the page's full resync after them.
    Resync,
}

/// The register's D35: a row the page freed and handed out again between two packets of the worker's holds another
/// object, though the page is the one the worker knows and no free reached it.
#[test]
fn a_group_in_a_row_used_again_starts_at_its_own_level_with_no_fade_from_the_one_before() {
    for reuse in [Reuse::Merged, Reuse::MergedOverWhole, Reuse::Resync] {
        // near: level 0 by its height; and inside the hysteresis band, where a group that was at 1 stays
        for z in [1.5, 1.0 / 0.51] {
            let (mut page, mut worker) = (Page::new(), Worker::new());
            let views = [(1, camera(EYE))];
            let (mut group, mut shown) = (0, 0);
            let bytes = page.frame(1, 0, &views, |host| {
                group = add_group(host, &fading(4.0));
                shown = host.drawable(common::row(group) as u32, false);
            });
            worker.frame(&bytes);
            worker.frame(&page.frame(2, 0, &views, |_| {}));
            still_at(worker.seen(0, shown), 1);

            let whole = if let Reuse::MergedOverWhole = reuse { RESYNC } else { 0 };
            let older = page.frame(3, whole, &views, |host| {
                scene::free(&mut host.core.scene, LOD_GROUP, group);
            });
            let newer = page.frame(4, 0, &views, |host| {
                let new = add_group(host, &fading(z));
                assert_eq!(common::row(new), common::row(group), "the page hands the row out again");
                assert_ne!(new, group, "for another group");
            });
            let (bytes, number) = match reuse {
                Reuse::Resync => (page.frame(5, RESYNC, &views, |_| {}), 6),
                _ => (page.merge(&older, &newer), 5),
            };
            worker.frame(&bytes);
            still_at(worker.seen(0, shown), 0);
            worker.frame(&page.frame(number, 0, &views, |_| {}));
            still_at(worker.seen(0, shown), 0);
        }
    }
}

/// The register's D38: the row is used again while the core selects no level (`LOD_SELECT` off), and then it does.
#[test]
fn a_group_in_a_row_used_again_while_selection_is_off_starts_at_its_own_level_with_no_fade() {
    // the free and the next group each in a packet the worker took (a freed row), or merged (a renewed one)
    for merged in [false, true] {
        // near: level 0 by its height; and inside the hysteresis band, where a group that was at 1 stays
        for z in [1.5, 1.0 / 0.51] {
            let (mut page, mut worker) = (Page::new(), Worker::new());
            let views = [(1, camera(EYE))];
            let (mut group, mut shown) = (0, 0);
            let bytes = page.frame(1, 0, &views, |host| {
                group = add_group(host, &fading(4.0));
                shown = host.drawable(common::row(group) as u32, false);
            });
            worker.frame(&bytes);
            worker.frame(&page.frame(2, 0, &views, |_| {}));
            still_at(worker.seen(0, shown), 1);

            worker.frame(&page.frame_of(3, 0, &views, |_| {}));
            let older = page.frame_of(4, 0, &views, |host| {
                scene::free(&mut host.core.scene, LOD_GROUP, group);
            });
            let newer = page.frame_of(5, 0, &views, |host| {
                let new = add_group(host, &fading(z));
                assert_eq!(common::row(new), common::row(group), "the page hands the row out again");
            });
            if merged {
                worker.frame(&page.merge(&older, &newer));
            } else {
                worker.frame(&older);
                worker.frame(&newer);
            }
            worker.frame(&page.frame(6, 0, &views, |_| {}));
            still_at(worker.seen(0, shown), 0);
            worker.frame(&page.frame(7, 0, &views, |_| {}));
            still_at(worker.seen(0, shown), 0);
        }
    }
}

/// What the switch costs the groups that stay: nothing. A level changed while it was off is a change when it is on.
#[test]
fn a_group_that_stays_keeps_its_level_while_selection_is_off() {
    let (mut page, mut worker) = (Page::new(), Worker::new());
    let mut shown = 0;
    let bytes = page.frame(1, 0, &[(1, camera(EYE))], |host| {
        let row = common::row(add_group(host, &fading(4.0))) as u32;
        shown = host.drawable(row, false);
    });
    worker.frame(&bytes);
    let near = [(1, camera([0.0, 0.0, 2.5]))];
    worker.frame(&page.frame_of(2, 0, &near, |_| {}));
    worker.frame(&page.frame(3, 0, &near, |_| {}));
    let seen = worker.seen(0, shown);
    assert_eq!((seen.level, seen.fade_level, seen.fading), (0, 1, true));
}

/// The other groups of such a packet are the ones the worker knows.
#[test]
fn a_row_used_again_costs_no_other_group_its_level() {
    let (mut page, mut worker) = (Page::new(), Worker::new());
    let (mut group, mut shown) = (0, 0);
    let bytes = page.frame(1, 0, &[(1, camera(EYE))], |host| {
        group = add_group(host, &fading(4.0));
        let row = common::row(add_group(host, &fading(4.0))) as u32;
        shown = host.drawable(row, false);
    });
    worker.frame(&bytes);
    // the camera came near as the other group's row was used again: this one's level changes, with its crossfade
    let near = [(1, camera([0.0, 0.0, 2.5]))];
    let older = page.frame(2, 0, &near, |host| scene::free(&mut host.core.scene, LOD_GROUP, group));
    let newer = page.frame(3, 0, &near, |host| {
        add_group(host, &fading(4.0));
    });
    worker.frame(&page.merge(&older, &newer));
    let seen = worker.seen(0, shown);
    assert_eq!((seen.level, seen.fade_level, seen.fading), (0, 1, true));
}
