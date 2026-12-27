//! The LOD crossfade as a feature of the scene templates (CM3's seam S0e): `GeometryVariant::FADE` gives a draw of
//! any kind the engine's dither, in the geometry pass and the colour pass, read from the instance's record and the
//! view's dither index; a variant without the bit has none of it (the goldens of `kind_hooks.rs` show its bytes did
//! not move); and the index follows the engine's rule (`src/engine/render/babylon/temporalDither.ts`).

use naga::valid::{Capabilities, ValidationFlags, Validator};
use render_shader::geometry::{dither_index, GeometryVariant, DITHER_PERIOD};
use render_shader::kind::{Hook, Hooks};

/// What only a fading variant's text has.
const FADE_LINES: [&str; 6] = [
    "    dither: u32,",
    "    @location(8) @interpolate(flat) fade: f32,",
    "    out.fade = bitcast<f32>(instance.tags.y);",
    "fn fade_keeps(pixel: vec2f, fade: f32, index: u32) -> bool {",
    "    let threshold = floor(abs(fade) * 16.0 + 0.5);",
    "    if (!fade_keeps(in.position.xy, in.fade, view.dither)) {",
];

/// Those of them that name the fade's own varying.
const OWN_VARYING: [&str; 3] = [FADE_LINES[1], FADE_LINES[2], FADE_LINES[5]];

/// A kind that moves the vertex and tests a coverage of its own: a skinned mesh, a GPU-culled batch.
const KIND: Hooks = Hooks::NONE
    .with(
        Hook::VertexInputs,
        "    @location(8) kind_offset: vec3f,\n",
    )
    .with(
        Hook::Vertex,
        "fn kind_vertex(in: ptr<function, VertexIn>, instance: Instance) -> vec3f {
    let previous = (*in).position;
    (*in).position = (*in).position + (*in).kind_offset;
    return previous;
}

fn kind_varyings(in: VertexIn, instance: Instance, out: ptr<function, VertexOut>) {
    (*out).kind_weight = in.kind_offset.x;
}
",
    )
    .with(Hook::Varyings, "    @location(13) kind_weight: f32,\n")
    .with(
        Hook::Coverage,
        "fn kind_keeps(in: VertexOut) -> bool {
    return in.kind_weight < 2.0;
}
",
    );

fn validated(name: &str, text: &str) {
    let module = naga::front::wgsl::parse_str(text)
        .unwrap_or_else(|e| panic!("{name}: {}", e.emit_to_string(text)));
    Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(&module)
        .unwrap_or_else(|e| panic!("{name}: {e:?}"));
}

fn texts(variant: GeometryVariant, hooks: &Hooks) -> [(&'static str, String); 2] {
    [
        (
            "geometry",
            variant.compose_with(hooks).expect("composes").into_text(),
        ),
        (
            "colour",
            render_shader::colour::compose_with(variant, hooks)
                .expect("composes")
                .into_text(),
        ),
    ]
}

#[test]
fn only_a_fading_variant_has_the_crossfade_in_both_scene_passes() {
    for variant in GeometryVariant::all() {
        let fades = variant.has(GeometryVariant::FADE);
        // with an object-space normal map the fade rides the normal matrix's spare number, not a varying of its own
        let packed = variant.has(GeometryVariant::NORMAL_MAP_OBJECT_SPACE);
        for (pass, text) in texts(variant, &Hooks::NONE) {
            for line in FADE_LINES {
                let wanted = if line.contains("dither: u32") {
                    fades || variant.has(GeometryVariant::ALPHA_HASHED)
                } else {
                    fades && !(packed && OWN_VARYING.contains(&line))
                };
                assert_eq!(text.contains(line), wanted, "{pass} {variant:?}: `{line}`");
            }
            assert_eq!(
                text.contains("    if (!fade_keeps(in.position.xy, in.object_y.w, view.dither)) {"),
                fades && packed,
                "{pass} {variant:?}"
            );
            assert_eq!(text.contains("fn bayer4("), fades, "{pass} {variant:?}");
            assert!(!text.contains("#ifdef"), "{pass} {variant:?}: a directive left");
        }
    }
}

#[test]
fn a_fading_draw_of_a_kind_has_the_kinds_chunks_and_the_crossfade_in_one_module() {
    use GeometryVariant as V;
    // one pipeline takes one kind's chunks, so the fade cannot be a kind: it is the template's, beside any kind's
    for bits in [
        V::FADE,
        V::FADE | V::NORMAL,
        V::FADE | V::NORMAL | V::UV | V::CUTOUT | V::BASE_COLOUR_MAP,
        // a kind with varyings of its own has no object-space normal map (its matrix rides the kinds' locations)
        V::ALL_BITS & !V::NORMAL_MAP_OBJECT_SPACE,
    ] {
        let variant = V::new(bits);
        for (pass, text) in texts(variant, &KIND) {
            validated(&format!("{pass} {variant:?}"), &text);
            for line in FADE_LINES {
                assert!(text.contains(line), "{pass} {variant:?}: `{line}`");
            }
            for line in [
                "    @location(8) kind_offset: vec3f,",
                "    @location(13) kind_weight: f32,",
                "    if (!kind_keeps(in)) {",
            ] {
                assert!(text.contains(line), "{pass} {variant:?}: `{line}`");
            }
            // the crossfade discards first, then the kind's own coverage
            let fade = text.find("    if (!fade_keeps(").expect("the fade's test");
            let kind = text.find("    if (!kind_keeps(in)) {").expect("the kind's test");
            assert!(fade < kind, "{pass} {variant:?}");
        }
    }
}

#[test]
fn the_dither_is_the_one_the_shadow_casters_fade_with() {
    // Babylon's 4x4 Bayer rank and the threshold in sixteenths, as `caster.wgsl` and `local_caster.wgsl` have them
    // (and `render/babylon/lodFade.ts`): a caster and its mesh lose the same pixels' ranks.
    let scene = GeometryVariant::new(GeometryVariant::FADE)
        .compose()
        .expect("composes")
        .into_text();
    for caster in [
        include_str!("../../../shaders/caster.wgsl"),
        include_str!("../../../shaders/local_caster.wgsl"),
    ] {
        for line in [
            "    return (2.0 * p.y + p.x + 1.0) % 4.0;",
            "    return 4.0 * bayer2(p % 2.0) + bayer2(floor(0.5 * (p % 4.0)));",
        ] {
            assert!(scene.contains(line), "`{line}`");
            assert!(caster.contains(line), "`{line}`");
        }
        assert!(caster.contains("let threshold = floor(abs(in.fade) * 16.0 + 0.5);"));
        assert!(caster.contains("select((rank < threshold), (rank >= threshold), in.fade < 0.0)"));
    }
    assert!(scene.contains("select((rank < threshold), (rank >= threshold), fade < 0.0)"));
}

#[test]
fn the_dithers_index_holds_still_without_a_temporal_resolve_and_moves_each_frame_with_one() {
    // the engine's `temporalDitherIndex(frameId, temporal, period)`: `temporal ? frameId % period : 0`
    for frame in [0u32, 1, 2, 15, 16, 17, 1_000_003, u32::MAX] {
        assert_eq!(dither_index(frame, false), 0, "frame {frame}: one fixed pattern");
        assert_eq!(dither_index(frame, true), frame % DITHER_PERIOD, "frame {frame}");
    }
    assert_eq!(DITHER_PERIOD, 16, "the sixteen ranks of the 4x4 pattern");
    // consecutive frames under a resolve: every index once a period
    let mut seen = [false; 16];
    for frame in 100..116 {
        seen[dither_index(frame, true) as usize] = true;
    }
    assert!(seen.iter().all(|&seen| seen));
}
