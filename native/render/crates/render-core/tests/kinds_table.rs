//! The engine's table of kinds (`passes::kinds::BuiltIn`) against the three numberings a kind's module has (CM3's
//! seam S0e): its **key kind** (`Kind::KEY`, reserved by name in `kinds::key`), its **range of pipeline keys**
//! (`Kind::KEYS`, a `pipeline::keys::Pass`) and its **pass name** (`Kind::PASS_NAME`, the layout's
//! `PASS_NAME_*`, which the host reads back as `core / <name>`). Nothing but this ties them: each is a number in
//! another file, and a kind that took its neighbour's would draw with the wrong chunks, answer for the wrong keys
//! or be timed under the wrong name.
//!
//! The table is walked by its type, so a kind added to `BuiltIn` is checked without a line here.

use render_abi::tables::{pass_name, CONSTS};
use render_core::passes::kinds::{key, And, BuiltIn, End, Kind};
use render_core::passes::CORE_FRAME;
use render_core::pipeline::keys::{self, Pass};

/// The kinds of draws alone, one line each: a key kind of their own (their chunks fill a pipeline's hooks) and no
/// pass, no pass name and no range of pipeline keys (their draws go to the frame's record-drawing passes; the passes
/// they need are another kind's).
const DRAWS_ALONE: [&str; 3] = [
    "crowdAnimated", // D8c′: the vertex-animated tier; its passes are `crowds`'
    "crowdCards",    // D8c′: the impostor cards; its passes are `crowds`'
    "impostors",     // D14: a model's impostor cards; no pass of its own (its line is seam S0i's)
];

/// What a kind states of itself.
#[derive(Clone, Copy, Debug)]
struct Stated {
    name: &'static str,
    key: u8,
    keys: Option<u8>,
    pass_name: u32,
}

/// A table of kinds, listed.
trait Listed {
    fn list(out: &mut Vec<Stated>);
}

impl Listed for End {
    fn list(_out: &mut Vec<Stated>) {}
}

impl<K: Kind, Rest: Listed> Listed for And<K, Rest> {
    fn list(out: &mut Vec<Stated>) {
        out.push(Stated {
            name: K::NAME,
            key: K::KEY,
            keys: K::KEYS,
            pass_name: K::PASS_NAME,
        });
        Rest::list(out);
    }
}

fn built_in() -> Vec<Stated> {
    let mut kinds = Vec::new();
    <BuiltIn as Listed>::list(&mut kinds);
    kinds
}

/// `name` (camel case, as a pass's is) in the layout's constant case: `clusterShadowCull` is `CLUSTER_SHADOW_CULL`.
fn constant_case(name: &str) -> String {
    let mut out = String::new();
    for letter in name.chars() {
        if letter.is_ascii_uppercase() {
            out.push('_');
        }
        out.push(letter.to_ascii_uppercase());
    }
    out
}

#[test]
fn every_kind_has_the_key_kind_reserved_under_its_name_and_no_two_share_one() {
    let kinds = built_in();
    assert!(kinds.len() >= 13, "the engine's kinds");
    for (at, kind) in kinds.iter().enumerate() {
        for other in &kinds[..at] {
            assert_ne!(other.name, kind.name, "two kinds of one name");
            if kind.key != key::MESH {
                assert_ne!(other.key, kind.key, "{} and {}", other.name, kind.name);
            }
        }
        if kind.key == key::MESH {
            // the plain mesh template: no number of its own, no pass, no pipeline of its own
            assert_eq!((kind.keys, kind.pass_name), (None, 0), "{}", kind.name);
            continue;
        }
        let reserved = key::RESERVED
            .iter()
            .find(|(name, _)| *name == kind.name)
            .unwrap_or_else(|| panic!("{}: no key kind is reserved under its name", kind.name));
        assert_eq!(kind.key, reserved.1, "{}", kind.name);
        assert!(kind.key < key::OUTSIDE_FIRST, "{}", kind.name);
    }
    // the reservations: each number once, the mesh template's first
    assert_eq!(key::RESERVED[0], ("mesh", key::MESH));
    for (at, (name, number)) in key::RESERVED.iter().enumerate() {
        for (other, taken) in &key::RESERVED[..at] {
            assert!(other != name && taken != number, "{name}");
        }
    }
}

#[test]
fn a_kinds_key_range_and_pass_name_are_its_modules_in_the_keys_table_and_in_the_layout() {
    let kinds = built_in();
    let mut ranges = Vec::new();
    let mut names = Vec::new();
    for name in DRAWS_ALONE {
        assert!(kinds.iter().any(|kind| kind.name == name), "{name}: not in the table");
    }
    for kind in kinds.iter().filter(|kind| kind.key != key::MESH) {
        if DRAWS_ALONE.contains(&kind.name) {
            // draws alone: nothing of a pass
            assert_eq!((kind.keys, kind.pass_name), (None, 0), "{}", kind.name);
            continue;
        }
        // its range of pipeline keys: the one `pipeline::keys` gives the module of its name, and no pass module's
        let id = kind
            .keys
            .unwrap_or_else(|| panic!("{}: no key range", kind.name));
        let pass = Pass::from_id(id).unwrap_or_else(|| panic!("{}: range {id}", kind.name));
        assert_eq!(pass.name(), kind.name, "range {id}");
        assert!(!CORE_FRAME.contains(&pass) && pass != Pass::Cascades, "{}", kind.name);
        assert!(!ranges.contains(&id), "{}: a range two kinds answer for", kind.name);
        ranges.push(id);

        // its pass name: the layout's constant of its name, which the host reads back as `core / <name>`
        let constant = format!("PASS_NAME_{}", constant_case(kind.name));
        let held = CONSTS
            .iter()
            .find(|held| held.name == constant)
            .unwrap_or_else(|| panic!("{}: the layout has no {constant}", kind.name));
        assert_eq!(held.value, kind.pass_name, "{constant}");
        assert!(
            held.doc.contains(&format!("(`core / {}`)", kind.name)),
            "{constant}: {}",
            held.doc
        );
        assert!(!names.contains(&kind.pass_name), "{constant}");
        names.push(kind.pass_name);
    }
    // and the other way: every range past the pass modules' and every pass name of the kinds' has its kind
    // (the volumetric fog, the fog and the sky with its clouds are lit by the colour pass's group, which a kind has not:
    // `passes/froxels`, `passes/fog`, `passes/sky`; and the many lights and global illumination decide who lights what in it: `passes/many_lights`,
    // `passes/global_illumination`; the temporal anti-aliasing stands between the colour pass and the tone map: `passes/temporal`)
    for pass in keys::PASSES {
        if matches!(pass, Pass::Cascades | Pass::VolumetricFog | Pass::ManyLights | Pass::GlobalIllumination | Pass::Fog | Pass::Sky | Pass::Clouds | Pass::Temporal) || CORE_FRAME.contains(&pass) {
            continue;
        }
        assert!(ranges.contains(&pass.id()), "{}: a range no kind answers for", pass.name());
    }
    let of_kinds = |name: u32| (pass_name::SKIN..=pass_name::CONTACT_SHADOWS).contains(&name) || matches!(name, pass_name::VIRTUAL_SHADOWS | pass_name::DISTANCE_FIELD);
    for name in (pass_name::SKIN..=pass_name::DISTANCE_FIELD).filter(|&name| of_kinds(name)) {
        assert!(names.contains(&name), "pass name {name}: no kind is timed under it");
    }
    assert_eq!(
        CONSTS
            .iter()
            .filter(|held| held.name.starts_with("PASS_NAME_") && of_kinds(held.value))
            .count(),
        names.len(),
        "a pass name of the layout's past the kinds' last"
    );
}
