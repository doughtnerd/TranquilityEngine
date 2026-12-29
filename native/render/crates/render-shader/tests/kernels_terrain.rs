//! The terrain's pure functions run with naga's constant evaluator (task K27; `kernel_eval/mod.rs`). The terrain has no
//! kernel and its vertex arithmetic no CPU twin: `terrain_normal` is held to what the host half packs
//! (`src/engine/render/core/frame/terrainMaps.ts`: x and z times 127, rounded, plus 128), `terrain_of` to the
//! frame's layout (`render-core/src/terrain/layout.rs`), and `terrain_world` (layout revision 13: a terrain's matrix)
//! to the record's twelve words and, through the templates' `world_normal`, to what a normal is under a matrix that
//! turns and scales by axis: perpendicular to what the matrix makes of the surface.
//!
//! Not run: `terrain_vertex`, which reads its texel of the height map (`textureLoad`) in the middle of its sums, and
//! the surface, which samples.

mod kernel_eval;

use kernel_eval::{word, Evaluator};

const RECORDS: &str = include_str!("../../../shaders/kinds/terrain_records.wgsl");

/// A normal's x or z as the host packs it, and as the texture hands it to the shader.
fn packed(v: f64) -> u32 {
    (((v * 127.0).round() + 128.0) as f32 / 255.0).to_bits()
}

#[test]
fn a_packed_normal_is_read_back_as_the_normal_it_was() {
    let mut module = Evaluator::new(RECORDS);
    let mut read = |x: f64, z: f64| -> [f64; 3] {
        let got = module.call("terrain_normal", &[packed(x), packed(z)]);
        core::array::from_fn(|i| f64::from(f32::from_bits(word(got[i]))))
    };
    let flat = read(0.0, 0.0);
    assert!(flat[0].abs() < 1e-6 && flat[2].abs() < 1e-6 && (flat[1] - 1.0).abs() < 1e-6, "{flat:?}");
    // slopes to 60 degrees off the vertical, all the way round, at angles that are no byte's
    for tilt in [0.1f64, 0.35, 0.7, 1.05] {
        for turn in 0..12 {
            let turn = f64::from(turn) * 0.55;
            let normal = [tilt.sin() * turn.cos(), tilt.cos(), tilt.sin() * turn.sin()];
            let got = read(normal[0], normal[2]);
            let length: f64 = got.iter().map(|v| v * v).sum();
            assert!((length - 1.0).abs() < 1e-6, "{got:?} is a unit");
            // x and z are half a step of 1/127 off at most; y is what they leave: its error is theirs by the slope's
            // tangent (1.75 at 60 degrees, on both axes at once)
            let step = 0.5 / 127.0 + 1e-6;
            assert!((got[0] - normal[0]).abs() <= step && (got[2] - normal[2]).abs() <= step, "{normal:?}: {got:?}");
            assert!((got[1] - normal[1]).abs() <= step * tilt.tan() * 1.5 + 1e-4, "{normal:?}: {got:?}");
        }
    }
    // on its side, and past it (a byte of 0 is -128/127, which is cut to -1)
    let side = read(1.0, 0.0);
    assert!((side[0] - 1.0).abs() < 1e-6 && side[1].abs() < 1e-3, "{side:?}");
    let got = module.call("terrain_normal", &[0, (128.0f32 / 255.0).to_bits()]);
    assert!((f32::from_bits(word(got[0])) + 1.0).abs() < 1e-6, "{got:?}");
}

#[test]
fn a_patchs_terrain_is_the_last_word_of_its_record() {
    let mut module = Evaluator::new(RECORDS);
    // the frame's first word says where the patches start; 52 words a terrain, six words a patch
    let mut frame = vec![0u32; 1 + 2 * 52 + 3 * 6];
    frame[0] = 105;
    for (patch, terrain) in [(0, 1), (1, 53), (2, 1)] {
        frame[105 + patch * 6 + 5] = terrain;
    }
    module.bind("terrain_frame", frame);
    for (patch, terrain) in [(0, 1), (1, 53), (2, 1)] {
        let got: Vec<u32> = module.call("terrain_of", &[patch]).into_iter().map(word).collect();
        assert_eq!(got, [terrain], "patch {patch}");
    }
}

/// `geometry.wgsl`'s `world_normal`, which the templates turn a terrain's vertex normal with and the terrain's
/// surface its pixel's: a pure function of the matrix, run here on the terrain's own.
fn world_normal_text() -> String {
    let geometry = include_str!("../../../shaders/geometry.wgsl");
    let start = geometry.find("fn world_normal(").expect("geometry.wgsl's world_normal");
    let end = start + geometry[start..].find("\n}\n").expect("its end") + 3;
    geometry[start..end].to_string()
}

#[test]
fn a_terrains_matrix_is_read_from_its_record_and_turns_a_normal_by_the_inverse_transpose() {
    // the terrain's functions and the template's `world_normal`, with one function that joins them as the templates
    // do: the matrix of the record at `t`, then the normal turned by it
    let text = format!(
        "{RECORDS}\n{}\nfn terrain_world_normal(t: u32, normal: vec3f) -> vec3f {{\n    return world_normal(terrain_world(t), normal);\n}}\n",
        world_normal_text()
    );
    let mut module = Evaluator::new(&text);
    // a terrain turned 30 degrees about y and tilted 10 about x, 1.5 times as long, half as tall, 0.75 times as
    // deep, at (-70, -1, -30): its three axes, then its place
    let (s, c) = 30f64.to_radians().sin_cos();
    let (sb, cb) = 10f64.to_radians().sin_cos();
    let axes = [
        [c * 1.5, 0.0, -s * 1.5],
        [s * sb * 0.5, cb * 0.5, c * sb * 0.5],
        [s * cb * 0.75, -sb * 0.75, c * cb * 0.75],
    ];
    let place = [-70.0, -1.0, -30.0];
    // the second terrain record of a frame (word 53), so the offset is read
    let t = 53usize;
    let mut frame = vec![0u32; 1 + 2 * 52];
    for (i, value) in axes.iter().flatten().chain(&place).enumerate() {
        frame[t + i] = (*value as f32).to_bits();
    }
    module.bind("terrain_frame", frame);
    let got: Vec<f64> =
        module.call("terrain_world", &[t as u32]).into_iter().map(|v| f64::from(f32::from_bits(word(v)))).collect();
    let mut expected = Vec::new();
    for column in axes {
        expected.extend(column);
        expected.push(0.0);
    }
    expected.extend(place);
    expected.push(1.0);
    assert_eq!(got.len(), 16);
    for (i, (got, expected)) in got.iter().zip(&expected).enumerate() {
        assert!((got - expected).abs() < 1e-6, "word {i}: {got} and {expected}");
    }

    // a normal of the terrain's own space, in the world: perpendicular to the images of the surface's two tangents
    // (which the matrix moves as it moves every direction), unit, and on the side the matrix sends the normal to
    let apply = |v: [f64; 3]| -> [f64; 3] {
        core::array::from_fn(|k| axes[0][k] * v[0] + axes[1][k] * v[1] + axes[2][k] * v[2])
    };
    let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    for normal in [[0.0, 1.0, 0.0], [0.6, 0.8, 0.0], [-0.3, 0.9, 0.316], [0.0, 0.5, -0.866]] {
        let length = dot(normal, normal).sqrt();
        let normal = normal.map(|v| v / length);
        // two tangents of the surface there
        let helper = if normal[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 0.0, 1.0] };
        let cross = |a: [f64; 3], b: [f64; 3]| {
            [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
        };
        let u = cross(normal, helper);
        let v = cross(normal, u);
        let mut arguments = vec![t as u32];
        arguments.extend(normal.map(|x| (x as f32).to_bits()));
        let got: [f64; 3] = {
            let words = module.call("terrain_world_normal", &arguments);
            core::array::from_fn(|i| f64::from(f32::from_bits(word(words[i]))))
        };
        assert!((dot(got, got) - 1.0).abs() < 1e-5, "{normal:?}: {got:?} is a unit");
        assert!(dot(got, apply(u)).abs() < 1e-5 && dot(got, apply(v)).abs() < 1e-5, "{normal:?}: {got:?}");
        assert!(dot(got, apply(normal)) > 0.0, "{normal:?}: {got:?} is on the normal's side");
        // and not the normal the matrix would give a direction: a scale that differs by axis leans it
        let moved = apply(normal);
        let moved_length = dot(moved, moved).sqrt();
        if normal[1] < 0.999 {
            assert!(dot(got, moved) / moved_length < 0.9999, "{normal:?}: the inverse transpose is not the matrix");
        }
    }
}
