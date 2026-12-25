//! The local lights' caster lists equal the TypeScript (task C18). `native/render/testdata/casters/local.vectors.txt`
//! holds, for seeded scenes, each shadowed point and spot light's face lists as the real `localShadowFrame` (its reach
//! planes), `ScriptCasterCore` (ADR 0739's rule) and `wantedState` give them (written by `local.vectors.ts` beside it,
//! whose header gives the format). Each scene is written into the core as the host's writers write it: the light rows,
//! one batch a vectors batch and one drawable a caster in the casters pass's order (a box of half-size `H`: the unit
//! cube scaled and placed), a mover skinned and a clustered one flagged so. A frame is planned with the light stage and
//! the local lists on, and every face list must be the vectors', instance for instance: the casters pass's `I`-th
//! instance is stream entry `I`, since no view pass comes before it.
//!
//! The core's boxes are the cull stage's, rounded outwards (R47), so they hold the TypeScript's: a box within a few
//! millionths of a metre of a face's slack could be kept by the core alone. None of the vectors' boxes is.

mod casters_host;

use casters_host::cull_host::common::row;
use casters_host::cull_host::{cube, translation};
use casters_host::{capacities, Host};
use render_abi::drawable_flags;
use render_abi::tables::pass_which;
use render_core::{casters, lights};

const VECTORS: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../testdata/casters/local.vectors.txt"
);

fn f(s: &str) -> f32 {
    f32::from_bits(u32::from_str_radix(s, 16).unwrap())
}

fn n(s: &str) -> u32 {
    s.parse().unwrap()
}

#[derive(Default)]
struct Case {
    name: String,
    quality: u8,
    lights: Vec<Vec<String>>,
    casters: Vec<Vec<String>>,
    /// Light row, face, which, instances.
    faces: Vec<(u32, u8, u8, Vec<u32>)>,
}

fn cases() -> Vec<Case> {
    let text = std::fs::read_to_string(VECTORS).expect("the local caster vectors");
    let mut out = Vec::new();
    let mut case = Case::default();
    for line in text.lines() {
        let w: Vec<&str> = line.split_whitespace().collect();
        let Some(&head) = w.first() else { continue };
        let own = || w[1..].iter().map(|s| s.to_string()).collect::<Vec<_>>();
        match head {
            "case" => {
                case = Case {
                    name: w[1].into(),
                    quality: w[2].parse().unwrap(),
                    ..Case::default()
                }
            }
            "light" => case.lights.push(own()),
            "caster" => case.casters.push(own()),
            "face" => {
                let count = n(w[4]) as usize;
                let list: Vec<u32> = w[5..].iter().map(|s| n(s)).collect();
                assert_eq!(list.len(), count);
                case.faces
                    .push((n(w[1]), w[2].parse().unwrap(), w[3].parse().unwrap(), list));
            }
            "end" => out.push(std::mem::take(&mut case)),
            other => panic!("unknown record {other}"),
        }
    }
    out
}

/// Writes the case into a fresh core and plans one frame with the light stage and the local lists on.
fn run(case: &Case) -> Host {
    let batches = case.casters.iter().map(|c| n(&c[1]) + 1).max().unwrap_or(1);
    let count = case.casters.len() as u32;
    let mut caps = capacities(count.max(1), batches, count.max(1), 64 * 1024, 64 * 1024);
    caps.lights = case.lights.len() as u32 + 2;
    let mut host = Host::new(caps);
    host.shadow_quality = case.quality;
    lights::set_lighting(&mut host.core.lights, true);
    casters::set_local_casters(&mut host.core.casters, true);
    host.begin();
    for l in &case.lights {
        let s: Vec<&str> = l.iter().map(String::as_str).collect();
        let handle = host.light(
            s[1].parse().unwrap(),
            s[2].parse().unwrap(),
            n(s[3]),
            [f(s[6]), f(s[7]), f(s[8]), f(s[9])],
            [f(s[10]), f(s[11]), f(s[12]), 0.0],
            f(s[13]),
        );
        assert_eq!(
            row(handle) as u32,
            n(s[0]),
            "{}: light rows in order",
            case.name
        );
        assert!(casters::set_local_light(
            &mut host.core.casters,
            n(s[0]),
            s[4].parse().unwrap(),
            n(s[5]),
        ));
    }
    let made: Vec<u32> = (0..batches).map(|_| host.plain_batch(cube(1.0))).collect();
    for c in &case.casters {
        let s: Vec<&str> = c.iter().map(String::as_str).collect();
        let h = f(s[5]);
        let mut world = translation(f(s[2]), f(s[3]), f(s[4]));
        world[0] = h;
        world[5] = h;
        world[10] = h;
        let mut flags = 0;
        if s[6] == "1" {
            flags |= drawable_flags::SKINNED;
        }
        if s[7] == "1" {
            flags |= drawable_flags::CLUSTERED;
        }
        host.caster(made[n(s[1]) as usize], world, flags);
    }
    host.lit_run();
    host
}

#[test]
fn every_face_list_is_the_typescripts_instance_for_instance() {
    let cases = cases();
    assert!(cases.len() >= 12, "the vectors hold {} cases", cases.len());
    let mut lists = 0;
    let mut instances = 0;
    for case in &cases {
        let name = &case.name;
        let host = run(case);
        let out = host.core.frame.casters;
        assert!(!out.truncated, "{name}: nothing is left out");
        let got = host.local();
        assert_eq!(
            got.len(),
            case.faces.len(),
            "{name}: the face lists: {:?}",
            got.iter()
                .map(|g| (g.0.light, g.0.face, g.0.which))
                .collect::<Vec<_>>()
        );
        let lit: std::collections::BTreeSet<u32> = case.faces.iter().map(|f| f.0).collect();
        assert_eq!(
            out.local.lights as usize,
            lit.len(),
            "{name}: lights listed"
        );
        for ((face, ranges, entries), (light, at, which, want)) in got.iter().zip(&case.faces) {
            assert_eq!(
                (face.light, face.face, face.which),
                (*light, *at, *which),
                "{name}: which list"
            );
            assert_eq!(
                entries, want,
                "{name}: light {light} face {at} which {which}"
            );
            // one range a batch, in batch order, covering the entries in turn
            let mut next = face.first_entry;
            for r in ranges {
                assert_eq!(r.first, next, "{name}: ranges in turn");
                next += r.count;
            }
            assert_eq!(next, face.first_entry + face.entries);
            lists += 1;
            instances += want.len();
        }
    }
    println!(
        "{} cases, {lists} face lists, {instances} instances",
        cases.len()
    );
    assert!(instances > 1000);
}

#[test]
fn a_split_lights_two_lists_are_its_whole() {
    // each split face's still and moving lists are the instances an unsplit face takes, divided
    let case = cases()
        .into_iter()
        .find(|c| c.name == "still_and_moving")
        .unwrap();
    let mut whole = Case {
        name: "whole".into(),
        quality: case.quality,
        lights: case.lights.clone(),
        casters: case.casters.clone(),
        faces: Vec::new(),
    };
    for l in &mut whole.lights {
        l[4] = "0".into();
    }
    let split = run(&case).local();
    let all = run(&whole).local();
    for (face, _, entries) in all.iter().filter(|g| g.0.light == 1) {
        assert_eq!(face.which, pass_which::ALL);
        let parts: Vec<u32> = split
            .iter()
            .filter(|g| g.0.light == 1 && g.0.face == face.face)
            .flat_map(|g| g.2.clone())
            .collect();
        let mut sorted = parts.clone();
        sorted.sort_unstable();
        assert_eq!(&sorted, entries, "face {}", face.face);
    }
}
