//! The cull stage equals the TypeScript visibility pass (ADR 0827 section 10.1, task B13).
//! `native/render/testdata/cull/cull.vectors.txt` holds, for seeded scenes, what the real `transformAabb`, `makeView`
//! and `ScriptCasterCore.cull` give (written by `cull.vectors.ts` beside it, whose header gives the format). Each scene
//! is written into the core's tables as the host's writers write them, a frame is planned, and `world_bounds` and
//! `vis_mask` are held to the equality rule at the top of `src/cull/mod.rs` (the same rule
//! `src/engine/render/core/cullOracle.test.ts` holds the built module to, live):
//!
//! - **Bounds.** The core's box contains TypeScript's and is larger by at most `2^-19 * S` a face, `S` the size of
//!   the terms its bounds sum. The pad lanes are `+0`.
//! - **Cull, identical:** every row TypeScript keeps in a view has that view's bit. No bit is set for a view the frame
//!   does not have.
//! - **Cull, allowed to differ, one way only:** the core may keep a row TypeScript culls only when TypeScript's value
//!   `s + 1e-3` is above `-delta` for every plane (the band): about 2 millionths of the scene's size.

mod cull_host;

use cull_host::{host_of, Vectors};

/// `casterCulling.ts`'s slack.
const SLACK: f64 = 1e-3;

const TEXT: &str = include_str!("../../../testdata/cull/cull.vectors.txt");

struct Case {
    name: String,
    vectors: Vectors,
    /// TypeScript's world box a drawable: min `x, y, z`, then max.
    boxes: Vec<[f32; 6]>,
    /// By view: `true` where `ScriptCasterCore.cull` keeps the drawable.
    inside: Vec<Vec<bool>>,
}

fn floats<const N: usize>(words: &mut std::str::SplitWhitespace<'_>) -> [f32; N] {
    let mut out = [0.0; N];
    for slot in out.iter_mut() {
        *slot = f32::from_bits(u32::from_str_radix(words.next().unwrap(), 16).unwrap());
    }
    out
}

fn cases() -> Vec<Case> {
    let mut cases = Vec::new();
    let mut current: Option<Case> = None;
    for line in TEXT.lines() {
        let mut words = line.split_whitespace();
        let Some(kind) = words.next() else { continue };
        match kind {
            "case" => {
                current = Some(Case {
                    name: words.next().unwrap().to_string(),
                    vectors: Vectors {
                        locals: Vec::new(),
                        mesh_of: Vec::new(),
                        worlds: Vec::new(),
                        views: Vec::new(),
                    },
                    boxes: Vec::new(),
                    inside: Vec::new(),
                });
            }
            "mesh" => {
                let case = current.as_mut().unwrap();
                words.next();
                case.vectors.locals.push(floats::<6>(&mut words));
            }
            "draw" => {
                let case = current.as_mut().unwrap();
                words.next();
                case.vectors
                    .mesh_of
                    .push(words.next().unwrap().parse().unwrap());
                case.vectors.worlds.push(floats::<16>(&mut words));
            }
            "view" => {
                let case = current.as_mut().unwrap();
                words.next();
                case.vectors.views.push(floats::<24>(&mut words));
            }
            "box" => {
                let case = current.as_mut().unwrap();
                words.next();
                case.boxes.push(floats::<6>(&mut words));
            }
            "in" => {
                let case = current.as_mut().unwrap();
                words.next();
                case.inside
                    .push(words.next().unwrap().bytes().map(|b| b == b'1').collect());
            }
            "end" => cases.push(current.take().unwrap()),
            other => panic!("unknown record {other}"),
        }
    }
    cases
}

#[test]
fn the_cull_holds_to_the_typescripts_rule_over_every_vector_scene() {
    let cases = cases();
    assert_eq!(
        cases.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
        ["adr-0739-scene", "kilometres", "plane-edges"]
    );
    for case in &cases {
        let v = &case.vectors;
        let draws = v.worlds.len();
        assert_eq!(case.boxes.len(), draws, "{}", case.name);
        assert_eq!(case.inside.len(), v.views.len(), "{}", case.name);
        let (mut host, handles, _meshes) = host_of(v);
        host.plan();

        let (mut inside, mut outside, mut kept_by_hair) = (0usize, 0usize, 0usize);
        let mut broken: Vec<String> = Vec::new();
        let mut broke = |text: String| {
            if broken.len() < 5 {
                broken.push(text);
            }
        };
        #[allow(clippy::needless_range_loop)]
        for i in 0..draws {
            let local = &v.locals[v.mesh_of[i]];
            let m = &v.worlds[i];
            let ts = &case.boxes[i];
            let bounds = host.bounds(handles[i]);
            // S: the size of the terms each axis's bounds sum
            let mut size = [0f64; 3];
            for r in 0..3 {
                size[r] = f64::from(m[12 + r]).abs();
                for a in 0..3 {
                    size[r] += f64::from(m[a * 4 + r]).abs()
                        * ((f64::from(local[a]) + f64::from(local[3 + a])) / 2.0).abs()
                        + f64::from(m[a * 4 + r]).abs()
                            * ((f64::from(local[3 + a]) - f64::from(local[a])) / 2.0).abs();
                }
                let slack = size[r] / f64::from(1u32 << 19);
                let (min, max) = (f64::from(bounds[r]), f64::from(bounds[4 + r]));
                let (ts_min, ts_max) = (f64::from(ts[r]), f64::from(ts[3 + r]));
                if !(min <= ts_min && min >= ts_min - slack) {
                    broke(format!(
                        "{} row {i} axis {r}: min {min} against {ts_min}",
                        case.name
                    ));
                }
                if !(max >= ts_max && max <= ts_max + slack) {
                    broke(format!(
                        "{} row {i} axis {r}: max {max} against {ts_max}",
                        case.name
                    ));
                }
            }
            if bounds[3].to_bits() != 0 || bounds[7].to_bits() != 0 {
                broke(format!("{} row {i}: a pad lane is not +0", case.name));
            }
            let vis = host.vis(handles[i]);
            if v.views.len() < 32 && vis >> v.views.len() != 0 {
                broke(format!("{} row {i}: a bit of no view ({vis:b})", case.name));
            }
            for (q, planes) in v.views.iter().enumerate() {
                let here = vis & (1 << q) != 0;
                if case.inside[q][i] {
                    if !here {
                        broke(format!(
                            "{} row {i} view {q}: culled, and TypeScript keeps it",
                            case.name
                        ));
                    }
                    continue;
                }
                if !here {
                    continue;
                }
                // kept where TypeScript culls: only inside the band
                let (mut margin, mut normal) = (f64::INFINITY, 0f64);
                for p in planes.as_chunks::<4>().0 {
                    let (a, b, c, d) = (
                        f64::from(p[0]),
                        f64::from(p[1]),
                        f64::from(p[2]),
                        f64::from(p[3]),
                    );
                    let pick =
                        |k: usize, positive: bool| f64::from(ts[if positive { 3 + k } else { k }]);
                    let s = a * pick(0, a >= 0.0)
                        + b * pick(1, b >= 0.0)
                        + c * pick(2, c >= 0.0)
                        + d
                        + SLACK;
                    margin = margin.min(s);
                    normal = normal.max(a.abs()).max(b.abs()).max(c.abs());
                }
                let band = normal * (size[0] + size[1] + size[2]) / f64::from(1u32 << 19) + 1e-9;
                if margin < -band {
                    broke(format!(
                        "{} row {i} view {q}: kept at {margin}, outside the band of {band}",
                        case.name
                    ));
                }
                kept_by_hair += 1;
            }
            if vis != 0 {
                inside += 1;
            } else {
                outside += 1;
            }
        }
        assert!(broken.is_empty(), "{broken:#?}");
        // the scenes exercise the stage: rows in and rows out, in every view
        assert!(
            inside > 30 && outside > 30,
            "{}: {inside} in, {outside} out",
            case.name
        );
        for (q, view) in case.inside.iter().enumerate() {
            let kept = view.iter().filter(|&&k| k).count();
            assert!(
                kept >= 1 && kept < draws,
                "{} view {q}: {kept} kept",
                case.name
            );
        }
        if case.name == "plane-edges" {
            // 6 boxes a depth on each of a view's 6 planes (36 a plane, 216 a view); the depths run 0, 0.9, 1, 1.01 and
            // 1.5 mm, then 10 cm. The core keeps some TypeScript culls by a hair, and no box 10 cm out.
            assert!(
                kept_by_hair > 0,
                "no box was kept within TypeScript's slack"
            );
            for i in (5..draws).step_by(6) {
                let q = i / 216;
                assert_eq!(
                    host.vis(handles[i]) >> q & 1,
                    0,
                    "row {i} is 10 cm out of view {q}"
                );
            }
        } else {
            // the answers differ for next to no row: those within millimetres of a plane
            assert!(
                kept_by_hair <= draws / 40 + 2,
                "{}: {kept_by_hair}",
                case.name
            );
        }
    }
}
