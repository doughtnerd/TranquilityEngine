//! Render pipelines, and WebGPU's default limits a stage. A pipeline asked for with a descriptor WebGPU refuses is
//! pending, then failed, with the rule as its error, as a browser answers `createRenderPipelineAsync`.

use render_device::{
    shader_stage, BindGroupLayoutId, BindingType, Blend, BlendFactor, ColorTarget, CompareFunction,
    DepthState, Device, IndexFormat, PassCommand, PipelineState, RenderPipelineDesc, TextureFormat,
    Topology, VertexAttribute, VertexBufferLayout, VertexFormat, VertexStep,
};
use render_null::Rule;

use crate::{refused, sampled, uniform, Stage, COLOR, FLOAT, SAMPLER};

const FRAGMENT: u32 = shader_stage::FRAGMENT;

/// Asks for the pipeline: it is refused by `rule`, or made when that is `None`.
pub(crate) fn asked(stage: &mut Stage, desc: &RenderPipelineDesc<'_>, rule: Option<Rule>) {
    let before = stage.device.refusals().len();
    let pipeline = stage.device.render_pipeline_request(desc).unwrap();
    assert_eq!(
        stage.device.render_pipeline_state(pipeline),
        PipelineState::Pending
    );
    stage.device.poll();
    let refusals = &stage.device.refusals()[before..];
    assert_eq!(refusals.first().map(|refusal| refusal.rule), rule);
    let state = match rule {
        Some(_) => PipelineState::Failed,
        None => PipelineState::Ready,
    };
    assert_eq!(stage.device.render_pipeline_state(pipeline), state);
    // the rule in words, then where it was broken
    let error = stage.device.pipeline_error(pipeline);
    let words = refusals.first().map(|refusal| match refusal.at.as_str() {
        "" => refusal.rule.says().to_owned(),
        at => format!("{}: {at}", refusal.rule.says()),
    });
    assert_eq!(error, words.as_deref());
}

/// `most` bindings of `ty` a stage are taken, one more refused by `rule`; and so when they are of two layouts of one
/// pipeline.
pub(crate) fn at_most(ty: BindingType, most: usize, rule: Rule) {
    let mut stage = Stage::new();
    let full = stage.layout(FRAGMENT, &vec![ty; most]);
    refused!(
        stage.device,
        rule,
        stage.layout_try(FRAGMENT, &vec![ty; most + 1])
    );
    let one = stage.layout(FRAGMENT, &[ty]);
    let elsewhere = stage.layout(shader_stage::COMPUTE, &[ty]);
    for (layouts, rule) in [
        ([full, one], Some(rule)),
        ([full, elsewhere], None), // seen from another stage
    ] {
        let desc = stage.pipeline_desc(&layouts, &[]);
        asked(&mut stage, &desc, rule);
    }
}

#[test]
fn a_stage_of_more_than_16_textures_is_refused() {
    at_most(sampled(FLOAT), 16, Rule::StageTextures);
}

#[test]
fn a_stage_of_more_than_16_samplers_is_refused() {
    at_most(SAMPLER, 16, Rule::StageSamplers);
}

#[test]
fn a_stage_of_more_than_12_uniform_buffers_is_refused() {
    at_most(uniform(false, 0), 12, Rule::StageUniformBuffers);
}

#[test]
fn more_than_8_uniform_buffers_of_dynamic_offsets_are_refused() {
    let mut stage = Stage::new();
    refused!(
        stage.device,
        Rule::DynamicBuffers,
        stage.layout_try(FRAGMENT, &[uniform(true, 0); 9])
    );
    stage.layout(FRAGMENT, &[uniform(true, 0); 8]);
}

#[test]
fn a_pipeline_of_more_than_4_layouts_is_refused() {
    let mut stage = Stage::new();
    let layouts: Vec<BindGroupLayoutId> = (0..5).map(|_| stage.layout(FRAGMENT, &[])).collect();
    let desc = stage.pipeline_desc(&layouts, &[]);
    asked(&mut stage, &desc, Some(Rule::BindGroups));
}

const fn stream(attributes: &[VertexAttribute]) -> VertexBufferLayout<'_> {
    VertexBufferLayout {
        stride: 16,
        step: VertexStep::Vertex,
        attributes,
    }
}

const fn at(location: u32, offset: u32) -> VertexAttribute {
    VertexAttribute {
        location,
        offset,
        format: VertexFormat::Float32,
    }
}

#[test]
fn a_pipeline_of_more_than_8_vertex_buffers_is_refused() {
    let mut stage = Stage::new();
    let nine = [stream(&[]); 9];
    let desc = stage.pipeline_desc(&[], &nine);
    asked(&mut stage, &desc, Some(Rule::VertexBuffers));
    let desc = stage.pipeline_desc(&[], &nine[1..]);
    asked(&mut stage, &desc, None);
}

#[test]
fn a_vertex_layout_whose_attributes_do_not_fit_its_stride_is_refused() {
    let mut stage = Stage::new();
    let short = VertexBufferLayout {
        stride: 14,
        ..stream(&[])
    };
    let long = VertexBufferLayout {
        stride: 2052,
        ..stream(&[])
    };
    for bad in [short, long, stream(&[at(0, 16)]), stream(&[at(0, 2)])] {
        let buffers = [bad];
        let desc = stage.pipeline_desc(&[], &buffers);
        asked(&mut stage, &desc, Some(Rule::VertexLayout));
    }
}

#[test]
fn a_location_past_15_or_named_twice_is_refused() {
    let mut stage = Stage::new();
    for attributes in [&[at(16, 0)][..], &[at(3, 0), at(3, 4)]] {
        let buffers = [stream(attributes)];
        let desc = stage.pipeline_desc(&[], &buffers);
        asked(&mut stage, &desc, Some(Rule::VertexAttributes));
    }
}

#[test]
fn a_pipeline_of_more_than_8_targets_or_32_bytes_a_sample_is_refused() {
    let mut stage = Stage::new();
    let small = ColorTarget {
        format: TextureFormat::R8Unorm,
        ..COLOR
    };
    for (targets, rule) in [
        (&[small; 9][..], Some(Rule::ColorTargets)),
        (&[small; 8], None),
        (&[COLOR; 4], None),
        // 32 bytes, and one more
        (
            &[COLOR, COLOR, COLOR, COLOR, small],
            Some(Rule::ColorTargetBytes),
        ),
    ] {
        let desc = RenderPipelineDesc {
            color_targets: targets,
            ..stage.pipeline_desc(&[], &[])
        };
        asked(&mut stage, &desc, rule);
    }
}

#[test]
fn a_target_s_bytes_a_sample_are_aligned_to_its_component() {
    // 1 (R8) + 3 of padding + 4 (R32) + 8 * 3 = 32; with the R8 last, 4 + 24 + 1 = 29
    let mut stage = Stage::new();
    let of = |format| ColorTarget { format, ..COLOR };
    let half = of(TextureFormat::Rgba16Float);
    let (byte, word) = (of(TextureFormat::R8Unorm), of(TextureFormat::R32Float));
    for (targets, rule) in [
        (
            [byte, word, half, half, half, byte],
            Some(Rule::ColorTargetBytes),
        ),
        ([word, half, half, half, byte, byte], None),
    ] {
        let desc = RenderPipelineDesc {
            color_targets: &targets,
            ..stage.pipeline_desc(&[], &[])
        };
        asked(&mut stage, &desc, rule);
    }
}

const DEPTH: DepthState = DepthState {
    format: TextureFormat::Depth32Float,
    write: true,
    compare: CompareFunction::Less,
    bias: 0,
    bias_slope_scale: 0.0,
    bias_clamp: 0.0,
};

#[test]
fn a_depth_format_as_a_colour_target_and_a_colour_as_a_depth_are_refused() {
    let mut stage = Stage::new();
    let color = RenderPipelineDesc {
        color_targets: &[ColorTarget {
            format: TextureFormat::Depth32Float,
            ..COLOR
        }],
        ..stage.pipeline_desc(&[], &[])
    };
    let depth = RenderPipelineDesc {
        depth: Some(DepthState {
            format: TextureFormat::R32Float,
            ..DEPTH
        }),
        ..stage.pipeline_desc(&[], &[])
    };
    for desc in [color, depth] {
        asked(&mut stage, &desc, Some(Rule::PipelineFormats));
    }
}

#[test]
fn a_pipeline_of_2_samples_is_refused() {
    let mut stage = Stage::new();
    let desc = RenderPipelineDesc {
        samples: 2,
        ..stage.pipeline_desc(&[], &[])
    };
    asked(&mut stage, &desc, Some(Rule::PipelineSamples));
}

#[test]
fn a_pipeline_of_no_target_is_refused_and_targets_without_a_fragment_stage_are_none() {
    let mut stage = Stage::new();
    let desc = RenderPipelineDesc {
        fragment_entry: None,
        ..stage.pipeline_desc(&[], &[])
    };
    asked(&mut stage, &desc, Some(Rule::PipelineNoTarget));
    let desc = RenderPipelineDesc {
        depth: Some(DEPTH),
        ..desc
    };
    asked(&mut stage, &desc, None);
}

#[test]
fn blending_a_32_bit_float_is_refused() {
    let mut stage = Stage::new();
    let blend = Blend {
        color_src: BlendFactor::One,
        color_dst: BlendFactor::One,
        alpha_src: BlendFactor::One,
        alpha_dst: BlendFactor::One,
    };
    for (format, rule) in [
        (TextureFormat::R32Float, Some(Rule::BlendFormat)),
        (TextureFormat::Rgba16Float, None),
    ] {
        let desc = RenderPipelineDesc {
            color_targets: &[ColorTarget {
                format,
                blend: Some(blend),
                write_mask: 0xF,
            }],
            ..stage.pipeline_desc(&[], &[])
        };
        asked(&mut stage, &desc, rule);
    }
}

#[test]
fn a_write_mask_past_its_four_bits_is_refused() {
    let mut stage = Stage::new();
    let desc = RenderPipelineDesc {
        color_targets: &[ColorTarget {
            write_mask: 0x10,
            ..COLOR
        }],
        ..stage.pipeline_desc(&[], &[])
    };
    asked(&mut stage, &desc, Some(Rule::WriteMask));
}

#[test]
fn a_depth_bias_of_lines_is_refused() {
    let mut stage = Stage::new();
    let desc = RenderPipelineDesc {
        depth: Some(DepthState { bias: 1, ..DEPTH }),
        ..stage.pipeline_desc(&[], &[])
    };
    asked(&mut stage, &desc, None);
    let desc = RenderPipelineDesc {
        topology: Topology::LineList,
        ..desc
    };
    asked(&mut stage, &desc, Some(Rule::DepthBiasTopology));
}

#[test]
fn an_indexed_draw_of_a_strip_is_refused() {
    let mut stage = Stage::new();
    let desc = RenderPipelineDesc {
        topology: Topology::TriangleStrip,
        ..stage.pipeline_desc(&[], &[])
    };
    let pipeline = stage.device.render_pipeline_request(&desc).unwrap();
    stage.device.poll();
    let buffer = stage.buffer(64, render_device::buffer_usage::INDEX);
    let bound = [
        PassCommand::SetPipeline(pipeline),
        PassCommand::SetIndexBuffer {
            buffer,
            format: IndexFormat::Uint16,
            offset: 0,
            size: 0,
        },
    ];
    stage.draw(&[bound[0], bound[1], crate::DRAW]).unwrap();
    refused!(
        stage.device,
        Rule::StripIndexFormat,
        stage.draw(&[
            bound[0],
            bound[1],
            PassCommand::DrawIndexed {
                first_index: 0,
                index_count: 3,
                base_vertex: 0,
                first_instance: 0,
                instance_count: 1,
            },
        ])
    );
}

#[test]
fn a_pass_of_other_formats_than_its_pipeline_is_refused() {
    let mut stage = Stage::new();
    let desc = RenderPipelineDesc {
        color_targets: &[ColorTarget {
            format: TextureFormat::R8Unorm,
            ..COLOR
        }],
        ..stage.pipeline_desc(&[], &[])
    };
    let pipeline = stage.device.render_pipeline_request(&desc).unwrap();
    refused!(
        stage.device,
        Rule::PipelineNotReady,
        stage.draw(&[PassCommand::SetPipeline(pipeline)])
    );
    stage.device.poll();
    refused!(
        stage.device,
        Rule::PipelineTargets,
        stage.draw(&[PassCommand::SetPipeline(pipeline)])
    );
}

/// A module of a vertex stage `vs` that takes and gives what the bodies of two structures say, and a fragment stage
/// `fs` that takes a third's.
fn module(stage: &mut Stage, takes: &str, gives: &str, reads: &str) {
    let text = format!(
        "// a comment: struct Fake {{ @location(9) no: f32 }}
        struct In {{ @builtin(instance_index) which: u32, {takes} }}
        /* and /* another */ @location(8) */
        struct Out {{ @builtin(position) position: vec4f, {gives} }}
        struct Read {{ @builtin(position) at: vec4f, {reads} }}
        @group(0) @binding(0) var<storage, read> list: array<vec4f, 4>;
        @vertex fn vs(@builtin(vertex_index) at: u32, in: In) -> Out {{ return Out(); }}
        @fragment fn fs(in: Read) -> @location(0) vec4f {{ return vec4f(); }}"
    );
    let desc = render_device::ShaderDesc {
        label: "module",
        wgsl: &text,
    };
    stage.shader = stage.device.shader_create(&desc).unwrap();
}

/// `count` members at locations from `first`.
fn members(first: u32, count: u32) -> String {
    (first..first + count)
        .map(|at| format!("@location({at}) @interpolate(flat) v{at}: vec2<f32>, "))
        .collect()
}

#[test]
fn a_pipeline_that_names_an_entry_point_its_module_has_not_is_refused() {
    let mut stage = Stage::new();
    module(&mut stage, "", "", "");
    let desc = stage.pipeline_desc(&[], &[]);
    asked(&mut stage, &desc, None);
    let desc = RenderPipelineDesc {
        vertex_entry: "fs", // one of another stage
        ..desc
    };
    asked(&mut stage, &desc, Some(Rule::EntryPoint));
}

#[test]
fn a_vertex_stage_that_reads_a_location_no_buffer_has_is_refused() {
    let mut stage = Stage::new();
    module(&mut stage, &members(0, 2), "", "");
    let three = [at(0, 0), at(1, 4), at(2, 8)];
    let buffers = [stream(&three)];
    let desc = stage.pipeline_desc(&[], &buffers);
    asked(&mut stage, &desc, None);
    let buffers = [stream(&three[..1])];
    let desc = stage.pipeline_desc(&[], &buffers);
    asked(&mut stage, &desc, Some(Rule::VertexInputs));
}

#[test]
fn more_than_16_variables_between_the_stages_are_refused() {
    let facing = "@builtin(front_facing) front: bool, ";
    for (gives, reads, rule) in [
        (members(0, 16), String::new(), None),
        (
            members(1, 16),
            String::new(),
            Some(Rule::InterStageVariables),
        ),
        (
            members(0, 17),
            String::new(),
            Some(Rule::InterStageVariables),
        ),
        // a built-in input of the fragment's takes one's place
        (members(0, 16), facing.to_owned() + &members(0, 15), None),
        (
            members(0, 16),
            facing.to_owned() + &members(0, 16),
            Some(Rule::InterStageVariables),
        ),
    ] {
        let mut stage = Stage::new();
        module(&mut stage, "", &gives, &reads);
        let desc = stage.pipeline_desc(&[], &[]);
        asked(&mut stage, &desc, rule);
    }
}

#[test]
fn a_fragment_stage_that_reads_what_the_vertex_stage_does_not_give_is_refused() {
    let mut stage = Stage::new();
    module(&mut stage, "", &members(0, 2), &members(1, 2));
    let desc = stage.pipeline_desc(&[], &[]);
    asked(&mut stage, &desc, Some(Rule::InterStageMatch));
}

#[test]
fn a_target_the_fragment_stage_gives_no_colour_for_is_refused_unless_it_is_not_written() {
    let mut stage = Stage::new();
    module(&mut stage, "", "", "");
    let unwritten = ColorTarget {
        write_mask: 0,
        ..COLOR
    };
    let (written, half) = ([COLOR, COLOR], [COLOR, unwritten]);
    for (targets, rule) in [(written, Some(Rule::FragmentOutputs)), (half, None)] {
        let desc = RenderPipelineDesc {
            color_targets: &targets,
            ..stage.pipeline_desc(&[], &[])
        };
        asked(&mut stage, &desc, rule);
    }
}
