//! Bind group layouts from one table: the declarations written from it, a variant's entries, the table's checks, and
//! the floor's count (a variant past WebGPU's defaults is refused, as `architecture.md`'s CI step asks).

use render_shader::layout::{
    stage, BindingDecl, BindingType, Dimension, Layout, LayoutError, Limits, SampleType,
    SamplerKind, StageCounts,
};

const fn decl(
    group: u32,
    binding: u32,
    name: &'static str,
    ty: BindingType,
    feature: Option<&'static str>,
) -> BindingDecl {
    BindingDecl {
        group,
        binding,
        name,
        ty,
        visibility: stage::FRAGMENT,
        feature,
    }
}

const TEX: BindingType = BindingType::Texture {
    sample: SampleType::Float { filterable: true },
    dimension: Dimension::D2,
    multisampled: false,
};

static SMALL: [BindingDecl; 7] = [
    decl(
        0,
        0,
        "view",
        BindingType::Uniform {
            ty: "View",
            min_size: 16,
        },
        None,
    ),
    decl(
        0,
        1,
        "lights",
        BindingType::Storage {
            ty: "array<Light>",
            read_only: true,
            min_size: 0,
        },
        None,
    ),
    decl(1, 0, "albedo", TEX, Some("MAP")),
    decl(
        1,
        1,
        "albedo_sampler",
        BindingType::Sampler(SamplerKind::Filtering),
        Some("MAP"),
    ),
    decl(
        3,
        0,
        "shadow",
        BindingType::Texture {
            sample: SampleType::Depth,
            dimension: Dimension::D2Array,
            multisampled: false,
        },
        None,
    ),
    decl(
        3,
        1,
        "shadow_sampler",
        BindingType::Sampler(SamplerKind::Comparison),
        None,
    ),
    decl(
        3,
        2,
        "grid",
        BindingType::Texture {
            sample: SampleType::Uint,
            dimension: Dimension::D3,
            multisampled: false,
        },
        None,
    ),
];

#[test]
fn the_declarations_are_written_from_the_table() {
    let layout = Layout::new(&SMALL).unwrap();
    let text = layout.wgsl();
    let lines: Vec<&str> = text.lines().skip(1).collect();
    assert_eq!(
        lines,
        [
            "@group(0) @binding(0) var<uniform> view: View;",
            "@group(0) @binding(1) var<storage, read> lights: array<Light>;",
            "#ifdef MAP",
            "@group(1) @binding(0) var albedo: texture_2d<f32>;",
            "#endif",
            "#ifdef MAP",
            "@group(1) @binding(1) var albedo_sampler: sampler;",
            "#endif",
            "@group(3) @binding(0) var shadow: texture_depth_2d_array;",
            "@group(3) @binding(1) var shadow_sampler: sampler_comparison;",
            "@group(3) @binding(2) var grid: texture_3d<u32>;",
        ]
    );
    assert_eq!(text, layout.wgsl(), "the same table gives the same bytes");
    assert_eq!(layout.struct_names().collect::<Vec<_>>(), ["View", "Light"]);
}

#[test]
fn a_variant_has_the_entries_its_features_turn_on() {
    let layout = Layout::new(&SMALL).unwrap();
    let without: Vec<(u32, u32)> = layout
        .entries(|_| false)
        .map(|e| (e.group, e.binding))
        .collect();
    assert_eq!(without, [(0, 0), (0, 1), (3, 0), (3, 1), (3, 2)]);
    let with: Vec<(u32, u32)> = layout
        .entries(|f| f == "MAP")
        .map(|e| (e.group, e.binding))
        .collect();
    assert_eq!(
        with,
        [(0, 0), (0, 1), (1, 0), (1, 1), (3, 0), (3, 1), (3, 2)]
    );
    assert_eq!(
        layout.stage_counts(stage::FRAGMENT, |f| f == "MAP"),
        StageCounts {
            uniform_buffers: 1,
            storage_buffers: 1,
            sampled_textures: 3,
            samplers: 2
        }
    );
    assert_eq!(
        layout.stage_counts(stage::VERTEX, |_| true),
        StageCounts::default()
    );
}

#[test]
fn a_bad_table_is_refused() {
    static TWICE: [BindingDecl; 2] = [decl(0, 0, "a", TEX, None), decl(0, 0, "b", TEX, None)];
    assert_eq!(
        Layout::new(&TWICE),
        Err(LayoutError::DuplicateBinding {
            group: 0,
            binding: 0
        })
    );
    static SAME_NAME: [BindingDecl; 2] = [decl(0, 0, "a", TEX, None), decl(0, 1, "a", TEX, None)];
    assert_eq!(
        Layout::new(&SAME_NAME),
        Err(LayoutError::DuplicateName("a"))
    );
    static HIGH: [BindingDecl; 1] = [decl(4, 0, "a", TEX, None)];
    assert_eq!(
        Layout::new(&HIGH),
        Err(LayoutError::GroupTooHigh {
            name: "a",
            group: 4
        })
    );
    static NO_STAGE: [BindingDecl; 1] = [BindingDecl {
        visibility: 0,
        ..decl(0, 0, "a", TEX, None)
    }];
    assert_eq!(Layout::new(&NO_STAGE), Err(LayoutError::NoStage("a")));
    static BAD: [BindingDecl; 1] = [decl(0, 0, "a b", TEX, None)];
    assert_eq!(Layout::new(&BAD), Err(LayoutError::BadName("a b")));
    static BAD_TYPE: [BindingDecl; 1] = [decl(
        0,
        0,
        "a",
        BindingType::Uniform {
            ty: "array<X",
            min_size: 0,
        },
        None,
    )];
    assert_eq!(Layout::new(&BAD_TYPE), Err(LayoutError::BadName("array<X")));
    static BAD_FEATURE: [BindingDecl; 1] = [decl(0, 0, "a", TEX, Some("NOT-A-DEFINE"))];
    assert_eq!(
        Layout::new(&BAD_FEATURE),
        Err(LayoutError::BadName("NOT-A-DEFINE"))
    );
}

/// Seventeen textures a stage, the last behind a feature: within the floor without it, past it with it.
static MANY: [BindingDecl; 17] = {
    const NAMES: [&str; 17] = [
        "t0", "t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9", "t10", "t11", "t12", "t13",
        "t14", "t15", "t16",
    ];
    let mut out = [decl(1, 0, "t0", TEX, None); 17];
    let mut i = 0;
    while i < 17 {
        out[i] = decl(
            1,
            i as u32,
            NAMES[i],
            TEX,
            if i == 16 { Some("RICH") } else { None },
        );
        i += 1;
    }
    out
};

#[test]
fn a_variant_past_the_floor_is_refused() {
    let layout = Layout::new(&MANY).unwrap();
    assert_eq!(layout.check_limits(&Limits::FLOOR, |_| false), Ok(()));
    assert_eq!(
        layout.check_limits(&Limits::FLOOR, |f| f == "RICH"),
        Err(LayoutError::OverLimit {
            stage: stage::FRAGMENT,
            what: "sampled textures",
            count: 17,
            limit: 16
        })
    );
    let roomy = Limits {
        max_sampled_textures_per_shader_stage: 24,
        ..Limits::FLOOR
    };
    assert_eq!(layout.check_limits(&roomy, |_| true), Ok(()));
}
