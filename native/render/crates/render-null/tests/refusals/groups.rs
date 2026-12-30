//! Bind-group layouts, bind groups against them, and what a pass sets.

use render_device::groups::GroupRule;
use render_device::{
    buffer_usage, shader_stage, texture_usage, AddressMode, BindGroupDesc, BindGroupEntry,
    BindGroupLayoutDesc, BindGroupLayoutEntry, BindingResource, BindingType, Caps, CompareFunction,
    ComputeCommand, Device, DeviceError, FilterMode, PassCommand, SamplerBinding, SamplerDesc,
    TextureDesc, TextureFormat, TextureSampleType, TextureViewDesc, TextureViewDimension,
};
use render_null::{limits, NullDevice, Rule, DEFAULT_CAPS};

use crate::{
    refused, sampled, set, set_compute, storage, texture_desc, uniform, whole, Stage, ALL_STAGES,
    DISPATCH, DRAW, FLOAT, SAMPLER,
};

const COMPUTE: u32 = shader_stage::COMPUTE;
const UNIFORM: u32 = buffer_usage::UNIFORM;
const STORAGE: u32 = buffer_usage::STORAGE;

fn entry(binding: u32) -> BindGroupLayoutEntry {
    BindGroupLayoutEntry {
        binding,
        visibility: COMPUTE,
        ty: uniform(false, 0),
    }
}

#[test]
fn a_layout_that_names_a_binding_twice_or_past_the_last_is_refused() {
    let mut stage = Stage::new();
    for entries in [[entry(1), entry(1)], [entry(0), entry(1000)]] {
        refused!(
            stage.device,
            Rule::LayoutBinding,
            stage.device.bind_group_layout_create(&BindGroupLayoutDesc {
                label: "layout",
                entries: &entries,
            })
        );
    }
}

#[test]
fn read_write_storage_seen_from_the_vertex_stage_is_refused() {
    let mut stage = Stage::new();
    refused!(
        stage.device,
        Rule::StorageVisibility,
        stage.layout_try(shader_stage::VERTEX, &[storage(false)])
    );
    stage.layout(shader_stage::VERTEX, &[storage(true)]);
}

#[test]
fn a_multisampled_binding_of_a_filterable_float_or_of_an_array_is_refused() {
    let mut stage = Stage::new();
    let multisampled = |sample, dimension| BindingType::Texture {
        sample,
        dimension,
        multisampled: true,
    };
    let plain = TextureSampleType::Float { filterable: false };
    for ty in [
        multisampled(FLOAT, TextureViewDimension::D2),
        multisampled(plain, TextureViewDimension::D2Array),
    ] {
        refused!(
            stage.device,
            Rule::MultisampledBinding,
            stage.layout_try(COMPUTE, &[ty])
        );
    }
    stage.layout(COMPUTE, &[multisampled(plain, TextureViewDimension::D2)]);
}

#[test]
fn a_group_of_fewer_more_or_other_bindings_than_its_layout_is_refused() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(256, UNIFORM);
    let layout = stage.layout(COMPUTE, &[uniform(false, 0), uniform(false, 0)]);
    for bindings in [&[0][..], &[0, 1, 2], &[0, 2], &[1, 1]] {
        let entries: Vec<_> = bindings
            .iter()
            .map(|&binding| BindGroupEntry {
                binding,
                resource: whole(buffer),
            })
            .collect();
        refused!(
            stage.device,
            Rule::GroupEntries,
            stage.device.bind_group_create(&BindGroupDesc {
                label: "group",
                layout,
                entries: &entries,
            })
        );
    }
}

#[test]
fn the_rules_every_device_holds_a_group_to_are_said_in_the_same_words_here() {
    for rule in [
        GroupRule::Entries,
        GroupRule::ResourceKind,
        GroupRule::BufferUsage,
        GroupRule::BufferRange,
        GroupRule::BufferAlignment,
        GroupRule::BufferMinSize,
        GroupRule::UniformSize,
        GroupRule::StorageSize,
        GroupRule::TextureUsage,
        GroupRule::ViewDimension,
        GroupRule::Aspect,
        GroupRule::SampleType,
        GroupRule::Samples,
        GroupRule::StorageTextureUsage,
        GroupRule::StorageTextureFormat,
        GroupRule::StorageTextureLevels,
        GroupRule::Sampler,
    ] {
        assert_eq!(Rule::from(rule).says(), rule.says(), "{rule:?}");
        assert_eq!(Rule::from(rule).error(), DeviceError::BadDescriptor);
    }
}

#[test]
fn a_group_s_entries_may_come_in_any_order() {
    let mut stage = Stage::new();
    let (block, list) = (stage.buffer(256, UNIFORM), stage.buffer(256, STORAGE));
    let layout = stage.layout(COMPUTE, &[uniform(false, 0), storage(true)]);
    let entries = [(1, whole(list)), (0, whole(block))]
        .map(|(binding, resource)| BindGroupEntry { binding, resource });
    let group = stage
        .device
        .bind_group_create(&BindGroupDesc {
            label: "group",
            layout,
            entries: &entries,
        })
        .unwrap();
    // read back as it was asked for
    assert_eq!(stage.device.bind_group(group).unwrap()[0].binding, 1);
}

#[test]
fn a_resource_of_another_kind_than_its_binding_is_refused() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(256, UNIFORM);
    let target = BindingResource::TextureView(stage.target);
    for (ty, resource) in [
        (sampled(FLOAT), whole(buffer)),
        (uniform(false, 0), target),
        (SAMPLER, target),
    ] {
        let layout = stage.layout(COMPUTE, &[ty]);
        refused!(
            stage.device,
            Rule::GroupResourceKind,
            stage.group_try(layout, &[resource])
        );
    }
}

#[test]
fn a_bound_buffer_without_its_binding_s_usage_is_refused() {
    let mut stage = Stage::new();
    for (ty, usage) in [
        (uniform(false, 0), STORAGE),
        (storage(true), UNIFORM),
        (storage(false), UNIFORM),
    ] {
        let buffer = stage.buffer(256, usage);
        let layout = stage.layout(COMPUTE, &[ty]);
        refused!(
            stage.device,
            Rule::GroupBufferUsage,
            stage.group_try(layout, &[whole(buffer)])
        );
    }
}

fn part(resource: BindingResource, offset: u64, size: u64) -> BindingResource {
    match resource {
        BindingResource::Buffer { buffer, .. } => BindingResource::Buffer {
            buffer,
            offset,
            size,
        },
        other => other,
    }
}

#[test]
fn a_binding_at_an_offset_no_multiple_of_256_is_refused() {
    let mut stage = Stage::new();
    let buffer = whole(stage.buffer(1024, UNIFORM));
    let layout = stage.layout(COMPUTE, &[uniform(false, 0)]);
    refused!(
        stage.device,
        Rule::GroupBufferAlignment,
        stage.group_try(layout, &[part(buffer, 128, 64)])
    );
    stage.group(layout, &[part(buffer, 256, 64)]);
}

#[test]
fn a_binding_past_its_buffer_or_of_no_bytes_is_refused() {
    let mut stage = Stage::new();
    let buffer = whole(stage.buffer(1024, UNIFORM));
    let layout = stage.layout(COMPUTE, &[uniform(false, 0)]);
    for (offset, size) in [(0, 1028), (768, 260), (1024, 0), (1280, 0)] {
        refused!(
            stage.device,
            Rule::GroupBufferRange,
            stage.group_try(layout, &[part(buffer, offset, size)])
        );
    }
}

#[test]
fn a_binding_smaller_than_its_layout_s_least_is_refused() {
    let mut stage = Stage::new();
    let buffer = whole(stage.buffer(512, UNIFORM));
    let layout = stage.layout(COMPUTE, &[uniform(false, 272)]);
    refused!(
        stage.device,
        Rule::GroupBufferMinSize,
        stage.group_try(layout, &[part(buffer, 256, 0)])
    );
    stage.group(layout, &[part(buffer, 0, 272)]);
}

#[test]
fn a_uniform_binding_past_64_kib_is_refused() {
    let mut stage = Stage::new();
    let buffer = whole(stage.buffer(limits::MAX_UNIFORM_BUFFER_BINDING_SIZE + 16, UNIFORM));
    let layout = stage.layout(COMPUTE, &[uniform(false, 0)]);
    refused!(
        stage.device,
        Rule::GroupUniformSize,
        stage.group_try(layout, &[buffer])
    );
    stage.group(layout, &[part(buffer, 0, 65_536)]);
}

#[test]
fn a_storage_binding_past_128_mib_or_of_no_whole_words_is_refused() {
    let mut stage = Stage::new();
    let layout = stage.layout(COMPUTE, &[storage(true)]);
    let large = whole(stage.buffer(limits::MAX_STORAGE_BUFFER_BINDING_SIZE + 4, STORAGE));
    let odd = part(whole(stage.buffer(256, STORAGE)), 0, 6);
    for resource in [large, odd] {
        refused!(
            stage.device,
            Rule::GroupStorageSize,
            stage.group_try(layout, &[resource])
        );
    }
}

#[test]
fn a_bound_texture_without_texture_binding_is_refused() {
    let mut stage = Stage::new();
    let view = stage.view(&TextureDesc {
        usage: texture_usage::RENDER_ATTACHMENT,
        ..texture_desc()
    });
    let layout = stage.layout(COMPUTE, &[sampled(FLOAT)]);
    refused!(
        stage.device,
        Rule::GroupTextureUsage,
        stage.group_try(layout, &[BindingResource::TextureView(view)])
    );
}

#[test]
fn a_view_of_another_dimension_than_its_binding_is_refused() {
    let mut stage = Stage::new();
    let array = stage
        .device
        .texture_view_create(stage.texture, &TextureViewDesc::layers("array", 0, 1))
        .unwrap();
    let layout = stage.layout(COMPUTE, &[sampled(FLOAT)]);
    refused!(
        stage.device,
        Rule::GroupViewDimension,
        stage.group_try(layout, &[BindingResource::TextureView(array)])
    );
    // and the other way (CM3's seam S0i): a plain view where the layout states a 2D array, which the array view
    // of the same texture is bound at
    let arrays = stage.layout(
        COMPUTE,
        &[BindingType::Texture {
            sample: FLOAT,
            dimension: TextureViewDimension::D2Array,
            multisampled: false,
        }],
    );
    let plain = stage
        .device
        .texture_view_create(stage.texture, &TextureViewDesc::layer("plain", 0))
        .unwrap();
    refused!(
        stage.device,
        Rule::GroupViewDimension,
        stage.group_try(arrays, &[BindingResource::TextureView(plain)])
    );
    stage
        .group_try(arrays, &[BindingResource::TextureView(array)])
        .unwrap();
}

#[test]
fn a_depth_texture_where_a_filterable_float_is_asked_for_is_refused() {
    let mut stage = Stage::new();
    let depth = stage.view(&TextureDesc {
        format: TextureFormat::Depth32Float,
        ..texture_desc()
    });
    let depth = BindingResource::TextureView(depth);
    let colour = BindingResource::TextureView(stage.target);
    for (sample, view) in [
        (FLOAT, depth),
        (TextureSampleType::Depth, colour),
        (TextureSampleType::Uint, colour),
    ] {
        let layout = stage.layout(COMPUTE, &[sampled(sample)]);
        refused!(
            stage.device,
            Rule::GroupSampleType,
            stage.group_try(layout, &[view])
        );
    }
    let plain = TextureSampleType::Float { filterable: false };
    for sample in [TextureSampleType::Depth, plain] {
        let layout = stage.layout(COMPUTE, &[sampled(sample)]);
        stage.group(layout, &[depth]);
    }
}

#[test]
fn a_filterable_r32float_is_refused_on_a_device_that_can_not_filter_it() {
    for float32_filterable in [false, true] {
        let mut stage = Stage::new();
        stage.device = NullDevice::with_caps(Caps {
            float32_filterable,
            ..DEFAULT_CAPS
        });
        let view = stage.view(&TextureDesc {
            format: TextureFormat::R32Float,
            ..texture_desc()
        });
        let layout = stage.layout(COMPUTE, &[sampled(FLOAT)]);
        let view = [BindingResource::TextureView(view)];
        if float32_filterable {
            stage.group(layout, &view);
        } else {
            refused!(
                stage.device,
                Rule::GroupSampleType,
                stage.group_try(layout, &view)
            );
        }
    }
}

#[test]
fn a_multisampled_texture_where_a_plain_one_is_asked_for_is_refused() {
    let mut stage = Stage::new();
    let view = stage.view(&TextureDesc {
        samples: 4,
        ..texture_desc()
    });
    let layout = stage.layout(COMPUTE, &[sampled(FLOAT)]);
    refused!(
        stage.device,
        Rule::GroupSamples,
        stage.group_try(layout, &[BindingResource::TextureView(view)])
    );
}

#[test]
fn a_sampler_of_another_kind_than_its_binding_is_refused() {
    let mut stage = Stage::new();
    let mut sampler = |filter, compare| {
        let desc = SamplerDesc {
            label: "sampler",
            address: [AddressMode::ClampToEdge; 3],
            mag: filter,
            min: filter,
            mip: FilterMode::Nearest,
            compare,
            lod_min: 0.0,
            lod_max: 32.0,
            anisotropy: 1,
        };
        BindingResource::Sampler(stage.device.sampler_create(&desc).unwrap())
    };
    let linear = sampler(FilterMode::Linear, None);
    let nearest = sampler(FilterMode::Nearest, None);
    let shadow = sampler(FilterMode::Linear, Some(CompareFunction::Less));
    let binding = BindingType::Sampler;
    for (kind, bad, good) in [
        (SamplerBinding::Filtering, shadow, linear),
        (SamplerBinding::NonFiltering, linear, nearest),
        (SamplerBinding::NonFiltering, shadow, nearest),
        (SamplerBinding::Comparison, linear, shadow),
    ] {
        let layout = stage.layout(COMPUTE, &[binding(kind)]);
        refused!(
            stage.device,
            Rule::GroupSampler,
            stage.group_try(layout, &[bad])
        );
        stage.group(layout, &[good]);
    }
}

#[test]
fn a_group_over_a_destroyed_buffer_can_not_be_set() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(256, UNIFORM);
    let layout = stage.layout(ALL_STAGES, &[uniform(false, 0)]);
    let group = stage.group(layout, &[whole(buffer)]);
    stage.draw(&[set(0, group)]).unwrap();
    stage.device.buffer_destroy(buffer);
    refused!(
        stage.device,
        Rule::DeadBindGroup,
        stage.draw(&[set(0, group)])
    );
    refused!(
        stage.device,
        Rule::DeadBindGroup,
        stage.compute(&[set_compute(0, group)])
    );
}

#[test]
fn a_group_past_the_last_index_is_refused() {
    let mut stage = Stage::new();
    let layout = stage.layout(ALL_STAGES, &[]);
    let group = stage.group(layout, &[]);
    refused!(stage.device, Rule::GroupSlot, stage.draw(&[set(4, group)]));
}

#[test]
fn a_draw_or_a_dispatch_without_one_of_its_pipeline_s_groups_is_refused() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(256, UNIFORM);
    let empty = stage.layout(ALL_STAGES, &[]);
    let block = stage.layout(ALL_STAGES, &[uniform(false, 0)]);
    let group = stage.group(block, &[whole(buffer)]);
    let pipeline = stage.pipeline(&[empty, block], &[]);
    refused!(
        stage.device,
        Rule::GroupMissing,
        stage.draw(&[PassCommand::SetPipeline(pipeline), set(0, group), DRAW])
    );
    // a layout of no bindings asks for no group
    stage
        .draw(&[PassCommand::SetPipeline(pipeline), set(1, group), DRAW])
        .unwrap();
    let compute = stage.compute_pipeline(&[block]);
    refused!(
        stage.device,
        Rule::GroupMissing,
        stage.compute(&[ComputeCommand::SetPipeline(compute), DISPATCH])
    );
}

#[test]
fn a_draw_with_a_group_of_another_layout_is_refused_and_of_an_equal_one_is_not() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(256, UNIFORM);
    let asked = stage.layout(ALL_STAGES, &[uniform(false, 16)]);
    let equal = stage.layout(ALL_STAGES, &[uniform(false, 16)]);
    let smaller = stage.layout(ALL_STAGES, &[uniform(false, 0)]);
    let unseen = stage.layout(COMPUTE, &[uniform(false, 16)]);
    let pipeline = stage.pipeline(&[asked], &[]);
    for other in [smaller, unseen] {
        let group = stage.group(other, &[whole(buffer)]);
        refused!(
            stage.device,
            Rule::GroupLayout,
            stage.draw(&[PassCommand::SetPipeline(pipeline), set(0, group), DRAW])
        );
    }
    let group = stage.group(equal, &[whole(buffer)]);
    stage
        .draw(&[PassCommand::SetPipeline(pipeline), set(0, group), DRAW])
        .unwrap();
}

#[test]
fn a_group_changed_after_a_draw_is_checked_again() {
    let mut stage = Stage::new();
    let buffer = stage.buffer(256, UNIFORM);
    let asked = stage.layout(ALL_STAGES, &[uniform(false, 16)]);
    let other = stage.layout(ALL_STAGES, &[uniform(false, 0)]);
    let pipeline = stage.pipeline(&[asked], &[]);
    let (good, bad) = (
        stage.group(asked, &[whole(buffer)]),
        stage.group(other, &[whole(buffer)]),
    );
    refused!(
        stage.device,
        Rule::GroupLayout,
        stage.draw(&[
            PassCommand::SetPipeline(pipeline),
            set(0, good),
            DRAW,
            set(0, bad),
            DRAW,
        ])
    );
}

#[test]
fn a_submit_after_a_bound_buffer_or_texture_was_destroyed_is_refused() {
    for texture in [false, true] {
        let mut stage = Stage::new();
        let buffer = stage.buffer(256, UNIFORM);
        let held = stage.device.texture_create(&texture_desc()).unwrap();
        let view = stage
            .device
            .texture_view_create(held, &TextureViewDesc::layer("held", 0))
            .unwrap();
        let layout = stage.layout(ALL_STAGES, &[uniform(false, 0), sampled(FLOAT)]);
        let bound = [whole(buffer), BindingResource::TextureView(view)];
        let group = stage.group(layout, &bound);
        let color = [crate::attach(stage.target)];
        let [late, other] = [(); 2].map(|()| stage.device.encoder_begin("encoder").unwrap());
        for encoder in [late, other] {
            let commands: &[_] = if encoder == late {
                &[set(0, group)]
            } else {
                &[]
            };
            stage
                .device
                .render_pass(encoder, &crate::pass(&color), commands, &[])
                .unwrap();
        }
        // the group's own id may go: its commands hold it
        stage.device.bind_group_destroy(group);
        if texture {
            stage.device.texture_destroy(held);
        } else {
            stage.device.buffer_destroy(buffer);
        }
        refused!(
            stage.device,
            Rule::SubmitDestroyed,
            stage.device.submit(late)
        );
        assert!(!stage.device.log().passes[0].submitted);
        // the encoder is spent, and another that never bound it runs
        refused!(stage.device, Rule::ClosedEncoder, stage.device.submit(late));
        stage.device.submit(other).unwrap();
    }
}

#[test]
fn a_group_over_a_sampler_that_is_gone_is_refused() {
    let mut stage = Stage::new();
    let desc = SamplerDesc {
        label: "sampler",
        address: [AddressMode::Repeat; 3],
        mag: FilterMode::Linear,
        min: FilterMode::Linear,
        mip: FilterMode::Linear,
        compare: None,
        lod_min: 0.0,
        lod_max: 32.0,
        anisotropy: 1,
    };
    let sampler = stage.device.sampler_create(&desc).unwrap();
    let layout = stage.layout(COMPUTE, &[SAMPLER]);
    stage.group(layout, &[BindingResource::Sampler(sampler)]);
    stage.device.sampler_destroy(sampler);
    refused!(
        stage.device,
        Rule::DeadHandle,
        stage.group_try(layout, &[BindingResource::Sampler(sampler)])
    );
}
