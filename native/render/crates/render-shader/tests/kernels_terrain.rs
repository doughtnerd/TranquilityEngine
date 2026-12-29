//! The terrain's pure functions run with naga's constant evaluator (task K27; `kernel_eval/mod.rs`). The terrain has no
//! kernel and its vertex arithmetic no CPU twin: `terrain_normal` is held to what the host half packs
//! (`src/engine/render/core/frame/terrainMaps.ts`: x and z times 127, rounded, plus 128), and `terrain_of` to the
//! frame's layout (`render-core/src/terrain/layout.rs`).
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
    // the frame's first word says where the patches start; six words a patch
    let mut frame = vec![0u32; 1 + 2 * 44 + 3 * 6];
    frame[0] = 89;
    for (patch, terrain) in [(0, 1), (1, 45), (2, 1)] {
        frame[89 + patch * 6 + 5] = terrain;
    }
    module.bind("terrain_frame", frame);
    for (patch, terrain) in [(0, 1), (1, 45), (2, 1)] {
        let got: Vec<u32> = module.call("terrain_of", &[patch]).into_iter().map(word).collect();
        assert_eq!(got, [terrain], "patch {patch}");
    }
}
