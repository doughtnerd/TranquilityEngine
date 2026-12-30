//! The core's texture table (C15's texture half; `render_core::gpu`'s `textures.rs`) through the GPU context's own
//! interface over the recording device: a texture is allocated in its use's format with its chain's levels, written a
//! level at a time, made whole by the mip pass (each level drawn from the one above), freed into a slot a later
//! texture reuses with a new generation, and bound for a material row with the sampler its bits name, the fallback
//! until it is whole.
//!
//! What the device was asked is read from the null device's own log (`DrawLog::made`, `passes`, `texture_writes`) and
//! records (`NullDevice::view`, `texture`).

use render_abi::tables::{material_sampler, MATERIAL_SAMPLER_BITS};
use render_abi::Status;
use render_core::gpu::{self, full_chain, texture_format, GpuContext, GpuState, GENERATE_MIPS};
use render_core::results::Results;
use render_core::{Capacities, FrameContext};
use render_device::{
    texture_usage, AddressMode, BindingResource, Device, FilterMode, TextureFormat, TextureViewId,
};
use render_null::{MadeKind, NullDevice};

const NO_DEVICE: Option<&mut NullDevice> = None;

fn context() -> GpuState {
    let mut state = GpuState::default();
    assert!(gpu::reserve(&mut state, &Capacities::default()).is_ok());
    let mut frame = FrameContext::new(|| 0);
    gpu::run(&mut state, &mut frame);
    state
}

/// `len` bytes of one level of a `width` × `height` RGBA8 texture.
fn level(width: u32, height: u32) -> Vec<u8> {
    vec![200; (width * height * 4) as usize]
}

/// The texture a view of the table shows.
fn texture_of(device: &NullDevice, view: TextureViewId) -> render_device::TextureId {
    device.view(view).expect("a live view").texture
}

/// A frame on the device: its pipelines and its answers move along and are read, then the context collects (and draws
/// the chains).
fn frame(cx: &mut GpuContext, device: &mut NullDevice) {
    device.poll();
    cx.texture_answers(device, &mut Results::default());
    cx.collect(device, gpu::KEEP_FRAMES);
}

#[test]
fn a_texture_is_made_in_its_uses_format_with_its_chains_levels() {
    let mut state = context();
    let cx = &mut state.context;
    let mut device = NullDevice::new();
    let colour = cx.texture_alloc(
        Some(&mut device),
        [300, 7, 1],
        texture_format::RGBA8_SRGB,
        GENERATE_MIPS,
    );
    let data = cx.texture_alloc(Some(&mut device), [64, 64, 1], texture_format::RGBA8, 3);
    assert_ne!(colour, 0);
    assert_ne!(data, 0);
    assert_ne!(colour, data);

    let made: Vec<_> = device.log().made_of(MadeKind::Texture).cloned().collect();
    assert_eq!(made.len(), 2);
    assert_eq!(made[0].label, "frame/material/colour");
    assert_eq!(made[1].label, "frame/material/data");
    let colour_record = device
        .texture(render_device::TextureId(made[0].id))
        .unwrap();
    assert_eq!(colour_record.format, TextureFormat::Rgba8UnormSrgb);
    assert_eq!((colour_record.width, colour_record.height), (300, 7));
    // 300 is past 256 and below 512: nine levels, the last 1 × 1
    assert_eq!(colour_record.mip_levels, 9);
    assert_eq!(full_chain(300, 7), 9);
    assert_eq!(full_chain(1, 1), 1);
    assert_eq!(full_chain(256, 64), 9);
    // the core draws its chain: a render target too
    assert_ne!(colour_record.usage & texture_usage::RENDER_ATTACHMENT, 0);
    assert_ne!(colour_record.usage & texture_usage::TEXTURE_BINDING, 0);
    let data_record = device
        .texture(render_device::TextureId(made[1].id))
        .unwrap();
    assert_eq!(data_record.format, TextureFormat::Rgba8Unorm);
    assert_eq!(data_record.mip_levels, 3);
    assert_eq!(data_record.usage & texture_usage::RENDER_ATTACHMENT, 0);
}

#[test]
fn what_the_table_refuses_is_handle_zero() {
    let mut state = context();
    let cx = &mut state.context;
    let mut device = NullDevice::new();
    let largest = device.caps().max_texture_size;
    let layers = device.caps().max_array_layers;
    for (size, format, mips) in [
        ([0, 4, 1], texture_format::RGBA8, 1),           // no width
        ([4, 4, 0], texture_format::RGBA8, 1),           // no layer
        ([4, 4, layers + 1], texture_format::RGBA8, 1),  // more layers than the device has (seam S0i)
        ([4, 4, gpu::MAX_LAYERS + 1], texture_format::RGBA8, 1), // more than any device has
        ([4, 4, 1], 0, 1),                               // no format
        ([4, 4, 1], 3, 1),                               // a format the table has no name for
        ([4, 4, 1], texture_format::RGBA8, 4),           // a 4 × 4 has three levels
        ([largest + 1, 4, 1], texture_format::RGBA8, 1), // past the device's largest
        // layout revision 15's numbers, which no task has taught the table yet: a cube is not taken for a 2D texture
        ([4, 4, 1], render_abi::tables::texture_format::RGBA16_FLOAT, 1),
        ([4, 4, 1], render_abi::tables::texture_format::BC1, 1),
        ([4, 4, 6], texture_format::RGBA8 | render_abi::tables::texture_kind::CUBE, 1),
        ([4, 4, 4], texture_format::RGBA8 | render_abi::tables::texture_kind::D3, 1),
    ] {
        assert_eq!(
            cx.texture_alloc(Some(&mut device), size, format, mips),
            0,
            "{size:?} {format} {mips}"
        );
    }
    assert_eq!(device.log().made_of(MadeKind::Texture).count(), 0);
}

#[test]
fn an_array_is_made_with_its_layers_and_a_write_names_its_layer() {
    // CM3's seam S0i
    let mut state = context();
    let cx = &mut state.context;
    // (a device that keeps where each write went: the null device's log has a write's size, not its origin)
    let mut device = Watching::default();
    let array = cx.texture_alloc(Some(&mut device), [4, 4, 3], texture_format::RGBA8, 2);
    assert_ne!(array, 0);
    assert_eq!(cx.texture_layers(array), 3);
    let plain = cx.texture_alloc(Some(&mut device), [4, 4, 1], texture_format::RGBA8, 1);
    assert_eq!(cx.texture_layers(plain), 1);
    assert_eq!(
        cx.texture_layers(array + (1 << 16)),
        0,
        "another generation: a handle that is not live"
    );
    let made: Vec<_> = device
        .inner
        .log()
        .made_of(MadeKind::Texture)
        .cloned()
        .collect();
    let record = device
        .inner
        .texture(render_device::TextureId(made[0].id))
        .unwrap();
    assert_eq!(record.depth_or_layers, 3);

    // a layer past the count is refused for good, and nothing reaches the device; so is layer 1 of a plain texture
    assert_eq!(
        cx.texture_write_layer(&mut device, array, 0, 3, &level(4, 4)),
        Status::BadArgument
    );
    assert_eq!(
        cx.texture_write_layer(&mut device, plain, 0, 1, &level(4, 4)),
        Status::BadArgument
    );
    assert!(device.texture_writes.is_empty());

    // each layer's levels, written where the write says; the array is whole with the last of them
    for layer in [2, 0, 1] {
        for (mip, side) in [(0, 4), (1, 2)] {
            assert!(
                !cx.array_binding(&mut device, array, 0).unwrap().textured,
                "layer {layer} level {mip} is not written yet"
            );
            assert_eq!(
                cx.texture_write_layer(&mut device, array, mip, layer, &level(side, side)),
                Status::Ok
            );
            let write = device.texture_writes.last().unwrap();
            assert_eq!(
                (write.mip, write.origin, write.size),
                (mip, [0, 0, layer], [side, side, 1])
            );
        }
    }
    let bound = cx.array_binding(&mut device, array, 0).unwrap();
    assert!(bound.textured);
    let view = device.inner.view(bound.view).unwrap();
    assert_eq!(view.dimension, render_device::TextureViewDimension::D2Array);
    assert_eq!(view.texture, render_device::TextureId(made[0].id));
    assert_eq!(
        cx.array_binding(&mut device, array, 0).unwrap().view,
        bound.view
    );
    // a plain slot never binds an array: the fallback, as for a texture that is not whole
    assert!(
        !cx.material_binding(&mut device, 0, array, 0)
            .unwrap()
            .textured
    );
}

#[test]
fn an_arrays_chain_is_drawn_for_each_layer_from_that_layers_level_above() {
    let mut state = context();
    let cx = &mut state.context;
    let mut device = Watching::default();
    let array = cx.texture_alloc(
        Some(&mut device),
        [8, 8, 2],
        texture_format::RGBA8,
        GENERATE_MIPS,
    );
    cx.texture_write_layer(&mut device, array, 0, 0, &level(8, 8));
    // one layer's level 0 alone: nothing is drawn yet
    cx.collect(&mut device, gpu::KEEP_FRAMES);
    device.poll();
    cx.collect(&mut device, gpu::KEEP_FRAMES);
    assert!(device.inner.log().passes.is_empty());
    cx.texture_write_layer(&mut device, array, 0, 1, &level(8, 8));
    cx.collect(&mut device, gpu::KEEP_FRAMES);
    device.poll();
    cx.collect(&mut device, gpu::KEEP_FRAMES);
    let whole = cx.array_binding(&mut device, array, 0).unwrap();
    assert!(whole.textured);
    let texture = texture_of(&device.inner, whole.view);
    // three levels a layer, each into its own layer's level from the same layer's level above
    let passes = &device.inner.log().passes;
    assert_eq!(passes.len(), 6);
    let mut drawn = Vec::new();
    for pass in passes {
        let (target, level, layer) = device.layer_view(pass.color[0]);
        let (view, _) = device.group(pass.draws[0].bind_groups[0]);
        let (source, above, from) = device.layer_view(view);
        assert_eq!((target, source), (texture, texture));
        assert_eq!((above, from), (level - 1, layer), "level {level} of layer {layer}");
        drawn.push((layer, level));
    }
    drawn.sort_unstable();
    assert_eq!(drawn, [(0, 1), (0, 2), (0, 3), (1, 1), (1, 2), (1, 3)]);
}

#[test]
fn an_array_slot_binds_a_plain_texture_through_an_array_view_and_the_white_array_until_it_is_whole() {
    let mut state = context();
    let cx = &mut state.context;
    let mut device = NullDevice::new();
    let plain = cx.texture_alloc(Some(&mut device), [4, 4, 1], texture_format::RGBA8, 1);
    // not written: a white array of one layer, made once
    let before = cx.array_binding(&mut device, plain, 0).unwrap();
    assert!(!before.textured);
    let white = device.view(before.view).unwrap();
    assert_eq!(white.dimension, render_device::TextureViewDimension::D2Array);
    assert_eq!(device.texture(white.texture).unwrap().depth_or_layers, 1);
    assert_eq!(cx.array_binding(&mut device, 0, 0).unwrap().view, before.view);
    let fallbacks = |device: &NullDevice| {
        device
            .log()
            .made_of(MadeKind::Texture)
            .filter(|made| made.label == "frame/material/white-array")
            .count()
    };
    assert_eq!(fallbacks(&device), 1);
    // and not the plain slots' fallback, which is read as a 2D texture
    let flat = cx.material_binding(&mut device, 0, plain, 0).unwrap();
    assert_ne!(flat.view, before.view);
    assert_eq!(
        device.view(flat.view).unwrap().dimension,
        render_device::TextureViewDimension::D2
    );

    // written: the same texture through a view that reads it as an array, beside its plain view; made once
    cx.texture_write(&mut device, plain, 0, &level(4, 4));
    let flat = cx.material_binding(&mut device, 0, plain, 0).unwrap();
    let bound = cx.array_binding(&mut device, plain, 0).unwrap();
    assert!(flat.textured && bound.textured);
    assert_ne!(bound.view, flat.view);
    assert_ne!(bound.generation, flat.generation);
    assert_eq!(
        device.view(bound.view).unwrap().dimension,
        render_device::TextureViewDimension::D2Array
    );
    assert_eq!(
        texture_of(&device, bound.view),
        texture_of(&device, flat.view)
    );
    assert_eq!(
        cx.array_binding(&mut device, plain, 0).unwrap().view,
        bound.view
    );
    // freed: its array view goes with it, and the slot binds the white array again
    assert_eq!(cx.texture_free(Some(&mut device), plain), Status::Ok);
    assert!(device.view(bound.view).is_none());
    assert_eq!(
        cx.array_binding(&mut device, plain, 0).unwrap().view,
        before.view
    );
    assert_eq!(fallbacks(&device), 1);
}

#[test]
fn a_level_is_written_whole_and_only_where_the_host_writes_levels() {
    let mut state = context();
    let cx = &mut state.context;
    let mut device = NullDevice::new();
    let sent = cx.texture_alloc(Some(&mut device), [8, 4, 1], texture_format::RGBA8, 2);
    let made = cx.texture_alloc(
        Some(&mut device),
        [8, 4, 1],
        texture_format::RGBA8_SRGB,
        GENERATE_MIPS,
    );

    // a length that is not the level's, a level it has not, a level the core makes, a dead handle
    assert_eq!(
        cx.texture_write(&mut device, sent, 0, &level(8, 3)),
        Status::BadArgument
    );
    assert_eq!(
        cx.texture_write(&mut device, sent, 2, &level(1, 1)),
        Status::BadArgument
    );
    assert_eq!(
        cx.texture_write(&mut device, made, 1, &level(4, 2)),
        Status::BadArgument
    );
    assert_eq!(
        cx.texture_write(&mut device, sent ^ 0x1_0000, 0, &level(8, 4)),
        Status::BadArgument
    );
    assert!(device.log().texture_writes.is_empty());

    // a host's level: the texels of that level, tightly packed
    assert_eq!(
        cx.texture_write(&mut device, sent, 0, &level(8, 4)),
        Status::Ok
    );
    assert_eq!(
        cx.texture_write(&mut device, sent, 1, &level(4, 2)),
        Status::Ok
    );
    let writes = &device.log().texture_writes;
    assert_eq!(writes.len(), 2);
    assert_eq!(
        (writes[0].mip, writes[0].size, writes[0].bytes),
        (0, [8, 4, 1], 128)
    );
    assert_eq!(
        (writes[1].mip, writes[1].size, writes[1].bytes),
        (1, [4, 2, 1], 32)
    );
}

/// Q30: a texture asked for before there was a device, or on a larger one, is made at its first write. A device that can
/// never make it says so as for any write that cannot be taken; one that has no room, or is lost, may take it later.
#[test]
fn a_write_the_device_can_never_take_is_told_from_one_it_may_take_later() {
    let mut state = context();
    let cx = &mut state.context;
    let mut device = Watching::default();
    let past = device.caps().max_texture_size + 1;
    let tex = cx.texture_alloc(NO_DEVICE, [past, 1, 1], texture_format::RGBA8, 1);
    assert_ne!(tex, 0, "without a device nothing says it is too large");
    assert_eq!(
        cx.texture_write(&mut device, tex, 0, &level(past, 1)),
        Status::BadArgument
    );

    let small = cx.texture_alloc(NO_DEVICE, [2, 2, 1], texture_format::RGBA8, 1);
    for error in [
        render_device::DeviceError::OutOfMemory,
        render_device::DeviceError::Lost,
    ] {
        device.no_textures = Some(error);
        assert_eq!(
            cx.texture_write(&mut device, small, 0, &level(2, 2)),
            Status::Device,
            "{error:?}"
        );
    }
    device.no_textures = None;
    assert_eq!(
        cx.texture_write(&mut device, small, 0, &level(2, 2)),
        Status::Ok
    );
}

#[test]
fn a_texture_of_host_levels_is_bound_once_every_level_is_written() {
    let mut state = context();
    let cx = &mut state.context;
    let mut device = NullDevice::new();
    let tex = cx.texture_alloc(Some(&mut device), [4, 4, 1], texture_format::RGBA8, 3);
    let before = cx.material_binding(&mut device, 0, tex, 0).unwrap();
    assert!(!before.textured);
    cx.texture_write(&mut device, tex, 0, &level(4, 4));
    cx.texture_write(&mut device, tex, 1, &level(2, 2));
    assert!(
        !cx.material_binding(&mut device, 0, tex, 0)
            .unwrap()
            .textured
    );
    cx.texture_write(&mut device, tex, 2, &level(1, 1));
    let bound = cx.material_binding(&mut device, 0, tex, 0).unwrap();
    assert!(bound.textured);
    assert_ne!(bound.view, before.view);
    assert_eq!(
        device
            .texture(texture_of(&device, bound.view))
            .unwrap()
            .mip_levels,
        3
    );
    // no chain to draw: nothing is made for one
    frame(cx, &mut device);
    assert!(device.log().passes.is_empty());
}

#[test]
fn the_chain_is_drawn_level_by_level_from_the_one_above_once_its_pipeline_is_ready() {
    let mut state = context();
    let cx = &mut state.context;
    let mut device = NullDevice::new();
    let tex = cx.texture_alloc(
        Some(&mut device),
        [16, 4, 1],
        texture_format::RGBA8_SRGB,
        GENERATE_MIPS,
    );
    assert_eq!(
        cx.texture_write(&mut device, tex, 0, &level(16, 4)),
        Status::Ok
    );
    // level 0 alone is not whole
    assert!(
        !cx.material_binding(&mut device, 0, tex, 0)
            .unwrap()
            .textured
    );

    // the first collect asks for the pipelines; they are pending, and nothing is drawn
    cx.collect(&mut device, gpu::KEEP_FRAMES);
    assert!(device.log().passes.is_empty());
    let pipelines: Vec<_> = device
        .log()
        .made_of(MadeKind::Pipeline)
        .map(|m| m.label.clone())
        .collect();
    assert_eq!(
        pipelines,
        ["frame/mips/rgba8unorm-srgb", "frame/mips/rgba8unorm"]
    );
    assert!(
        !cx.material_binding(&mut device, 0, tex, 0)
            .unwrap()
            .textured
    );

    // the next frame's: levels 1 to 4 drawn into one encoder, each from the level above, submitted
    frame(cx, &mut device);
    let whole = cx.material_binding(&mut device, 0, tex, 0).unwrap();
    assert!(whole.textured);
    let passes = &device.log().passes;
    assert_eq!(passes.len(), 4);
    let srgb = device
        .log()
        .made_of(MadeKind::Pipeline)
        .find(|m| m.label == "frame/mips/rgba8unorm-srgb")
        .map(|m| m.id)
        .unwrap();
    let texture = texture_of(&device, whole.view);
    for pass in passes {
        assert_eq!(pass.label, "frame/mips/level");
        assert!(pass.submitted);
        assert_eq!(pass.encoder, passes[0].encoder);
        assert_eq!(pass.draws.len(), 1);
        let draw = pass.draws[0];
        assert_eq!(
            (draw.pipeline.0, draw.count, draw.instance_count),
            (srgb, 3, 1)
        );
        // the target: this level alone; it is destroyed after the submit, so its record is gone (the texture is not)
        assert_eq!(pass.color.len(), 1);
        assert!(device.view(pass.color[0]).is_none());
        assert!(device.texture(texture).is_some());
    }
    // the targets and sources were made per level, of the texture: one target and one source a level
    let views: Vec<_> = device
        .log()
        .made_of(MadeKind::View)
        .map(|m| m.label.clone())
        .collect();
    assert_eq!(
        views.iter().filter(|l| *l == "frame/mips/target").count(),
        4
    );
    assert_eq!(
        views.iter().filter(|l| *l == "frame/mips/source").count(),
        4
    );

    // drawn once: a later frame draws nothing more
    frame(cx, &mut device);
    assert_eq!(device.log().passes.len(), 4);
    // a level 0 written again draws its chain again
    cx.texture_write(&mut device, tex, 0, &level(16, 4));
    frame(cx, &mut device);
    assert_eq!(device.log().passes.len(), 8);
}

#[test]
fn each_level_is_drawn_into_its_own_level_from_the_level_above() {
    // the mip pass's views and groups are destroyed after its submit: a device that keeps what each was made as
    let mut state = context();
    let cx = &mut state.context;
    let mut device = Watching::default();
    let tex = cx.texture_alloc(
        Some(&mut device),
        [8, 8, 1],
        texture_format::RGBA8,
        GENERATE_MIPS,
    );
    cx.texture_write(&mut device, tex, 0, &level(8, 8));
    cx.collect(&mut device, gpu::KEEP_FRAMES);
    device.poll();
    cx.collect(&mut device, gpu::KEEP_FRAMES);
    let whole = cx.material_binding(&mut device, 0, tex, 0).unwrap().view;
    let texture = texture_of(&device.inner, whole);
    let passes = &device.inner.log().passes;
    assert_eq!(passes.len(), 3);
    for (at, pass) in passes.iter().enumerate() {
        let level = at as u32 + 1;
        // into level `level` alone
        assert_eq!(
            device.view(pass.color[0]),
            (texture, level, 1),
            "the target of level {level}"
        );
        // from level `level - 1` alone, through a linear sampler
        let (view, sampler) = device.group(pass.draws[0].bind_groups[0]);
        assert_eq!(
            device.view(view),
            (texture, level - 1, 1),
            "the source of level {level}"
        );
        assert_eq!(
            device.samplers.iter().find(|s| s.0 == sampler).unwrap().1,
            render_device::FilterMode::Linear
        );
        // cleared first: the draw covers the level
        assert!(matches!(
            pass.color_load[0],
            render_device::ColorLoad::Clear(_)
        ));
    }
}

#[test]
fn a_mip_pass_whose_pipelines_are_refused_keeps_the_objects_it_made() {
    let mut state = context();
    let cx = &mut state.context;
    // the first request refused, then the second pipeline's (the third request), then none
    let mut device = Watching {
        refused_requests: vec![1, 3],
        ..Default::default()
    };
    let tex = cx.texture_alloc(
        Some(&mut device),
        [8, 8, 1],
        texture_format::RGBA8,
        GENERATE_MIPS,
    );
    cx.texture_write(&mut device, tex, 0, &level(8, 8));
    for _ in 0..4 {
        cx.collect(&mut device, gpu::KEEP_FRAMES);
        device.poll();
    }
    // asked again each frame until both were given, each object made once
    let made = |kind: MadeKind, label: &str| {
        device
            .inner
            .log()
            .made_of(kind)
            .filter(|m| m.label == label)
            .count()
    };
    assert_eq!(device.pipeline_requests, 4);
    assert_eq!(made(MadeKind::Pipeline, "frame/mips/rgba8unorm-srgb"), 1);
    assert_eq!(made(MadeKind::Pipeline, "frame/mips/rgba8unorm"), 1);
    assert_eq!(made(MadeKind::BindGroupLayout, "frame/mips/source"), 1);
    assert_eq!(made(MadeKind::Sampler, "frame/mips/linear"), 1);
    assert_eq!(made(MadeKind::Shader, "frame/mips/downsample"), 1);
    // and the chain was drawn in the end
    assert!(
        cx.material_binding(&mut device, 0, tex, 0)
            .unwrap()
            .textured
    );
}

/// A null device that keeps what each view, bind group and sampler was made as, after it is destroyed.
#[derive(Default)]
struct Watching {
    inner: NullDevice,
    views: Vec<(TextureViewId, render_device::TextureId, u32, u32)>,
    /// The first layer of each view made.
    view_layers: Vec<(TextureViewId, u32)>,
    /// Every texture write the device took, as it was asked.
    texture_writes: Vec<render_device::TextureWrite>,
    groups: Vec<(
        render_device::BindGroupId,
        TextureViewId,
        render_device::SamplerId,
    )>,
    samplers: Vec<(render_device::SamplerId, render_device::FilterMode)>,
    /// What each sampler was made as: its address modes, its mag, min and mip filters, its level range, its anisotropy.
    sampler_descs: Vec<(render_device::SamplerId, SamplerMade)>,
    /// The render pipelines asked for, and which of those requests (from 1) the device refuses in the call.
    pipeline_requests: u32,
    refused_requests: Vec<u32>,
    /// What it answers to every texture asked for, while it makes none.
    no_textures: Option<render_device::DeviceError>,
}

/// A sampler's description, without its label.
#[derive(Clone, Copy, Debug, PartialEq)]
struct SamplerMade {
    address: [AddressMode; 3],
    filters: [FilterMode; 3],
    lod: [f32; 2],
    anisotropy: u16,
}

impl Watching {
    /// The texture, first level and level count of a view made.
    fn view(&self, view: TextureViewId) -> (render_device::TextureId, u32, u32) {
        let &(_, texture, base, count) = self
            .views
            .iter()
            .find(|v| v.0 == view)
            .expect("a view made");
        (texture, base, count)
    }

    /// The texture, first level and first layer of a view made.
    fn layer_view(&self, view: TextureViewId) -> (render_device::TextureId, u32, u32) {
        let (texture, level, _) = self.view(view);
        let layer = self.view_layers.iter().find(|v| v.0 == view).unwrap().1;
        (texture, level, layer)
    }

    /// The view and sampler a group was made with.
    fn group(
        &self,
        group: render_device::BindGroupId,
    ) -> (TextureViewId, render_device::SamplerId) {
        let &(_, view, sampler) = self
            .groups
            .iter()
            .find(|g| g.0 == group)
            .expect("a group made");
        (view, sampler)
    }
}

impl Device for Watching {
    fn caps(&self) -> render_device::Caps {
        self.inner.caps()
    }
    fn epoch(&self) -> u32 {
        self.inner.epoch()
    }
    fn poll(&mut self) {
        self.inner.poll()
    }
    fn buffer_create(
        &mut self,
        desc: &render_device::BufferDesc<'_>,
    ) -> render_device::DeviceResult<render_device::BufferId> {
        self.inner.buffer_create(desc)
    }
    fn buffer_write(
        &mut self,
        buffer: render_device::BufferId,
        offset: u64,
        data: &[u8],
    ) -> render_device::DeviceResult<()> {
        self.inner.buffer_write(buffer, offset, data)
    }
    fn buffer_destroy(&mut self, buffer: render_device::BufferId) {
        self.inner.buffer_destroy(buffer)
    }
    fn texture_create(
        &mut self,
        desc: &render_device::TextureDesc<'_>,
    ) -> render_device::DeviceResult<render_device::TextureId> {
        match self.no_textures {
            Some(error) => Err(error),
            None => self.inner.texture_create(desc),
        }
    }
    fn texture_write(
        &mut self,
        texture: render_device::TextureId,
        write: &render_device::TextureWrite,
        data: &[u8],
    ) -> render_device::DeviceResult<()> {
        self.inner.texture_write(texture, write, data)?;
        self.texture_writes.push(*write);
        Ok(())
    }
    fn texture_view_create(
        &mut self,
        texture: render_device::TextureId,
        desc: &render_device::TextureViewDesc<'_>,
    ) -> render_device::DeviceResult<TextureViewId> {
        let view = self.inner.texture_view_create(texture, desc)?;
        self.views
            .push((view, texture, desc.base_mip, desc.mip_count));
        self.view_layers.push((view, desc.base_layer));
        Ok(view)
    }
    fn texture_import(
        &mut self,
        slot: u32,
        source: &dyn std::any::Any,
        desc: Option<&render_device::TextureDesc<'_>>,
    ) -> render_device::DeviceResult<render_device::TextureId> {
        self.inner.texture_import(slot, source, desc)
    }
    fn texture_imported(&self, slot: u32) -> Option<render_device::TextureId> {
        self.inner.texture_imported(slot)
    }
    fn texture_view_destroy(&mut self, view: TextureViewId) {
        self.inner.texture_view_destroy(view)
    }
    fn texture_destroy(&mut self, texture: render_device::TextureId) {
        self.inner.texture_destroy(texture)
    }
    fn sampler_create(
        &mut self,
        desc: &render_device::SamplerDesc<'_>,
    ) -> render_device::DeviceResult<render_device::SamplerId> {
        let sampler = self.inner.sampler_create(desc)?;
        self.samplers.push((sampler, desc.min));
        self.sampler_descs.push((
            sampler,
            SamplerMade {
                address: desc.address,
                filters: [desc.mag, desc.min, desc.mip],
                lod: [desc.lod_min, desc.lod_max],
                anisotropy: desc.anisotropy,
            },
        ));
        Ok(sampler)
    }
    fn sampler_destroy(&mut self, sampler: render_device::SamplerId) {
        self.inner.sampler_destroy(sampler)
    }
    fn shader_create(
        &mut self,
        desc: &render_device::ShaderDesc<'_>,
    ) -> render_device::DeviceResult<render_device::ShaderId> {
        self.inner.shader_create(desc)
    }
    fn shader_destroy(&mut self, shader: render_device::ShaderId) {
        self.inner.shader_destroy(shader)
    }
    fn bind_group_layout_create(
        &mut self,
        desc: &render_device::BindGroupLayoutDesc<'_>,
    ) -> render_device::DeviceResult<render_device::BindGroupLayoutId> {
        self.inner.bind_group_layout_create(desc)
    }
    fn bind_group_layout_destroy(&mut self, layout: render_device::BindGroupLayoutId) {
        self.inner.bind_group_layout_destroy(layout)
    }
    fn bind_group_create(
        &mut self,
        desc: &render_device::BindGroupDesc<'_>,
    ) -> render_device::DeviceResult<render_device::BindGroupId> {
        let group = self.inner.bind_group_create(desc)?;
        let mut view = TextureViewId::NULL;
        let mut sampler = render_device::SamplerId::NULL;
        for entry in desc.entries {
            match entry.resource {
                BindingResource::TextureView(v) => view = v,
                BindingResource::Sampler(s) => sampler = s,
                BindingResource::Buffer { .. } => {}
            }
        }
        self.groups.push((group, view, sampler));
        Ok(group)
    }
    fn bind_group_destroy(&mut self, group: render_device::BindGroupId) {
        self.inner.bind_group_destroy(group)
    }
    fn render_pipeline_request(
        &mut self,
        desc: &render_device::RenderPipelineDesc<'_>,
    ) -> render_device::DeviceResult<render_device::PipelineId> {
        self.pipeline_requests += 1;
        if self.refused_requests.contains(&self.pipeline_requests) {
            return Err(render_device::DeviceError::OutOfMemory);
        }
        self.inner.render_pipeline_request(desc)
    }
    fn render_pipeline_state(
        &self,
        pipeline: render_device::PipelineId,
    ) -> render_device::PipelineState {
        self.inner.render_pipeline_state(pipeline)
    }
    fn pipeline_error(&self, pipeline: render_device::PipelineId) -> Option<&str> {
        self.inner.pipeline_error(pipeline)
    }
    fn render_pipeline_destroy(&mut self, pipeline: render_device::PipelineId) {
        self.inner.render_pipeline_destroy(pipeline)
    }
    fn encoder_begin(
        &mut self,
        label: &str,
    ) -> render_device::DeviceResult<render_device::EncoderId> {
        self.inner.encoder_begin(label)
    }
    fn render_pass(
        &mut self,
        encoder: render_device::EncoderId,
        desc: &render_device::RenderPassDesc<'_>,
        commands: &[render_device::PassCommand],
        dynamic_offsets: &[u32],
    ) -> render_device::DeviceResult<()> {
        self.inner
            .render_pass(encoder, desc, commands, dynamic_offsets)
    }
    fn texture_copy(
        &mut self,
        encoder: render_device::EncoderId,
        copy: &render_device::TextureCopy,
    ) -> render_device::DeviceResult<()> {
        self.inner.texture_copy(encoder, copy)
    }
    fn submit(&mut self, encoder: render_device::EncoderId) -> render_device::DeviceResult<()> {
        self.inner.submit(encoder)
    }
    fn frame_end(&mut self) -> render_device::DeviceResult<()> {
        self.inner.frame_end()
    }
    fn surface_create(
        &mut self,
        target: &dyn std::any::Any,
    ) -> render_device::DeviceResult<render_device::SurfaceId> {
        self.inner.surface_create(target)
    }
    fn surface_format(
        &self,
        surface: render_device::SurfaceId,
    ) -> render_device::DeviceResult<TextureFormat> {
        self.inner.surface_format(surface)
    }
    fn surface_configure(
        &mut self,
        surface: render_device::SurfaceId,
        desc: &render_device::SurfaceDesc,
    ) -> render_device::DeviceResult<()> {
        self.inner.surface_configure(surface, desc)
    }
    fn surface_acquire(
        &mut self,
        surface: render_device::SurfaceId,
    ) -> render_device::DeviceResult<TextureViewId> {
        self.inner.surface_acquire(surface)
    }
    fn surface_destroy(&mut self, surface: render_device::SurfaceId) {
        self.inner.surface_destroy(surface)
    }
    fn timestamps_take(&mut self, out: &mut [render_device::Timestamp]) -> usize {
        self.inner.timestamps_take(out)
    }
}

#[test]
fn a_freed_handle_names_nothing_and_its_slot_comes_back_with_a_new_generation() {
    let mut state = context();
    let cx = &mut state.context;
    let mut device = NullDevice::new();
    let first = cx.texture_alloc(Some(&mut device), [2, 2, 1], texture_format::RGBA8, 1);
    let other = cx.texture_alloc(Some(&mut device), [2, 2, 1], texture_format::RGBA8, 1);
    cx.texture_write(&mut device, first, 0, &level(2, 2));
    let bound = cx.material_binding(&mut device, 0, first, 0).unwrap();
    assert!(bound.textured);
    let texture = texture_of(&device, bound.view);

    assert_eq!(cx.texture_free(Some(&mut device), first), Status::Ok);
    // the other is still the table's: it takes its level
    assert_eq!(
        cx.texture_write(&mut device, other, 0, &level(2, 2)),
        Status::Ok
    );
    // destroyed on the device, with its view
    assert!(device.texture(texture).is_none());
    assert!(device.view(bound.view).is_none());
    // dead: bound as the fallback, refused by a write and a second free
    assert!(
        !cx.material_binding(&mut device, 0, first, 0)
            .unwrap()
            .textured
    );
    assert_eq!(
        cx.texture_write(&mut device, first, 0, &level(2, 2)),
        Status::BadArgument
    );
    assert_eq!(
        cx.texture_free(Some(&mut device), first),
        Status::BadArgument
    );

    // the next texture takes the slot, under another handle
    let again = cx.texture_alloc(Some(&mut device), [2, 2, 1], texture_format::RGBA8, 1);
    assert_eq!(again & 0xFFFF, first & 0xFFFF);
    assert_ne!(again, first);
    assert_ne!(again >> 16, first >> 16);
    // the old handle still names nothing, and the other texture is untouched
    assert!(
        !cx.material_binding(&mut device, 0, first, 0)
            .unwrap()
            .textured
    );
    assert_eq!(
        cx.texture_write(&mut device, again, 0, &level(2, 2)),
        Status::Ok
    );
    assert!(
        cx.material_binding(&mut device, 0, again, 0)
            .unwrap()
            .textured
    );
    assert_eq!(cx.texture_free(NO_DEVICE, other), Status::Ok);
    // freed without a device: its handle names nothing, the one that took the slot is untouched
    assert_eq!(
        cx.texture_write(&mut device, other, 0, &level(2, 2)),
        Status::BadArgument
    );
    assert!(
        cx.material_binding(&mut device, 0, again, 0)
            .unwrap()
            .textured
    );
}

#[test]
fn a_material_row_binds_its_texture_with_the_sampler_its_bits_name_and_the_fallback_until_then() {
    let mut state = context();
    let cx = &mut state.context;
    let mut device = NullDevice::new();
    let tex = cx.texture_alloc(Some(&mut device), [2, 2, 1], texture_format::RGBA8_SRGB, 1);
    // the sampler column: the base colour clamped on both axes (bits 0 and 1), the normal map nearest (bit 2 of its
    // four), the others clear
    let column = 0b0011 | (0b0100 << 4);

    // not written: every texture is a fallback; the normal map's is the flat normal, the others' white
    let base = cx.material_binding(&mut device, 0, tex, column).unwrap();
    let normal = cx.material_binding(&mut device, 1, 0, column).unwrap();
    let metal = cx.material_binding(&mut device, 2, 0, column).unwrap();
    let emissive = cx.material_binding(&mut device, 3, 0, column).unwrap();
    assert!(!base.textured && !normal.textured && !metal.textured && !emissive.textured);
    assert_eq!(base.view, metal.view);
    assert_eq!(base.view, emissive.view);
    assert_ne!(normal.view, base.view);
    let label_of = |device: &NullDevice, id: u32| {
        device
            .log()
            .made
            .iter()
            .find(|m| m.id == id)
            .map(|m| m.label.clone())
            .unwrap()
    };
    assert_eq!(label_of(&device, base.view.0), "frame/material/white");
    assert_eq!(
        label_of(&device, normal.view.0),
        "frame/material/flat-normal"
    );

    // samplers: one a combination; the same bits answer the same sampler
    assert_eq!(
        label_of(&device, normal.sampler.0),
        "frame/material/nearest"
    );
    assert_eq!(
        label_of(&device, base.sampler.0),
        "frame/material/trilinear"
    );
    assert_ne!(base.sampler, metal.sampler); // clamped against repeated
    assert_eq!(metal.sampler, emissive.sampler);
    assert_ne!(normal.sampler, metal.sampler);
    assert_eq!(device.log().made_of(MadeKind::Sampler).count(), 3);

    // written: its own view, with the same sampler; a bind group of it holds that view
    cx.texture_write(&mut device, tex, 0, &level(2, 2));
    let bound = cx.material_binding(&mut device, 0, tex, column).unwrap();
    assert!(bound.textured);
    assert_eq!(bound.sampler, base.sampler);
    assert_ne!(bound.generation, base.generation);
    assert_eq!(
        device
            .texture(texture_of(&device, bound.view))
            .unwrap()
            .format,
        TextureFormat::Rgba8UnormSrgb
    );
    let _ = BindingResource::TextureView(bound.view);
}

#[test]
fn on_a_replaced_device_a_handle_stays_and_is_the_fallback_until_its_bytes_come_again() {
    let mut state = context();
    let cx = &mut state.context;
    let mut device = NullDevice::new();
    let tex = cx.texture_alloc(Some(&mut device), [4, 4, 1], texture_format::RGBA8, 1);
    cx.texture_write(&mut device, tex, 0, &level(4, 4));
    let before = cx.material_binding(&mut device, 0, tex, 0).unwrap();
    assert!(before.textured);

    let mut replaced = NullDevice::new();
    let after = cx.material_binding(&mut replaced, 0, tex, 0).unwrap();
    assert!(!after.textured);
    // nothing of the first device is given to the second
    assert_eq!(replaced.log().made_of(MadeKind::Texture).count(), 1); // the fallback
                                                                      // the host writes its bytes again: made on the new device, bound
    assert_eq!(
        cx.texture_write(&mut replaced, tex, 0, &level(4, 4)),
        Status::Ok
    );
    let again = cx.material_binding(&mut replaced, 0, tex, 0).unwrap();
    assert!(again.textured);
    assert!(replaced
        .texture(texture_of(&replaced, again.view))
        .is_some());
}

#[test]
fn without_a_device_a_handle_is_given_and_its_texture_made_on_its_first_write() {
    let mut state = context();
    let cx = &mut state.context;
    let tex = cx.texture_alloc(
        NO_DEVICE,
        [4, 4, 1],
        texture_format::RGBA8_SRGB,
        GENERATE_MIPS,
    );
    assert_ne!(tex, 0);
    let mut device = NullDevice::new();
    assert_eq!(device.log().made_of(MadeKind::Texture).count(), 0);
    assert_eq!(
        cx.texture_write(&mut device, tex, 0, &level(4, 4)),
        Status::Ok
    );
    let made: Vec<_> = device.log().made_of(MadeKind::Texture).collect();
    assert_eq!(made.len(), 1);
    assert_eq!(
        device
            .texture(render_device::TextureId(made[0].id))
            .unwrap()
            .mip_levels,
        3
    );
}

#[test]
fn the_staging_block_holds_what_a_level_needs() {
    let mut state = context();
    let cx = &mut state.context;
    let at = cx.texture_stage(64);
    assert!(!at.is_null());
    // SAFETY: the block is 64 bytes, valid until the next staging or write.
    let block = unsafe { core::slice::from_raw_parts_mut(at, 64) };
    block.fill(7);
    let mut device = NullDevice::new();
    let tex = cx.texture_alloc(Some(&mut device), [4, 4, 1], texture_format::RGBA8, 1);
    let bytes = block.to_vec();
    assert_eq!(cx.texture_write(&mut device, tex, 0, &bytes), Status::Ok);
}

/// The sampler texture `which` of a row whose `sampler` column gives that texture `bits` is bound with.
fn sampler_of(bits: u8, which: u32) -> SamplerMade {
    let mut state = context();
    let mut device = Watching::default();
    let column = u32::from(bits) << (which * MATERIAL_SAMPLER_BITS);
    let bound = state
        .context
        .material_binding(&mut device, which, 0, column)
        .unwrap();
    device
        .sampler_descs
        .iter()
        .find(|made| made.0 == bound.sampler)
        .expect("a sampler made")
        .1
}

const REPEAT: [AddressMode; 3] = [AddressMode::Repeat; 3];
const LINEAR: [FilterMode; 3] = [FilterMode::Linear; 3];
const NEAREST: [FilterMode; 3] = [FilterMode::Nearest; 3];
/// Every level the texture has (one, for an image whose mips are off: made with one level).
const EVERY_LEVEL: [f32; 2] = [0.0, 32.0];

// One test a row of `gpu/textures.rs`' sampler table: the sampler Babylon's WebGPU engine makes for the same import
// settings (`webgpuCacheSampler.js`' `_GetSamplerDescriptor`).

#[test]
fn linear_with_mips_is_babylons_trilinear_with_anisotropy_4() {
    let made = SamplerMade {
        address: REPEAT,
        filters: LINEAR,
        lod: EVERY_LEVEL,
        anisotropy: 4,
    };
    for which in 0..4 {
        assert_eq!(sampler_of(0, which), made, "texture {which}");
    }
}

#[test]
fn linear_without_mips_is_babylons_bilinear_with_anisotropy_4_on_the_one_level_the_texture_has() {
    // Babylon's BILINEAR with its default anisotropy turns its mip filter linear (161 to 171, 225 to 239); the texture
    // has one level (the host makes it with `mips` 1, as Babylon's `noMipmap`), so the clear bits read it as Babylon does
    assert_eq!(
        sampler_of(0, 0),
        SamplerMade {
            address: REPEAT,
            filters: LINEAR,
            lod: EVERY_LEVEL,
            anisotropy: 4
        }
    );
}

#[test]
fn point_with_mips_is_babylons_nearest_nearest_mipnearest_over_every_level() {
    // where revision 8 read level 0 alone: Babylon's point filter with mips steps between levels
    for which in 0..4 {
        assert_eq!(
            sampler_of(material_sampler::NEAREST, which),
            SamplerMade {
                address: REPEAT,
                filters: NEAREST,
                lod: EVERY_LEVEL,
                anisotropy: 1
            },
            "texture {which}"
        );
    }
}

#[test]
fn point_without_mips_is_babylons_nearest_on_the_one_level_the_texture_has() {
    // the same sampler: the texture made with one level has nothing past level 0, Babylon's NEAREST (lod 0 to 0)
    let made = sampler_of(material_sampler::NEAREST, 1);
    assert_eq!(made.filters, NEAREST);
    assert_eq!(made.anisotropy, 1);
}

#[test]
fn a_clamped_image_clamps_both_axes_to_the_edge() {
    let made = sampler_of(material_sampler::CLAMP_U | material_sampler::CLAMP_V, 2);
    assert_eq!(
        made.address,
        [
            AddressMode::ClampToEdge,
            AddressMode::ClampToEdge,
            AddressMode::Repeat
        ]
    );
    assert_eq!(made.filters, LINEAR);
}

#[test]
fn a_mirrored_image_is_repeated_mirrored_on_both_axes() {
    // Babylon's MIRROR_ADDRESSMODE, which revision 8 dropped (it read repeated)
    for which in 0..4 {
        let made = sampler_of(material_sampler::MIRROR, which);
        assert_eq!(
            made.address,
            [
                AddressMode::MirrorRepeat,
                AddressMode::MirrorRepeat,
                AddressMode::Repeat
            ],
            "texture {which}"
        );
        assert_eq!(made.filters, LINEAR);
        assert_eq!(made.anisotropy, 4);
    }
    // mirrored and point: both
    let made = sampler_of(material_sampler::MIRROR | material_sampler::NEAREST, 3);
    assert_eq!(made.address[0], AddressMode::MirrorRepeat);
    assert_eq!(made.filters, NEAREST);
}

#[test]
fn every_combination_of_the_four_bits_is_its_own_sampler_made_once() {
    let mut state = context();
    let mut device = Watching::default();
    let mut seen = Vec::new();
    for bits in 0u32..16 {
        let a = state
            .context
            .material_binding(&mut device, 0, 0, bits)
            .unwrap();
        let b = state
            .context
            .material_binding(&mut device, 3, 0, bits << (3 * MATERIAL_SAMPLER_BITS))
            .unwrap();
        assert_eq!(a.sampler, b.sampler, "bits {bits:04b}");
        seen.push(a.sampler);
    }
    seen.sort_by_key(|s| s.0);
    seen.dedup();
    assert_eq!(seen.len(), 16);
    assert_eq!(device.sampler_descs.len(), 16);
}
