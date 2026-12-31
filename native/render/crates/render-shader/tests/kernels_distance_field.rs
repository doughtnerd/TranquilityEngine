//! The distance field's merge kernel run with naga's constant evaluator (CM4 task D8c1; `kernel_eval/mod.rs`): how far a
//! point is from each thing of a small scene, against the TypeScript's rules
//! (`native/render/testdata/distance_field/distances.vectors.ts`, which says the scene).
//!
//! Not run: `main`, whose lists are made with `atomicAdd` between barriers, which no constant evaluator follows. What it
//! does with the distances (the least of the bricks' instances, and which of them it looks at) is `mergeRules.ts`' culls,
//! whose own tests are in TypeScript.

mod kernel_eval;

use std::rc::Rc;

use kernel_eval::{cases, word, Evaluator, Read};

const TEXT: &str = include_str!("../../render-core/src/kernels/field.wgsl");
const VECTORS: &str = include_str!("../../../testdata/distance_field/distances.vectors.txt");
/// The bindings of the atlas' pages, and a page's texels a side.
const PAGE_0: u32 = 10;
const PAGE: f32 = 256.0;
/// The texels of its corner the vectors have, a side each.
const CORNER: [usize; 3] = [48, 12, 12];

/// The text with each `switch` whose cases return written as the `if`s it is: the evaluator follows no `switch`.
fn without_switches(text: &str) -> String {
    let mut out = String::new();
    let mut of: Option<&str> = None;
    for line in text.lines() {
        let own = line.trim();
        if let Some(value) = own.strip_prefix("switch ") {
            of = Some(value.trim_end_matches(" {"));
            continue;
        }
        match of {
            Some(value) if own.starts_with("case ") => {
                let (label, body) = own["case ".len()..].split_once(':').expect("a case and its body");
                assert!(body.trim_start().starts_with("{ return"), "a case that does not return: {own}");
                out.push_str(&format!("if ({value} == {label}) {body}\n"));
            }
            Some(_) if own.starts_with("default:") => out.push_str(&own["default:".len()..]),
            Some(_) if own == "}" => of = None,
            _ => {
                out.push_str(line);
                out.push('\n');
            }
        }
    }
    out
}

/// A linear read of the first page, whose corner is `bytes`.
fn sample(bytes: &[u32], read: &Read) -> f32 {
    assert_eq!(read.binding, PAGE_0, "the scene's meshes are in the first page");
    let at: [f32; 3] = core::array::from_fn(|k| f32::from_bits(read.at[k]) * PAGE - 0.5);
    let mut sum = 0.0;
    for corner in 0..8usize {
        let (mut weight, mut index, mut stride) = (1.0, 0, 1);
        for (k, at) in at.iter().enumerate() {
            let (low, high) = (at.floor(), corner >> k & 1);
            let part = at - low;
            weight *= if high == 1 { part } else { 1.0 - part };
            index += (low as usize + high) * stride;
            stride *= CORNER[k];
        }
        if weight > 0.0 {
            sum += weight * bytes[index] as f32 / 255.0;
        }
    }
    sum
}

#[test]
fn a_point_is_as_far_from_each_thing_as_the_rules_say() {
    let text = without_switches(TEXT);
    let (mut asked, mut inside, mut kinds) = (0, 0, std::collections::BTreeSet::new());
    for case in cases(VECTORS) {
        let module = Evaluator::new(&text);
        let instances = &case.bound.iter().find(|(name, _)| name == "instances").expect("its rows").1;
        for call in &case.asked {
            let mut fresh = module.again();
            for (name, words) in &case.bound {
                if name == "atlas_page" {
                    let bytes = Rc::new(words.clone());
                    fresh.textures(move |read| [sample(&bytes, read).to_bits(), 0, 0, 0]);
                } else {
                    fresh.bind(name, words.clone());
                }
            }
            let got = f32::from_bits(word(fresh.call(&call.function, &call.arguments)[0]));
            let want = f32::from_bits(call.answer[0]);
            assert!((got - want).abs() <= 2e-4 * want.abs().max(1.0), "{} {:x?}: {got}, not {want}", call.function, call.arguments);
            kinds.insert(instances[call.arguments[0] as usize * 24 + 20] >> 28);
            asked += 1;
            inside += usize::from(got < 0.0);
        }
    }
    assert_eq!(kinds.len(), 9, "every kind of source: {kinds:?}");
    assert!(asked > 300 && inside > 20, "{asked} asked, {inside} of them inside");
}
