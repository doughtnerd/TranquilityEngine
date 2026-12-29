//! The skin kernel as pure functions over its words (task D14 part 1): the WGSL
//! (`native/render/shaders/kinds/skin.wgsl`) is written from it line for line, and the null device runs no kernel, so
//! what a GPU must answer for a mesh is what the twin answers. It is the old kernel's behaviour
//! (`src/engine/render/skinning/skinKernel.ts`, `MYCO_SKIN`): the morphs first, then 4 or 8 weights normalised, zero
//! weights keeping the pose, the tangent's handedness kept. `tests/skin_twin.rs` holds it to vectors made by the old
//! kernel's CPU path.

use super::layout::*;

fn float(words: &[u32], at: usize) -> f32 {
    words.get(at).map_or(0.0, |&word| f32::from_bits(word))
}

fn three(words: &[u32], at: usize) -> [f32; 3] {
    [float(words, at), float(words, at + 1), float(words, at + 2)]
}

/// `v` as a unit, or as it is when it has no length to speak of (the old kernel's `skinUnit`).
fn unit(v: [f32; 3]) -> [f32; 3] {
    let length = libm::sqrtf(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    if length > UNIT_LEAST {
        [v[0] / length, v[1] / length, v[2] / length]
    } else {
        v
    }
}

/// The identity's rows.
const IDENTITY: [[f32; 4]; 3] = [[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0]];

/// Joint `joint` of the run's palette: its three rows. The identity for a run with no palette, a joint past the
/// run's, and one the palette does not hold.
fn joint_rows(run: &[u32; RUN_WORDS], palette: &[f32], joint: u32) -> [[f32; 4]; 3] {
    if run[RUN_PALETTE] == 0 || joint >= run[RUN_PALETTE_JOINTS] {
        return IDENTITY;
    }
    let at = (run[RUN_PALETTE] as usize + joint as usize) * PALETTE_FLOATS;
    let Some(floats) = palette.get(at..at + PALETTE_FLOATS) else {
        return IDENTITY;
    };
    let mut rows = [[0.0; 4]; 3];
    for (row, out) in rows.iter_mut().enumerate() {
        out.copy_from_slice(&floats[row * 4..row * 4 + 4]);
    }
    rows
}

/// Vertex `vertex` of `run`, deformed: its position (w 1), its normal (w 0) and its tangent (w the handedness).
pub fn vertex(run: &[u32; RUN_WORDS], vertex: u32, sources: &[u32], palette: &[f32], weights: &[f32]) -> [[f32; 4]; OUT_VECTORS] {
    let v = vertex as usize;
    let at = run[RUN_AT] as usize + v * run[RUN_STRIDE] as usize;
    let mut p = three(sources, at);
    let mut n = if run[RUN_NORMAL] == NONE {
        [0.0; 3]
    } else {
        three(sources, at + run[RUN_NORMAL] as usize)
    };
    let (t, handed) = if run[RUN_TANGENT] == NONE {
        ([0.0; 3], 0.0)
    } else {
        let at = run[RUN_TANGENT] as usize + v * 4;
        (three(sources, at), float(sources, at + 3))
    };
    // the morphs: each target's deltas by its weight (a target of weight 0 is skipped)
    if run[RUN_MORPHS] != NONE {
        for target in 0..run[RUN_TARGETS] as usize {
            let weight = weights.get(run[RUN_WEIGHTS] as usize + target).copied().unwrap_or(0.0);
            if weight == 0.0 {
                continue;
            }
            let at = run[RUN_MORPHS] as usize + (target * run[RUN_VERTICES] as usize + v) * MORPH_WORDS;
            let (dp, dn) = (three(sources, at), three(sources, at + 3));
            for axis in 0..3 {
                p[axis] += dp[axis] * weight;
                n[axis] += dn[axis] * weight;
            }
        }
    }
    // the joints: the palette's rows by each influence's weight, normalised; no weight, the pose is kept
    let mut rows = [[0.0f32; 4]; 3];
    let mut total = 0.0f32;
    if run[RUN_JOINTS] != NONE {
        let influences = run[RUN_INFLUENCES] as usize;
        let at = run[RUN_JOINTS] as usize + v * (influences / 2 + influences);
        for influence in 0..influences {
            let weight = float(sources, at + influences / 2 + influence);
            if weight == 0.0 {
                continue;
            }
            let pair = sources.get(at + influence / 2).copied().unwrap_or(0);
            let joint = (pair >> (16 * (influence as u32 & 1))) & 0xFFFF;
            let of_joint = joint_rows(run, palette, joint);
            for (row, out) in rows.iter_mut().enumerate() {
                for (column, out) in out.iter_mut().enumerate() {
                    *out += of_joint[row][column] * weight;
                }
            }
            total += weight;
        }
    }
    if total > WEIGHT_LEAST {
        let scale = 1.0 / total;
        for row in &mut rows {
            for value in row {
                *value *= scale;
            }
        }
    } else {
        rows = IDENTITY;
    }
    let point = |row: &[f32; 4]| row[0] * p[0] + row[1] * p[1] + row[2] * p[2] + row[3];
    let turned = |row: &[f32; 4], v: &[f32; 3]| row[0] * v[0] + row[1] * v[1] + row[2] * v[2];
    let normal = unit([turned(&rows[0], &n), turned(&rows[1], &n), turned(&rows[2], &n)]);
    let tangent = unit([turned(&rows[0], &t), turned(&rows[1], &t), turned(&rows[2], &t)]);
    [
        [point(&rows[0]), point(&rows[1]), point(&rows[2]), 1.0],
        [normal[0], normal[1], normal[2], 0.0],
        [tangent[0], tangent[1], tangent[2], handed],
    ]
}

/// One thread of the kernel: vertex `thread` of workgroup `group`. Writes the vertex's output into `now` (floats,
/// [`OUT_VECTORS`] × 4 a vertex) and its previous position into `previous` (4 floats a vertex): the position `now`
/// held, or the one written now for a run that is seeded ([`RUN_SEED`]). Nothing for a thread past the run's
/// vertices, a workgroup past the work, or a vertex past the outputs.
#[allow(clippy::too_many_arguments)]
pub fn thread(
    group: u32,
    thread: u32,
    work: &[u32],
    runs: &[u32],
    sources: &[u32],
    palette: &[f32],
    weights: &[f32],
    now: &mut [f32],
    previous: &mut [f32],
) {
    let Some(item) = work.get(group as usize * WORK_WORDS..(group as usize + 1) * WORK_WORDS) else {
        return;
    };
    let at = item[WORK_RUN] as usize * RUN_WORDS;
    let Some(run) = runs.get(at..at + RUN_WORDS) else {
        return;
    };
    let run: &[u32; RUN_WORDS] = run.try_into().expect("a run's words");
    let v = item[WORK_FIRST] + thread;
    if v >= run[RUN_VERTICES] {
        return;
    }
    let out = (run[RUN_OUT] + v) as usize;
    let (Some(to), Some(before)) = (
        now.get_mut(out * OUT_VECTORS * 4..(out + 1) * OUT_VECTORS * 4),
        previous.get_mut(out * 4..out * 4 + 4),
    ) else {
        return;
    };
    let deformed = vertex(run, v, sources, palette, weights);
    if run[RUN_FLAGS] & RUN_SEED != 0 {
        before.copy_from_slice(&deformed[0]);
    } else {
        before.copy_from_slice(&to[..4]);
    }
    for (vector, out) in deformed.iter().zip(to.chunks_exact_mut(4)) {
        out.copy_from_slice(vector);
    }
}

/// The whole kernel: every thread of every workgroup of `work`.
#[allow(clippy::too_many_arguments)]
pub fn run(
    work: &[u32],
    runs: &[u32],
    sources: &[u32],
    palette: &[f32],
    weights: &[f32],
    now: &mut [f32],
    previous: &mut [f32],
) {
    for group in 0..(work.len() / WORK_WORDS) as u32 {
        for at in 0..WORKGROUP {
            thread(group, at, work, runs, sources, palette, weights, now, previous);
        }
    }
}
