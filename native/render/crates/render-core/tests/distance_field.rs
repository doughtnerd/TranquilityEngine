//! The distance field's kind on the null device (CM4, task D8c1): what a frame writes and dispatches, and what is in the
//! field, through the tables a host writes and the frame it runs.

mod distance_field_host;
mod gbuffer_host;

use distance_field_host::{at, Seen, World, ALL, DESKTOP};
use render_abi::tables::{field_instance_flags, field_shape};
use render_abi::{Drawable, FieldInstance, Mesh, Terrain};
use render_core::kernels::field::layout::{clipmap, field_entry, instance, instance_source};
use render_core::gpu::KEEP_FRAMES;
use render_core::Status;
use render_device::Caps;

const CLIPMAPS: usize = 4;
const BRICKS: u32 = 4 * 16 * 16 * 16;
const ROW: usize = instance::WORDS as usize * 4;

fn merged(frames: &[Seen]) -> u32 {
    frames.iter().map(Seen::merged).sum()
}

/// The clipmaps whose readers' block, as `seen` wrote it, has a box to trust.
fn valid(seen: &Seen) -> usize {
    let words = seen.words("field.uniforms", 0, 64).expect("the readers are told");
    let boxes = (0..CLIPMAPS).map(|k| &words[k * clipmap::WORDS as usize..]).filter(|map| {
        let (min, max) = (clipmap::VALID_MIN as usize, clipmap::VALID_MAX as usize);
        (0..3).all(|a| f32::from_bits(map[min + a]) < f32::from_bits(map[max + a]))
    });
    boxes.count()
}

/// A settled scene of a floor and a box that moves: the box' drawable, its row.
fn town() -> (World, [u32; 2]) {
    let mut world = World::new();
    let cube = world.mesh(field_shape::BOX);
    world.put(cube, at([0.0, -10.5, 0.0], 20.0));
    let mover = world.put(cube, at([1.0, 0.0, 2.0], 1.0));
    world.end();
    world.settle();
    (world, mover)
}

#[test]
fn a_scene_is_merged_whole_and_a_still_one_costs_nothing() {
    let mut world = World::new();
    let cube = world.mesh(field_shape::BOX);
    world.put(cube, at([1.0, 0.0, 2.0], 1.0));
    let first = world.end();
    assert!(first.dispatches.is_empty(), "the kernels are not made yet");
    assert!(world.field().clipmaps().iter().all(|map| map.is_empty()), "and nothing may be trusted");
    let frames = world.settle();
    assert_eq!(merged(&frames), BRICKS, "every brick of the four clipmaps, once");
    assert!(world.field().clipmaps().iter().all(|map| !map.is_empty()));
    for _ in 0..40 {
        assert!(world.frame().is_nothing());
    }
}

#[test]
fn a_mover_writes_its_row_and_merges_its_bricks() {
    let (mut world, [drawable, row]) = town();
    for step in 1..=4 {
        world.begin();
        world.place(drawable, at([1.0 + 0.1 * step as f32, 0.0, 2.0], 1.0));
        let seen = world.end();
        assert_eq!(seen.bytes_of("field.instances"), ROW, "one row");
        assert_eq!(seen.words("field.instances", (row & 0xffff) as u64 * ROW as u64, 24).map(|_| ()), Some(()), "its own");
        assert!((1..300).contains(&seen.merged()), "{:?}", world.field().stats());
    }
    let after = world.settle();
    assert!(after.iter().all(|seen| seen.merged() < 300), "until it has stood long enough to be still");
}

/// A thing that emits says so in its row, for global illumination's faces (K136), and its bricks merge again when it
/// begins to. One that flickers stays an emitter, so what it touches merges once.
#[test]
fn a_thing_that_begins_to_glow_merges_its_bricks_once() {
    use render_core::kernels::field::layout::instance_flags;
    let (mut world, [_, row]) = town();
    let mut shine = |light: f32| {
        world.begin();
        world.set(FieldInstance::DESC.id, FieldInstance::emission.index(), row, [light, 0.0, 0.0], ALL);
        let mut seen = vec![world.end()];
        seen.extend(world.settle());
        let flags = World::instance(&seen, row).map(|words| words[instance::FLAGS as usize] & instance_flags::EMISSIVE);
        (flags, merged(&seen))
    };
    let (flags, bricks) = shine(4.0);
    assert_eq!(flags, Some(instance_flags::EMISSIVE));
    assert!((1..300).contains(&bricks), "{bricks}");
    for light in [0.0, 9.0, 0.0] {
        assert_eq!(shine(light), (None, 0), "it was one already");
    }
}

#[test]
fn a_device_without_the_storage_format_has_no_field_and_says_so_once() {
    let mut world = World::on(Caps { texture_formats_tier1: false, ..DESKTOP });
    let cube = world.mesh(field_shape::BOX);
    world.put(cube, at([1.0, 0.0, 2.0], 1.0));
    for _ in 0..5 {
        let seen = world.end();
        assert!(seen.is_nothing(), "and the rest of the frame draws {seen:?}");
        assert_eq!(world.field().rules(), None);
        world.begin();
    }
    let said = world.said();
    assert_eq!(said.len(), 1, "{said:?}");
    assert!(said[0].contains("the device has no texture-formats-tier1"), "{said:?}");
}

#[test]
fn a_new_device_gets_everything_again() {
    let mut world = World::new();
    let rock = world.baked();
    assert_eq!(world.send(rock, 16, 90), Status::Ok);
    world.put(rock, at([0.0, 0.0, 3.0], 1.0));
    world.end();
    let first = world.settle();
    let texels: u64 = first.iter().flat_map(|seen| &seen.texels).sum();
    assert_eq!(texels, 16 * 16 * 16 + 8 * 8 * 8);
    world.replace_device(DESKTOP);
    world.begin();
    let seen = world.end();
    assert!(world.field().clipmaps().iter().all(|map| map.is_empty()), "nothing of the old one is trusted");
    let mut again = vec![seen];
    again.extend(world.settle());
    assert!((BRICKS..BRICKS + 600).contains(&merged(&again)), "all, and round the rock when its voxels came");
    assert_eq!(again.iter().flat_map(|seen| &seen.texels).sum::<u64>(), texels);
    assert!(again.iter().any(|seen| seen.words("field.instances", ROW as u64, 24).is_some()));
}

#[test]
fn a_cut_trusts_nothing_until_it_is_merged() {
    let (mut world, _) = town();
    world.eye = [5000.0, 0.0, 0.0];
    let mut frames = vec![world.frame()];
    assert!(world.field().clipmaps()[0].placed);
    assert!(valid(&frames[0]) < CLIPMAPS, "half of the bricks a frame");
    frames.extend(world.settle());
    assert_eq!(merged(&frames), BRICKS);
}

#[test]
fn a_move_of_the_render_origin_keeps_what_is_merged() {
    let (mut world, _) = town();
    world.eye = [1.0; 3]; // (nowhere near where a clipmap scrolls)
    world.settle();
    let before = *world.field().clipmaps();
    // A voxel's place in its texture is its place in the world, wrapped: it stays where the space moves by whole
    // clipmaps, of which the largest is 409.6 m.
    let by = 409.6 * 2.0;
    world.origin = [by, 0.0, 0.0];
    world.eye = [1.0 - by, 1.0, 1.0];
    let mut frames = vec![world.frame()];
    assert!(world.field().clipmaps().iter().all(|map| !map.is_empty()));
    // What a ray may trust in that very frame is what it could before.
    assert_eq!(valid(&frames[0]), CLIPMAPS, "the valid boxes went with the space");
    for (map, before) in world.field().clipmaps().iter().zip(before) {
        assert_ne!(map.origin, before.origin);
    }
    frames.extend(world.settle());
    assert_eq!(merged(&frames), 0, "the content is at the same place");
    // By what is no brick's length, the voxels cannot be kept.
    world.origin = [by + 0.13, 0.0, 0.0];
    world.eye = [0.87 - by, 1.0, 1.0];
    let first = world.frame();
    assert!(world.field().clipmaps().iter().all(|map| map.is_empty()) || first.merged() > 0);
    let rest = world.settle();
    assert_eq!(first.merged() + merged(&rest), BRICKS);
}

#[test]
fn a_mesh_is_left_out_and_counted_until_its_voxels_come() {
    let mut world = World::new();
    let rock = world.baked();
    let [_, row] = world.put(rock, at([0.0, 0.0, 3.0], 1.0));
    world.end();
    world.settle();
    let stats = world.field().stats();
    assert_eq!((stats.rows.instances, stats.rows.without_voxels, stats.pages), (0, 1, 0));

    assert_eq!(world.send(rock, 16, 90), Status::Ok);
    let frames = world.settle();
    let stats = world.field().stats();
    assert_eq!((stats.rows.instances, stats.rows.without_voxels, stats.pages), (1, 0, 1));
    let words = World::instance(&frames, row).expect("its row");
    let source = instance_source::MESH << instance_source::KIND_SHIFT | (rock & 0xffff);
    assert_eq!(words[instance::SOURCE as usize], source);
    assert!((1..600).contains(&merged(&frames)), "the bricks round it: {}", merged(&frames));
    // The entry says the field is there only when its voxels are.
    let index = (rock & 0xffff) as u64;
    let mut there = 0;
    for seen in &frames {
        there += seen.texels.iter().sum::<u64>();
        let bytes = u64::from(field_entry::WORDS) * 4;
        if let Some(entry) = seen.words("field.entries", index * bytes, field_entry::WORDS as usize) {
            assert!(entry[field_entry::FLAGS as usize] == 0 || there > 0, "{entry:?}");
        }
    }
    assert_eq!(there, 16 * 16 * 16 + 8 * 8 * 8);
    // The bricks round it merge with the voxels: in the frame that brings them or after it.
    let with = frames.iter().position(|seen| !seen.texels.is_empty()).expect("the frame of its voxels");
    assert!(merged(&frames[with..]) > 0, "nothing merged once they were there");
}

#[test]
fn a_page_is_made_when_a_field_needs_it() {
    let mut world = World::new();
    let rock = world.baked();
    world.put(rock, at([0.0, 0.0, 3.0], 1.0));
    world.end();
    let pages = |world: &World| -> Vec<String> {
        world.made().into_iter().filter(|label| label.contains("distance_field/atlas")).collect()
    };
    assert_eq!(pages(&world), ["distance_field/atlas/none"], "the one voxel that stands for the others");
    world.settle();
    assert_eq!(world.send(rock, 16, 90), Status::Ok);
    world.frame();
    let made: Vec<String> = pages(&world);
    assert_eq!(made, ["distance_field/atlas/0"]);
}

#[test]
fn the_uploads_of_a_frame_have_a_budget() {
    let mut world = World::new();
    for n in 0..12 {
        let rock = world.baked();
        assert_eq!(world.send(rock, 100, 90), Status::Ok);
        world.put(rock, at([n as f32, 0.0, 3.0], 1.0));
    }
    let mut frames = vec![world.end()];
    frames.extend(world.settle());
    let most = frames.iter().map(|seen| seen.texels.iter().sum::<u64>()).max().unwrap();
    let all: u64 = frames.iter().flat_map(|seen| &seen.texels).sum();
    assert_eq!(all, 12 * (100u64.pow(3) + 50u64.pow(3)));
    assert!((6_000_000..=8 << 20).contains(&most), "{most}");
    // Every mesh's mip before any mesh's whole field: each is in the field as soon as it can be, if coarsely.
    let sent: Vec<u64> = frames.iter().flat_map(|seen| &seen.texels).copied().collect();
    assert!(sent[..12].iter().all(|&texels| texels == 50u64.pow(3)), "{sent:?}");
}

#[test]
fn a_mesh_that_is_freed_leaves_the_field() {
    let (mut world, [drawable, row]) = town();
    world.begin();
    world.free(FieldInstance::DESC.id, row);
    world.free(Drawable::DESC.id, drawable);
    let mut frames = vec![world.end()];
    assert_eq!(world.field().stats().rows.instances, 1);
    frames.extend(world.settle());
    assert!((1..300).contains(&merged(&frames)));

    // Its row alone, or the drawable alone: either takes it out.
    for alone in [FieldInstance::DESC.id, Drawable::DESC.id] {
        let (mut world, [drawable, row]) = town();
        world.begin();
        world.free(alone, if alone == Drawable::DESC.id { drawable } else { row });
        let mut frames = vec![world.end()];
        frames.extend(world.settle());
        assert_eq!(world.field().stats().rows.instances, 1, "table {alone}");
        assert!((1..300).contains(&merged(&frames)), "table {alone}");
    }

    let mut world = World::new();
    let rock = world.baked();
    assert_eq!(world.send(rock, 16, 90), Status::Ok);
    world.put(rock, at([0.0, 0.0, 3.0], 1.0));
    world.end();
    world.settle();
    world.begin();
    world.free(Mesh::DESC.id, rock);
    world.end();
    world.settle();
    let stats = world.field().stats();
    assert_eq!((stats.rows.instances, stats.meshes, stats.voxels, stats.atlas.bytes), (0, 0, 0, 0));
}

#[test]
fn a_row_that_is_off_or_changes_its_colour_alone_merges_nothing() {
    let (mut world, [_, row]) = town();
    let table = FieldInstance::DESC.id;
    world.begin();
    world.set(table, FieldInstance::albedo.index(), row, [0.5, 0.2, 0.1, 1.0f32], ALL);
    let seen = world.end();
    assert!(seen.is_nothing(), "its colour is table 33's alone: {seen:?}");
    world.begin();
    world.set(table, FieldInstance::flags.index(), row, field_instance_flags::LIVE, ALL);
    let mut frames = vec![world.end()];
    frames.extend(world.settle());
    assert!(merged(&frames) > 0);
    assert_eq!(world.field().stats().rows.instances, 1);
}

#[test]
fn a_proxy_and_what_it_stands_for_are_never_both_in_the_field() {
    let mut world = World::new();
    let cube = world.mesh(field_shape::BOX);
    let (cell, proxy) = (world.block(false, 0.0), world.block(true, 1.0));
    world.put_in(cube, at([0.0, 0.0, 2.0], 1.0), cell);
    world.put_in(cube, at([4.0, 0.0, 2.0], 1.0), cell);
    world.put_in(cube, at([2.0, 0.0, 2.0], 3.0), proxy);
    world.end();
    world.settle();
    assert_eq!(world.field().stats().rows.instances, 2);
    let mut seen = Vec::new();
    for step in 1..=10 {
        let gone = step as f32 / 10.0;
        world.begin();
        world.fade(cell, gone);
        world.fade(proxy, if gone < 1.0 { -gone } else { 0.0 });
        let merged = world.end().merged();
        let instances = world.field().stats().rows.instances;
        assert!(instances == 2 || instances == 1);
        seen.push((instances, merged > 0));
    }
    let changes = seen.windows(2).filter(|pair| pair[0].0 != pair[1].0).count();
    assert_eq!((seen[0].0, seen[9].0, changes), (2, 1, 1), "one change: {seen:?}");
    assert!(seen[..4].iter().all(|&(_, merged)| !merged), "a fade alone merges nothing: {seen:?}");
}

#[test]
fn a_terrain_is_in_the_field_when_its_heights_are_read() {
    let mut world = World::new();
    let texture = world.heights(33);
    let [terrain, row] = world.terrain(texture, 33);
    let mut frames = vec![world.end()];
    assert_eq!(world.field().stats().rows.without_heights, 1);
    frames.extend(world.settle());
    let reads = |frames: &[Seen]| {
        let all = frames.iter().flat_map(|seen| &seen.dispatches);
        all.filter(|(label, _)| label.contains("heights")).map(|(_, groups)| *groups).collect::<Vec<_>>()
    };
    assert_eq!(reads(&frames), [[5, 5, 1]], "33 samples a side, eight a group, once");
    assert_eq!(world.field().stats().rows.without_heights, 0);
    let words = World::instance(&frames, row).expect("its row");
    assert_eq!(words[instance::SOURCE as usize] >> instance_source::KIND_SHIFT, instance_source::HEIGHTMAP);
    let maps = frames.iter().rev().find_map(|seen| seen.words("field.heightmaps", 0, 4)).expect("its record");
    assert_eq!(maps[1..3], [33, 33]);

    // Its texels change under the same row: the host writes the field's row, and the ground is read and merged again.
    world.begin();
    world.fill(texture, 33);
    let flags = field_instance_flags::LIVE | field_instance_flags::ENABLED;
    world.set(FieldInstance::DESC.id, FieldInstance::flags.index(), row, flags, ALL);
    let mut frames = vec![world.end()];
    frames.extend(world.settle());
    assert_eq!(reads(&frames).len(), 1);
    assert!(merged(&frames) > 0);

    world.begin();
    world.free(Terrain::DESC.id, terrain);
    world.free(FieldInstance::DESC.id, row);
    world.end();
    world.settle();
    let stats = world.field().stats().rows;
    assert_eq!((stats.instances, stats.without_heights), (0, 0));
}

#[test]
fn a_world_without_global_illumination_pays_nothing() {
    let mut world = World::new();
    let rock = world.baked();
    assert_eq!(world.send(rock, 16, 90), Status::Ok);
    world.put(rock, at([0.0, 0.0, 3.0], 1.0));
    world.device.inner.take_log();
    world.end();
    world.frame();
    let page = world.device.inner.log().texture_writes[0].texture;
    world.settle();
    world.on = false;
    for _ in 0..=KEEP_FRAMES {
        assert!(world.frame().is_nothing());
    }
    world.frame();
    assert_eq!(world.device.inner.texture(page), None, "its page went back");
    for _ in 0..4 {
        assert!(world.frame().is_nothing());
        assert!(world.buffer("field.instances").is_none(), "nothing is declared");
    }
    assert_eq!(world.field().stats().pages, 0);
    // The voxels are kept: turned on again, the field is whole without the host.
    world.on = true;
    let frames = world.settle();
    assert!(merged(&frames) >= BRICKS);
    assert_eq!(world.field().stats().rows.instances, 1);
}

#[test]
fn what_a_refused_write_was_to_say_is_said_in_the_next_frame() {
    let (mut world, [drawable, row]) = town();
    world.begin();
    world.place(drawable, at([2.0, 0.0, 2.0], 1.0));
    world.host.plan();
    world.device.refuse_writes = true;
    assert_ne!(world.execute(), Status::Ok);
    world.device.refuse_writes = false;
    let frames = [world.frame()];
    let words = World::instance(&frames, row).expect("its row");
    assert!(words.contains(&(-2f32).to_bits()), "the way into its space: {words:?}");
    assert!(merged(&frames) > 0);
}

#[test]
fn a_new_device_reads_the_heights_before_it_merges_with_them() {
    let mut world = World::new();
    let texture = world.heights(33);
    world.terrain(texture, 33);
    world.end();
    world.settle();
    world.replace_device(DESKTOP);
    // (the host sends its textures again)
    world.begin();
    world.fill(texture, 33);
    let mut frames = vec![world.end()];
    frames.extend(world.settle());
    let order: Vec<bool> = frames
        .iter()
        .flat_map(|seen| &seen.dispatches)
        .map(|(label, _)| label.contains("heights"))
        .collect();
    assert_eq!(order.iter().filter(|&&reads| reads).count(), 1);
    assert!(order[0], "{order:?}");
    assert_eq!(merged(&frames), BRICKS, "and once with the ground in it");
    assert_eq!(world.field().stats().rows.instances, 1);
}

#[test]
fn what_changes_while_the_kernels_are_made_is_merged_after() {
    let mut world = World::new();
    let cube = world.mesh(field_shape::BOX);
    world.put(cube, at([1.0, 0.0, 2.0], 1.0));
    world.end();
    // The plan of the first frame waits; a second box comes meanwhile.
    world.begin();
    world.put(cube, at([-3.0, 0.0, 2.0], 1.0));
    let mut frames = vec![world.end()];
    frames.extend(world.settle());
    let more = merged(&frames) - BRICKS;
    assert!((1..300).contains(&more), "the bricks round it again: {more}");
}
