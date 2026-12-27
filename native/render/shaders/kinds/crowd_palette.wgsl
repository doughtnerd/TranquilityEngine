// The crowds' palettes (task D8c'): a thread a joint of a palette. An agent that draws skinned has two, its pose now
// and its pose before (velocity), each made from the bake: clips A and B at their phases, linear between baked frames,
// A blended toward B (`render/crowds/palette.ts`' rows). Which pose an agent shows, a far agent's every second frame
// among them, is the plan's (`render-core/src/crowds/plan.rs`), so no palette of an earlier frame is read.
// The twin: `crowds/twin.rs`' `palette_joint`.

@group(0) @binding(0) var<storage, read> crowd_frame: array<u32>;
@group(0) @binding(1) var<storage, read> crowd_bake: array<u32>;
@group(0) @binding(2) var<storage, read_write> crowd_palettes: array<vec4f>;

fn crowd_baked(at: u32) -> vec4f {
    return vec4f(bitcast<f32>(crowd_bake[at]), bitcast<f32>(crowd_bake[at + 1u]), bitcast<f32>(crowd_bake[at + 2u]),
        bitcast<f32>(crowd_bake[at + 3u]));
}

// Row `row` of joint `joint` of clip record `clip` at `phase`.
fn crowd_clip_row(clip: u32, phase: u32, joint: u32, row: u32) -> vec4f {
    let joints = crowd_bake[clip + BAKE_CLIP_JOINTS];
    let frames = crowd_frames(phase, crowd_bake[clip + BAKE_CLIP_FRAMES]);
    let first = crowd_bake[clip + BAKE_CLIP_ROWS_AT] + row * 4u;
    let a = crowd_baked(first + (frames.a * joints + joint) * BAKE_JOINT_WORDS);
    let b = crowd_baked(first + (frames.b * joints + joint) * BAKE_JOINT_WORDS);
    return mix(a, b, vec4f(frames.t));
}

@compute @workgroup_size(64)
fn palette(@builtin(global_invocation_id) id: vec3u) {
    let stride = crowd_frame[CROWD_FRAME_STRIDE];
    let which = id.x / stride;
    let joint = id.x % stride;
    if (which >= crowd_frame[CROWD_FRAME_SKINNED] * 2u) {
        return;
    }
    let agent = crowd_frame[CROWD_FRAME_AGENTS_AT]
        + crowd_frame[crowd_frame[CROWD_FRAME_SKINNED_AT] + which / 2u] * CROWD_AGENT_WORDS;
    let before = (which & 1u) == 1u;
    let clips = crowd_frame[agent + select(CROWD_AGENT_CLIPS, CROWD_AGENT_CLIPS_BEFORE, before)];
    let phases = crowd_frame[agent + select(CROWD_AGENT_PHASES, CROWD_AGENT_PHASES_BEFORE, before)];
    var blend = f32(crowd_frame[agent + select(CROWD_AGENT_LOOK, CROWD_AGENT_BLEND_BEFORE, before)] & 0xffu) / 255.0;
    let count = crowd_bake[BAKE_HEADER_CLIPS];
    let clips_at = crowd_bake[BAKE_HEADER_CLIPS_AT];
    let clip_a = clips & 0xffffu;
    let clip_b = clips >> 16u;
    let out = id.x * CROWD_JOINT_ROWS;
    if (clip_a >= count || joint >= crowd_bake[clips_at + clip_a * BAKE_CLIP_WORDS + BAKE_CLIP_JOINTS]) {
        // no such clip or joint: the bind pose
        crowd_palettes[out] = vec4f(1.0, 0.0, 0.0, 0.0);
        crowd_palettes[out + 1u] = vec4f(0.0, 1.0, 0.0, 0.0);
        crowd_palettes[out + 2u] = vec4f(0.0, 0.0, 1.0, 0.0);
        return;
    }
    if (clip_b >= count || joint >= crowd_bake[clips_at + clip_b * BAKE_CLIP_WORDS + BAKE_CLIP_JOINTS]) {
        blend = 0.0;
    }
    for (var row = 0u; row < CROWD_JOINT_ROWS; row++) {
        var value = crowd_clip_row(clips_at + clip_a * BAKE_CLIP_WORDS, phases & 0xffffu, joint, row);
        if (blend > 0.0) {
            value = mix(value, crowd_clip_row(clips_at + clip_b * BAKE_CLIP_WORDS, phases >> 16u, joint, row), vec4f(blend));
        }
        crowd_palettes[out + row] = value;
    }
}
