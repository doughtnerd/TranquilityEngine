//! The occlusion stage equals the TypeScript (ADR 0827, task B5: "equals `native/visibility` output"): the scenes
//! `native/render/testdata/occlusion/occlusion.vectors.ts` ran through the real visibility service and its occlusion
//! pass (which drives `native/visibility`'s rasteriser), written into the core as the host will write them, give the
//! same views run, the same number of occluders with the same triangles, the same groups hidden and the same
//! drawables occluded, frame for frame and view for view. The file's format is said at the head of the script.

mod occlusion_host;

use std::collections::{BTreeSet, HashMap};

use occlusion_host::{capacities, Host};
use render_abi::Drawable;
use render_core::occlusion::{Buffer, OcclusionRow, OcclusionTier, OcclusionView};

const VECTORS: &str = include_str!("../../../testdata/occlusion/occlusion.vectors.txt");

fn f32_of(word: &str) -> f32 {
    f32::from_bits(u32::from_str_radix(word, 16).expect("a 32-bit float's bits"))
}

fn f64_of(word: &str) -> f64 {
    f64::from_bits(u64::from_str_radix(word, 16).expect("a 64-bit float's bits"))
}

fn num(word: &str) -> u32 {
    word.parse().expect("a whole number")
}

#[derive(Default, Clone)]
struct Renderer {
    slot: u32,
    group: u32,
    role: u8,
    opaque: bool,
    local: [f32; 6],
    geometries: Vec<u32>,
}

/// What the pass did in one view of one frame.
#[derive(Debug)]
enum Expected {
    Skip,
    Ran {
        occluders: u32,
        triangles: u32,
        culled: u32,
    },
}

struct Replay {
    host: Host,
    renderers: Vec<Renderer>,
    handles: Vec<u32>,
    /// Triangles of each geometry id.
    triangles: HashMap<u32, u32>,
    name: String,
    frame: u32,
    views: u16,
    worlds: Vec<[f32; 16]>,
    expected: Vec<(Expected, BTreeSet<u32>)>,
    checked: u32,
    occluded: u32,
}

impl Replay {
    fn start_frame(&mut self) {
        self.host.begin(self.views);
        if self.handles.is_empty() {
            for (k, r) in self.renderers.clone().iter().enumerate() {
                let handle = self.host.drawable(r.local, self.worlds[k], r.slot, r.group);
                let id = k as u32 + 1;
                self.host.occluder(id, &r.geometries, r.local, r.opaque);
                self.host.row(
                    handle,
                    OcclusionRow {
                        role: r.role,
                        bounds: true,
                        occluder: id,
                    },
                );
                self.handles.push(handle);
            }
        } else {
            for k in 0..self.handles.len() {
                let (handle, world) = (self.handles[k], self.worlds[k]);
                self.host.set_world(handle, world);
            }
        }
    }

    /// Plans the frame and holds the stage's output against the pass's.
    fn check(&mut self) {
        self.host.plan();
        let slot_of_row: HashMap<u32, u32> = self
            .handles
            .iter()
            .zip(&self.renderers)
            .map(|(&h, r)| (occlusion_host::common::row(h) as u32, r.slot))
            .collect();
        let renderer_of_row: HashMap<u32, &Renderer> = self
            .handles
            .iter()
            .zip(&self.renderers)
            .map(|(&h, r)| (occlusion_host::common::row(h) as u32, r))
            .collect();
        // The slots each view's cull keeps: a bit is set only for a drawable the cull kept.
        let mut kept: Vec<BTreeSet<u32>> = vec![BTreeSet::new(); self.expected.len()];
        for (&h, r) in self.handles.iter().zip(&self.renderers) {
            let row = occlusion_host::common::row(h);
            let vis: u32 = occlusion_host::common::read(
                &mut self.host.core,
                1,
                Drawable::vis_mask.index(),
                row,
            );
            for (v, set) in kept.iter_mut().enumerate() {
                if vis & (1 << v) != 0 {
                    set.insert(r.slot);
                }
            }
        }
        for (v, (expected, hid)) in self.expected.iter().enumerate() {
            let hid: &BTreeSet<u32> = &hid.intersection(&kept[v]).copied().collect();
            let at = format!("{} frame {} view {}", self.name, self.frame, v);
            let occluders = self.host.occluders(v as u32);
            let occluded = self.host.occluded(v as u32);
            let slots: BTreeSet<u32> = occluded.iter().map(|row| slot_of_row[row]).collect();
            match expected {
                Expected::Skip => {
                    assert!(
                        occluders.is_empty() && occluded.is_empty(),
                        "{at}: the pass did not run the view; the stage drew {occluders:?} and hid {occluded:?}"
                    );
                }
                Expected::Ran {
                    occluders: count,
                    triangles,
                    culled,
                } => {
                    assert_eq!(
                        occluders.len() as u32,
                        *count,
                        "{at}: occluders {occluders:?}"
                    );
                    let sum: u32 = occluders
                        .iter()
                        .map(|row| {
                            renderer_of_row[row]
                                .geometries
                                .iter()
                                .map(|g| self.triangles[g])
                                .sum::<u32>()
                        })
                        .sum();
                    assert_eq!(sum, *triangles, "{at}: occluder triangles");
                    assert_eq!(&slots, hid, "{at}: the slots occluded");
                    let groups: BTreeSet<u32> = occluded
                        .iter()
                        .map(|row| {
                            let r = renderer_of_row[row];
                            if r.group != 0 {
                                r.group
                            } else {
                                1_000_000 + r.slot
                            }
                        })
                        .collect();
                    // the groups the pass hid, less those of which the cull kept no drawable
                    let expected_groups: BTreeSet<u32> = self
                        .renderers
                        .iter()
                        .filter(|r| hid.contains(&r.slot))
                        .map(|r| {
                            if r.group != 0 {
                                r.group
                            } else {
                                1_000_000 + r.slot
                            }
                        })
                        .collect();
                    assert!(expected_groups.len() as u32 <= *culled);
                    assert_eq!(groups, expected_groups, "{at}: the groups hidden");
                }
            }
            self.checked += 1;
            self.occluded += occluded.len() as u32;
        }
    }
}

#[test]
fn the_stage_occludes_what_the_typescript_pass_occludes() {
    let mut replay: Option<Replay> = None;
    let mut scenes = 0;
    // a geometry being read: its id, diagonal, positions, indices and errors (its neighbours end it)
    type Reading = (u32, f64, Vec<f32>, Vec<u32>, Vec<f32>);
    let mut geometry: Option<Reading> = None;
    let mut total = 0;
    let mut hidden = 0;
    for line in VECTORS.lines() {
        let w: Vec<&str> = line.split_ascii_whitespace().collect();
        let Some(&head) = w.first() else { continue };
        match head {
            "scene" => {
                if let Some(r) = replay.take() {
                    total += r.checked;
                    hidden += r.occluded;
                }
                scenes += 1;
                let buffer = match num(w[2]) {
                    0 => Buffer::Off,
                    1 => Buffer::Low,
                    _ => Buffer::High,
                };
                let mut host = Host::new(capacities(64, 4, num(w[5])), true);
                host.tier(OcclusionTier {
                    buffer,
                    budget: num(w[3]),
                    views: num(w[4]),
                });
                replay = Some(Replay {
                    host,
                    renderers: Vec::new(),
                    handles: Vec::new(),
                    triangles: HashMap::new(),
                    name: w[1].to_string(),
                    frame: 0,
                    views: 0,
                    worlds: Vec::new(),
                    expected: Vec::new(),
                    checked: 0,
                    occluded: 0,
                });
            }
            "geometry" => {
                geometry = Some((num(w[1]), f64_of(w[2]), Vec::new(), Vec::new(), Vec::new()));
            }
            "pos" => geometry.as_mut().unwrap().2 = w[1..].iter().map(|x| f32_of(x)).collect(),
            "idx" => geometry.as_mut().unwrap().3 = w[1..].iter().map(|x| num(x)).collect(),
            "err" => geometry.as_mut().unwrap().4 = w[1..].iter().map(|x| f32_of(x)).collect(),
            "nbr" => {
                let (id, diagonal, positions, indices, errors) = geometry.take().unwrap();
                let neighbors: Vec<u32> = w[1..].iter().map(|x| num(x)).collect();
                let r = replay.as_mut().unwrap();
                r.triangles.insert(id, errors.len() as u32);
                r.host
                    .geometry(id, &positions, &indices, &errors, &neighbors, diagonal);
            }
            "renderer" => {
                let r = replay.as_mut().unwrap();
                assert_eq!(num(w[1]) as usize, r.renderers.len() + 1);
                let mut local = [0f32; 6];
                for (k, x) in w[6..12].iter().enumerate() {
                    local[k] = f32_of(x);
                }
                r.renderers.push(Renderer {
                    slot: num(w[2]),
                    group: num(w[3]),
                    role: num(w[4]) as u8,
                    opaque: num(w[5]) == 1,
                    local,
                    geometries: w[12..].iter().map(|x| num(x)).collect(),
                });
            }
            "frame" => {
                let r = replay.as_mut().unwrap();
                r.frame = num(w[1]);
                r.views = num(w[2]) as u16;
                r.worlds = vec![[0.0; 16]; r.renderers.len()];
                r.expected.clear();
            }
            "world" => {
                let r = replay.as_mut().unwrap();
                let k = num(w[1]) as usize - 1;
                for (j, x) in w[2..18].iter().enumerate() {
                    r.worlds[k][j] = f32_of(x);
                }
                if k + 1 == r.renderers.len() {
                    r.start_frame();
                }
            }
            "view" => {
                let r = replay.as_mut().unwrap();
                let view = num(w[1]) as usize;
                let d: Vec<f64> = w[5..12].iter().map(|x| f64_of(x)).collect();
                let mut matrix = [0f32; 16];
                let mut planes = [0f32; 24];
                for j in 0..16 {
                    matrix[j] = f32_of(w[12 + j]);
                }
                for j in 0..24 {
                    planes[j] = f32_of(w[28 + j]);
                }
                r.host.view(
                    view,
                    num(w[2]),
                    num(w[3]) as u8,
                    matrix,
                    planes,
                    OcclusionView {
                        occlude: num(w[4]) == 1,
                        eye: [d[0], d[1], d[2]],
                        near: d[3],
                        far: d[4],
                        sx: d[5],
                        sy: d[6],
                    },
                );
            }
            "input" => {
                let r = replay.as_mut().unwrap();
                r.host.input(
                    num(w[1]) as usize,
                    num(w[2]),
                    num(w[3]) as u8,
                    num(w[4]) as u8,
                );
            }
            "ran" => {
                let r = replay.as_mut().unwrap();
                r.expected.push((
                    Expected::Ran {
                        occluders: num(w[2]),
                        triangles: num(w[3]),
                        culled: num(w[4]),
                    },
                    BTreeSet::new(),
                ));
            }
            "skip" => replay
                .as_mut()
                .unwrap()
                .expected
                .push((Expected::Skip, BTreeSet::new())),
            "hid" => {
                let r = replay.as_mut().unwrap();
                r.expected.last_mut().unwrap().1 = w[2..].iter().map(|x| num(x)).collect();
            }
            "end" => replay.as_mut().unwrap().check(),
            other => panic!("unknown record {other}"),
        }
    }
    if let Some(r) = replay {
        total += r.checked;
        hidden += r.occluded;
    }
    assert!(hidden > 300, "drawables found occluded: {hidden}");
    assert_eq!(scenes, 3);
    // every view of every frame: two scenes of 5 frames of 4 views, and 83 views of the third
    assert_eq!(total, 123, "views checked");
}
