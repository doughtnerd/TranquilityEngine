//! The fog values (task B9) equal the TypeScript to the bit: every case of `native/render/testdata/lights/fog.vectors.txt`
//! (written by `fog.vectors.ts` from `babylon/fog.ts`'s `FogFeature`) writes its `Fog` fields into a `FrameSettings` and
//! `fog_values` must give the file's values. A "-" is a value the case does not read (the scene's own state cannot be
//! read; or the layout cannot tell a Fog that draws nothing from no Fog, and both give all zero). The file's header
//! says its format.
//!
//! The linear colours are the exception (ruling R131): the TypeScript raises an authored colour to 2.2, the core decodes
//! it by the sRGB curve, so those are held to the curve's definition, worked here from the case's authored colour,
//! wherever the file has a value.

use render_abi::tables::fog_flags;
use render_abi::FrameSettings;
use render_core::lights::{fog_values, FogValues};

const VECTORS: &str = include_str!("../../../testdata/lights/fog.vectors.txt");

fn bits(token: &str) -> f32 {
    f32::from_bits(u32::from_str_radix(token, 16).unwrap_or_else(|e| panic!("{token}: {e}")))
}

fn floats<const N: usize>(tokens: &[&str]) -> [f32; N] {
    core::array::from_fn(|i| bits(tokens[i]))
}

/// `got` equals `want` to the bit, where `want` is not "-".
fn same(name: &str, field: &str, got: &[f32], want: &[&str]) {
    for (i, (g, w)) in got.iter().zip(want).enumerate() {
        if *w == "-" {
            continue;
        }
        let w = bits(w);
        assert_eq!(
            g.to_bits(),
            w.to_bits(),
            "{name}: {field}[{i}] is {g} ({:#x}), the TypeScript has {w} ({:#x})",
            g.to_bits(),
            w.to_bits()
        );
    }
}

/// `got` is `authored` decoded by the sRGB curve (its definition; to a last place of an f32), where the file's value
/// `want` (the TypeScript's 2.2 power) is not "-".
fn decoded(name: &str, field: &str, got: &[f32], authored: &[f32], want: &[&str]) {
    for (i, (g, c)) in got.iter().zip(authored).enumerate() {
        if want[i] == "-" {
            continue;
        }
        let c = f64::from(*c);
        let linear = if c <= 0.04045 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        };
        assert!(
            (f64::from(*g) - linear).abs() <= 1.2e-7 * linear,
            "{name}: {field}[{i}] is {g}, the curve gives {linear}"
        );
    }
}

/// `IndoorFog` (ADR 0814): a camera in a zone sees the analytic fog as if everything were its share times as far, and
/// volumetric fog whole.
#[test]
fn a_camera_indoors_keeps_its_share_of_the_analytic_fog_alone() {
    let outside = FrameSettings {
        fog_mode: 1,
        fog_flags: fog_flags::HEIGHT,
        fog_distance: [10.0, 60.0, 0.4, 0.0],
        height_fog: [0.2, 3.0, 0.5, 0.0],
        ..Default::default()
    };
    let inside = FrameSettings { fog_light: [0.0, 0.0, 0.0, 0.75], ..outside };
    let (whole, share) = (fog_values(&outside), fog_values(&inside));
    assert_eq!([whole.start, whole.end, whole.density], [10.0, 60.0, 0.4]);
    assert_eq!([share.start, share.end, share.density], [40.0, 240.0, 0.1]);
    assert_eq!(share.height, [whole.height[0] * 0.25, 3.0, 0.5]);
    let volumetric = |fog: &FrameSettings| fog_values(&FrameSettings { fog_flags: fog.fog_flags | fog_flags::VOLUMETRIC, ..*fog });
    assert_eq!(volumetric(&inside), volumetric(&outside));
}

#[test]
fn fog_values_equal_the_typescripts_and_its_colours_the_srgb_curve() {
    let mut cases = 0;
    for line in VECTORS
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
    {
        let (inputs, expected) = line
            .split_once(" => ")
            .expect("a case has its expected values");
        let i: Vec<&str> = inputs.split_whitespace().collect();
        let e: Vec<&str> = expected.split_whitespace().collect();
        assert_eq!(i[0], "case");
        let name = i[1];
        let mode: u8 = i[2].parse().unwrap();
        let flags: u8 = i[3].parse().unwrap();
        let v = &i[4..];
        assert_eq!(v.len(), 3 + 4 + 3 + 4 + 4 + 3, "{name}: inputs");
        let [r, g, b]: [f32; 3] = floats(&v[0..3]);
        let s = FrameSettings {
            fog_mode: mode,
            fog_flags: flags,
            fog_color: [r, g, b, 0.0],
            fog_distance: floats(&v[3..7]),
            height_fog: [bits(v[7]), bits(v[8]), bits(v[9]), 0.0],
            volumetric_fog: floats(&v[10..14]),
            fog_albedo: floats(&v[14..18]),
            fog_wind: [bits(v[18]), bits(v[19]), bits(v[20]), 0.0],
            ..Default::default()
        };
        let got = fog_values(&s);
        assert_eq!(e.len(), 41, "{name}: expected values");
        assert_eq!(got.mode, e[0].parse::<u32>().unwrap(), "{name}: mode");
        same(
            name,
            "start, end, density",
            &[got.start, got.end, got.density],
            &e[1..4],
        );
        same(name, "color", &got.color, &e[4..7]);
        decoded(name, "linear", &got.linear, &[r, g, b], &e[7..10]);
        same(name, "sky", &[got.sky], &e[10..11]);
        assert_eq!(got.height_on, e[11] == "1", "{name}: height_on");
        same(name, "height", &got.height, &e[12..15]);
        decoded(
            name,
            "height_color",
            &got.height_color,
            &[r, g, b],
            &e[15..18],
        );
        assert_eq!(got.volumetric_on, e[18] == "1", "{name}: volumetric_on");
        same(name, "volumetric", &got.volumetric, &e[19..22]);
        if got.volumetric_on {
            let albedo = &s.fog_albedo[..3];
            decoded(name, "albedo", &got.albedo, albedo, &e[22..25]);
            decoded(name, "graph's albedo", &got.graph[..3], albedo, &e[25..28]);
        } else {
            same(name, "albedo", &got.albedo, &e[22..25]);
            same(name, "graph's albedo", &got.graph[..3], &e[25..28]);
        }
        same(name, "graph", &got.graph[3..], &e[28..41]);
        // The layout cannot tell a Fog that draws nothing from no Fog: both are all zero.
        if mode == 0 && flags == 0 {
            assert_eq!(got, FogValues::default(), "{name}: inert");
        }
        cases += 1;
    }
    assert!(cases >= 60, "{cases} cases");
}
