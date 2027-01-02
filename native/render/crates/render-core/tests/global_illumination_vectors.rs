//! Global illumination's schedule equals the TypeScript's (CM4, task D8c3).
//! `native/render/testdata/global_illumination/schedule.vectors.txt` holds what the real module tells its kernels over
//! seeded walks (written by the `.vectors.ts` beside it, whose header gives the format); the core's is driven the same way.

use render_core::kernels::gi::layout::{gi_params, gi_view, GI_DISPATCH_X};
use render_core::passes::global_illumination::rules::{Gather, Reflections};
use render_core::passes::global_illumination::turn::{Step, Turn, WORDS};
use render_core::passes::global_illumination::world::{Frame, Sizes, Sky, Sun, World};

struct Fields<'a>(std::str::SplitWhitespace<'a>, usize);

impl<'a> Fields<'a> {
    fn word(&mut self) -> &'a str {
        let line = self.1;
        self.0.next().unwrap_or_else(|| panic!("line {line} is short"))
    }
    fn u32(&mut self) -> u32 {
        self.word().parse().expect("a whole number")
    }
    fn hex(word: &str) -> u32 {
        u32::from_str_radix(word, 16).expect("bits")
    }
    fn f32s<const N: usize>(&mut self) -> [f32; N] {
        std::array::from_fn(|_| f32::from_bits(Self::hex(self.word())))
    }
    fn f64s(&mut self) -> [f64; 3] {
        std::array::from_fn(|_| self.word().parse().expect("a number"))
    }
    fn list(&mut self) -> Option<Vec<&'a str>> {
        Some(self.word()).filter(|word| *word != "none").map(|word| word.split(',').collect())
    }
}

fn sum(words: &[u32]) -> String {
    format!("{:x}", words.iter().fold(0x811c_9dc5u32, |h, w| (h ^ w).wrapping_mul(0x0100_0193)))
}

const STEPS: [(Step, &str); 12] = [
    (Step::Place, "screenProbePlace"),
    (Step::Adaptive, "screenProbeAdaptive"),
    (Step::Trace, "screenProbeTrace"),
    (Step::FilterFirst, "screenProbeFilterFirst"),
    (Step::FilterAgain, "screenProbeFilterAgain"),
    (Step::Filter, "screenProbeFilter"),
    (Step::Integrate, "gatherIntegrate"),
    (Step::Reflect, "reflectionTrace"),
    (Step::Resolve, "reflectionResolve"),
    (Step::History, "gatherHistory"),
    (Step::Bilateral, "diffuseBilateral"),
    (Step::ReflectionBilateral, "reflectionBilateral"),
];

#[test]
fn the_schedule_tells_the_kernels_what_the_typescript_s_does() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../testdata/global_illumination/schedule.vectors.txt");
    let text = std::fs::read_to_string(path).expect("the vectors");
    let (mut case, mut number, mut frames) = ("", 0, 0);
    let (mut world, mut gather, mut turn, mut size) = (World::default(), None, Turn::default(), [0; 2]);
    let (mut groups, mut planes, mut steps) = (Default::default(), 0, Vec::new());
    let mut coloured = false;
    for (n, line) in text.lines().enumerate() {
        let mut f = Fields(line.split_whitespace(), n + 1);
        let what = f.word();
        let at = format!("line {}: {what} of {case}, frame {number}", n + 1);
        match what {
            "case" => {
                case = f.word();
                number = 0;
                turn = Turn::default();
                let [field_size, voxels_per_brick, voxel_lights, x, y, z, probes_per_frame] = std::array::from_fn(|_| f.u32());
                let sizes = Sizes { field_size, voxels_per_brick, voxel_lights, probe_grid: [x, y, z], probes_per_frame };
                assert!(world.start(sizes));
                let float = |word: &str| f32::from_bits(Fields::hex(word));
                let asked = f.list();
                let rays = f.list();
                gather = asked.map(|asked| Gather {
                    adaptive: asked[0] == "1",
                    probe_rays: asked[1].parse().unwrap(),
                    screen_steps: asked[2].parse().unwrap(),
                    trace_distance: float(asked[3]),
                    reflections: rays.map(|rays| Reflections {
                        full: rays[0] == "1",
                        roughness_most: float(rays[1]),
                        distance: float(rays[2]),
                    }),
                });
            }
            "rebase" => world.rebase(f.f64s()),
            "frame" => {
                (number, frames) = (number + 1, frames + 1);
                let (cut, bricks, lights, lights_changed) = (f.u32() == 1, f.u32(), f.u32(), f.u32() == 1);
                let eye = f.f64s();
                let [x, y, z, r, g, b, cone_tan] = f.f32s();
                let cookie = f.word();
                let mut sun = Sun { direction: [x, y, z], irradiance: [r, g, b], cone_tan, ..Sun::default() };
                if cookie != "none" {
                    let first = f32::from_bits(Fields::hex(cookie));
                    sun.cookie = std::array::from_fn(|i| (f64::from(first) + i as f64) as f32);
                }
                let [intensity, mip] = f.f32s();
                let readers = f.word();
                let views: Vec<[[f32; 4]; 4]> = (0..readers.parse().unwrap_or(0))
                    .map(|view| std::array::from_fn(|k| std::array::from_fn(|a| (view * 16 + k * 4 + a) as f32)))
                    .collect();
                planes = if views.len() <= 8 { views.len() * 16 } else { 0 };
                let corners: Option<[[i32; 3]; 4]> = match f.word() {
                    "none" => None,
                    first => {
                        let mut all = std::iter::once(first).chain(f.0.by_ref()).map(|word| word.parse().unwrap());
                        Some(std::array::from_fn(|_| std::array::from_fn(|_| all.next().unwrap())))
                    }
                };
                groups = world.plan(&Frame {
                    eye,
                    cut,
                    number,
                    field: corners.as_ref(),
                    bricks,
                    lights,
                    lights_changed,
                    sun,
                    sky: Sky { intensity, mip, turn: [1.0, 0.0] },
                    readers: (readers != "none").then_some(&views[..]),
                });
            }
            "ran" => {
                let fold = |count: u32| match count.div_ceil(GI_DISPATCH_X) {
                    0 | 1 => i64::from(count),
                    rows => -i64::from(rows),
                };
                let ran = [groups.light_grid, groups.voxel_surface, groups.voxel_light, groups.probe_trace, groups.probe_publish];
                let wanted: [i64; 5] = std::array::from_fn(|_| f.word().parse().unwrap());
                assert_eq!(ran.map(fold), wanted, "{at}");
            }
            "sums" => {
                let params = world.params();
                let parts = [&params[..48], &params[48..96], &params[96..gi_params::READER_PLANES as usize + planes]];
                for (part, name) in parts.into_iter().zip(["voxels", "probes", "rest"]) {
                    assert_eq!(sum(part), f.word(), "{at}: the {name}");
                }
                assert_eq!(world.schedule().len() as u32, f.u32(), "{at}");
                assert_eq!(sum(world.schedule()), f.word(), "{at}: the schedule");
            }
            "view" => {
                turn = turn.next(f.u32() == 1);
                coloured = f.u32() == 1;
                size = [f.u32(), f.u32()];
                steps = STEPS
                    .iter()
                    .map(|&(step, name)| (name, turn.groups(step, size, gather.as_ref().expect("it gathers"))))
                    .filter(|(_, groups)| *groups != [0; 2])
                    .collect();
                steps.reverse();
            }
            "step" => assert_eq!(steps.pop(), Some((f.word(), [f.u32(), f.u32()])), "{at}"),
            "told" => {
                assert_eq!(steps, [], "{at}: and no kernel more");
                let mut words = [0; WORDS];
                turn.write(size, gather.as_ref().expect("it gathers"), coloured, number, &mut words);
                let told = &words[gi_view::FRAME as usize..=gi_view::COLOR_MIPS as usize];
                let wanted: Vec<u32> = f.0.by_ref().map(Fields::hex).collect();
                assert_eq!(told, wanted, "{at}");
            }
            _ => panic!("{at}"),
        }
    }
    assert_eq!(frames, 228);
}
