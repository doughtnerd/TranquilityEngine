//! The path tracer: next-event estimation towards each light, cosine-weighted continuation, the environment as the miss.
//!
//! Everything is in irradiance-over-π units (see [`crate::scene::Light`]): at a surface point with normal `n`,
//! `E/π = Σ lights + (1/π)∫ L_in cos θ dω`, and a Lambertian surface of albedo `a` sends `a · E/π` back out.
use crate::bvh::Hit;
use crate::math::{cosine_hemisphere, uniform_cone, uniform_disk, Rng, Vec3, PI};

/// A path's state: its random stream and the rays it has traced (for throughput statistics).
pub(crate) struct Ctx {
    pub rng: Rng,
    pub rays: u64,
}
use crate::scene::{Light, Scene};

/// What a path from a surface or probe found along its first ray.
pub(crate) struct PathResult {
    /// The radiance arriving along the ray.
    pub radiance: Vec3,
    /// Whether the first surface hit was the back of a one-sided material.
    pub backface: bool,
}

/// One light sample seen from a point: the unit direction towards the sampled point and the value it contributes to
/// irradiance over π for a normal facing straight at it (the caller multiplies by its own cosine). Zero when occluded.
pub(crate) struct LightSample {
    pub dir: Vec3,
    pub value: Vec3,
}

impl Scene {
    /// The closest solid hit along `o + t·d`, `t ∈ (0, t_max)`.
    #[inline]
    pub(crate) fn trace(&self, o: Vec3, d: Vec3, t_max: f32) -> Option<Hit> {
        let own = self.bvh.intersect(o, d, 0.0, t_max, &mut |h| self.solid(h));
        let Some(instances) = &self.instances else {
            return own;
        };
        let limit = own.map_or(t_max, |h| h.t);
        instances
            .trace(o, d, 0.0, limit, false, &mut |h| self.solid(h))
            .or(own)
    }

    /// The light let through along `o + t·d`, `t ∈ (0, t_max)`: zero past anything solid, else the product of the
    /// translucent surfaces' transmissions (one, with none). Each triangle is met once (the hierarchies hold each once).
    #[inline]
    pub(crate) fn transmittance(&self, o: Vec3, d: Vec3, t_max: f32) -> Vec3 {
        if !self.has_translucent {
            let clear = !self.bvh.occluded(o, d, 0.0, t_max, &mut |h| self.solid(h))
                && self.instances.as_ref().is_none_or(|i| {
                    i.trace(o, d, 0.0, t_max, true, &mut |h| self.solid(h))
                        .is_none()
                });
            return if clear { Vec3::ONE } else { Vec3::ZERO };
        }
        self.translucent_span(o, d, t_max, None)
    }

    /// `transmittance`, and with `glow` the light the translucent surfaces along the span give off themselves, each
    /// its emission times its opacity, as alpha blending draws it over what lies behind (the surfaces are met in no
    /// order, so one glow isn't filtered by another in front of it).
    fn translucent_span(&self, o: Vec3, d: Vec3, t_max: f32, mut glow: Option<&mut Vec3>) -> Vec3 {
        let mut through = Vec3::ONE;
        let mut stop = |h: &Hit| match self.transmission(h) {
            Some(t) => {
                through = through * t;
                if let Some(g) = glow.as_deref_mut() {
                    *g += self.glow(h);
                }
                glow.is_none() && through.max_element() <= 1e-6
            }
            None => self.solid(h),
        };
        let blocked = self.bvh.occluded(o, d, 0.0, t_max, &mut stop)
            || self
                .instances
                .as_ref()
                .is_some_and(|i| i.trace(o, d, 0.0, t_max, true, &mut stop).is_some());
        if blocked {
            Vec3::ZERO
        } else {
            through
        }
    }

    /// The ray origin off a surface point, pushed along its geometric normal `ng` to the side `towards` points to.
    #[inline]
    pub(crate) fn offset(&self, p: Vec3, ng: Vec3, towards: Vec3) -> Vec3 {
        let s = if ng.dot(towards) >= 0.0 { 1.0 } else { -1.0 };
        let scale = self
            .epsilon
            .max(p.x.abs().max(p.y.abs()).max(p.z.abs()) * 2e-6);
        p + ng * (s * scale)
    }

    /// One sample of light `light` seen from `p` (whose geometric normal is `ng`, or zero for a probe in free space;
    /// `n` the shading normal). A sample below either normal's horizon adds nothing at a surface, so it is dropped
    /// before its shadow ray is traced (the random numbers drawn are the same either way).
    pub(crate) fn sample_light(
        &self,
        light: &Light,
        p: Vec3,
        ng: Vec3,
        n: Vec3,
        ctx: &mut Ctx,
    ) -> Option<LightSample> {
        let faces = |l: Vec3| ng == Vec3::ZERO || (l.dot(n) > 0.0 && l.dot(ng) > 0.0);
        match *light {
            Light::Directional {
                color,
                dir,
                cos_radius,
            } => {
                let l = uniform_cone(-dir, cos_radius, ctx.rng.next_f32(), ctx.rng.next_f32());
                if !faces(l) {
                    return None;
                }
                let o = if ng == Vec3::ZERO {
                    p
                } else {
                    self.offset(p, ng, l)
                };
                ctx.rays += 1;
                let through = self.transmittance(o, l, f32::INFINITY);
                (through.max_element() > 0.0).then_some(LightSample {
                    dir: l,
                    value: color * through,
                })
            }
            Light::Point {
                color,
                pos,
                radius,
                inv_range2,
            } => self.sample_sphere(color, pos, radius, inv_range2, None, p, ng, &faces, ctx),
            Light::Spot {
                color,
                pos,
                dir,
                radius,
                inv_range2,
                cos_outer,
                cone_scale,
            } => self.sample_sphere(
                color,
                pos,
                radius,
                inv_range2,
                Some((dir, cos_outer, cone_scale)),
                p,
                ng,
                &faces,
                ctx,
            ),
            Light::Rect {
                color,
                pos,
                dir,
                half_x,
                half_y,
                area,
            } => {
                if area <= 0.0 {
                    return None;
                }
                let q = pos
                    + half_x * (2.0 * ctx.rng.next_f32() - 1.0)
                    + half_y * (2.0 * ctx.rng.next_f32() - 1.0);
                self.sample_area(color, q, dir, area, p, ng, &faces, ctx)
            }
            Light::Disc {
                color,
                pos,
                dir,
                half_x,
                half_y,
                area,
            } => {
                if area <= 0.0 {
                    return None;
                }
                // Uniform on the unit disk (PBRT 3rd ed. §13.6.2, UniformSampleDisk), stretched to the ellipse: a
                // linear map, so still uniform by area.
                let (x, y) = uniform_disk(ctx.rng.next_f32(), ctx.rng.next_f32());
                let q = pos + half_x * x + half_y * y;
                self.sample_area(color, q, dir, area, p, ng, &faces, ctx)
            }
            Light::Tube {
                color,
                pos,
                half_len,
                radius,
                side_area,
                area,
            } => {
                if area <= 0.0 {
                    return None;
                }
                // Uniform by area over the whole surface: the side or an end, chosen by their areas; on the side a
                // uniform height and angle (PBRT 3rd ed. §6.2, Cylinder::Sample, whose area element r dz dφ is
                // constant), on an end a uniform point of its disc (§13.6.2).
                let axis = half_len.normalize();
                let (t, b) = axis.frame();
                let pick = ctx.rng.next_f32() * area;
                let (u1, u2) = (ctx.rng.next_f32(), ctx.rng.next_f32());
                let (q, n) = if pick < side_area {
                    let phi = 2.0 * PI * u2;
                    let n = t * phi.cos() + b * phi.sin();
                    (pos + half_len * (2.0 * u1 - 1.0) + n * radius, n)
                } else {
                    let end = if pick < side_area + (area - side_area) * 0.5 {
                        -1.0
                    } else {
                        1.0
                    };
                    let (x, y) = uniform_disk(u1, u2);
                    (pos + half_len * end + (t * x + b * y) * radius, axis * end)
                };
                self.sample_area(color, q, n, area, p, ng, &faces, ctx)
            }
        }
    }

    /// An area light's sample: the point `q` on its surface, emitting radiance `color` toward the side of its unit
    /// normal `n`, drawn uniformly over the emitter's `area`, so the estimate of the form factor is
    /// `area · cos θ_light / (π d²)` (the caller's cosine completes it).
    #[allow(clippy::too_many_arguments)]
    fn sample_area(
        &self,
        color: Vec3,
        q: Vec3,
        n: Vec3,
        area: f32,
        p: Vec3,
        ng: Vec3,
        faces: &dyn Fn(Vec3) -> bool,
        ctx: &mut Ctx,
    ) -> Option<LightSample> {
        let w = q - p;
        let d2 = w.length_squared();
        if d2 <= 0.0 {
            return None;
        }
        let d = d2.sqrt();
        let l = w / d;
        let cos_l = -l.dot(n);
        if cos_l <= 0.0 || !faces(l) {
            return None;
        }
        let o = if ng == Vec3::ZERO {
            p
        } else {
            self.offset(p, ng, l)
        };
        ctx.rays += 1;
        let through = self.transmittance(o, l, d * (1.0 - 1e-4));
        if through.max_element() <= 0.0 {
            return None;
        }
        Some(LightSample {
            dir: l,
            value: color * through * (area * cos_l / (PI * d2)),
        })
    }

    /// A point or spot light: a sample on the disc of radius `radius` facing `p` (its silhouette), the glTF distance
    /// falloff from the light's centre, and the spot cone.
    #[allow(clippy::too_many_arguments)]
    fn sample_sphere(
        &self,
        color: Vec3,
        pos: Vec3,
        radius: f32,
        inv_range2: f32,
        spot: Option<(Vec3, f32, f32)>,
        p: Vec3,
        ng: Vec3,
        faces: &dyn Fn(Vec3) -> bool,
        ctx: &mut Ctx,
    ) -> Option<LightSample> {
        let to_center = pos - p;
        let d2 = to_center.length_squared();
        if d2 <= 0.0 {
            return None;
        }
        let mut falloff = 1.0 / d2.max(1e-4);
        if inv_range2 > 0.0 {
            let f = d2 * inv_range2;
            let a = (1.0 - f * f).clamp(0.0, 1.0);
            falloff *= a * a;
            if falloff <= 0.0 {
                return None;
            }
        }
        let d = d2.sqrt();
        let axis = to_center / d;
        if let Some((dir, cos_outer, scale)) = spot {
            let cd = -axis.dot(dir);
            let s = ((cd - cos_outer) * scale).clamp(0.0, 1.0);
            falloff *= s * s;
            if falloff <= 0.0 {
                return None;
            }
        }
        // Inside the emitter: unshadowed.
        let q = if radius > 0.0 && radius < d {
            let (t, b) = axis.frame();
            let (x, y) = uniform_disk(ctx.rng.next_f32(), ctx.rng.next_f32());
            pos + (t * x + b * y) * radius
        } else {
            pos
        };
        let w = q - p;
        let dq = w.length();
        let l = if dq > 0.0 { w / dq } else { axis };
        let mut through = Vec3::ONE;
        if radius < d {
            if !faces(l) {
                return None;
            }
            let o = if ng == Vec3::ZERO {
                p
            } else {
                self.offset(p, ng, l)
            };
            ctx.rays += 1;
            through = self.transmittance(o, l, dq * (1.0 - 1e-4));
            if through.max_element() <= 0.0 {
                return None;
            }
        }
        Some(LightSample {
            dir: l,
            value: color * through * falloff,
        })
    }

    /// Direct light at a surface point `p` with shading normal `n` and geometric normal `ng`: one sample of every light,
    /// as irradiance over π. Adds each sample's luminance-weighted direction to `dir_acc` when given. `primary`: the
    /// point is the baked one (a texel), so bounces-only lights are left out; along a path they light the surface.
    pub(crate) fn direct(
        &self,
        p: Vec3,
        n: Vec3,
        ng: Vec3,
        primary: bool,
        ctx: &mut Ctx,
        mut dir_acc: Option<&mut Vec3>,
    ) -> Vec3 {
        let mut sum = Vec3::ZERO;
        for (light, &bounce_only) in self.lights.iter().zip(&self.bounce_only) {
            if primary && bounce_only {
                continue;
            }
            if let Some(s) = self.sample_light(light, p, ng, n, ctx) {
                let c = s.dir.dot(n);
                if c > 0.0 && s.dir.dot(ng) > 0.0 {
                    let v = s.value * c;
                    sum += v;
                    if let Some(acc) = dir_acc.as_deref_mut() {
                        *acc += s.dir * v.luminance();
                    }
                }
            }
        }
        sum
    }

    /// The radiance arriving at `o` from direction `d` along a path with up to `bounces` reflections (`bounces = 0`:
    /// the environment, emission and nothing reflected).
    pub(crate) fn incoming(&self, o: Vec3, d: Vec3, bounces: u32, ctx: &mut Ctx) -> PathResult {
        let mut radiance = Vec3::ZERO;
        let mut throughput = Vec3::ONE;
        let mut origin = o;
        let mut dir = d;
        let mut backface = false;
        let mut depth = 0;
        loop {
            ctx.rays += 1;
            let hit = self.trace(origin, dir, f32::INFINITY);
            if self.has_translucent {
                // Translucent surfaces before the hit filter what arrives from it (a second walk: the closest-hit one
                // also meets translucent triangles past the hit).
                let mut glow = Vec3::ZERO;
                let through = self.translucent_span(origin, dir, hit.map_or(f32::INFINITY, |h| h.t), Some(&mut glow));
                radiance += throughput * glow;
                throughput = throughput * through;
                if throughput.max_element() <= 0.0 {
                    break;
                }
            }
            let Some(hit) = hit else {
                radiance += throughput * self.env.radiance(dir);
                break;
            };
            let mut ng = self.geo_normal(&hit);
            let mut n = self.hit_normal(&hit);
            if ng.dot(dir) > 0.0 {
                if !self.material_of(&hit).two_sided {
                    if depth == 0 {
                        backface = true;
                    }
                    break;
                }
                ng = -ng;
                n = -n;
            }
            // A shading normal on the far side of the surface would light the back: use the geometric one.
            if n.dot(ng) <= 0.0 {
                n = ng;
            }
            let (albedo, _, emission) = self.surface(&hit);
            radiance += throughput * emission;
            if depth == bounces {
                break;
            }
            throughput = throughput * albedo;
            if throughput.max_element() <= 0.0 {
                break;
            }
            let p = origin + dir * hit.t;
            radiance += throughput * self.direct(p, n, ng, false, ctx, None);
            let next = cosine_hemisphere(n, ctx.rng.next_f32(), ctx.rng.next_f32());
            if next.dot(ng) <= 0.0 {
                break;
            }
            origin = self.offset(p, ng, next);
            dir = next;
            depth += 1;
        }
        PathResult { radiance, backface }
    }
}
