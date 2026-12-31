//! Global illumination's reading of its probes (`render-core/src/kernels/gi.wgsl`, written from
//! `src/engine/render/gi/`), run with naga's constant evaluator (`kernel_eval/mod.rs`): the world probes a surface is lit
//! by in a closed room with thin walls, the light a pixel gathers beside a nearer edge, and the history it keeps there
//! (fault K105: dark ragged patches on a far wall, where a near edge stood in front of it).
//!
//! Not run: the entry points, which store in textures and have barriers.

mod kernel_eval;

use kernel_eval::{word, Evaluator, Read};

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
    Evaluator::new(&text)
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
                let slot = [0, 1, 2].map(|a| world[a].rem_euclid(GRID[a]));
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
        params[48 + a] = (FIRST[a] as f32 * SPACING).to_bits();
        params[52 + a] = FIRST[a] as u32;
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

// ---------------------------------------------------------------------------------------------------------------------
// The gather beside an edge

/// A view of 64 × 64 pixels with room for eight adaptive probes, looking along +z from the origin.
const SIZE: u32 = 64;
const CELLS: u32 = SIZE / 16;
const ADAPTIVE: u32 = 8;
const PROBES: u32 = CELLS * CELLS + ADAPTIVE;
const NONE: u32 = 0xffff_ffff;

/// A screen probe: its pixel, its depth and the irradiance its map holds in every direction.
struct Probe {
    pixel: [u32; 2],
    depth: f32,
    light: f32,
}

/// The view's words (`viewLayout.ts`' `GI_VIEW`).
fn view(module: &mut Evaluator, flags: u32) {
    let mut words = vec![0u32; module.words_of("view").expect("the view")];
    for matrix in [0, 16, 32, 48] {
        for a in 0..4 {
            words[matrix + a * 5] = 1f32.to_bits();
        }
    }
    words[64] = (SIZE as f32).to_bits();
    words[65] = (SIZE as f32).to_bits();
    for (at, value) in [(68, 1.0f32), (69, 1.0), (70, 0.1), (71, 1000.0), (83, 0.4), (89, 16.0)] {
        words[at] = value.to_bits();
    }
    words[76] = CELLS;
    words[77] = CELLS;
    words[78] = ADAPTIVE;
    words[79] = flags;
    module.bind("view", words);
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
    let mut maps = vec![0u32; (irradiance + PROBES * 100 + 2 * PROBES * 10) as usize];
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
    (f32::from_bits(out[0]), out[6] == 1)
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
            other => panic!("texture {other}"),
        }
    });
    let mut at = |x: f32, depth: f32| {
        let out: Vec<u32> = module.call("giHistoryAt", &[x.to_bits(), 20.5f32.to_bits(), depth.to_bits()]).into_iter().map(word).collect();
        (f32::from_bits(out[0]), f32::from_bits(out[6]), out[7] == 1)
    };
    // a wall pixel that moved: its place last frame is a third of a pixel into the block's last column
    assert_eq!(at(10.2, WALL_AT), (1.0, 12.0, true));
    // the block's, from the other side of the edge
    let (light, frames, stands) = at(9.8, NEAR);
    assert!(stands && (light - 0.1).abs() < 1e-6 && (frames - 3.0).abs() < 1e-6, "{light} {frames}");
    // the wall's place was all the block's: it was hidden
    assert!(!at(8.5, WALL_AT).2);
    // in the open, plain bilinear
    assert_eq!(at(30.25, WALL_AT), (1.0, 12.0, true));
}
