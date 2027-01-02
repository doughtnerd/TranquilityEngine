//! Global illumination's reading of its probes (`render-core/src/kernels/gi.wgsl`, written from
//! `src/engine/render/gi/`), run with naga's constant evaluator (`kernel_eval/mod.rs`): the world probes a surface is lit
//! by in a closed room with thin walls, the light a pixel gathers beside a nearer edge, and the history it keeps there
//! (fault K105: dark ragged patches on a far wall, where a near edge stood in front of it); the reflection a pixel takes
//! from the rays around it, the history it keeps of it and of the gather, and how a probe finds that the light changed
//! (fault K114: bright cells on a wall, bright squares in a mirror ball).
//!
//! Not run: the entry points, which store in textures and have barriers.

mod kernel_eval;

use kernel_eval::{to_half, without_switches, word, Evaluator, Read};

const TEXT: &str = include_str!("../../render-core/src/kernels/gi.wgsl");
const KERNELS: &str = include_str!("../../render-core/src/kernels/gi.rs");

/// The module of the kernel `name` (`gi.rs`: the parts of `gi.wgsl` it is made of), with the reading of two half floats
/// written out, which naga's evaluator does not have.
fn module(name: &str) -> Evaluator {
    let kernel = &KERNELS[KERNELS.find(&format!("pub const {name}: Kernel")).expect("the kernel")..];
    let parts = &kernel[kernel.find("parts: &[").expect("its parts") + 9..];
    let numbers: Vec<usize> =
        parts[..parts.find("]]").expect("their end")].split(['[', ',', ' ', ']']).filter_map(|n| n.parse().ok()).collect();
    let mut text: String = numbers.chunks(2).map(|part| &TEXT[part[0]..part[1]]).collect();
    text.push_str(
        "
fn half_at(h: u32) -> f32 {
  let exponent = (h >> 10u) & 31u;
  let fraction = f32(h & 1023u);
  let value = select((1.0 + fraction / 1024.0) * exp2(f32(exponent) - 15.0), fraction / 16777216.0, exponent == 0u);
  return select(value, -value, (h & 32768u) != 0u);
}
fn unpack2x16float(w: u32) -> vec2f {
  return vec2f(half_at(w & 65535u), half_at(w >> 16u));
}
",
    );
    Evaluator::new(&without_switches(&text))
}

fn half(value: f32) -> u32 {
    if value == 0.0 {
        return 0;
    }
    let exponent = value.log2().floor();
    let fraction = ((value / exponent.exp2() - 1.0) * 1024.0) as u32;
    (((exponent + 15.0) as u32) << 10) | fraction
}

fn floats(module: &mut Evaluator, name: &str, words: &[u32]) -> Vec<f32> {
    module.call(name, words).into_iter().map(|v| f32::from_bits(word(v))).collect()
}

fn bits(values: &[f32]) -> impl Iterator<Item = u32> + '_ {
    values.iter().map(|v| v.to_bits())
}

// ---------------------------------------------------------------------------------------------------------------------
// The world probes of a closed room

/// The probes' spacing where the fault was seen: 8 voxels of the finest clipmap of a 192³ field.
const SPACING: f32 = 8.0 * 51.2 / 192.0;
/// Half a field voxel: how far off a surface a ray stops.
const SKIN: f32 = SPACING / 16.0;
/// Probes a side, and the first one's grid coordinate.
const GRID: [i32; 3] = [6, 5, 8];
const FIRST: [i32; 3] = [-3, -2, -4];
/// The render origin in probes from the World's: a probe's own number counts from there, and its slot is that number's.
const SHIFT: [i32; 3] = [481, -7, 50];
const PROBE_WORDS: usize = 116;
/// The room: its inner faces, and its walls' thickness (tools/render-core-frame/fixtures/gi3d.mjs).
const ROOM: [[f32; 3]; 2] = [[-3.0, 0.0, -5.0], [3.0, 3.5, 5.0]];
const WALL: f32 = 0.2;

fn sub(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

/// The distance from `p` to the walls' box surfaces: positive off them, inside the room or out.
fn off_the_walls(p: [f32; 3]) -> f32 {
    let inside = (0..3).map(|a| (p[a] - ROOM[0][a]).min(ROOM[1][a] - p[a])).fold(f32::MAX, f32::min);
    if inside > 0.0 {
        return inside;
    }
    let beyond = |a: usize| (ROOM[0][a] - WALL - p[a]).max(p[a] - ROOM[1][a] - WALL);
    let out: f32 = (0..3).map(|a| beyond(a).max(0.0).powi(2)).sum();
    if out > 0.0 { out.sqrt() } else { -1.0 }
}

/// How far a ray from `p` goes before it is half a field voxel off a wall (none: far).
fn reach(p: [f32; 3], dir: [f32; 3]) -> f32 {
    let mut t = 0.0;
    while t < 100.0 {
        let off = off_the_walls([p[0] + dir[0] * t, p[1] + dir[1] * t, p[2] + dir[2] * t]);
        if off < SKIN {
            return t;
        }
        t += (off - SKIN * 0.9).max(0.01);
    }
    10000.0
}

/// A module with the room's probes: where `probeTrace` puts them, the distances its rays go, and an irradiance of 1 for
/// those in the room and 0 for those outside, in the dark. `blocked`: every ray stopped where it started.
fn room(name: &str, blocked: bool) -> Evaluator {
    let mut module = module(name);
    let directions: Vec<[f32; 3]> = (0..64)
        .map(|t| {
            let d = floats(&mut module, "giOctTexelDirection", &[t % 8, t / 8, 8]);
            [d[0], d[1], d[2]]
        })
        .collect();
    let count = (GRID[0] * GRID[1] * GRID[2]) as usize;
    let mut probes = vec![0u32; count * PROBE_WORDS];
    for z in 0..GRID[2] {
        for y in 0..GRID[1] {
            for x in 0..GRID[0] {
                let world = [x + FIRST[0], y + FIRST[1], z + FIRST[2]];
                let slot = [0, 1, 2].map(|a| (world[a] + SHIFT[a]).rem_euclid(GRID[a]));
                let at = (slot[0] + GRID[0] * (slot[1] + GRID[1] * slot[2])) as usize * PROBE_WORDS;
                let home = world.map(|w| (w as f32 + 0.5) * SPACING);
                let (mut place, mut best) = (home, off_the_walls(home));
                if best < SPACING * 0.25 {
                    for a in 0..6 {
                        let mut candidate = home;
                        candidate[a / 2] += if a % 2 == 0 { SPACING * 0.45 } else { -SPACING * 0.45 };
                        if off_the_walls(candidate) > best {
                            (place, best) = (candidate, off_the_walls(candidate));
                        }
                    }
                }
                let indoors = (0..3).all(|a| place[a] > ROOM[0][a] && place[a] < ROOM[1][a]);
                for channel in 0..3 {
                    probes[at + 64 + channel * 4] = f32::from(u8::from(indoors)).to_bits();
                }
                for (a, offset) in sub(place, home).into_iter().enumerate() {
                    probes[at + 76 + a] = offset.to_bits();
                }
                probes[at + 79] = 1; // valid
                let light = if indoors { word(module.call("giPackRadiance", &[1f32.to_bits(); 3])[0]) } else { 0 };
                probes[at..at + 64].fill(light);
                for t in 0..32 {
                    let far = |t: usize| half(if blocked { 0.0 } else { reach(place, directions[t]) });
                    probes[at + 84 + t] = far(t * 2) | (far(t * 2 + 1) << 16);
                }
            }
        }
    }
    module.bind("probeData", probes);
    let mut params = vec![0u32; module.words_of("params").expect("the params")];
    // `GiProbeClipmap` 0: its origin, spacing, first probe, probes, grid and flags
    for a in 0..3 {
        params[48 + a] = ((FIRST[a] as f32 + 0.5) * SPACING).to_bits();
        params[52 + a] = (FIRST[a] + SHIFT[a]) as u32;
        params[56 + a] = GRID[a] as u32;
    }
    params[51] = SPACING.to_bits();
    params[55] = count as u32;
    params[59] = 1; // valid
    params[121] = count as u32;
    module.bind("params", params);
    module.bind("stamps", vec![0; count]);
    module
}

/// The irradiance of a surface at `p` of normal `n`, looked up at the point itself: the share of it from inside the room.
fn irradiance(module: &mut Evaluator, p: [f32; 3], n: [f32; 3]) -> f32 {
    let words: Vec<u32> = bits(&p).chain(bits(&n)).chain(bits(&p)).chain(bits(&n)).chain([0]).collect();
    floats(module, "giProbeIrradiance", &words)[0]
}

/// Points of the far wall and its normal, into the room.
const FAR_WALL: [[f32; 3]; 6] =
    [[0.3, 0.9, 5.0], [0.9, 1.7, 5.0], [1.7, 1.2, 5.0], [-0.8, 1.7, 5.0], [-1.4, 2.4, 5.0], [0.0, 2.8, 5.0]];
const INTO_THE_ROOM: [f32; 3] = [0.0, 0.0, -1.0];

#[test]
fn a_wall_takes_the_light_of_the_probes_in_its_room_not_of_those_behind_it() {
    let mut module = room("VOXEL_LIGHT", false);
    for p in FAR_WALL {
        let lit = irradiance(&mut module, p, INTO_THE_ROOM);
        assert!(lit > 0.8, "{p:?}: {lit} of the room's light");
    }
    // the wall's other face, in the dark, takes none of the room's
    for [x, y, z] in FAR_WALL {
        let leaked = irradiance(&mut module, [x, y, z + WALL], [0.0, 0.0, 1.0]);
        assert!(leaked < 0.05, "[{x}, {y}] outside: {leaked} of the room's light");
    }
    // the side walls and the floor, clear of the corners
    for (p, n) in [([3.0, 1.6, 0.4], [-1.0, 0.0, 0.0]), ([-3.0, 1.2, 2.0], [1.0, 0.0, 0.0]), ([0.4, 0.0, 1.5], [0.0, 1.0, 0.0])] {
        let lit = irradiance(&mut module, p, n);
        assert!(lit > 0.8, "{p:?}: {lit} of the room's light");
    }
}

#[test]
fn a_surface_no_probe_sees_takes_their_plain_mean() {
    // every ray stopped at its probe: nothing tells the probes apart, and a crevice is not black
    let mut module = room("VOXEL_LIGHT", true);
    let at = [0.3f32, 1.7, 1.0];
    let lit = irradiance(&mut module, at, [0.0, 1.0, 0.0]);
    assert!((lit - 1.0).abs() < 1e-3, "{lit}");
}

#[test]
fn a_probe_in_a_wall_is_published_as_the_probes_round_it() {
    let mut module = room("PROBE_PUBLISH", false);
    let published =
        |module: &mut Evaluator, b: [i32; 3]| floats(module, "giVolumeSh", &[0, b[0] as u32, b[1] as u32, b[2] as u32]);
    let at = |b: [i32; 3]| {
        let slot = [0, 1, 2].map(|a| (b[a] + FIRST[a] + SHIFT[a]).rem_euclid(GRID[a]));
        (slot[0] + GRID[0] * (slot[1] + GRID[1] * slot[2])) as usize * PROBE_WORDS
    };
    // each holds how far it stands along x
    let mut probes: Vec<u32> = module.held("probeData").into_iter().map(word).collect();
    for place in 0..GRID[0] * GRID[1] * GRID[2] {
        let b = [place % GRID[0], place / GRID[0] % GRID[1], place / (GRID[0] * GRID[1])];
        (0..3).for_each(|channel| probes[at(b) + 64 + channel * 4] = (b[0] as f32).to_bits());
    }
    module.bind("probeData", probes.clone());
    let (middle, edge) = ([3, 2, 4], [0, 2, 4]);
    assert_eq!(published(&mut module, middle)[0], 3.0, "one that stands gives its own");
    // in something solid, or not traced yet: what stands about it gives, not black
    for flags in [1 | 4, 0] {
        for (b, mean) in [(middle, 3.0), (edge, 9.0 / 17.0)] {
            probes[at(b) + 79] = flags;
            probes[at(b) + 64] = 99f32.to_bits();
            module.bind("probeData", probes.clone());
            let light = published(&mut module, b);
            assert!((light[0] - mean).abs() < 1e-5 && (light[8] - mean).abs() < 1e-5, "{b:?}, {flags}: {light:?}");
        }
    }
    // where none stands there is no light to give
    probes.chunks_mut(PROBE_WORDS).for_each(|probe| probe[79] = 1 | 4);
    module.bind("probeData", probes);
    assert_eq!(published(&mut module, [0, 0, 0]), [0.0; 12]);
}

#[test]
fn a_direction_no_ray_was_traced_in_reads_the_probes_of_the_surfaces_room() {
    let mut module = room("GATHER_INTEGRATE", false);
    for p in FAR_WALL {
        for dir in [[0.0f32, 0.0, -1.0], [0.48, 0.6, -0.64], [-0.8, 0.0, -0.6]] {
            let words: Vec<u32> = bits(&p).chain(bits(&dir)).chain(bits(&INTO_THE_ROOM)).collect();
            let light = floats(&mut module, "giWorldProbeRadiance", &words);
            assert!(light[0] > 0.8, "{p:?} toward {dir:?}: {light:?}");
        }
    }
}

/// What a surface takes of a probe for what it mirrors changes as evenly as the light round the probe does: a bent
/// surface showed the probe's 64 directions as facets (fault K139).
#[test]
fn a_probes_directions_are_no_facets_on_a_bent_surface() {
    let mut module = module("GATHER_INTEGRATE");
    view(&mut module, 0);
    // brighter toward +y, evenly
    let first = (2 * PROBES * 128) as usize;
    let mut maps = vec![0u32; first + PROBES as usize * (64 + 100 + 2 * STATE_WORDS as usize)];
    for texel in 0..64 {
        let way = floats(&mut module, "giOctTexelDirection", &[texel % 8, texel / 8, 8]);
        maps[first + texel as usize] = word(module.call("giPackRadiance", &[(1.5 + way[1]).to_bits(); 3])[0]);
    }
    module.bind("probeMaps", maps);
    for lean in [0.1f32, 0.7, 1.4] {
        let mut before = None;
        for degrees in 0..=360 {
            let (sine, cosine) = (degrees as f32).to_radians().sin_cos();
            let dir = [cosine * lean.cos(), sine, cosine * lean.sin()];
            let words: Vec<u32> = [0].into_iter().chain(bits(&dir)).collect();
            let light = floats(&mut module, "giProbeLobeRadiance", &words)[0];
            assert!((light - 1.5 - dir[1]).abs() < 0.13, "{degrees}, {lean}: {light}, {}", 1.5 + dir[1]);
            let step = (light - before.replace(light).unwrap_or(light)).abs();
            assert!(step < 0.05, "a step of {step} at {degrees}, {lean}");
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The gather beside an edge

/// A view of 64 × 64 pixels with room for eight adaptive probes, looking along +z from the origin.
const SIZE: u32 = 64;
const CELLS: u32 = SIZE / 16;
const ADAPTIVE: u32 = 8;
const PROBES: u32 = CELLS * CELLS + ADAPTIVE;
const NONE: u32 = 0xffff_ffff;
/// A probe's position and depth (`viewLayout.ts`' `PROBE_STATE`).
const STATE_WORDS: u32 = 4;
/// The view word of the gather's history, and the record flag of a probe on the sky.
const HISTORY_FRAMES: usize = 89;
/// A view's frame number.
const FRAME: usize = 75;
const EMPTY: u32 = 1;

/// A screen probe: its pixel, its depth and the irradiance its map holds in every direction.
struct Probe {
    pixel: [u32; 2],
    depth: f32,
    light: f32,
}

/// The view's words (`viewLayout.ts`' `GI_VIEW`).
fn view(module: &mut Evaluator, flags: u32) {
    let words = view_words(module, flags);
    module.bind("view", words);
}

fn view_words(module: &Evaluator, flags: u32) -> Vec<u32> {
    let mut words = vec![0u32; module.words_of("view").expect("the view")];
    for matrix in [0, 16, 32, 48] {
        for a in 0..4 {
            words[matrix + a * 5] = 1f32.to_bits();
        }
    }
    // last frame's clip position: w is the view depth
    words[16 + 11] = 1f32.to_bits();
    words[16 + 15] = 0;
    words[64] = (SIZE as f32).to_bits();
    words[65] = (SIZE as f32).to_bits();
    for (at, value) in [(68, 1.0f32), (69, 1.0), (70, 0.1), (71, 1000.0), (83, 0.4), (HISTORY_FRAMES, 10.0)] {
        words[at] = value.to_bits();
    }
    words[76] = CELLS;
    words[77] = CELLS;
    words[78] = ADAPTIVE;
    words[79] = flags;
    words
}

/// The view position of a pixel at a depth, as `giPixelPosition`.
fn position(pixel: [u32; 2], depth: f32) -> [f32; 3] {
    let ndc = pixel.map(|p| (p as f32 + 0.5) / SIZE as f32 * 2.0 - 1.0);
    [ndc[0] * depth, ndc[1] * depth, depth]
}

/// What `giGatherPixel` gathers at `pixel` of a wall facing the eye at `depth`, the room's world probes behind it: its
/// red diffuse, and whether a screen probe stood for it. Every grid probe is at `grid`'s depth with its light; `adaptive`
/// are the adaptive probes, each in its pixel's 8 × 8 cell.
fn gathered(pixel: [u32; 2], depth: f32, grid: (f32, f32), adaptive: &[Probe]) -> (f32, bool) {
    const REFERENCE_AND_ADAPTIVE: u32 = 2 | 16; // no jitter of the lookup, adaptive probes on
    let mut module = room("GATHER_INTEGRATE", false);
    view(&mut module, REFERENCE_AND_ADAPTIVE);
    let (map, irradiance) = (2 * PROBES * 128, 2 * PROBES * 128 + PROBES * 64);
    let mut maps = vec![0u32; (irradiance + PROBES * 100 + 2 * PROBES * STATE_WORDS) as usize];
    let mut records = vec![0u32; (2 * PROBES * 4) as usize];
    let mut cells = vec![NONE; (1 + CELLS * CELLS * 4) as usize];
    let mut put = |module: &mut Evaluator, slot: u32, probe: &Probe| {
        let at = slot as usize * 4;
        records[at] = probe.pixel[0] | (probe.pixel[1] << 16);
        records[at + 1] = probe.depth.to_bits();
        let light = word(module.call("giPackRadiance", &[probe.light.to_bits(); 3])[0]);
        maps[(map + slot * 64) as usize..][..64].fill(light);
        maps[(irradiance + slot * 100) as usize..][..100].fill(light);
    };
    for cell in 0..CELLS * CELLS {
        let pixel = [cell % CELLS * 16 + 8, cell / CELLS * 16 + 8];
        put(&mut module, cell, &Probe { pixel, depth: grid.0, light: grid.1 });
    }
    for (slot, probe) in adaptive.iter().enumerate() {
        put(&mut module, CELLS * CELLS + slot as u32, probe);
        cells[(1 + probe.pixel[0] / 8 + probe.pixel[1] / 8 * CELLS * 2) as usize] = slot as u32;
    }
    module.bind("probeMaps", maps);
    module.bind("records", records);
    module.bind("adaptiveRead", cells);
    let p = position(pixel, depth);
    let length = (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt();
    let to_eye = p.map(|v| -v / length);
    let surface: Vec<u32> = pixel
        .into_iter()
        .chain([0, depth.to_bits()])
        .chain(bits(&p))
        .chain(bits(&p))
        .chain(bits(&INTO_THE_ROOM))
        .chain(bits(&INTO_THE_ROOM))
        .chain(bits(&to_eye))
        .chain(bits(&[1.0, 0.04, 0.04, 0.04]))
        .chain([0])
        .collect();
    let out: Vec<u32> = module.call("giGatherPixel", &surface).into_iter().map(word).collect();
    let probed = out[6] == 1;
    (f32::from_bits(out[0]), probed)
}

/// A block's top at 2 m, in front of the far wall at 5 m.
const NEAR: f32 = 2.0;
const WALL_AT: f32 = 5.0;

#[test]
fn a_pixel_leaves_out_an_adaptive_probe_of_its_cell_on_another_surface() {
    // The pixel's own 8 × 8 cell holds a probe on the near block, a hundred times brighter; the cell beside it one on the
    // wall. No grid probe is on the wall.
    let probes = [Probe { pixel: [33, 34], depth: NEAR, light: 100.0 }, Probe { pixel: [42, 36], depth: WALL_AT, light: 0.5 }];
    let (light, probed) = gathered([37, 35], WALL_AT, (NEAR, 100.0), &probes);
    assert!(probed && (light - 0.5).abs() < 0.02, "{light} {probed}");
    // and takes the one in its own cell that is on its surface
    let probes = [Probe { pixel: [33, 34], depth: WALL_AT, light: 0.25 }];
    let (light, probed) = gathered([37, 35], WALL_AT, (NEAR, 100.0), &probes);
    assert!(probed && (light - 0.25).abs() < 0.01, "{light} {probed}");
}

#[test]
fn a_pixel_no_screen_probe_stands_for_takes_its_rooms_light_and_says_so() {
    let (light, probed) = gathered([37, 35], WALL_AT, (NEAR, 100.0), &[Probe { pixel: [33, 34], depth: NEAR, light: 100.0 }]);
    assert!(!probed, "no probe is on the wall");
    assert!(light > 0.8 && light <= 1.01, "{light} of the room's light");
    // with grid probes on the wall it is theirs
    assert_eq!(gathered([37, 35], WALL_AT, (WALL_AT, 0.5), &[]).1, true);
}

// ---------------------------------------------------------------------------------------------------------------------
// The history beside an edge

#[test]
fn history_across_a_depth_edge_is_the_pixels_of_the_surface_alone() {
    let mut module = module("GATHER_HISTORY");
    view(&mut module, 0);
    // columns 0–9: the block, 2 m deep and dark; from 10 on: the wall, 5 m deep, of light 1 and 12 frames
    module.textures(|read: &Read| {
        let near = read.at[0] < 10;
        match read.binding {
            214 => [if near { 0.1f32 } else { 1.0 }, 0.0, 0.0, if near { NEAR } else { WALL_AT }].map(f32::to_bits),
            215 => [if near { 0.1f32 } else { 1.0 }, 0.0, 0.0, if near { 3.0 } else { 12.0 }].map(f32::to_bits),
            229 => [if near { 2.0f32 } else { 9.0 }, 0.0, 0.0, 0.0].map(f32::to_bits),
            other => panic!("texture {other}"),
        }
    });
    let mut at = |x: f32, depth: f32| {
        let out: Vec<u32> = module.call("giHistoryAt", &[x.to_bits(), 20.5f32.to_bits(), depth.to_bits()]).into_iter().map(word).collect();
        (f32::from_bits(out[0]), [f32::from_bits(out[6]), f32::from_bits(out[7])], out[10] == 1)
    };
    // a wall pixel that moved: its place last frame is a third of a pixel into the block's last column
    assert_eq!(at(10.2, WALL_AT), (1.0, [12.0, 9.0], true));
    // the block's, from the other side of the edge
    let (light, frames, stands) = at(9.8, NEAR);
    assert!(stands && (light - 0.1).abs() < 1e-6, "{light}");
    assert!((frames[0] - 3.0).abs() < 1e-6 && (frames[1] - 2.0).abs() < 1e-6, "{frames:?}");
    // the wall's place was all the block's: it was hidden
    assert!(!at(8.5, WALL_AT).2);
    // in the open, plain bilinear
    assert_eq!(at(30.25, WALL_AT), (1.0, [12.0, 9.0], true));
}

// ---------------------------------------------------------------------------------------------------------------------
// A view's place in the frame's images

/// The words of the view with its rectangle from `origin` of the frame's images, whose rows go down the picture where
/// `down`.
fn placed(module: &mut Evaluator, origin: [i32; 2], down: bool) {
    let mut words = view_words(module, 0);
    words[92] = origin[0] as u32;
    words[93] = origin[1] as u32;
    words[69] = if down { -1f32 } else { 1.0 }.to_bits();
    module.bind("view", words);
}

#[test]
fn a_view_reads_the_frames_images_in_its_own_rectangle() {
    // the second of a split screen's views: what another's pixel shows is none of its light
    let mut module = module("REFLECTION_RESOLVE");
    placed(&mut module, [64, 32], true);
    module.textures(|read: &Read| {
        let own = read.at[0] >= 64 && read.at[1] >= 32;
        assert!(own, "binding {} at {:?}", read.binding, read.at);
        match read.binding {
            205 => [(read.at[0] + read.at[1] * 1000) as f32, 0.0, 0.0, 0.0],
            206 => [0.0, 0.0, -1.0, 0.0],
            208 => [0.5, 0.5, 0.5, 0.75],
            other => panic!("texture {other}"),
        }
        .map(f32::to_bits)
    });
    let out: Vec<u32> = module.call("giPixelAt", &[5, 7]).into_iter().map(word).collect();
    assert_eq!(f32::from_bits(out[1]), 69.0 + 39_000.0, "the depth of its pixel (5, 7)");
}

#[test]
fn history_is_read_where_the_surface_was_whichever_way_the_rows_go() {
    // a surface that went up the picture by four pixels: the velocity's y is up it
    for (down, was) in [(true, 24), (false, 16)] {
        let mut module = module("GATHER_HISTORY");
        placed(&mut module, [64, 32], down);
        module.textures(move |read: &Read| {
            match read.binding {
                205 => [WALL_AT, 0.0, 0.0, 0.0],
                206 => [0.0, 0.0, -1.0, 0.0],
                207 => {
                    assert_eq!(read.at[..2], [64 + 20, 32 + 20]);
                    [0.0, -4.0 / SIZE as f32, 0.0, 0.0]
                }
                212 | 213 | 215 | 221 => [0.0; 4],
                // (its own texture, from the corner)
                214 => [f32::from(u8::from(read.at[..2] == [20, was])), 0.0, 0.0, WALL_AT],
                229 => [32.0, 0.0, 32.0, 0.0],
                other => panic!("texture {other}"),
            }
            .map(f32::to_bits)
        });
        let light = floats(&mut module, "giKeepLight", &[20, 20, WALL_AT.to_bits(), 14, 14])[0];
        assert!(light > 0.9, "rows down: {down}, {light} of the light of row {was}");
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// A glossy surface and its rays

/// The pixel looked at, of a glossy wall 5 m before the eye, facing it.
const PIXEL: [u32; 2] = [32, 32];
const REFLECTIONS: u32 = 4;
const REFLECTIONS_FULL: u32 = 8;

/// The way a pixel's mirror direction goes (the eye at the origin, the wall's normal -z).
fn mirrored(pixel: [u32; 2]) -> [f32; 3] {
    let p = position(pixel, WALL_AT);
    let length = (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt();
    [p[0] / length, p[1] / length, -p[2] / length]
}

/// The surface's textures: depth, normal, and a metal of `roughness`.
fn glossy(binding: u32, roughness: f32) -> Option<[u32; 4]> {
    let texel = match binding {
        205 => [WALL_AT, 0.0, 0.0, 0.0],
        206 => [0.0, 0.0, -1.0, 0.0],
        207 => [0.0; 4],
        208 => [0.9, 0.9, 0.9, 1.0 - roughness],
        _ => return None,
    };
    Some(texel.map(f32::to_bits))
}

/// What `giResolveReflection` makes of `rays` (each its pixel's offset from `PIXEL`, the pixel offset whose mirror
/// direction it goes in, and its light): the light and the coverage.
fn resolved(roughness: f32, rays: &[([i32; 2], [i32; 2], f32)]) -> (f32, f32) {
    let mut module = module("REFLECTION_RESOLVE");
    view(&mut module, REFLECTIONS | REFLECTIONS_FULL);
    let near = |o: [i32; 2]| [0, 1].map(|a| PIXEL[a].wrapping_add_signed(o[a]));
    let rays: Vec<([u32; 2], [f32; 2], f32)> = rays
        .iter()
        .map(|&(from, toward, light)| {
            let d = floats(&mut module, "giOctEncode", &mirrored(near(toward)).map(f32::to_bits));
            (near(from), [d[0], d[1]], light)
        })
        .collect();
    module.textures(move |read: &Read| {
        if let Some(texel) = glossy(read.binding, roughness) {
            return texel;
        }
        let ray = rays.iter().find(|ray| ray.0[..] == read.at[..2]);
        match (read.binding, ray) {
            (219, Some(&(_, _, light))) => [light, light, light, 2.0],
            (219, None) => [0.0, 0.0, 0.0, -1.0],
            (224, Some(&(_, d, _))) => [d[0], d[1], 0.0, 0.0],
            (224, None) => [0.0; 4],
            (other, _) => panic!("texture {other}"),
        }
        .map(f32::to_bits)
    });
    let tile = hold_rays(&mut module, PIXEL);
    let out = resolve_at(&mut module, PIXEL, roughness, tile);
    assert!((out[3] - 2.0).abs() < 1e-3 || out[4] == 0.0, "the hits' distance: {}", out[3]);
    (out[0], out[4])
}

/// Reads the rays that `pixel`'s group of 8 by 8 shares into its memory, as the entry does, and answers where they are.
fn hold_rays(module: &mut Evaluator, pixel: [u32; 2]) -> [u32; 4] {
    let tile: Vec<u32> = module.call("giRayTile", &pixel.map(|at| at / 8 * 8)).into_iter().map(word).collect();
    module.bind("resolveRays", vec![0; 100 * 16]);
    for ray in 0..tile[3] * tile[3] {
        module.call("giLoadRay", &[&tile[..], &[ray]].concat());
    }
    tile.try_into().unwrap()
}

/// `giResolveReflection` at `pixel` of the glossy wall: the light, the hits' distance, the coverage.
fn resolve_at(module: &mut Evaluator, pixel: [u32; 2], roughness: f32, tile: [u32; 4]) -> Vec<f32> {
    let p = position(pixel, WALL_AT);
    let length = (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt();
    let surface: Vec<u32> = [pixel[0], pixel[1], 0, WALL_AT.to_bits()]
        .into_iter()
        .chain(bits(&p))
        .chain(bits(&p))
        .chain(bits(&INTO_THE_ROOM))
        .chain(bits(&INTO_THE_ROOM))
        .chain(bits(&p.map(|v| -v / length)))
        .chain(bits(&[roughness, 0.9, 0.9, 0.9]))
        .chain([0])
        .chain(tile)
        .collect();
    floats(module, "giResolveReflection", &surface)
}

/// The nine pixels about `PIXEL`, each with a ray in its own mirror direction, of light 1.
fn nine() -> Vec<([i32; 2], [i32; 2], f32)> {
    (0..9).map(|k| [k % 3 - 1, k / 3 - 1]).map(|o| (o, o, 1.0)).collect()
}

#[test]
fn a_ray_from_the_tail_of_its_lobe_is_one_ray_to_its_neighbours() {
    let (light, coverage) = resolved(0.1, &nine());
    assert!((light - 1.0).abs() < 1e-5 && coverage > 0.9, "{light} {coverage}");
    // The neighbour's ray went, by a chance of one in hundreds, where this pixel's own goes, and met a lamp. Over its own
    // tiny pdf it was all of this pixel's light: 100.
    let mut rays = nine();
    rays[5] = ([1, 0], [0, 0], 100.0);
    let (light, coverage) = resolved(0.1, &rays);
    assert!(light > 30.0 && light < 60.0, "{light}");
    assert!(coverage > 1.5, "two rays in the middle of its lobe: {coverage}");
}

/// Every pixel of a group takes the rays around it and no others: of its 3 by 3, or at quarter rate those of its 5 by 5
/// whose turn it was, whichever turn. The surface is so rough that they weigh alike.
#[test]
fn a_pixel_takes_the_rays_around_it_from_what_its_group_holds() {
    let light = |x: i32, y: i32| 1.0 + ((x * 7 + y * 13) % 17) as f32;
    for (flags, frame) in [(REFLECTIONS | REFLECTIONS_FULL, 0), (REFLECTIONS, 0), (REFLECTIONS, 1), (REFLECTIONS, 2), (REFLECTIONS, 3)] {
        let full = flags & REFLECTIONS_FULL != 0;
        let turn = [frame & 1, (frame >> 1 ^ frame) & 1].map(|at| at as i32);
        let mut module = module("REFLECTION_RESOLVE");
        let mut words = view_words(&module, flags);
        words[FRAME] = frame;
        module.bind("view", words);
        let ahead = mirrored(PIXEL).map(f32::to_bits);
        let way = floats(&mut module, "giOctEncode", &ahead);
        module.textures(move |read: &Read| {
            if let Some(texel) = glossy(read.binding, 0.9) {
                return texel;
            }
            let at = [read.at[0] as i32, read.at[1] as i32];
            assert!(full || [at[0] & 1, at[1] & 1] == turn, "{at:?} has no ray in frame {frame}");
            match read.binding {
                219 => [light(at[0], at[1]), 0.0, 0.0, 2.0],
                _ => [way[0], way[1], 0.0, 0.0],
            }
            .map(f32::to_bits)
        });
        let tile = hold_rays(&mut module, PIXEL);
        for at in 0..64 {
            let pixel = [PIXEL[0] + at % 8, PIXEL[1] + at / 8].map(|v| v as i32);
            let reach = if full { 1 } else { 2 };
            let around: Vec<f32> = (-reach..=reach)
                .flat_map(|y| (-reach..=reach).map(move |x| [pixel[0] + x, pixel[1] + y]))
                .filter(|q| full || [q[0] & 1, q[1] & 1] == turn)
                .map(|q| light(q[0], q[1]))
                .collect();
            let mean = around.iter().sum::<f32>() / around.len() as f32;
            let out = resolve_at(&mut module, pixel.map(|v| v as u32), 0.9, tile);
            assert!((out[0] - mean).abs() < 0.02 * mean, "{pixel:?} in frame {frame}: {} for {mean}", out[0]);
            assert!((out[4] - 1.0).abs() < 0.02, "{pixel:?} in frame {frame}: covered {}", out[4]);
        }
    }
}

#[test]
fn a_near_mirror_counts_a_frame_without_its_own_ray_for_little() {
    let others: Vec<_> = nine().into_iter().filter(|ray| ray.0 != [0, 0]).collect();
    let (light, coverage) = resolved(0.02, &others);
    assert!(coverage < 0.01, "{coverage} of the lobe by rays that all look past it ({light})");
    assert!(resolved(0.02, &nine()).1 > 0.99);
    assert_eq!(resolved(0.1, &[]), (0.0, 0.0));
}

/// What a pixel takes this frame, and what it kept: light in every channel.
#[derive(Clone, Copy)]
struct Kept {
    /// The gather's light, and what the frame counts for.
    gathered: [f32; 2],
    /// The reflections around, of `PIXEL` and of the others, and how the rays cover each pixel's lobe (0 to 1).
    reflected: [f32; 2],
    coverage: f32,
    /// Last frame's light, of the gather and of the reflection, the frames of both, and the reflection's noise.
    history: [f32; 2],
    frames: [f32; 2],
    noise: f32,
}

/// `giKeepLight` at `PIXEL`: the diffuse, its frames, the reflection, its frames, and its noise.
fn keep(kept: Kept) -> [f32; 5] {
    let mut module = module("GATHER_HISTORY");
    view(&mut module, REFLECTIONS);
    let alpha = floats(&mut module, "giPackHit", &[0f32, kept.coverage, 0.0].map(f32::to_bits))[0];
    module.textures(move |read: &Read| {
        if let Some(texel) = glossy(read.binding, 0.1) {
            return texel;
        }
        let grey = |light: f32, a: f32| [light, light, light, a].map(f32::to_bits);
        match read.binding {
            212 => grey(kept.gathered[0], kept.gathered[1]),
            213 => grey(0.0, 1.0),
            214 => grey(kept.history[0], WALL_AT),
            215 => grey(kept.history[1], kept.frames[1]),
            221 => grey(kept.reflected[usize::from(read.at[..2] != PIXEL)], alpha),
            229 => [kept.frames[0], kept.noise, 9.0, 0.0].map(f32::to_bits),
            other => panic!("texture {other}"),
        }
    });
    // what the pixel's group holds, two pixels around it
    let corner = PIXEL.map(|at| at / 8 * 8 - 2);
    for name in ["nearLight", "nearSurface"] {
        module.bind(name, vec![0; 144 * 4]);
    }
    for near in 0..144 {
        module.call("giLoadNear", &[corner[0], corner[1], near]);
    }
    let out = floats(&mut module, "giKeepLight", &[PIXEL[0], PIXEL[1], WALL_AT.to_bits(), corner[0], corner[1]]);
    assert_eq!(out[9], 10.0, "the frames since the surface came into view");
    [out[0], out[3], out[4], out[7], out[8]]
}

/// A still pixel whose frame is as its history.
const STILL: Kept =
    Kept { gathered: [1.0, 1.0], reflected: [1.0, 1.0], coverage: 1.0, history: [1.0, 1.0], frames: [10.0, 32.0], noise: 0.2 };

#[test]
fn a_frame_moves_the_wall_by_its_share_whatever_it_says() {
    // A frame that is all dark around moves it by a tenth, and no clamp makes that the history.
    let [light, frames, ..] = keep(Kept { gathered: [0.0, 1.0], ..STILL });
    assert!((light - 0.9).abs() < 1e-4 && frames == 10.0, "{light} {frames}");
    // One the world probes stood in for, by a tenth of that.
    let [light, ..] = keep(Kept { gathered: [0.0, 0.1], ..STILL });
    assert!(light > 0.988 && light < 0.99, "{light}");
    // A surface just uncovered takes what there is.
    let [light, frames, ..] = keep(Kept { gathered: [0.3, 1.0], frames: [0.0, 0.0], ..STILL });
    assert!((light - 0.3).abs() < 1e-4 && frames == 1.0, "{light} {frames}");
}

#[test]
fn a_reflection_keeps_a_rare_bright_ray_at_a_frames_share_and_lets_go_of_a_lamp() {
    // one pixel's ray met a lamp of 100
    let [_, _, light, frames, noise] = keep(Kept { reflected: [100.0, 1.0], ..STILL });
    assert!(light > 3.0 && light < 4.5 && frames == 32.0, "{light} {frames}");
    assert!(noise > STILL.noise, "the noise it knows of grows: {noise}");
    // All the pixels around are dark: the lamp is gone, whatever the probes say. What its noise explains stays a while.
    let [_, _, light, frames, _] = keep(Kept { reflected: [0.0, 0.0], ..STILL });
    assert!(light < 0.25 && frames < 2.0, "{light} {frames}");
    // A near mirror's pixel no ray of its own or near reached keeps what it had, and so its frames.
    let [_, _, light, frames, _] = keep(Kept { reflected: [0.0, 0.0], coverage: 0.0, ..STILL });
    assert!(light > 0.999 && frames > 31.0, "{light} {frames}");
}

// ---------------------------------------------------------------------------------------------------------------------
// The probes' filter

/// A texel facing the room, and what each of 3 × 3 probes on a wall holds of it: its light, how far its ray went, and
/// whether one did.
const TEXEL: u32 = 0;

/// `giFilterTexel` of the middle probe.
fn filtered(probes: [(f32, f32, bool); 9], first: bool) -> f32 {
    let mut module = module("SCREEN_PROBE_FILTER");
    view(&mut module, 0);
    let states = (2 * PROBES * 128 + PROBES * 164) as usize;
    let mut maps = vec![0u32; states + (2 * PROBES * STATE_WORDS) as usize];
    let mut records = vec![0u32; (2 * PROBES * 4) as usize];
    for cell in 0..CELLS * CELLS {
        let [x, y] = [cell % CELLS, cell / CELLS];
        let pixel = [x * 16 + 8, y * 16 + 8];
        for (a, v) in position(pixel, WALL_AT).into_iter().chain([WALL_AT]).enumerate() {
            maps[states + (cell * STATE_WORDS) as usize + a] = v.to_bits();
        }
        let out = x > 2 || y > 2;
        records[cell as usize * 4] = pixel[0] | (pixel[1] << 16);
        records[cell as usize * 4 + 3] = if out { EMPTY } else { 0 };
        records[cell as usize * 4 + 2] = word(module.call("giPackNormal", &bits(&INTO_THE_ROOM).collect::<Vec<_>>())[0]);
        if !out {
            let (light, distance, told) = probes[(x + y * 3) as usize];
            let at = (cell * 128 + TEXEL * 2) as usize;
            maps[at] = word(module.call("giPackRadiance", &[light.to_bits(); 3])[0]);
            maps[at + 1] = u32::from(to_half(distance)) | (u32::from(to_half(f32::from(u8::from(told)))) << 16);
        }
    }
    module.bind("probeMaps", maps);
    module.bind("records", records);
    floats(&mut module, "giFilterTexel", &[CELLS + 1, TEXEL, 0, u32::from(first)])[0]
}

#[test]
fn a_texel_no_ray_went_to_takes_its_neighbours_light_and_gives_them_none() {
    let mut probes = [(2.0, 50.0, true); 9];
    probes[4] = (70.0, 60000.0, false);
    assert!((filtered(probes, true) - 2.0).abs() < 0.1);
    // (what it was given counts in the passes after the first)
    assert!(filtered(probes, false) > 8.0);
    let mut probes = [(70.0, 60000.0, false); 9];
    probes[4] = (2.0, 50.0, true);
    assert!((filtered(probes, true) - 2.0).abs() < 0.05);
    // no ray in any: what stands in
    assert!((filtered([(3.0, 60000.0, false); 9], true) - 3.0).abs() < 0.05);
}

#[test]
fn a_probe_in_a_contact_shadow_keeps_the_light_from_afar_out() {
    // The probes around see far past what stands a hand's breadth before this one.
    let mut probes = [(5.0, 1000.0, true); 9];
    probes[4] = (0.1, 0.1, true);
    assert!(filtered(probes, true) < 0.11);
    // and with nothing near it takes their mean
    probes[4].1 = 1000.0;
    assert!((filtered(probes, true) - (8.0 * 5.0 + 0.1) / 9.0).abs() < 0.2);
}
// The sky

/// A ray that leaves the World finds the environment as it stands turned (`Environment`'s rotation), where a surface and the
/// sky's own pass look it up (`shaders/environment/light.wgsl`).
#[test]
fn a_ray_finds_the_sky_turned_as_the_surfaces_do() {
    let mut core = Evaluator::new(include_str!("../../../shaders/environment/light.wgsl"));
    let mut kernel = module("PROBE_TRACE");
    for degrees in [0.0f32, 30.0, 90.0, 215.0] {
        let (sine, cosine) = degrees.to_radians().sin_cos();
        let mut params = vec![0u32; kernel.words_of("params").expect("the kernel's params")];
        // `gi_params::SKY_TURN` of the generated table
        (params[150], params[151]) = (cosine.to_bits(), sine.to_bits());
        kernel.bind("params", params);
        // a row: nine harmonics, then the turn
        let row: Vec<u32> = bits(&[0.0; 36]).chain(bits(&[cosine, sine, 1.0, 128.0, 7.0, 0.0, 0.0, 0.0])).collect();
        for way in [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.6, -0.48, 0.64]] {
            let ours = floats(&mut kernel, "giSkyDirection", &bits(&way).collect::<Vec<_>>());
            let theirs: Vec<u32> = row.iter().copied().chain(bits(&way)).collect();
            assert_eq!(ours, floats(&mut core, "environment_direction", &theirs), "{degrees}");
        }
    }
}

/// A light with a size lights the World as a disc as large does: what stands close to a panel is lit as by the panel, not
/// as by a point that holds all its light.
#[test]
fn a_light_with_a_size_is_no_brighter_close_by_than_its_disc() {
    let mut kernel = module("VOXEL_LIGHT");
    let (radiance, radius) = (3.0f32, 0.8f32);
    let mut lit = |distance: f32, source: f32| {
        // `gi_light`: 1 m over the place, shining down; a cosine's light as its cone has it, and no cookie
        let mut row = [0u32; 36];
        let strength = radiance * core::f32::consts::PI * radius * radius;
        for (at, value) in [(1, distance), (5, -1.0), (8, strength), (9, strength), (10, strength), (12, 1.0), (14, source)] {
            row[at] = value.to_bits();
        }
        row[7] = 1;
        let mut words: Vec<u32> = row.to_vec();
        words.extend(bits(&[0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.25]));
        floats(&mut kernel, "giLightAt", &words)[0]
    };
    for distance in [0.1f32, 0.5, 1.0, 4.0, 40.0] {
        let disc = core::f32::consts::PI * radiance * radius * radius / (distance * distance + radius * radius);
        let found = lit(distance, radius * radius);
        assert!((found / disc - 1.0).abs() < 1e-3, "{distance} m: {found}, a disc {disc}");
    }
    // (a light with none is the point it was)
    assert!((lit(0.5, 0.0) / (radiance * core::f32::consts::PI * radius * radius * 4.0) - 1.0).abs() < 1e-3);
}

/// The light the World takes of a lamp near a wall is what falls on the wall, wherever the lamp stands on the grid and
/// however large the grid's voxels are: by each face's middle alone a lamp 0.4 m off was lost or many times itself, and
/// `medium` and `high` lit one room differently (fault K140).
#[test]
fn a_lamp_by_a_wall_lights_the_world_alike_wherever_it_stands_on_the_grid() {
    let mut kernel = module("VOXEL_LIGHT");
    // a lamp `height` metres over the floor; `cone`: a spot's outer angle, shining down
    let mut compare = |height: f32, range: f32, cone: Option<f32>, voxel: f32, at: [f32; 2], within: f32| {
        let mut row = [0u32; 36];
        for (word, value) in [(0, at[0]), (1, height), (2, at[1]), (3, range), (5, -1.0), (8, 1.0), (9, 1.0), (10, 1.0)] {
            row[word] = value.to_bits();
        }
        let (outer, inner) = cone.map_or((0.0, 0.0), |angle| (angle.cos(), (angle * 0.5).cos()));
        (row[7], row[11], row[12]) = (u32::from(cone.is_some()), outer.to_bits(), inner.to_bits());
        // what falls on the floor, in rings about the lamp's foot
        let ring = |n: usize| {
            let r = (n as f32 + 0.5) * range / 4000.0;
            let d = r.hypot(height);
            let window = (1.0 - (d / range).powi(4)).max(0.0);
            let t = ((height / d - outer) / (inner - outer)).clamp(0.0, 1.0);
            let shape = if cone.is_some() { t * t * (3.0 - 2.0 * t) } else { 1.0 };
            window * window * shape * height / d.powi(3) * core::f32::consts::TAU * r * range / 4000.0
        };
        let falls: f32 = (0..4000).map(ring).sum();
        let (reach, mut found) = ((range / voxel).ceil() as i32 + 1, 0.0);
        for face in 0..(2 * reach + 1).pow(2) {
            let middle = [face % (2 * reach + 1) - reach, face / (2 * reach + 1) - reach].map(|i| (i as f32 + 0.5) * voxel);
            let words: Vec<u32> = row.iter().copied().chain(bits(&[middle[0], 0.0, middle[1], 0.0, 1.0, 0.0, voxel])).collect();
            found += floats(&mut kernel, "giLightOnFace", &words)[0] * voxel * voxel;
        }
        let way = format!("{height} m over the floor, cone {cone:?}, {voxel} m voxels, at {at:?}");
        assert!((found / falls - 1.0).abs() < within, "{way}: {found} of {falls}");
    };
    for voxel in VOXELS {
        for at in [[0.0, 0.0], [0.5 * voxel, 0.5 * voxel], [0.3, 0.1]] {
            for height in [0.15, 0.4, 1.0] {
                compare(height, 1.5, None, voxel, at, 0.05);
            }
            compare(1.0, 3.0, Some(0.35), voxel, at, 0.05);
        }
    }
    // (the farthest clipmap's, whose faces are larger than the lamp's whole reach)
    compare(1.5, 6.0, None, VOXELS[0] * 8.0, [2.0, 1.0], 0.1);
}

/// One light, one surface, one value the whole way: what a voxel sends on of a lamp is the light the eye sees of a matte
/// surface there, as the lit fragment makes it of the same lamp; and what the probes about a surface hold of a World that
/// is as bright all round is that brightness, which the fragment multiplies by the albedo and by nothing else.
#[test]
fn a_surface_sends_on_the_light_it_is_seen_by() {
    use render_shader::geometry::GeometryVariant;
    let text = render_shader::colour::compose(GeometryVariant::new(GeometryVariant::NORMAL)).unwrap().into_text();
    let mut core = Evaluator::new(&text);
    let mut kernel = module("VOXEL_LIGHT");
    let (albedo, colour, height) = ([0.6f32, 0.3, 0.1], [7.0f32, 5.0, 2.0], 1.5f32);
    // a point light straight over the surface
    let mut lamp = [0u32; 36];
    lamp[1] = height.to_bits();
    lamp[8..11].copy_from_slice(&colour.map(f32::to_bits));
    let words: Vec<u32> = lamp.iter().copied().chain(bits(&[0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.25])).collect();
    let direct = floats(&mut kernel, "giLightAt", &words);
    let sent: Vec<u32> = bits(&albedo).chain(bits(&direct)).chain(bits(&[0.0; 3])).collect();
    let sent = floats(&mut kernel, "giFaceRadiance", &sent);
    // the same, matte, seen from straight above
    let arriving = colour.map(|c| c / (height * height));
    let seen: Vec<u32> = bits(&albedo).chain(bits(&[0.0, 1.0, 1.0, 1.0])).chain(bits(&arriving)).collect();
    let seen = floats(&mut core, "diffuse_lighting", &seen);
    let seen = floats(&mut core, "final_diffuse", &bits(&seen).chain(bits(&albedo)).collect::<Vec<_>>());
    for channel in 0..3 {
        assert!((sent[channel] / seen[channel] - 1.0).abs() < 1e-4, "{sent:?} is sent on, {seen:?} is seen");
    }
    // the light of the room is 1 all round (`room`), and so is what a probe of its middle is published as
    let held = floats(&mut room("PROBE_PUBLISH", false), "giVolumeSh", &[0, 3, 2, 4]);
    let gathered = irradiance(&mut room("GATHER_INTEGRATE", false), [0.3, 1.7, 1.0], [0.0, 1.0, 0.0]);
    assert!((held[0] - 1.0).abs() < 1e-5 && (gathered - 1.0).abs() < 1e-3, "{held:?}, {gathered}");
}

// ---------------------------------------------------------------------------------------------------------------------
// A glowing panel on the lighting voxels (fault K136)

/// A field's instance (`gi/layout.ts`' `INSTANCE`): a box of `size` metres round `middle`.
fn box_row(middle: [f32; 3], size: [f32; 3], emits: bool) -> [u32; 24] {
    let mut row = [0u32; 24];
    for a in 0..3 {
        row[a * 4 + a] = (1.0 / size[a]).to_bits();
        row[a * 4 + 3] = (-middle[a] / size[a]).to_bits();
        row[12 + a] = (middle[a] - size[a] * 0.5).to_bits();
        row[16 + a] = (middle[a] + size[a] * 0.5).to_bits();
    }
    // (its local distance times its least scale is a bound under the real one)
    row[15] = size.iter().copied().fold(f32::MAX, f32::min).to_bits();
    row[19] = size.iter().copied().fold(0.0, f32::max).to_bits();
    row[20] = BOX << 28;
    row[21] = 1f32.to_bits();
    row[22] = if emits { EMISSIVE } else { 0 };
    row
}

/// `INSTANCE_SOURCE.BOX` and `INSTANCE_FLAGS.EMISSIVE` (`distanceField/layout.ts`).
const BOX: u32 = 2;
const EMISSIVE: u32 = 16;
/// The lighting voxels' metres at `medium` and at `high`, and a field voxel's share of one.
const VOXELS: [f32; 2] = [102.4 / 96.0, 0.8];
const FIELD: f32 = 0.25;
/// A panel under a ceiling, in metres: the ceiling's lower face, and the panel's size.
const CEILING: f32 = 3.5;
const PANEL: [f32; 3] = [1.4, 0.1, 1.0];
/// The face of a voxel that looks down.
const DOWN: u32 = 3;

/// The kernel with a ceiling and the panel, at `at` and turned by `turn` about the vertical, as one brick's list.
fn under_a_ceiling(name: &str, at: [f32; 2], turn: f32) -> Evaluator {
    let mut module = module(name);
    let ceiling = box_row([0.0, CEILING + 0.1, 0.0], [20.0, 0.2, 20.0], false);
    let middle = [at[0], CEILING - 0.05, at[1]];
    let mut panel = box_row(middle, PANEL, true);
    let (sine, cosine) = turn.sin_cos();
    for (row, axis, size) in [(0, [cosine, 0.0, sine], PANEL[0]), (2, [-sine, 0.0, cosine], PANEL[2])] {
        for a in 0..3 {
            panel[row * 4 + a] = (axis[a] / size).to_bits();
        }
        panel[row * 4 + 3] = (-(axis[0] * middle[0] + axis[2] * middle[2]) / size).to_bits();
    }
    let half = [(cosine * PANEL[0]).abs() + (sine * PANEL[2]).abs(), (sine * PANEL[0]).abs() + (cosine * PANEL[2]).abs()];
    for (a, half) in [(0, half[0] / 2.0), (2, half[1] / 2.0)] {
        panel[12 + a] = (middle[a] - half).to_bits();
        panel[16 + a] = (middle[a] + half).to_bits();
    }
    module.bind("instances", [ceiling, panel].concat());
    module.bind("pairs", vec![0, 1]);
    module
}

/// The surface words of the faces that look down, of the voxels round the panel, in the layer its lower face is in.
fn faces_down(module: &mut Evaluator, voxel: f32, at: [f32; 2]) -> Vec<u32> {
    let layer = ((CEILING - PANEL[1]) / voxel).floor();
    let first = at.map(|at| ((at - 1.0) / voxel).floor() as i32);
    let last = at.map(|at| ((at + 1.0) / voxel).floor() as i32);
    let mut words = Vec::new();
    for z in first[1]..=last[1] {
        for x in first[0]..=last[0] {
            let entry = [(x as f32 + 0.5) * voxel, layer * voxel, (z as f32 + 0.5) * voxel];
            let arguments: Vec<u32> = [0, 2, 0].into_iter().chain(bits(&entry)).chain([DOWN]).chain(bits(&[voxel * FIELD, voxel])).chain([0]).collect();
            words.push(word(module.call("giFaceSurface", &arguments)[0]));
        }
    }
    words
}

/// A panel lights the World by its area, wherever it stands on the voxels' grid and however it is turned: by the ray
/// through a face's middle alone its 1.4 m² were 2.28 at `medium` in the ball room, and 1.1 to 4.6 as it moved.
#[test]
fn a_glowing_panel_lights_the_world_by_its_area() {
    let area = PANEL[0] * PANEL[2];
    for voxel in VOXELS {
        for (at, turn) in [([0.4, 3.2], 0.0), ([0.0, 0.0], 0.0), ([0.53, 0.27], 0.0), ([0.8, 0.13], 0.5), ([0.3, 0.6], 0.785)] {
            let mut module = under_a_ceiling("VOXEL_SURFACE", at, turn);
            let words = faces_down(&mut module, voxel, at);
            assert!(words.iter().all(|&word| word != NONE), "the ceiling is over every voxel");
            let lit: f32 = words.iter().filter(|&&word| word & 0xfffff == 1).map(|word| (word >> 26) as f32 / 63.0).sum();
            let found = lit * voxel * voxel;
            assert!((found / area - 1.0).abs() < 0.15, "{voxel} m, at {at:?} turned {turn}: {found} m² of {area}");
            // the ceiling's own faces are whole
            assert!(words.iter().all(|word| word & 0xfffff == 1 || word >> 26 == 63));
        }
    }
}

/// A face a black panel covers a part of sends on the light of the ceiling it hangs from for the rest, which the faces
/// beside it see; one it covers whole, and one with nothing else beside it, sends on the panel's own.
#[test]
fn a_black_panel_does_not_blacken_the_ceiling_it_hangs_from() {
    let mut module = module("VOXEL_LIGHT");
    let (size, full) = (4u32, 63u32 << 26);
    let mut params = vec![0u32; module.words_of("params").expect("the params")];
    // `GiVoxelClipmap` 0: its voxel, size and flags
    (params[3], params[7], params[10]) = (1f32.to_bits(), size, 1);
    module.bind("params", params);
    // `GiMaterial`: the ceiling's colour, and the panel's black
    let ceiling = [0.8f32, 0.6, 0.4];
    module.bind("materials", bits(&ceiling).chain([1f32.to_bits(), 0, 0, 0, 0]).chain([0; 8]).collect());
    let at = |x: u32, z: u32| (DOWN * size * size * size + x + size * (1 + size * z)) as usize;
    let mut ask = |beside: u32, share: u32| {
        let mut surface = vec![NONE; (size * size * size * 6) as usize];
        for (x, z) in [(0, 1), (2, 1), (1, 0), (1, 2)] {
            surface[at(x, z)] = beside;
        }
        let word = 1 | share << 26;
        module.bind("surfaceWords", surface);
        floats(&mut module, "giFaceAlbedo", &[0, 1, 1, 1, DOWN, word])
    };
    let near = |got: &[f32], share: f32| got.iter().zip(ceiling).all(|(got, of)| (got - of * (1.0 - share)).abs() < 1e-5);
    assert!(near(&ask(full, 21), 1.0 / 3.0), "{:?}", ask(full, 21));
    assert!(near(&ask(full, 0), 0.0));
    assert_eq!(ask(full, 63), [0.0; 3]);
    assert_eq!(ask(NONE, 21), [0.0; 3], "nothing beside it");
    assert_eq!(ask(1 | 21 << 26, 21), [0.0; 3], "only the panel beside it");
}

/// `INSTANCE_FLAGS.MOVING`, and `BRICK_COORD`'s marks.
const MOVING: u32 = 1;
const STASH_STILL: u32 = 1 << 26;
const FROM_STASH: u32 = 1 << 27;
const RESTORE: u32 = 1 << 28;

/// The lighting voxels follow a thing that moves: while it is in a brick its faces are there, where it now is and as much
/// of them as it covers, and once it has gone the brick's are those of the still things again (fault K137: they kept what
/// it was where it set out, and never saw it after).
#[test]
fn the_voxels_see_a_thing_that_moves_and_forget_it_when_it_has_gone() {
    // one clipmap of 16³ voxels of 1 m, in bricks of 2³; its brick (1, 1, 1), and a floor at 2.5 m
    let (size, side, slot) = (16u32, 2u32, 1u32);
    let mut module = module("VOXEL_SURFACE");
    let mut params = vec![0u32; module.words_of("params").expect("the params")];
    for map in 0..4 {
        (params[map * 12 + 3], params[map * 12 + 7]) = (1f32.to_bits(), if map == 0 { size } else { 0 });
    }
    (params[124], params[125]) = (1, side);
    module.bind("params", params);
    let (faces, kept) = ((size.pow(3) * 6) as usize, (side.pow(3) * 6) as usize);
    module.bind("surfaceWords", vec![NONE; faces + 2 * kept]);
    let floor = box_row([3.0, 2.25, 3.0], [8.0, 0.5, 8.0], false);
    let mut run = |mark: u32, lamp: Option<[f32; 3]>, pairs: &[u32]| {
        let mut row = box_row(lamp.unwrap_or([90.0; 3]), [0.5; 3], true);
        row[22] |= MOVING;
        module.bind("instances", [floor, row].concat());
        module.bind("pairs", [pairs, &[0]].concat());
        // `FieldBrick`: where it is and how it is made, its list, and its slot
        module.bind("bricks", vec![1 | 1 << 8 | 1 << 16 | mark, 0, pairs.len() as u32, slot]);
        for thread in 0..64 {
            module.call("voxelSurface", &[0, 0, 0, thread]);
        }
        let words: Vec<u32> = module.held("surfaceWords").into_iter().map(word).collect();
        move |[x, y, z]: [u32; 3], face: u32| words[(face * size.pow(3) + x + size * (y + size * z)) as usize]
    };
    let (up, west) = (2, 1);
    let row = |word: u32| word & 0xfffff;
    let still = run(0, None, &[0]);
    assert_eq!(row(still([2, 2, 2], up)), 0, "the floor from above");
    assert_eq!(still([2, 3, 2], up), NONE, "and nothing in the air");

    // it sets out, in the air over the floor
    let first = run(STASH_STILL, Some([2.5, 3.4, 2.5]), &[0, 1]);
    assert_eq!(row(first([2, 3, 2], up)), 1, "the lamp");
    assert_eq!(first([2, 2, 2], up), still([2, 2, 2], up), "the floor under it");
    // over the next voxel, down on the floor: a quarter of that face is its
    let second = run(FROM_STASH, Some([3.5, 2.75, 2.5]), &[1]);
    assert_eq!(second([2, 3, 2], up), NONE, "it has left");
    assert_eq!(row(second([3, 2, 2], up)), 1);
    let share = (second([3, 2, 2], up) >> 26) as f32 / 63.0;
    assert!((share - 0.25).abs() < 0.04, "{share} of the floor's face is the lamp");
    assert_eq!(row(second([3, 2, 2], west)), 1, "and of its side");
    // and it has gone
    let last = run(RESTORE, None, &[]);
    for face in 0..6 {
        for at in 0..8 {
            let voxel = [2 + at % 2, 2 + at / 2 % 2, 2 + at / 4];
            assert_eq!(last(voxel, face), still(voxel, face), "{voxel:?}, face {face}");
        }
    }
}
