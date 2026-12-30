//! What lighting's resources are held to (CM4, task S1): storage textures, volumes, cube arrays, the compressed and the
//! integer formats, and copies of a region.

use render_device::layouts::LayoutRule;
use render_device::textures::{RegionRule, TextureRule, ViewRule};
use render_device::{
    shader_stage, texture_usage, AstcBlock, BindingResource, BindingType, Blend, BlendFactor,
    BufferDesc, Caps, ColorTarget, ComputeCommand, ComputePipelineDesc, Device, DeviceError,
    PassCommand, ShaderDesc, TextureDesc, TextureDimension, TextureFormat, TextureId,
    TextureRegion, TextureRegionCopy, TextureSampleType, TextureViewDesc, TextureViewDimension,
    TextureWrite,
};
use render_null::{NullDevice, RegionCopyRecord, Rule, DEFAULT_CAPS};

use crate::pipelines::asked;
use crate::{
    attach, pass, refused, sampled, set, set_compute, texture_desc, Stage, COLOR, DISPATCH, DRAW,
    FLOAT, SIDE,
};

const COMPUTE: u32 = shader_stage::COMPUTE;
const FRAGMENT: u32 = shader_stage::FRAGMENT;
const STORED: u32 = texture_usage::STORAGE_BINDING | texture_usage::TEXTURE_BINDING;
const COPIED: u32 = texture_usage::COPY_SRC | texture_usage::COPY_DST;

const fn written(format: TextureFormat, dimension: TextureViewDimension) -> BindingType {
    BindingType::StorageTexture { format, dimension }
}

/// The light a kernel writes, a level at a time.
const LIGHT: BindingType = written(TextureFormat::Rgba16Float, TextureViewDimension::D2Array);

fn light() -> TextureDesc<'static> {
    TextureDesc {
        depth_or_layers: 2,
        mip_levels: 2,
        format: TextureFormat::Rgba16Float,
        usage: STORED,
        ..texture_desc()
    }
}

impl Stage {
    fn made(&mut self, desc: &TextureDesc<'_>) -> TextureId {
        self.device.texture_create(desc).unwrap()
    }

    fn seen(&mut self, texture: TextureId, desc: &TextureViewDesc<'_>) -> BindingResource {
        BindingResource::TextureView(self.device.texture_view_create(texture, desc).unwrap())
    }
}

#[test]
fn the_rules_every_device_shares_are_said_in_the_same_words_here() {
    use {LayoutRule as L, RegionRule as R, TextureRule as T, ViewRule as V};
    let layouts = [
        L::StorageVisibility,
        L::StorageTextureDimension,
        L::StorageTextureFormat,
        L::StageTextures,
        L::StageStorageTextures,
    ];
    let textures = [
        T::Format,
        T::Size,
        T::Blocks,
        T::Levels,
        T::Usage,
        T::Depth3d,
        T::Samples,
    ];
    let views = [V::Range, V::Shape, V::Aspect];
    let regions = [
        R::Format,
        R::Samples,
        R::Usage,
        R::Range,
        R::Blocks,
        R::Overlap,
    ];
    let mut both: Vec<(Rule, &str)> = Vec::new();
    both.extend(layouts.map(|rule| (rule.into(), rule.says())));
    both.extend(textures.map(|rule| (rule.into(), rule.says())));
    both.extend(views.map(|rule| (rule.into(), rule.says())));
    both.extend(regions.map(|rule| (rule.into(), rule.says())));
    for (rule, says) in both {
        assert_eq!(rule.says(), says, "{rule:?}");
        assert_eq!(rule.error(), DeviceError::BadDescriptor);
    }
}

// ---- layouts

#[test]
fn a_storage_texture_seen_from_the_vertex_stage_is_refused() {
    let mut stage = Stage::new();
    refused!(
        stage.device,
        Rule::StorageVisibility,
        stage.layout_try(shader_stage::VERTEX | COMPUTE, &[LIGHT])
    );
    stage.layout(FRAGMENT | COMPUTE, &[LIGHT]);
}

#[test]
fn a_storage_texture_of_a_cube_or_of_a_format_no_shader_writes_is_refused() {
    let mut stage = Stage::new();
    use TextureViewDimension::{Cube, CubeArray, D3};
    for dimension in [Cube, CubeArray] {
        refused!(
            stage.device,
            Rule::StorageTextureDimension,
            stage.layout_try(COMPUTE, &[written(TextureFormat::Rgba16Float, dimension)])
        );
    }
    for format in [TextureFormat::Rg11b10Ufloat, TextureFormat::Rg16Float] {
        refused!(
            stage.device,
            Rule::StorageTextureFormat,
            stage.layout_try(COMPUTE, &[written(format, D3)])
        );
    }
    stage.layout(COMPUTE, &[written(TextureFormat::Rgba32Uint, D3)]);
}

#[test]
fn a_stage_of_more_storage_textures_than_the_device_has_is_refused() {
    crate::pipelines::at_most(LIGHT, 4, Rule::StageStorageTextures);
    // a compute pipeline's layouts are counted together too
    let mut stage = Stage::new();
    let layouts = [
        stage.layout(COMPUTE, &[LIGHT; 4]),
        stage.layout(COMPUTE, &[LIGHT]),
    ];
    let pipeline = stage.compute_pipeline(&layouts);
    let error = stage.device.compute_pipeline_error(pipeline);
    assert_eq!(error, Some(Rule::StageStorageTextures.says()));
    // as many as the caps say
    let mut wide = NullDevice::with_caps(Caps {
        max_storage_textures: 8,
        max_sampled_textures: 32,
        ..DEFAULT_CAPS
    });
    core::mem::swap(&mut stage.device, &mut wide);
    stage.layout(COMPUTE, &[LIGHT; 8]);
    stage.layout(FRAGMENT, &[sampled(FLOAT); 32]);
}

#[test]
fn a_stage_of_more_storage_buffers_than_the_device_has_is_refused() {
    let read = BindingType::StorageBuffer {
        read_only: true,
        dynamic_offset: false,
        min_size: 0,
    };
    crate::pipelines::at_most(read, 8, Rule::StageStorageBuffers);
    let mut stage = Stage::new();
    stage.device = NullDevice::with_caps(Caps {
        max_storage_buffers: 11,
        ..DEFAULT_CAPS
    });
    stage.layout(COMPUTE, &[read; 11]);
    refused!(
        stage.device,
        Rule::StageStorageBuffers,
        stage.layout_try(COMPUTE, &[read; 12])
    );
}

#[test]
fn an_r8unorm_volume_is_written_by_a_kernel_on_a_device_with_the_first_tier_of_formats() {
    let stored = written(TextureFormat::R8Unorm, TextureViewDimension::D3);
    let field = TextureDesc {
        dimension: TextureDimension::D3,
        format: TextureFormat::R8Unorm,
        usage: STORED,
        ..texture_desc()
    };
    let mut stage = Stage::new();
    refused!(stage.device, Rule::TextureUsage, stage.device.texture_create(&field));
    refused!(
        stage.device,
        Rule::StorageTextureFormat,
        stage.layout_try(COMPUTE, &[stored])
    );

    stage.device = NullDevice::with_caps(Caps {
        texture_formats_tier1: true,
        ..DEFAULT_CAPS
    });
    stage.device.texture_create(&field).unwrap();
    let layout = stage.layout(COMPUTE, &[stored]);
    let wgsl = "@group(0) @binding(0) var field: texture_storage_3d<r8unorm, write>;
@compute @workgroup_size(1) fn main() { textureStore(field, vec3u(0u), vec4f(1.0)); }";
    let shader = ShaderDesc { label: "field", wgsl };
    let shader = stage.device.shader_create(&shader).unwrap();
    let pipeline = stage
        .device
        .compute_pipeline_request(&ComputePipelineDesc {
            label: "field",
            shader,
            entry: "main",
            layouts: &[layout],
        })
        .unwrap();
    assert_eq!(stage.device.compute_pipeline_error(pipeline), None);
}

// ---- groups

#[test]
fn a_view_bound_as_a_storage_texture_is_one_level_of_its_format_with_the_usage() {
    let mut stage = Stage::new();
    let layout = stage.layout(COMPUTE, &[LIGHT]);
    let layers = TextureViewDesc::layers("light", 0, 2);
    let texture = stage.made(&light());
    let chain = stage.seen(texture, &layers);
    refused!(
        stage.device,
        Rule::GroupStorageTextureLevels,
        stage.group_try(layout, &[chain])
    );
    let level = stage.seen(texture, &layers.level(1));
    stage.group(layout, &[level]);
    let bits = stage.made(&TextureDesc {
        format: TextureFormat::Rgba16Uint,
        ..light()
    });
    let bits = stage.seen(bits, &layers.level(0));
    refused!(
        stage.device,
        Rule::GroupStorageTextureFormat,
        stage.group_try(layout, &[bits])
    );
    let read = stage.made(&TextureDesc {
        usage: texture_usage::TEXTURE_BINDING,
        ..light()
    });
    let read = stage.seen(read, &layers.level(0));
    refused!(
        stage.device,
        Rule::GroupStorageTextureUsage,
        stage.group_try(layout, &[read])
    );
    let one = stage.seen(texture, &TextureViewDesc::layer_mip("light", 0, 0));
    refused!(
        stage.device,
        Rule::GroupViewDimension,
        stage.group_try(layout, &[one])
    );
    // the last level alone needs no count
    let last = stage.seen(
        texture,
        &TextureViewDesc {
            base_mip: 1,
            mip_count: 0,
            ..layers
        },
    );
    stage.group(layout, &[last]);
}

// ---- passes

/// A dispatch with a group of `types` and `resources`.
fn dispatched(
    stage: &mut Stage,
    types: &[BindingType],
    resources: &[BindingResource],
) -> [ComputeCommand; 3] {
    let layout = stage.layout(COMPUTE, types);
    let group = stage.group(layout, resources);
    let pipeline = stage.compute_pipeline(&[layout]);
    [
        ComputeCommand::SetPipeline(pipeline),
        set_compute(0, group),
        DISPATCH,
    ]
}

const FLOATS: BindingType = BindingType::Texture {
    sample: FLOAT,
    dimension: TextureViewDimension::D2Array,
    multisampled: false,
};

#[test]
fn a_texture_s_level_written_and_sampled_in_one_dispatch_is_refused_and_two_levels_are_not() {
    let mut stage = Stage::new();
    let texture = stage.made(&light());
    let layers = TextureViewDesc::layers("light", 0, 2);
    let (above, below) = (
        stage.seen(texture, &layers.level(0)),
        stage.seen(texture, &layers.level(1)),
    );
    let types = [FLOATS, LIGHT];
    let same = dispatched(&mut stage, &types, &[below, below]);
    refused!(
        stage.device,
        Rule::StorageTextureAndRead,
        stage.compute(&same)
    );
    // set and not dispatched with, it is no use of it
    stage.compute(&same[..2]).unwrap();
    let whole = stage.seen(texture, &layers);
    let within = dispatched(&mut stage, &types, &[whole, below]);
    refused!(
        stage.device,
        Rule::StorageTextureAndRead,
        stage.compute(&within)
    );
    // a mip kernel: a level from the one above it
    let mips = dispatched(&mut stage, &types, &[above, below]);
    stage.compute(&mips).unwrap();
}

#[test]
fn a_texture_s_layer_written_through_two_bindings_is_refused_and_two_layers_are_not() {
    let mut stage = Stage::new();
    let texture = stage.made(&light());
    let layers = |first, count| TextureViewDesc::layers("light", first, count).level(0);
    let (both, second, first) = (
        stage.seen(texture, &layers(0, 2)),
        stage.seen(texture, &layers(1, 1)),
        stage.seen(texture, &layers(0, 1)),
    );
    let types = [LIGHT, LIGHT];
    let overlap = dispatched(&mut stage, &types, &[both, second]);
    refused!(
        stage.device,
        Rule::StorageTextureAliased,
        stage.compute(&overlap)
    );
    let apart = dispatched(&mut stage, &types, &[first, second]);
    stage.compute(&apart).unwrap();
    // a volume's level is one, whatever its slices
    let volume = stage.made(&TextureDesc {
        dimension: TextureDimension::D3,
        depth_or_layers: SIDE,
        ..light()
    });
    let whole = TextureViewDesc::volume("froxels");
    let froxels = written(TextureFormat::Rgba16Float, TextureViewDimension::D3);
    let (top, next) = (
        stage.seen(volume, &whole.level(0)),
        stage.seen(volume, &whole.level(1)),
    );
    let twice = dispatched(&mut stage, &[froxels; 2], &[top, top]);
    refused!(
        stage.device,
        Rule::StorageTextureAliased,
        stage.compute(&twice)
    );
    let levels = dispatched(&mut stage, &[froxels; 2], &[top, next]);
    stage.compute(&levels).unwrap();
}

#[test]
fn a_texture_a_render_pass_binds_to_write_and_also_samples_or_draws_into_is_refused() {
    let mut stage = Stage::new();
    let texture = stage.made(&TextureDesc {
        usage: STORED | texture_usage::RENDER_ATTACHMENT,
        ..light()
    });
    let layers = TextureViewDesc::layers("light", 0, 1);
    let (above, below) = (
        stage.seen(texture, &layers.level(0)),
        stage.seen(texture, &layers.level(1)),
    );
    let (stored, read) = (
        stage.layout(FRAGMENT, &[LIGHT]),
        stage.layout(FRAGMENT, &[FLOATS]),
    );
    let pipeline = stage.pipeline(&[stored], &[]);
    let write = stage.group(stored, &[above]);
    let (same, other) = (stage.group(read, &[above]), stage.group(read, &[below]));
    let draw = [PassCommand::SetPipeline(pipeline), set(0, write), DRAW];
    stage.draw(&draw).unwrap();
    // the whole pass is one usage scope: set and not drawn with, it counts
    refused!(
        stage.device,
        Rule::StorageTextureAndRead,
        stage.draw(&[draw[0], draw[1], DRAW, set(1, same)])
    );
    stage
        .draw(&[draw[0], draw[1], DRAW, set(1, other)])
        .unwrap();
    // written twice by one draw
    let twice = stage.pipeline(&[stored, stored], &[]);
    refused!(
        stage.device,
        Rule::StorageTextureAliased,
        stage.draw(&[PassCommand::SetPipeline(twice), set(0, write), set(1, write), DRAW])
    );
    let target = stage
        .device
        .texture_view_create(texture, &TextureViewDesc::layer_mip("target", 0, 0))
        .unwrap();
    refused!(
        stage.device,
        Rule::AttachmentSampled,
        stage.pass(&pass(&[attach(target)]), &[set(0, write)])
    );
}

// ---- pipelines and their shaders

#[test]
fn a_storage_texture_of_another_format_shape_or_access_than_its_shader_s_is_refused() {
    let mut stage = Stage::new();
    let mut held = |declared: &str, does: &str, ty: BindingType, rule: Option<Rule>| {
        let text = format!(
            "@group(0) @binding(0) var held: {declared};
            @compute @workgroup_size(1) fn main() {{ {does} }}"
        );
        stage.shader = stage
            .device
            .shader_create(&ShaderDesc {
                label: "kernel",
                wgsl: &text,
            })
            .unwrap();
        let layouts = [stage.layout(COMPUTE, &[ty])];
        let pipeline = stage
            .device
            .compute_pipeline_request(&ComputePipelineDesc {
                label: "kernel",
                shader: stage.shader,
                entry: "main",
                layouts: &layouts,
            })
            .unwrap();
        stage.device.poll();
        let says = rule.map(|rule| format!("{}: the compute stage's `held`, group 0 binding 0", rule.says()));
        let error = stage.device.compute_pipeline_error(pipeline);
        assert_eq!(error, says.as_deref(), "{declared}");
    };
    use TextureFormat::{R32Float, R32Uint, Rgba16Float, Rgba16Uint, Rgba32Uint, Rgba8Unorm};
    use TextureViewDimension::{D2, D2Array, D3};
    let volume = "textureStore(held, vec3u(), vec4f());";
    let half = "texture_storage_3d<rgba16float, write>";
    held(half, volume, written(Rgba16Float, D3), None);
    let format = Some(Rule::BindingStorageFormat);
    held(half, volume, written(Rgba8Unorm, D3), format);
    let shape = Some(Rule::BindingDimension);
    held(half, volume, written(Rgba16Float, D2), shape);
    let kind = Some(Rule::BindingKind);
    held(half, volume, sampled(FLOAT), kind);
    let read = "let x = textureLoad(held, vec2u());";
    held("texture_2d<f32>", "let x = textureLoad(held, vec2u(), 0);", written(R32Float, D2), kind);
    let access = Some(Rule::BindingAccess);
    held("texture_storage_2d<r32float, read>", read, written(R32Float, D2), access);
    held("texture_storage_2d<r32float, read_write>", read, written(R32Float, D2), access);
    // every other format an integer is written in, and one the interface has no name for
    let bits = "textureStore(held, vec2u(), 0u, vec4u());";
    for (name, of) in [
        ("rgba32uint", Rgba32Uint),
        ("rgba16uint", Rgba16Uint),
        ("rg32uint", TextureFormat::Rg32Uint),
        ("r32uint", R32Uint),
    ] {
        let declared = format!("texture_storage_2d_array<{name}, write>");
        held(&declared, bits, written(of, D2Array), None);
    }
    let unnamed = "texture_storage_2d_array<rgba8uint, write>";
    held(unnamed, bits, written(Rgba32Uint, D2Array), format);
}

#[test]
fn a_target_of_integers_is_given_integers_and_never_blended_or_multisampled() {
    let mut stage = Stage::new();
    let mut drawn = |given: &str, target: ColorTarget, samples, rule| {
        let text = format!(
            "@vertex fn vs() -> @builtin(position) vec4f {{ return vec4f(); }}
            @fragment fn fs() -> @location(0) {given} {{ return {given}(); }}"
        );
        stage.shader = stage
            .device
            .shader_create(&ShaderDesc {
                label: "bits",
                wgsl: &text,
            })
            .unwrap();
        let targets = [target];
        let mut desc = stage.pipeline_desc(&[], &[]);
        desc.color_targets = &targets;
        desc.samples = samples;
        asked(&mut stage, &desc, rule);
    };
    let of = |format| ColorTarget { format, ..COLOR };
    use TextureFormat::{R32Uint, Rgb9e5Ufloat, Rgba16Uint, Rgba32Uint};
    let bits = of(Rgba32Uint);
    drawn("vec4u", bits, 1, None);
    drawn("vec4f", bits, 1, Some(Rule::FragmentOutputType));
    drawn("vec2u", bits, 1, Some(Rule::FragmentOutputType));
    drawn("u32", of(R32Uint), 1, None);
    drawn("vec4u", COLOR, 1, Some(Rule::FragmentOutputType));
    let blend = Some(Blend {
        color_src: BlendFactor::One,
        color_dst: BlendFactor::One,
        alpha_src: BlendFactor::One,
        alpha_dst: BlendFactor::One,
    });
    drawn("vec4u", ColorTarget { blend, ..bits }, 1, Some(Rule::BlendFormat));
    drawn("vec4u", bits, 4, Some(Rule::PipelineSamples));
    drawn("vec4u", of(Rgba16Uint), 4, None);
    drawn("vec4f", of(Rgb9e5Ufloat), 1, Some(Rule::PipelineFormats));
}

#[test]
fn a_small_float_is_a_target_only_where_the_device_says_so() {
    let mut stage = Stage::new();
    let small = |usage| TextureDesc {
        format: TextureFormat::Rg11b10Ufloat,
        usage,
        ..texture_desc()
    };
    let targets = [ColorTarget {
        format: TextureFormat::Rg11b10Ufloat,
        ..COLOR
    }];
    let attached = small(texture_usage::RENDER_ATTACHMENT);
    stage.made(&attached);
    let mut desc = stage.pipeline_desc(&[], &[]);
    desc.color_targets = &targets;
    asked(&mut stage, &desc, None);

    stage.device = NullDevice::with_caps(Caps {
        rg11b10_renderable: false,
        ..DEFAULT_CAPS
    });
    refused!(
        stage.device,
        Rule::TextureUsage,
        stage.device.texture_create(&attached)
    );
    stage.made(&small(texture_usage::TEXTURE_BINDING));
    stage.shader = stage
        .device
        .shader_create(&ShaderDesc {
            label: "shader",
            wgsl: "// any",
        })
        .unwrap();
    let mut desc = stage.pipeline_desc(&[], &[]);
    desc.color_targets = &targets;
    asked(&mut stage, &desc, Some(Rule::PipelineFormats));
}

// ---- textures

fn blocks(format: TextureFormat) -> TextureDesc<'static> {
    TextureDesc {
        width: 16,
        height: 16,
        mip_levels: 3,
        format,
        usage: texture_usage::TEXTURE_BINDING | COPIED,
        ..texture_desc()
    }
}

#[test]
fn a_compressed_texture_without_its_feature_or_of_part_of_a_block_is_refused() {
    let mut stage = Stage::new();
    let astc = blocks(TextureFormat::Astc {
        block: AstcBlock::B4x4,
        srgb: true,
    });
    for desc in [astc, blocks(TextureFormat::Etc2Rgba8Unorm)] {
        refused!(
            stage.device,
            Rule::TextureFormat,
            stage.device.texture_create(&desc)
        );
    }
    let bc = blocks(TextureFormat::Bc6hRgbUfloat);
    stage.made(&bc);
    let volume = TextureDesc {
        dimension: TextureDimension::D3,
        ..bc
    };
    for desc in [TextureDesc { width: 18, ..bc }, volume] {
        refused!(
            stage.device,
            Rule::TextureBlocks,
            stage.device.texture_create(&desc)
        );
    }
    refused!(
        stage.device,
        Rule::TextureUsage,
        stage.device.texture_create(&TextureDesc {
            usage: texture_usage::RENDER_ATTACHMENT,
            ..bc
        })
    );
    stage.device = NullDevice::with_caps(Caps {
        texture_compression_astc: true,
        texture_compression_etc2: true,
        texture_compression_bc: false,
        ..DEFAULT_CAPS
    });
    stage.made(&astc);
    refused!(
        stage.device,
        Rule::TextureFormat,
        stage.device.texture_create(&bc)
    );
}

#[test]
fn a_compressed_level_is_written_in_whole_blocks_and_rows_of_them() {
    let mut stage = Stage::new();
    let texture = stage.made(&blocks(TextureFormat::Bc7RgbaUnorm));
    let write = |mip, origin, size, bytes_per_row| TextureWrite {
        mip,
        origin,
        size,
        bytes_per_row,
        rows_per_image: 0,
    };
    // 4 x 4 blocks of 16 bytes
    let whole = write(0, [0; 3], [16, 16, 1], 64);
    refused!(
        stage.device,
        Rule::TextureWriteBytes,
        stage.device.texture_write(texture, &whole, &[0; 255])
    );
    stage
        .device
        .texture_write(texture, &whole, &[0; 256])
        .unwrap();
    for part in [
        write(0, [2, 0, 0], [4, 4, 1], 64),
        write(0, [0; 3], [6, 4, 1], 64),
    ] {
        refused!(
            stage.device,
            Rule::TextureWriteBlocks,
            stage.device.texture_write(texture, &part, &[0; 256])
        );
    }
    // the level of 4 texels is one block, and no more
    stage
        .device
        .texture_write(texture, &write(2, [0; 3], [4, 4, 1], 16), &[0; 16])
        .unwrap();
    refused!(
        stage.device,
        Rule::TextureWriteRange,
        stage
            .device
            .texture_write(texture, &write(2, [0; 3], [8, 4, 1], 32), &[0; 32])
    );
}

#[test]
fn a_compressed_texture_takes_a_device_s_memory_by_its_blocks() {
    // 16 + 4 + 1 blocks of 16 bytes
    let bc = blocks(TextureFormat::Bc7RgbaUnorm);
    let used = |memory: u64| {
        let mut device = NullDevice::new();
        device.set_memory(Some(memory));
        device.texture_create(&bc).unwrap();
        // whether a byte is left
        device
            .buffer_create(&BufferDesc {
                label: "rest",
                size: 4,
                usage: render_device::buffer_usage::UNIFORM,
            })
            .unwrap();
        device.refusals().len()
    };
    assert_eq!((used(21 * 16), used(21 * 16 + 4)), (1, 0));
}

#[test]
fn cubes_and_volumes_are_viewed_as_what_they_are() {
    let mut stage = Stage::new();
    let point = stage.made(&TextureDesc {
        depth_or_layers: 12,
        format: TextureFormat::Depth32Float,
        ..texture_desc()
    });
    let depth = BindingType::Texture {
        sample: TextureSampleType::Depth,
        dimension: TextureViewDimension::CubeArray,
        multisampled: false,
    };
    let layout = stage.layout(FRAGMENT, &[depth]);
    let cubes = stage.seen(point, &TextureViewDesc::cubes("point", 0, 2));
    stage.group(layout, &[cubes]);
    refused!(
        stage.device,
        Rule::ViewRange,
        stage
            .device
            .texture_view_create(point, &TextureViewDesc::cubes("point", 1, 2))
    );
    refused!(
        stage.device,
        Rule::ViewShape,
        stage
            .device
            .texture_view_create(point, &TextureViewDesc::volume("point"))
    );
    let layers = stage.seen(point, &TextureViewDesc::layers("point", 0, 12));
    refused!(
        stage.device,
        Rule::GroupViewDimension,
        stage.group_try(layout, &[layers])
    );
}

// ---- copies of a region

fn copyable(format: TextureFormat, layers: u32) -> TextureDesc<'static> {
    TextureDesc {
        depth_or_layers: layers,
        mip_levels: 3,
        format,
        usage: COPIED,
        ..texture_desc()
    }
}

/// Copies `size` between the corners in an encoder of its own.
fn copied(
    stage: &mut Stage,
    source: TextureRegion,
    destination: TextureRegion,
    size: [u32; 3],
) -> Result<(), DeviceError> {
    let encoder = stage.device.encoder_begin("encoder").unwrap();
    let copy = TextureRegionCopy {
        source,
        destination,
        size,
    };
    stage.device.texture_copy_region(encoder, &copy)
}

#[test]
fn a_region_webgpu_would_not_copy_is_refused_by_the_rule_it_breaks() {
    let mut stage = Stage::new();
    let color = copyable(TextureFormat::Rgba16Float, 6);
    let (from, into) = (stage.made(&color), stage.made(&color));
    let bits = stage.made(&copyable(TextureFormat::Rgba16Uint, 1));
    let bc = stage.made(&copyable(TextureFormat::Bc7RgbaUnorm, 1));
    let read_only = stage.made(&TextureDesc {
        usage: texture_usage::COPY_SRC,
        ..color
    });
    let many = stage.made(&TextureDesc {
        samples: 4,
        depth_or_layers: 1,
        mip_levels: 1,
        usage: COPIED | texture_usage::RENDER_ATTACHMENT,
        ..color
    });
    let at = TextureRegion::layer;
    let part = TextureRegion {
        origin: [2, 0, 0],
        ..at(bc, 0, 0)
    };
    let one = [8, 8, 1];
    for (rule, source, destination, size) in [
        (Rule::RegionFormat, at(from, 0, 0), at(bits, 0, 0), one),
        (Rule::RegionSamples, at(many, 0, 0), at(into, 0, 0), one),
        (Rule::RegionUsage, at(from, 0, 0), at(read_only, 0, 0), one),
        (Rule::RegionRange, at(from, 2, 0), at(into, 0, 0), [17, 1, 1]),
        (Rule::RegionRange, at(from, 0, 0), at(into, 0, 5), [8, 8, 2]),
        (Rule::RegionBlocks, part, at(bc, 1, 0), one),
        (Rule::RegionOverlap, at(from, 0, 1), at(from, 0, 1), one),
    ] {
        refused!(
            stage.device,
            rule,
            copied(&mut stage, source, destination, size)
        );
    }
    assert!(stage.device.log().region_copies.is_empty());
    let dead = TextureId(9999);
    refused!(
        stage.device,
        Rule::DeadHandle,
        copied(&mut stage, at(dead, 0, 0), at(into, 0, 0), one)
    );
}

#[test]
fn a_region_that_is_copied_is_logged_with_its_place_among_the_passes() {
    let mut stage = Stage::new();
    let color = copyable(TextureFormat::Rgba16Float, 6);
    let (from, into) = (stage.made(&color), stage.made(&color));
    stage.draw(&[]).unwrap();
    stage.compute(&[]).unwrap();
    stage.compute(&[]).unwrap();
    let encoder = stage.device.encoder_begin("encoder").unwrap();
    let copy = TextureRegionCopy {
        source: TextureRegion::layer(from, 0, 3),
        destination: TextureRegion {
            texture: into,
            mip: 1,
            origin: [16, 8, 5],
        },
        size: [16, 24, 1],
    };
    stage.device.texture_copy_region(encoder, &copy).unwrap();
    let logged = RegionCopyRecord {
        encoder,
        copy,
        passes: 1,
        computes: 2,
    };
    assert_eq!(stage.device.log().region_copies, [logged]);
    assert!(stage.device.log().copies.is_empty(), "no whole level's copy");
    // a log names the kind only where there is one, so a frame of none reads as it did before
    assert!(format!("{:?}", stage.device.log()).contains("region_copies"));
    assert!(!format!("{:?}", Stage::new().device.log()).contains("region_copies"));
    stage.device.submit(encoder).unwrap();
    refused!(
        stage.device,
        Rule::ClosedEncoder,
        stage.device.texture_copy_region(encoder, &copy)
    );
}
