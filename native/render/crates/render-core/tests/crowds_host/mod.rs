//! A small bake by hand, in the layout `crowds::layout` states: one archetype (row 1) with a part a LOD slot, two
//! clips of a two-joint skeleton, two tint variants. What the crowds' twin and frame tests draw.

#![allow(dead_code)]

use render_core::crowds::layout::*;

/// The archetype's row.
pub const ROW: u32 = 1;
pub const JOINTS: u32 = 2;
/// The corners of its parts by slot: the near one takes two instances an agent.
pub const CORNERS: [u32; 5] = [CROWD_STEP + 6, 6, 3, 3, 6];
/// Its tints: two variants of two slots.
pub const TINTS: [[f32; 3]; 4] = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0], [0.5, 0.5, 0.5]];

/// `CrowdArchetype.meshes` for the bake.
pub fn meshes() -> [u32; 5] {
    core::array::from_fn(|slot| {
        let joints = if slot <= CROWD_SLOT_FAR as usize { JOINTS } else { 0 };
        CORNERS[slot] | joints << MESH_JOINTS_SHIFT
    })
}

fn put(words: &mut Vec<u32>, values: &[f32]) {
    words.extend(values.iter().map(|value| value.to_bits()));
}

/// A joint that moves by `at`.
fn joint(words: &mut Vec<u32>, at: [f32; 3]) {
    put(words, &[1.0, 0.0, 0.0, at[0], 0.0, 1.0, 0.0, at[1], 0.0, 0.0, 1.0, at[2]]);
}

/// The bake. Clip 0: two frames; joint 0 at x 0 then x 1, joint 1 at y 2 in both; in the vertex animation, vertex `v`
/// of frame `f` is at (v, f, 0). Clip 1: one frame, joint 0 at z 4, no vertex animation, no card.
pub fn bake() -> Vec<u32> {
    made(false)
}

/// The tangent of the skinned parts' vertices in `bake_with_tangents`: along +X, a mirrored bitangent.
pub const TANGENT: [f32; 4] = [1.0, 0.0, 0.0, -1.0];

/// The bake, whose skinned parts have the model's tangents (`BAKE_PART_TANGENT`).
pub fn bake_with_tangents() -> Vec<u32> {
    made(true)
}

fn made(tangents: bool) -> Vec<u32> {
    let mut words = vec![0; BAKE_HEADER_WORDS];
    words[BAKE_HEADER_MAGIC] = BAKE_MAGIC;
    words[BAKE_HEADER_ROWS] = 2;
    words[BAKE_HEADER_CLIPS] = 2;

    let tints_at = words.len() as u32;
    for tint in TINTS {
        put(&mut words, &tint);
    }
    let mut parts = [0u32; 5];
    for (slot, part) in parts.iter_mut().enumerate() {
        let skinned = slot <= CROWD_SLOT_FAR as usize;
        let card = slot == CROWD_SLOT_CARD as usize;
        let (vertices, influences) = if card { (4u32, 0u32) } else { (3, if skinned { 4 } else { 0 }) };
        let tangent_at = if tangents && skinned { BAKE_VERTEX_JOINTS as u32 + influences / 2 + influences } else { 0 };
        let stride = BAKE_VERTEX_JOINTS as u32 + influences / 2 + influences + if tangent_at != 0 { 4 } else { 0 };
        let indices_at = words.len() as u32;
        words.extend((0..CORNERS[slot]).map(|k| if card { [0, 1, 2, 2, 1, 3][k as usize] } else { k % 3 }));
        let vertices_at = words.len() as u32;
        for v in 0..if card { 0 } else { vertices } {
            // position, normal, uv, the mask of the second tint slot for vertex 2
            put(&mut words, &[v as f32, 0.0, 0.0, 0.0, 0.0, 1.0, v as f32 * 0.25, 0.5]);
            put(&mut words, &[if v == 2 { 0.75 } else { 0.0 }]);
            if skinned {
                // vertex 0 by joint 0, vertex 1 by joint 1, vertex 2 by both
                words.extend([1 << 16, 0]);
                put(&mut words, &[[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.5, 0.5, 0.0, 0.0]][v as usize]);
            }
            if tangent_at != 0 {
                put(&mut words, &TANGENT);
            }
        }
        let vat_at = words.len() as u32;
        if slot == 3 {
            for frame in 0..2 {
                for v in 0..vertices {
                    put(&mut words, &[v as f32, frame as f32, 0.0, 0.0, 1.0, 0.0]);
                }
            }
        }
        *part = words.len() as u32;
        let mut record = [0u32; BAKE_PART_WORDS];
        record[BAKE_PART_CORNERS] = CORNERS[slot];
        record[BAKE_PART_INDICES_AT] = indices_at;
        record[BAKE_PART_VERTICES_AT] = vertices_at;
        record[BAKE_PART_STRIDE] = stride;
        record[BAKE_PART_VERTICES] = vertices;
        record[BAKE_PART_INFLUENCES] = influences;
        record[BAKE_PART_VAT_AT] = vat_at;
        record[BAKE_PART_TANGENT] = tangent_at;
        if card {
            record[BAKE_PART_HALF_WIDTH] = 0.5f32.to_bits();
            record[BAKE_PART_BOTTOM] = 0.0f32.to_bits();
            record[BAKE_PART_TOP] = 2.0f32.to_bits();
            // one clip, four directions, two frames
            record[BAKE_PART_COLUMNS] = 4;
            record[BAKE_PART_ROWS] = 2;
            record[BAKE_PART_DIRECTIONS] = 4;
            record[BAKE_PART_FRAMES] = 2;
        }
        words.extend(record);
    }
    let mut clip_rows = [0u32; 2];
    clip_rows[0] = words.len() as u32;
    for x in [0.0, 1.0] {
        joint(&mut words, [x, 0.0, 0.0]);
        joint(&mut words, [0.0, 2.0, 0.0]);
    }
    clip_rows[1] = words.len() as u32;
    joint(&mut words, [0.0, 0.0, 4.0]);
    joint(&mut words, [0.0, 0.0, 0.0]);
    words[BAKE_HEADER_CLIPS_AT] = words.len() as u32;
    words.extend([clip_rows[0], 2, JOINTS, 0, 2, 0]);
    words.extend([clip_rows[1], 1, JOINTS, 0, 0, CROWD_NONE]);
    words[BAKE_HEADER_ROWS_AT] = words.len() as u32;
    words.extend([0; BAKE_ROW_WORDS]);
    words.extend([tints_at, 2, 2, parts[0], parts[1], parts[2], parts[3], parts[4]]);
    words
}
