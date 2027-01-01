//! The details' instance, run with naga's constant evaluator (task K27; `kernel_eval/mod.rs`; CM3 seam S0j, layout
//! revision 13). `detail_instance` has no CPU twin: it is held here to the layout (`render-core/src/terrain/details/
//! layout.rs`): an instance's matrix is its terrain's matrix (the twelve words of its row's record) times its own
//! (its slot, but the four `w` lanes), its row is the slot's word 11, and its kind's sway, density, height and
//! distance are its row's record's. A slot past the instances' end, or one whose row is past the frame's records, is
//! an instance of density 0. `detail_wind` (the wind's direction in an instance's mesh space) is held to the
//! plugin's own shader's arithmetic (`render/babylon/terrain/detailMaterial.ts`).
//!
//! `detail_place` and the share it shrinks an instance to are run by `virtual_shadow_details.rs`.

mod kernel_eval;

use kernel_eval::{word, Evaluator};

const BUFFERS: &str = include_str!("../../../shaders/kinds/terrain_detail_buffers.wgsl");
const RECORDS: &str = include_str!("../../../shaders/kinds/terrain_detail_records.wgsl");

/// The functions of the records, and two that hand what a vertex stage reads of an instance: its matrix, and its
/// kind's four values with the word its record is at.
fn text() -> String {
    format!(
        "{BUFFERS}{RECORDS}
fn detail_matrix(i: u32) -> mat4x4f {{
    return detail_world(detail_instance(i));
}}
fn detail_kind(i: u32) -> vec4f {{
    let instance = detail_instance(i);
    return vec4f(instance.sway, instance.density, instance.height, instance.distance);
}}
fn detail_record(i: u32) -> u32 {{
    return detail_instance(i).record;
}}
fn detail_own(i: u32) -> vec2f {{
    let instance = detail_instance(i);
    return vec2f(instance.random, instance.noise);
}}
fn detail_lean(i: u32) -> vec3f {{
    let instance = detail_instance(i);
    return detail_wind(instance.terrain, instance.local, vec3f(0.6, 0.0, 0.8));
}}
"
    )
}

const FRAME_WORDS: usize = 26;
const ROW_WORDS: usize = 24;
const SLOT_WORDS: usize = 16;

fn floats(values: Vec<naga::Literal>) -> Vec<f64> {
    values.into_iter().map(|v| f64::from(f32::from_bits(word(v)))).collect()
}

/// A frame of `rows` records, row `row`'s terrain at `axes` and `place`, with its kind's sway, density, height and
/// distance.
fn frame(rows: usize, row: usize, axes: [[f64; 3]; 3], place: [f64; 3], kind: [f32; 4]) -> Vec<u32> {
    let mut words = vec![0u32; FRAME_WORDS + rows * ROW_WORDS];
    let record = FRAME_WORDS + row * ROW_WORDS;
    for (i, value) in axes.iter().flatten().chain(&place).enumerate() {
        words[record + i] = (*value as f32).to_bits();
    }
    // sway 20, density 21, height 22, distance 19
    words[record + 20] = kind[0].to_bits();
    words[record + 21] = kind[1].to_bits();
    words[record + 22] = kind[2].to_bits();
    words[record + 19] = kind[3].to_bits();
    words
}

/// Slots with an instance at `slot`: its matrix's three axes and place, its random and noise, its row.
fn slots(count: usize, slot: usize, local: [[f64; 3]; 4], own: [f32; 2], row: u32) -> Vec<u32> {
    let mut words = vec![0u32; count * SLOT_WORDS];
    let at = slot * SLOT_WORDS;
    for (column, values) in local.iter().enumerate() {
        for (k, value) in values.iter().enumerate() {
            words[at + column * 4 + k] = (*value as f32).to_bits();
        }
    }
    words[at + 3] = own[0].to_bits();
    words[at + 7] = own[1].to_bits();
    words[at + 11] = row;
    words
}

#[test]
fn an_instance_stands_in_its_terrains_axes_and_reads_its_kind_from_its_rows_record() {
    let mut module = Evaluator::new(&text());
    // a terrain turned 30 degrees about y and tilted 10 about x, 1.5 times as long, half as tall, 0.75 times as
    // deep, at (-70, -1, -30)
    let (s, c) = 30f64.to_radians().sin_cos();
    let (sb, cb) = 10f64.to_radians().sin_cos();
    let axes = [
        [c * 1.5, 0.0, -s * 1.5],
        [s * sb * 0.5, cb * 0.5, c * sb * 0.5],
        [s * cb * 0.75, -sb * 0.75, c * cb * 0.75],
    ];
    let place = [-70.0, -1.0, -30.0];
    // an instance turned a quarter about y, 0.8 wide, 1.2 tall, 12 m along the terrain's x and 40 along its z
    let local = [[0.0, 0.0, -0.8], [0.0, 1.2, 0.0], [0.8, 0.0, 0.0], [12.0, 0.25, 40.0]];
    // the third row of table 30, the fifth slot
    module.bind("detail_frame", frame(4, 3, axes, place, [0.75, 0.9, 1.25, 60.0]));
    module.bind("detail_slots", slots(6, 5, local, [0.375, 0.625], 3));

    let got = floats(module.call("detail_matrix", &[5]));
    assert_eq!(got.len(), 16);
    // the terrain's matrix times the instance's: a direction by the axes, the place by the axes and the place
    let turn = |v: [f64; 3]| -> [f64; 3] {
        core::array::from_fn(|k| axes[0][k] * v[0] + axes[1][k] * v[1] + axes[2][k] * v[2])
    };
    for column in 0..4 {
        let mut expected = turn(local[column]).to_vec();
        if column == 3 {
            for k in 0..3 {
                expected[k] += place[k];
            }
        }
        expected.push(if column == 3 { 1.0 } else { 0.0 });
        for (k, expected) in expected.iter().enumerate() {
            let got = got[column * 4 + k];
            assert!((got - expected).abs() < 2e-5, "column {column} lane {k}: {got} and {expected}");
        }
    }
    // (not the instance's own matrix moved to a corner, as before revision 13: the terrain's turn is in it)
    assert!((got[0] - local[0][0]).abs() > 0.1, "the terrain's turn and scale are in the instance's x axis");

    assert_eq!(floats(module.call("detail_kind", &[5])), [0.75, f64::from(0.9f32), 1.25, 60.0]);
    assert_eq!(floats(module.call("detail_own", &[5])), [0.375, 0.625]);
    assert_eq!(word(module.call("detail_record", &[5])[0]), (FRAME_WORDS + 3 * ROW_WORDS) as u32);

    // The wind's direction (0.6, 0, 0.8) in the instance's mesh space, as the plugin's own shader turns it
    // (`detailMaterial.ts`): through the terrain's axes over the square of its x axis' length, then through the
    // instance's axes over its up axis' length.
    let along = [0.6, 0.0, 0.8];
    let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let in_terrain: [f64; 3] = core::array::from_fn(|k| dot(axes[k], along) / dot(axes[0], axes[0]));
    let up = dot(local[1], local[1]).sqrt();
    let expected: [f64; 3] = core::array::from_fn(|k| dot(local[k], in_terrain) / up);
    let got = floats(module.call("detail_lean", &[5]));
    for k in 0..3 {
        assert!((got[k] - expected[k]).abs() < 2e-6, "lane {k}: {} and {}", got[k], expected[k]);
    }
    // (not through the instance's whole matrix over its up axis' length in the world, which leans a blade of a
    // terrain scaled up further: the two differ here, where the terrain is 1.5 times as long)
    let whole: [f64; 3] = core::array::from_fn(|k| dot(turn(local[k]), along) / dot(turn(local[1]), turn(local[1])).sqrt());
    assert!((expected[0] - whole[0]).abs() > 0.05, "{expected:?} and {whole:?}");
}

#[test]
fn the_wind_is_turned_through_the_instance_alone_on_a_terrain_that_is_not_turned() {
    // (what the function was before revision 13, when a terrain had a place and no matrix)
    let mut module = Evaluator::new(&text());
    let axes = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    let local = [[0.0, 0.0, -0.8], [0.0, 1.25, 0.0], [0.8, 0.0, 0.0], [12.0, 0.25, 40.0]];
    module.bind("detail_frame", frame(1, 0, axes, [5.0, 6.0, 7.0], [1.0, 1.0, 1.0, 40.0]));
    module.bind("detail_slots", slots(2, 1, local, [0.5, 0.5], 0));
    let got = floats(module.call("detail_lean", &[1]));
    let expected = [-0.8 * 0.8 / 1.25, 0.0, 0.8 * 0.6 / 1.25];
    for k in 0..3 {
        assert!((got[k] - expected[k]).abs() < 2e-6, "lane {k}: {} and {}", got[k], expected[k]);
    }
}

#[test]
fn a_slot_or_a_row_outside_its_buffer_is_an_instance_of_density_zero() {
    let mut module = Evaluator::new(&text());
    let axes = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    let local = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0], [1.0, 2.0, 3.0]];
    module.bind("detail_frame", frame(2, 1, axes, [0.0; 3], [0.5, 1.0, 1.0, 40.0]));
    // slot 1 names row 1, slot 2 a row past the frame's records
    let mut words = slots(3, 1, local, [0.1, 0.2], 1);
    words[2 * SLOT_WORDS..].copy_from_slice(&slots(1, 0, local, [0.1, 0.2], 2));
    module.bind("detail_slots", words);
    assert_eq!(floats(module.call("detail_kind", &[1])), [0.5, 1.0, 1.0, 40.0]);
    // the row past the records
    assert_eq!(floats(module.call("detail_kind", &[2])), [0.0; 4]);
    assert_eq!(floats(module.call("detail_matrix", &[2])), [0.0; 16]);
    // the slot past the instances' end
    assert_eq!(floats(module.call("detail_kind", &[3])), [0.0; 4]);
    assert_eq!(floats(module.call("detail_kind", &[4_000_000])), [0.0; 4]);
}
