//! The composer's worked example (`native/render/shaders/composer/`) as a shader definition, and naga's check, shared
//! by the variant tests.

#![allow(dead_code)]

use naga::valid::{Capabilities, ValidationFlags, Validator};
use naga::Module;
use render_shader::chunk::Chunk;
use render_shader::key::FeatureTable;
use render_shader::layout::{
    stage, BindingDecl, BindingType, Dimension, Layout, SampleType, SamplerKind,
};
use render_shader::variant::ShaderDef;

pub const LIT: &str = include_str!("../../../../shaders/composer/lit.wgsl");
pub const SCENE: &str = include_str!("../../../../shaders/composer/scene.wgsl");
pub const BRDF: &str = include_str!("../../../../shaders/composer/brdf.wgsl");

/// The example's shader id.
pub const SHADER: u32 = 1;

pub const FEATURES: &[&str] = &["UV", "BASE_COLOUR_MAP", "NORMAL_MAP", "CUTOUT", "SHADOWS"];

const VF: u32 = stage::VERTEX | stage::FRAGMENT;
const F: u32 = stage::FRAGMENT;

const fn texture_2d() -> BindingType {
    BindingType::Texture {
        sample: SampleType::Float { filterable: true },
        dimension: Dimension::D2,
        multisampled: false,
    }
}

const fn decl(
    group: u32,
    binding: u32,
    name: &'static str,
    ty: BindingType,
    visibility: u32,
    feature: Option<&'static str>,
) -> BindingDecl {
    BindingDecl {
        group,
        binding,
        name,
        ty,
        visibility,
        feature,
    }
}

/// The example's bindings: groups by change rate (section 6.5).
pub static BINDINGS: [BindingDecl; 10] = [
    decl(
        0,
        0,
        "view",
        BindingType::Uniform {
            ty: "View",
            min_size: 144,
        },
        VF,
        None,
    ),
    decl(
        0,
        1,
        "lights",
        BindingType::Storage {
            ty: "array<Light>",
            read_only: true,
            min_size: 32,
        },
        F,
        None,
    ),
    decl(
        1,
        0,
        "material",
        BindingType::Uniform {
            ty: "Material",
            min_size: 80,
        },
        VF,
        None,
    ),
    decl(
        1,
        1,
        "base_colour_texture",
        texture_2d(),
        F,
        Some("BASE_COLOUR_MAP"),
    ),
    decl(
        1,
        2,
        "base_colour_sampler",
        BindingType::Sampler(SamplerKind::Filtering),
        F,
        Some("BASE_COLOUR_MAP"),
    ),
    decl(1, 3, "normal_texture", texture_2d(), F, Some("NORMAL_MAP")),
    decl(
        1,
        4,
        "normal_sampler",
        BindingType::Sampler(SamplerKind::Filtering),
        F,
        Some("NORMAL_MAP"),
    ),
    decl(
        2,
        0,
        "instances",
        BindingType::Storage {
            ty: "array<Instance>",
            read_only: true,
            min_size: 64,
        },
        stage::VERTEX,
        None,
    ),
    decl(
        3,
        0,
        "shadow_map",
        BindingType::Texture {
            sample: SampleType::Depth,
            dimension: Dimension::D2,
            multisampled: false,
        },
        F,
        Some("SHADOWS"),
    ),
    decl(
        3,
        1,
        "shadow_sampler",
        BindingType::Sampler(SamplerKind::Comparison),
        F,
        Some("SHADOWS"),
    ),
];

pub const TEMPLATE_INPUTS: &[&str] = &[
    "view",
    "lights",
    "material",
    "instances",
    "base_colour_texture",
    "base_colour_sampler",
    "normal_texture",
    "normal_sampler",
    "shadow_map",
    "shadow_sampler",
    "VertexCtx",
    "SHADING_MODEL_DEFAULT",
    "d_ggx",
    "v_smith_ggx",
    "f_schlick",
    "PI",
];

pub const TEMPLATE_OUTPUTS: &[&str] = &[
    "VertexIn",
    "VertexOut",
    "vertex_main",
    "perturb_normal",
    "shadow_term",
    "to_gbuffer",
    "fragment_main",
];

pub fn template() -> Chunk {
    Chunk::new("composer/lit", LIT, TEMPLATE_INPUTS, TEMPLATE_OUTPUTS)
}

pub fn chunks() -> Vec<Chunk> {
    vec![
        Chunk::new(
            "composer/scene",
            SCENE,
            &[],
            &["View", "Light", "Material", "Instance"],
        ),
        Chunk::new(
            "composer/brdf",
            BRDF,
            &[],
            &["PI", "d_ggx", "v_smith_ggx", "f_schlick"],
        ),
    ]
}

pub fn def() -> ShaderDef {
    ShaderDef::new(
        "lit",
        SHADER,
        template(),
        chunks(),
        FeatureTable::new(FEATURES).unwrap(),
        Layout::new(&BINDINGS).unwrap(),
    )
    .unwrap_or_else(|e| panic!("{e}"))
}

/// Parse, then validate with every check and every capability on.
pub fn validated(name: &str, text: &str) -> Module {
    let module = naga::front::wgsl::parse_str(text)
        .unwrap_or_else(|e| panic!("{name}: {}\n{text}", e.emit_to_string(text)));
    Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(&module)
        .unwrap_or_else(|e| panic!("{name}: {e:?}"));
    module
}
