//! Task D18′ (milestone CM3, wave 2): the geometry halves of the hair, skin and eye shading models, as the engine
//! registers them (`src/engine/render/core/frame/hairSkinEyeWgsl.ts`; the copies here, in
//! `testdata/shaders/hair-skin-eye/`, are kept equal to it by `hairSkinEye.test.ts`). Each composes into the frame's
//! four templates with every set of its keywords, over the variants of the meshes that draw with it, and naga validates
//! every text; the colour and geometry templates hold each model's code, the casters none of it.

mod common;

use std::path::PathBuf;

use render_shader::context::ShadingModel;
use render_shader::fill::Contribution;
use render_shader::frame::{
    Code, Request, Shader, Shaders, Template, CASTER, COLOUR, GEOMETRY, LOCAL_CASTER, WORD_KEYWORDS,
};
use render_shader::geometry::GeometryVariant as V;
use render_shader::key::ShaderKey;
use render_shader::kind::Hooks;
use render_shader::own::{Field, Own, ValueType, VALUE_TYPES};
use render_shader::Define;

use common::validated;

/// A golden file: the shader's id, its keywords and its values, and its code slot by slot.
struct Golden {
    name: &'static str,
    model: ShadingModel,
    id: u32,
    keywords: Vec<String>,
    values: Vec<(String, ValueType)>,
    code: Vec<(String, String)>,
}

fn golden(name: &'static str, model: ShadingModel) -> Golden {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../testdata/shaders/hair-skin-eye")
        .join(format!("{name}.txt"));
    let text = std::fs::read_to_string(&path)
        .expect("the goldens (npx vitest run src/engine/render/core/frame/hairSkinEye.test.ts -u)")
        .replace("\r\n", "\n");
    let mut parts = text.split("//@@ ");
    let mut head = parts.next().unwrap().lines();
    let id = head.next().unwrap().split(' ').nth(1).unwrap().parse().unwrap();
    let keywords = head.next().unwrap().split(' ').skip(1).map(String::from).collect();
    let values = head
        .next()
        .and_then(|line| line.strip_prefix("values"))
        .expect("the values' line")
        .split_whitespace()
        .map(|value| value.split_once(':').unwrap())
        .map(|(name, ty)| (name.to_string(), VALUE_TYPES.into_iter().find(|t| t.wgsl().0 == ty).expect("a value's type")))
        .collect();
    let code = parts
        .map(|part| part.split_once('\n').unwrap())
        .map(|(slot, wgsl)| (slot.to_string(), wgsl.to_string()))
        .collect();
    Golden { name, model, id, keywords, values, code }
}

fn goldens() -> [Golden; 3] {
    [
        golden("hair", ShadingModel::Hair),
        golden("skin", ShadingModel::Skin),
        golden("eye", ShadingModel::Eye),
    ]
}

impl Golden {
    /// `template`'s text for `defines` with the keywords of `bits`.
    fn compose(&self, template: &Template<'_>, defines: &[Define<'_>], bits: u64) -> String {
        let fields: Vec<Field<'_>> = self.values.iter().map(|(name, ty)| Field { name, ty: *ty }).collect();
        let own = Own { offset: 0, fields: &fields, textures: &[] };
        let code: Vec<Code<'_>> = self
            .code
            .iter()
            .map(|(slot, wgsl)| Code::new(Contribution::new(self.name, slot, wgsl, &[])).bringing(own))
            .collect();
        let keywords: Vec<&str> = self.keywords.iter().map(String::as_str).collect();
        let shaders = Shaders {
            shaders: &[Shader { id: self.id, name: self.name, model: self.model, keywords: &keywords, code: &code }],
            features: &[],
            plugins: &[],
        };
        let mut key = ShaderKey::new(self.id);
        key.features[WORD_KEYWORDS] = bits;
        shaders
            .compose(&Request { template, defines, hooks: &Hooks::NONE, key: &key })
            .unwrap_or_else(|e| panic!("{} {} {defines:?} {bits}: {e}", self.name, template.name))
            .into_text()
    }

    fn keyword_sets(&self) -> u64 {
        1 << self.keywords.len()
    }
}

/// The scene variants: a bare mesh, one with normals, UVs, tangents, a normal map; hair's cutout, two-sided and fading;
/// all of them.
fn scene() -> Vec<Vec<Define<'static>>> {
    [
        0,
        V::NORMAL,
        V::NORMAL | V::UV,
        V::NORMAL | V::UV | V::TANGENT,
        V::NORMAL | V::UV | V::NORMAL_MAP | V::BASE_COLOUR_MAP | V::METAL_ROUGHNESS_MAP | V::EMISSIVE_MAP,
        V::NORMAL | V::UV | V::CUTOUT | V::BASE_COLOUR_MAP | V::TWO_SIDED,
        V::NORMAL | V::UV | V::CUTOUT | V::BASE_COLOUR_MAP | V::TANGENT | V::FADE | V::VERTEX_COLOR,
        V::ALL_BITS,
    ]
    .into_iter()
    .map(|bits| V::new(bits).defines().to_vec())
    .collect()
}

/// The casters': a plain mesh's, and a cutout's (hair casts by its texture's alpha).
fn casters() -> Vec<Vec<Define<'static>>> {
    let sets: [&[&str]; 3] = [&[], &["NORMAL"], &["NORMAL", "CUTOUT", "FRAGMENT"]];
    sets.iter()
        .map(|set| set.iter().map(|name| Define::on(name)).collect())
        .collect()
}

#[test]
fn every_variant_of_each_model_validates_in_the_four_templates() {
    let mut checked = 0;
    for golden in goldens() {
        for (template, variants) in [
            (&GEOMETRY, scene()),
            (&COLOUR, scene()),
            (&CASTER, casters()),
            (&LOCAL_CASTER, casters()),
        ] {
            for defines in &variants {
                for bits in 0..golden.keyword_sets() {
                    let text = golden.compose(template, defines, bits);
                    validated(&format!("{} {} {defines:?} {bits}", golden.name, template.name), &text);
                    checked += 1;
                }
            }
        }
    }
    // 22 variants, with hair's two sets of keywords and skin's and the eye's four each
    assert_eq!(checked, 22 * (2 + 4 + 4));
}

#[test]
fn a_maps_texture_is_declared_with_its_keyword_alone_and_the_casters_hold_none_of_the_code() {
    let defines = V::new(V::NORMAL | V::UV).defines().to_vec();
    for golden in goldens() {
        let all = golden.keyword_sets() - 1;
        let plain = golden.compose(&COLOUR, &defines, 0);
        let mapped = golden.compose(&COLOUR, &defines, all);
        for (i, _) in golden.keywords.iter().enumerate() {
            // own slot 5 and on: bindings 12 and 13, 14 and 15
            let texture = format!("@binding({}) var myco", 12 + 2 * i);
            assert!(mapped.contains(&texture), "{} {texture}", golden.name);
            assert!(!plain.contains(&texture), "{} {texture}", golden.name);
        }
        for template in [&CASTER, &LOCAL_CASTER] {
            for defines in casters() {
                let text = golden.compose(template, &defines, all);
                assert!(!text.contains("myco"), "{} in {}", golden.name, template.name);
            }
        }
    }
}

#[test]
fn what_only_the_lights_read_is_in_the_colour_template_alone_and_what_changes_a_target_is_in_both() {
    let defines = V::new(V::NORMAL | V::UV | V::TANGENT).defines().to_vec();
    let [hair, skin, eye] = goldens();
    let holds = |golden: &Golden, text: &str| {
        let all = golden.keyword_sets() - 1;
        [&GEOMETRY, &COLOUR].map(|template| golden.compose(template, &defines, all).contains(text))
    };
    assert_eq!(holds(&hair, "mycoHairT = mycoHairStrand("), [false, true]);
    assert_eq!(holds(&skin, "mycoSkinCurv = textureSample("), [false, true]);
    assert_eq!(holds(&skin, "surface.reflectivity = surface.reflectivity - "), [true, true]);
    assert_eq!(holds(&eye, "mycoEyeResolve(eye_uv"), [true, true]);
    assert_eq!(holds(&eye, "surface.albedo = mix("), [true, true]);
}
