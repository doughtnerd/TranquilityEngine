//! Task D7′'s shader half, the sun's shadow: `colour.wgsl`'s cascaded receiver against Babylon 9.32.0's WGSL
//! (`ShadersWGSL/ShadersInclude/lightFragment.js` 222-290, `shadowsFragmentFunctions.js` 9-10 and 101-294; line numbers
//! are of the shader text, as `colour.wgsl` cites them).
//!
//! - The cascade choice and blend (`cascade_choice`, a pure function) evaluated by naga's constant evaluator, as
//!   `colour_lighting.rs` evaluates the lighting's, for inputs whose answers are worked out below from Babylon's lines
//!   (`shadow_fall_off` by text: the evaluator has no `smoothstep`).
//! - The receiver's wiring, by text: the fragment reads `sun_shadow` into the sun's terms only; each filter and quality
//!   calls Babylon's function with Babylon's tap counts and disc; no bias is applied at the lookup.
//!
//! What this cannot do: run the lookups (the texture reads). The bindings are checked as read by the fragment in
//! `colour_constants.rs`, the module validated in `colour_variants.rs`; the lookup is first run on a GPU by the frame
//! harness (`tools/render-core-frame`).

use render_shader::geometry::{GeometryVariant, MODULE, SOURCE};
use render_shader::{compose, COLOUR_SOURCE};

// ---------------------------------------------------------------------------------------------------------------------
// The evaluator (as `colour_lighting.rs`'s).

fn module_text() -> String {
    compose(
        "colour",
        COLOUR_SOURCE,
        &GeometryVariant::new(GeometryVariant::ALL_BITS).defines(),
        &[(MODULE, SOURCE)][..],
    )
    .unwrap()
    .into_text()
}

fn bracketed(text: &str, open: usize) -> (&str, usize) {
    let bytes = text.as_bytes();
    let (opener, closer) = match bytes[open] {
        b'(' => (b'(', b')'),
        b'{' => (b'{', b'}'),
        _ => panic!("not a bracket"),
    };
    let mut depth = 0;
    for (i, &b) in bytes.iter().enumerate().skip(open) {
        if b == opener {
            depth += 1;
        } else if b == closer {
            depth -= 1;
            if depth == 0 {
                return (&text[open + 1..i], i + 1);
            }
        }
    }
    panic!("unclosed bracket")
}

fn split_top(text: &str, at: u8) -> Vec<&str> {
    let mut out = Vec::new();
    let mut depth = 0i32;
    let mut start = 0;
    for (i, b) in text.bytes().enumerate() {
        match b {
            b'(' | b'[' => depth += 1,
            b')' | b']' => depth -= 1,
            _ if b == at && depth == 0 => {
                out.push(&text[start..i]);
                start = i + 1;
            }
            _ => {}
        }
    }
    out.push(&text[start..]);
    out.into_iter()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect()
}

/// The body of `function` in `text`.
fn body_of<'a>(text: &'a str, function: &str) -> &'a str {
    let head = format!("fn {function}(");
    let start = text
        .find(&head)
        .unwrap_or_else(|| panic!("no function {function}"));
    let brace = start + text[start..].find('{').unwrap();
    bracketed(text, brace).0
}

/// A WGSL text that evaluates `function` for `args` into a constant named `result`. Every line of the body must be a
/// `let` or the `return`.
fn constant_module(text: &str, function: &str, args: &[String]) -> String {
    let head = format!("fn {function}(");
    let start = text
        .find(&head)
        .unwrap_or_else(|| panic!("no function {function}"));
    let (params, after) = bracketed(text, start + head.len() - 1);
    let brace = after + text[after..].find('{').unwrap();
    let returns = text[after..brace]
        .trim()
        .strip_prefix("->")
        .expect("a return type")
        .trim();
    let (body, _) = bracketed(text, brace);
    let params = split_top(params, b',');
    assert_eq!(params.len(), args.len(), "{function}'s parameters");
    let mut out = String::new();
    for (param, arg) in params.iter().zip(args) {
        out.push_str(&format!("const {param} = {arg};\n"));
    }
    for line in body.lines() {
        let line = line.trim();
        assert!(
            line.is_empty() || line.starts_with("let ") || line.starts_with("return "),
            "{function} is not `let` statements and a `return`: {line}"
        );
    }
    for statement in split_top(body, b';') {
        if let Some(rest) = statement.strip_prefix("let ") {
            out.push_str(&format!("const {rest};\n"));
        } else if let Some(rest) = statement.strip_prefix("return ") {
            out.push_str(&format!("const result: {returns} = {rest};\n"));
        } else {
            panic!("{function}: {statement}");
        }
    }
    out
}

fn flatten(module: &naga::Module, handle: naga::Handle<naga::Expression>, out: &mut Vec<f64>) {
    use naga::{Expression, Literal, TypeInner};
    match module.global_expressions[handle] {
        Expression::Literal(Literal::F32(v)) => out.push(v as f64),
        Expression::Literal(other) => panic!("a literal of {other:?}"),
        Expression::Compose { ref components, .. } => {
            for &c in components {
                flatten(module, c, out);
            }
        }
        Expression::Splat { size, value } => {
            for _ in 0..size as usize {
                flatten(module, value, out);
            }
        }
        Expression::ZeroValue(ty) => {
            let n = match module.types[ty].inner {
                TypeInner::Scalar(_) => 1,
                TypeInner::Vector { size, .. } => size as usize,
                ref other => panic!("a zero {other:?}"),
            };
            out.extend(std::iter::repeat_n(0.0, n));
        }
        ref other => panic!("not evaluated: {other:?}"),
    }
}

fn eval(text: &str, function: &str, args: &[String]) -> Vec<f64> {
    let module_text = constant_module(text, function, args);
    let module = naga::front::wgsl::parse_str(&module_text).unwrap_or_else(|e| {
        panic!(
            "{function}:\n{module_text}\n{}",
            e.emit_to_string(&module_text)
        )
    });
    let (_, result) = module
        .constants
        .iter()
        .find(|(_, c)| c.name.as_deref() == Some("result"))
        .unwrap();
    let mut out = Vec::new();
    flatten(&module, result.init, &mut out);
    out
}

fn f(x: f64) -> String {
    format!("f32({:?})", x as f32 as f64)
}
fn v4(v: [f64; 4]) -> String {
    format!("vec4f({}, {}, {}, {})", f(v[0]), f(v[1]), f(v[2]), f(v[3]))
}

fn assert_close(got: &[f64], want: &[f64], what: &str) {
    assert_eq!(got.len(), want.len(), "{what}: {got:?} against {want:?}");
    for (g, w) in got.iter().zip(want) {
        assert!(
            (g - w).abs() <= 1e-6 * w.abs().max(1.0),
            "{what}: {got:?} against {want:?}"
        );
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The cascade choice and blend.

/// Four cascades from the view's near 0.1 to 100 (the engine's `shadow_distance`), far splits 5, 15, 40, 100: the
/// lengths far less near, 4.9, 10, 25, 60.
const SPLITS: [f64; 4] = [5.0, 15.0, 40.0, 100.0];
const LENGTHS: [f64; 4] = [4.9, 10.0, 25.0, 60.0];

fn choice(view_z: f64, count: u32, blend_factor: f64) -> Vec<f64> {
    eval(
        &module_text(),
        "cascade_choice",
        &[
            f(view_z),
            v4(SPLITS),
            v4(LENGTHS),
            format!("{count}u"),
            f(blend_factor),
        ],
    )
}

/// Babylon's loop and blend (lightFragment 230-243, 266-267, SHADOWCSMUSESHADOWMAXZ, left-handed), worked for each
/// case: `index` the first `i` with `diff = viewFrustumZ[i] - z >= 0`, -1 when none; `diffRatio = clamp(diff /
/// frustumLengths[index], 0, 1) * cascadeBlendFactor`; blended (`mix(nextShadow, shadow, diffRatio)`) when `index <
/// N - 1 && diffRatio < 1`, so the cascade's own share is `diffRatio` there, 1 otherwise.
#[test]
fn the_cascade_and_its_blend_share_are_babylons() {
    // the engine's blend, 0.1: `cascadeBlendFactor` 10 (cascadedShadowGenerator.pure.js 693)
    let factor = 10.0;
    // z 3: cascade 0, diff 2, 2 / 4.9 × 10 = 4.08 ≥ 1: not blended
    assert_close(&choice(3.0, 4, factor), &[0.0, 1.0], "z 3");
    // z 4.8: cascade 0, diff 0.2, 0.2 / 4.9 × 10 = 0.40816327: blended into cascade 1
    assert_close(
        &choice(4.8, 4, factor),
        &[0.0, (5.0f32 - 4.8f32) as f64 / 4.9 * 10.0],
        "z 4.8",
    );
    // z 5, on the split: diff 0 ≥ 0 keeps cascade 0, its share 0 (all of cascade 1's shadow)
    assert_close(&choice(5.0, 4, factor), &[0.0, 0.0], "z 5");
    // z 5.5: past split 0, cascade 1, diff 9.5, 9.5 / 10 × 10 = 9.5: not blended
    assert_close(&choice(5.5, 4, factor), &[1.0, 1.0], "z 5.5");
    // z 38: cascade 2, diff 2, 2 / 25 × 10 = 0.8: blended into cascade 3
    assert_close(&choice(38.0, 4, factor), &[2.0, 0.8], "z 38");
    // z 99: the last cascade, diff 1, 1 / 60 × 10 = 0.1667 < 1 but there is no next: not blended
    assert_close(&choice(99.0, 4, factor), &[3.0, 1.0], "z 99");
    // z 150: past every split: none (SHADOWCSMUSESHADOWMAXZ: the light unshadowed)
    assert_close(&choice(150.0, 4, factor), &[-1.0, 1.0], "z 150");
    // two cascades: z 14 reaches no split of the two counted (5, 15 are 0 and 1; 14 is in cascade 1, the last)
    assert_close(&choice(14.0, 2, factor), &[1.0, 1.0], "two, z 14");
    assert_close(&choice(20.0, 2, factor), &[-1.0, 1.0], "two, z 20");
    // one cascade: never blended
    assert_close(&choice(4.99, 1, factor), &[0.0, 1.0], "one, z 4.99");
    // Babylon's "no blend" (cascadeBlendPercentage 0: factor 10,000): 0.01 / 4.9 × 10,000 = 20.4 ≥ 1
    assert_close(&choice(4.99, 4, 10_000.0), &[0.0, 1.0], "no blend");
    // a blend share of 0.25 (factor 4): z 4.8 gives 0.2 / 4.9 × 4 = 0.16326531
    assert_close(
        &choice(4.8, 4, 4.0),
        &[0.0, (5.0f32 - 4.8f32) as f64 / 4.9 * 4.0],
        "blend 0.25",
    );
}

#[test]
fn the_frustum_edge_fall_off_is_babylons_line() {
    // naga's constant evaluator has no `smoothstep`, so the line is compared as text: `computeFallOff`
    // (shadowsFragmentFunctions 10), `mask = smoothstep(1 - frustumEdgeFalloff, 1.00000012, clamp(dot(clipSpace,
    // clipSpace), 0, 1)); return mix(value, 1, mask)`. With the engine's falloff, 0, the mask is 0 inside the cascade.
    let text = module_text();
    let body = body_of(&text, "shadow_fall_off");
    assert!(body.contains(
        "let mask = smoothstep(1.0 - frustum_edge_falloff, 1.00000012, clamp(dot(clip, clip), 0.0, 1.0));"
    ));
    assert!(body.contains("return mix(value, 1.0, mask);"));
    // each filter ends in it, after the darkness (`mix(darkness, 1., shadow)`)
    for function in ["csm_pcf1", "csm_pcf3", "csm_pcf5"] {
        let body = body_of(&text, function);
        assert!(
            body.contains("shadow = mix(darkness, 1.0, shadow);"),
            "{function}"
        );
        assert!(
            body.contains("return shadow_fall_off(shadow, clip_space.xy, frustum_edge_falloff);"),
            "{function}"
        );
        // `uvDepth.z = clamp(getZInClip(clipSpace, uvDepth), 0, GREATEST_LESS_THAN_ONE)`, IS_NDC_HALF_ZRANGE
        assert!(
            body.contains("uv_depth.z = clamp(clip_space.z, 0.0, GREATEST_LESS_THAN_ONE);"),
            "{function}"
        );
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The receiver's wiring.

#[test]
fn the_sun_alone_is_shadowed_by_the_light_the_lighting_block_names() {
    let text = module_text();
    let colour = body_of(&text, "colour");
    assert!(colour.contains("let shadow = sun_shadow(in.world_position);"));
    assert!(colour.contains("sun_diffuse * shadow + ambient_diffuse"));
    assert!(colour.contains("(sun_specular * shadow + ambient_specular)"));
    let sun = body_of(&text, "sun_shadow");
    assert!(sun.contains("let sun = u32(lighting.ambient_direction.w);"));
    assert!(sun.contains("if (sun == 0u || sun > min(shadows.counts.x, 4u))"));
    // `vPositionFromCamera.z`: the view matrix times the world position (shadowsVertex 6-10)
    assert!(sun.contains("let view_z = (view.view * position).z;"));
    assert!(sun.contains("cascade_choice(view_z, shadows.lights[slot].view_frustum_z, shadows.lights[slot].frustum_lengths, count, shadows.lights[slot].depth_values.z)"));
    // the blend into the next cascade, `mix(nextShadow, shadow, diffRatio)` (lightFragment 288)
    assert!(sun.contains("cascade_shadow(slot, index + 1, position)"));
    assert!(sun.contains("mix(next_shadow, shadow, choice.y)"));
}

#[test]
fn each_filter_and_quality_calls_babylons_function_with_its_taps() {
    let text = module_text();
    let cascade = body_of(&text, "cascade_shadow");
    // the depth metric (shadowsVertex 12-16, not USE_REVERSE_DEPTHBUFFER)
    assert!(cascade
        .contains("let depth_metric = (position_from_light.z + depth_values.x) / depth_values.y;"));
    // PCSS where the light's filter is PCSS: 16/16, 16/32 and 32/64 taps (shadowsFragmentFunctions 289-294); darkness
    // `shadowsInfo.x`, the inverse map size `.y`, the light size `.z`, the falloff `.w` (lightFragment 254-258)
    for taps in ["16, 16, false", "16, 32, false", "32, 64, true"] {
        assert!(
            cascade.contains(&format!(
                "csm_pcss(layer, position_from_light, depth_metric, info.y, info.z, info.x, info.w, {taps}, correction, depth_correction, penumbra)"
            )),
            "PCSS with {taps}"
        );
    }
    // PCF: one tap, the 3x3 and 5x5 tents with (map size, 1 / map size) (lightFragment 246-250)
    assert!(cascade.contains("csm_pcf1(layer, position_from_light, info.x, info.w)"));
    assert!(cascade.contains("csm_pcf3(layer, position_from_light, info.yz, info.x, info.w)"));
    assert!(cascade.contains("csm_pcf5(layer, position_from_light, info.yz, info.x, info.w)"));
    assert!(cascade.contains("if (params.z == SHADOW_FILTER_PCSS)"));
    // the PCSS corrections of the cascade, its pair's half
    assert!(cascade.contains("light_size_uv_correction[cascade / 2]"));
    assert!(cascade.contains("select(pair.xy, pair.zw, (cascade & 1) == 1)"));
    assert!(cascade.contains("let layer = i32(params.y) + cascade;"));

    // Babylon's constants
    assert!(text.contains("const GREATEST_LESS_THAN_ONE: f32 = 0.99999994;"));
    let pcf3 = body_of(&text, "csm_pcf3");
    assert!(pcf3.contains("shadow = shadow / 16.0;"));
    let pcf5 = body_of(&text, "csm_pcf5");
    assert!(pcf5.contains("shadow = shadow / 144.0;"));
    assert!(pcf5.contains("let uvw1 = vec2f(7.0);"));
    let pcss = body_of(&text, "csm_pcss");
    assert!(pcss.contains("let aa_offset = map_size_inverse * 10.0;"));
    assert!(pcss.contains("let rotation_angle = random * 3.1415926;"));
    // the blocker search reads PoissonSamplers32 whatever the disc, through the non-filtering sampler
    assert!(pcss.contains("textureSampleLevel(shadow_cascades, shadow_depth_sampler"));
    assert!(pcss.contains("POISSON_32[i].xy"));
    assert!(pcss.contains("select(POISSON_32[min(i, 31)], POISSON_64[i], disc_64)"));
    assert!(pcss.contains("select(shadow_fall_off(shadow, clip_space.xy, frustum_edge_falloff), 1.0, num_blocker < 1.0)"));
    // Babylon's discs: the first and last entries of each
    assert!(text.contains("vec3f(0.06407013, 0.05409927, 0.0)"));
    assert!(text.contains("vec3f(0.4402924, 0.3640312, 0.0),\n);"));
    assert!(text.contains("vec3f(-0.613392, 0.617481, 0.0)"));
    assert!(text.contains("vec3f(-0.178564, -0.596057, 0.0),\n);"));
    assert!(text.contains("fract(sin(dot(seed.xy, vec2f(12.9898, 78.233))) * 43758.5453)"));
}

#[test]
fn a_sun_that_is_not_cascaded_is_shadowed_by_babylons_plain_receiver() {
    // task C18: a plain map's slot (`ShadowLight.light.y` 1) reads Babylon's `ShadowGenerator` functions
    // (shadowsFragmentFunctions' `computeShadowWithPCF1/3/5` and `computeShadowWithPCSS`), one matrix, one layer
    let text = module_text();
    let sun = body_of(&text, "sun_shadow");
    assert!(sun.contains("if (shadows.lights[slot].light.y == 1u) {"));
    assert!(sun.contains("return plain_shadow(slot, position);"));
    let plain = body_of(&text, "plain_shadow");
    assert!(plain.contains("shadows.lights[slot].matrices[0] * world"));
    assert!(plain
        .contains("let depth_metric = (position_from_light.z + depth_values.x) / depth_values.y;"));
    assert!(plain.contains("let layer = i32(params.y);"));
    for taps in ["16, 16, false", "16, 32, false", "32, 64, true"] {
        assert!(
            plain.contains(&format!(
                "plain_pcss(layer, position_from_light, depth_metric, info.y, info.z, info.x, info.w, {taps})"
            )),
            "PCSS with {taps}"
        );
    }
    assert!(plain.contains("plain_pcf1(layer, position_from_light, depth_metric, info.x, info.w)"));
    assert!(plain
        .contains("plain_pcf3(layer, position_from_light, depth_metric, info.yz, info.x, info.w)"));
    assert!(plain
        .contains("plain_pcf5(layer, position_from_light, depth_metric, info.yz, info.x, info.w)"));
    // a pixel outside the map or its depth range reads lit; the depth is not clamped (Babylon's plain functions)
    let outside = body_of(&text, "plain_outside");
    assert!(outside.contains("depth_metric < 0.0 || depth_metric > 1.0 || uv_depth.x < 0.0 || uv_depth.x > 1.0 || uv_depth.y < 0.0 || uv_depth.y > 1.0"));
    for function in ["plain_pcf1", "plain_pcf3", "plain_pcf5", "plain_pcss"] {
        let body = body_of(&text, function);
        assert!(
            body.contains("if (plain_outside(uv_depth, depth_metric)) {\n        return 1.0;"),
            "{function}"
        );
        assert!(
            !body.contains("GREATEST_LESS_THAN_ONE"),
            "{function} clamps the depth"
        );
        assert!(
            !body.contains("bias") && !body.contains("normal"),
            "{function}"
        );
    }
    assert!(body_of(&text, "plain_pcf3").contains("shadow = shadow / 16.0;"));
    assert!(body_of(&text, "plain_pcf5").contains("shadow = shadow / 144.0;"));
    let pcss = body_of(&text, "plain_pcss");
    // no blocker: lit, before the filter; the penumbra lightened by the depth difference alone
    assert!(pcss.contains("if (num_blocker < 1.0) {\n        return 1.0;"));
    assert!(pcss.contains("light_size_uv * map_size_inverse * POISSON_32[i].xy"));
    assert!(pcss.contains("let penumbra_ratio = ((depth_metric - avg_blocker_depth) + aa_offset);"));
    assert!(pcss.contains("shadow = mix(shadow, 1.0, depth_metric - avg_blocker_depth);"));
}

#[test]
fn no_bias_is_applied_at_the_lookup() {
    // Babylon applies the depth bias and the normal bias where the map is drawn (the cascade pass's `caster.wgsl`), none
    // in the receiver's functions: neither the receiver's text nor its functions name a bias
    let text = module_text();
    for function in [
        "sun_shadow",
        "cascade_shadow",
        "csm_pcf1",
        "csm_pcf3",
        "csm_pcf5",
        "csm_pcss",
    ] {
        let body = body_of(&text, function);
        assert!(!body.contains("bias"), "{function} applies a bias");
        assert!(!body.contains("normal"), "{function} reads a normal");
    }
}
