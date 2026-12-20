//! Baking one lightmap atlas: texels rasterised into UV2, traced tile by tile (32 × 32 texels; only tiles with covered
//! texels), then finished: texels whose rays mostly hit back faces (inside geometry) are dropped, the rest denoised,
//! seams stitched, and every uncovered texel dilated.
//!
//! A host either calls [`AtlasBake::bake_tile`] for each tile itself (the wasm module, step by step from a worker, so
//! the editor can report progress and stop between tiles), traces tiles on several workers and carries each one's
//! [`TileResult::to_bytes`] to the bake that keeps it ([`AtlasBake::store_bytes`]: the wasm module on a pool of
//! workers, one bake per worker, the same tiles to the texel), or calls [`AtlasBake::bake_all`] (threaded under
//! `threads`).
use crate::denoise::{atrous, DenoiseParams, Guides};
use crate::dilate::dilate;
use crate::math::{cosine_hemisphere, r2, Rng, Vec3};
use crate::scene::{BakeError, Scene, NOT_LIGHTMAPPED};
use crate::texels::{rasterise, Texels};
use crate::tiles::{self, Progress};
use crate::trace::Ctx;
use std::sync::atomic::AtomicBool;

/// Tile edge in texels.
pub const TILE: usize = 32;
/// The largest atlas edge accepted.
pub const MAX_ATLAS: u32 = 8192;
/// A texel whose rays hit back faces more often than this is inside geometry: dropped and filled by dilation.
pub const BACKFACE_LIMIT: f32 = 0.5;

/// `mask` values.
pub const MASK_PADDING: u8 = 0;
pub const MASK_COVERED: u8 = 1;
pub const MASK_INVALID: u8 = 2;

/// What to bake.
#[derive(Clone, Copy, Debug)]
pub struct AtlasSettings {
    /// Which atlas (the second word of each triangle's `triangles` entry).
    pub atlas: u32,
    pub width: u32,
    pub height: u32,
    /// Paths per texel.
    pub samples: u32,
    /// Reflections per path (0: direct light, emission and the environment only).
    pub bounces: u32,
    /// Also produce each texel's dominant light direction.
    pub directional: bool,
    pub denoise: bool,
    pub seed: u32,
}

/// One texel's traced values.
#[derive(Clone, Copy, Debug, Default)]
struct TexelOut {
    irradiance: Vec3,
    direction: Vec3,
    variance: f32,
    backface: f32,
}

/// The traced texels of one tile, in the tile's texel order.
pub struct TileResult {
    index: usize,
    texels: Vec<(usize, TexelOut)>,
    rays: u64,
}

/// The first word of a traced tile's bytes ([`TileResult::to_bytes`]).
pub const TILE_MAGIC: u32 = 0x4C49_5442;
/// Words before a tile's texels: magic, tile index, texel count, rays (low, high).
const TILE_HEADER_WORDS: usize = 5;
/// Words per texel: its index, irradiance (3), direction (3), variance, back-face share.
const TILE_TEXEL_WORDS: usize = 9;

impl TileResult {
    /// The tile as bytes, little-endian: [`TILE_MAGIC`], index, texel count, rays (2 words), then per texel its index
    /// and 8 floats. Another bake of the same scene and settings keeps it with [`AtlasBake::store_bytes`].
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out =
            Vec::with_capacity((TILE_HEADER_WORDS + self.texels.len() * TILE_TEXEL_WORDS) * 4);
        let mut word = |w: u32| out.extend_from_slice(&w.to_le_bytes());
        word(TILE_MAGIC);
        word(self.index as u32);
        word(self.texels.len() as u32);
        word(self.rays as u32);
        word((self.rays >> 32) as u32);
        for (i, t) in &self.texels {
            word(*i as u32);
            for v in [
                t.irradiance.x,
                t.irradiance.y,
                t.irradiance.z,
                t.direction.x,
                t.direction.y,
                t.direction.z,
                t.variance,
                t.backface,
            ] {
                word(v.to_bits());
            }
        }
        out
    }
}

/// A finished atlas.
#[derive(Clone, Debug)]
pub struct AtlasResult {
    pub width: u32,
    pub height: u32,
    /// Irradiance over π (the radiance a white Lambertian surface reflects), linear RGB, 3 floats per texel, row v = 0
    /// first.
    pub irradiance: Vec<f32>,
    /// When directional: per texel, the luminance-weighted mean direction light arrives from (world space; its length,
    /// at most 1, is how directional the light is), 3 floats per texel.
    pub direction: Option<Vec<f32>>,
    /// Per texel: [`MASK_COVERED`], [`MASK_INVALID`] (inside geometry, filled) or [`MASK_PADDING`] (filled).
    pub mask: Vec<u8>,
    /// Rays traced (for throughput figures).
    pub rays: u64,
}

/// An atlas being baked.
pub struct AtlasBake {
    settings: AtlasSettings,
    texels: Texels,
    /// Tiles with covered texels, as (x0, y0, x1, y1).
    tiles: Vec<(usize, usize, usize, usize)>,
    out: Vec<TexelOut>,
    done: Vec<bool>,
    rays: u64,
}

impl AtlasBake {
    /// Rasterises the atlas's texels and plans its tiles.
    pub fn new(scene: &Scene, settings: AtlasSettings) -> Result<AtlasBake, BakeError> {
        if settings.width == 0
            || settings.height == 0
            || settings.width > MAX_ATLAS
            || settings.height > MAX_ATLAS
        {
            return Err(BakeError::Setting("width/height"));
        }
        if settings.samples == 0 {
            return Err(BakeError::Setting("samples"));
        }
        if settings.atlas == NOT_LIGHTMAPPED {
            return Err(BakeError::Setting("atlas"));
        }
        let (w, h) = (settings.width as usize, settings.height as usize);
        let texels = rasterise(scene, settings.atlas, w, h);
        let mut tiles = Vec::new();
        for ty in (0..h).step_by(TILE) {
            for tx in (0..w).step_by(TILE) {
                let (x1, y1) = ((tx + TILE).min(w), (ty + TILE).min(h));
                if (ty..y1).any(|y| (tx..x1).any(|x| texels.covered(y * w + x))) {
                    tiles.push((tx, ty, x1, y1));
                }
            }
        }
        let n = tiles.len();
        Ok(AtlasBake {
            settings,
            texels,
            tiles,
            out: vec![TexelOut::default(); w * h],
            done: vec![false; n],
            rays: 0,
        })
    }

    /// The number of tiles to trace.
    pub fn tile_count(&self) -> usize {
        self.tiles.len()
    }

    /// The number of covered texels.
    pub fn covered_count(&self) -> usize {
        self.texels
            .tri
            .iter()
            .filter(|&&t| t != crate::texels::NO_TRIANGLE)
            .count()
    }

    /// Traces tile `index` (read-only: safe to run for several tiles at once); [`AtlasBake::store`] keeps the result.
    pub fn trace_tile(&self, scene: &Scene, index: usize) -> TileResult {
        let (x0, y0, x1, y1) = self.tiles[index];
        let w = self.texels.width;
        let mut texels = Vec::with_capacity((x1 - x0) * (y1 - y0));
        let mut rays = 0;
        for y in y0..y1 {
            for x in x0..x1 {
                let i = y * w + x;
                if self.texels.covered(i) {
                    let (t, r) = self.trace_texel(scene, i);
                    texels.push((i, t));
                    rays += r;
                }
            }
        }
        TileResult {
            index,
            texels,
            rays,
        }
    }

    /// Keeps a traced tile.
    pub fn store(&mut self, tile: TileResult) {
        for (i, t) in tile.texels {
            self.out[i] = t;
        }
        self.done[tile.index] = true;
        self.rays += tile.rays;
    }

    /// Keeps a tile another bake of the same scene and settings traced ([`TileResult::to_bytes`]). Refuses bytes that
    /// aren't a tile of this atlas: a bad header or length, an unknown tile, or a texel outside the tile or uncovered.
    pub fn store_bytes(&mut self, bytes: &[u8]) -> Result<(), BakeError> {
        let word = |k: usize| {
            u32::from_le_bytes([
                bytes[k * 4],
                bytes[k * 4 + 1],
                bytes[k * 4 + 2],
                bytes[k * 4 + 3],
            ])
        };
        if bytes.len() < TILE_HEADER_WORDS * 4 || word(0) != TILE_MAGIC {
            return Err(BakeError::Length("tile"));
        }
        let (index, count) = (word(1) as usize, word(2) as usize);
        if bytes.len() != (TILE_HEADER_WORDS + count * TILE_TEXEL_WORDS) * 4 {
            return Err(BakeError::Length("tile"));
        }
        let &(x0, y0, x1, y1) = self.tiles.get(index).ok_or(BakeError::Index("tile"))?;
        let w = self.texels.width;
        let mut texels = Vec::with_capacity(count);
        for k in 0..count {
            let at = TILE_HEADER_WORDS + k * TILE_TEXEL_WORDS;
            let i = word(at) as usize;
            let (x, y) = (i % w, i / w);
            if x < x0 || x >= x1 || y < y0 || y >= y1 || !self.texels.covered(i) {
                return Err(BakeError::Index("tile texel"));
            }
            let f = |n: usize| f32::from_bits(word(at + 1 + n));
            texels.push((
                i,
                TexelOut {
                    irradiance: Vec3::new(f(0), f(1), f(2)),
                    direction: Vec3::new(f(3), f(4), f(5)),
                    variance: f(6),
                    backface: f(7),
                },
            ));
        }
        let rays = word(3) as u64 | (word(4) as u64) << 32;
        self.store(TileResult {
            index,
            texels,
            rays,
        });
        Ok(())
    }

    /// Traces and keeps tile `index`.
    pub fn bake_tile(&mut self, scene: &Scene, index: usize) {
        let t = self.trace_tile(scene, index);
        self.store(t);
    }

    /// Traces every tile not yet done (in parallel under `threads`), reporting progress. False if cancelled (the tiles
    /// finished so far are kept).
    pub fn bake_all(&mut self, scene: &Scene, progress: Progress, cancel: &AtomicBool) -> bool {
        let todo: Vec<usize> = (0..self.tiles.len()).filter(|&i| !self.done[i]).collect();
        let this = &*self;
        let results = tiles::run(
            todo.len(),
            |k| this.trace_tile(scene, todo[k]),
            progress,
            cancel,
        );
        match results {
            Some(rs) => {
                for r in rs {
                    self.store(r);
                }
                true
            }
            None => false,
        }
    }

    fn trace_texel(&self, scene: &Scene, i: usize) -> (TexelOut, u64) {
        let s = &self.settings;
        let mut ctx = Ctx {
            rng: Rng::seeded(&[s.seed, s.atlas, i as u32]),
            rays: 0,
        };
        let offset = (ctx.rng.next_f32(), ctx.rng.next_f32());
        let (p, n, ng) = (
            self.texels.pos[i],
            self.texels.normal[i],
            self.texels.geo[i],
        );
        let mut sum = Vec3::ZERO;
        let mut lum2 = 0.0f64;
        let mut dir = Vec3::ZERO;
        let mut dir_weight = 0.0f32;
        let mut back = 0u32;
        for k in 0..s.samples {
            let mut d_acc = Vec3::ZERO;
            let direct = scene.direct(
                p,
                n,
                ng,
                true,
                &mut ctx,
                if s.directional {
                    Some(&mut d_acc)
                } else {
                    None
                },
            );
            let mut est = direct;
            let (u1, u2) = r2(k, offset);
            let d = cosine_hemisphere(n, u1, u2);
            if d.dot(ng) > 0.0 {
                let o = scene.offset(p, ng, d);
                let res = scene.incoming(o, d, s.bounces, &mut ctx);
                if res.backface {
                    back += 1;
                }
                est += res.radiance;
                if s.directional {
                    d_acc += d * res.radiance.luminance();
                }
            }
            if s.directional {
                dir += d_acc;
                dir_weight += est.luminance();
            }
            sum += est;
            let l = est.luminance() as f64;
            lum2 += l * l;
        }
        let inv = 1.0 / s.samples as f32;
        let mean = sum * inv;
        let ml = mean.luminance() as f64;
        let var = ((lum2 / s.samples as f64 - ml * ml).max(0.0) / s.samples as f64) as f32;
        let direction = if dir_weight > 0.0 {
            dir / dir_weight
        } else {
            Vec3::ZERO
        };
        (
            TexelOut {
                irradiance: mean,
                direction,
                variance: var,
                backface: back as f32 * inv,
            },
            ctx.rays,
        )
    }

    /// Whether every tile has been traced.
    pub fn complete(&self) -> bool {
        self.done.iter().all(|&d| d)
    }

    /// Drops texels inside geometry, denoises, stitches seams and dilates. Tiles never traced count as uncovered.
    pub fn finish(self, scene: &Scene) -> AtlasResult {
        let (w, h) = (self.texels.width, self.texels.height);
        let n = w * h;
        let mut traced = vec![false; n];
        for (k, &(x0, y0, x1, y1)) in self.tiles.iter().enumerate() {
            if self.done[k] {
                for y in y0..y1 {
                    for x in x0..x1 {
                        traced[y * w + x] = true;
                    }
                }
            }
        }
        let mut mask = vec![MASK_PADDING; n];
        let mut valid = vec![false; n];
        for i in 0..n {
            if self.texels.covered(i) && traced[i] {
                if self.out[i].backface > BACKFACE_LIMIT {
                    mask[i] = MASK_INVALID;
                } else {
                    mask[i] = MASK_COVERED;
                    valid[i] = true;
                }
            }
        }
        let mut color: Vec<Vec3> = self.out.iter().map(|t| t.irradiance).collect();
        let mut variance: Vec<f32> = self.out.iter().map(|t| t.variance).collect();
        let mut direction: Vec<Vec3> = if self.settings.directional {
            self.out.iter().map(|t| t.direction).collect()
        } else {
            Vec::new()
        };
        if self.settings.denoise {
            let g = Guides {
                width: w,
                height: h,
                covered: &valid,
                normal: &self.texels.normal,
                pos: &self.texels.pos,
                albedo: &self.texels.albedo,
                size: &self.texels.size,
            };
            atrous(
                &g,
                &mut color,
                &mut variance,
                &mut direction,
                &DenoiseParams::default(),
            );
        }
        let mut irradiance: Vec<f32> = Vec::with_capacity(n * 3);
        for (i, c) in color.iter().enumerate() {
            let c = if valid[i] { *c } else { Vec3::ZERO };
            irradiance.extend_from_slice(&[c.x, c.y, c.z]);
        }
        let mut dir_out: Option<Vec<f32>> = self.settings.directional.then(|| {
            let mut d = Vec::with_capacity(n * 3);
            for (i, v) in direction.iter().enumerate() {
                let v = if valid[i] { *v } else { Vec3::ZERO };
                d.extend_from_slice(&[v.x, v.y, v.z]);
            }
            d
        });
        // Seams join covered texels only (the invalid ones are cleared to be filled next).
        let mut stitched = clone_texels(&self.texels);
        for (t, &ok) in stitched.tri.iter_mut().zip(&valid) {
            if !ok {
                *t = crate::texels::NO_TRIANGLE;
            }
        }
        crate::seams::stitch(scene, self.settings.atlas, &stitched, &mut irradiance, 3);
        if let Some(d) = dir_out.as_mut() {
            crate::seams::stitch(scene, self.settings.atlas, &stitched, d, 3);
        }
        let mut filled = valid.clone();
        dilate(w, h, &mut irradiance, 3, &mut filled);
        if let Some(d) = dir_out.as_mut() {
            let mut filled = valid;
            dilate(w, h, d, 3, &mut filled);
        }
        AtlasResult {
            width: w as u32,
            height: h as u32,
            irradiance,
            direction: dir_out,
            mask,
            rays: self.rays,
        }
    }
}

fn clone_texels(t: &Texels) -> Texels {
    Texels {
        width: t.width,
        height: t.height,
        tri: t.tri.clone(),
        pos: Vec::new(),
        normal: Vec::new(),
        geo: Vec::new(),
        chart: t.chart.clone(),
        albedo: Vec::new(),
        size: Vec::new(),
    }
}
