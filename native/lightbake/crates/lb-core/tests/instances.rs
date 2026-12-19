//! Instanced geometry (ADR 0807 §6) bakes as the same geometry written out in world space would, and a material's
//! texture over UV0 cuts it out where its alpha is below the cutoff.
mod common;
use common::{ground_texel, material, Builder};
use lb_core::instances::{InstanceInput, InstancesInput, MeshInput};
use lb_core::packed::{scene_from_bytes, scene_to_bytes_with};
use lb_core::{AtlasBake, AtlasResult, AtlasSettings, Scene};
use std::sync::atomic::AtomicBool;

fn bake(scene: &Scene, n: u32, samples: u32, bounces: u32) -> AtlasResult {
    let settings = AtlasSettings {
        atlas: 0,
        width: n,
        height: n,
        samples,
        bounces,
        directional: false,
        denoise: false,
        seed: 7,
    };
    let mut b = AtlasBake::new(scene, settings).unwrap();
    assert!(b.bake_all(scene, &|_, _| {}, &AtomicBool::new(false)));
    b.finish(scene)
}

/// A unit quad in its own space: x, z in [0, 1] at y = 0, normal +Y, UV0 = (x, z), one material slot.
struct UnitQuad {
    positions: Vec<f32>,
    normals: Vec<f32>,
    uv0: Vec<f32>,
    indices: Vec<u32>,
    slots: Vec<u32>,
}

fn unit_quad() -> UnitQuad {
    UnitQuad {
        positions: vec![0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 1.0],
        normals: [0.0, 1.0, 0.0].repeat(4),
        uv0: vec![0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0],
        indices: vec![0, 1, 2, 0, 2, 3],
        slots: vec![0, 0],
    }
}

impl UnitQuad {
    fn mesh(&self) -> MeshInput<'_> {
        MeshInput {
            positions: &self.positions,
            normals: &self.normals,
            uv0: &self.uv0,
            indices: &self.indices,
            slots: &self.slots,
        }
    }
}

/// The quad placed at y = 1, 1 m square centred over the origin, turned to face down (a mirror in y, so the
/// transform's determinant is negative and the normal matrix must turn its normal too).
const FACING_DOWN: [f32; 12] = [
    1.0, 0.0, 0.0, -0.5, 0.0, -1.0, 0.0, 1.0, 0.0, 0.0, 1.0, -0.5,
];

/// The ground under a point light, and the same square written out in world space (`flat`) or as an instance.
fn scene(flat: bool, albedo: f32) -> (Builder, u32) {
    let mut s = Builder::new();
    let ground = s.add_material(material([0.5; 3], [0.0; 3], false));
    let square = s.add_material(material([albedo; 3], [0.0; 3], false));
    s.ground(2.0, ground);
    if flat {
        s.quad(
            [-0.5, 1.0, -0.5],
            [1.0, 0.0, 0.0],
            [0.0, 0.0, 1.0],
            [0.0, -1.0, 0.0],
            [0.0, 0.0],
            [1.0, 1.0],
            square,
            lb_core::NOT_LIGHTMAPPED,
        );
    }
    s.point_light([0.0, 3.0, 0.0], [9.0; 3], 0.0, 0.0);
    s.uniform_env([0.3; 3]);
    (s, square)
}

fn with_instance(s: &Builder, square: u32, matrix: [f32; 12]) -> Scene {
    let mut scene = s.scene();
    let q = unit_quad();
    let meshes = [q.mesh()];
    let instances = [InstanceInput {
        mesh: 0,
        matrix,
        first_slot: 0,
        slot_count: 1,
    }];
    scene
        .set_instances(&InstancesInput {
            meshes: &meshes,
            instances: &instances,
            slots: &[square],
        })
        .unwrap();
    scene
}

#[test]
fn an_instance_shadows_and_bounces_like_the_same_triangles_in_world_space() {
    let n = 24;
    let (flat, _) = scene(true, 0.8);
    let (base, square) = scene(false, 0.8);
    let a = bake(&flat.scene(), n, 64, 2);
    let b = bake(&with_instance(&base, square, FACING_DOWN), n, 64, 2);
    // Same paths but for the last bits of the moved rays: the same light everywhere, the shadow in the same place.
    let (sa, sb): (f32, f32) = (a.irradiance.iter().sum(), b.irradiance.iter().sum());
    assert!((sa - sb).abs() <= 1e-3 * sa, "total {sa} vs {sb}");
    for (i, (x, y)) in a.irradiance.iter().zip(&b.irradiance).enumerate() {
        assert!(
            (x - y).abs() <= 0.02 * x.abs().max(0.05),
            "value {i}: {x} vs {y}"
        );
    }
    let shadowed = |r: &AtlasResult| {
        (0..n as usize)
            .flat_map(|y| (0..n as usize).map(move |x| (x, y)))
            .filter(|&(x, y)| {
                let (px, pz) = ground_texel(2.0, n as usize, x, y);
                px.abs() < 0.6 && pz.abs() < 0.6
            })
            .map(|(x, y)| r.irradiance[(y * n as usize + x) * 3])
            .sum::<f32>()
    };
    assert!(shadowed(&b) < 0.5 * shadowed(&bake(&base.scene(), n, 64, 2)));
}

#[test]
fn many_instances_of_one_mesh_each_shadow_where_they_stand() {
    let n = 32;
    let (mut base, square) = scene(false, 0.5);
    base.env = (0, 0, Vec::new()); // the point light alone: a shadow is black
    let mut scene = base.scene();
    let q = unit_quad();
    let meshes = [q.mesh()];
    // Two half-metre squares at y = 1: one over x < 0, one over x > 0, both z in [0.5, 1].
    let place = |x0: f32| [0.5, 0.0, 0.0, x0, 0.0, -1.0, 0.0, 1.0, 0.0, 0.0, 0.5, 0.5];
    let instances = [-1.0f32, 0.5].map(|x0| InstanceInput {
        mesh: 0,
        matrix: place(x0),
        first_slot: 0,
        slot_count: 1,
    });
    scene
        .set_instances(&InstancesInput {
            meshes: &meshes,
            instances: &instances,
            slots: &[square],
        })
        .unwrap();
    let r = bake(&scene, n, 1, 0);
    let at = |px: f32, pz: f32| {
        let x = (((px + 2.0) / 4.0) * n as f32) as usize;
        let y = (((pz + 2.0) / 4.0) * n as f32) as usize;
        r.irradiance[(y * n as usize + x) * 3]
    };
    // The light at (0, 3, 0) projects each square 1.5× onto the ground: x ∈ [-1.5, -0.75] and [0.75, 1.5],
    // z ∈ [0.75, 1.5].
    assert_eq!(at(-1.1, 1.1), 0.0);
    assert_eq!(at(1.1, 1.1), 0.0);
    assert!(at(0.0, 1.1) > 0.0, "between the squares is lit");
    assert!(at(-1.1, -1.1) > 0.0, "beside them is lit");
}

#[test]
fn a_texture_over_uv0_cuts_an_instance_out_where_its_alpha_is_below_the_cutoff() {
    let n = 32;
    let (mut base, _) = scene(false, 0.5);
    base.env = (0, 0, Vec::new());
    let mut m = material([0.5; 3], [0.0; 3], false);
    m[7] = 0.5; // alpha-tested
    let cut = base.add_material(m);
    let mut scene = with_instance(&base, cut, FACING_DOWN);
    // 4 × 1 texels: the two left (u < 0.5) clear, the two right opaque.
    let rgba = [
        [1.0, 1.0, 1.0, 0.0],
        [1.0, 1.0, 1.0, 0.0],
        [1.0; 4],
        [1.0; 4],
    ]
    .concat();
    scene
        .set_material_texture(cut, 4, 1, [1.0, 1.0], &rgba)
        .unwrap();
    let r = bake(&scene, n, 1, 0);
    let at = |px: f32, pz: f32| {
        let x = (((px + 2.0) / 4.0) * n as f32) as usize;
        let y = (((pz + 2.0) / 4.0) * n as f32) as usize;
        r.irradiance[(y * n as usize + x) * 3]
    };
    // UV0's u is the quad's x: the left half (world x < 0) lets the light through, the right half shadows.
    assert!(at(-0.5, 0.0) > 0.0, "under the clear half is lit");
    assert_eq!(at(0.5, 0.0), 0.0, "under the opaque half is in shadow");
}

#[test]
fn the_packed_scene_carries_instances_and_textures() {
    let n = 16;
    let (base, square) = scene(false, 0.8);
    let q = unit_quad();
    let meshes = [q.mesh()];
    let instances = [InstanceInput {
        mesh: 0,
        matrix: FACING_DOWN,
        first_slot: 0,
        slot_count: 1,
    }];
    let input = InstancesInput {
        meshes: &meshes,
        instances: &instances,
        slots: &[square],
    };
    let rgba = [0.5f32; 4];
    let bytes = scene_to_bytes_with(
        &base.input(),
        &[],
        Some(&input),
        &[(square, 1, 1, [1.0, 1.0], &rgba)],
    );
    let packed = scene_from_bytes(&bytes).unwrap();
    let mut direct = base.scene();
    direct.set_instances(&input).unwrap();
    direct
        .set_material_texture(square, 1, 1, [1.0, 1.0], &rgba)
        .unwrap();
    assert_eq!(
        bake(&packed, n, 8, 2).irradiance,
        bake(&direct, n, 8, 2).irradiance
    );
}

#[test]
fn bad_instances_are_refused() {
    let (base, square) = scene(false, 0.8);
    let q = unit_quad();
    let meshes = [q.mesh()];
    let refuse = |instances: &[InstanceInput], slots: &[u32]| {
        base.scene()
            .set_instances(&InstancesInput {
                meshes: &meshes,
                instances,
                slots,
            })
            .is_err()
    };
    let ok = InstanceInput {
        mesh: 0,
        matrix: FACING_DOWN,
        first_slot: 0,
        slot_count: 1,
    };
    assert!(!refuse(&[ok], &[square]));
    assert!(
        refuse(&[InstanceInput { mesh: 1, ..ok }], &[square]),
        "no such mesh"
    );
    assert!(refuse(&[ok], &[99]), "no such material");
    assert!(
        refuse(
            &[InstanceInput {
                slot_count: 0,
                ..ok
            }],
            &[square]
        ),
        "too few slots for the mesh"
    );
    assert!(
        refuse(
            &[InstanceInput {
                matrix: [0.0; 12],
                ..ok
            }],
            &[square]
        ),
        "singular"
    );
}

#[test]
fn far_away_geometry_doesnt_lift_rays_off_a_small_object() {
    // A 1 m square 1 cm over the ground's middle shadows it from a light straight above, also with a quad a kilometre
    // away in the scene: rays leave surfaces by a few float steps at their coordinates, not by a share of the scene.
    let n = 16;
    let mut s = Builder::new();
    let m = s.add_material(material([0.5; 3], [0.0; 3], false));
    s.ground(2.0, m);
    let square = [-0.5, 0.01, -0.5];
    s.quad(
        square,
        [1.0, 0.0, 0.0],
        [0.0, 0.0, 1.0],
        [0.0, -1.0, 0.0],
        [0.0, 0.0],
        [1.0, 1.0],
        m,
        lb_core::NOT_LIGHTMAPPED,
    );
    s.quad(
        [1000.0, 0.0, 1000.0],
        [1.0, 0.0, 0.0],
        [0.0, 0.0, 1.0],
        [0.0, 1.0, 0.0],
        [0.0, 0.0],
        [1.0, 1.0],
        m,
        lb_core::NOT_LIGHTMAPPED,
    );
    s.directional_light([0.0, -1.0, 0.0], [1.0; 3], 0.0);
    let r = bake(&s.scene(), n, 1, 0);
    let middle = (n as usize / 2 * n as usize + n as usize / 2) * 3;
    assert_eq!(
        r.irradiance[middle], 0.0,
        "under the square is in its shadow"
    );
}
