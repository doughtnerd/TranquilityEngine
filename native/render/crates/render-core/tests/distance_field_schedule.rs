//! What the distance field's schedule promises beyond the TypeScript's vectors (CM4, task D8c1): the voxels a ray may
//! trust hold their own place, whatever happened to the render origin, the camera or the textures; every brick ends up
//! with exactly the instances near it; a queue as long as a clipmap loses nothing; and what a frame looks at does not
//! grow with instances that are nowhere near its work.

use render_core::kernels::field::layout::brick_coord::{
    AXIS_BITS, AXIS_MASK, CLIPMAP_MASK, CLIPMAP_SHIFT, FROM_STASH, RESTORE, STASH_STILL,
};
use render_core::kernels::field::layout::instance_source::{BOX, KIND_SHIFT};
use render_core::passes::distance_field::instances::{Instances, Matrix, Shape};
use render_core::passes::distance_field::schedule::{Budget, Schedule, Stats};

const LOW: Budget = Budget {
    size: 128,
    bricks: 8192,
    stash: 8192,
};

struct Sequence(f64);
impl Sequence {
    fn next(&mut self) -> f64 {
        self.0 = (self.0 * 16807.0) % 2147483647.0;
        self.0 / 2147483647.0
    }
    fn within(&mut self, lo: f64, hi: f64) -> f64 {
        lo + (hi - lo) * self.next()
    }
    fn below(&mut self, n: usize) -> usize {
        ((self.next() * n as f64) as usize).min(n - 1)
    }
}

fn at(p: [f64; 3], size: f32) -> Matrix {
    let [x, y, z] = p.map(|v| v as f32);
    [size, 0.0, 0.0, 0.0, size, 0.0, 0.0, 0.0, size, x, y, z]
}

fn cube() -> Shape {
    Shape {
        source: BOX << KIND_SHIFT,
        bounds: [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5],
        coverage: 1.0,
        ..Shape::default()
    }
}

/// What the textures and the stash hold, as the kernel would leave them: for each texel brick, the place in the world
/// (whole bricks from where the world began) its content was made for, and the instances in it.
#[derive(Clone, Default, PartialEq, Debug)]
struct Content {
    place: Option<[i64; 3]>,
    still: Vec<u32>,
    moving: Vec<u32>,
}

struct Textures {
    side: i64,
    bricks: Vec<Vec<Content>>,
    stash: Vec<Content>,
    /// The render origin, metres.
    origin: [f64; 3],
}

impl Textures {
    fn new(budget: Budget) -> Self {
        let side = i64::from(budget.size / 8);
        Textures {
            side,
            bricks: vec![vec![Content::default(); (side * side * side) as usize]; 4],
            stash: vec![Content::default(); budget.stash as usize],
            origin: [0.0; 3],
        }
    }

    /// The place in the world of clipmap `k`'s brick `b` of render space.
    fn place(&self, schedule: &Schedule, k: usize, b: [i64; 3]) -> [i64; 3] {
        let brick = schedule.voxels()[k] * 8.0;
        std::array::from_fn(|a| b[a] + (self.origin[a] / brick).round() as i64)
    }

    fn run(&mut self, schedule: &Schedule, instances: &Instances) {
        for (n, brick) in schedule.bricks().iter().enumerate() {
            let [coord, first, count, slot] = *brick;
            let k = (coord >> CLIPMAP_SHIFT & CLIPMAP_MASK) as usize;
            let (start, len) = schedule.range(k);
            assert!((start..start + len).contains(&(n as u32)), "grouped");
            let texel: [i64; 3] =
                std::array::from_fn(|a| i64::from(coord >> (a as u32 * AXIS_BITS) & AXIS_MASK));
            let origin = schedule.clipmaps()[k].origin.map(|o| i64::from(o / 8));
            let own = std::array::from_fn(|a| {
                origin[a] + (texel[a] - origin[a]).rem_euclid(self.side)
            });
            let place = Some(self.place(schedule, k, own));
            let index = texel[0] + (texel[1] + texel[2] * self.side) * self.side;
            let rows = &schedule.pairs()[first as usize..(first + count) as usize];
            assert!(rows.windows(2).all(|w| w[0] < w[1]), "each row once, in order");
            let (moving, still): (Vec<u32>, Vec<u32>) =
                rows.iter().partition(|&&row| instances.is_moving(row as usize));
            let out = &mut self.bricks[k][index as usize];
            if coord & RESTORE != 0 {
                *out = self.stash[slot as usize].clone();
                assert_eq!(out.place, place, "a stash of another place came back");
                continue;
            }
            if coord & FROM_STASH != 0 {
                assert!(still.is_empty());
                *out = self.stash[slot as usize].clone();
                assert_eq!(out.place, place, "movers over a stash of another place");
                out.moving = moving;
                continue;
            }
            *out = Content {
                place,
                still,
                moving,
            };
            if coord & STASH_STILL != 0 {
                self.stash[slot as usize] = Content {
                    moving: Vec::new(),
                    ..out.clone()
                };
            }
        }
    }

    /// Every voxel of a valid box was made for its own place. How many bricks that is.
    fn check(&self, schedule: &Schedule, when: &str) -> usize {
        let mut seen = 0;
        for (k, clipmap) in schedule.clipmaps().iter().enumerate() {
            for z in clipmap.valid_min[2] / 8..clipmap.valid_max[2] / 8 {
                for y in clipmap.valid_min[1] / 8..clipmap.valid_max[1] / 8 {
                    for x in clipmap.valid_min[0] / 8..clipmap.valid_max[0] / 8 {
                        let own = [x, y, z].map(i64::from);
                        let [tx, ty, tz] = own.map(|v| v.rem_euclid(self.side));
                        let index = tx + (ty + tz * self.side) * self.side;
                        let content = &self.bricks[k][index as usize];
                        let place = self.place(schedule, k, own);
                        assert_eq!(content.place, Some(place), "{when}: clipmap {k}, {own:?}");
                        seen += 1;
                    }
                }
            }
        }
        seen
    }

    /// Every brick holds exactly the instances within a brick of it (clipmaps 2 and 3: not those under a voxel).
    fn check_all(&self, schedule: &Schedule, instances: &Instances, when: &str) {
        for k in 0..4 {
            let voxel = schedule.voxels()[k];
            let mut want: Vec<(Vec<u32>, Vec<u32>)> = vec![Default::default(); self.bricks[k].len()];
            let origin = schedule.clipmaps()[k].origin.map(|o| i64::from(o / 8));
            for row in 0..instances.used() {
                let b = instances.bounds(row).map(f64::from);
                let extent = (0..3).map(|a| b[a + 3] - b[a]).fold(0.0, f64::max);
                if !instances.is_live(row) || k >= 2 && extent < voxel {
                    continue;
                }
                let lo: [i64; 3] = std::array::from_fn(|a| {
                    (((b[a] / voxel - 8.0) / 8.0).floor() as i64).max(origin[a])
                });
                let hi: [i64; 3] = std::array::from_fn(|a| {
                    (((b[a + 3] / voxel + 8.0) / 8.0).floor() as i64).min(origin[a] + self.side - 1)
                });
                for z in lo[2]..=hi[2] {
                    for y in lo[1]..=hi[1] {
                        for x in lo[0]..=hi[0] {
                            let [tx, ty, tz] = [x, y, z].map(|v| v.rem_euclid(self.side));
                            let of = &mut want[(tx + (ty + tz * self.side) * self.side) as usize];
                            match instances.is_moving(row) {
                                true => of.1.push(row as u32),
                                false => of.0.push(row as u32),
                            }
                        }
                    }
                }
            }
            for (index, (still, moving)) in want.iter().enumerate() {
                let content = &self.bricks[k][index];
                assert_eq!(&content.still, still, "{when}: clipmap {k}, brick {index}, still");
                assert_eq!(&content.moving, moving, "{when}: clipmap {k}, brick {index}, moving");
            }
        }
    }
}

/// A walk with instances that move, come and go, through shifts of the render origin, cuts and lost textures.
fn walk(budget: Budget, seed: f64) {
    let mut r = Sequence(seed);
    let mut instances = Instances::default();
    let mut schedule = Schedule::default();
    schedule.start(budget);
    let mut textures = Textures::new(budget);
    let mut places: Vec<[f64; 3]> = Vec::new();
    for row in 0..60 {
        let p = [r.within(-60.0, 60.0), r.within(0.0, 5.0), r.within(-60.0, 60.0)];
        places.push(p);
        instances.add(row, at(p, r.within(0.3, 6.0) as f32), &cube());
    }
    let mut eye = [3.0, 2.0, 1.0];
    let (mut settled, mut checked) = (0, 0);
    for frame in 0..260 {
        let when = format!("seed {seed}, frame {frame}");
        let rest = frame % 90 > 50;
        if !rest {
            for (row, p) in places.iter_mut().enumerate().take(4) {
                p[0] += r.within(-0.4, 0.5);
                p[2] += r.within(-0.4, 0.4);
                instances.place(row, at(*p, 1.5), false);
            }
            for a in 0..3 {
                eye[a] += r.within(-0.8, 0.9);
            }
            if frame % 9 == 4 {
                let row = 4 + r.below(56);
                instances.remove(row);
                let p = [r.within(-40.0, 40.0) + eye[0], 1.0, r.within(-40.0, 40.0) + eye[2]];
                places[row] = p;
                instances.add(row, at(p, 2.0), &cube());
            }
        }
        // One whole period of clipmap 3 (nothing to merge), a part of one, and both ways at once.
        let shift = match frame {
            23 | 141 => Some([4096.0, 0.0, 0.0]),
            31 | 117 => Some([1024.0, 0.0, -1024.0]),
            47 | 200 => Some([-3072.0, 2048.0, 5120.0]),
            _ => None,
        };
        if let Some(by) = shift {
            instances.rebase(by);
            schedule.rebase(by);
            for a in 0..3 {
                eye[a] -= by[a];
                textures.origin[a] += by[a];
                places.iter_mut().for_each(|p| p[a] -= by[a]);
            }
        }
        if frame == 95 {
            // A device that was lost: the textures hold nothing.
            textures.bricks.iter_mut().flatten().for_each(|b| *b = Content::default());
            textures.stash.fill(Content::default());
            schedule.forget();
        }
        let cut = frame == 66 || frame == 201;
        schedule.plan(eye, cut, &mut instances);
        textures.run(&schedule, &instances);
        checked += textures.check(&schedule, &when);
        if schedule.stats().pending == 0 {
            textures.check_all(&schedule, &instances, &when);
            settled += 1;
        }
        instances.end_frame();
        instances.rows_taken();
    }
    assert!(settled > 40 && checked > 100_000, "{settled} {checked}");
}

#[test]
fn what_a_ray_may_trust_holds_its_own_place() {
    walk(LOW, 5.0);
    // Work left over most frames, and too few slots for the movers.
    let short = Budget {
        bricks: 900,
        stash: 40,
        ..LOW
    };
    walk(short, 9.0);
}

/// A clipmap waiting whole while a mover's bricks are merged and wait again: the TypeScript's ring runs over there and
/// loses a brick, so the clipmap is never valid whole again.
#[test]
fn a_full_queue_loses_no_brick() {
    let budget = Budget {
        bricks: 300,
        stash: 0,
        ..LOW
    };
    let mut instances = Instances::default();
    let mut schedule = Schedule::default();
    schedule.start(budget);
    let mut textures = Textures::new(budget);
    instances.add(0, at([0.0; 3], 2.0), &cube());
    for frame in 0..80 {
        if frame < 12 {
            instances.place(0, at([f64::from(frame) * 6.0 - 30.0, 0.0, 0.0], 2.0), false);
        }
        schedule.plan([0.0; 3], false, &mut instances);
        textures.run(&schedule, &instances);
        textures.check(&schedule, "waiting");
        instances.end_frame();
    }
    assert_eq!(schedule.stats().pending, 0);
    textures.check_all(&schedule, &instances, "at the end");
    for clipmap in schedule.clipmaps() {
        assert_eq!(clipmap.valid_max[0] - clipmap.valid_min[0], 128, "valid whole");
    }
}

/// A flat world of `count` instances in a square of the density of a town: one each 6 m.
fn town(count: usize) -> Instances {
    let mut r = Sequence(77.0);
    let side = (count as f64).sqrt() * 6.0;
    let mut instances = Instances::default();
    instances.reserve(count);
    for row in 0..count {
        let p = [r.within(-side, side) / 2.0, r.within(0.0, 3.0), r.within(-side, side) / 2.0];
        instances.add(row, at(p, r.within(0.4, 4.0) as f32), &cube());
    }
    instances
}

/// What the lists of a frame cost: settled, a mover, a step of the camera, a cut.
fn counts(count: usize) -> [Stats; 4] {
    let mut instances = town(count);
    let mut schedule = Schedule::default();
    schedule.start(Budget {
        size: 256,
        bricks: 65536,
        stash: 16384,
    });
    let mut frame = |eye: [f64; 3], cut: bool, moved: Option<f64>| {
        if let Some(x) = moved {
            instances.place(7, at([x, 1.0, 2.0], 1.8), false);
        }
        schedule.plan(eye, cut, &mut instances);
        instances.end_frame();
        schedule.stats()
    };
    while frame([0.0; 3], false, None).pending > 0 {}
    let still = frame([0.0; 3], false, None);
    for n in 0..3 {
        frame([0.0; 3], false, Some(f64::from(n) * 0.01));
    }
    let moving = frame([0.0; 3], false, Some(0.04));
    // Longer than a mover takes to be still again.
    for _ in 0..40 {
        frame([0.0; 3], false, None);
    }
    // A brick of clipmap 0 is 1.6 m.
    let step = frame([1.7, 0.0, 0.0], false, None);
    let cut = frame([1.7, 0.0, 0.0], true, None);
    [still, moving, step, cut]
}

#[test]
fn the_lists_cost_what_is_near_the_work() {
    for count in [1_000, 20_000] {
        let [still, moving, step, cut] = counts(count);
        for (name, s) in [("still", still), ("a mover", moving), ("a step", step), ("a cut", cut)] {
            println!(
                "{count} instances, {name}: {} looked at ({} are instances times clipmaps); {} merged, {} over the stash, {} pairs",
                s.tests,
                4 * count,
                s.merged,
                s.over_stash,
                s.pairs
            );
        }
        assert_eq!(still, Stats { tests: 0, ..still }, "nothing to do, nothing looked at");
        assert_eq!(still.pairs + still.merged + still.over_stash, 0);
        // Over a stash the still instances are never looked at, however many there are.
        assert!(moving.over_stash > 0 && moving.merged == 0 && moving.tests < 1_000, "{moving:?}");
        assert!(step.merged > 0 && step.pairs > 0);
        assert!(step.tests < 6_000, "{step:?}");
    }
}
