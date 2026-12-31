//! The distance field's schedule, instance table and atlas equal the TypeScript's (CM4, task D8c1).
//! `native/render/testdata/distance_field/*.vectors.txt` hold what the real classes do over seeded worlds (written by
//! the `*.vectors.ts` beside them, whose headers give the formats); the core's are driven the same way.

use render_core::passes::distance_field::atlas::{Atlas, FieldBox};
use render_core::passes::distance_field::instances::{Instances, Shape};
use render_core::passes::distance_field::schedule::{Budget, Schedule};

fn read(name: &str) -> String {
    let path = format!(
        "{}/../../testdata/distance_field/{name}",
        env!("CARGO_MANIFEST_DIR")
    );
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"))
}

/// A record's fields, taken in order.
struct Fields<'a>(std::str::SplitWhitespace<'a>, usize);

impl<'a> Fields<'a> {
    fn word(&mut self) -> &'a str {
        let line = self.1;
        self.0.next().unwrap_or_else(|| panic!("line {line} is short"))
    }
    fn int(&mut self) -> i64 {
        self.word().parse().expect("a whole number")
    }
    fn u32(&mut self) -> u32 {
        self.int() as u32
    }
    fn f32(&mut self) -> f32 {
        f32::from_bits(self.hex())
    }
    fn hex(&mut self) -> u32 {
        u32::from_str_radix(self.word(), 16).expect("bits")
    }
    fn f32s<const N: usize>(&mut self) -> [f32; N] {
        std::array::from_fn(|_| self.f32())
    }
    fn ints<const N: usize>(&mut self) -> [i32; N] {
        std::array::from_fn(|_| self.int() as i32)
    }
}

fn sum<'a>(words: impl IntoIterator<Item = &'a u32>) -> u32 {
    words
        .into_iter()
        .fold(0x811c_9dc5, |h, w| (h ^ w).wrapping_mul(0x0100_0193))
}

fn shape(f: &mut Fields<'_>) -> Shape {
    Shape {
        source: f.u32(),
        coverage: f.f32(),
        flags: f.u32(),
        material: f.u32(),
        bounds: f.f32s(),
    }
}

#[test]
fn the_schedule_does_what_the_typescript_s_does() {
    let text = read("schedule.vectors.txt");
    let mut instances = Instances::default();
    let mut schedule = Schedule::default();
    let (mut case, mut frame, mut frames) = ("", 0, 0);
    for (n, line) in text.lines().enumerate() {
        let mut f = Fields(line.split_whitespace(), n + 1);
        let what = f.word();
        let at = || format!("line {}: {what} of {case}, frame {frame}", n + 1);
        match what {
            "case" => {
                case = f.word();
                frame = 0;
                instances = Instances::default();
                schedule.start(Budget {
                    size: f.u32(),
                    bricks: f.u32(),
                    stash: f.u32(),
                });
            }
            "add" => {
                let row = f.int() as usize;
                let shape = shape(&mut f);
                instances.add(row, f.f32s(), &shape);
            }
            "shape" => {
                let row = f.int() as usize;
                instances.reshape(row, &shape(&mut f));
            }
            "place" => {
                let (row, jump) = (f.int() as usize, f.int() == 1);
                instances.place(row, f.f32s(), jump);
            }
            "remove" => instances.remove(f.int() as usize),
            "soil" => schedule.soil(f.f32s()),
            "rebase" => {
                let by = f.ints::<3>().map(f64::from);
                instances.rebase(by);
                schedule.rebase(by);
            }
            "frame" => {
                (frame, frames) = (frame + 1, frames + 1);
                let cut = f.int() == 1;
                schedule.plan(f.f32s::<3>().map(f64::from), cut, &mut instances);
            }
            "did" => {
                let s = schedule.stats();
                let did = [
                    s.merged,
                    s.stashed,
                    s.restored,
                    s.over_stash,
                    s.without_stash,
                    s.pending,
                    s.stash_in_use,
                    s.pairs,
                ];
                assert_eq!(did, std::array::from_fn(|_| f.u32()), "{}", at());
            }
            "clip" => {
                let k = f.int() as usize;
                let clipmap = schedule.clipmaps()[k];
                assert_eq!(clipmap.origin, f.ints(), "{} origin", at());
                assert_eq!(clipmap.valid_min, f.ints(), "{} valid from", at());
                assert_eq!(clipmap.valid_max, f.ints(), "{} valid to", at());
                assert_eq!(schedule.range(k).1, f.u32(), "{} bricks", at());
            }
            "sums" => {
                let bricks = sum(schedule.bricks().iter().flatten());
                assert_eq!(bricks, f.hex(), "{}: the bricks", at());
                assert_eq!(sum(schedule.pairs()), f.hex(), "{}: the lists", at());
                let rows = &instances.rows()[..instances.used()];
                assert_eq!(sum(rows.iter().flatten()), f.hex(), "{}: the rows", at());
                instances.end_frame();
            }
            other => panic!("line {}: {other}", n + 1),
        }
    }
    assert_eq!(frames, 336);
}

#[test]
fn the_atlas_decides_as_the_typescript_s_does() {
    let text = read("atlas.vectors.txt");
    let mut atlas = Atlas::default();
    let mut uploads = Vec::new();
    let (mut case, mut meshes, mut updates) = ("", Vec::new(), 0);
    for (n, line) in text.lines().enumerate() {
        let mut f = Fields(line.split_whitespace(), n + 1);
        match f.word() {
            "case" => {
                case = f.word();
                atlas = Atlas::default();
                atlas.start(f.u32() as usize, f.int() as u64);
                meshes.clear();
            }
            "field" => {
                let mesh = f.int() as usize;
                let field = FieldBox {
                    min: f.f32s(),
                    voxel: f.f32(),
                    dims: std::array::from_fn(|_| f.u32()),
                };
                atlas.set(mesh, Some(field));
                meshes.push(mesh);
            }
            "none" => {
                let mesh = f.int() as usize;
                atlas.set(mesh, None);
                assert_eq!(atlas.entry(mesh), [0; 16]);
                meshes.retain(|&m| m != mesh);
            }
            "want" => atlas.want(f.int() as usize, f.u32(), f.f32()),
            "update" => {
                updates += 1;
                atlas.update(true);
                atlas.take(u64::MAX, u32::MAX, &mut uploads);
            }
            "counts" => {
                let c = atlas.counts();
                let counts = [c.bytes, c.at_mip.into(), c.dropped.into(), c.repacks.into()];
                let want = std::array::from_fn(|_| f.int() as u64);
                assert_eq!(counts, want, "line {} of {case}", n + 1);
                assert_eq!(c.waiting, 0);
            }
            "sums" => {
                meshes.sort_unstable();
                let entries: Vec<_> = meshes.iter().flat_map(|&m| atlas.entry(m)).collect();
                assert_eq!(sum(&entries), f.hex(), "line {} of {case}: the rows", n + 1);
                let mut listed: Vec<_> =
                    uploads.iter().map(|u| u.mesh * 2 + u32::from(u.level)).collect();
                listed.sort_unstable();
                assert_eq!(sum(&listed), f.hex(), "line {} of {case}: the uploads", n + 1);
            }
            other => panic!("line {}: {other}", n + 1),
        }
    }
    assert_eq!(updates, 160);
}
