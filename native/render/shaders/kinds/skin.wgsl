// The skin and morph kernel (task D14 part 1; `passes/kinds/skin.rs` holds its pass, `skin/layout.rs` its records,
// `skin/twin.rs` the same steps on the CPU, which this file is written from line for line). It is the old kernel's
// behaviour (`src/engine/render/skinning/skinKernel.ts`): the morphs first, then 4 or 8 weights normalised, zero
// weights keeping the pose, the tangent's handedness kept.
//
// `skin`, a thread a vertex of a run (a skin instance): a workgroup deforms 64 vertices of one run, named by its
// two words of `work`. The vertex's position, normal and tangent go to `now`; the position `now` held (the frame
// before's) goes to `previous`, or the one written now for a run that is seeded (ruling R138).

const WORKGROUP: u32 = 64u;
const NONE: u32 = 4294967295u;
const RUN_SEED: u32 = 1u;
const WORK_WORDS: u32 = 2u;
const PALETTE_FLOATS: u32 = 12u;
const MORPH_WORDS: u32 = 6u;
const OUT_VECTORS: u32 = 3u;

const WEIGHT_LEAST: f32 = 1e-6;
const UNIT_LEAST: f32 = 1e-20;

struct Run {
    vertices: u32,
    at: u32,
    stride: u32,
    normal: u32,
    tangent: u32,
    joints: u32,
    influences: u32,
    morphs: u32,
    targets: u32,
    palette: u32,
    palette_joints: u32,
    weights: u32,
    out: u32,
    flags: u32,
    pad0: u32,
    pad1: u32,
}

@group(0) @binding(0) var<storage, read> sources: array<u32>;
@group(0) @binding(1) var<storage, read> palette: array<f32>;
@group(0) @binding(2) var<storage, read> weights: array<f32>;
@group(0) @binding(3) var<storage, read> runs: array<Run>;
@group(0) @binding(4) var<storage, read> work: array<u32>;
@group(0) @binding(5) var<storage, read_write> now: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> previous: array<vec4f>;

fn source_float(at: u32) -> f32 {
    return bitcast<f32>(sources[at]);
}

fn source_three(at: u32) -> vec3f {
    return vec3f(source_float(at), source_float(at + 1u), source_float(at + 2u));
}

// `v` as a unit, or as it is when it has no length to speak of.
fn skin_unit(v: vec3f) -> vec3f {
    let l = length(v);
    if l > UNIT_LEAST {
        return v / l;
    }
    return v;
}

// Row `row` of joint `joint` of the run's palette; the identity's for a run with no palette, a joint past the
// run's, and one the palette does not hold.
fn joint_row(run: Run, joint: u32, row: u32) -> vec4f {
    var identity = vec4f(0.0);
    identity[row] = 1.0;
    if run.palette == 0u || joint >= run.palette_joints {
        return identity;
    }
    let at = (run.palette + joint) * PALETTE_FLOATS + row * 4u;
    if at + 4u > arrayLength(&palette) {
        return identity;
    }
    return vec4f(palette[at], palette[at + 1u], palette[at + 2u], palette[at + 3u]);
}

@compute @workgroup_size(64)
fn skin(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) thread: u32) {
    let item = group.x * WORK_WORDS;
    if item + WORK_WORDS > arrayLength(&work) {
        return;
    }
    let run_index = work[item];
    if run_index >= arrayLength(&runs) {
        return;
    }
    let run = runs[run_index];
    let v = work[item + 1u] + thread;
    if v >= run.vertices {
        return;
    }
    let out = run.out + v;
    if (out + 1u) * OUT_VECTORS > arrayLength(&now) || out >= arrayLength(&previous) {
        return;
    }

    let at = run.at + v * run.stride;
    var p = source_three(at);
    var n = vec3f(0.0);
    if run.normal != NONE {
        n = source_three(at + run.normal);
    }
    var t = vec3f(0.0);
    var handed = 0.0;
    if run.tangent != NONE {
        let tangent_at = run.tangent + v * 4u;
        t = source_three(tangent_at);
        handed = source_float(tangent_at + 3u);
    }

    // the morphs: each target's deltas by its weight (a target of weight 0 is skipped)
    if run.morphs != NONE {
        for (var target_index = 0u; target_index < run.targets; target_index++) {
            let weight_at = run.weights + target_index;
            var weight = 0.0;
            if weight_at < arrayLength(&weights) {
                weight = weights[weight_at];
            }
            if weight == 0.0 {
                continue;
            }
            let delta = run.morphs + (target_index * run.vertices + v) * MORPH_WORDS;
            p += source_three(delta) * weight;
            n += source_three(delta + 3u) * weight;
        }
    }

    // the joints: the palette's rows by each influence's weight, normalised; no weight, the pose is kept
    var row0 = vec4f(0.0);
    var row1 = vec4f(0.0);
    var row2 = vec4f(0.0);
    var total = 0.0;
    if run.joints != NONE {
        let joints_at = run.joints + v * (run.influences / 2u + run.influences);
        for (var influence = 0u; influence < run.influences; influence++) {
            let weight = source_float(joints_at + run.influences / 2u + influence);
            if weight == 0.0 {
                continue;
            }
            let pair = sources[joints_at + influence / 2u];
            let joint = (pair >> (16u * (influence & 1u))) & 0xFFFFu;
            row0 += joint_row(run, joint, 0u) * weight;
            row1 += joint_row(run, joint, 1u) * weight;
            row2 += joint_row(run, joint, 2u) * weight;
            total += weight;
        }
    }
    if total > WEIGHT_LEAST {
        let scale = 1.0 / total;
        row0 *= scale;
        row1 *= scale;
        row2 *= scale;
    } else {
        row0 = vec4f(1.0, 0.0, 0.0, 0.0);
        row1 = vec4f(0.0, 1.0, 0.0, 0.0);
        row2 = vec4f(0.0, 0.0, 1.0, 0.0);
    }

    let point = vec4f(p, 1.0);
    let position = vec4f(dot(row0, point), dot(row1, point), dot(row2, point), 1.0);
    let normal = skin_unit(vec3f(dot(row0.xyz, n), dot(row1.xyz, n), dot(row2.xyz, n)));
    let tangent = skin_unit(vec3f(dot(row0.xyz, t), dot(row1.xyz, t), dot(row2.xyz, t)));

    if (run.flags & RUN_SEED) != 0u {
        previous[out] = position;
    } else {
        previous[out] = now[out * OUT_VECTORS];
    }
    now[out * OUT_VECTORS] = position;
    now[out * OUT_VECTORS + 1u] = vec4f(normal, 0.0);
    now[out * OUT_VECTORS + 2u] = vec4f(tangent, handed);
}
