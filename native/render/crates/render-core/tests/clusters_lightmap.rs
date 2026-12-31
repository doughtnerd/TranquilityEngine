//! A lightmapped drawable drawn by its clusters (the review's K12, task K49), in the core frame on the null device: a
//! renderer with a place in its scene's bake draws from a batch that names an atlas. Its bins are the atlas's and bind
//! its two textures as their own in the scene passes, and its instance's record carries its rectangle and how the atlas
//! is read, as a mesh's instance's record does. What a corner's second UV set is, is the pull's
//! (`kernel_vectors_clusters.rs`); what the fragment reads, `lighting/lightmap.wgsl`'s, the same for a mesh.

mod clusters_frame_host;
mod clusters_host;
mod clusters_shadow_host;
mod gbuffer_host;
mod kinds_host;

use clusters_frame_host::{World, WARM};
use clusters_shadow_host::{bound, computes, draws, early, run};
use gbuffer_host::common;
use kinds_host::{cube_at, COLOUR, GEOMETRY};
use render_abi::tables::{batch_flags, lightmap_flags, mesh_streams, texture_format};
use render_abi::{drawable_flags, Batch, Drawable, Lightmap, Mesh};
use render_core::clusters::layout::*;
use render_core::passes::kinds::BuiltIn;
use render_core::Status;
use render_device::{BindingResource, TextureViewId};
use render_shader::geometry::lit;

const WALK: &str = "clustersWalk/kernel/hierarchy";
/// The bindings of a draw's own two textures in group 1 (`render_shader::geometry::bind`): the light, the directions.
const ATLAS: [u32; 2] = [22, 24];
/// The declaration of a module that reads a lightmap.
const DECLARED: &str = "@group(1) @binding(22) var lightmap_light: texture_2d<f32>;";
const SHOWN: u16 = drawable_flags::LIVE | drawable_flags::VISIBLE | drawable_flags::CLUSTERED;

fn put<T>(world: &mut World, table: u32, column: usize, row: usize, value: T, group: u8) {
    let log_rows = world.scene.host.capacities.log_rows;
    common::write(&mut world.scene.host.core, table, column, row, value, group, log_rows);
}

/// A 4 × 4 texture of the core's, whole.
fn texture(world: &mut World) -> u32 {
    let context = &mut world.scene.host.core.gpu.context;
    let map = context.texture_alloc(Some(&mut world.scene.device), [4, 4, 1], texture_format::RGBA8, 1);
    assert_eq!(context.texture_write(&mut world.scene.device, map, 0, &[200u8; 64]), Status::Ok);
    map
}

/// The cluster world with a second mesh of the same model that has a second UV set, and a drawable of it for each
/// atlas of `atlases`, in the material of the first: the row of each one's lightmap, batch and drawable.
fn lightmapped(kinds: &mut BuiltIn, atlases: &[(u16, f32)]) -> (World, Vec<[usize; 3]>) {
    let mut world = World::new(kinds);
    world.warm(kinds);
    // the lightmap table has room from the next frame on
    world.scene.host.capacities.lightmaps = 8;
    world.frame(kinds);
    world.begin();
    let scene = &mut world.scene;
    let mesh = scene.host.cube_streams(&mut scene.device, scene.made.first.2, mesh_streams::UV2);
    let (table, column, first) = (Mesh::DESC.id, Mesh::cluster_model.index(), scene.made.first.0 as usize);
    let model: u32 = common::read(&mut scene.host.core, table, column, first);
    let (all, material) = (common::all_groups(), scene.made.material_handle);
    put(&mut world, Mesh::DESC.id, Mesh::cluster_model.index(), common::row(mesh), model, all);
    let rows = atlases
        .iter()
        .enumerate()
        .map(|(at, &(flags, scale))| {
            let textures = [texture(&mut world), texture(&mut world)];
            let host = &mut world.scene.host;
            let batch = host.batch(mesh, material);
            let drawable = common::row(host.drawable(batch, cube_at([at as f32, 0.0, 3.0], 1.0)));
            let atlas = render_core::scene::try_alloc(&mut host.core.scene, Lightmap::DESC.id);
            assert_ne!(atlas, 0, "no lightmap row");
            let (atlas, batch) = (common::row(atlas), common::row(batch));
            let table = Lightmap::DESC.id;
            put(&mut world, table, Lightmap::flags.index(), atlas, lightmap_flags::LIVE | flags, all);
            put(&mut world, table, Lightmap::light.index(), atlas, textures[0], all);
            put(&mut world, table, Lightmap::direction.index(), atlas, textures[1], all);
            put(&mut world, table, Lightmap::scale.index(), atlas, scale, all);
            let table = Batch::DESC.id;
            put(&mut world, table, Batch::flags.index(), batch, batch_flags::LIVE | batch_flags::LIGHTMAP, all);
            put(&mut world, table, Batch::lightmap.index(), batch, atlas as u32, all);
            let table = Drawable::DESC.id;
            let mut params = [0.0f32; 16];
            params[..4].copy_from_slice(&rectangle(at));
            put(&mut world, table, Drawable::params.index(), drawable, params, common::group("PARAMS"));
            put(&mut world, table, Drawable::flags.index(), drawable, SHOWN, common::group("FLAGS"));
            [atlas, batch, drawable]
        })
        .collect();
    assert_eq!(world.end(kinds), Status::Ok, "{:?}", world.scene.host.core.graph.error());
    for _ in 0..WARM {
        world.frame(kinds);
    }
    (world, rows)
}

/// The rectangle of the instance at place `at`: xy the scale, zw the offset.
fn rectangle(at: usize) -> [f32; 4] {
    [0.5, 0.25, 0.125 * (at + 1) as f32, 0.75]
}

/// The bins' draws of a frame in the pass labelled `label`: each one's module text and its atlas's two views.
fn bins(world: &World, log: &render_null::DrawLog, label: &str) -> Vec<(String, Option<[TextureViewId; 2]>)> {
    draws(log, label, true)
        .iter()
        .map(|draw| {
            let text = world.scene.device.module_text(draw.pipeline).to_owned();
            let entries = world.scene.device.inner.bind_group(draw.bind_groups[1]).expect("group 1");
            let view = |binding: u32| match entries.iter().find(|entry| entry.binding == binding)?.resource {
                BindingResource::TextureView(view) => Some(view),
                other => panic!("binding {binding} is {other:?}"),
            };
            (text, view(ATLAS[0]).zip(view(ATLAS[1])).map(|(light, direction)| [light, direction]))
        })
        .collect()
}

#[test]
fn a_lightmapped_drawable_s_bins_are_its_atlas_s_and_its_record_places_and_reads_it() {
    let mut kinds = BuiltIn::default();
    let atlases = [(lightmap_flags::DIRECTIONAL, 8.0), (lightmap_flags::POINT, 1.0)];
    let (mut world, rows) = lightmapped(&mut kinds, &atlases);
    let (log, writes) = run(&mut world, &mut kinds, false);

    // three instances of one material and winding: a bin for the one with no atlas, and one an atlas
    let plan = early(&kinds).plan();
    let of: Vec<(bool, u32)> = plan.bins().iter().map(|bin| (bin.lightmapped, bin.lightmap)).collect();
    assert_eq!(of, [(false, 0), (true, rows[0][0] as u32), (true, rows[1][0] as u32)]);
    let walk = computes(&log, WALK)[0];
    let bytes = bound(&world, walk, 1);
    let words: Vec<u32> = clusters_shadow_host::written(&writes, bytes, 0);
    let records: Vec<&[u32]> = words.chunks_exact(INSTANCE_WORDS).collect();
    let tags = |record: &[u32]| record[INSTANCE_FLAGS] >> INSTANCE_LIT_SHIFT;
    // the one with no atlas has no rectangle, nothing to read
    assert_eq!(records[0][INSTANCE_SCALE_OFFSET..INSTANCE_SCALE_OFFSET + 4], [0; 4]);
    assert_eq!(tags(records[0]) & !lit::RECEIVES_SHADOWS, 0);
    for (at, read) in [
        lit::LIGHTMAP | lit::LIGHTMAP_DIRECTIONS | 3 << lit::LIGHTMAP_SCALE_SHIFT,
        lit::LIGHTMAP | lit::LIGHTMAP_POINT,
    ]
    .into_iter()
    .enumerate()
    {
        let record = records[at + 1];
        assert_eq!(record[INSTANCE_SCALE_OFFSET..INSTANCE_SCALE_OFFSET + 4], rectangle(at).map(f32::to_bits));
        assert_eq!(tags(record), read, "atlas {at}");
        // each instance is counted in its atlas's bin
        assert_ne!(record[INSTANCE_FIRST_BIN], records[0][INSTANCE_FIRST_BIN]);
    }
}

#[test]
fn an_atlas_still_loading_keeps_its_bin_and_the_record_says_there_is_nothing_to_read() {
    let mut kinds = BuiltIn::default();
    let (mut world, rows) = lightmapped(&mut kinds, &[(0, 1.0)]);
    world.begin();
    put(&mut world, Lightmap::DESC.id, Lightmap::light.index(), rows[0][0], 0u32, common::all_groups());
    let (log, writes) = run(&mut world, &mut kinds, true);
    assert_eq!(early(&kinds).plan().bins()[1].lightmap, rows[0][0] as u32);
    let words = clusters_shadow_host::written(&writes, bound(&world, computes(&log, WALK)[0], 1), 0);
    assert_eq!(words[INSTANCE_WORDS + INSTANCE_FLAGS] >> INSTANCE_LIT_SHIFT, 0);
}

#[test]
fn a_mesh_with_no_second_uv_set_has_nowhere_in_an_atlas_and_draws_in_the_bin_of_the_unlit() {
    let mut kinds = BuiltIn::default();
    let mut world = World::new(&mut kinds);
    world.warm(&mut kinds);
    world.begin();
    // (the world's own instance: its mesh has none)
    let batch: [u32; 8] =
        common::read(&mut world.scene.host.core, Drawable::DESC.id, Drawable::level_batch.index(), world.drawable);
    let flags = batch_flags::LIVE | batch_flags::LIGHTMAP;
    put(&mut world, Batch::DESC.id, Batch::flags.index(), common::row(batch[0]), flags, common::all_groups());
    run(&mut world, &mut kinds, true);
    let bins = early(&kinds).plan().bins();
    assert_eq!((bins.len(), bins[0].lightmapped, bins[0].lightmap), (1, false, 0));
}

#[test]
fn an_atlas_s_bins_bind_its_two_textures_in_both_scene_passes() {
    let mut kinds = BuiltIn::default();
    let atlases = [(lightmap_flags::DIRECTIONAL, 8.0), (lightmap_flags::POINT, 1.0)];
    let (mut world, rows) = lightmapped(&mut kinds, &atlases);
    let (log, _) = run(&mut world, &mut kinds, false);
    for label in [GEOMETRY, COLOUR] {
        // (each bin again for what the late phase uncovers)
        let drawn = bins(&world, &log, label);
        assert_eq!(drawn.len(), 6, "{label}");
        let lightmapped: Vec<_> = drawn.iter().filter(|(text, _)| text.contains(DECLARED)).collect();
        assert_eq!(lightmapped.len(), 4, "{label}: the two atlases' bins, in both phases");
        let mut views: Vec<_> = lightmapped.iter().map(|(_, views)| views.expect("the atlas is bound")).collect();
        views.sort_by_key(|[light, _]| light.0);
        views.dedup();
        assert_eq!(views.len(), 2, "{label}: each its own atlas");
        // (the second atlas has no directions: a stand-in is bound in their place)
        assert!(views.iter().all(|[light, direction]| light != direction));
    }
    assert_eq!(world.scene.host.core.frame.pipeline.skipped_draws, 0);

    // while an atlas is not there its bin keeps its variant (the record says there is nothing to read)
    world.begin();
    put(&mut world, Lightmap::DESC.id, Lightmap::light.index(), rows[0][0], 0u32, common::all_groups());
    let (log, _) = run(&mut world, &mut kinds, true);
    let drawn = bins(&world, &log, COLOUR);
    assert_eq!(drawn.iter().filter(|(text, _)| text.contains(DECLARED)).count(), 4);
    assert_eq!(world.scene.host.core.frame.pipeline.skipped_draws, 0);
}
