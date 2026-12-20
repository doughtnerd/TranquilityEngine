//! The bake's input: flat buffers the editor assembles (ADR 0690 §3, "the core never sees Babylon or scene files").
//! `src/plugins/lightmaps/editor/bakeCore.ts` declares the same layout as TypeScript types; the two must agree.
//!
//! All positions and directions are world space, metres, in the engine's axes (+Y up). Colours are linear RGB.
//!
//! - `positions`: 3 floats per vertex.
//! - `normals`: 3 floats per vertex (shading normals; need not be unit length).
//! - `uv2`: 2 floats per vertex, the lightmap UV in the atlas the triangle bakes into, [0, 1]². Texel `(x, y)` of a
//!   `width × height` atlas covers `u ∈ [x/width, (x+1)/width)`, `v ∈ [y/height, (y+1)/height)`; outputs list row
//!   `y = 0` (v = 0) first.
//! - `indices`: 3 vertex indices per triangle.
//! - `triangles`: 2 words per triangle, `[material, atlas]`: an index into the material table, and the atlas the
//!   triangle's texels bake into ([`NOT_LIGHTMAPPED`] for geometry that only occludes and bounces light).
//! - Instanced geometry (optional, [`Scene::set_instances`], [`crate::instances`]): meshes placed by transforms,
//!   that occlude and bounce light and bake no texels.
//! - Material textures (optional, [`Scene::set_material_texture`]): a material's albedo and alpha over UV0, read where
//!   a hit has UV0 (instanced meshes): RGBA per texel, row 0 at the top (`v = 1`), sampled bilinearly and wrapping
//!   at `uv0 × tiling`, multiplying the material's albedo and alpha. The editor sends each texture divided by its
//!   mean, so the material's constants (its colour times the texture's mean, what hits without UV0 read) times the
//!   texture give its colour times the texel.
//! - `vertex_colors` (optional, may be empty): 4 floats per vertex, RGBA, multiplying the material's albedo and alpha.
//! - `materials`: [`MATERIAL_FLOATS`] per material: `albedo r, g, b, alpha, emission r, g, b, alpha cutoff, two-sided
//!   (0 or 1), translucent (0, 1 or 2), 0, 0`. Emission is radiance. A cutoff above 0 makes the material alpha-tested: a
//!   point whose alpha is below it lets rays through. A translucent material (blended) neither stops nor reflects
//!   rays: they pass through filtered by its transmission, Lightmass's `lerp(1, base colour, opacity)` per surface
//!   crossed, the base colour its albedo (1) or, unlit, its emission (2). A one-sided material's back face absorbs (and counts as a back-face hit for
//!   validity); a two-sided one reflects from both faces.
//! - `lights`: [`LIGHT_FLOATS`] per light, see [`Light`] for the fields.
//! - The environment: an equirectangular map of radiance, 3 floats per pixel, `env_width × env_height`, row 0 at the
//!   top (+Y); `u = 0.5 + atan2(x, −z) / 2π`, `v = acos(y) / π` ([`Environment::direction_to_uv`]), so the map's
//!   middle column looks along −Z and u grows towards +X. A 1 × 1 map is a uniform sky; 0 × 0 is black. The editor
//!   supplies it prefiltered (blurred) as it likes; the core samples it bilinearly.
//! - Per-atlas material texels (optional, [`Scene::set_atlas_material`]): the albedo (RGBA) and emission (RGB) of a
//!   lightmapped atlas's surfaces rasterised into its texels (the editor's meta pass). Rays hitting a triangle of that
//!   atlas read the texel under the hit's UV2 instead of the material's constants (and the vertex colour).
//!
//! The face a normal points out of is the front: a triangle's geometric normal is oriented to agree with the sum of
//! its vertices' normals, so the winding order doesn't matter.
use crate::bvh::{Aabb, Bvh, Hit, NO_INSTANCE};
use crate::instances::{Instances, InstancesInput};
use crate::math::{Vec3, PI};

/// Floats per material.
pub const MATERIAL_FLOATS: usize = 12;
/// Floats per light.
pub const LIGHT_FLOATS: usize = 20;
/// `triangles[2i + 1]` for a triangle that occludes and bounces light but bakes no texels.
pub const NOT_LIGHTMAPPED: u32 = u32::MAX;

/// Light type codes (`lights[i * LIGHT_FLOATS]`).
pub const LIGHT_DIRECTIONAL: u32 = 0;
pub const LIGHT_POINT: u32 = 1;
pub const LIGHT_SPOT: u32 = 2;
pub const LIGHT_RECT: u32 = 3;
/// An elliptical disc area light (ADR 0785 §3.1).
pub const LIGHT_DISC: u32 = 4;
/// A tube area light: a cylinder with flat ends (ADR 0785 §3.1).
pub const LIGHT_TUBE: u32 = 5;

/// A material's constants.
#[derive(Clone, Copy, Debug)]
pub struct Material {
    pub albedo: Vec3,
    pub alpha: f32,
    pub emission: Vec3,
    pub cutoff: f32,
    pub two_sided: bool,
    /// 0 opaque or cutout; 1 translucent, filtering by its albedo; 2 translucent and unlit, filtering by its emission.
    pub translucent: u8,
}

/// A light, decoded from its [`LIGHT_FLOATS`] floats:
///
/// | float | field |
/// |---|---|
/// | 0 | type: 0 directional, 1 point, 2 spot, 3 rectangle, 4 disc, 5 tube |
/// | 1–3 | colour × intensity (linear RGB) |
/// | 4–6 | position (point, spot, an area light's centre) |
/// | 7–9 | direction the light shines (directional, spot, a rectangle's or disc's facing: the node's +Z) |
/// | 10–12 | area light: its width axis (the node's +X; a tube's axis) |
/// | 13 | range in metres, 0 = unlimited (point, spot) |
/// | 14 | point, spot: the emitter's radius in metres; directional: its angular radius in radians |
/// | 15 | spot: cosine of the cone's outer half-angle |
/// | 16 | spot: cosine of the inner half-angle (where the soft edge starts) |
/// | 17, 18 | area light: width and height in metres (a disc's axes; a tube's length and diameter) |
/// | 19 | 1: bounces only (a `mixed` light, ADR 0690 §1); 0: direct and bounced (a `baked` light) |
///
/// A bounces-only light is left out of the direct light at lightmap texels and probes (it draws that in real time) but
/// still lights the surfaces a path reflects from.
///
/// Units follow the engine's lights (`Light` and Babylon with glTF falloff): what the core computes is irradiance
/// over π, the radiance a white Lambertian surface reflects (the quantity `probeVolume/sh.ts` stores). A directional
/// light of intensity `I` gives `I · cos θ`; a point or spot light `I · cos θ / d²` times the glTF range window
/// `saturate(1 − (d/range)⁴)²` and, for a spot, the cone's `saturate((cos − cosOuter) / (cosInner − cosOuter))²`; an
/// area light emits radiance `I` from its surface (`I` times its form factor), as the real-time shading's LTC form
/// factors do (`render/lights/areaShapes.ts`, ADR 0785 §3.2).
///
/// The shapes (ADR 0785 §3.1, `areaShapes.ts`'s): a rectangle `width × height` and a disc (an ellipse with axes `width`
/// and `height`) facing +Z, one-sided; a tube along the node's X, a cylinder `width` long and `height` across with flat
/// ends, emitting outward from its whole surface.
#[derive(Clone, Copy, Debug)]
pub enum Light {
    Directional {
        color: Vec3,
        dir: Vec3,
        cos_radius: f32,
    },
    Point {
        color: Vec3,
        pos: Vec3,
        radius: f32,
        inv_range2: f32,
    },
    Spot {
        color: Vec3,
        pos: Vec3,
        dir: Vec3,
        radius: f32,
        inv_range2: f32,
        cos_outer: f32,
        cone_scale: f32,
    },
    Rect {
        color: Vec3,
        pos: Vec3,
        dir: Vec3,
        half_x: Vec3,
        half_y: Vec3,
        area: f32,
    },
    /// An ellipse with half-axes `half_x`, `half_y` (each its axis times its half-size), facing `dir`.
    Disc {
        color: Vec3,
        pos: Vec3,
        dir: Vec3,
        half_x: Vec3,
        half_y: Vec3,
        area: f32,
    },
    /// A cylinder from `pos − half_len` to `pos + half_len` (`half_len` its axis times half its length), radius
    /// `radius`, with flat ends; `side_area` is its lateral area, `area` the whole surface's.
    Tube {
        color: Vec3,
        pos: Vec3,
        half_len: Vec3,
        radius: f32,
        side_area: f32,
        area: f32,
    },
}

/// The sky, sampled when a ray leaves the scene.
#[derive(Clone, Debug)]
pub struct Environment {
    pub width: usize,
    pub height: usize,
    pub data: Vec<Vec3>,
}

impl Environment {
    /// The map coordinates of a unit direction: `u = 0.5 + atan2(x, -z) / 2π` (u = 0.5 looks along −Z, u grows
    /// towards +X), `v = acos(y) / π` (v = 0 is straight up).
    #[inline]
    pub fn direction_to_uv(d: Vec3) -> (f32, f32) {
        let u = 0.5 + d.x.atan2(-d.z) / (2.0 * PI);
        let v = d.y.clamp(-1.0, 1.0).acos() / PI;
        (u, v)
    }

    /// The radiance arriving from the unit direction `d` (bilinear; wraps in u, clamps in v).
    pub fn radiance(&self, d: Vec3) -> Vec3 {
        match (self.width, self.height) {
            (0, _) | (_, 0) => Vec3::ZERO,
            (1, 1) => self.data[0],
            (w, h) => {
                let (u, v) = Self::direction_to_uv(d);
                let x = u * w as f32 - 0.5;
                let y = (v * h as f32 - 0.5).clamp(0.0, (h - 1) as f32);
                let x0 = x.floor();
                let y0 = y.floor();
                let fx = x - x0;
                let fy = y - y0;
                let xi = |k: f32| ((k as i64).rem_euclid(w as i64)) as usize;
                let (xa, xb) = (xi(x0), xi(x0 + 1.0));
                let ya = y0 as usize;
                let yb = (ya + 1).min(h - 1);
                let p = |xx: usize, yy: usize| self.data[yy * w + xx];
                (p(xa, ya) * (1.0 - fx) + p(xb, ya) * fx) * (1.0 - fy)
                    + (p(xa, yb) * (1.0 - fx) + p(xb, yb) * fx) * fy
            }
        }
    }
}

/// A lightmapped atlas's surface texels (the meta pass): albedo RGBA and emission RGB per texel.
#[derive(Clone, Debug)]
pub struct AtlasMaterial {
    pub width: usize,
    pub height: usize,
    pub albedo: Vec<[f32; 4]>,
    pub emission: Vec<Vec3>,
}

/// A material's albedo and alpha over UV0 (see the module documentation).
pub struct MaterialTexture {
    pub width: usize,
    pub height: usize,
    pub tiling: [f32; 2],
    pub rgba: Vec<[f32; 4]>,
}

impl MaterialTexture {
    /// Bilinear at `(u, v)` (already tiled), wrapping; row 0 is `v = 1`.
    pub(crate) fn sample(&self, u: f32, v: f32) -> [f32; 4] {
        let (w, h) = (self.width as i64, self.height as i64);
        let x = u * w as f32 - 0.5;
        let y = (1.0 - v) * h as f32 - 0.5;
        let (x0, y0) = (x.floor(), y.floor());
        let (fx, fy) = (x - x0, y - y0);
        let wrap = |i: i64, n: i64| i.rem_euclid(n) as usize;
        let (a, b) = (wrap(x0 as i64, w), wrap(x0 as i64 + 1, w));
        let (c, d) = (wrap(y0 as i64, h), wrap(y0 as i64 + 1, h));
        let at = |x: usize, y: usize| self.rgba[y * self.width + x];
        let (p00, p10, p01, p11) = (at(a, c), at(b, c), at(a, d), at(b, d));
        let mut out = [0.0; 4];
        for k in 0..4 {
            let top = p00[k] + (p10[k] - p00[k]) * fx;
            let bottom = p01[k] + (p11[k] - p01[k]) * fx;
            out[k] = top + (bottom - top) * fy;
        }
        out
    }
}

/// Borrowed input buffers (see the module documentation for the layout).
#[derive(Clone, Copy, Debug)]
pub struct SceneInput<'a> {
    pub positions: &'a [f32],
    pub normals: &'a [f32],
    pub uv2: &'a [f32],
    pub indices: &'a [u32],
    pub triangles: &'a [u32],
    pub vertex_colors: &'a [f32],
    pub materials: &'a [f32],
    pub lights: &'a [f32],
    pub env_width: u32,
    pub env_height: u32,
    pub environment: &'a [f32],
}

/// Why a scene or a bake was refused.
#[derive(Clone, Debug, PartialEq)]
pub enum BakeError {
    /// A buffer's length doesn't match the counts (which buffer).
    Length(&'static str),
    /// A vertex index or material index is out of range.
    Index(&'static str),
    /// A value is not finite (which buffer).
    NotFinite(&'static str),
    /// A light's type code is unknown.
    LightType(u32),
    /// A setting is out of range (which).
    Setting(&'static str),
}

impl core::fmt::Display for BakeError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            BakeError::Length(b) => write!(
                f,
                "the {b} buffer's length doesn't match the vertex, triangle or item count"
            ),
            BakeError::Index(b) => write!(f, "an index in {b} is out of range"),
            BakeError::NotFinite(b) => write!(f, "a value in {b} is not finite"),
            BakeError::LightType(t) => write!(
                f,
                "light type {t} is unknown (0 directional, 1 point, 2 spot, 3 rectangle, 4 disc, 5 tube)"
            ),
            BakeError::Setting(s) => write!(f, "the setting {s} is out of range"),
        }
    }
}

impl std::error::Error for BakeError {}

/// The scene the tracer reads: geometry with its BVH, materials, lights and the environment. Immutable while baking
/// (shared across threads).
pub struct Scene {
    pub(crate) positions: Vec<Vec3>,
    pub(crate) normals: Vec<Vec3>,
    pub(crate) uv2: Vec<[f32; 2]>,
    pub(crate) indices: Vec<[u32; 3]>,
    pub(crate) tri_material: Vec<u32>,
    pub(crate) tri_atlas: Vec<u32>,
    /// Per triangle: the unit geometric normal, facing the front (the side its vertex normals point to).
    pub(crate) tri_normal: Vec<Vec3>,
    pub(crate) colors: Option<Vec<[f32; 4]>>,
    pub(crate) materials: Vec<Material>,
    pub(crate) lights: Vec<Light>,
    /// Per light: whether it only lights bounces (float 19, a `mixed` light).
    pub(crate) bounce_only: Vec<bool>,
    pub(crate) env: Environment,
    pub(crate) atlas_materials: Vec<(u32, AtlasMaterial)>,
    pub(crate) bvh: Bvh,
    pub(crate) instances: Option<Instances>,
    /// Per material: its texture over UV0, if any.
    pub(crate) textures: Vec<Option<MaterialTexture>>,
    /// The ray offset off surfaces ([`epsilon_for`]).
    pub(crate) epsilon: f32,
    /// Whether any material is alpha-tested or translucent (else traversal skips the callback's work).
    has_cutout: bool,
    /// Whether any material is translucent (else shadow rays skip collecting transmission).
    pub(crate) has_translucent: bool,
}

/// The ray offset off surfaces (also the seams' and texel insets' scale): a few float steps at the scene's farthest
/// coordinate, at least 0.1 mm. From the coordinates' size, not the scene's: a kilometre of terrain beside a village
/// mustn't push rays centimetres off an apple (nor weld the apple's seams at that scale).
fn epsilon_for(b: &Aabb) -> f32 {
    if b.min.x > b.max.x {
        return 1e-4;
    }
    let far = [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z]
        .iter()
        .fold(0.0f32, |m, v| m.max(v.abs()));
    (far * 2e-6).max(1e-4)
}

fn check_finite(data: &[f32], name: &'static str) -> Result<(), BakeError> {
    if data.iter().all(|v| v.is_finite()) {
        Ok(())
    } else {
        Err(BakeError::NotFinite(name))
    }
}

impl Scene {
    /// Checks the buffers and builds the BVH.
    pub fn new(input: &SceneInput) -> Result<Scene, BakeError> {
        if !input.positions.len().is_multiple_of(3) {
            return Err(BakeError::Length("positions"));
        }
        let vertex_count = input.positions.len() / 3;
        if input.normals.len() != vertex_count * 3 {
            return Err(BakeError::Length("normals"));
        }
        if input.uv2.len() != vertex_count * 2 {
            return Err(BakeError::Length("uv2"));
        }
        if !input.indices.len().is_multiple_of(3) {
            return Err(BakeError::Length("indices"));
        }
        let tri_count = input.indices.len() / 3;
        if input.triangles.len() != tri_count * 2 {
            return Err(BakeError::Length("triangles"));
        }
        if !input.vertex_colors.is_empty() && input.vertex_colors.len() != vertex_count * 4 {
            return Err(BakeError::Length("vertexColors"));
        }
        if !input.materials.len().is_multiple_of(MATERIAL_FLOATS) || input.materials.is_empty() {
            return Err(BakeError::Length("materials"));
        }
        if !input.lights.len().is_multiple_of(LIGHT_FLOATS) {
            return Err(BakeError::Length("lights"));
        }
        let (ew, eh) = (input.env_width as usize, input.env_height as usize);
        if input.environment.len() != ew * eh * 3 {
            return Err(BakeError::Length("environment"));
        }
        check_finite(input.positions, "positions")?;
        check_finite(input.normals, "normals")?;
        check_finite(input.uv2, "uv2")?;
        check_finite(input.vertex_colors, "vertexColors")?;
        check_finite(input.materials, "materials")?;
        check_finite(input.lights, "lights")?;
        check_finite(input.environment, "environment")?;
        if input.indices.iter().any(|&i| i as usize >= vertex_count) {
            return Err(BakeError::Index("indices"));
        }
        let material_count = input.materials.len() / MATERIAL_FLOATS;
        if input
            .triangles
            .chunks_exact(2)
            .any(|t| t[0] as usize >= material_count)
        {
            return Err(BakeError::Index("triangles"));
        }

        let positions: Vec<Vec3> = (0..vertex_count)
            .map(|i| Vec3::at(input.positions, i))
            .collect();
        let normals: Vec<Vec3> = (0..vertex_count)
            .map(|i| Vec3::at(input.normals, i))
            .collect();
        let uv2 = input.uv2.chunks_exact(2).map(|c| [c[0], c[1]]).collect();
        let indices: Vec<[u32; 3]> = input
            .indices
            .chunks_exact(3)
            .map(|c| [c[0], c[1], c[2]])
            .collect();
        let tri_material = input.triangles.chunks_exact(2).map(|t| t[0]).collect();
        let tri_atlas = input.triangles.chunks_exact(2).map(|t| t[1]).collect();
        let tri_normal = indices
            .iter()
            .map(|t| {
                let [a, b, c] = t.map(|k| positions[k as usize]);
                let g = (b - a).cross(c - a).normalize();
                let s = normals[t[0] as usize] + normals[t[1] as usize] + normals[t[2] as usize];
                if g.dot(s) < 0.0 {
                    -g
                } else {
                    g
                }
            })
            .collect();
        let colors = if input.vertex_colors.is_empty() {
            None
        } else {
            Some(
                input
                    .vertex_colors
                    .chunks_exact(4)
                    .map(|c| [c[0], c[1], c[2], c[3]])
                    .collect(),
            )
        };
        let materials: Vec<Material> = input
            .materials
            .chunks_exact(MATERIAL_FLOATS)
            .map(|m| Material {
                albedo: Vec3::new(m[0], m[1], m[2]),
                alpha: m[3],
                emission: Vec3::new(m[4], m[5], m[6]),
                cutoff: m[7],
                two_sided: m[8] != 0.0,
                translucent: m[9].clamp(0.0, 2.0) as u8,
            })
            .collect();
        let lights = input
            .lights
            .chunks_exact(LIGHT_FLOATS)
            .map(decode_light)
            .collect::<Result<Vec<_>, _>>()?;
        let bounce_only = input
            .lights
            .chunks_exact(LIGHT_FLOATS)
            .map(|f| f[19] != 0.0)
            .collect();
        let env = Environment {
            width: ew,
            height: eh,
            data: (0..ew * eh)
                .map(|i| Vec3::at(input.environment, i))
                .collect(),
        };
        let bvh = Bvh::build(&positions, &indices);
        let epsilon = epsilon_for(&bvh.bounds());
        let has_translucent = materials.iter().any(|m| m.translucent != 0);
        let has_cutout = has_translucent || materials.iter().any(|m| m.cutoff > 0.0);
        let textures = materials.iter().map(|_| None).collect();
        Ok(Scene {
            positions,
            normals,
            uv2,
            indices,
            tri_material,
            tri_atlas,
            tri_normal,
            colors,
            materials,
            lights,
            bounce_only,
            env,
            atlas_materials: Vec::new(),
            bvh,
            instances: None,
            textures,
            epsilon,
            has_cutout,
            has_translucent,
        })
    }

    /// Sets (or replaces) the surface texels of atlas `atlas`: `albedo` RGBA and `emission` RGB per texel of a
    /// `width × height` grid laid out like the lightmap (row v = 0 first).
    pub fn set_atlas_material(
        &mut self,
        atlas: u32,
        width: u32,
        height: u32,
        albedo: &[f32],
        emission: &[f32],
    ) -> Result<(), BakeError> {
        let n = width as usize * height as usize;
        if n == 0 {
            return Err(BakeError::Setting("atlas material size"));
        }
        if albedo.len() != n * 4 {
            return Err(BakeError::Length("atlas albedo"));
        }
        if emission.len() != n * 3 {
            return Err(BakeError::Length("atlas emission"));
        }
        check_finite(albedo, "atlas albedo")?;
        check_finite(emission, "atlas emission")?;
        let m = AtlasMaterial {
            width: width as usize,
            height: height as usize,
            albedo: albedo
                .chunks_exact(4)
                .map(|c| [c[0], c[1], c[2], c[3]])
                .collect(),
            emission: (0..n).map(|i| Vec3::at(emission, i)).collect(),
        };
        self.atlas_materials.retain(|(a, _)| *a != atlas);
        self.atlas_materials.push((atlas, m));
        Ok(())
    }

    /// Sets the instanced geometry (replacing any), and the ray offset from the bounds of everything.
    pub fn set_instances(&mut self, input: &InstancesInput) -> Result<(), BakeError> {
        let instances = Instances::new(input, self.materials.len())?;
        self.instances = (!instances.instances.is_empty()).then_some(instances);
        self.epsilon = epsilon_for(&self.bounds());
        Ok(())
    }

    /// Sets material `material`'s texture over UV0: `rgba` 4 floats per texel of a `width × height` grid, row 0 at
    /// the top, sampled at `uv0 × tiling`.
    pub fn set_material_texture(
        &mut self,
        material: u32,
        width: u32,
        height: u32,
        tiling: [f32; 2],
        rgba: &[f32],
    ) -> Result<(), BakeError> {
        let n = width as usize * height as usize;
        if material as usize >= self.materials.len() {
            return Err(BakeError::Index("material textures"));
        }
        if n == 0 || !tiling.iter().all(|t| t.is_finite()) {
            return Err(BakeError::Setting("material texture"));
        }
        if rgba.len() != n * 4 {
            return Err(BakeError::Length("material texture"));
        }
        check_finite(rgba, "material texture")?;
        self.textures[material as usize] = Some(MaterialTexture {
            width: width as usize,
            height: height as usize,
            tiling,
            rgba: rgba
                .chunks_exact(4)
                .map(|c| [c[0], c[1], c[2], c[3]])
                .collect(),
        });
        Ok(())
    }

    /// The scene's bounds (its own triangles and its instances).
    pub fn bounds(&self) -> Aabb {
        let mut b = self.bvh.bounds();
        if let Some(i) = &self.instances {
            b.union(&i.bounds());
        }
        b
    }

    /// The number of triangles.
    pub fn triangle_count(&self) -> usize {
        self.indices.len()
    }

    /// The BVH (for tests and statistics).
    pub fn bvh(&self) -> &Bvh {
        &self.bvh
    }

    /// The light list.
    pub fn lights(&self) -> &[Light] {
        &self.lights
    }

    /// The environment.
    pub fn environment(&self) -> &Environment {
        &self.env
    }

    /// The interpolated UV2 of a hit.
    #[inline]
    pub(crate) fn hit_uv2(&self, hit: &Hit) -> [f32; 2] {
        let t = self.indices[hit.tri as usize];
        let w = 1.0 - hit.u - hit.v;
        let a = self.uv2[t[0] as usize];
        let b = self.uv2[t[1] as usize];
        let c = self.uv2[t[2] as usize];
        [
            a[0] * w + b[0] * hit.u + c[0] * hit.v,
            a[1] * w + b[1] * hit.u + c[1] * hit.v,
        ]
    }

    /// The unit geometric normal of a hit's triangle, facing its front.
    #[inline]
    pub(crate) fn geo_normal(&self, hit: &Hit) -> Vec3 {
        if hit.inst == NO_INSTANCE {
            return self.tri_normal[hit.tri as usize];
        }
        let (inst, mesh) = self.instance_of(hit);
        inst.world_normal(mesh.tri_normal[hit.tri as usize])
    }

    #[inline]
    fn instance_of(&self, hit: &Hit) -> (&crate::instances::Instance, &crate::instances::Mesh) {
        let all = self
            .instances
            .as_ref()
            .expect("an instance hit without instances");
        let inst = &all.instances[hit.inst as usize];
        (inst, &all.meshes[inst.mesh as usize])
    }

    /// The material index of a hit's triangle.
    #[inline]
    fn material_index(&self, hit: &Hit) -> usize {
        if hit.inst == NO_INSTANCE {
            return self.tri_material[hit.tri as usize] as usize;
        }
        let all = self
            .instances
            .as_ref()
            .expect("an instance hit without instances");
        let inst = &all.instances[hit.inst as usize];
        let slot = all.meshes[inst.mesh as usize].tri_slot[hit.tri as usize];
        all.slots[(inst.first_slot + slot) as usize] as usize
    }

    /// The interpolated, normalised shading normal of a hit (falls back to the geometric normal).
    #[inline]
    pub(crate) fn hit_normal(&self, hit: &Hit) -> Vec3 {
        if hit.inst != NO_INSTANCE {
            let (inst, mesh) = self.instance_of(hit);
            let t = mesh.indices[hit.tri as usize];
            let w = 1.0 - hit.u - hit.v;
            let n = mesh.normals[t[0] as usize] * w
                + mesh.normals[t[1] as usize] * hit.u
                + mesh.normals[t[2] as usize] * hit.v;
            let n = if n.normalize() == Vec3::ZERO {
                mesh.tri_normal[hit.tri as usize]
            } else {
                n
            };
            return inst.world_normal(n);
        }
        let t = self.indices[hit.tri as usize];
        let w = 1.0 - hit.u - hit.v;
        let n = (self.normals[t[0] as usize] * w
            + self.normals[t[1] as usize] * hit.u
            + self.normals[t[2] as usize] * hit.v)
            .normalize();
        if n == Vec3::ZERO {
            self.tri_normal[hit.tri as usize]
        } else {
            n
        }
    }

    /// The surface at a hit: albedo, alpha and emission, from the atlas texels when the triangle's atlas has them,
    /// else the material's constants times the vertex colour.
    pub(crate) fn surface(&self, hit: &Hit) -> (Vec3, f32, Vec3) {
        if hit.inst != NO_INSTANCE {
            let m = self.material_index(hit);
            let mat = &self.materials[m];
            let (_, mesh) = self.instance_of(hit);
            if let (Some(tex), Some(uv0)) = (&self.textures[m], &mesh.uv0) {
                let t = mesh.indices[hit.tri as usize];
                let w = 1.0 - hit.u - hit.v;
                let (a, b, c) = (uv0[t[0] as usize], uv0[t[1] as usize], uv0[t[2] as usize]);
                let u = (a[0] * w + b[0] * hit.u + c[0] * hit.v) * tex.tiling[0];
                let v = (a[1] * w + b[1] * hit.u + c[1] * hit.v) * tex.tiling[1];
                let s = tex.sample(u, v);
                return (
                    mat.albedo * Vec3::new(s[0], s[1], s[2]),
                    mat.alpha * s[3],
                    mat.emission,
                );
            }
            return (mat.albedo, mat.alpha, mat.emission);
        }
        let tri = hit.tri as usize;
        let mat = &self.materials[self.tri_material[tri] as usize];
        let atlas = self.tri_atlas[tri];
        if atlas != NOT_LIGHTMAPPED {
            if let Some((_, am)) = self.atlas_materials.iter().find(|(a, _)| *a == atlas) {
                let [u, v] = self.hit_uv2(hit);
                let x = ((u * am.width as f32) as i64).clamp(0, am.width as i64 - 1) as usize;
                let y = ((v * am.height as f32) as i64).clamp(0, am.height as i64 - 1) as usize;
                let i = y * am.width + x;
                let a = am.albedo[i];
                return (Vec3::new(a[0], a[1], a[2]), a[3], am.emission[i]);
            }
        }
        let mut albedo = mat.albedo;
        let mut alpha = mat.alpha;
        if let Some(colors) = &self.colors {
            let t = self.indices[tri];
            let w = 1.0 - hit.u - hit.v;
            let (a, b, c) = (
                colors[t[0] as usize],
                colors[t[1] as usize],
                colors[t[2] as usize],
            );
            let mix = |k: usize| a[k] * w + b[k] * hit.u + c[k] * hit.v;
            albedo = albedo * Vec3::new(mix(0), mix(1), mix(2));
            alpha *= mix(3);
        }
        (albedo, alpha, mat.emission)
    }

    /// Whether the hit is solid: neither cut out by its material's alpha test nor translucent.
    #[inline]
    pub(crate) fn solid(&self, hit: &Hit) -> bool {
        if !self.has_cutout {
            return true;
        }
        let mat = &self.materials[self.material_index(hit)];
        if mat.translucent != 0 {
            return false;
        }
        if mat.cutoff <= 0.0 {
            return true;
        }
        self.surface(hit).1 >= mat.cutoff
    }

    /// The light a translucent hit lets through (Lightmass: `lerp(1, base colour, opacity)`), none for a solid one.
    pub(crate) fn transmission(&self, hit: &Hit) -> Option<Vec3> {
        let mat = &self.materials[self.material_index(hit)];
        if mat.translucent == 0 {
            return None;
        }
        let (albedo, alpha, emission) = self.surface(hit);
        if mat.cutoff > 0.0 && alpha < mat.cutoff {
            return Some(Vec3::ONE);
        }
        let base = if mat.translucent == 2 {
            emission
        } else {
            albedo
        };
        let a = alpha.clamp(0.0, 1.0);
        Some(Vec3::ONE + (base - Vec3::ONE) * a)
    }

    /// The light a translucent hit gives off as drawn with alpha blending: its emission times its opacity (none past
    /// its alpha cutoff).
    pub(crate) fn glow(&self, hit: &Hit) -> Vec3 {
        let mat = &self.materials[self.material_index(hit)];
        let (_, alpha, emission) = self.surface(hit);
        if mat.cutoff > 0.0 && alpha < mat.cutoff {
            return Vec3::ZERO;
        }
        emission * alpha.clamp(0.0, 1.0)
    }

    #[inline]
    pub(crate) fn material_of(&self, hit: &Hit) -> &Material {
        &self.materials[self.material_index(hit)]
    }
}

fn decode_light(f: &[f32]) -> Result<Light, BakeError> {
    let color = Vec3::new(f[1], f[2], f[3]);
    let pos = Vec3::new(f[4], f[5], f[6]);
    let dir = Vec3::new(f[7], f[8], f[9]).normalize();
    let inv_range2 = if f[13] > 0.0 {
        1.0 / (f[13] * f[13])
    } else {
        0.0
    };
    let radius = f[14].max(0.0);
    Ok(match f[0] as u32 {
        LIGHT_DIRECTIONAL => Light::Directional {
            color,
            dir,
            cos_radius: radius.min(PI / 2.0).cos(),
        },
        LIGHT_POINT => Light::Point {
            color,
            pos,
            radius,
            inv_range2,
        },
        LIGHT_SPOT => {
            let cos_outer = f[15];
            let cos_inner = f[16].max(cos_outer);
            // Babylon's glTF spot falloff: scale = 1 / max(0.001, cosInner − cosOuter).
            Light::Spot {
                color,
                pos,
                dir,
                radius,
                inv_range2,
                cos_outer,
                cone_scale: 1.0 / (cos_inner - cos_outer).max(0.001),
            }
        }
        LIGHT_RECT | LIGHT_DISC => {
            let ax = Vec3::new(f[10], f[11], f[12]);
            // The width axis, made perpendicular to the facing; the height axis completes the frame.
            let ax = (ax - dir * ax.dot(dir)).normalize();
            let ay = dir.cross(ax).normalize();
            let (w, h) = (f[17].max(0.0), f[18].max(0.0));
            let (half_x, half_y) = (ax * (w * 0.5), ay * (h * 0.5));
            if f[0] as u32 == LIGHT_RECT {
                Light::Rect {
                    color,
                    pos,
                    dir,
                    half_x,
                    half_y,
                    area: w * h,
                }
            } else {
                Light::Disc {
                    color,
                    pos,
                    dir,
                    half_x,
                    half_y,
                    area: PI * w * h * 0.25,
                }
            }
        }
        LIGHT_TUBE => {
            let ax = Vec3::new(f[10], f[11], f[12]).normalize();
            let ax = if ax == Vec3::ZERO {
                Vec3::new(1.0, 0.0, 0.0)
            } else {
                ax
            };
            let (len, radius) = (f[17].max(0.0), f[18].max(0.0) * 0.5);
            let side_area = 2.0 * PI * radius * len;
            Light::Tube {
                color,
                pos,
                half_len: ax * (len * 0.5),
                radius,
                side_area,
                area: side_area + 2.0 * PI * radius * radius,
            }
        }
        t => return Err(BakeError::LightType(t)),
    })
}
