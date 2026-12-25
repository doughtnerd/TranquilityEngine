//! The LOD stage (task B4) equals the TypeScript: every scene of `native/render/testdata/lod/vectors.txt` (written by
//! `write-vectors.mjs` from `visibility/select.ts`) is played through a core that selects, frame by frame, and each
//! view's level, outgoing level, fade (to the bit), caster level and flags for each drawable must be the file's.
//! The file's header says its format.

mod lod_host;

use lod_host::{capacities, Host, Seen};
use render_core::lod::{LodGroup, LodTier, LodView, MAX_LEVELS};

const VECTORS: &str = include_str!("../../../testdata/lod/vectors.txt");

/// A frame of the file: its edits, then its views and what each must see.
#[derive(Default)]
struct Frame {
    number: u32,
    time: f64,
    edits: Vec<(u32, LodGroup)>,
    forgets: Vec<u32>,
    views: Vec<(u32, bool, LodView, f64)>,
    expect: Vec<Vec<Seen>>,
}

struct Scene {
    name: String,
    groups: Vec<LodGroup>,
    drawables: Vec<(u32, bool)>,
    tier: LodTier,
    frames: Vec<Frame>,
}

fn num<T: core::str::FromStr>(token: &str) -> T
where
    T::Err: core::fmt::Debug,
{
    token.parse().unwrap_or_else(|e| panic!("{token}: {e:?}"))
}

fn group_of(tokens: &[&str]) -> (u32, LodGroup) {
    let row = num(tokens[1]);
    let count: usize = num(tokens[9]);
    let mut heights = [0.0; MAX_LEVELS];
    for (i, h) in heights.iter_mut().take(count).enumerate() {
        *h = num::<f64>(tokens[10 + i]) as f32;
    }
    let f = |i: usize| num::<f64>(tokens[i]) as f32;
    (
        row,
        LodGroup {
            sphere: [f(2), f(3), f(4), f(5)],
            size: f(6),
            force_level: num(tokens[7]),
            fade_duration: f(8),
            count: count as u8,
            heights,
        },
    )
}

fn scenes() -> Vec<Scene> {
    let mut scenes = Vec::new();
    let mut scene: Option<Scene> = None;
    for line in VECTORS.lines() {
        let tokens: Vec<&str> = line.split_whitespace().collect();
        let Some(&head) = tokens.first() else {
            continue;
        };
        let s = scene.as_mut();
        match head {
            "#" => {}
            _ if head.starts_with('#') => {}
            "scene" => {
                scene = Some(Scene {
                    name: tokens[1].to_string(),
                    groups: Vec::new(),
                    drawables: Vec::new(),
                    tier: LodTier::default(),
                    frames: Vec::new(),
                })
            }
            "tier" => {
                s.unwrap().tier = LodTier {
                    lod_bias: num(tokens[1]),
                    first_level: num(tokens[2]),
                    shadow_distance: num(tokens[3]),
                    crossfade: tokens[4] == "1",
                }
            }
            "group" => {
                let s = s.unwrap();
                let (row, group) = group_of(&tokens);
                match s.frames.last_mut() {
                    Some(frame) => frame.edits.push((row, group)),
                    None => {
                        assert_eq!(row as usize, s.groups.len() + 1);
                        s.groups.push(group);
                    }
                }
            }
            "forget" => s
                .unwrap()
                .frames
                .last_mut()
                .unwrap()
                .forgets
                .push(num(tokens[1])),
            "drawable" => s
                .unwrap()
                .drawables
                .push((num(tokens[2]), tokens[3] == "1")),
            "frame" => s.unwrap().frames.push(Frame {
                number: num(tokens[1]),
                time: num(tokens[2]),
                ..Frame::default()
            }),
            "view" => {
                let frame = s.unwrap().frames.last_mut().unwrap();
                assert_eq!(num::<usize>(tokens[1]), frame.views.len());
                let view = LodView {
                    persistent: tokens[4] == "1",
                    orthographic: tokens[5] == "1",
                    fov_y: num(tokens[6]),
                    ortho_half_height: num(tokens[7]),
                    position: [num(tokens[8]), num(tokens[9]), num(tokens[10])],
                    level_offset: num(tokens[11]),
                    parent: num(tokens[12]),
                    preview_group: num(tokens[13]),
                    preview_level: num(tokens[14]),
                };
                frame
                    .views
                    .push((num(tokens[2]), tokens[3] == "1", view, f64::NAN));
            }
            "k" => {
                let frame = s.unwrap().frames.last_mut().unwrap();
                frame.views[num::<usize>(tokens[1])].3 = num(tokens[2]);
            }
            "expect" => {
                let frame = s.unwrap().frames.last_mut().unwrap();
                assert_eq!(num::<usize>(tokens[1]), frame.expect.len());
                let seen = tokens[2..]
                    .chunks(6)
                    .map(|t| Seen {
                        level: num(t[0]),
                        fade_level: num(t[1]),
                        fade_bits: num(t[2]),
                        caster: num(t[3]),
                        fading: t[4] == "1",
                        changed: t[5] == "1",
                    })
                    .collect();
                frame.expect.push(seen);
            }
            "end" => scenes.push(scene.take().unwrap()),
            other => panic!("unknown line {other}"),
        }
    }
    assert!(scene.is_none(), "a scene without its end");
    scenes
}

/// The height scale the TypeScript used, which the core derives the same way (`bias / (2 tan(fovY / 2))`): the one
/// transcendental function of the selection, `libm::tan` against V8's.
fn height_scale(view: &LodView, tier: &LodTier) -> f64 {
    if view.orthographic {
        tier.lod_bias / (2.0 * view.ortho_half_height.max(1e-9))
    } else {
        tier.lod_bias / (2.0 * libm::tan(view.fov_y / 2.0))
    }
}

fn play(scene: &Scene) -> usize {
    let views = scene.frames.iter().map(|f| f.views.len()).max().unwrap() as u32;
    let mut host = Host::new(capacities(scene.drawables.len() as u32, views), true);
    host.tier(scene.tier);
    let mut handles = Vec::new();
    let mut checked = 0;
    for (index, frame) in scene.frames.iter().enumerate() {
        host.begin(frame.number, frame.views.len() as u16, frame.time);
        if index == 0 {
            for (row, group) in scene.groups.iter().enumerate() {
                host.group(row as u32 + 1, *group);
            }
            for &(group, casts) in &scene.drawables {
                handles.push(host.drawable(group, casts));
            }
        }
        for &(row, group) in &frame.edits {
            host.group(row, group);
        }
        for &row in &frame.forgets {
            host.forget(row);
        }
        for (v, &(key, casters, view, k)) in frame.views.iter().enumerate() {
            assert_eq!(
                height_scale(&view, &scene.tier).to_bits(),
                k.to_bits(),
                "{} frame {}: view {v}'s height scale",
                scene.name,
                frame.number
            );
            host.view(v, key, casters, view);
        }
        host.plan();
        let out = &host.core.frame.lod;
        assert_eq!(out.views, frame.views.len() as u32);
        let (mut culled, mut fades) = (0, 0);
        for (v, expect) in frame.expect.iter().enumerate() {
            for (i, want) in expect.iter().enumerate() {
                let got = host.seen(v as u32, handles[i]);
                assert_eq!(
                    got, *want,
                    "{} frame {} view {v} drawable {i}",
                    scene.name, frame.number
                );
                culled += u32::from(want.level == 255);
                fades += u32::from(want.fading);
                checked += 1;
            }
        }
        let out = &host.core.frame.lod;
        assert_eq!(
            (out.lod_culled, out.fades),
            (culled, fades),
            "{} frame {}: the counts",
            scene.name,
            frame.number
        );
    }
    checked
}

#[test]
fn the_core_equals_the_typescript_vectors() {
    let scenes = scenes();
    let names: Vec<&str> = scenes.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(
        names,
        [
            "thresholds_both_ways",
            "on_a_threshold",
            "crossfades",
            "crossfade_off",
            "several_views",
            "level_counts",
            "casters",
            "state",
            "seeded",
            "precision"
        ]
    );
    let mut checked = 0;
    for scene in &scenes {
        checked += play(scene);
    }
    assert!(checked > 10_000, "{checked} values checked");
}
