//! The crowds' kernels and vertex pull as plain functions over the same words (task D8c′): the WGSL
//! (`shaders/kinds/crowd_*.wgsl`) is written from these line for line, and what a GPU must answer for a frame is what
//! these answer (the null device runs no kernel).

use alloc::vec::Vec;

use super::layout::*;

fn f(words: &[u32], at: usize) -> f32 {
    f32::from_bits(words[at])
}

fn vec3(words: &[u32], at: usize) -> [f32; 3] {
    [f(words, at), f(words, at + 1), f(words, at + 2)]
}

fn fract(v: f32) -> f32 {
    v - libm::floorf(v)
}

fn mix(a: f32, b: f32, t: f32) -> f32 {
    a * (1.0 - t) + b * t
}

/// The two baked frames around `phase` (unorm16) of a clip of `count` frames, looping, and the share between them.
pub fn frames(phase: u32, count: u32) -> (u32, u32, f32) {
    let count = count.max(1);
    let at = (phase & 0xffff) as f32 / 65536.0 * count as f32;
    let a = (libm::floorf(at) as u32).min(count - 1);
    (a, (a + 1) % count, fract(at))
}

/// Joint `item` of the frame's palettes (`palette`'s thread `item`): its three rows. `None` past the frame's.
pub fn palette_joint(frame: &[u32], bake: &[u32], item: u32) -> Option<[[f32; 4]; 3]> {
    let stride = frame[CROWD_FRAME_STRIDE];
    let (which, joint) = (item / stride, item % stride);
    if which >= frame[CROWD_FRAME_SKINNED] * 2 {
        return None;
    }
    let row = frame[(frame[CROWD_FRAME_SKINNED_AT] + which / 2) as usize] as usize;
    let agent = frame[CROWD_FRAME_AGENTS_AT] as usize + row * CROWD_AGENT_WORDS;
    let (clips, phases, look) = if which & 1 == 1 {
        (CROWD_AGENT_CLIPS_BEFORE, CROWD_AGENT_PHASES_BEFORE, CROWD_AGENT_BLEND_BEFORE)
    } else {
        (CROWD_AGENT_CLIPS, CROWD_AGENT_PHASES, CROWD_AGENT_LOOK)
    };
    let (clips, phases) = (frame[agent + clips], frame[agent + phases]);
    let mut blend = (frame[agent + look] & 0xff) as f32 / 255.0;
    let clip = |index: u32| -> Option<usize> {
        let at = bake[BAKE_HEADER_CLIPS_AT] as usize + index as usize * BAKE_CLIP_WORDS;
        (index < bake[BAKE_HEADER_CLIPS] && joint < bake[at + BAKE_CLIP_JOINTS]).then_some(at)
    };
    let Some(a) = clip(clips & 0xffff) else {
        return Some([[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0]]);
    };
    let b = clip(clips >> 16);
    if b.is_none() {
        blend = 0.0;
    }
    let sample = |clip: usize, phase: u32, row: usize, k: usize| {
        let joints = bake[clip + BAKE_CLIP_JOINTS];
        let (f0, f1, t) = frames(phase, bake[clip + BAKE_CLIP_FRAMES]);
        let first = bake[clip + BAKE_CLIP_ROWS_AT] as usize + row * 4 + k;
        let of = |frame: u32| f(bake, first + ((frame * joints + joint) * BAKE_JOINT_WORDS) as usize);
        mix(of(f0), of(f1), t)
    };
    let mut out = [[0.0; 4]; 3];
    for (row, values) in out.iter_mut().enumerate() {
        for (k, value) in values.iter_mut().enumerate() {
            *value = sample(a, phases & 0xffff, row, k);
            if let (true, Some(b)) = (blend > 0.0, b) {
                *value = mix(*value, sample(b, phases >> 16, row, k), blend);
            }
        }
    }
    Some(out)
}

/// Every palette of the frame, a joint after a joint.
pub fn palettes(frame: &[u32], bake: &[u32]) -> Vec<[[f32; 4]; 3]> {
    (0..).map_while(|item| palette_joint(frame, bake, item)).collect()
}

/// The LOD slot of a tier at a distance; `None`: a tier that is not drawn.
pub fn slot_of(tier: u32, distance: f32, lod1: f32) -> Option<u32> {
    match tier {
        CROWD_TIER_SKINNED => Some(u32::from(distance >= lod1)),
        CROWD_TIER_FAR..=CROWD_TIER_CARD => Some(tier),
        _ => None,
    }
}

/// The bin of the view that agent `row` draws in, or `None` when a test leaves it out.
pub fn bin_of(view: &[u32], frame: &[u32], row: u32) -> Option<u32> {
    let agent = frame[CROWD_FRAME_AGENTS_AT] as usize + row as usize * CROWD_AGENT_WORDS;
    let packed = frame[agent + CROWD_AGENT_ARCHETYPE];
    let flags = packed >> 16;
    if flags & CROWD_HIDDEN != 0 {
        return None;
    }
    let entry = frame[CROWD_FRAME_ARCHETYPES_AT] as usize + (packed & 0xffff) as usize * CROWD_ARCHETYPE_WORDS;
    let rules = view[CROWD_VIEW_FLAGS];
    if rules & CROWD_CASTERS != 0
        && (flags & CROWD_AGENT_CASTS == 0 || frame[entry + CROWD_ARCHETYPE_FLAGS] & CROWD_ARCHETYPE_CASTS == 0)
    {
        return None;
    }
    let height = f(frame, entry + CROWD_ARCHETYPE_HEIGHT);
    let reach = f(frame, entry + CROWD_ARCHETYPE_RADIUS).max(height * 0.5);
    let half = [reach, height * 0.5, reach];
    let at = vec3(frame, agent);
    let centre = [at[0], at[1] + height * 0.5, at[2]];
    for p in 0..view[CROWD_VIEW_PLANE_COUNT].min(CROWD_PLANES) as usize {
        let plane = CROWD_VIEW_PLANES + p * 4;
        let n = vec3(view, plane);
        let side: f32 = (0..3).map(|i| n[i] * centre[i] + n[i].abs() * half[i]).sum();
        if side + f(view, plane + 3) < 0.0 {
            return None;
        }
    }
    let square = |v: [f32; 3]| v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
    let away = |from: [f32; 3]| square([centre[0] - from[0], centre[1] - from[1], centre[2] - from[2]]);
    let threshold = f(view, CROWD_VIEW_SIZE + 3);
    if rules & CROWD_RULE_LAYER != 0 {
        let least = threshold * f(view, CROWD_VIEW_NEAR);
        if square(half) < least * least {
            return None;
        }
    }
    if rules & CROWD_RULE_EYE != 0 && square(half) < threshold * threshold * away(vec3(view, CROWD_VIEW_SIZE)) {
        return None;
    }
    let distance2 = away(vec3(view, CROWD_VIEW_EYE));
    let most = f(frame, entry + CROWD_ARCHETYPE_DISTANCE);
    if most > 0.0 && distance2 > most * most {
        return None;
    }
    let tier = (frame[agent + CROWD_AGENT_LOOK] >> 16) & 0xff;
    let slot = slot_of(tier, libm::sqrtf(distance2), f(frame, entry + CROWD_ARCHETYPE_LOD1))?;
    let local = frame[entry + CROWD_ARCHETYPE_BINS + slot as usize];
    (local != CROWD_NONE).then(|| view[CROWD_VIEW_FIRST_BIN] + local)
}

/// The cull of one view: each agent it keeps takes its bin's next slot of `list`, and the bin's `args` count its
/// chunks. In agent order (a GPU's threads take the slots in any order).
pub fn cull(view: &[u32], frame: &[u32], list: &mut [u32], args: &mut [u32]) {
    for row in 0..frame[CROWD_FRAME_AGENTS] {
        let Some(bin) = bin_of(view, frame, row) else {
            continue;
        };
        let header = frame[CROWD_FRAME_BINS_AT] as usize + bin as usize * CROWD_BIN_WORDS;
        let chunks = frame[header + CROWD_BIN_CHUNKS];
        let count = &mut args[bin as usize * CROWD_ARGS_WORDS + 1];
        list[(frame[header + CROWD_BIN_FIRST] + *count / chunks) as usize] = row;
        *count += chunks;
    }
}

/// Which chunk pulls the vertex: the kinds' own parts of the stage.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tier {
    Skinned,
    Animated,
    Card,
}

/// A vertex a crowd kind's stage gives the template.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Pulled {
    /// The agent's row.
    pub agent: u32,
    /// Its place, this frame's space, and where it was, last frame's.
    pub world: [f32; 3],
    pub previous: [f32; 3],
    /// Turned with the agent, not normalised.
    pub normal: [f32; 3],
    /// The model's tangent turned with the joints and the agent, not normalised, and the bitangent's sign; all 0
    /// where the tier has none (a part without the stream, a vertex animation, a card), which the fragment stage
    /// shades in the derivatives' frame.
    pub tangent: [f32; 4],
    pub uv: [f32; 2],
    pub colour: [f32; 3],
    /// The place the hashed cutout's threshold is made from (`crowd_rest`): its vertex before the pose, the same
    /// whatever the agent does.
    pub hashed: [f32; 3],
}

fn turn(yaw: f32, v: [f32; 3]) -> [f32; 3] {
    let (c, s) = (libm::cosf(yaw), libm::sinf(yaw));
    [c * v[0] + s * v[2], v[1], c * v[2] - s * v[0]]
}

fn add(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

/// Vertex `vertex_index` of instance `instance` of a bin's draw: `None` for a corner past the part's.
pub fn pull(
    tier: Tier,
    frame: &[u32],
    bake: &[u32],
    list: &[u32],
    palettes: &[[[f32; 4]; 3]],
    vertex_index: u32,
    instance: u32,
) -> Option<Pulled> {
    let header = (frame[CROWD_FRAME_BINS_AT] + vertex_index / CROWD_STEP * CROWD_BIN_WORDS as u32) as usize;
    let chunks = frame[header + CROWD_BIN_CHUNKS];
    let row = list[(frame[header + CROWD_BIN_FIRST] + instance / chunks) as usize];
    let packed = frame[header + CROWD_BIN_PART];
    let facing_at = (frame[CROWD_FRAME_VIEWS_AT] + frame[header + CROWD_BIN_VIEW] * CROWD_FACING_WORDS as u32) as usize;
    let agent = frame[CROWD_FRAME_AGENTS_AT] as usize + row as usize * CROWD_AGENT_WORDS;
    let entry = bake[BAKE_HEADER_ROWS_AT] as usize + (packed >> 3) as usize * BAKE_ROW_WORDS;
    let part = bake[entry + BAKE_ROW_PARTS + (packed & 7) as usize] as usize;
    let corner = instance % chunks * CROWD_STEP + vertex_index % CROWD_STEP;
    if corner >= bake[part + BAKE_PART_CORNERS] {
        return None;
    }
    let vertex = bake[(bake[part + BAKE_PART_INDICES_AT] + corner) as usize];
    let at = (bake[part + BAKE_PART_VERTICES_AT] + vertex * bake[part + BAKE_PART_STRIDE]) as usize;
    let clip = |before: bool| {
        let word = if before { CROWD_AGENT_CLIPS_BEFORE } else { CROWD_AGENT_CLIPS };
        let index = (frame[agent + word] & 0xffff).min(bake[BAKE_HEADER_CLIPS] - 1);
        bake[BAKE_HEADER_CLIPS_AT] as usize + index as usize * BAKE_CLIP_WORDS
    };
    let place = vec3(frame, agent + CROWD_AGENT_POSITION);
    let w = f(frame, facing_at + 3);
    let facing = vec3(frame, facing_at);
    let to = [facing[0] - place[0] * w, facing[1] - place[1] * w, facing[2] - place[2] * w];
    let eye_yaw = if to[0].abs() + to[2].abs() < 1e-6 { 0.0 } else { libm::atan2f(to[0], to[2]) };
    let card = [(vertex & 1) as f32, (vertex >> 1 & 1) as f32];

    // The model's tangent, where the skinned part has the stream (`BAKE_PART_TANGENT`); the other tiers have none.
    let tangent_at = if tier == Tier::Skinned { bake[part + BAKE_PART_TANGENT] as usize } else { 0 };
    let tangent = if tangent_at == 0 { [0.0; 4] } else { core::array::from_fn(|k| f(bake, at + tangent_at + k)) };
    let local = |before: bool| -> ([f32; 3], [f32; 3], [f32; 4]) {
        let rest = (vec3(bake, at), vec3(bake, at + BAKE_VERTEX_NORMAL), tangent);
        match tier {
            Tier::Skinned => {
                let influences = bake[part + BAKE_PART_INFLUENCES] as usize;
                let palette = (frame[agent + CROWD_AGENT_PALETTE] * 2 + u32::from(before)) * frame[CROWD_FRAME_STRIDE];
                let joints_at = at + BAKE_VERTEX_JOINTS;
                let mut rows = [[0.0f32; 4]; 3];
                let mut total = 0.0;
                for k in 0..influences {
                    let weight = f(bake, joints_at + influences / 2 + k);
                    if weight == 0.0 {
                        continue;
                    }
                    let joint = bake[joints_at + k / 2] >> ((k & 1) * 16) & 0xffff;
                    let of = &palettes[(palette + joint) as usize];
                    for (sum, row) in rows.iter_mut().zip(of) {
                        for (a, b) in sum.iter_mut().zip(row) {
                            *a += b * weight;
                        }
                    }
                    total += weight;
                }
                if total == 0.0 {
                    return rest;
                }
                let dot = |row: [f32; 4], v: [f32; 3]| row[0] * v[0] + row[1] * v[1] + row[2] * v[2];
                // the tangent lies in the surface: it turns with the joints as the normal does, and keeps its sign
                let along = [tangent[0], tangent[1], tangent[2]];
                let turned = rows.map(|row| dot(row, along));
                (
                    rows.map(|row| (dot(row, rest.0) + row[3]) / total),
                    rows.map(|row| dot(row, rest.1)),
                    [turned[0], turned[1], turned[2], tangent[3]],
                )
            }
            Tier::Animated => {
                let clip = clip(before);
                let count = bake[clip + BAKE_CLIP_VAT_FRAMES];
                if count == 0 {
                    return rest;
                }
                let word = if before { CROWD_AGENT_PHASES_BEFORE } else { CROWD_AGENT_PHASES };
                let (a, b, t) = frames(frame[agent + word], count);
                let texel = |frame: u32| {
                    let texel = (bake[clip + BAKE_CLIP_VAT_FIRST] + frame) * bake[part + BAKE_PART_VERTICES] + vertex;
                    (bake[part + BAKE_PART_VAT_AT] + texel * BAKE_TEXEL_WORDS) as usize
                };
                let (a, b) = (texel(a), texel(b));
                let between = |k: usize| {
                    let (a, b) = (vec3(bake, a + k), vec3(bake, b + k));
                    [0, 1, 2].map(|i| mix(a[i], b[i], t))
                };
                (between(0), between(3), [0.0; 4])
            }
            Tier::Card => {
                let x = (card[0] * 2.0 - 1.0) * f(bake, part + BAKE_PART_HALF_WIDTH);
                let y = mix(f(bake, part + BAKE_PART_BOTTOM), f(bake, part + BAKE_PART_TOP), card[1]);
                ([x, y, 0.0], [0.0, 0.0, 1.0], [0.0; 4])
            }
        }
    };
    let yaw = |word: usize| if tier == Tier::Card { eye_yaw } else { f(frame, agent + word) };
    let (now, before) = (local(false), local(true));
    let mut out = Pulled {
        agent: row,
        world: add(turn(yaw(CROWD_AGENT_HEADING), now.0), place),
        previous: add(turn(yaw(CROWD_AGENT_HEADING_BEFORE), before.0), vec3(frame, agent + CROWD_AGENT_BEFORE)),
        normal: turn(yaw(CROWD_AGENT_HEADING), now.1),
        tangent: {
            let along = turn(yaw(CROWD_AGENT_HEADING), [now.2[0], now.2[1], now.2[2]]);
            [along[0], along[1], along[2], now.2[3]]
        },
        uv: [0.0; 2],
        colour: [1.0; 3],
        hashed: if tier == Tier::Card { now.0 } else { vec3(bake, at) },
    };
    if tier == Tier::Card {
        let card_clip = bake[clip(false) + BAKE_CLIP_CARD];
        if card_clip != CROWD_NONE {
            let of = |word: usize| bake[part + word].max(1);
            let (directions, count) = (of(BAKE_PART_DIRECTIONS), of(BAKE_PART_FRAMES));
            let (columns, rows) = (of(BAKE_PART_COLUMNS), of(BAKE_PART_ROWS));
            let turns = fract((eye_yaw - f(frame, agent + CROWD_AGENT_HEADING)) / 6.283_185_5 + 0.5 / directions as f32);
            let direction = (libm::floorf(turns * directions as f32) as u32).min(directions - 1);
            let tile = (card_clip * directions + direction) * count + frames(frame[agent + CROWD_AGENT_PHASES], count).0;
            out.uv = [
                ((tile % columns) as f32 + card[0]) / columns as f32,
                ((tile / columns) as f32 + 1.0 - card[1]) / rows as f32,
            ];
        }
        return Some(out);
    }
    out.uv = [f(bake, at + BAKE_VERTEX_UV), f(bake, at + BAKE_VERTEX_UV + 1)];
    let variants = bake[entry + BAKE_ROW_VARIANTS];
    if variants != 0 {
        let slots = bake[entry + BAKE_ROW_TINT_SLOTS].max(1);
        let variant = (frame[agent + CROWD_AGENT_LOOK] >> 8 & 0xff).min(variants - 1);
        let mask = f(bake, at + BAKE_VERTEX_MASK).clamp(0.0, 1.0);
        let slot = (libm::floorf(mask * slots as f32) as u32).min(slots - 1);
        out.colour = vec3(bake, (bake[entry + BAKE_ROW_TINTS_AT] + (variant * slots + slot) * 3) as usize);
    }
    Some(out)
}
