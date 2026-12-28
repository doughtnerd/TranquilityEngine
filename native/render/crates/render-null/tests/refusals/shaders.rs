//! A pipeline against its shader: the bindings of each stage and the layouts (WebGPU's "validating shader binding" and
//! "validating GPUProgrammableStage"), the vertex inputs, what passes between the stages, the outputs. Each part is
//! asked for both ways.

use render_device::{
    buffer_usage, shader_stage, BindGroupLayoutId, BindingType, Blend, BlendFactor, ColorTarget,
    CompareFunction, ComputePipelineDesc, DepthState, Device, PassCommand, PipelineState,
    RenderPipelineDesc, SamplerBinding, ShaderDesc, TextureFormat, TextureSampleType,
    TextureViewDimension, VertexAttribute, VertexBufferLayout, VertexFormat, VertexStep,
};
use render_null::Rule;

use crate::pipelines::asked;
use crate::{
    refused, sampled, set, set_compute, storage, uniform, whole, Stage, COLOR, DISPATCH, DRAW,
    FLOAT, SAMPLER,
};

const FRAGMENT: u32 = shader_stage::FRAGMENT;
const UNFILTERABLE: TextureSampleType = TextureSampleType::Float { filterable: false };

fn shader(stage: &mut Stage, text: &str) {
    let desc = ShaderDesc {
        label: "module",
        wgsl: text,
    };
    stage.shader = stage.device.shader_create(&desc).unwrap();
}

/// A shader whose fragment stage declares `declares` and does `does`.
fn fragment(stage: &mut Stage, declares: &str, does: &str) {
    let text = format!(
        "{declares}
        @vertex fn vs() -> @builtin(position) vec4f {{ return vec4f(); }}
        @fragment fn fs() -> @location(0) vec4f {{ {does} return vec4f(); }}"
    );
    shader(stage, &text);
}

/// Asks for a pipeline whose fragment stage declares `variable` at group 0, binding 0 and uses it as `does` says,
/// under a layout of `ty`.
fn bound(variable: &str, does: &str, ty: BindingType, rule: Option<Rule>) {
    let mut stage = Stage::new();
    fragment(
        &mut stage,
        &format!("@group(0) @binding(0) {variable};"),
        does,
    );
    let layouts = [stage.layout(FRAGMENT, &[ty])];
    let desc = stage.pipeline_desc(&layouts, &[]);
    asked(&mut stage, &desc, rule);
}

#[test]
fn a_shader_that_does_not_compile_fails_its_pipelines() {
    let mut stage = Stage::new();
    for does in [
        "let x = ;",          // no WGSL
        "let x: u32 = 1.5f;", // no such conversion
    ] {
        fragment(&mut stage, "", does);
        let desc = stage.pipeline_desc(&[], &[]);
        asked(&mut stage, &desc, Some(Rule::ShaderCompiles));
    }
    shader(&mut stage, " \n");
    let desc = stage.pipeline_desc(&[], &[]);
    asked(&mut stage, &desc, Some(Rule::ShaderText));
}

/// A device lets a shader use an optional feature of WebGPU only where it says so ([`render_device::Caps`]), and no
/// caps say these.
#[test]
fn a_shader_that_uses_a_feature_the_device_does_not_say_it_has_fails_its_pipelines() {
    let mut stage = Stage::new();
    let mut check = |text: &str, rule| {
        shader(&mut stage, text);
        let desc = stage.pipeline_desc(&[], &[]);
        asked(&mut stage, &desc, rule);
    };
    let fragment = |head: &str, inputs: &str, does: &str| {
        format!(
            "{head}
            @vertex fn vs() -> @builtin(position) vec4f {{ return vec4f(); }}
            @fragment fn fs({inputs}) -> @location(0) vec4f {{ {does} return vec4f(); }}"
        )
    };
    let refused = Some(Rule::ShaderCompiles);
    for (head, inputs, does) in [
        ("enable f16;", "", "let x = 1.5h * 2.0h;"),
        ("", "", "var x = 1li; x = x + 1li;"),
        ("", "", "var x = 1.5lf; x = x * 2.0lf;"),
        ("enable subgroups;", "", "let x = subgroupAdd(1u);"),
        (
            "enable primitive_index;",
            "@builtin(primitive_index) at: u32",
            "",
        ),
        (
            "@group(0) @binding(0) var maps: binding_array<texture_2d<f32>, 4>;",
            "",
            "",
        ),
    ] {
        check(&fragment(head, inputs, does), refused);
    }
    // what every WebGPU device has
    check(&fragment("", "@builtin(sample_index) at: u32", ""), None);
    let linear = "struct Crossing {
            @builtin(position) at: vec4f,
            @location(0) @interpolate(linear) flat_to_screen: vec2f,
        }
        @vertex fn vs() -> Crossing { return Crossing(); }
        @fragment fn fs(in: Crossing) -> @location(0) vec4f { return in.flat_to_screen.xyxy; }";
    check(linear, None);
    let cubes = "@group(0) @binding(0) var maps: texture_cube_array<f32>;";
    check(&fragment(cubes, "", ""), None);
}

#[test]
fn a_binding_a_stage_uses_and_no_layout_has_is_refused_by_its_name() {
    let mut stage = Stage::new();
    let buffer = uniform(false, 0);
    // group 1, binding 1 is used through a function of its own; `idle` is not used, and no layout has it
    fragment(
        &mut stage,
        "@group(1) @binding(1) var<uniform> tint: vec4f;
        @group(3) @binding(7) var<uniform> idle: vec4f;
        fn deep() -> vec4f { return tint; }",
        "let x = deep();",
    );
    let (empty, one, two) = (
        stage.layout(FRAGMENT, &[]),
        stage.layout(FRAGMENT, &[buffer]),
        stage.layout(FRAGMENT, &[buffer, buffer]),
    );
    for (layouts, rule) in [
        // the group is not there, or its binding is not
        (&[two][..], Some(Rule::BindingMissing)),
        (&[two, one], Some(Rule::BindingMissing)),
        // a layout may hold what no stage uses
        (&[empty, two], None),
        (&[two, two, two], None),
    ] {
        let desc = stage.pipeline_desc(layouts, &[]);
        asked(&mut stage, &desc, rule);
    }
    let refusal = &stage.device.refusals()[0];
    assert_eq!(refusal.label, "pipeline");
    assert_eq!(refusal.at, "the fragment stage's `tint`, group 1 binding 1");
}

#[test]
fn a_binding_its_stage_cannot_see_is_refused() {
    let mut stage = Stage::new();
    fragment(
        &mut stage,
        "@group(0) @binding(0) var<uniform> tint: vec4f;",
        "let x = tint;",
    );
    for (visibility, rule) in [
        (shader_stage::VERTEX, Some(Rule::BindingVisibility)),
        (FRAGMENT, None),
        (FRAGMENT | shader_stage::VERTEX, None),
    ] {
        let layouts = [stage.layout(visibility, &[uniform(false, 0)])];
        let desc = stage.pipeline_desc(&layouts, &[]);
        asked(&mut stage, &desc, rule);
    }
}

#[test]
fn a_binding_of_another_kind_than_its_layout_s_is_refused() {
    let kinds = [
        ("var<uniform> it: vec4f", "let x = it;", uniform(false, 0)),
        ("var<storage, read> it: vec4f", "let x = it;", storage(true)),
        (
            "var it: texture_2d<f32>",
            "let x = textureLoad(it, vec2u(), 0);",
            sampled(FLOAT),
        ),
    ];
    for (at, (variable, does, _)) in kinds.iter().enumerate() {
        for (other, (_, _, ty)) in kinds.iter().enumerate() {
            let rule = (at != other).then_some(Rule::BindingKind);
            bound(variable, does, *ty, rule);
        }
        bound(variable, does, SAMPLER, Some(Rule::BindingKind));
    }
}

#[test]
fn a_storage_buffer_of_another_access_than_its_layout_s_is_refused() {
    for (access, does, read_only) in [
        ("read", "let x = it;", true),
        ("read_write", "it = vec4f();", false),
        // declared read-write and only read: the declaration counts
        ("read_write", "let x = it;", false),
    ] {
        let variable = format!("var<storage, {access}> it: vec4f");
        bound(&variable, does, storage(read_only), None);
        let other = storage(!read_only);
        bound(&variable, does, other, Some(Rule::BindingAccess));
    }
}

#[test]
fn a_layout_s_minimum_size_below_its_variable_s_is_refused() {
    let mut stage = Stage::new();
    // a runtime-sized array counts as one element: 16 + 16
    fragment(
        &mut stage,
        "struct List { count: u32, items: array<vec4f> }
        struct Block { tint: vec4f, scale: vec3f, one: f32 }
        @group(0) @binding(0) var<storage, read> list: List;
        @group(0) @binding(1) var<uniform> block: Block;",
        "let x = list.items[0] + block.tint;",
    );
    let list = |min_size| BindingType::StorageBuffer {
        read_only: true,
        dynamic_offset: false,
        min_size,
    };
    for (types, rule) in [
        ([list(32), uniform(false, 32)], None),
        ([list(64), uniform(false, 0)], None),
        ([list(16), uniform(false, 32)], Some(Rule::BindingMinSize)),
        ([list(0), uniform(false, 28)], Some(Rule::BindingMinSize)),
    ] {
        let layouts = [stage.layout(FRAGMENT, &types)];
        let desc = stage.pipeline_desc(&layouts, &[]);
        asked(&mut stage, &desc, rule);
    }
}

#[test]
fn a_draw_with_a_buffer_smaller_than_its_variable_is_refused_where_the_layout_says_no_minimum() {
    let mut stage = Stage::new();
    fragment(
        &mut stage,
        "@group(0) @binding(0) var<uniform> block: mat4x4f;",
        "let x = block[0];",
    );
    let layouts = [stage.layout(FRAGMENT, &[uniform(false, 0)])];
    let pipeline = stage.pipeline(&layouts, &[]);
    let (short, long) = (
        stage.buffer(48, buffer_usage::UNIFORM),
        stage.buffer(64, buffer_usage::UNIFORM),
    );
    let (short, long) = (
        stage.group(layouts[0], &[whole(short)]),
        stage.group(layouts[0], &[whole(long)]),
    );
    let with = |group| [PassCommand::SetPipeline(pipeline), set(0, group), DRAW];
    stage.draw(&with(long)).unwrap();
    refused!(
        stage.device,
        Rule::DrawnBufferSize,
        stage.draw(&with(short))
    );
}

/// Asks for a compute pipeline of `layouts`: it is refused by `rule`, or made when that is `None`.
fn asked_compute(stage: &mut Stage, layouts: &[BindGroupLayoutId], rule: Option<Rule>) {
    let before = stage.device.refusals().len();
    let desc = ComputePipelineDesc {
        label: "compute",
        shader: stage.shader,
        entry: "main",
        layouts,
    };
    let pipeline = stage.device.compute_pipeline_request(&desc).unwrap();
    stage.device.poll();
    let refusal = stage.device.refusals().get(before);
    assert_eq!(refusal.map(|refusal| refusal.rule), rule);
    let ready = stage.device.compute_pipeline_state(pipeline) == PipelineState::Ready;
    assert_eq!(ready, rule.is_none());
}

#[test]
fn a_compute_pipeline_and_its_dispatches_are_held_to_the_same() {
    let mut stage = Stage::new();
    shader(
        &mut stage,
        "@group(0) @binding(0) var<storage, read_write> out: array<vec4f, 4>;
        @compute @workgroup_size(1) fn main() { out[0] = vec4f(); }",
    );
    let compute = shader_stage::COMPUTE;
    let (written, read, unseen) = (
        stage.layout(compute, &[storage(false)]),
        stage.layout(compute, &[storage(true)]),
        stage.layout(FRAGMENT, &[storage(false)]),
    );
    asked_compute(&mut stage, &[], Some(Rule::BindingMissing));
    asked_compute(&mut stage, &[read], Some(Rule::BindingAccess));
    asked_compute(&mut stage, &[unseen], Some(Rule::BindingVisibility));
    asked_compute(&mut stage, &[written], None);

    let pipeline = stage.compute_pipeline(&[written]);
    let (short, long) = (
        stage.buffer(32, buffer_usage::STORAGE),
        stage.buffer(64, buffer_usage::STORAGE),
    );
    let (short, long) = (
        stage.group(written, &[whole(short)]),
        stage.group(written, &[whole(long)]),
    );
    let with = |group| {
        [
            render_device::ComputeCommand::SetPipeline(pipeline),
            set_compute(0, group),
            DISPATCH,
        ]
    };
    stage.compute(&with(long)).unwrap();
    refused!(
        stage.device,
        Rule::DrawnBufferSize,
        stage.compute(&with(short))
    );
}

#[test]
fn a_texture_of_another_dimension_than_its_layout_s_is_refused() {
    let shapes = [
        ("2d", "vec2u(), 0", TextureViewDimension::D2, false),
        (
            "2d_array",
            "vec2u(), 0, 0",
            TextureViewDimension::D2Array,
            false,
        ),
        ("3d", "vec3u(), 0", TextureViewDimension::D3, false),
        (
            "multisampled_2d",
            "vec2u(), 0",
            TextureViewDimension::D2,
            true,
        ),
    ];
    for (at, (shape, load, _, _)) in shapes.iter().enumerate() {
        for (other, &(_, _, dimension, multisampled)) in shapes.iter().enumerate() {
            let ty = BindingType::Texture {
                sample: UNFILTERABLE,
                dimension,
                multisampled,
            };
            bound(
                &format!("var it: texture_{shape}<f32>"),
                &format!("let x = textureLoad(it, {load});"),
                ty,
                (at != other).then_some(Rule::BindingDimension),
            );
        }
    }
    for (shape, dimension, rule) in [
        ("cube", TextureViewDimension::Cube, None),
        (
            "cube",
            TextureViewDimension::CubeArray,
            Some(Rule::BindingDimension),
        ),
        ("cube_array", TextureViewDimension::CubeArray, None),
    ] {
        let ty = BindingType::Texture {
            sample: FLOAT,
            dimension,
            multisampled: false,
        };
        let variable = format!("var it: texture_{shape}<f32>");
        bound(&variable, "let x = textureDimensions(it);", ty, rule);
    }
}

#[test]
fn a_texture_of_another_sample_type_than_its_layout_s_is_refused() {
    use TextureSampleType::{Depth, Sint, Uint};
    let load = "let x = textureLoad(it, vec2u(), 0);";
    for (ty, fits) in [
        ("texture_2d<f32>", &[FLOAT, UNFILTERABLE, Depth][..]), // a depth texture may be read as floats
        ("texture_depth_2d", &[Depth]),
        ("texture_2d<u32>", &[Uint]),
        ("texture_2d<i32>", &[Sint]),
    ] {
        for sample in [FLOAT, UNFILTERABLE, Depth, Uint, Sint] {
            let rule = (!fits.contains(&sample)).then_some(Rule::BindingSampleType);
            bound(&format!("var it: {ty}"), load, sampled(sample), rule);
        }
    }
}

#[test]
fn a_sampler_that_compares_where_its_layout_s_does_not_is_refused() {
    let mut stage = Stage::new();
    let depth = sampled(TextureSampleType::Depth);
    for (sampler, does, fits) in [
        (
            "sampler",
            "let x = textureSample(map, it, vec2f());",
            &[SamplerBinding::NonFiltering][..],
        ),
        (
            "sampler_comparison",
            "let x = textureSampleCompare(map, it, vec2f(), 0.0);",
            &[SamplerBinding::Comparison],
        ),
    ] {
        let declares = format!(
            "@group(0) @binding(0) var map: texture_depth_2d; @group(0) @binding(1) var it: {sampler};"
        );
        fragment(&mut stage, &declares, does);
        for kind in [SamplerBinding::NonFiltering, SamplerBinding::Comparison] {
            let layouts = [stage.layout(FRAGMENT, &[depth, BindingType::Sampler(kind)])];
            let desc = stage.pipeline_desc(&layouts, &[]);
            let rule = (!fits.contains(&kind)).then_some(Rule::BindingSampler);
            asked(&mut stage, &desc, rule);
        }
    }
}

#[test]
fn a_filtering_sampler_on_what_is_no_filterable_float_is_refused() {
    let mut stage = Stage::new();
    // the pair meets in a function that takes both
    fragment(
        &mut stage,
        "@group(0) @binding(0) var map: texture_2d<f32>;
        @group(0) @binding(1) var by: sampler;
        fn read(t: texture_2d<f32>, s: sampler) -> vec4f { return textureSampleLevel(t, s, vec2f(), 0.0); }",
        "let x = read(map, by);",
    );
    let nearest = BindingType::Sampler(SamplerBinding::NonFiltering);
    for (types, rule) in [
        ([sampled(FLOAT), SAMPLER], None),
        ([sampled(UNFILTERABLE), nearest], None),
        (
            [sampled(UNFILTERABLE), SAMPLER],
            Some(Rule::FilteredTexture),
        ),
        (
            [sampled(TextureSampleType::Depth), SAMPLER],
            Some(Rule::FilteredTexture),
        ),
        ([sampled(TextureSampleType::Depth), nearest], None),
    ] {
        let layouts = [stage.layout(FRAGMENT, &types)];
        let desc = stage.pipeline_desc(&layouts, &[]);
        asked(&mut stage, &desc, rule);
    }
}

#[test]
fn an_attribute_of_another_kind_of_number_than_its_input_is_refused() {
    let mut stage = Stage::new();
    for (ty, floats, integers) in [
        ("f32", None, Some(Rule::VertexInputType)),
        // more or fewer components than the format has are fine: WebGPU fills or drops them
        ("vec4f", None, Some(Rule::VertexInputType)),
        ("vec2u", Some(Rule::VertexInputType), None),
        (
            "vec2i",
            Some(Rule::VertexInputType),
            Some(Rule::VertexInputType),
        ),
    ] {
        let text = format!(
            "@vertex fn vs(@location(3) it: {ty}) -> @builtin(position) vec4f {{ return vec4f(); }}
            @fragment fn fs() -> @location(0) vec4f {{ return vec4f(); }}"
        );
        shader(&mut stage, &text);
        for (format, rule) in [
            (VertexFormat::Float32x2, floats),
            (VertexFormat::Unorm8x4, floats),
            (VertexFormat::Snorm16x4, floats),
            (VertexFormat::Uint32, integers),
            (VertexFormat::Uint16x4, integers),
        ] {
            let attributes = [VertexAttribute {
                location: 3,
                offset: 0,
                format,
            }];
            let buffers = [VertexBufferLayout {
                stride: 16,
                step: VertexStep::Vertex,
                attributes: &attributes,
            }];
            let desc = stage.pipeline_desc(&[], &buffers);
            asked(&mut stage, &desc, rule);
        }
    }
}

#[test]
fn a_variable_between_the_stages_of_another_type_or_interpolation_is_refused() {
    let mut stage = Stage::new();
    for (gives, takes, rule) in [
        ("v: vec3f", "v: vec3f", None),
        ("v: vec3f", "v: vec2f", Some(Rule::InterStageMatch)),
        (
            "@interpolate(flat) v: vec3u",
            "@interpolate(flat) v: vec3i",
            Some(Rule::InterStageMatch),
        ),
        (
            "@interpolate(flat) v: vec3f",
            "v: vec3f",
            Some(Rule::InterStageMatch),
        ),
        (
            "v: vec3f",
            "@interpolate(perspective, centroid) v: vec3f",
            Some(Rule::InterStageMatch),
        ),
        // a default said in full
        (
            "v: vec3f",
            "@interpolate(perspective, center) v: vec3f",
            None,
        ),
        (
            "@interpolate(flat) v: vec3u",
            "@interpolate(flat, first) v: vec3u",
            None,
        ),
    ] {
        let text = format!(
            "struct Out {{ @builtin(position) at: vec4f, @location(2) {gives} }}
            @vertex fn vs() -> Out {{ return Out(); }}
            @fragment fn fs(@location(2) {takes}) -> @location(0) vec4f {{ return vec4f(); }}"
        );
        shader(&mut stage, &text);
        let desc = stage.pipeline_desc(&[], &[]);
        asked(&mut stage, &desc, rule);
    }
}

#[test]
fn a_colour_its_target_or_its_blending_cannot_take_is_refused() {
    let mut stage = Stage::new();
    let one = BlendFactor::One;
    let alpha = Blend {
        color_src: BlendFactor::SrcAlpha,
        color_dst: BlendFactor::OneMinusSrcAlpha,
        alpha_src: one,
        alpha_dst: one,
    };
    let add = Blend {
        color_src: one,
        color_dst: one,
        ..alpha
    };
    let (four, two, single) = (
        TextureFormat::Rgba8Unorm,
        TextureFormat::Rg16Float,
        TextureFormat::R8Unorm,
    );
    for (ty, format, blend, rule) in [
        ("vec4f", four, None, None),
        ("vec3f", four, None, Some(Rule::FragmentOutputType)),
        ("vec3f", two, None, None),
        ("f32", two, None, Some(Rule::FragmentOutputType)),
        ("f32", single, None, None),
        ("vec4u", four, None, Some(Rule::FragmentOutputType)),
        ("vec4f", single, Some(alpha), None),
        ("vec2f", single, Some(alpha), Some(Rule::BlendAlpha)),
        ("vec2f", single, Some(add), None),
    ] {
        let text = format!(
            "@vertex fn vs() -> @builtin(position) vec4f {{ return vec4f(); }}
            @fragment fn fs() -> @location(0) {ty} {{ return {ty}(); }}"
        );
        shader(&mut stage, &text);
        let desc = RenderPipelineDesc {
            color_targets: &[ColorTarget {
                format,
                blend,
                ..COLOR
            }],
            ..stage.pipeline_desc(&[], &[])
        };
        asked(&mut stage, &desc, rule);
    }
}

#[test]
fn a_fragment_stage_that_gives_a_depth_without_a_depth_target_is_refused() {
    let mut stage = Stage::new();
    shader(
        &mut stage,
        "struct Out { @location(0) color: vec4f, @builtin(frag_depth) depth: f32 }
        @vertex fn vs() -> @builtin(position) vec4f { return vec4f(); }
        @fragment fn fs() -> Out { return Out(); }",
    );
    let desc = stage.pipeline_desc(&[], &[]);
    asked(&mut stage, &desc, Some(Rule::FragmentDepth));
    let desc = RenderPipelineDesc {
        depth: Some(DepthState {
            format: TextureFormat::Depth32Float,
            write: true,
            compare: CompareFunction::Less,
            bias: 0,
            bias_slope_scale: 0.0,
            bias_clamp: 0.0,
        }),
        ..desc
    };
    asked(&mut stage, &desc, None);
}
