//! What moves a page (the brief's point 4): the camera, the sun, a light, the render origin, a cut, another resolution,
//! each through the schedule, by what the map rows then ask of the pages: to stay (`LIVE` alone), to be drawn again
//! (`INVALIDATE`), to go where they left a level's window (`SCROLLED`), to be given back (`RELEASE`). And what a full pool
//! does to the bias. (That the words are the TypeScript's is `vectors.rs`'.)

use alloc::vec;
use alloc::vec::Vec;

use super::locals::{InLine, Light};
use super::maps::{ROW, SUN_LEVELS_MOST};
use super::page_math::Pose;
use super::rows::{Casters, Settings, LIGHT, SLOT};
use super::schedule::{Input, Schedule, View};
use super::vectors::record;
use crate::kernels::vsm::layout::{counters, light, map, map_flags, params, NONE};
use crate::passes::kinds::screen_pass::Lens;

const KEPT: u32 = map_flags::LIVE;
const AGAIN: u32 = map_flags::LIVE | map_flags::INVALIDATE;
const SCROLLED: u32 = map_flags::LIVE | map_flags::SCROLLED;
const GONE: u32 = map_flags::RELEASE;
const FREE: u32 = 0;
const SUN: [f32; 3] = [0.4, -1.0, 0.3];
/// The texels of a page, and the finest level's texel, metres.
const PAGE: f64 = 128.0;

struct Frames {
    schedule: Schedule,
    settings: Settings,
    sun: Option<[f32; 3]>,
    lights: Vec<Light>,
    views: Vec<View>,
    origin: [f64; 3],
    casters: Casters,
    /// The lights that have no other map.
    kept: Vec<u32>,
    /// The device frame's number.
    number: u32,
}

/// A camera at `eye` that looks along z, over the whole of `size` pixels.
fn camera(id: u32, eye: [f32; 3], size: [u32; 2]) -> View {
    let mut view = [0.0; 16];
    for axis in 0..4 {
        view[axis * 5] = 1.0;
    }
    for axis in 0..3 {
        view[12 + axis] = -eye[axis];
    }
    let (near, far) = (0.1, 400.0);
    let [x, y] = [1.5 * size[1] as f32 / size[0] as f32, 1.5];
    let depth = far / (far - near);
    let projection = [x, 0., 0., 0., 0., y, 0., 0., 0., 0., depth, 1., 0., 0., -near * depth, 0.];
    let mut view_projection = projection;
    for (line, out) in view_projection[12..].iter_mut().enumerate() {
        *out = projection[12 + line] - (0..3).map(|axis| projection[axis * 4 + line] * eye[axis]).sum::<f32>();
    }
    View {
        id,
        lens: Lens { view, projection, near, far },
        view_projection,
        rect: [0, 0, size[0], size[1]],
        targets: size,
        height: size[1] as f32,
        froxels: None,
    }
}

fn lamp(id: u32, point: bool, x: f64) -> Light {
    Light {
        id,
        point,
        pose: Pose { position: [x, 3.0, 10.0], direction: [0.0, -1.0, 0.0], angle: 1.0, range: 8.0 },
        softness: 0.0,
        normal_bias: 0.0,
        in_line: InLine::Auto,
        sampled: false,
    }
}

impl Frames {
    /// The sun, a spot light (2) and a point light (3) before a camera, their pages drawn.
    fn settled() -> Frames {
        let settings = Settings::of(&record(1)).unwrap();
        let mut schedule = Schedule::default();
        assert!(schedule.reserve(24));
        schedule.reset(&settings, 0);
        let bounds = [-40.0, -2.0, -40.0, 40.0, 12.0, 40.0];
        let mut frames = Frames {
            schedule,
            settings,
            sun: Some(SUN),
            lights: vec![lamp(2, false, -2.0), lamp(3, true, 5.0)],
            views: vec![camera(1, [0.3, 1.7, 0.2], [1280, 720])],
            origin: [0.0; 3],
            casters: Casters { bounds, ..Casters::default() },
            kept: vec![],
            number: 0,
        };
        // new pages: every one is drawn
        assert_eq!(frames.sun_flags(), [AGAIN; SUN_LEVELS_MOST]);
        assert_eq!(frames.flags()[SUN_LEVELS_MOST..][..8], [KEPT, KEPT, KEPT, KEPT, KEPT, KEPT, KEPT, FREE]);
        frames.schedule.reset(&settings, 0);
        let first = frames.flags();
        assert_eq!(first[SUN_LEVELS_MOST..][..8], [AGAIN, AGAIN, AGAIN, AGAIN, AGAIN, AGAIN, AGAIN, FREE]);
        assert!(first[SUN_LEVELS_MOST + 8..].iter().all(|&flags| flags == FREE));
        frames.all_stay();
        frames
    }

    fn step(&mut self, missed: bool) {
        self.schedule.update(&Input {
            number: self.number,
            settings: &self.settings,
            sun: self.sun,
            lights: &self.lights,
            views: &self.views,
            origin: self.origin,
            shadow_distance: 150.0,
            casters: &self.casters,
            missed,
            kept: &self.kept,
            wide: self.lights.len() > super::served::NARROW,
        });
    }

    /// A frame: each row's flags.
    fn flags(&mut self) -> Vec<u32> {
        self.step(false);
        self.column(map::FLAGS)
    }

    /// A frame: the flags of the sun's levels.
    fn sun_flags(&mut self) -> Vec<u32> {
        let mut flags = self.flags();
        flags.truncate(SUN_LEVELS_MOST);
        flags
    }

    /// A frame: the flags of the first `rows` local rows.
    fn local_flags(&mut self, rows: usize) -> Vec<u32> {
        self.flags()[SUN_LEVELS_MOST..][..rows].to_vec()
    }

    fn column(&self, word: u32) -> Vec<u32> {
        self.schedule.map_words().chunks_exact(ROW).map(|row| row[word as usize]).collect()
    }

    fn param(&self, slot: usize, word: u32) -> u32 {
        self.schedule.param_words(self.views.len())[slot * SLOT + word as usize]
    }

    /// A frame in which every page stays.
    fn all_stay(&mut self) {
        let before = self.column(map::FLAGS).iter().map(|&flags| flags & map_flags::LIVE).collect::<Vec<_>>();
        assert_eq!(self.flags(), before);
    }

    fn look_from(&mut self, eye: [f32; 3]) {
        self.views[0] = camera(self.views[0].id, eye, [1280, 720]);
    }
}

#[test]
fn a_still_frame_keeps_every_page_and_a_frame_that_never_ran_none() {
    let mut frames = Frames::settled();
    let rows = frames.schedule.map_words().to_vec();
    let lights = frames.schedule.light_words().to_vec();
    frames.all_stay();
    assert_eq!((frames.schedule.map_words(), frames.schedule.light_words()), (&rows[..], &lights[..]));
    // the pages of the frame before never came to be: what its flags asked is asked again
    frames.step(true);
    let flags = frames.column(map::FLAGS);
    assert_eq!(flags[..SUN_LEVELS_MOST + 7], [AGAIN; SUN_LEVELS_MOST + 7]);
    assert!(flags[SUN_LEVELS_MOST + 7..].iter().all(|&flags| flags == FREE));
    frames.all_stay();
    // nor does it where more casters moved than it can say
    frames.casters.overflowed = true;
    assert_eq!(frames.sun_flags(), [AGAIN; SUN_LEVELS_MOST]);
}

#[test]
fn a_camera_that_walks_scrolls_the_levels_whose_pages_it_crossed_and_draws_none_again() {
    let mut frames = Frames::settled();
    let mut scrolled = [0; SUN_LEVELS_MOST];
    let mut x = 0.3;
    for _ in 0..200 {
        let before = [frames.column(map::ORIGIN_X), frames.column(map::ORIGIN_Y)];
        x += 0.02;
        frames.look_from([x, 1.7, 0.2]);
        let flags = frames.flags();
        // a window's page is a level's texel by 128 across, and the window says where it was
        assert_eq!([frames.column(map::PREVIOUS_X), frames.column(map::PREVIOUS_Y)], before);
        let now = [frames.column(map::ORIGIN_X), frames.column(map::ORIGIN_Y)];
        for level in 0..SUN_LEVELS_MOST {
            let same = (0..2).all(|axis| now[axis][level] == before[axis][level]);
            assert_eq!(flags[level], if same { KEPT } else { SCROLLED }, "level {level}");
            scrolled[level] += u32::from(!same);
        }
        assert_eq!(flags[SUN_LEVELS_MOST..][..7], [KEPT; 7], "the lights' pages are where the lights are");
    }
    // four metres: as many of the finest level's pages as fit, half as many of the next
    let texel = f64::from(f32::from_bits(frames.column(map::TEXEL)[0]));
    let most = (4.0 / (texel * PAGE)) as u32 + 2;
    assert!(scrolled[0] > 1 && scrolled[0] <= 2 * most, "{scrolled:?}");
    assert!(scrolled.windows(2).all(|pair| pair[0] >= pair[1]) && scrolled[0] > scrolled[2], "{scrolled:?}");
    assert_eq!(scrolled[SUN_LEVELS_MOST - 1], 0);
}

#[test]
fn a_cut_moves_the_windows_and_draws_nothing_again_that_is_still_in_them() {
    let mut frames = Frames::settled();
    // another camera, three hundred metres off: the levels whose window is wide enough for both keep what they share
    frames.views[0] = camera(9, [300.0, 1.7, 0.2], [1280, 720]);
    let flags = frames.sun_flags();
    assert!(flags.iter().all(|flags| flags & map_flags::INVALIDATE == 0), "{flags:?}");
    assert_eq!(flags[..8], [SCROLLED; 8]);
    // the lights it does not see have no maps; one that comes back is drawn again
    assert_eq!(frames.local_flags(7), [FREE; 7]);
    frames.look_from([0.3, 1.7, 0.2]);
    assert_eq!(frames.local_flags(7), [AGAIN; 7]);
    // a cut within sight of them keeps them
    frames.views[0] = camera(10, [0.3, 1.7, -6.0], [1280, 720]);
    assert_eq!(frames.local_flags(7), [KEPT; 7]);
}

#[test]
fn a_sun_that_creeps_draws_a_level_a_frame_and_one_that_jumps_all() {
    let mut frames = Frames::settled();
    let mut drawn = [0; SUN_LEVELS_MOST];
    for step in 1..=200 {
        frames.sun = Some([0.4 + step as f32 * 0.0005, -1.0, 0.3]);
        let flags = frames.sun_flags();
        let again: Vec<_> = (0..SUN_LEVELS_MOST).filter(|&at| flags[at] & map_flags::INVALIDATE != 0).collect();
        assert!(again.len() <= 1, "{again:?}");
        again.iter().for_each(|&at| drawn[at] += 1);
    }
    // a fine level's shadows show a turn sooner than a coarse one's
    assert!(drawn.windows(2).all(|pair| pair[0] >= pair[1]) && drawn[0] > drawn[2] && drawn[2] > drawn[5], "{drawn:?}");
    assert!(drawn[5] > 0, "{drawn:?}");
    assert_eq!(frames.local_flags(7), [KEPT; 7]);

    let mut frames = Frames::settled();
    frames.sun = Some([0.5, -1.0, 0.3]);
    let flags = frames.sun_flags();
    assert!(flags.iter().all(|flags| flags & map_flags::INVALIDATE != 0), "{flags:?}");
    frames.all_stay();
}

#[test]
fn a_sun_that_goes_out_gives_its_pages_back_and_one_that_comes_on_draws_them() {
    let mut frames = Frames::settled();
    frames.sun = None;
    assert_eq!(frames.sun_flags(), [GONE; SUN_LEVELS_MOST]);
    assert_eq!(frames.param(0, params::SUN_LEVELS), 0);
    assert_eq!(frames.sun_flags(), [FREE; SUN_LEVELS_MOST]);
    assert_eq!(frames.local_flags(7), [KEPT; 7]);
    frames.sun = Some(SUN);
    assert_eq!(frames.sun_flags(), [AGAIN; SUN_LEVELS_MOST]);
    frames.all_stay();
}

/// The spot light is the nearer: it has the first local row, the point light the six after it.
#[test]
fn a_light_that_changes_is_drawn_again_and_no_other() {
    let changes: [(&str, fn(&mut Light)); 4] = [
        ("moved", |light| light.pose.position[0] += 0.01),
        ("resized", |light| light.pose.range *= 1.5),
        ("turned", |light| light.pose.direction = [0.1, -1.0, 0.0]),
        ("widened", |light| light.pose.angle = 1.2),
    ];
    for (what, change) in changes {
        let mut frames = Frames::settled();
        change(&mut frames.lights[0]);
        assert_eq!(frames.flags()[SUN_LEVELS_MOST..][..7], [AGAIN, KEPT, KEPT, KEPT, KEPT, KEPT, KEPT], "{what}");
        frames.all_stay();
    }
    // a point light: all six of its faces; which way it is turned is no matter to it
    let mut frames = Frames::settled();
    frames.lights[1].pose.position[1] += 0.5;
    assert_eq!(frames.local_flags(7), [KEPT, AGAIN, AGAIN, AGAIN, AGAIN, AGAIN, AGAIN]);
    frames.lights[1].pose.direction = [1.0, 0.0, 0.0];
    assert_eq!(frames.local_flags(7), [KEPT; 7]);
    // how its shadow is read moves no page
    (frames.lights[0].softness, frames.lights[0].normal_bias) = (0.3, 0.1);
    assert_eq!(frames.sun_flags(), [KEPT; SUN_LEVELS_MOST]);
    assert_eq!(frames.local_flags(7), [KEPT; 7]);
}

#[test]
fn a_light_that_goes_gives_its_pages_back_before_another_has_its_rows() {
    let mut frames = Frames::settled();
    // off, or deleted: the host has no such light any more
    let spot = frames.lights.remove(0);
    assert_eq!(frames.local_flags(8), [GONE, KEPT, KEPT, KEPT, KEPT, KEPT, KEPT, FREE]);
    // the frame after, its rows are free, and the light that comes has them
    frames.lights.push(lamp(5, false, -2.0));
    assert_eq!(frames.local_flags(8), [AGAIN, KEPT, KEPT, KEPT, KEPT, KEPT, KEPT, FREE]);
    assert_eq!(frames.column(map::LIGHT)[SUN_LEVELS_MOST..][..2], [5, 3]);
    // one that comes in the frame another goes has rows of its own
    frames.lights.pop();
    frames.lights.push(spot);
    assert_eq!(frames.local_flags(8), [GONE, KEPT, KEPT, KEPT, KEPT, KEPT, KEPT, AGAIN]);
    // a light that is another kind now
    frames.lights[0].point = false;
    let flags = frames.local_flags(9);
    assert_eq!(flags[1..7], [GONE; 6]);
    assert_eq!((flags[0], flags[7]), (AGAIN, KEPT));
}

#[test]
fn a_shift_of_the_origin_moves_no_page_until_the_light_space_is_too_far_from_its_anchor() {
    let mut frames = Frames::settled();
    let shift = |frames: &mut Frames, by: [f64; 3]| {
        for axis in 0..3 {
            frames.origin[axis] += by[axis];
            frames.lights.iter_mut().for_each(|light| light.pose.position[axis] -= by[axis]);
        }
        let bounds = &mut frames.casters.bounds;
        for (side, value) in bounds.iter_mut().enumerate() {
            *value -= by[side % 3] as f32;
        }
        let eye = frames.views[0].lens.eye();
        frames.look_from([0, 1, 2].map(|axis| eye[axis] - by[axis] as f32));
        frames.flags()
    };
    let (window, clip) = (frames.column(map::ORIGIN_X), frames.schedule.map_words()[SUN_LEVELS_MOST * ROW..].to_vec());
    let flags = shift(&mut frames, [1024.0, 0.0, -512.0]);
    assert_eq!(flags[..SUN_LEVELS_MOST + 7], [KEPT; SUN_LEVELS_MOST + 7]);
    assert_eq!(frames.column(map::ORIGIN_X), window, "the windows are where they were in the world");
    assert_ne!(frames.schedule.map_words()[SUN_LEVELS_MOST * ROW..], clip, "and the rows are of the new origin");
    // five kilometres more: the sun's levels are drawn anew, the lights' are not
    let flags = shift(&mut frames, [5120.0, 0.0, 0.0]);
    assert!(flags[..SUN_LEVELS_MOST].iter().all(|flags| flags & map_flags::INVALIDATE != 0), "{flags:?}");
    assert_eq!(flags[SUN_LEVELS_MOST..][..7], [KEPT; 7]);
    frames.all_stay();
}

#[test]
fn another_resolution_moves_no_page_and_asks_for_finer_or_coarser_ones() {
    let mut frames = Frames::settled();
    let rows = frames.schedule.map_words().to_vec();
    let footprint = |frames: &Frames| f32::from_bits(frames.param(1, params::FOOTPRINT));
    let before = footprint(&frames);
    let eye = [0.3, 1.7, 0.2];
    frames.views[0] = camera(1, eye, [2560, 1440]);
    frames.all_stay();
    assert_eq!(frames.schedule.map_words(), rows);
    assert_eq!(footprint(&frames), before / 2.0);
    assert_eq!([params::TILES_X, params::TILES_Y].map(|word| frames.param(1, word)), [320, 180]);
    // dynamic resolution draws fewer pixels, and keeps the pages as fine as at the height it was set to
    frames.views[0] = View { height: 1440.0, ..camera(1, eye, [1280, 720]) };
    frames.all_stay();
    assert_eq!(footprint(&frames), before / 2.0);
    assert_eq!([params::TILES_X, params::TILES_Y].map(|word| frames.param(1, word)), [160, 90]);
}

#[test]
fn a_pool_that_stays_full_makes_the_next_frames_ask_for_coarser_pages() {
    let mut frames = Frames::settled();
    let bias = |frames: &mut Frames| {
        frames.step(false);
        [params::SUN_BIAS, params::LOCAL_BIAS, params::PRESSURE_BIAS].map(|word| f32::from_bits(frames.param(0, word)))
    };
    let mut words = [0; counters::WORDS as usize];
    let mut count = |frames: &mut Frames, frame: u32, failures: u32| {
        // the kernels add to them and nothing clears them
        words[counters::REQUESTED as usize] += 1000;
        words[counters::FAILURES as usize] += failures;
        frames.schedule.counted(frame, &words);
    };
    for frame in 1..8 {
        count(&mut frames, frame, 100);
    }
    assert_eq!(bias(&mut frames), [0.0; 3], "seven frames are no pressure yet");
    // an answer heard twice is one frame's
    count(&mut frames, 7, 100);
    assert_eq!(bias(&mut frames), [0.0; 3]);
    count(&mut frames, 8, 100);
    let raised = bias(&mut frames);
    assert!(raised[2] > 0.0 && raised == [raised[2]; 3], "{raised:?}");
    // what they counted of the frames before is not this frame's: two seconds without a failure ease it
    for frame in 9..9 + 120 {
        count(&mut frames, frame, 0);
    }
    assert!(bias(&mut frames)[2] < raised[2]);
    // the pages are new: what the old ones counted is nothing to them
    let settings = frames.settings;
    frames.schedule.reset(&settings, 200);
    count(&mut frames, 199, 100);
    assert_eq!(bias(&mut frames), [0.0; 3]);
}

/// A World with so many casters that a tier's pages a frame have more pairs than there is room for. A page with a pair
/// left out is drawn again, so the frame has to ask for fewer until they fit, and all get drawn in the end.
#[test]
fn pages_whose_pairs_have_no_room_are_drawn_a_few_a_frame() {
    // by the pairs of a page: the most a tier has room for, and a tenth of it, and hardly any
    for each in [65_536u32, 6_000, 200] {
        let mut frames = Frames::settled();
        let tier = u32::from(frames.settings.record.pages_per_frame);
        let room = 65_536;
        let mut words = [0; counters::WORDS as usize];
        let mut on_their_way = alloc::collections::VecDeque::from([None; 3]);
        let (mut left, mut most_dropped) = (600i64, 0);
        for frame in 1.. {
            assert!(frame < 2_000, "{each} pairs a page: {left} pages are still not drawn");
            frames.step(false);
            let asked = frames.param(0, params::PAGES_PER_FRAME);
            assert!((1..=tier).contains(&asked));
            let drawn = asked.min(left as u32);
            let pairs = drawn * each;
            // (at worst no page that lost a pair is among those that lost another)
            let lost = pairs.saturating_sub(room);
            left -= i64::from(drawn.saturating_sub(lost));
            most_dropped = most_dropped.max(lost);
            words[counters::DRAWN as usize] += drawn;
            words[counters::PAIRS as usize] += pairs.min(room);
            words[counters::PAIRS_DROPPED as usize] += lost;
            on_their_way.push_back(Some((frame, words)));
            if let Some(Some((frame, words))) = on_their_way.pop_front() {
                frames.schedule.counted(frame, &words);
            }
            if left <= 0 {
                break;
            }
        }
        assert_eq!(most_dropped > 0, each > 200);
        // with room again it is back to what the tier says
        for frame in 3_000..3_012 {
            words[counters::DRAWN as usize] += tier;
            words[counters::PAIRS as usize] += tier;
            frames.schedule.counted(frame, &words);
        }
        frames.step(false);
        assert_eq!(frames.param(0, params::PAGES_PER_FRAME), tier);
    }
}

/// The pages are settled once the counters of a frame have come in which every light had maps and nothing was left to draw.
#[test]
fn the_pages_are_settled_when_a_frame_with_all_the_maps_left_nothing() {
    let mut frames = Frames::settled();
    let mut words = [0; counters::WORDS as usize];
    frames.schedule.counted(1, &words);
    assert!(frames.schedule.settled());
    for (at, left) in [counters::PENDING, counters::FAILURES, counters::PAIRS_DROPPED].into_iter().enumerate() {
        words[left as usize] += 1;
        frames.schedule.counted(2 + 2 * at as u32, &words);
        assert!(!frames.schedule.settled(), "counter {left}");
        frames.schedule.counted(3 + 2 * at as u32, &words);
        assert!(frames.schedule.settled());
    }
    // a light comes in frame 20: what frame 19 counted says nothing of it
    frames.number = 20;
    frames.lights.push(lamp(4, false, 0.0));
    frames.step(false);
    assert!(!frames.schedule.settled());
    frames.schedule.counted(19, &words);
    assert!(!frames.schedule.settled());
    frames.schedule.counted(20, &words);
    assert!(frames.schedule.settled());
    // and one that stays, or goes, changes nothing
    frames.number = 21;
    frames.lights.pop();
    frames.step(false);
    assert!(frames.schedule.settled());
}

#[test]
fn a_view_keeps_its_slots_wherever_it_stands_among_the_views() {
    let mut frames = Frames::settled();
    frames.views = vec![camera(1, [0.3, 1.7, 0.2], [640, 720]), camera(2, [0.3, 1.7, 100.0], [640, 720])];
    let maps = |frames: &Frames, place: usize| {
        let rows = frames.schedule.light_words().chunks_exact(LIGHT).skip(place * 16).take(2);
        rows.map(|row| row[light::FIRST_MAP as usize]).collect::<Vec<_>>()
    };
    frames.flags();
    let spot = SUN_LEVELS_MOST as u32;
    assert_eq!((maps(&frames, 0), maps(&frames, 1)), (vec![spot, spot + 1], vec![NONE, NONE]));
    // the first slot's light goes: the other stays in the second, which is its place in the mask
    frames.lights.remove(0);
    frames.flags();
    assert_eq!(maps(&frames, 0), [NONE, spot + 1]);
    // the host draws the other view first now
    frames.views.reverse();
    frames.flags();
    assert_eq!((maps(&frames, 0), maps(&frames, 1)), (vec![NONE, NONE], vec![NONE, spot + 1]));
}

#[test]
fn a_light_that_reads_the_pages_keeps_its_slot_until_it_has_a_map_of_its_own() {
    let mut frames = Frames::settled();
    let at = |id: u32, z: f64| {
        let mut light = lamp(id, false, 0.4 * f64::from(id) - 4.0);
        light.pose.position[2] = z;
        light
    };
    // a slot each: the first is far behind the others
    frames.lights = vec![at(2, 60.0)];
    frames.lights.extend((3..18).map(|id| at(id, 20.0)));
    frames.flags();
    frames.flags();
    let readable = |frames: &Frames| {
        let offered = frames.schedule.readable(&frames.lights).filter(|offered| offered.masked);
        offered.map(|offered| offered.light).collect::<Vec<_>>()
    };
    let held = |frames: &Frames, id: u32| frames.schedule.slot_of(0, id);
    frames.kept = readable(&frames);
    assert_eq!(frames.kept, (2..18).collect::<Vec<_>>());
    let slot = held(&frames, 2);
    assert!(slot.is_some());
    // a nearer light than it comes on: the picture still reads the far one's pages, and the next one will not
    frames.lights.push(at(18, 12.0));
    frames.flags();
    assert_eq!((held(&frames, 2), held(&frames, 18)), (slot, None));
    frames.kept = readable(&frames);
    assert_eq!(frames.kept, (3..18).collect::<Vec<_>>());
    frames.flags();
    assert_eq!((held(&frames, 2), held(&frames, 18)), (None, slot));
    assert_eq!(readable(&frames), (3..19).collect::<Vec<_>>());
}

/// No more lights than a layer of the masks has bits for stand in its slots, whatever slots were held before.
#[test]
fn few_lights_have_the_first_eight_slots() {
    let mut frames = Frames::settled();
    let lamps = |ids: core::ops::Range<u32>| ids.map(|id| lamp(id, false, 0.4 * f64::from(id) - 4.0)).collect::<Vec<_>>();
    frames.lights = lamps(2..14);
    frames.flags();
    frames.lights = lamps(2..8);
    frames.kept = (2..8).collect();
    frames.flags();
    frames.kept = vec![];
    frames.flags();
    let slots: Vec<_> = (2..8).map(|id| frames.schedule.slot_of(0, id)).collect();
    assert!(slots.iter().all(|slot| slot.is_some_and(|slot| slot < super::served::NARROW)), "{slots:?}");
}
