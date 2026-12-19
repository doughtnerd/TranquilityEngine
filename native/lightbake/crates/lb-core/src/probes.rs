//! Light probes from the same tracer (ADR 0690 §4): from each probe position, `samples` rays uniform over the sphere
//! (R2-stratified), each followed for `bounces` reflections, plus one sample of every light per ray, projected onto L1
//! spherical harmonics already convolved with the clamped cosine and divided by π, exactly as
//! `src/engine/render/probeVolume/sh.ts` stores them:
//!
//! `irradiance(n) / π = c0 + c1 · n`, per channel; 12 floats `[r0, rx, ry, rz, g0, gx, gy, gz, b0, bx, by, bz]`.
//!
//! With radiance `L(ω)`: `c0 = Y00² ∫L dω = mean(L)` and `c1 = (2/3) Y1² ∫L ω dω = 2 · mean(L ω)` for uniform sampling.
//! A light seen as direction `l` with value `V` (irradiance over π facing it) is a delta of radiance `π V`, adding
//! `V / 4` to `c0` and `V l / 2` to `c1`. Validity is the share of rays whose first hit is not a one-sided back face.
use crate::math::{r2, uniform_sphere, Rng, Vec3};
use crate::scene::{BakeError, Scene};
use crate::tiles::{self, Progress};
use crate::trace::Ctx;
use std::sync::atomic::AtomicBool;

/// Floats per probe in [`ProbeBake::finish`]'s output: 12 SH coefficients, then validity.
pub const PROBE_FLOATS: usize = 13;
/// Probes per tile.
pub const PROBE_TILE: usize = 16;

/// Probe-baking settings.
#[derive(Clone, Copy, Debug)]
pub struct ProbeSettings {
    pub samples: u32,
    pub bounces: u32,
    pub seed: u32,
}

/// The traced probes of one tile.
pub struct ProbeTile {
    index: usize,
    values: Vec<[f32; PROBE_FLOATS]>,
    rays: u64,
}

/// The first word of a traced probe tile's bytes ([`ProbeTile::to_bytes`]).
pub const PROBE_TILE_MAGIC: u32 = 0x4250_5442;
/// Words before a probe tile's values: magic, tile index, probe count, rays (low, high).
const PROBE_TILE_HEADER_WORDS: usize = 5;

impl ProbeTile {
    /// The tile as bytes, little-endian: [`PROBE_TILE_MAGIC`], index, probe count, rays (2 words), then
    /// [`PROBE_FLOATS`] floats per probe. Another bake of the same probes keeps it with [`ProbeBake::store_bytes`].
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out =
            Vec::with_capacity((PROBE_TILE_HEADER_WORDS + self.values.len() * PROBE_FLOATS) * 4);
        let mut word = |w: u32| out.extend_from_slice(&w.to_le_bytes());
        word(PROBE_TILE_MAGIC);
        word(self.index as u32);
        word(self.values.len() as u32);
        word(self.rays as u32);
        word((self.rays >> 32) as u32);
        for v in self.values.iter().flatten() {
            word(v.to_bits());
        }
        out
    }
}

/// Probes being baked.
pub struct ProbeBake {
    settings: ProbeSettings,
    positions: Vec<Vec3>,
    out: Vec<[f32; PROBE_FLOATS]>,
    done: Vec<bool>,
    rays: u64,
}

impl ProbeBake {
    /// `positions`: 3 floats per probe, world space.
    pub fn new(positions: &[f32], settings: ProbeSettings) -> Result<ProbeBake, BakeError> {
        if !positions.len().is_multiple_of(3) {
            return Err(BakeError::Length("probe positions"));
        }
        if positions.iter().any(|v| !v.is_finite()) {
            return Err(BakeError::NotFinite("probe positions"));
        }
        if settings.samples == 0 {
            return Err(BakeError::Setting("samples"));
        }
        let n = positions.len() / 3;
        Ok(ProbeBake {
            settings,
            positions: (0..n).map(|i| Vec3::at(positions, i)).collect(),
            out: vec![[0.0; PROBE_FLOATS]; n],
            done: vec![false; n.div_ceil(PROBE_TILE)],
            rays: 0,
        })
    }

    pub fn tile_count(&self) -> usize {
        self.done.len()
    }

    /// Traces tile `index` (read-only).
    pub fn trace_tile(&self, scene: &Scene, index: usize) -> ProbeTile {
        let first = index * PROBE_TILE;
        let last = (first + PROBE_TILE).min(self.positions.len());
        let mut rays = 0;
        let values = (first..last)
            .map(|i| {
                let (v, r) = self.trace_probe(scene, i);
                rays += r;
                v
            })
            .collect();
        ProbeTile {
            index,
            values,
            rays,
        }
    }

    pub fn store(&mut self, tile: ProbeTile) {
        let first = tile.index * PROBE_TILE;
        for (k, v) in tile.values.into_iter().enumerate() {
            self.out[first + k] = v;
        }
        self.done[tile.index] = true;
        self.rays += tile.rays;
    }

    /// Keeps a tile another bake of the same probes and settings traced ([`ProbeTile::to_bytes`]). Refuses bytes that
    /// aren't one of its tiles: a bad header or length, an unknown tile, or the wrong number of probes for it.
    pub fn store_bytes(&mut self, bytes: &[u8]) -> Result<(), BakeError> {
        let word = |k: usize| {
            u32::from_le_bytes([
                bytes[k * 4],
                bytes[k * 4 + 1],
                bytes[k * 4 + 2],
                bytes[k * 4 + 3],
            ])
        };
        if bytes.len() < PROBE_TILE_HEADER_WORDS * 4 || word(0) != PROBE_TILE_MAGIC {
            return Err(BakeError::Length("probe tile"));
        }
        let (index, count) = (word(1) as usize, word(2) as usize);
        if index >= self.done.len() {
            return Err(BakeError::Index("probe tile"));
        }
        let first = index * PROBE_TILE;
        if count != (first + PROBE_TILE).min(self.positions.len()) - first
            || bytes.len() != (PROBE_TILE_HEADER_WORDS + count * PROBE_FLOATS) * 4
        {
            return Err(BakeError::Length("probe tile"));
        }
        let values = (0..count)
            .map(|p| {
                std::array::from_fn(|n| {
                    f32::from_bits(word(PROBE_TILE_HEADER_WORDS + p * PROBE_FLOATS + n))
                })
            })
            .collect();
        let rays = word(3) as u64 | (word(4) as u64) << 32;
        self.store(ProbeTile {
            index,
            values,
            rays,
        });
        Ok(())
    }

    pub fn bake_tile(&mut self, scene: &Scene, index: usize) {
        let t = self.trace_tile(scene, index);
        self.store(t);
    }

    /// Traces every tile not yet done; false if cancelled.
    pub fn bake_all(&mut self, scene: &Scene, progress: Progress, cancel: &AtomicBool) -> bool {
        let todo: Vec<usize> = (0..self.done.len()).filter(|&i| !self.done[i]).collect();
        let this = &*self;
        match tiles::run(
            todo.len(),
            |k| this.trace_tile(scene, todo[k]),
            progress,
            cancel,
        ) {
            Some(rs) => {
                for r in rs {
                    self.store(r);
                }
                true
            }
            None => false,
        }
    }

    fn trace_probe(&self, scene: &Scene, i: usize) -> ([f32; PROBE_FLOATS], u64) {
        let s = &self.settings;
        let mut ctx = Ctx {
            rng: Rng::seeded(&[s.seed, 0x5052_4F42, i as u32]),
            rays: 0,
        };
        let offset = (ctx.rng.next_f32(), ctx.rng.next_f32());
        let p = self.positions[i];
        let mut c0 = Vec3::ZERO;
        let mut c1 = [Vec3::ZERO; 3];
        let mut back = 0u32;
        let add = |c0: &mut Vec3, c1: &mut [Vec3; 3], value0: Vec3, value1: Vec3, d: Vec3| {
            *c0 += value0;
            c1[0] += value1 * d.x;
            c1[1] += value1 * d.y;
            c1[2] += value1 * d.z;
        };
        for k in 0..s.samples {
            let (u1, u2) = r2(k, offset);
            let d = uniform_sphere(u1, u2);
            let res = scene.incoming(p, d, s.bounces, &mut ctx);
            if res.backface {
                back += 1;
            }
            add(&mut c0, &mut c1, res.radiance, res.radiance * 2.0, d);
            // Bounces-only (`mixed`) lights light dynamic objects in real time: only their bounces go in.
            for (light, _) in scene
                .lights
                .iter()
                .zip(&scene.bounce_only)
                .filter(|(_, &b)| !b)
            {
                if let Some(ls) = scene.sample_light(light, p, Vec3::ZERO, Vec3::ZERO, &mut ctx) {
                    add(&mut c0, &mut c1, ls.value * 0.25, ls.value * 0.5, ls.dir);
                }
            }
        }
        let inv = 1.0 / s.samples as f32;
        let c0 = c0 * inv;
        let c1 = c1.map(|v| v * inv);
        let mut out = [0.0; PROBE_FLOATS];
        for (ch, base) in [0usize, 4, 8].into_iter().enumerate() {
            out[base] = c0[ch];
            out[base + 1] = c1[0][ch];
            out[base + 2] = c1[1][ch];
            out[base + 3] = c1[2][ch];
        }
        out[12] = 1.0 - back as f32 * inv;
        (out, ctx.rays)
    }

    /// [`PROBE_FLOATS`] per probe: the 12 SH coefficients, then validity in [0, 1]. Untraced probes are all zero.
    pub fn finish(self) -> ProbeResult {
        ProbeResult {
            values: self.out.iter().flatten().copied().collect(),
            rays: self.rays,
        }
    }
}

/// Baked probes.
#[derive(Clone, Debug)]
pub struct ProbeResult {
    /// [`PROBE_FLOATS`] per probe.
    pub values: Vec<f32>,
    pub rays: u64,
}
