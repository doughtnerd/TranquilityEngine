//! A World's cascades against Babylon's (task C21): the shadow plan's cascade view rows for the reference harness's
//! `shadows3d` fixture (its camera at the `scene` and `yaw15` stations) and for a far larger scene, against what
//! Babylon.js 9.32's `CascadedShadowGenerator` holds for the same World. The casters' box and the splits are Babylon's to
//! the bit; the matrices were, until the plan stopped following Babylon where it is wrong (`babylon_tie`).
//!
//! **How the reference numbers were made** (once, by a scratch Vitest that is not kept): the fixture's World built
//! through the engine's API (`tools/render-core-frame/fixtures/shadows3d/scenes/main.scene.json`'s camera, sun and
//! meshes, the harness's shadow tier `HarnessShadows`: shadows medium, 4 cascades over 40 m, PCF), drawn on the core
//! frame (`CoreSurface` over the null-device build) for the inputs the host writes: the view row (`view_matrix`, the
//! projection's scales, `near`, `far`) and the sun's light row `direction`, read from the tables. Babylon on its
//! NullEngine (half-Z, CSM supported) set up as the engine sets it up: a `TargetCamera` posed as `cameraRig.ts` poses it
//! (the node's render-space matrix decomposed, `fov` 55°, `minZ` 0.1, `maxZ` the camera's far, 800 × 450), a
//! `DirectionalLight` along the node's normalised +Z (`lighting.ts`), a `CascadedShadowGenerator` of 1024 as
//! `shadowPasses.ts` configures it (stabilised, lambda 0.8, `shadowMaxZ` the tier's distance, PCF) with the cascade
//! cache's guard on each cascade's extents (`cascadeCache.ts`), and a caster mesh per casting node whose bounding info is
//! `InstanceBounds`' box of its instance (`meshBatches.ts`' casters sources, the engine's `meshBounds` local box under the
//! node's `f32` render-space matrix). Printed: the casters' bounding info (`f64` bits), each cascade's
//! `_transformMatrices[i]` (`f32` bits), its split (`prevBreakDistance`, `breakDistance` times the camera's range plus
//! its near, as `f32`) and its projection's `m[0]`. The larger scene adds two casters to the fixture's (a 400 m block of
//! ground at (30, −201, 120) and a 12 × 80 × 12 m tower at (−60, 40, 210) turned 45°) with a shadow distance of 300.

use render_abi::tables::{
    cascade_flags, frame_flags, light_flags, light_kind, shadow_filter, view_flags, CascadeView,
    Light, Pass, View,
};
use render_abi::{Capacities, FrameSettings, Status};
use render_plan::shadows::{plan_shadows, CasterBox, ShadowIn, ShadowPlanner};

mod babylon_tie;
use babylon_tie::off_babylon;

#[repr(C, align(64))]
#[derive(Clone, Copy)]
struct Align([u8; 64]);

fn block(bytes: u64) -> Vec<Align> {
    vec![Align([0; 64]); bytes as usize / 64 + 1]
}

/// One World's inputs as the host writes them, and Babylon's cascades.
struct Case {
    name: &'static str,
    view: [u32; 16],
    scales: [u32; 2],
    near_far: [u32; 2],
    direction: [u32; 3],
    /// The tier's `shadowDistance`.
    distance: f64,
    /// Babylon's casters' bounding info, min then max, `f64` bits.
    casters: [u64; 6],
    /// Each cascade's transform, split (near, far) and projection `m[0]`, `f32` bits.
    cascades: [([u32; 16], [u32; 2], u32); 4],
}

const CASES: [Case; 3] = [
    Case {
        name: "scene",
        view: [
            0x3f800000, 0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x3f7a67e1, 0xbe54e6d3,
            0x00000000, 0x00000000, 0x3e54e6d3, 0x3f7a67e1, 0x00000000, 0x80000000, 0xbf48360d,
            0x410584f5, 0x3f800000,
        ],
        scales: [0x3f8a4f8b, 0x3ff5e2be],
        near_far: [0x3dcccccd, 0x447a0000],
        direction: [0xbf2d5cee, 0xbf1eea83, 0x3eca41bf],
        distance: 40.0,
        casters: [
            0xc010e62386000000,
            0x0000000000000000,
            0xc031666673400000,
            0x40344ccccd000000,
            0x4024000000000000,
            0x4039960420000000,
        ],
        cascades: [
            (
                [
                    0x3e26c6b5, 0xbe317a6f, 0xbde02567, 0x00000000, 0x00000000, 0x3e81bf55,
                    0xbdcd779c, 0x00000000, 0x3e8ef378, 0x3dcf0ed5, 0x3d82c07b, 0x00000000,
                    0x3ff2c000, 0x3df00000, 0x3f944a3c, 0x3f800000,
                ],
                [0x3dcccccd, 0x4017db7a],
                0x3ea57eb5,
            ),
            (
                [
                    0x3d979d5f, 0xbda15808, 0xbd4bc4e9, 0x00000000, 0x00000000, 0x3debe782,
                    0xbd3ac9d4, 0x00000000, 0x3e01f49c, 0x3d3c3c08, 0x3cedbb0f, 0x00000000,
                    0x3f050000, 0xbb800000, 0x3f31e81e, 0x3f800000,
                ],
                [0x4017db7a, 0x40b3851f],
                0x3e167330,
            ),
            (
                [
                    0x3d016535, 0xbd09b2db, 0xbcc0b0c9, 0x00000000, 0x00000000, 0x3d495508,
                    0xbcb0a20c, 0x00000000, 0x3d5dd214, 0x3ca0a5fe, 0x3c60ce3e, 0x00000000,
                    0xbd840000, 0xbd500000, 0x3f0caff2, 0x3f800000,
                ],
                [0x40b3851f, 0x41529112],
                0x3d8066b9,
            ),
            (
                [
                    0x3c282d7d, 0xbc32f83d, 0xbc8b6623, 0x00000000, 0x00000000, 0x3c82d674,
                    0xbc7f9092, 0x00000000, 0x3c9026ff, 0x3bd0cc45, 0x3c22a1d2, 0x00000000,
                    0xbea20000, 0xbd880000, 0x3f2c942e, 0x3f800000,
                ],
                [0x41529112, 0x42200000],
                0x3ca6e2bb,
            ),
        ],
    },
    Case {
        name: "yaw15",
        view: [
            0x3f7746ea, 0x3d5c6979, 0x3e819e9c, 0x00000000, 0x2ff26974, 0x3f7a67e1, 0xbe54e6d2,
            0x00000000, 0xbe8483ee, 0x3e4da5af, 0x3f71df98, 0x00000000, 0xc00483ee, 0xbf56b855,
            0x410140d0, 0x3f800000,
        ],
        scales: [0x3f8a4f8b, 0x3ff5e2be],
        near_far: [0x3dcccccd, 0x447a0000],
        direction: [0xbf2d5cee, 0xbf1eea83, 0x3eca41bf],
        distance: 40.0,
        casters: [
            0xc010e62386000000,
            0x0000000000000000,
            0xc031666673400000,
            0x40344ccccd000000,
            0x4024000000000000,
            0x4039960420000000,
        ],
        cascades: [
            (
                [
                    0x3e26c6b5, 0xbe317a6f, 0xbde02567, 0x00000000, 0x00000000, 0x3e81bf55,
                    0xbdcd779c, 0x00000000, 0x3e8ef378, 0x3dcf0ed5, 0x3d82c07b, 0x00000000,
                    0x3fed8000, 0x3e340000, 0x3f9902ed, 0x3f800000,
                ],
                [0x3dcccccd, 0x4017db7a],
                0x3ea57eb5,
            ),
            (
                [
                    0x3d979d5f, 0xbda15808, 0xbd4bc4e9, 0x00000000, 0x00000000, 0x3debe782,
                    0xbd3ac9d4, 0x00000000, 0x3e01f49c, 0x3d3c3c08, 0x3cedbb0f, 0x00000000,
                    0x3eec0000, 0x3da80000, 0x3f3fc35d, 0x3f800000,
                ],
                [0x4017db7a, 0x40b3851f],
                0x3e167330,
            ),
            (
                [
                    0x3d016535, 0xbd09b2db, 0xbcb5c0de, 0x00000000, 0x00000000, 0x3d495508,
                    0xbca69b74, 0x00000000, 0x3d5dd214, 0x3ca0a5fe, 0x3c540bad, 0x00000000,
                    0xbdfc0000, 0x3d100000, 0x3f133b84, 0x3f800000,
                ],
                [0x40b3851f, 0x41529112],
                0x3d8066b9,
            ),
            (
                [
                    0x3c282d7d, 0xbc32f83d, 0xbc8b6623, 0x00000000, 0x00000000, 0x3c82d674,
                    0xbc7f9092, 0x00000000, 0x3c9026ff, 0x3bd0cc45, 0x3c22a1d2, 0x00000000,
                    0xbebe0000, 0x3c600000, 0x3f2c942d, 0x3f800000,
                ],
                [0x41529112, 0x42200000],
                0x3ca6e2bb,
            ),
        ],
    },
    Case {
        name: "far larger scene",
        view: [
            0x3f800000, 0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x3f7a67e1, 0xbe54e6d3,
            0x00000000, 0x00000000, 0x3e54e6d3, 0x3f7a67e1, 0x00000000, 0x80000000, 0xbf48360d,
            0x410584f5, 0x3f800000,
        ],
        scales: [0x3f8a4f8b, 0x3ff5e2be],
        near_far: [0x3dcccccd, 0x447a0000],
        direction: [0xbf2d5cee, 0xbf1eea83, 0x3eca41bf],
        distance: 300.0,
        casters: [
            0xc065400000000000,
            0xc079100000000000,
            0xc054000000000000,
            0x406cc00000000000,
            0x4054000000000000,
            0x4074000000000000,
        ],
        cascades: [
            (
                [
                    0x3ccce9a9, 0xbcda0fe1, 0xbc89b360, 0x00000000, 0x00000000, 0x3d1f6aa5,
                    0xbc7c7382, 0x00000000, 0x3d2fa3b7, 0x3c7e67d9, 0x3c20a699, 0x00000000,
                    0x3c600000, 0xbcf00000, 0x3f0434bb, 0x3f800000,
                ],
                [0x3dcccccd, 0x4179b68b],
                0x3d4b56a8,
            ),
            (
                [
                    0x3c46ce5a, 0xbc539041, 0xbc0598d6, 0x00000000, 0x00000000, 0x3c9aaa6f,
                    0xbbf4ed86, 0x00000000, 0x3caa67bd, 0x3bf6d2f4, 0x3b9bdcf9, 0x00000000,
                    0xbeaf0000, 0xbd940000, 0x3ecd90f0, 0x3f800000,
                ],
                [0x4179b68b, 0x4209912f],
                0x3cc5475c,
            ),
            (
                [
                    0x3bb074f2, 0xbbbbc7b4, 0xbb6d2824, 0x00000000, 0x00000000, 0x3c094755,
                    0xbb5964c9, 0x00000000, 0x3c173fad, 0x3b5b13a5, 0x3b0a5769, 0x00000000,
                    0xbedd0000, 0xbda40000, 0x3ebdffae, 0x3f800000,
                ],
                [0x4209912f, 0x429ade1c],
                0x3c2f19e8,
            ),
            (
                [
                    0x3ab1cbbc, 0xbabd347d, 0xba7d35f9, 0x00000000, 0x00000000, 0x3b0a5204,
                    0xba681c21, 0x00000000, 0x3b18657e, 0x3a5cbd3b, 0x3a13b4d0, 0x00000000,
                    0xbed20000, 0xbd900000, 0x3ead17e5, 0x3f800000,
                ],
                [0x429ade1c, 0x43960000],
                0x3b306e10,
            ),
        ],
    },
];

fn floats<const N: usize>(bits: [u32; N]) -> [f32; N] {
    bits.map(f32::from_bits)
}

fn hex<const N: usize>(v: &[f32; N]) -> String {
    v.iter()
        .map(|x| format!("{:08x}", x.to_bits()))
        .collect::<Vec<_>>()
        .join(" ")
}

/// The plan's four cascade view rows for `case`: (transform, split, normal bias, min z, max z).
fn plan(case: &Case) -> Vec<([f32; 16], [f32; 2], f32, f32, f32)> {
    let mut b = [
        block(Light::block_bytes(2)),
        block(View::block_bytes(4)),
        block(Pass::block_bytes(32)),
        block(CascadeView::block_bytes(8)),
    ];
    // SAFETY: each block holds its table's `block_bytes` on a 64-byte boundary and outlives the accessors.
    let (lights, views, passes, cascades) = unsafe {
        (
            Light::from_block(b[0].as_mut_ptr().cast(), 2),
            View::from_block(b[1].as_mut_ptr().cast(), 4),
            Pass::from_block(b[2].as_mut_ptr().cast(), 32),
            CascadeView::from_block(b[3].as_mut_ptr().cast(), 8),
        )
    };
    let [sx, sy] = floats(case.scales);
    let [near, far] = floats(case.near_far);
    let d = floats(case.direction);
    // SAFETY: one slice of a column at a time, nothing else holds the tables.
    unsafe {
        views.column_mut(View::flags)[0] = view_flags::MAIN;
        views.column_mut(View::view_matrix)[0] = floats(case.view);
        let mut p = [0.0; 16];
        p[0] = sx;
        p[5] = sy;
        views.column_mut(View::projection)[0] = p;
        views.column_mut(View::near)[0] = near;
        views.column_mut(View::far)[0] = far;
        lights.column_mut(Light::flags)[0] = light_flags::LIVE
            | light_flags::ENABLED
            | light_flags::CASTS_SHADOWS
            | light_flags::CASCADED
            | light_flags::MAIN;
        lights.column_mut(Light::kind)[0] = light_kind::DIRECTIONAL;
        lights.column_mut(Light::direction)[0] = [d[0], d[1], d[2], 0.0];
        lights.column_mut(Light::shadow_filter)[0] = shadow_filter::PCF;
        lights.column_mut(Light::shadow_params)[0] = [0.001, 0.02, 0.3, 100.0];
    }
    let settings = FrameSettings {
        flags: frame_flags::CORE_FRAME,
        shadow_quality: 2,
        shadow_map_log2: 10,
        shadow_cascades: 4,
        cascaded_lights: 4,
        cascade_lambda: 0.8,
        cascade_blend: 0.1,
        shadow_distance: case.distance,
        view_count: 1,
        ..FrameSettings::default()
    };
    let mut planner = ShadowPlanner::default();
    let caps = Capacities {
        lights: 2,
        casters: 64,
        ..Capacities::default()
    };
    assert_eq!(planner.reserve(&caps, 0), Status::Ok);
    let c = case.casters.map(f64::from_bits);
    let input = ShadowIn {
        settings: &settings,
        lights: &lights,
        views: &views,
        view_rows: 1,
        pass_first: 0,
        casters: Some(([c[0], c[1], c[2]], [c[3], c[4], c[5]])),
        epoch: 1,
        clusters: false,
        paged: Default::default(),
    };
    let out = plan_shadows(&mut planner, &input, &passes, &cascades);
    assert_eq!(out.cascades, 4, "{}", case.name);
    // SAFETY: read only.
    unsafe {
        (0..4)
            .map(|i| {
                assert_ne!(
                    cascades.column(CascadeView::flags)[i] & cascade_flags::DEPTH_CLAMP,
                    0
                );
                (
                    cascades.column(CascadeView::view_projection)[i],
                    cascades.column(CascadeView::split)[i],
                    cascades.column(CascadeView::normal_bias)[i],
                    cascades.column(CascadeView::min_z)[i],
                    cascades.column(CascadeView::max_z)[i],
                )
            })
            .collect()
    }
}

/// Some of the fixture's casters (a quad turned half round, a mirrored cube turned 30°, a cube turned 15°, a sphere, the
/// pillar, a mirrored cube): the engine's `meshBounds` box and the node's `f32` render-space matrix, and the box
/// `InstanceBounds` makes of them (`f64` bits), printed by the same scratch Vitest.
const CASTER_BOXES: [([u32; 6], [u32; 16], [u64; 6]); 6] = [
    (
        [
            0xbf000000, 0xbf000000, 0x80000000, 0x3f000000, 0x3f000000, 0x80000000,
        ],
        [
            0xbfa66666, 0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x3fa66666, 0x00000000,
            0x00000000, 0x00000000, 0x00000000, 0xbfa66666, 0x00000000, 0xbff33333, 0x3f666666,
            0x3faf9db2, 0x3f800000,
        ],
        [
            0xc004666660000000,
            0x3fd0000000000000,
            0x3ff5f3b640000000,
            0xbff4000000000000,
            0x3ff8ccccc0000000,
            0x3ff5f3b640000000,
        ],
    ),
    (
        [
            0xbf000000, 0xbf000000, 0xbf000000, 0x3f000000, 0x3f000000, 0x3f000000,
        ],
        [
            0xbf478842, 0x00000000, 0x3ee66664, 0x00000000, 0x00000000, 0x3f666666, 0x00000000,
            0x00000000, 0x3ee66664, 0x00000000, 0x3f478842, 0x00000000, 0x00000000, 0x3f19999a,
            0x40152f1b, 0x3f800000,
        ],
        [
            0xbfe3abb740000000,
            0x3fc3333380000000,
            0x3ffb75eb20000000,
            0x3fe3abb740000000,
            0x3ff0ccccd0000000,
            0x400790d130000000,
        ],
    ),
    (
        [
            0xbf000000, 0xbf000000, 0xbf000000, 0x3f000000, 0x3f000000, 0x3f000000,
        ],
        [
            0x3ff746ea, 0x00000000, 0xbf0483ef, 0x00000000, 0x00000000, 0x40000000, 0x00000000,
            0x00000000, 0x3f0483ef, 0x00000000, 0x3ff746ea, 0x00000000, 0xc0400000, 0x3f800000,
            0x41526666, 0x3f800000,
        ],
        [
            0xc010e62386000000,
            0x0000000000000000,
            0x4027d9bafd000000,
            0xbffc6771e8000000,
            0x4000000000000000,
            0x402cbfde83000000,
        ],
    ),
    (
        [
            0xbf000000, 0xbf000000, 0xbf000000, 0x3f000000, 0x3f000000, 0x3f000000,
        ],
        [
            0x40800000, 0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x40800000, 0x00000000,
            0x00000000, 0x00000000, 0x00000000, 0x40800000, 0x00000000, 0x40a00000, 0x40000000,
            0x41bcb021, 0x3f800000,
        ],
        [
            0x4008000000000000,
            0x0000000000000000,
            0x4035960420000000,
            0x401c000000000000,
            0x4010000000000000,
            0x4039960420000000,
        ],
    ),
    (
        [
            0xbf000000, 0xbf000000, 0xbf000000, 0x3f000000, 0x3f000000, 0x3f000000,
        ],
        [
            0x3f19999a, 0x00000000, 0x00000000, 0x00000000, 0x00000000, 0x41200000, 0x00000000,
            0x00000000, 0x00000000, 0x00000000, 0x3f19999a, 0x00000000, 0x41a00000, 0x40a00000,
            0x00000000, 0x3f800000,
        ],
        [
            0x4033b33333000000,
            0x0000000000000000,
            0xbfd3333340000000,
            0x40344ccccd000000,
            0x4024000000000000,
            0x3fd3333340000000,
        ],
    ),
    (
        [
            0xbf000000, 0xbf000000, 0xbf000000, 0x3f000000, 0x3f000000, 0x3f000000,
        ],
        [
            0xbecccccd, 0x80000000, 0x80000000, 0x00000000, 0x00000000, 0x3ecccccd, 0x00000000,
            0x00000000, 0x00000000, 0x00000000, 0x3ecccccd, 0x00000000, 0xc0200000, 0x3fc00000,
            0xc189999a, 0x3f800000,
        ],
        [
            0xc00599999a000000,
            0x3ff4cccccc000000,
            0xc031666673400000,
            0xc002666666000000,
            0x3ffb333334000000,
            0xc03100000cc00000,
        ],
    ),
];

#[test]
fn the_casters_box_is_the_one_the_engine_gives_babylon() {
    let mut union = CasterBox::default();
    let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for (local, world, want) in &CASTER_BOXES {
        let (local, world) = (floats(*local), floats(*world));
        let mut one = CasterBox::default();
        one.take(&local, &world);
        union.take(&local, &world);
        let (a, b) = one.get().unwrap();
        let got = [a[0], a[1], a[2], b[0], b[1], b[2]].map(f64::to_bits);
        assert_eq!(got, *want, "{local:?} under {world:?}");
        for k in 0..3 {
            lo[k] = lo[k].min(f64::from_bits(want[k]));
            hi[k] = hi[k].max(f64::from_bits(want[3 + k]));
        }
    }
    assert_eq!(union.get(), Some((lo, hi)));
    assert_eq!(CasterBox::default().get(), None);
}

#[test]
fn each_cascade_of_a_world_is_babylons_within_the_stated_differences_and_its_split_to_the_bit() {
    let mut wrong = Vec::new();
    for case in &CASES {
        for (i, (got, want)) in plan(case).iter().zip(&case.cascades).enumerate() {
            let (transform, split, normal_bias, min_z, max_z) = *got;
            let want_transform = floats(want.0);
            // right is the slice's ball from the lens and the splits, and a depth range with room at both ends, not
            // Babylon's bits (`babylon_tie`: which differences, why, and how far)
            if let Some(what) = off_babylon(&transform, &want_transform, split[1], 1024) {
                wrong.push(format!(
                    "{} cascade {i} {what}\n  got  {}\n  want {}",
                    case.name,
                    hex(&transform),
                    hex(&want_transform)
                ));
            }
            if split.map(f32::to_bits) != want.1 {
                wrong.push(format!(
                    "{} cascade {i} split {} against {}",
                    case.name,
                    hex(&split),
                    hex(&floats(want.1))
                ));
            }
            // `cascadeNormalBias` with the drawn map's scale (Babylon's `m[0]` was its own map's), PCF's kernel at
            // softness 0.3 (1.5 texels)
            let m = transform.map(f64::from);
            let scale = (m[0] * m[0] + m[4] * m[4] + m[8] * m[8]).sqrt();
            let bias = (0.02f32 as f64 + 1.5 * 2.0 / (scale * 1024.0)) as f32;
            if (normal_bias / bias - 1.0).abs() > 1e-6 {
                wrong.push(format!(
                    "{} cascade {i} normal bias {normal_bias:e} against {bias:e}",
                    case.name
                ));
            }
            // `DirectionalLight.getDepthMinZ` and `getDepthMaxZ` on half-Z
            assert_eq!((min_z, max_z), (0.0, 1.0), "{} cascade {i}", case.name);
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}
