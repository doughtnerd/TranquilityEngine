//! The batching stage equals `MeshBatches` (task B6a). `native/render/testdata/batch/meshBatches.vectors.txt` holds,
//! for seeded scenes, what the real `MeshBatches` draws in each pass's sources, frame by frame (written by
//! `meshBatches.vectors.ts` beside it, whose header gives the format). Each scene is written into the core as the
//! feeds write it, and every frame's lists must be the vectors', instance for instance and in order, with the fade
//! values and the lightmap scale-offsets of the batches that carry them.
//!
//! A range of the core holds both handednesses; the adapter splits it by the sign of its instances keeping their
//! order (`MeshBatches.fillCore`), and each part is `MeshBatches`' list of the plain or the mirrored batch of the key.
//! The comparison splits the core's ranges the same way.
//!
//! **Where the inputs come from.** Every frame is run four ways, each of which must give the vectors' lists: the
//! host's view inputs alone (the proof's frame, as `frame::plan` runs it while the stages are stubs); the levels
//! from the level-of-detail stage (`LodOut`, by drawable row) with the host's levels in the view inputs made wrong;
//! that with the occluded rows from the occlusion stage (`OcclusionOut`) instead of the host's `hidden = 2`; and the
//! host's levels with the occlusion stage's rows. Then twice with lists too small: instances, and ranges.

mod batch_host;

use std::collections::HashMap;

use batch_host::stages::Stages;
use batch_host::{capacities, row, Host, Input, NONE, NO_SLOT};
use render_abi::tables::batch_flags;

const VECTORS: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../testdata/batch/meshBatches.vectors.txt"
);

/// The visibility slots the vectors' scenes number their renderers' inputs in.
const SLOTS: u32 = 4096;

#[derive(Clone, Copy, Debug)]
struct DrawableSpec {
    id: u32,
    flags: u16,
    layers: u32,
    slot: u32,
    sort: u32,
    levels: [u32; 8],
    casters: [u32; 8],
    st: [f32; 4],
}

#[derive(Clone, Copy, Debug)]
enum Edit {
    Drawable(DrawableSpec),
    World { id: u32, mirrored: bool, y: f32 },
    Free(u32),
}

#[derive(Clone, Copy, Debug)]
struct PassSpec {
    kind: u8,
    flags: u16,
    view: u16,
    layers: u32,
}

/// One instance as the vectors name it: its drawable's id, its fade value's bits and its scale-offset's.
type Inst = (u32, Option<u32>, Option<[u32; 4]>);

/// One pass's list in one batch's source: (pass row, batch id, mirrored) and its instances.
type List = ((u16, u32, bool), Vec<Inst>);

#[derive(Debug, Default)]
struct Frame {
    number: u32,
    edits: Vec<Edit>,
    views: u16,
    passes: Vec<PassSpec>,
    inputs: Vec<(u32, u32, Input)>,
    lists: Vec<List>,
}

#[derive(Debug, Default)]
struct Scene {
    name: String,
    views: u32,
    /// By id: flags and twin id.
    batches: Vec<(u32, u16, u32)>,
    frames: Vec<Frame>,
}

fn hex(word: &str) -> u32 {
    u32::from_str_radix(word, 16).unwrap_or_else(|_| panic!("not a hex word: {word}"))
}

fn parse() -> Vec<Scene> {
    let text = std::fs::read_to_string(VECTORS).expect("the batching vectors");
    let mut scenes: Vec<Scene> = Vec::new();
    let mut edits: Vec<Edit> = Vec::new();
    let mut frame: Option<Frame> = None;
    for line in text.lines() {
        let words: Vec<&str> = line.split_whitespace().collect();
        let Some((&head, rest)) = words.split_first() else {
            continue;
        };
        let num = |at: usize| -> u32 { rest[at].parse().unwrap() };
        let scene = scenes.last_mut();
        match head {
            "scene" => scenes.push(Scene {
                name: rest[0].to_string(),
                views: num(1),
                ..Scene::default()
            }),
            "batch" => scene.unwrap().batches.push((num(0), num(1) as u16, num(2))),
            "drawable" => {
                let mut levels = [0; 8];
                let mut casters = [0; 8];
                for l in 0..8 {
                    levels[l] = num(5 + l);
                    casters[l] = num(13 + l);
                }
                let st = core::array::from_fn(|c| f32::from_bits(hex(rest[21 + c])));
                edits.push(Edit::Drawable(DrawableSpec {
                    id: num(0),
                    flags: num(1) as u16,
                    layers: num(2),
                    slot: num(3),
                    sort: num(4),
                    levels,
                    casters,
                    st,
                }));
            }
            "world" => edits.push(Edit::World {
                id: num(0),
                mirrored: num(1) == 1,
                y: f32::from_bits(hex(rest[2])),
            }),
            "free" => edits.push(Edit::Free(num(0))),
            "frame" => {
                frame = Some(Frame {
                    number: num(0),
                    edits: std::mem::take(&mut edits),
                    views: num(2) as u16,
                    ..Frame::default()
                })
            }
            "pass" => frame.as_mut().unwrap().passes.push(PassSpec {
                kind: num(1) as u8,
                flags: num(2) as u16,
                view: num(3) as u16,
                layers: num(4),
            }),
            "input" => frame.as_mut().unwrap().inputs.push((
                num(0),
                num(1),
                Input {
                    levels: num(2) as u8,
                    hidden: num(3) as u8,
                    fade_levels: num(4) as u8,
                    caster_levels: num(5) as u8,
                    fade: f32::from_bits(hex(rest[6])),
                },
            )),
            "list" => frame
                .as_mut()
                .unwrap()
                .lists
                .push(((num(0) as u16, num(1), num(2) == 1), Vec::new())),
            "inst" => {
                let fade = (rest[1] != "-").then(|| hex(rest[1]));
                let st = (rest[2] != "-").then(|| core::array::from_fn(|c| hex(rest[2 + c])));
                let list = frame.as_mut().unwrap().lists.last_mut().unwrap();
                list.1.push((num(0), fade, st));
            }
            "end" => scene.unwrap().frames.push(frame.take().unwrap()),
            other => panic!("an unknown record: {other}"),
        }
    }
    scenes
}

/// How a frame's inputs reach the core.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Inputs {
    /// The host's view inputs alone, through `frame::plan` (the stages are stubs).
    Host,
    /// The levels from the level-of-detail stage; the host's levels written wrong, its `hidden` right.
    CoreLevels,
    /// The levels and the occluded rows from the core's stages; the host's `hidden` only where it is off screen.
    CoreBoth,
    /// The host's levels, the occluded rows from the occlusion stage.
    CoreOcclusion,
}

/// The core's lists for one scene, frame by frame, as the vectors name them.
struct Run {
    host: Host,
    batch_of_id: HashMap<u32, u32>,
    id_of_batch_row: HashMap<u32, u32>,
    handle_of: HashMap<u32, u32>,
    id_of_row: HashMap<u32, u32>,
    mirrored: HashMap<u32, bool>,
    slot_of: HashMap<u32, u32>,
    flags_of_id: HashMap<u32, u16>,
    stages: Stages,
}

fn world(id: u32, mirrored: bool, y: f32) -> [f32; 16] {
    let mut m = batch_host::translation(id as f32, y, 0.0);
    if mirrored {
        m[0] = -1.0;
    }
    m
}

impl Run {
    fn new(scene: &Scene, instances: u32, ranges: u32) -> Run {
        let ids = scene
            .frames
            .iter()
            .flat_map(|f| &f.edits)
            .filter(|e| matches!(e, Edit::Drawable(_)))
            .count() as u32;
        let passes = scene.frames.iter().map(|f| f.passes.len()).max().unwrap() as u32;
        let caps = capacities(
            ids,
            scene.batches.len() as u32,
            scene.views,
            passes,
            SLOTS,
            instances,
            ranges,
        );
        let first = &scene.frames[0];
        let mut host = Host::new(caps, first.views, first.passes.len() as u16);
        let mut batch_of_id = HashMap::new();
        let mut id_of_batch_row = HashMap::new();
        let mut flags_of_id = HashMap::new();
        for &(id, flags, _) in &scene.batches {
            // `batch` adds `live` and `thin`, which the vectors' flags hold already
            let handle = host.batch(0);
            host.set_batch_flags(handle, flags);
            batch_of_id.insert(id, handle);
            id_of_batch_row.insert(row(handle), id);
            flags_of_id.insert(id, flags);
        }
        for &(id, _, twin) in &scene.batches {
            if twin != 0 {
                host.set_fade_batch(batch_of_id[&id], batch_of_id[&twin]);
            }
        }
        let rows = host.capacities.drawables;
        Run {
            host,
            batch_of_id,
            id_of_batch_row,
            handle_of: HashMap::new(),
            id_of_row: HashMap::new(),
            mirrored: HashMap::new(),
            slot_of: HashMap::new(),
            flags_of_id,
            stages: Stages::new(scene.views, rows),
        }
    }

    fn batch_rows(&self, ids: &[u32; 8]) -> [u32; 8] {
        ids.map(|id| row(self.batch_of_id[&id]))
    }

    fn edit(&mut self, edit: &Edit) {
        match *edit {
            Edit::Drawable(d) => {
                let handle = self.host.drawable(d.flags, 0, world(d.id, false, 0.0));
                self.host.set_layers(handle, d.layers);
                self.host.set_slot(handle, d.slot);
                self.host.set_sort_id(handle, d.sort);
                let (levels, casters) = (self.batch_rows(&d.levels), self.batch_rows(&d.casters));
                self.host.set_level_rows(handle, levels);
                self.host.set_caster_rows(handle, casters);
                let mut params = [0.0; 16];
                params[..4].copy_from_slice(&d.st);
                self.host.set_params(handle, params);
                self.handle_of.insert(d.id, handle);
                self.id_of_row.insert(row(handle), d.id);
                self.slot_of.insert(d.id, d.slot);
            }
            Edit::World { id, mirrored, y } => {
                self.host
                    .set_world(self.handle_of[&id], world(id, mirrored, y));
                self.mirrored.insert(id, mirrored);
            }
            Edit::Free(id) => {
                let handle = self.handle_of.remove(&id).unwrap();
                self.host.free(handle);
                self.id_of_row.remove(&row(handle));
                self.slot_of.remove(&id);
            }
        }
    }

    /// Frame `frame`'s writes and plan, its inputs given as `how` says.
    fn run(&mut self, frame: &Frame, how: Inputs, first: bool) {
        if !first {
            self.host.views = frame.views;
            self.host.passes = frame.passes.len() as u16;
            self.host.begin();
        }
        for edit in &frame.edits {
            self.edit(edit);
        }
        for (at, pass) in frame.passes.iter().enumerate() {
            self.host
                .pass(at, pass.kind, pass.flags, pass.view, pass.layers);
        }
        // the inputs by slot, and the stages' columns by row
        let mut by_slot: HashMap<(u32, u32), Input> = HashMap::new();
        for &(view, slot, input) in &frame.inputs {
            by_slot.insert((view, slot), input);
        }
        let core_levels = matches!(how, Inputs::CoreLevels | Inputs::CoreBoth);
        let core_occlusion = matches!(how, Inputs::CoreBoth | Inputs::CoreOcclusion);
        for (&(view, slot), &input) in &by_slot {
            let mut host = input;
            if core_levels {
                // the host's levels made wrong: the stage's are the ones read
                host.levels = NONE;
                host.fade_levels = 2;
                host.caster_levels = NONE;
                host.fade = 0.75;
            }
            if core_occlusion && host.hidden == 2 {
                host.hidden = 0;
            }
            self.host.input(view as usize, slot, host);
        }
        self.stages.clear();
        if core_levels || core_occlusion {
            for view in 0..u32::from(frame.views) {
                for (&id, &slot) in &self.slot_of {
                    let at = row(self.handle_of[&id]);
                    // a renderer without a slot reads level 0, steady, casting at 0, as the host's rule has it
                    let input = if slot == NO_SLOT {
                        Input::at(0)
                    } else {
                        by_slot[&(view, slot)]
                    };
                    if core_levels {
                        self.stages.set_levels(view, at, input);
                    }
                    if core_occlusion {
                        self.stages.set_occluded(view, at, input.hidden == 2);
                    }
                }
            }
        }
        match how {
            Inputs::Host => {
                self.host.plan();
            }
            _ => {
                let lod = if core_levels {
                    self.stages.lod()
                } else {
                    Default::default()
                };
                let occlusion = self.stages.occlusion();
                self.host.plan_with(lod, occlusion);
            }
        }
    }

    /// The core's lists of the last plan, as the vectors name them: each range split by handedness, in order.
    fn lists(&mut self) -> Vec<List> {
        let mut lists = Vec::new();
        for range in self.host.ranges() {
            let batch = self.id_of_batch_row[&range.batch];
            let flags = self.flags_of_id[&batch];
            let mut parts: [Vec<Inst>; 2] = [Vec::new(), Vec::new()];
            for at in range.first..range.first + range.count {
                let id = self.id_of_row[&self.host.inst_row(at)];
                let fade =
                    (flags & batch_flags::FADE != 0).then(|| self.host.inst_fade(at).to_bits());
                let st = (flags & batch_flags::LIGHTMAP != 0)
                    .then(|| self.host.inst_st(at).map(f32::to_bits));
                let mirrored = self.mirrored.get(&id).copied().unwrap_or(false);
                parts[usize::from(mirrored)].push((id, fade, st));
            }
            for (mirrored, part) in parts.into_iter().enumerate() {
                if !part.is_empty() {
                    lists.push(((range.pass, batch, mirrored == 1), part));
                }
            }
        }
        lists
    }
}

/// The first list that differs, said in a line.
fn first_difference(core: &[List], vectors: &[List]) -> String {
    for (at, (a, b)) in core.iter().zip(vectors).enumerate() {
        if a != b {
            return format!("list {at}: the core's {:?} against the vectors' {:?}", a, b);
        }
    }
    format!(
        "{} lists against the vectors' {}",
        core.len(),
        vectors.len()
    )
}

#[test]
fn every_pass_of_every_view_lists_what_mesh_batches_lists() {
    let scenes = parse();
    assert_eq!(scenes.len(), 2);
    let mut compared = 0usize;
    for scene in &scenes {
        for how in [
            Inputs::Host,
            Inputs::CoreLevels,
            Inputs::CoreBoth,
            Inputs::CoreOcclusion,
        ] {
            // room for every instance of every pass
            let mut run = Run::new(scene, 1 << 14, 1 << 10);
            for (at, frame) in scene.frames.iter().enumerate() {
                run.run(frame, how, at == 0);
                assert!(!run.host.core.frame.batch.truncated);
                let lists = run.lists();
                assert!(
                    lists == frame.lists,
                    "scene {}, frame {}, inputs {how:?}: {}",
                    scene.name,
                    frame.number,
                    first_difference(&lists, &frame.lists)
                );
                compared += lists.iter().map(|(_, insts)| insts.len()).sum::<usize>();
            }
        }
    }
    // every instance of the vectors, four ways
    assert!(compared > 4 * 5000, "{compared} instances compared");
}

/// The rows a pass lists, and those it leaves out, when the lists are too small: what was listed is the vectors'
/// lists cut, never reordered.
fn assert_cut(core: &[List], vectors: &[List], what: &str) {
    for (key, insts) in core {
        let Some((_, whole)) = vectors.iter().find(|(k, _)| k == key) else {
            panic!("{what}: the core lists {key:?}, which the vectors do not have");
        };
        // in order: a subsequence of the vectors' list
        let mut rest = whole.iter();
        for inst in insts {
            assert!(
                rest.any(|w| w == inst),
                "{what}: {key:?} lists {inst:?} out of the vectors' order"
            );
        }
    }
}

#[test]
fn a_list_too_small_leaves_out_the_last_rows_and_batches_of_mesh_batches_lists() {
    let scenes = parse();
    let scene = &scenes[0];
    for how in [Inputs::Host, Inputs::CoreBoth] {
        // too few instances: the passes after the one that fills the streams list nothing, the ones before it all
        let mut run = Run::new(scene, 400, 1 << 10);
        let mut cut_frames = 0;
        for (at, frame) in scene.frames.iter().enumerate() {
            run.run(frame, how, at == 0);
            let lists = run.lists();
            let what = format!("instances, frame {}, {how:?}", frame.number);
            assert_cut(&lists, &frame.lists, &what);
            let out = run.host.core.frame.batch;
            let total: usize = frame.lists.iter().map(|(_, i)| i.len()).sum();
            let listed: usize = lists.iter().map(|(_, i)| i.len()).sum();
            assert_eq!(listed + out.instances_left_out as usize, total, "{what}");
            if total <= 400 {
                assert!(!out.truncated, "{what}");
                assert!(lists == frame.lists, "{what}");
                continue;
            }
            cut_frames += 1;
            assert!(out.truncated && out.instances == 400, "{what}");
            // the passes before the first one cut list all of theirs; those after it nothing
            let cut = (0..frame.passes.len() as u16)
                .find(|&p| {
                    let of = |l: &[List]| -> usize {
                        l.iter()
                            .filter(|(k, _)| k.0 == p)
                            .map(|(_, i)| i.len())
                            .sum()
                    };
                    of(&lists) != of(&frame.lists)
                })
                .unwrap();
            for (key, insts) in &frame.lists {
                let core = lists.iter().find(|(k, _)| k == key).map(|(_, i)| i);
                if key.0 < cut {
                    assert_eq!(core, Some(insts), "{what}: pass {} before the cut", key.0);
                } else if key.0 > cut {
                    assert_eq!(core, None, "{what}: pass {} after the cut", key.0);
                }
            }
            // in the pass cut, every row listed comes before every row left out (the walk is by row)
            let row_of = |id: u32| row(run.handle_of[&id]);
            let listed_rows: Vec<u32> = lists
                .iter()
                .filter(|(k, _)| k.0 == cut)
                .flat_map(|(_, i)| i.iter().map(|inst| row_of(inst.0)))
                .collect();
            let all_rows: Vec<(u32, u32)> = frame
                .lists
                .iter()
                .filter(|(k, _)| k.0 == cut)
                .flat_map(|(_, i)| i.iter().map(|inst| (row_of(inst.0), inst.0)))
                .collect();
            let last = listed_rows.iter().copied().max().unwrap_or(0);
            let left_out = all_rows
                .iter()
                .filter(|(_, id)| {
                    !lists
                        .iter()
                        .filter(|(k, _)| k.0 == cut)
                        .any(|(_, i)| i.iter().any(|inst| inst.0 == *id))
                })
                .map(|(r, _)| *r);
            for r in left_out {
                assert!(
                    r >= last,
                    "{what}: row {r} left out before row {last} listed"
                );
            }
        }
        assert!(cut_frames > 3, "{cut_frames} frames cut");

        // too few ranges: a batch that has no range left is left out whole, and later passes list nothing
        let mut run = Run::new(scene, 1 << 14, 40);
        for (at, frame) in scene.frames.iter().enumerate() {
            run.run(frame, how, at == 0);
            let lists = run.lists();
            let what = format!("ranges, frame {}, {how:?}", frame.number);
            let out = run.host.core.frame.batch;
            assert!(
                out.truncated && out.ranges == 40 && out.ranges_left_out > 0,
                "{what}"
            );
            // every batch listed is the vectors' whole list of it
            for (key, insts) in &lists {
                let whole = frame.lists.iter().find(|(k, _)| k == key).map(|(_, i)| i);
                assert_eq!(whole, Some(insts), "{what}: {key:?}");
            }
            // and they are the first 40 ranges in the order pass, then batch
            let mut ranges: Vec<(u16, u32)> =
                frame.lists.iter().map(|((p, b, _), _)| (*p, *b)).collect();
            ranges.dedup();
            let listed: Vec<(u16, u32)> = {
                let mut l: Vec<(u16, u32)> = lists.iter().map(|((p, b, _), _)| (*p, *b)).collect();
                l.dedup();
                l
            };
            // (the vectors list batch ids, which ascend as the core's rows do)
            assert_eq!(listed, ranges[..40], "{what}");
        }
    }
}
