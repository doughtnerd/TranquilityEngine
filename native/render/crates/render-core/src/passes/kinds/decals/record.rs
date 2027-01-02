//! What the decals' shader reads (`shaders/kinds/decals_draw.wgsl`), put together from the decal and view tables'
//! values: a decal's record ([`decal`]) and a view's ([`view`]), as words in the WGSL structs' own order. Pure
//! functions. The offsets are held to the shader's structs by `render-shader/tests/kernels_decals.rs`.

use render_abi::tables::{decal_blend, decal_flags};

/// The words of a decal's record (`Decal`).
pub const DECAL_WORDS: usize = 48;
/// The words of a view's record (`DecalView`).
pub const VIEW_WORDS: usize = 56;

/// The bits of `Decal.flags` in the shader.
pub mod bits {
    pub const ALBEDO: u32 = 1;
    pub const NORMAL: u32 = 2;
    pub const MASK: u32 = 4;
    pub const MULTIPLY: u32 = 8;
    pub const MIRRORED: u32 = 16;
    pub const OCCLUSION: u32 = 32;
}

/// A decal's row, as its record is made from.
#[derive(Clone, Copy, Debug)]
pub struct Row<'a> {
    pub flags: u16,
    pub blend: u8,
    pub world: &'a [f32; 16],
    pub colour: [f32; 4],
    pub uv: [f32; 4],
    pub angle_fade: [f32; 2],
    pub edge_fade: [f32; 3],
    pub normal_blend: f32,
}

/// The inverse of the affine column-major `world` by its rows, and whether it mirrors. `None`: it has none (a box flat
/// on an axis, or numbers that are not), and the decal draws nothing.
pub fn inverse(world: &[f32; 16]) -> Option<([[f32; 4]; 3], bool)> {
    let m = |column: usize, row: usize| f64::from(world[column * 4 + row]);
    // the cofactors of the 3 by 3 part, in doubles: a decal's thinnest axis is centimetres beside metres
    let c = |a: usize, b: usize, r: usize, s: usize| m(a, r) * m(b, s) - m(a, s) * m(b, r);
    let rows = [
        [c(1, 2, 1, 2), c(1, 2, 2, 0), c(1, 2, 0, 1)],
        [c(2, 0, 1, 2), c(2, 0, 2, 0), c(2, 0, 0, 1)],
        [c(0, 1, 1, 2), c(0, 1, 2, 0), c(0, 1, 0, 1)],
    ];
    let det = m(0, 0) * rows[0][0] + m(0, 1) * rows[0][1] + m(0, 2) * rows[0][2];
    let turn = 1.0 / det;
    let mut out = [[0.0f32; 4]; 3];
    for (out, row) in out.iter_mut().zip(rows) {
        let moved = row[0] * m(3, 0) + row[1] * m(3, 1) + row[2] * m(3, 2);
        *out = [
            (row[0] * turn) as f32,
            (row[1] * turn) as f32,
            (row[2] * turn) as f32,
            (-moved * turn) as f32,
        ];
    }
    let whole = out.iter().flatten().all(|v| v.is_finite());
    (whole && det != 0.0).then_some((out, det < 0.0))
}

/// `v` in whole `steps` of 0 to 1, as `decals.ts` packs an edge fade.
fn quantised(v: f32, steps: f64) -> f32 {
    (libm::floor(f64::from(v.clamp(0.0, 1.0)) * steps + 0.5) / steps) as f32
}

/// A decal's record. `None` for a box with no inverse.
pub fn decal(row: &Row<'_>) -> Option<[u32; DECAL_WORDS]> {
    let (to_box, mirrored) = inverse(row.world)?;
    let mut out = [0u32; DECAL_WORDS];
    let mut put = |at: usize, values: &[f32]| {
        for (word, value) in out[at..].iter_mut().zip(values) {
            *word = value.to_bits();
        }
    };
    put(0, row.world);
    put(16, &to_box[0]);
    put(20, &to_box[1]);
    put(24, &to_box[2]);
    put(28, &row.colour);
    put(32, &row.uv);
    // the fade never ends where it starts: `smoothstep` of an empty span has no value
    let [start, end] = row.angle_fade;
    // three decimals, as `decals.ts` writes the share into its shader
    let share = quantised(row.normal_blend, 1000.0);
    put(36, &[start, end.min(start - 1e-4), share, 0.0]);
    let [side, bottom, top] = row.edge_fade;
    put(40, &[side.clamp(0.0, 0.5), quantised(bottom, 1023.0), quantised(top, 1023.0), 0.0]);
    let mut flags = 0;
    if row.blend == decal_blend::MULTIPLY {
        flags |= bits::MULTIPLY;
    } else {
        for (affects, bit) in [
            (decal_flags::AFFECTS_ALBEDO, bits::ALBEDO),
            (decal_flags::AFFECTS_NORMAL, bits::NORMAL),
            (decal_flags::AFFECTS_MASK, bits::MASK),
            (decal_flags::MASK_OCCLUSION, bits::OCCLUSION),
        ] {
            if row.flags & affects != 0 {
                flags |= bit;
            }
        }
    }
    if mirrored {
        flags |= bits::MIRRORED;
    }
    out[44] = flags;
    Some(out)
}

/// The inverse of a camera's world-to-view matrix (column-major, a turn and a move).
pub fn camera_world(view: &[f32; 16]) -> [f32; 16] {
    let mut out = [0.0f32; 16];
    for column in 0..3 {
        for row in 0..3 {
            out[column * 4 + row] = view[row * 4 + column];
        }
        out[12 + column] = -(view[column * 4] * view[12]
            + view[column * 4 + 1] * view[13]
            + view[column * 4 + 2] * view[14]);
    }
    out[15] = 1.0;
    out
}

/// A view's record, of its `View` columns, the frame's `time` in seconds and the `size` of the view's target in pixels
/// (the last two a registered shader's alone: `decals_graph.wgsl`'s `GraphView`).
pub fn view(
    view_projection: &[f32; 16],
    view: &[f32; 16],
    projection: &[f32; 16],
    time: f32,
    size: [u32; 2],
    mip_bias: f32,
) -> [u32; VIEW_WORDS] {
    let mut out = [0u32; VIEW_WORDS];
    let world = camera_world(view);
    let orthographic = if projection[15] == 1.0 { 1.0 } else { 0.0 };
    let kind = [orthographic, time, size[0] as f32, size[1] as f32];
    let values = view_projection.iter().chain(view).chain(&world).chain(&kind).chain(core::iter::once(&mip_bias));
    for (word, value) in out.iter_mut().zip(values) {
        *word = value.to_bits();
    }
    out
}

/// A decal's strength at `distance` metres from the eye (`decalRenderer.ts`' `distanceFade`): 1 with no
/// `draw_distance`, 0 from it on, and a line down to it over the `range` metres before.
pub fn distance_fade(distance: f32, draw_distance: f32, range: f32) -> f32 {
    if draw_distance <= 0.0 {
        1.0
    } else if distance >= draw_distance {
        0.0
    } else if range > 0.0 {
        ((draw_distance - distance) / range).min(1.0)
    } else {
        1.0
    }
}

/// Whether the box `world` (the unit cube's) is outside one of the view's `planes` (inside where
/// `a·x + b·y + c·z + d` is at least 0).
pub fn outside(world: &[f32; 16], planes: &[f32; 24]) -> bool {
    planes.as_chunks::<4>().0.iter().any(|p| {
        let along = |column: usize| {
            p[0] * world[column] + p[1] * world[column + 1] + p[2] * world[column + 2]
        };
        let reach = 0.5 * (along(0).abs() + along(4).abs() + along(8).abs());
        along(12) + p[3] + reach < 0.0
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A skewed, mirrored and moved box.
    const BOX: [f32; 16] = [
        2.0, 0.0, 0.0, 0.0, 0.5, -3.0, 0.0, 0.0, 0.0, 0.25, 0.1, 0.0, 10.0, -4.0, 7.0, 1.0,
    ];

    fn apply(m: &[f32; 16], p: [f32; 3]) -> [f32; 3] {
        core::array::from_fn(|r| m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r])
    }

    #[test]
    fn a_points_way_into_the_world_and_back_ends_where_it_began() {
        let (rows, mirrored) = inverse(&BOX).expect("a box with a volume");
        assert!(mirrored);
        for p in [[0.5, 0.5, 0.5], [-0.5, 0.25, -0.5], [0.0, 0.0, 0.0]] {
            let world = apply(&BOX, p);
            for (axis, row) in rows.iter().enumerate() {
                let back = row[0] * world[0] + row[1] * world[1] + row[2] * world[2] + row[3];
                assert!((back - p[axis]).abs() < 1e-5, "{p:?} axis {axis}: {back}");
            }
        }
        let mut plain = BOX;
        plain[5] = 3.0;
        assert!(!inverse(&plain).unwrap().1);
    }

    #[test]
    fn a_flat_box_and_one_of_no_number_have_no_inverse() {
        let mut flat = BOX;
        flat[8..11].fill(0.0);
        assert!(inverse(&flat).is_none());
        let mut broken = BOX;
        broken[0] = f32::NAN;
        assert!(inverse(&broken).is_none());
    }

    #[test]
    fn a_view_record_takes_a_view_point_back_to_the_world() {
        // turned a quarter about y, and moved
        let camera = [
            0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0, 3.0, -2.0, 5.0, 1.0,
        ];
        let world = camera_world(&camera);
        let p = [4.0, 5.0, 6.0];
        let back = apply(&world, apply(&camera, p));
        for axis in 0..3 {
            assert!((back[axis] - p[axis]).abs() < 1e-5, "{back:?}");
        }
        let mut projection = [0.0; 16];
        projection[11] = 1.0;
        let kind = |projection: &[f32; 16]| {
            let words = view(&camera, &camera, projection, 2.5, [640, 360], -0.9);
            [48, 49, 50, 51, 52].map(|at| f32::from_bits(words[at]))
        };
        assert_eq!(kind(&projection), [0.0, 2.5, 640.0, 360.0, -0.9]);
        (projection[11], projection[15]) = (0.0, 1.0);
        assert_eq!(kind(&projection), [1.0, 2.5, 640.0, 360.0, -0.9]);
    }

    #[test]
    fn a_decal_fades_out_over_the_range_before_its_distance() {
        assert_eq!(distance_fade(500.0, 0.0, 10.0), 1.0, "no distance: no limit");
        assert_eq!(distance_fade(10.0, 50.0, 10.0), 1.0);
        assert_eq!(distance_fade(45.0, 50.0, 10.0), 0.5);
        assert_eq!(distance_fade(50.0, 50.0, 10.0), 0.0);
        assert_eq!(distance_fade(49.9, 50.0, 0.0), 1.0, "a hard end");
    }

    #[test]
    fn a_box_is_outside_a_plane_when_all_of_it_is_behind() {
        // x at least 9: the box spans 10 - 1.25 to 10 + 1.25 there
        let mut planes = [0.0; 24];
        planes[..4].copy_from_slice(&[1.0, 0.0, 0.0, -11.2]);
        assert!(!outside(&BOX, &planes));
        planes[3] = -11.3;
        assert!(outside(&BOX, &planes));
        assert!(!outside(&BOX, &[0.0; 24]), "planes of zeros cull nothing");
    }

    #[test]
    fn a_record_holds_what_the_blend_and_the_affects_say() {
        let affects = decal_flags::AFFECTS_ALBEDO | decal_flags::AFFECTS_MASK | decal_flags::MASK_OCCLUSION;
        let mut row = Row {
            flags: decal_flags::LIVE | decal_flags::ENABLED | affects,
            blend: decal_blend::ALPHA,
            world: &BOX,
            colour: [0.1, 0.2, 0.3, 0.4],
            uv: [1.0, 2.0, 3.0, 4.0],
            angle_fade: [0.5, 0.5],
            edge_fade: [0.9, 0.5, 2.0],
            normal_blend: 0.33349,
        };
        let words = decal(&row).unwrap();
        let float = |at: usize| f32::from_bits(words[at]);
        assert_eq!(words[44], bits::ALBEDO | bits::MASK | bits::OCCLUSION | bits::MIRRORED);
        assert_eq!([float(28), float(31), float(32), float(35)], [0.1, 0.4, 1.0, 4.0]);
        assert!(float(37) < float(36), "the angle fade keeps a span");
        assert_eq!(float(38), 0.333);
        assert_eq!([float(40), float(42)], [0.5, 1.0], "the edges are held to the box");
        assert_eq!(float(41), 512.0 / 1023.0);
        row.blend = decal_blend::MULTIPLY;
        assert_eq!(decal(&row).unwrap()[44], bits::MULTIPLY | bits::MIRRORED);
    }
}
