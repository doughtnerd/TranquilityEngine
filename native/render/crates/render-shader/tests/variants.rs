//! Task D2's acceptance, the variants' half: every variant of the worked example (`shaders/composer/`) composes and
//! validates with naga, with and without contributions; each declares exactly the bindings its layout entries say
//! (one source of truth); the same key gives byte-identical text; contributions land at their markers in layer, then
//! owner, order, with the line map naming their source; and the cache finds a composed variant without allocating.

mod common;

use std::alloc::{GlobalAlloc, Layout as AllocLayout, System};
use std::cell::Cell;

use common::{def, validated, FEATURES, SHADER};
use naga::{AddressSpace, ImageClass, ImageDimension, Module, StorageAccess, TypeInner};
use render_shader::fill::{Contribution, FillError};
use render_shader::key::{KeyError, ShaderKey};
use render_shader::layout::{BindingType, Dimension, LayoutEntry, SampleType, SamplerKind};
use render_shader::text_hash;
use render_shader::variant::{VariantCache, VariantError};

// ---- an allocation counter for this thread (the cache's "allocates nothing") ----

struct Counting;

thread_local! {
    static ALLOCATIONS: Cell<usize> = const { Cell::new(0) };
}

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: AllocLayout) -> *mut u8 {
        ALLOCATIONS.with(|c| c.set(c.get() + 1));
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: AllocLayout) {
        unsafe { System.dealloc(ptr, layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: AllocLayout, new_size: usize) -> *mut u8 {
        ALLOCATIONS.with(|c| c.set(c.get() + 1));
        unsafe { System.realloc(ptr, layout, new_size) }
    }
}

#[global_allocator]
static GLOBAL: Counting = Counting;

fn allocations() -> usize {
    ALLOCATIONS.with(|c| c.get())
}

// ---- the contributions the tests place ----

const TINT: Contribution<'static> = Contribution {
    owner: "tint",
    slot: "albedoBlock",
    wgsl: "surface.albedo *= vec3f(1.0, 0.5, 0.5);",
    reads: &["albedo"],
    layer: 0,
    source: "plugins/tint.wgsl",
    line: 10,
};

const WIND: Contribution<'static> = Contribution {
    owner: "wind",
    slot: "vertex.world",
    wgsl: "let sway = sin(vertex.pos_world.x) * 0.1;\nvertex.pos_world.y += sway;",
    reads: &["pos_world"],
    layer: 0,
    source: "plugins/wind.wgsl",
    line: 3,
};

const HAIR_SHADOW: Contribution<'static> = Contribution {
    owner: "hair",
    slot: "lightShadow",
    wgsl: "if gbuffer.shading_model == SHADING_MODEL_HAIR {\n    light.shadow = mix(light.shadow, 1.0, gbuffer.params[0].x);\n}",
    reads: &["shading_model", "params", "shadow"],
    layer: 0,
    source: "plugins/hair.wgsl",
    line: 20,
};

const SOFT_CUT: Contribution<'static> = Contribution {
    owner: "soft-cut",
    slot: "alphaTestCutoff",
    wgsl: "return value * 0.5;",
    reads: &[],
    layer: 0,
    source: "plugins/softcut.wgsl",
    line: 1,
};

const HELPERS: Contribution<'static> = Contribution {
    owner: "tint",
    slot: "fragment.definitions",
    wgsl: "fn tint_amount() -> f32 {\n    return 0.5;\n}",
    reads: &[],
    layer: 0,
    source: "plugins/tint.wgsl",
    line: 1,
};

const ALL: [Contribution<'static>; 5] = [TINT, WIND, HAIR_SHADOW, SOFT_CUT, HELPERS];

// ---- naga's bindings, compared with the layout entries ----

/// What naga says a global binding holds, in the layout's terms.
fn naga_binding(module: &Module, space: AddressSpace, ty: naga::Handle<naga::Type>) -> BindingType {
    match space {
        AddressSpace::Uniform => BindingType::Uniform {
            ty: "",
            min_size: 0,
        },
        AddressSpace::Storage { access } => BindingType::Storage {
            ty: "",
            read_only: !access.contains(StorageAccess::STORE),
            min_size: 0,
        },
        AddressSpace::Handle => match module.types[ty].inner {
            TypeInner::Sampler { comparison } => BindingType::Sampler(if comparison {
                SamplerKind::Comparison
            } else {
                SamplerKind::Filtering
            }),
            TypeInner::Image {
                dim,
                arrayed,
                class,
            } => {
                let dimension = match (dim, arrayed) {
                    (ImageDimension::D2, false) => Dimension::D2,
                    (ImageDimension::D2, true) => Dimension::D2Array,
                    (ImageDimension::Cube, false) => Dimension::Cube,
                    (ImageDimension::Cube, true) => Dimension::CubeArray,
                    (ImageDimension::D3, _) => Dimension::D3,
                    other => panic!("a dimension the layout has no name for: {other:?}"),
                };
                let (sample, multisampled) = match class {
                    ImageClass::Depth { multi } => (SampleType::Depth, multi),
                    ImageClass::Sampled { kind, multi } => (
                        match kind {
                            naga::ScalarKind::Uint => SampleType::Uint,
                            naga::ScalarKind::Sint => SampleType::Sint,
                            _ => SampleType::Float { filterable: true },
                        },
                        multi,
                    ),
                    other => panic!("an image class the layout has no name for: {other:?}"),
                };
                BindingType::Texture {
                    sample,
                    dimension,
                    multisampled,
                }
            }
            ref other => panic!("a handle the layout has no name for: {other:?}"),
        },
        other => panic!("a binding in {other:?}"),
    }
}

/// The entry's kind without what naga cannot see (a buffer's struct name and size; a sampler's filtering, which is
/// the layout's choice).
fn comparable(ty: BindingType) -> BindingType {
    match ty {
        BindingType::Uniform { .. } => BindingType::Uniform {
            ty: "",
            min_size: 0,
        },
        BindingType::Storage { read_only, .. } => BindingType::Storage {
            ty: "",
            read_only,
            min_size: 0,
        },
        BindingType::Sampler(SamplerKind::NonFiltering) => {
            BindingType::Sampler(SamplerKind::Filtering)
        }
        other => other,
    }
}

fn naga_bindings(module: &Module) -> Vec<(u32, u32, BindingType)> {
    let mut out: Vec<(u32, u32, BindingType)> = module
        .global_variables
        .iter()
        .filter_map(|(_, var)| {
            let b = var.binding.as_ref()?;
            Some((b.group, b.binding, naga_binding(module, var.space, var.ty)))
        })
        .collect();
    out.sort_by_key(|(g, b, _)| (*g, *b));
    out
}

fn entry_bindings(entries: &[LayoutEntry]) -> Vec<(u32, u32, BindingType)> {
    let mut out: Vec<(u32, u32, BindingType)> = entries
        .iter()
        .map(|e| (e.group, e.binding, comparable(e.ty)))
        .collect();
    out.sort_by_key(|(g, b, _)| (*g, *b));
    out
}

// ---- the tests ----

#[test]
fn every_variant_composes_validates_and_binds_what_its_layout_says() {
    let def = def();
    let mut checked = 0;
    for key in def.features().every_key(SHADER, FEATURES.len() as u32) {
        for contributions in [&[][..], &ALL[..]] {
            let name = format!("{key:?} with {} contributions", contributions.len());
            let variant = def
                .compose(&key, contributions)
                .unwrap_or_else(|e| panic!("{name}: {e}"));
            let module = validated(&name, variant.text());
            assert_eq!(
                naga_bindings(&module),
                entry_bindings(variant.entries()),
                "{name}: the declared bindings are the layout's entries"
            );
            for entry in ["vertex_main", "fragment_main"] {
                assert!(
                    module.entry_points.iter().any(|e| e.name == entry),
                    "{name}: no {entry}"
                );
            }
            checked += 1;
        }
    }
    assert_eq!(checked, 64, "32 variants, each bare and with contributions");
}

#[test]
fn the_same_key_gives_the_same_bytes() {
    let a = def();
    let b = def();
    let one = a
        .features()
        .key(SHADER, &["SHADOWS", "UV", "BASE_COLOUR_MAP"])
        .unwrap();
    let other = b
        .features()
        .key(SHADER, &["BASE_COLOUR_MAP", "SHADOWS", "UV"])
        .unwrap();
    assert_eq!(one, other, "the order of the names does not change the key");
    let x = a.compose(&one, &ALL).unwrap();
    let y = b.compose(&other, &ALL).unwrap();
    assert_eq!(x.text(), y.text());
    assert_eq!(x.hash(), y.hash());
    assert_eq!(x.hash(), text_hash(x.text()));
    // and another key gives other bytes
    let z = a.compose(&ShaderKey::new(SHADER), &ALL).unwrap();
    assert_ne!(x.hash(), z.hash());
}

#[test]
fn a_variant_includes_what_its_template_needs_in_a_fixed_order() {
    let def = def();
    let included: Vec<&str> = def.included().collect();
    // the template's inputs in order, depth first: `view` is the bindings', which need the scene's structs first
    assert_eq!(
        included,
        [
            "composer/scene",
            "composer/bindings",
            "composer/contexts",
            "composer/shading_models",
            "composer/brdf",
            "composer/lit"
        ]
    );
}

#[test]
fn a_variant_without_contributions_keeps_its_markers_and_adds_no_function() {
    let def = def();
    let variant = def.compose(&ShaderKey::new(SHADER), &[]).unwrap();
    assert!(variant.text().contains("    //@slot albedoBlock\n"));
    assert!(!variant.text().contains("__"));
}

#[test]
fn contributions_land_at_their_markers_with_their_source_lines() {
    let def = def();
    let key = def.features().key(SHADER, &["CUTOUT"]).unwrap();
    let variant = def.compose(&key, &ALL).unwrap();
    let text = variant.text();
    let lines: Vec<&str> = text.lines().collect();
    let at = |needle: &str| {
        lines
            .iter()
            .position(|l| *l == needle)
            .unwrap_or_else(|| panic!("no line `{needle}` in\n{text}"))
    };
    // the call follows its marker, at its indentation
    assert_eq!(
        at("    tint__albedoBlock(&surface);"),
        at("    //@slot albedoBlock") + 1
    );
    assert_eq!(
        at("    wind__vertex_world(&vertex);"),
        at("    //@slot vertex.world") + 1
    );
    assert_eq!(
        at("        hair__lightShadow(&gbuffer, &pixel, &light);"),
        at("        //@slot lightShadow") + 1
    );
    assert_eq!(
        at("    cutoff = soft_cut__alphaTestCutoff(&surface, cutoff);"),
        at("    //@slot alphaTestCutoff") + 1
    );
    // the functions are at module scope, after the template
    let template_end = at("    return vec4f(colour, surface.alpha);");
    let function = at("fn tint__albedoBlock(surface: ptr<function, SurfaceCtx>) {");
    assert!(function > template_end);
    assert!(lines.contains(&"fn tint_amount() -> f32 {"));
    assert!(lines.contains(
        &"fn soft_cut__alphaTestCutoff(surface: ptr<function, SurfaceCtx>, value: f32) -> f32 {"
    ));
    // the line map names the contributor's file and line, for the body and the call
    let body = at("    vertex.pos_world.y += sway;") as u32 + 1;
    let source = variant.source_line(body).unwrap();
    assert_eq!((source.module, source.line), ("plugins/wind.wgsl", 4));
    let call = at("    tint__albedoBlock(&surface);") as u32 + 1;
    let source = variant.source_line(call).unwrap();
    assert_eq!((source.module, source.line), ("plugins/tint.wgsl", 10));
    // and a template line still names the template
    let source = variant.source_line(template_end as u32 + 1).unwrap();
    assert_eq!(source.module, "composer/lit");
    assert_eq!(
        common::LIT.lines().nth(source.line as usize - 1).unwrap(),
        "    return vec4f(colour, surface.alpha);"
    );
}

#[test]
fn a_slot_whose_branch_is_not_taken_gets_nothing() {
    let def = def();
    let bare = def.compose(&ShaderKey::new(SHADER), &[SOFT_CUT]).unwrap();
    assert!(
        !bare.text().contains("soft_cut__"),
        "no CUTOUT: no marker, no function"
    );
    let cut = def
        .compose(
            &def.features().key(SHADER, &["CUTOUT"]).unwrap(),
            &[SOFT_CUT],
        )
        .unwrap();
    assert!(cut.text().contains("soft_cut__alphaTestCutoff"));
}

#[test]
fn calls_follow_layer_then_the_given_order() {
    let def = def();
    let a = Contribution::new("a", "albedoBlock", "surface.albedo *= 0.5;", &["albedo"]);
    let b = Contribution::new(
        "b",
        "albedoBlock",
        "surface.albedo += vec3f(0.1);",
        &["albedo"],
    );
    let calls = |contributions: &[Contribution<'_>]| -> Vec<String> {
        let v = def.compose(&ShaderKey::new(SHADER), contributions).unwrap();
        validated("layers", v.text());
        v.text()
            .lines()
            .filter(|l| l.ends_with("__albedoBlock(&surface);"))
            .map(|l| l.trim().to_owned())
            .collect()
    };
    assert_eq!(
        calls(&[a, b]),
        ["a__albedoBlock(&surface);", "b__albedoBlock(&surface);"]
    );
    assert_eq!(
        calls(&[b, a]),
        ["b__albedoBlock(&surface);", "a__albedoBlock(&surface);"]
    );
    let a_later = Contribution { layer: 1, ..a };
    assert_eq!(
        calls(&[a_later, b]),
        ["b__albedoBlock(&surface);", "a__albedoBlock(&surface);"]
    );
}

#[test]
fn a_lighting_contribution_reads_only_what_a_gbuffer_holds() {
    let def = def();
    let key = ShaderKey::new(SHADER);
    // `ndv` is the surface's, not the G-buffer's
    let outside = Contribution::new("skin", "directDiffuse", "totals.diffuse *= 1.0;", &["ndv"]);
    assert!(matches!(
        def.compose(&key, &[outside]),
        Err(VariantError::Fill(FillError::ReadsOutside { ref name, .. })) if name == "ndv"
    ));
    // reading a field without listing it
    let unlisted = Contribution::new(
        "skin",
        "directDiffuse",
        "totals.diffuse *= gbuffer.occlusion;",
        &["diffuse"],
    );
    assert!(matches!(
        def.compose(&key, &[unlisted]),
        Err(VariantError::Fill(FillError::UnlistedRead { ref name, .. })) if name == "occlusion"
    ));
    let listed = Contribution::new(
        "skin",
        "directDiffuse",
        "totals.diffuse *= gbuffer.occlusion;",
        &["diffuse", "occlusion"],
    );
    let variant = def.compose(&key, &[listed]).unwrap();
    validated("listed", variant.text());
}

#[test]
fn a_key_with_a_bit_the_table_lacks_or_of_another_shader_is_refused() {
    let def = def();
    let key = ShaderKey::new(SHADER).with_bit(FEATURES.len() as u32);
    assert_eq!(
        def.compose(&key, &[]),
        Err(VariantError::Key(KeyError::UnknownBit(
            FEATURES.len() as u32
        )))
    );
    assert_eq!(
        def.compose(&ShaderKey::new(SHADER + 1), &[]),
        Err(VariantError::WrongShader {
            key: SHADER + 1,
            def: SHADER
        })
    );
}

#[test]
fn the_cache_composes_once_and_finds_without_allocating() {
    let def = def();
    let mut cache = VariantCache::with_capacity(64);
    let keys: Vec<ShaderKey> = def
        .features()
        .every_key(SHADER, FEATURES.len() as u32)
        .collect();
    for key in &keys {
        cache.get_or_compose(&def, key, &ALL).unwrap();
    }
    assert_eq!(cache.len(), 32);
    // a second ask composes nothing: the same text, and no allocation
    let before = allocations();
    let mut bytes = 0;
    for key in &keys {
        bytes += cache.get(key).unwrap().text().len();
        bytes += cache.get_or_compose(&def, key, &ALL).unwrap().text().len();
    }
    assert_eq!(
        allocations(),
        before,
        "finding composed variants allocates nothing"
    );
    assert!(bytes > 0);
    for key in &keys {
        assert_eq!(
            cache.get(key).unwrap().text(),
            def.compose(key, &ALL).unwrap().text()
        );
        assert_eq!(cache.get(key).unwrap().key(), key);
    }
    assert!(cache.get(&ShaderKey::new(SHADER + 1)).is_none());
    // a reloaded module drops the variants that used it
    assert_eq!(cache.drop_module("plugins/hair.wgsl"), 32);
    assert!(cache.is_empty());
}
