//! The cascade pass through `Core` and the device interface, on the recording device's log (rulings R48 to R51):
//! what each seam draws for a frame of cascade ranges (which layer, cleared or loaded, which instances, with which
//! pipeline), that a frame which is not ready draws nothing in either seam and says so, that the ids of one device
//! are never used on another, that a texture imported again gets new views, and that a seam polls the device.

mod passes_host;

use passes_host::casters_host::capacities;
use passes_host::casters_host::cull_host::translation;
use passes_host::{cube, cut, Part, Scene, View};
use render_abi::tables::{
    batch_flags, cascade_flags, caster_key, material_flags, material_surface, mesh_vertex_layout,
    pass_which, seam,
};
use render_core::{passes, scene, Status};
use render_device::{
    BindingResource, BufferId, CompareFunction, CullMode, DepthLoad, Device, FrontFace,
    IndexFormat, PipelineState, TextureFormat, TextureId,
};
use render_null::{NullDevice, PassRecord};

const MAP_SLOT: u16 = 3;
/// The import slot of the alpha texture the tests' cutout materials name (`alpha_slot`, layout revision 6).
const ALPHA_SLOT: u32 = 1;
const FULL: u16 = mesh_vertex_layout::POSITION_NORMAL_UV;
const BEFORE: u32 = seam::CASCADES_BEFORE;
const AFTER: u32 = seam::CASCADES_AFTER;

const IDENTITY: [f32; 16] = [
    1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
];

/// A cascade view as Babylon's map is drawn: clamped, upside down.
fn view(layer: u8) -> View {
    View {
        layer,
        flags: cascade_flags::DEPTH_CLAMP | cascade_flags::FLIP_Y,
        slot: MAP_SLOT,
        view_projection: IDENTITY,
        depth_bias: 0.001,
        normal_bias: 0.02,
        min_z: 0.0,
        max_z: 1.0,
        light: [0.0, -1.0, 0.0],
    }
}

/// A matrix that mirrors along x and moves by `x`.
fn mirrored(x: f32) -> [f32; 16] {
    let mut m = translation(x, 0.0, 0.0);
    m[0] = -1.0;
    m
}

fn import(device: &mut NullDevice, slot: u32) -> TextureId {
    device.texture_import(slot, &(), None).unwrap()
}

/// A solid material that casts.
fn solid(scene: &mut Scene) -> u32 {
    scene.material(
        material_surface::OPAQUE,
        material_flags::CASTS,
        0.0,
        0,
        [1.0, 1.0, 0.0, 0.0],
    )
}

/// The cube as a mesh row with its geometry on `device`, in layout `layout`.
fn cube_mesh(scene: &mut Scene, device: &mut NullDevice, layout: u16) -> u32 {
    let (vertices, indices) = cube();
    let vertices = cut(&vertices, layout);
    let mesh = scene.mesh(layout, &vertices, &indices, false);
    assert!(scene.upload(device, mesh, layout, &vertices, &indices, false));
    mesh
}

/// One part: all 36 indices, material slot 0.
const WHOLE: [Part; 1] = [Part {
    index_start: 0,
    index_count: 36,
    slot: 0,
}];

/// The frame that asks for the pipelines (nothing is drawn), then the next plan.
fn warm(scene: &mut Scene, device: &mut NullDevice) {
    assert_eq!(scene.seam(device, BEFORE), Status::NotReady);
    assert!(device.log().passes.is_empty());
    scene.frame(|_| {});
}

/// The layer a pass drew into, and the texture it is of.
fn target(device: &NullDevice, pass: &PassRecord) -> (TextureId, u32) {
    let view = device
        .view(pass.depth.expect("a depth target"))
        .expect("a live view");
    assert_eq!(view.layer_count, 1);
    (view.texture, view.base_layer)
}

/// The pipelines pending, made and failed.
fn stats(scene: &mut Scene) -> [u32; 3] {
    let at = passes::pipeline_stats(&mut scene.host.core.passes);
    assert!(!at.is_null());
    // SAFETY: three counters, as the entry point says.
    unsafe { [at.read(), at.add(1).read(), at.add(2).read()] }
}

#[test]
fn each_seam_draws_its_passes_into_their_layers() {
    let mut device = NullDevice::new();
    let map = import(&mut device, u32::from(MAP_SLOT));
    let mut scene = Scene::new(capacities(16, 4, 32, 64, 256));
    scene.host.settle = 3;
    let near = scene.view(view(0));
    let far = scene.view(view(1));
    scene.pass(near, pass_which::STILL);
    scene.pass(near, pass_which::MOVING);
    scene.pass(far, pass_which::ALL);

    scene.begin();
    let mesh = cube_mesh(&mut scene, &mut device, FULL);
    let material = solid(&mut scene);
    let batch = scene.batch(0, mesh, material, 1, &WHOLE);
    let boxes: Vec<u32> = (0..5)
        .map(|i| scene.instance(batch, translation(i as f32, 0.0, 0.0), 0, 0.0))
        .collect();
    scene.plan();
    // nothing moves yet: the five boxes in the near cascade's still pass and in the far cascade, twelve triangles
    // each
    assert_eq!(scene.host.summary().draw_calls, 2);
    assert_eq!(scene.host.summary().triangles, 12 * (5 + 5));

    // The first frame asks for the pipeline: nothing is drawn, in either seam, and nothing is cleared.
    assert_eq!(scene.seam(&mut device, BEFORE), Status::NotReady);
    assert_eq!(scene.seam(&mut device, AFTER), Status::NotReady);
    assert!(device.log().passes.is_empty());
    assert_eq!(device.log().submits, 0);

    // One box moves; the pipeline is made by now.
    scene.frame(|scene| scene.host.set_world(boxes[1], translation(1.0, 2.0, 0.0)));
    assert_eq!(scene.host.summary().draw_calls, 3);
    assert_eq!(scene.host.summary().triangles, 12 * (4 + 1 + 5));
    assert_eq!(scene.seam(&mut device, BEFORE), Status::Ok);
    {
        let log = device.log();
        assert_eq!((log.passes.len(), log.submits), (2, 1));
        // the still casters of the near cascade, into layer 0, cleared to the far depth
        let still = &log.passes[0];
        assert_eq!(target(&device, still), (map, 0));
        assert_eq!(still.depth_load, Some(DepthLoad::Clear(1.0)));
        assert!(still.color.is_empty() && still.submitted);
        assert_eq!(still.draws.len(), 1);
        assert_eq!(
            (still.draws[0].first, still.draws[0].count),
            (0, 36),
            "the part's indices"
        );
        assert_eq!(still.draws[0].index_format, Some(IndexFormat::Uint16));
        assert_eq!(
            (still.draws[0].first_instance, still.draws[0].instance_count),
            (0, 4)
        );
        // every caster of the far cascade, into layer 1, cleared
        let all = &log.passes[1];
        assert_eq!(target(&device, all), (map, 1));
        assert_eq!(all.depth_load, Some(DepthLoad::Clear(1.0)));
        assert_eq!(
            (all.draws[0].first_instance, all.draws[0].instance_count),
            (5, 5)
        );
        // what the draws were made with
        let pipeline = device.pipeline(still.draws[0].pipeline).unwrap();
        assert_eq!(pipeline.state, PipelineState::Ready);
        assert_eq!(pipeline.vertex_entry, "vertex_all");
        assert_eq!(pipeline.fragment_entry.as_deref(), Some("fragment"));
        assert_eq!(
            (pipeline.cull, pipeline.front_face),
            (CullMode::Back, FrontFace::Cw)
        );
        assert_eq!(pipeline.vertex_strides, [32]);
        assert_eq!(pipeline.vertex_attributes, [2], "position and normal");
        assert_eq!(pipeline.color_targets, 0);
        let depth = pipeline.depth.unwrap();
        assert_eq!(depth.format, TextureFormat::Depth32Float);
        assert!(depth.write);
        assert_eq!(depth.compare, CompareFunction::LessEqual);
        assert_eq!((depth.bias, depth.bias_slope_scale), (0, 0.0));
        assert!(device.buffer_alive(still.draws[0].vertex_buffers[0]));
        assert!(device.buffer_alive(still.draws[0].index_buffer));
        // the frame's numbers went up once: two view rows, and the ten instances' matrices and fades
        let sizes: Vec<u64> = log.writes.iter().map(|write| write.bytes).collect();
        assert!(sizes.ends_with(&[2 * 256, 10 * 64, 10 * 4]), "{sizes:?}");
    }

    // After the host's own pass: the moving caster, over what the layer holds.
    let writes = device.log().writes.len();
    assert_eq!(scene.seam(&mut device, AFTER), Status::Ok);
    let log = device.log();
    assert_eq!((log.passes.len(), log.submits), (3, 2));
    let moving = &log.passes[2];
    assert_eq!(target(&device, moving), (map, 0));
    assert_eq!(moving.depth_load, Some(DepthLoad::Load));
    assert_eq!(
        (
            moving.draws[0].first_instance,
            moving.draws[0].instance_count
        ),
        (4, 1)
    );
    assert_eq!(
        log.writes.len(),
        writes,
        "nothing is uploaded twice a frame"
    );
    // a seam is inside the host's frame: the device's frame is not ended
    assert_eq!(log.frames, 0);
}

#[test]
fn a_layer_the_host_draws_whole_is_neither_cleared_nor_drawn_in_either_seam() {
    // Ruling R59: the host's late decision differs for one cascade, so it draws that layer whole and the core the rest.
    let mut device = NullDevice::new();
    let map = import(&mut device, u32::from(MAP_SLOT));
    let mut scene = Scene::new(capacities(16, 4, 32, 64, 256));
    scene.host.settle = 3;
    let near = scene.view(view(0));
    let far = scene.view(view(1));
    scene.pass(near, pass_which::STILL);
    scene.pass(near, pass_which::MOVING);
    scene.pass(far, pass_which::ALL);
    scene.begin();
    let mesh = cube_mesh(&mut scene, &mut device, FULL);
    let material = solid(&mut scene);
    let batch = scene.batch(0, mesh, material, 1, &WHOLE);
    let boxes: Vec<u32> = (0..5)
        .map(|i| scene.instance(batch, translation(i as f32, 0.0, 0.0), 0, 0.0))
        .collect();
    scene.plan();
    warm(&mut scene, &mut device);
    let layers = |device: &NullDevice, from: usize| -> Vec<(u32, Option<DepthLoad>)> {
        device.log().passes[from..]
            .iter()
            .map(|pass| (target(device, pass).1, pass.depth_load))
            .collect()
    };

    // Layer 0 left: seam 0 clears and draws layer 1 alone; seam 1 has only layer 0's mover, so it submits nothing.
    scene.frame(|scene| scene.host.set_world(boxes[1], translation(1.0, 2.0, 0.0)));
    assert_eq!(scene.seam_leaving(&mut device, BEFORE, 1 << 0), Status::Ok);
    assert_eq!(layers(&device, 0), [(1, Some(DepthLoad::Clear(1.0)))]);
    assert_eq!(target(&device, &device.log().passes[0]).0, map);
    assert_eq!(device.log().submits, 1);
    assert_eq!(scene.seam_leaving(&mut device, AFTER, 1 << 0), Status::Ok);
    assert_eq!(device.log().passes.len(), 1);
    assert_eq!(device.log().submits, 1, "nothing to draw: no encoder, no submit");

    // Layer 1 left: layer 0's still casters before the host's pass, its mover after; layer 1 untouched.
    scene.frame(|scene| scene.host.set_world(boxes[1], translation(1.0, 3.0, 0.0)));
    let from = device.log().passes.len();
    assert_eq!(scene.seam_leaving(&mut device, BEFORE, 1 << 1), Status::Ok);
    assert_eq!(layers(&device, from), [(0, Some(DepthLoad::Clear(1.0)))]);
    assert_eq!(scene.seam_leaving(&mut device, AFTER, 1 << 1), Status::Ok);
    assert_eq!(
        layers(&device, from),
        [(0, Some(DepthLoad::Clear(1.0))), (0, Some(DepthLoad::Load))]
    );

    // Every layer left: nothing is cleared, drawn or submitted, and the seam still answers Ok.
    scene.frame(|scene| scene.host.set_world(boxes[1], translation(1.0, 4.0, 0.0)));
    let (from, submits) = (device.log().passes.len(), device.log().submits);
    assert_eq!(scene.seam_leaving(&mut device, BEFORE, 0b11), Status::Ok);
    assert_eq!(scene.seam_leaving(&mut device, AFTER, 0b11), Status::Ok);
    assert_eq!((device.log().passes.len(), device.log().submits), (from, submits));

    // No mask: both layers again, as before R59.
    scene.frame(|scene| scene.host.set_world(boxes[1], translation(1.0, 5.0, 0.0)));
    let from = device.log().passes.len();
    assert_eq!(scene.seam(&mut device, BEFORE), Status::Ok);
    assert_eq!(
        layers(&device, from),
        [(0, Some(DepthLoad::Clear(1.0))), (1, Some(DepthLoad::Clear(1.0)))]
    );
}

#[test]
fn a_frame_that_is_not_ready_draws_nothing_in_either_seam() {
    let mut device = NullDevice::new();
    import(&mut device, u32::from(MAP_SLOT));
    let mut scene = Scene::new(capacities(16, 4, 32, 64, 256));
    let near = scene.view(view(0));
    scene.pass(near, pass_which::ALL);
    scene.begin();
    let mesh = cube_mesh(&mut scene, &mut device, FULL);
    let material = solid(&mut scene);
    let batch = scene.batch(0, mesh, material, 1, &WHOLE);
    scene.instance(batch, translation(0.0, 0.0, 0.0), 0, 0.0);
    // a second batch whose mesh has a row and no geometry yet
    let (vertices, indices) = cube();
    let late = scene.mesh(FULL, &vertices, &indices, false);
    let late_batch = scene.batch(0, late, material, 1, &WHOLE);
    scene.instance(late_batch, translation(3.0, 0.0, 0.0), 0, 0.0);
    scene.plan();

    // Frame 1: the pipeline is asked for at the first seam. The second seam's poll finds it made, and still draws
    // nothing: the frame's answer was given.
    assert_eq!(scene.seam(&mut device, BEFORE), Status::NotReady);
    assert_eq!(stats(&mut scene), [1, 0, 0]);
    assert_eq!(scene.seam(&mut device, AFTER), Status::NotReady);
    assert_eq!(stats(&mut scene), [0, 1, 0]);
    assert!(device.log().passes.is_empty());

    // Frame 2: the pipeline is ready and one mesh is not. Not even the mesh that is there is drawn, and the layer
    // is not cleared.
    scene.frame(|_| {});
    assert_eq!(scene.seam(&mut device, BEFORE), Status::NotReady);
    assert_eq!(scene.seam(&mut device, AFTER), Status::NotReady);
    assert!(device.log().passes.is_empty());
    assert_eq!(device.log().submits, 0);

    // Frame 3: the geometry arrived.
    scene.frame(|_| {});
    assert!(scene.upload(&mut device, late, FULL, &vertices, &indices, false));
    assert_eq!(scene.seam(&mut device, BEFORE), Status::Ok);
    assert_eq!(device.log().passes.len(), 1);
    assert_eq!(device.log().draw_count(), 2);
    assert_eq!(device.log().instance_count(), 2);
}

#[test]
fn what_a_draw_needs_and_lacks_keeps_the_frame_not_ready() {
    let mut device = NullDevice::new();
    let mut scene = Scene::new(capacities(16, 4, 32, 64, 256));
    let near = scene.view(view(0));
    scene.pass(near, pass_which::ALL);
    scene.begin();
    let mesh = cube_mesh(&mut scene, &mut device, FULL);
    // a cutout whose alpha texture is in import slot 5 (revision 6: the row names the slot)
    let cutout = scene.material(
        material_surface::CUTOUT,
        material_flags::CASTS,
        0.5,
        5,
        [1.0, 1.0, 0.0, 0.0],
    );
    let batch = scene.batch(0, mesh, cutout, 1, &WHOLE);
    scene.instance(batch, translation(0.0, 0.0, 0.0), 0, 0.0);
    scene.plan();
    // the pipelines are made; the map is not imported
    assert_eq!(scene.seam(&mut device, BEFORE), Status::NotReady);
    scene.frame(|_| {});
    assert_eq!(scene.seam(&mut device, BEFORE), Status::NotReady);
    assert_eq!(stats(&mut scene), [0, 1, 0]);
    // the map is there; the alpha texture is not
    import(&mut device, u32::from(MAP_SLOT));
    scene.frame(|_| {});
    assert_eq!(scene.seam(&mut device, BEFORE), Status::NotReady);
    assert!(device.log().passes.is_empty());
    // both are
    let alpha = import(&mut device, 5);
    scene.frame(|_| {});
    assert_eq!(scene.seam(&mut device, BEFORE), Status::Ok);
    let draw = device.log().passes[0].draws[0];
    let entries = device.bind_group(draw.bind_groups[1]).unwrap();
    let BindingResource::TextureView(sampled) = entries[1].resource else {
        panic!("binding 1 is the alpha texture");
    };
    assert_eq!(device.view(sampled).unwrap().texture, alpha);

    // a view with reverse depth is not one the pass draws
    let mut reversed = view(0);
    reversed.flags |= cascade_flags::REVERSE_Z;
    scene.set_view(near, reversed);
    let before = device.log().passes.len();
    scene.frame(|_| {});
    assert_eq!(scene.seam(&mut device, BEFORE), Status::NotReady);
    assert_eq!(device.log().passes.len(), before);
    scene.set_view(near, view(0));

    // after the plan the scene reserves again: its tables may have moved, so nothing of the plan is read
    scene.frame(|_| {});
    assert_eq!(
        scene::reserve_rows(&mut scene.host.core.scene, 1, 4096),
        Status::Ok
    );
    assert_eq!(scene.seam(&mut device, BEFORE), Status::NotReady);
    assert_eq!(scene.seam(&mut device, AFTER), Status::NotReady);
    assert_eq!(device.log().passes.len(), before);

    // no such seam
    assert_eq!(scene.seam(&mut device, 2), Status::BadArgument);
}

#[test]
fn another_device_gets_none_of_the_ids_of_the_one_before() {
    let mut first = NullDevice::new();
    import(&mut first, u32::from(MAP_SLOT));
    let mut scene = Scene::new(capacities(16, 4, 32, 64, 256));
    let near = scene.view(view(0));
    scene.pass(near, pass_which::ALL);
    scene.begin();
    let mesh = cube_mesh(&mut scene, &mut first, FULL);
    let material = solid(&mut scene);
    let batch = scene.batch(0, mesh, material, 1, &WHOLE);
    scene.instance(batch, translation(0.0, 0.0, 0.0), 0, 0.0);
    scene.plan();
    warm(&mut scene, &mut first);
    assert_eq!(scene.seam(&mut first, BEFORE), Status::Ok);
    let old = first.log().passes[0].draws[0];

    // The host attaches another device. Its ids start from 1 again, so every id the pass kept names something on
    // it, and none of them is what it was: on this device the old vertex buffer's number is a texture's.
    let mut second = NullDevice::new();
    assert_ne!(second.epoch(), first.epoch());
    let map = import(&mut second, u32::from(MAP_SLOT));
    for _ in 0..40 {
        // ids up to the ones the first device gave out, each of another kind than the pass expects
        import(&mut second, 200);
    }
    assert!(!second.buffer_alive(old.vertex_buffers[0]));
    scene.frame(|_| {});
    // Nothing kept is used: the pipelines are asked for again and the geometry is gone, so the frame is not ready,
    // and no call was refused.
    assert_eq!(scene.seam(&mut second, BEFORE), Status::NotReady);
    assert_eq!(scene.seam(&mut second, AFTER), Status::NotReady);
    assert!(second.log().passes.is_empty());
    assert_eq!(stats(&mut scene)[2], 0);

    // The host commits its meshes again, as for the first device.
    let (vertices, indices) = cube();
    assert!(scene.upload(&mut second, mesh, FULL, &vertices, &indices, false));
    scene.frame(|_| {});
    assert_eq!(scene.seam(&mut second, BEFORE), Status::Ok);
    let pass = &second.log().passes[0];
    assert_eq!(target(&second, pass), (map, 0));
    let draw = pass.draws[0];
    assert!(second.buffer_alive(draw.vertex_buffers[0]) && second.buffer_alive(draw.index_buffer));
    assert_eq!(
        second.pipeline(draw.pipeline).unwrap().state,
        PipelineState::Ready
    );
    for group in &draw.bind_groups[..3] {
        assert!(second.bind_group(*group).is_some());
    }
}

#[test]
fn a_texture_imported_again_gets_new_views() {
    let mut device = NullDevice::new();
    let map = import(&mut device, u32::from(MAP_SLOT));
    let alpha = import(&mut device, ALPHA_SLOT);
    let mut scene = Scene::new(capacities(16, 4, 32, 64, 256));
    let near = scene.view(view(0));
    scene.pass(near, pass_which::ALL);
    scene.begin();
    let mesh = cube_mesh(&mut scene, &mut device, FULL);
    let cutout = scene.material(
        material_surface::CUTOUT,
        material_flags::CASTS,
        0.5,
        1,
        [1.0, 1.0, 0.0, 0.0],
    );
    let batch = scene.batch(0, mesh, cutout, 1, &WHOLE);
    scene.instance(batch, translation(0.0, 0.0, 0.0), 0, 0.0);
    scene.plan();
    warm(&mut scene, &mut device);
    assert_eq!(scene.seam(&mut device, BEFORE), Status::Ok);
    let sampled = |device: &NullDevice, pass: &PassRecord| {
        let entries = device.bind_group(pass.draws[0].bind_groups[1]).unwrap();
        let BindingResource::TextureView(view) = entries[1].resource else {
            panic!("binding 1 is the alpha texture");
        };
        device.view(view).expect("a live view").texture
    };
    assert_eq!(target(&device, &device.log().passes[0]), (map, 0));
    assert_eq!(sampled(&device, &device.log().passes[0]), alpha);

    // The host's map is made again (its size changed): the slot holds another texture, and the view of the old one
    // is dead. The pass draws into a view of the new one.
    let new_map = import(&mut device, u32::from(MAP_SLOT));
    assert_ne!(new_map, map);
    scene.frame(|_| {});
    assert_eq!(scene.seam(&mut device, BEFORE), Status::Ok);
    assert_eq!(target(&device, &device.log().passes[1]), (new_map, 0));
    assert_eq!(sampled(&device, &device.log().passes[1]), alpha);

    // The alpha texture too: the material's bind group is made again with a view of the new one.
    let new_alpha = import(&mut device, ALPHA_SLOT);
    scene.frame(|_| {});
    assert_eq!(scene.seam(&mut device, BEFORE), Status::Ok);
    assert_eq!(target(&device, &device.log().passes[2]), (new_map, 0));
    assert_eq!(sampled(&device, &device.log().passes[2]), new_alpha);
}

#[test]
fn a_released_slot_drops_what_the_pass_made_of_its_texture_at_once() {
    // Layout revision 6, task B20: `seam_texture_release`'s body. The material's bind group and view of the texture go
    // at the release, not at the material's next draw; the slot can then take another texture.
    let mut device = NullDevice::new();
    import(&mut device, u32::from(MAP_SLOT));
    let alpha = import(&mut device, ALPHA_SLOT);
    let mut scene = Scene::new(capacities(16, 4, 32, 64, 256));
    let near = scene.view(view(0));
    scene.pass(near, pass_which::ALL);
    scene.begin();
    let mesh = cube_mesh(&mut scene, &mut device, FULL);
    let cutout = scene.material(
        material_surface::CUTOUT,
        material_flags::CASTS,
        0.5,
        ALPHA_SLOT,
        [1.0, 1.0, 0.0, 0.0],
    );
    let batch = scene.batch(0, mesh, cutout, 1, &WHOLE);
    scene.instance(batch, translation(0.0, 0.0, 0.0), 0, 0.0);
    scene.plan();
    warm(&mut scene, &mut device);
    assert_eq!(scene.seam(&mut device, BEFORE), Status::Ok);
    let group = device.log().passes[0].draws[0].bind_groups[1];
    let sampled = |device: &NullDevice, group| {
        let entries = device.bind_group(group).expect("a live group");
        let BindingResource::TextureView(view) = entries[1].resource else {
            panic!("binding 1 is the alpha texture");
        };
        device.view(view).expect("a live view").texture
    };
    assert_eq!(sampled(&device, group), alpha);

    // Released: the slot is empty, the group made of the texture is gone now, and the texture's id is dead (a view
    // of it is refused).
    passes::texture_release(&mut scene.host.core.passes, &mut device, ALPHA_SLOT);
    assert_eq!(device.texture_imported(ALPHA_SLOT), None);
    assert!(
        device.bind_group(group).is_none(),
        "the material's group went with the release"
    );
    assert!(device
        .texture_view_create(alpha, &render_device::TextureViewDesc::layer("stale", 0))
        .is_err());
    // A frame that draws with the empty slot is not ready, and draws nothing.
    let passes_before = device.log().passes.len();
    scene.frame(|_| {});
    assert_eq!(scene.seam(&mut device, BEFORE), Status::NotReady);
    assert_eq!(device.log().passes.len(), passes_before);

    // The slot takes another texture: the material is drawn with a group of that one.
    let other = import(&mut device, ALPHA_SLOT);
    assert_ne!(other, alpha);
    scene.frame(|_| {});
    assert_eq!(scene.seam(&mut device, BEFORE), Status::Ok);
    let regrouped = device.log().passes[passes_before].draws[0].bind_groups[1];
    assert_eq!(sampled(&device, regrouped), other);

    // Releasing a slot that holds nothing changes nothing: the material's group stays.
    passes::texture_release(&mut scene.host.core.passes, &mut device, 9);
    passes::texture_release(&mut scene.host.core.passes, &mut device, u32::MAX);
    assert_eq!(sampled(&device, regrouped), other);
    assert_eq!(device.texture_imported(ALPHA_SLOT), Some(other));

    // The map's slot released: the layer's view goes, and the next frame waits for a map.
    passes::texture_release(
        &mut scene.host.core.passes,
        &mut device,
        u32::from(MAP_SLOT),
    );
    assert_eq!(device.texture_imported(u32::from(MAP_SLOT)), None);
    let passes_before = device.log().passes.len();
    scene.frame(|_| {});
    assert_eq!(scene.seam(&mut device, BEFORE), Status::NotReady);
    assert_eq!(device.log().passes.len(), passes_before);
    let map = import(&mut device, u32::from(MAP_SLOT));
    scene.frame(|_| {});
    assert_eq!(scene.seam(&mut device, BEFORE), Status::Ok);
    assert_eq!(
        target(&device, &device.log().passes[passes_before]),
        (map, 0)
    );
}

#[test]
fn a_seam_polls_the_device() {
    let mut device = NullDevice::new();
    import(&mut device, u32::from(MAP_SLOT));
    let mut scene = Scene::new(capacities(16, 4, 32, 64, 256));
    let near = scene.view(view(0));
    scene.pass(near, pass_which::ALL);
    scene.begin();
    let mesh = cube_mesh(&mut scene, &mut device, FULL);
    let material = solid(&mut scene);
    let batch = scene.batch(0, mesh, material, 1, &WHOLE);
    scene.instance(batch, translation(0.0, 0.0, 0.0), 0, 0.0);
    scene.plan();
    assert_eq!(device.log().polls, 0);
    assert_eq!(scene.seam(&mut device, BEFORE), Status::NotReady);
    assert_eq!(device.log().polls, 1);
    // nothing else polls: the pipeline is made only because the next seam does
    scene.frame(|_| {});
    assert_eq!(scene.seam(&mut device, BEFORE), Status::Ok);
    assert_eq!(device.log().polls, 2);
    assert_eq!(scene.seam(&mut device, AFTER), Status::Ok);
    assert_eq!(device.log().polls, 3);
}

#[test]
fn a_draws_pipeline_follows_its_mesh_material_batch_and_handedness() {
    let mut device = NullDevice::new();
    import(&mut device, u32::from(MAP_SLOT));
    import(&mut device, 7);
    let mut scene = Scene::new(capacities(32, 8, 64, 64, 256));
    // a view that is neither clamped nor upside down
    let mut plain = view(0);
    plain.flags = 0;
    let near = scene.view(plain);
    scene.pass(near, pass_which::ALL);
    scene.begin();
    let bare = cube_mesh(&mut scene, &mut device, mesh_vertex_layout::POSITION);
    let full = cube_mesh(&mut scene, &mut device, FULL);
    let (vertices, indices) = cube();
    let wide = scene.mesh(FULL, &vertices, &indices, true);
    assert!(scene.upload(&mut device, wide, FULL, &vertices, &indices, true));
    let material = solid(&mut scene);
    let two_sided = scene.material(
        material_surface::OPAQUE,
        material_flags::CASTS | material_flags::DOUBLE_SIDED,
        0.0,
        0,
        [1.0; 4],
    );
    let cutout = scene.material(
        material_surface::CUTOUT,
        material_flags::CASTS | material_flags::ALPHA_CLAMP_U | material_flags::ALPHA_NEAREST,
        0.25,
        7,
        [2.0, 2.0, 0.25, 0.5],
    );
    let hidden = scene.material(material_surface::OPAQUE, 0, 0.0, 0, [1.0; 4]);
    let at = |x: f32| translation(x, 0.0, 0.0);
    // 0: positions only, no fragment stage at all
    let b0 = scene.batch(0, bare, material, 1, &WHOLE);
    scene.instance(b0, at(0.0), 0, 0.0);
    // 1: every instance mirrors
    let b1 = scene.batch(0, full, material, 1, &WHOLE);
    scene.instance(b1, mirrored(1.0), 0, 0.0);
    scene.instance(b1, mirrored(2.0), 0, 0.0);
    // 2: one of each
    let b2 = scene.batch(0, wide, material, 1, &WHOLE);
    scene.instance(b2, at(3.0), 0, 0.0);
    scene.instance(b2, mirrored(4.0), 0, 0.0);
    // 3: two-sided, one of each
    let b3 = scene.batch(0, full, two_sided, 1, &WHOLE);
    scene.instance(b3, at(5.0), 0, 0.0);
    scene.instance(b3, mirrored(6.0), 0, 0.0);
    // 4: a cutout
    let b4 = scene.batch(0, full, cutout, 1, &WHOLE);
    scene.instance(b4, at(7.0), 0, 0.0);
    // 5: a crossfading batch
    let b5 = scene.batch(batch_flags::FADE, full, material, 1, &WHOLE);
    scene.instance(b5, at(8.0), 0, 0.3);
    // 6: a material that does not cast
    let b6 = scene.batch(0, full, hidden, 1, &WHOLE);
    scene.instance(b6, at(9.0), 0, 0.0);
    // 7: two parts, the second with a material slot the batch has no row for (a solid one that casts)
    let parts = [
        Part {
            index_start: 0,
            index_count: 6,
            slot: 0,
        },
        Part {
            index_start: 6,
            index_count: 30,
            slot: 3,
        },
    ];
    let b7 = scene.batch(0, full, cutout, 1, &parts);
    scene.instance(b7, at(10.0), 0, 0.0);
    scene.plan();
    warm(&mut scene, &mut device);
    assert_eq!(scene.seam(&mut device, BEFORE), Status::Ok);

    let pass = &device.log().passes[0];
    let made = |at: usize| device.pipeline(pass.draws[at].pipeline).unwrap();
    let solid_group = pass.draws[0].bind_groups[1];
    // 0: positions only
    assert_eq!(made(0).vertex_strides, [12]);
    assert_eq!(made(0).vertex_attributes, [1]);
    assert_eq!(made(0).fragment_entry, None);
    assert_eq!(made(0).vertex_entry, "vertex_all");
    assert_eq!(
        (made(0).cull, made(0).front_face),
        (CullMode::Back, FrontFace::Ccw)
    );
    assert_eq!(pass.draws[0].index_format, Some(IndexFormat::Uint16));
    // 1: all mirrored: one draw, the other winding
    assert_eq!(made(1).vertex_entry, "vertex_all");
    assert_eq!(
        (made(1).cull, made(1).front_face),
        (CullMode::Back, FrontFace::Cw)
    );
    assert_eq!(pass.draws[1].instance_count, 2);
    // 2: both kinds: two draws of the same instances, each taking its own
    assert_eq!(made(2).vertex_entry, "vertex_plain");
    assert_eq!(made(2).front_face, FrontFace::Ccw);
    assert_eq!(made(3).vertex_entry, "vertex_mirrored");
    assert_eq!(made(3).front_face, FrontFace::Cw);
    assert_eq!(
        (pass.draws[2].first_instance, pass.draws[2].instance_count),
        (pass.draws[3].first_instance, pass.draws[3].instance_count)
    );
    assert_eq!(pass.draws[2].instance_count, 2);
    assert_eq!(pass.draws[2].index_format, Some(IndexFormat::Uint32));
    // 3: two-sided: one draw, nothing culled
    assert_eq!(made(4).cull, CullMode::None);
    assert_eq!(made(4).vertex_entry, "vertex_all");
    assert_eq!(pass.draws[4].instance_count, 2);
    assert_eq!(pass.draws[4].bind_groups[1], solid_group);
    // 4: the cutout: its own material group, the UV set read, a fragment stage
    assert_eq!(made(5).vertex_attributes, [3]);
    assert_eq!(made(5).fragment_entry.as_deref(), Some("fragment"));
    let group = pass.draws[5].bind_groups[1];
    assert_ne!(group, solid_group);
    let entries = device.bind_group(group).unwrap();
    let row = u64::from(scene::handles::index_of(cutout));
    assert_eq!(
        entries[0].resource,
        BindingResource::Buffer {
            buffer: match device.bind_group(solid_group).unwrap()[0].resource {
                BindingResource::Buffer { buffer, .. } => buffer,
                _ => BufferId::NULL,
            },
            offset: row * 256,
            size: 32,
        }
    );
    // 5: the crossfade: a fragment stage for the dither, on a view that writes no depth of its own
    assert_eq!(made(6).fragment_entry.as_deref(), Some("fragment"));
    assert_eq!(pass.draws[6].bind_groups[1], solid_group);
    // 6: drew nothing. 7: both parts, the first tested, the second solid
    assert_eq!(pass.draws.len(), 9);
    assert_eq!((pass.draws[7].first, pass.draws[7].count), (0, 6));
    assert_eq!(pass.draws[7].bind_groups[1], group);
    assert_eq!((pass.draws[8].first, pass.draws[8].count), (6, 30));
    assert_eq!(pass.draws[8].bind_groups[1], solid_group);
    // one pipeline a key: nine draws, eight keys (the last draw's is the two-handed range's plain one, on the
    // same layout)
    let mut pipelines: Vec<u32> = pass.draws.iter().map(|draw| draw.pipeline.0).collect();
    pipelines.sort_unstable();
    pipelines.dedup();
    assert_eq!(pipelines.len(), 8);
    assert_eq!(stats(&mut scene), [0, 8, 0]);
    assert_eq!(scene.host.summary().draw_calls, 9);
}

#[test]
fn a_blended_or_self_moving_surface_is_left_to_the_host() {
    let mut device = NullDevice::new();
    import(&mut device, u32::from(MAP_SLOT));
    let mut scene = Scene::new(capacities(32, 8, 64, 64, 256));
    let near = scene.view(view(0));
    scene.pass(near, pass_which::ALL);
    scene.begin();
    let full = cube_mesh(&mut scene, &mut device, FULL);
    let material = solid(&mut scene);
    // a transparent surface whose depth prepass casts, and a transmissive one: the host dithers both by their alpha
    let blended = scene.material(
        material_surface::TRANSPARENT,
        material_flags::CASTS | material_flags::DEPTH_PREPASS,
        0.0,
        0,
        [1.0; 4],
    );
    let transmissive = scene.material(
        material_surface::TRANSMISSIVE,
        material_flags::CASTS | material_flags::DEPTH_PREPASS,
        0.0,
        0,
        [1.0; 4],
    );
    // and an opaque one whose vertices move in the host's own shadow-depth shader
    let swaying = scene.material(
        material_surface::OPAQUE,
        material_flags::CASTS | material_flags::SHADOW_MOVES,
        0.0,
        0,
        [1.0; 4],
    );
    let at = |x: f32| translation(x, 0.0, 0.0);
    let b0 = scene.batch(0, full, blended, 1, &WHOLE);
    scene.instance(b0, at(0.0), 0, 0.0);
    let b1 = scene.batch(0, full, material, 1, &WHOLE);
    scene.instance(b1, at(1.0), 0, 0.0);
    let b2 = scene.batch(0, full, transmissive, 1, &WHOLE);
    scene.instance(b2, at(2.0), 0, 0.0);
    let b3 = scene.batch(0, full, swaying, 1, &WHOLE);
    scene.instance(b3, at(3.0), 0, 0.0);
    scene.plan();
    warm(&mut scene, &mut device);
    assert_eq!(scene.seam(&mut device, BEFORE), Status::Ok);
    // the layer is cleared, and only the opaque batch is drawn into it
    let pass = &device.log().passes[0];
    assert_eq!(pass.draws.len(), 1);
    assert_eq!(pass.draws[0].instance_count, 1);
    assert_eq!(scene.host.summary().draw_calls, 1);
}

#[test]
fn pipelines_are_asked_for_ahead_and_a_failed_one_keeps_the_pass_not_ready() {
    let mut device = NullDevice::new();
    import(&mut device, u32::from(MAP_SLOT));
    let mut scene = Scene::new(capacities(16, 4, 32, 64, 256));
    let near = scene.view(view(0));
    scene.pass(near, pass_which::ALL);
    scene.begin();
    // The warm-up set: the key the cube's draw will have, one more, and two that are no key (a cutout without a UV
    // set; a bit no key has).
    let key = caster_key::NORMAL | caster_key::UV | caster_key::CLAMP | caster_key::FLIP_Y;
    let keys: Vec<u8> = [key, key | caster_key::MIRRORED, caster_key::CUTOUT, 1 << 20]
        .iter()
        .flat_map(|key: &u32| key.to_le_bytes())
        .collect();
    passes::pipeline_request(&mut scene.host.core.passes, &keys);
    scene.plan();
    // `execute` moves them along without a seam
    render_core::frame::execute(&mut scene.host.core, &mut device);
    assert_eq!(stats(&mut scene), [2, 0, 0]);
    render_core::frame::execute(&mut scene.host.core, &mut device);
    assert_eq!(stats(&mut scene), [0, 2, 0]);

    // so the first frame that draws is ready
    scene.frame(|scene| {
        let mesh = cube_mesh(scene, &mut device, FULL);
        let material = solid(scene);
        let batch = scene.batch(0, mesh, material, 1, &WHOLE);
        scene.instance(batch, translation(0.0, 0.0, 0.0), 0, 0.0);
    });
    assert_eq!(scene.seam(&mut device, BEFORE), Status::Ok);
    assert_eq!(device.log().draw_count(), 1);

    // Another text for the caster shader: every pipeline is made again from it.
    let passes_state = &mut scene.host.core.passes;
    assert_eq!(
        passes::shader_register(passes_state, b"other", b"// text"),
        0
    );
    assert_eq!(
        passes::shader_register(passes_state, b"caster", b"#ifdef A\n"),
        0,
        "a conditional that does not end"
    );
    assert_eq!(passes::shader_register(passes_state, b"caster", &[0xff]), 0);
    assert_eq!(
        passes::shader_register(passes_state, b"caster", b"// another caster shader\n"),
        1
    );
    scene.frame(|_| {});
    assert_eq!(scene.seam(&mut device, BEFORE), Status::NotReady);
    assert_eq!(stats(&mut scene), [2, 0, 0]);
    scene.frame(|_| {});
    assert_eq!(scene.seam(&mut device, BEFORE), Status::Ok);
    assert_eq!(device.log().draw_count(), 2);

    // A text the device cannot compile: the pipelines fail, and the pass stays not ready, frame after frame.
    assert_eq!(
        passes::shader_register(
            &mut scene.host.core.passes,
            b"caster",
            b"#ifdef NEVER\nfn f() {}\n#endif\n"
        ),
        1
    );
    for _ in 0..3 {
        scene.frame(|_| {});
        assert_eq!(scene.seam(&mut device, BEFORE), Status::NotReady);
    }
    assert_eq!(stats(&mut scene), [0, 0, 2]);
    assert_eq!(device.log().draw_count(), 2);
}

#[test]
fn a_pipeline_can_be_asked_for_before_the_first_frame() {
    // A host warms its pipelines while it loads: no frame has begun, so no capacity is known.
    let mut device = NullDevice::new();
    let mut scene = Scene::new(capacities(16, 4, 32, 64, 256));
    let keys = caster_key::NORMAL.to_le_bytes();
    passes::pipeline_request(&mut scene.host.core.passes, &keys);
    assert_eq!(
        render_core::frame::execute(&mut scene.host.core, &mut device),
        Status::Ok
    );
    assert_eq!(stats(&mut scene), [1, 0, 0]);
    assert_eq!(
        render_core::frame::execute(&mut scene.host.core, &mut device),
        Status::Ok
    );
    assert_eq!(stats(&mut scene), [0, 1, 0]);
    // and a seam with no frame planned has nothing to draw
    assert_eq!(scene.seam(&mut device, BEFORE), Status::Ok);
    assert_eq!(scene.seam(&mut device, AFTER), Status::Ok);
    assert!(device.log().passes.is_empty());
}

#[test]
fn a_cascade_with_more_draws_than_a_device_pass_takes_is_drawn_in_several() {
    const BATCHES: u32 = 4200;
    let mut device = NullDevice::new();
    import(&mut device, u32::from(MAP_SLOT));
    let mut scene = Scene::new(capacities(
        BATCHES,
        BATCHES,
        BATCHES,
        2 * BATCHES + 8,
        2 * BATCHES + 8,
    ));
    let near = scene.view(view(0));
    scene.pass(near, pass_which::ALL);
    scene.begin();
    let mesh = cube_mesh(&mut scene, &mut device, FULL);
    let material = solid(&mut scene);
    for i in 0..BATCHES {
        let batch = scene.batch(0, mesh, material, 1, &WHOLE);
        scene.instance(batch, translation(i as f32, 0.0, 0.0), 0, 0.0);
    }
    scene.plan();
    warm(&mut scene, &mut device);
    assert_eq!(scene.seam(&mut device, BEFORE), Status::Ok);
    let log = device.log();
    assert_eq!(log.draw_count() as u32, BATCHES);
    assert!(log.passes.len() > 1);
    // the first clears the layer, the rest load what it drew; all into the one layer, in one submit
    assert_eq!(log.passes[0].depth_load, Some(DepthLoad::Clear(1.0)));
    for pass in &log.passes[1..] {
        assert_eq!(pass.depth_load, Some(DepthLoad::Load));
        assert_eq!(pass.depth, log.passes[0].depth);
    }
    assert_eq!(log.submits, 1);
    // every instance once, in order
    for (at, draw) in log.passes.iter().flat_map(|pass| &pass.draws).enumerate() {
        assert_eq!((draw.first_instance, draw.instance_count), (at as u32, 1));
    }
}

#[test]
fn a_seam_draws_every_submesh_of_a_range_with_room_for_a_range_a_batch() {
    // The hybrid frame's count (`babylon/coreViewRows.ts`, `coreCascades.ts`): a range a batch a pass. It is enough
    // there: a seam walks its ranges and their submeshes as it draws, and keeps no list of draws to fill (the core
    // frame's passes do, `passes/scene.rs`' `draws_of`, which is why its host counts a draw a submesh).
    const BATCHES: u32 = 300;
    let parts: Vec<Part> = (0..12)
        .map(|at| Part { index_start: at * 3, index_count: 3, slot: 0 })
        .collect();
    let mut device = NullDevice::new();
    import(&mut device, u32::from(MAP_SLOT));
    // the casters' pass and the cascade's: exactly a range a batch each
    let mut room = capacities(BATCHES, BATCHES, BATCHES * 12, 2 * BATCHES, 2 * BATCHES);
    room.submeshes = BATCHES * 12 + 1;
    let mut scene = Scene::new(room);
    let near = scene.view(view(0));
    scene.pass(near, pass_which::ALL);
    scene.begin();
    let mesh = cube_mesh(&mut scene, &mut device, FULL);
    let material = solid(&mut scene);
    for i in 0..BATCHES {
        let batch = scene.batch(0, mesh, material, 1, &parts);
        scene.instance(batch, translation(i as f32, 0.0, 0.0), 0, 0.0);
    }
    scene.plan();
    warm(&mut scene, &mut device);
    assert_eq!(scene.seam(&mut device, BEFORE), Status::Ok);
    assert_eq!(device.log().draw_count() as u32, BATCHES * 12);
    assert!(!scene.host.core.frame.casters.truncated);
}

#[test]
fn mesh_geometry_is_refused_or_committed() {
    let mut device = NullDevice::new();
    import(&mut device, u32::from(MAP_SLOT));
    let mut scene = Scene::new(capacities(16, 4, 32, 64, 256));
    let near = scene.view(view(0));
    scene.pass(near, pass_which::ALL);
    scene.begin();
    let (vertices, indices) = cube();
    let mesh = scene.mesh(FULL, &vertices, &indices, false);
    let state = &mut scene.host.core.passes;
    // no mesh; no such layout; bytes that are not whole vertices; no bytes; an odd index byte
    assert!(passes::mesh_alloc(state, 0, 768, 72, u32::from(FULL)).is_null());
    assert!(passes::mesh_alloc(state, mesh, 768, 72, 9).is_null());
    assert!(passes::mesh_alloc(state, mesh, 770, 72, u32::from(FULL)).is_null());
    assert!(passes::mesh_alloc(state, mesh, 0, 72, u32::from(FULL)).is_null());
    assert!(passes::mesh_alloc(state, mesh, 768, 71, u32::from(FULL)).is_null());
    // a commit of nothing does nothing
    let results = &mut scene.host.core.frame.results;
    assert!(passes::mesh_commit(state, results, &mut device, mesh));
    assert!(device.log().writes.is_empty());
    // the room is 4-byte words: the vertex bytes, then the index bytes
    let room = passes::mesh_alloc(state, mesh, 768, 72, u32::from(FULL));
    assert!(!room.is_null());
    assert_eq!(room as usize % 4, 0);
    assert!(scene.upload(&mut device, mesh, FULL, &vertices, &indices, false));
    let sizes: Vec<u64> = device
        .log()
        .writes
        .iter()
        .map(|write| write.bytes)
        .collect();
    assert_eq!(sizes, [768, 72]);

    // a part that reaches past the indices committed keeps the frame not ready
    let material = solid(&mut scene);
    let long = [Part {
        index_start: 30,
        index_count: 12,
        slot: 0,
    }];
    let batch = scene.batch(0, mesh, material, 1, &long);
    scene.instance(batch, translation(0.0, 0.0, 0.0), 0, 0.0);
    scene.plan();
    assert_eq!(scene.seam(&mut device, BEFORE), Status::NotReady);
    scene.frame(|_| {});
    assert_eq!(scene.seam(&mut device, BEFORE), Status::NotReady);
    assert_eq!(stats(&mut scene), [0, 1, 0]);

    // The mesh's geometry is given again (longer): the buffers of the one before go back to the mesh arena at the
    // commit (task D24: kept for a later mesh they fit, not destroyed), and the draw reads the new index buffer.
    let mut more = indices.clone();
    more.extend_from_slice(&indices[..6]);
    scene.frame(|_| {});
    let writes = device.log().writes.len();
    assert!(scene.upload(&mut device, mesh, FULL, &vertices, &more, false));
    assert_eq!(scene.seam(&mut device, BEFORE), Status::Ok);
    let draw = device.log().passes[0].draws[0];
    assert_eq!((draw.first, draw.count), (30, 12));
    let old = device.log().writes[writes - 1].buffer;
    assert_ne!(draw.index_buffer, old, "84 index bytes do not fit the 72 of the buffer before");
    assert!(device.buffer_alive(old), "in the arena");
    assert!(device.buffer_alive(draw.index_buffer));
}

/// What the seams of two frames drew: of each pass its layer, its load and its draws (the indices, the instances
/// and the pipeline's winding), and the plan's own counts of the second frame.
type Drawn = (Vec<(u32, Option<DepthLoad>, Vec<[u32; 5]>)>, [u32; 2]);

/// Two batches of boxes, one of them with mirrored instances, in a near cascade drawn in two seams and a far one
/// drawn whole; one box moves in the second frame. Planned by the casters' host (`whole` false: batching stood in
/// for) or by the product's own `plan`.
fn two_frames(whole: bool) -> Drawn {
    let mut device = NullDevice::new();
    import(&mut device, u32::from(MAP_SLOT));
    let mut scene = Scene::new(capacities(32, 4, 64, 64, 512));
    scene.host.settle = 3;
    let near = scene.view(view(0));
    let far = scene.view(view(1));
    scene.pass(near, pass_which::STILL);
    scene.pass(near, pass_which::MOVING);
    scene.pass(far, pass_which::ALL);
    let plan = |scene: &mut Scene| {
        if whole {
            scene.plan_whole();
        } else {
            scene.plan();
        }
    };

    scene.begin();
    let mesh = cube_mesh(&mut scene, &mut device, FULL);
    let material = solid(&mut scene);
    let first = scene.batch(0, mesh, material, 1, &WHOLE);
    let second = scene.batch(0, mesh, material, 1, &WHOLE);
    let mut boxes = Vec::new();
    for i in 0..7 {
        let batch = if i % 2 == 0 { first } else { second };
        let world = if i == 3 || i == 5 {
            mirrored(i as f32)
        } else {
            translation(i as f32, 0.0, 0.0)
        };
        boxes.push(scene.instance(batch, world, 0, 0.0));
    }
    plan(&mut scene);
    assert_eq!(scene.seam(&mut device, BEFORE), Status::NotReady);
    assert_eq!(scene.seam(&mut device, AFTER), Status::NotReady);
    assert!(device.log().passes.is_empty());

    scene.begin();
    scene.host.set_world(boxes[2], translation(2.0, 3.0, 0.0));
    plan(&mut scene);
    let summary = scene.host.summary();
    let counts = [summary.draw_calls, summary.triangles];
    assert_eq!(scene.seam(&mut device, BEFORE), Status::Ok);
    assert_eq!(scene.seam(&mut device, AFTER), Status::Ok);
    let passes = device
        .log()
        .passes
        .iter()
        .map(|pass| {
            let draws = pass
                .draws
                .iter()
                .map(|draw| {
                    let pipeline = device.pipeline(draw.pipeline).unwrap();
                    [
                        draw.first,
                        draw.count,
                        draw.first_instance,
                        draw.instance_count,
                        u32::from(pipeline.front_face == FrontFace::Cw),
                    ]
                })
                .collect();
            (target(&device, pass).1, pass.depth_load, draws)
        })
        .collect();
    (passes, counts)
}

#[test]
fn the_products_own_plan_with_batching_real_draws_what_the_stood_in_batching_draws() {
    let stood_in = two_frames(false);
    let whole = two_frames(true);
    // the near cascade's still casters and the far cascade at the first seam, the near one's moving caster at the
    // second
    assert_eq!(stood_in.0.len(), 3);
    assert_eq!(
        stood_in.0.iter().map(|pass| pass.0).collect::<Vec<_>>(),
        [0, 1, 0]
    );
    // the far cascade: the first batch's four boxes in one draw; the second batch's three in two draws, each over
    // all three (the vertex stage leaves out the instances of the other handedness), with the two windings
    let far: Vec<[u32; 2]> = stood_in.0[1].2.iter().map(|d| [d[3], d[4]]).collect();
    assert_eq!(far, [[4, 1], [3, 1], [3, 0]]);
    assert_eq!(whole.0, stood_in.0);
    // the plan's counts of the cascade passes' draws; the product's plan has no view pass that lists anything here
    assert_eq!(whole.1, stood_in.1);
}
