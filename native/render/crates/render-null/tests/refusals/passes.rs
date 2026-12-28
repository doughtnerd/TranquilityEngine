//! A pass's attachments, its viewport and scissor, and what it does to one resource twice.

use render_device::{
    buffer_usage, shader_stage, texture_usage, BindingResource, ColorAttachment, ColorLoad,
    ComputeCommand, DepthAttachment, DepthLoad, Device, PassCommand, RenderPassDesc, TextureAspect,
    TextureDesc, TextureDimension, TextureFormat, TextureViewDesc, TextureViewDimension,
    TextureViewId,
};
use render_null::Rule;

use crate::{
    attach, pass, refused, sampled, set, set_compute, storage, texture_desc, whole, Stage,
    ALL_STAGES, DISPATCH, DRAW, FLOAT, SIDE,
};

fn depth_of(view: TextureViewId, load: DepthLoad) -> RenderPassDesc<'static> {
    RenderPassDesc {
        label: "pass",
        color: &[],
        depth: Some(DepthAttachment {
            view,
            load,
            store: true,
        }),
        timestamp: None,
    }
}

fn depth_desc() -> TextureDesc<'static> {
    TextureDesc {
        format: TextureFormat::Depth32Float,
        ..texture_desc()
    }
}

#[test]
fn a_pass_of_no_attachment_is_refused() {
    let mut stage = Stage::new();
    refused!(
        stage.device,
        Rule::NoAttachment,
        stage.pass(&pass(&[]), &[])
    );
}

#[test]
fn an_attachment_without_render_attachment_is_refused() {
    let mut stage = Stage::new();
    let usage = texture_usage::TEXTURE_BINDING;
    let color = stage.view(&TextureDesc {
        usage,
        ..texture_desc()
    });
    let depth = stage.view(&TextureDesc {
        usage,
        ..depth_desc()
    });
    refused!(
        stage.device,
        Rule::AttachmentUsage,
        stage.pass(&pass(&[attach(color)]), &[])
    );
    refused!(
        stage.device,
        Rule::AttachmentUsage,
        stage.pass(&depth_of(depth, DepthLoad::Clear(1.0)), &[])
    );
}

#[test]
fn an_attachment_of_several_levels_or_layers_of_a_volume_or_of_one_aspect_is_refused() {
    let mut stage = Stage::new();
    let chain = TextureDesc {
        depth_or_layers: 2,
        mip_levels: 2,
        ..texture_desc()
    };
    let one = TextureViewDesc::layer_mip("view", 0, 0);
    let volume = TextureDesc {
        dimension: TextureDimension::D3,
        depth_or_layers: 4,
        ..texture_desc()
    };
    let both = TextureDesc {
        format: TextureFormat::Depth24PlusStencil8,
        ..texture_desc()
    };
    for (texture, view) in [
        (
            chain,
            TextureViewDesc {
                mip_count: 2,
                ..one
            },
        ),
        (
            chain,
            TextureViewDesc {
                mip_count: 1,
                ..TextureViewDesc::layers("view", 0, 2)
            },
        ),
        (
            volume,
            TextureViewDesc {
                dimension: TextureViewDimension::D3,
                ..one
            },
        ),
        (
            both,
            TextureViewDesc {
                aspect: TextureAspect::DepthOnly,
                ..one
            },
        ),
    ] {
        let texture = stage.device.texture_create(&texture).unwrap();
        let view = stage.device.texture_view_create(texture, &view).unwrap();
        refused!(
            stage.device,
            Rule::AttachmentView,
            stage.pass(&pass(&[attach(view)]), &[])
        );
    }
}

#[test]
fn a_depth_format_as_a_colour_and_a_colour_as_a_depth_are_refused() {
    let mut stage = Stage::new();
    let depth = stage.view(&depth_desc());
    refused!(
        stage.device,
        Rule::AttachmentFormat,
        stage.pass(&pass(&[attach(depth)]), &[])
    );
    let target = stage.target;
    refused!(
        stage.device,
        Rule::AttachmentFormat,
        stage.pass(&depth_of(target, DepthLoad::Load), &[])
    );
}

#[test]
fn attachments_of_two_sizes_are_refused() {
    let mut stage = Stage::new();
    let half = TextureDesc {
        width: SIDE / 2,
        ..texture_desc()
    };
    let (color, target) = (stage.view(&half), stage.target);
    refused!(
        stage.device,
        Rule::AttachmentSize,
        stage.pass(&pass(&[attach(target), attach(color)]), &[])
    );
    let depth = stage.view(&TextureDesc {
        format: TextureFormat::Depth32Float,
        ..half
    });
    let desc = RenderPassDesc {
        color: &[attach(target)],
        ..depth_of(depth, DepthLoad::Load)
    };
    refused!(stage.device, Rule::AttachmentSize, stage.pass(&desc, &[]));
}

#[test]
fn a_level_as_large_as_the_other_attachments_goes_with_them() {
    let mut stage = Stage::new();
    let twice = stage
        .device
        .texture_create(&TextureDesc {
            width: SIDE * 2,
            height: SIDE * 2,
            mip_levels: 2,
            ..texture_desc()
        })
        .unwrap();
    let level = stage
        .device
        .texture_view_create(twice, &TextureViewDesc::layer_mip("level", 0, 1))
        .unwrap();
    let target = stage.target;
    stage
        .pass(&pass(&[attach(target), attach(level)]), &[])
        .unwrap();
}

#[test]
fn attachments_of_two_sample_counts_are_refused() {
    let mut stage = Stage::new();
    let four = stage.view(&TextureDesc {
        samples: 4,
        ..texture_desc()
    });
    let target = stage.target;
    refused!(
        stage.device,
        Rule::AttachmentSamples,
        stage.pass(&pass(&[attach(target), attach(four)]), &[])
    );
}

#[test]
fn one_layer_attached_twice_is_refused_and_two_layers_of_a_texture_are_not() {
    let mut stage = Stage::new();
    let array = stage
        .device
        .texture_create(&TextureDesc {
            depth_or_layers: 2,
            ..texture_desc()
        })
        .unwrap();
    let mut layer = |layer| {
        let desc = TextureViewDesc::layer("layer", layer);
        attach(stage.device.texture_view_create(array, &desc).unwrap())
    };
    let (first, again, second) = (layer(0), layer(0), layer(1));
    refused!(
        stage.device,
        Rule::AttachmentTwice,
        stage.pass(&pass(&[first, again]), &[])
    );
    stage.pass(&pass(&[first, second]), &[]).unwrap();
}

#[test]
fn a_colour_cleared_to_no_number_is_refused() {
    let mut stage = Stage::new();
    let target = stage.target;
    let clear = |to| ColorAttachment {
        load: ColorLoad::Clear([0.0, to, 0.0, 1.0]),
        ..attach(target)
    };
    for to in [f64::NAN, f64::INFINITY] {
        refused!(
            stage.device,
            Rule::ClearColor,
            stage.pass(&pass(&[clear(to)]), &[])
        );
    }
    // one past what the format holds is a clear
    stage.pass(&pass(&[clear(-2.5)]), &[]).unwrap();
}

#[test]
fn a_depth_cleared_to_no_depth_is_refused() {
    let mut stage = Stage::new();
    let depth = stage.view(&depth_desc());
    for to in [-0.5, 1.5, f32::NAN] {
        refused!(
            stage.device,
            Rule::ClearDepth,
            stage.pass(&depth_of(depth, DepthLoad::Clear(to)), &[])
        );
    }
}

#[test]
fn a_pass_past_eight_colours_or_32_bytes_a_sample_is_refused() {
    let mut stage = Stage::new();
    let nine: Vec<_> = (0..9)
        .map(|_| {
            attach(stage.view(&TextureDesc {
                format: TextureFormat::R8Unorm,
                ..texture_desc()
            }))
        })
        .collect();
    refused!(
        stage.device,
        Rule::ColorTargets,
        stage.pass(&pass(&nine), &[])
    );
    stage.pass(&pass(&nine[..8]), &[]).unwrap();
    // 8 bytes each, `Rgba8Unorm` as `Rgba16Float`: four are 32
    let mut wide: Vec<_> = (0..4)
        .map(|_| attach(stage.view(&texture_desc())))
        .collect();
    stage.pass(&pass(&wide), &[]).unwrap();
    wide.push(nine[0]);
    refused!(
        stage.device,
        Rule::ColorTargetBytes,
        stage.pass(&pass(&wide), &[])
    );
}

#[test]
fn a_resolve_that_webgpu_would_not_take_is_refused() {
    let mut stage = Stage::new();
    // the attachment is not multisampled
    let (from, into) = (stage.target, stage.view(&texture_desc()));
    let encoder = stage.device.encoder_begin("encoder").unwrap();
    refused!(
        stage.device,
        Rule::ResolveTarget,
        stage
            .device
            .render_pass_resolved(encoder, &pass(&[attach(from)]), &[into], &[], &[])
    );
}

fn viewport(x: f32, width: f32, min_depth: f32, max_depth: f32) -> PassCommand {
    PassCommand::SetViewport {
        x,
        y: 0.0,
        width,
        height: 1.0,
        min_depth,
        max_depth,
    }
}

#[test]
fn a_viewport_too_large_too_far_or_of_no_depth_range_is_refused() {
    let mut stage = Stage::new();
    for bad in [
        viewport(0.0, 8193.0, 0.0, 1.0),
        viewport(0.0, -1.0, 0.0, 1.0),
        viewport(-16_385.0, 64.0, 0.0, 1.0),
        viewport(16_380.0, 64.0, 0.0, 1.0),
        viewport(0.0, 64.0, -0.1, 1.0),
        viewport(0.0, 64.0, 0.0, 1.1),
        viewport(0.0, 64.0, 0.6, 0.5),
        viewport(f32::NAN, 64.0, 0.0, 1.0),
    ] {
        refused!(stage.device, Rule::Viewport, stage.draw(&[bad]));
    }
    // one that hangs over the target's edges is one
    stage.draw(&[viewport(-32.0, 256.0, 0.0, 1.0)]).unwrap();
}

#[test]
fn a_scissor_past_the_attachments_is_refused() {
    let mut stage = Stage::new();
    let scissor = |x, width| PassCommand::SetScissor {
        x,
        y: 0,
        width,
        height: SIDE,
    };
    for (x, width) in [(0, SIDE + 1), (1, SIDE), (u32::MAX, 2)] {
        refused!(
            stage.device,
            Rule::Scissor,
            stage.draw(&[scissor(x, width)])
        );
    }
    stage.draw(&[scissor(SIDE, 0)]).unwrap();
}

#[test]
fn a_texture_attached_and_bound_in_one_pass_is_refused_even_where_nothing_is_drawn() {
    let mut stage = Stage::new();
    let layout = stage.layout(ALL_STAGES, &[sampled(FLOAT)]);
    let target = BindingResource::TextureView(stage.target);
    let group = stage.group(layout, &[target]);
    refused!(
        stage.device,
        Rule::AttachmentSampled,
        stage.draw(&[set(0, group)])
    );
}

#[test]
fn a_level_drawn_from_the_level_above_it_is_taken() {
    let mut stage = Stage::new();
    let chain = stage
        .device
        .texture_create(&TextureDesc {
            mip_levels: 2,
            ..texture_desc()
        })
        .unwrap();
    let mut level = |mip| {
        let desc = TextureViewDesc::layer_mip("level", 0, mip);
        stage.device.texture_view_create(chain, &desc).unwrap()
    };
    let (above, below) = (level(0), level(1));
    let layout = stage.layout(ALL_STAGES, &[sampled(FLOAT)]);
    let group = stage.group(layout, &[BindingResource::TextureView(above)]);
    stage
        .pass(&pass(&[attach(below)]), &[set(0, group)])
        .unwrap();
}

const COMPUTE: u32 = shader_stage::COMPUTE;

#[test]
fn a_buffer_written_and_read_in_one_dispatch_is_refused() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(1024, buffer_usage::STORAGE);
    let layout = stage.layout(COMPUTE, &[storage(false), storage(true)]);
    let part = |offset| BindingResource::Buffer {
        buffer,
        offset,
        size: 256,
    };
    // apart in the buffer too: a buffer is one resource
    let group = stage.group(layout, &[part(0), part(512)]);
    let pipeline = stage.compute_pipeline(&[layout]);
    let commands = [
        ComputeCommand::SetPipeline(pipeline),
        set_compute(0, group),
        DISPATCH,
    ];
    refused!(stage.device, Rule::StorageAndRead, stage.compute(&commands));
    // set and not dispatched with, it is no use of it
    stage.compute(&commands[..2]).unwrap();
}

#[test]
fn a_buffer_written_through_two_bindings_of_the_same_bytes_is_refused() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(1024, buffer_usage::STORAGE);
    let layout = stage.layout(COMPUTE, &[storage(false), storage(false)]);
    let part = |offset| BindingResource::Buffer {
        buffer,
        offset,
        size: 512,
    };
    let pipeline = stage.compute_pipeline(&[layout]);
    let mut dispatch = |second| {
        let group = stage.group(layout, &[part(0), part(second)]);
        [
            ComputeCommand::SetPipeline(pipeline),
            set_compute(0, group),
            DISPATCH,
        ]
    };
    let (overlap, apart) = (dispatch(256), dispatch(512));
    refused!(stage.device, Rule::StorageAliased, stage.compute(&overlap));
    stage.compute(&apart).unwrap();
}

#[test]
fn a_buffer_a_pass_binds_to_write_and_also_reads_is_refused() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(256, buffer_usage::STORAGE | buffer_usage::VERTEX);
    let layout = stage.layout(shader_stage::FRAGMENT, &[storage(false)]);
    let group = stage.group(layout, &[whole(buffer)]);
    let pipeline = stage.pipeline(&[layout], &[]);
    let vertices = PassCommand::SetVertexBuffer {
        slot: 0,
        buffer,
        offset: 0,
        size: 0,
    };
    let draw = [PassCommand::SetPipeline(pipeline), set(0, group), DRAW];
    stage.draw(&draw).unwrap();
    refused!(
        stage.device,
        Rule::StorageAndRead,
        stage.draw(&[draw[0], draw[1], draw[2], vertices])
    );
}
