//! The schedule equals the TypeScript: every word of `vsm.maps`, `vsm.lights` and `vsm.params` over the frames of the
//! scenes of `native/render/testdata/virtual_shadows/` (`virtual_shadows.vectors.ts` writes them from `render/vsm/` and
//! says their form), and the pool's pressure.

use alloc::vec;
use alloc::vec::Vec;
use core::str::{FromStr, SplitWhitespace};

use render_abi::VirtualShadows as Record;

use super::locals::{InLine, Light};
use super::page_math::Pose;
use super::pressure::Pressure;
use super::rows::{Casters, Froxels, Settings, FORWARD_FIRST, LIGHT, SLOT};
use super::schedule::{Input, Schedule, View};
use crate::kernels::vsm::layout::{light, params};
use crate::passes::kinds::screen_pass::Lens;

const TEXT: &str = include_str!("../../../../../testdata/virtual_shadows/virtual_shadows.vectors.txt");

/// `VIRTUAL_SHADOW_TIERS`' medium, high and ultra, of what the schedule reads.
pub fn record(tier: usize) -> Record {
    let of = |values: [u16; 3]| values[tier];
    let bias = [1.0, 0.0, 0.0][tier];
    Record {
        static_pages: of([256, 1024, 2048]),
        static_pool_width: of([2048, 4096, 4096]),
        static_pool_height: of([2048, 4096, 8192]),
        composite_pages: of([256, 512, 1024]),
        composite_pool_width: of([2048, 2048, 4096]),
        composite_pool_height: of([2048, 4096, 4096]),
        pages_per_frame: of([64, 256, 512]),
        mark_stride: 2,
        slots: 16,
        first_level: 2,
        last_level: 15,
        lod_bias: bias,
        local_lod_bias: bias,
        pairs: [131072, 262144, 262144][tier],
        ..Record::default()
    }
}

struct Fields<'a>(SplitWhitespace<'a>);

impl Fields<'_> {
    fn is_done(&self) -> bool {
        self.0.clone().next().is_none()
    }

    fn whole<T: FromStr>(&mut self) -> T {
        let word = self.0.next().expect("a number");
        word.parse().ok().unwrap_or_else(|| panic!("no number: {word}"))
    }

    fn word(&mut self) -> u32 {
        u32::from_str_radix(self.0.next().expect("a word"), 16).unwrap()
    }

    fn float(&mut self) -> f32 {
        f32::from_bits(self.word())
    }

    fn floats<const N: usize>(&mut self) -> [f32; N] {
        core::array::from_fn(|_| self.float())
    }

    fn doubles<const N: usize>(&mut self) -> [f64; N] {
        self.floats().map(f64::from)
    }
}

/// A frame of a scene, as the text has it.
#[derive(Default)]
struct Frame {
    origin: [f64; 3],
    shadow_distance: f64,
    sun: Option<[f32; 3]>,
    casters: Casters,
    lights: Vec<Light>,
    views: Vec<View>,
}

fn light_of(fields: &mut Fields<'_>) -> Light {
    let (id, point) = (fields.whole(), fields.whole::<u32>() == 1);
    let (position, direction) = (fields.doubles(), fields.doubles());
    let [angle, range] = fields.doubles();
    Light {
        id,
        point,
        pose: Pose { position, direction, angle, range },
        softness: fields.float(),
        normal_bias: fields.float(),
        in_line: [InLine::Auto, InLine::First, InLine::Never][fields.whole::<usize>()],
        sampled: fields.whole::<u32>() == 1,
    }
}

fn view_of(fields: &mut Fields<'_>) -> View {
    let id = fields.whole();
    let rect = core::array::from_fn(|_| fields.whole());
    let targets = core::array::from_fn(|_| fields.whole());
    let [height, near, far] = fields.floats();
    let (view, projection, view_projection) = (fields.floats(), fields.floats(), fields.floats());
    let froxels = (!fields.is_done()).then(|| Froxels {
        size: core::array::from_fn(|_| fields.whole()),
        ends: fields.floats(),
        doubling: fields.float(),
    });
    View { id, lens: Lens { view, projection, near, far }, view_projection, rect, targets, height, froxels }
}

/// The parameters worked out from the camera's matrix by other sums than the TypeScript's: their last bits may differ.
fn is_rounded(word: usize) -> bool {
    let word = word as u32 % params::WORDS;
    (params::TO_WORLD..params::VIEWPORT).contains(&word)
        || (params::FOOTPRINT..=params::FOOTPRINT_BASE).contains(&word)
}

fn close(a: u32, b: u32) -> bool {
    let (a, b) = (f32::from_bits(a), f32::from_bits(b));
    (a - b).abs() <= 4e-6 * a.abs().max(b.abs()).max(1.0)
}

#[test]
fn every_word_the_schedule_sends_is_the_typescripts() {
    let (mut name, mut number, mut settings) = ("", 0, None);
    let (mut schedule, mut frame) = (Schedule::default(), Frame::default());
    let mut held = [vec![], vec![], vec![]];
    let mut frames = 0;
    for line in TEXT.lines() {
        let (what, rest) = line.split_once(' ').unwrap_or((line, ""));
        let mut fields = Fields(rest.split_whitespace());
        match what {
            "scene" => {
                let (scene, tier) = rest.rsplit_once(' ').unwrap();
                (name, number) = (scene, 0);
                let now = Settings::of(&record(tier.parse().unwrap())).expect("a tier of the kernels");
                schedule = Schedule::default();
                assert!(schedule.reserve(64));
                schedule.reset(&now, 0);
                settings = Some(now);
                held = [vec![0; 110 * 32], vec![0; 80 * LIGHT], vec![0; 5 * SLOT]];
            }
            "frame" => {
                number += 1;
                frame = Frame {
                    origin: core::array::from_fn(|_| fields.whole()),
                    shadow_distance: fields.float().into(),
                    ..Frame::default()
                };
                frame.casters.dirty = fields.whole();
                frame.casters.overflowed = fields.whole::<u32>() == 1;
            }
            "sun" => (frame.sun, frame.casters.bounds) = (Some(fields.floats()), fields.floats()),
            "light" => frame.lights.push(light_of(&mut fields)),
            "view" => frame.views.push(view_of(&mut fields)),
            "maps" | "lights" | "params" => {
                let at = ["maps", "lights", "params"].iter().position(|name| *name == what).unwrap();
                while !fields.is_done() {
                    let word: usize = fields.whole();
                    held[at][word] = fields.word();
                }
                if at == 0 {
                    frames += 1;
                    schedule.update(&Input {
                        number: frames,
                        settings: settings.as_ref().unwrap(),
                        sun: frame.sun,
                        lights: &frame.lights,
                        views: &frame.views,
                        origin: frame.origin,
                        shadow_distance: frame.shadow_distance,
                        casters: &frame.casters,
                        missed: false,
                        // (the TypeScript's lights have all the slots, and maps while a view sees them)
                        kept: &[],
                        wide: true,
                    });
                }
                let views = frame.views.len();
                let now = [schedule.map_words(), schedule.light_words(), schedule.param_words(views)][at];
                assert!(at == 2 || now.len() == held[at].len());
                for (word, (now, want)) in now.iter().zip(&held[at]).enumerate() {
                    assert!(
                        now == want || at == 2 && is_rounded(word) && close(*now, *want),
                        "{name}, frame {number}: word {word} of {what} is {now:#x} ({}), not {want:#x} ({})",
                        f32::from_bits(*now),
                        f32::from_bits(*want)
                    );
                }
            }
            "pressure" => {}
            _ => panic!("no such line: {what}"),
        }
    }
    assert!(frames > 100, "{frames} frames");
}

#[test]
fn a_full_pools_bias_is_the_typescripts() {
    let rest = TEXT.lines().find_map(|line| line.strip_prefix("pressure ")).unwrap();
    let mut fields = Fields(rest.split_whitespace());
    let mut pressure = Pressure::default();
    let mut most = 0.0f32;
    let mut frame = 0;
    while !fields.is_done() {
        pressure.step(fields.whole(), fields.whole());
        assert_eq!(pressure.bias(), fields.float(), "frame {frame}");
        most = most.max(pressure.bias());
        frame += 1;
    }
    assert_eq!((most, pressure.bias()), (2.0, 0.0), "it rose as far as it goes, and all the way back");
}

/// What the vectors are of: without a case of each, a rule could be wrong and no word differ.
#[test]
fn the_scenes_meet_every_rule() {
    use crate::kernels::vsm::layout::{map, map_flags};
    let mut flags = 0;
    let mut kinds = 0;
    let mut forward = 0;
    for line in TEXT.lines() {
        let (what, rest) = line.split_once(' ').unwrap_or((line, ""));
        let mut fields = Fields(rest.split_whitespace());
        while (what == "maps" || what == "lights") && !fields.is_done() {
            let (word, value) = (fields.whole::<u32>(), fields.word());
            match (what, word % map::WORDS, word % light::WORDS) {
                ("maps", map::FLAGS, _) => flags |= value,
                ("maps", map::KIND, _) => kinds |= 1 << value,
                ("lights", _, light::RANGE) if word as usize / LIGHT >= FORWARD_FIRST => forward += 1,
                _ => {}
            }
        }
    }
    let every = map_flags::LIVE | map_flags::INVALIDATE | map_flags::SCROLLED | map_flags::RELEASE;
    // (a sun's kind is 0, which is no change of a new row)
    assert_eq!((flags, kinds & 6), (every, 6));
    assert!(forward > 16);
}
