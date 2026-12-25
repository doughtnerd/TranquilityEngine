//! Task C5's acceptance, naga's half: what the composer gives is WGSL naga parses and validates. Of the boot spike's 23
//! files (`tests/spike.rs`), the 21 good ones pass; `bad-type` composes (the composer checks structure, not types) and
//! naga refuses it; `bad-syntax` never reaches naga, the composer refuses it. naga is the workspace's pinned one, the
//! one wgpu builds on, and a test dependency only.

use std::path::PathBuf;

use naga::valid::{Capabilities, ValidationFlags, Validator};
use render_shader::{compose, NoIncludes};

fn spike_files() -> Vec<(String, String)> {
    let dir =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../testdata/shaders/vectors/spike");
    let mut files: Vec<(String, String)> = std::fs::read_dir(dir)
        .expect("the spike's files (node native/render/testdata/shaders/write-spike.mjs)")
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|e| e == "wgsl"))
        .map(|path| {
            let stem = path.file_stem().unwrap().to_str().unwrap().to_owned();
            (
                format!("spike/{stem}"),
                std::fs::read_to_string(&path).unwrap(),
            )
        })
        .collect();
    files.sort();
    files
}

/// Parse, then validate with every check and every capability on.
fn naga_accepts(text: &str) -> Result<(), String> {
    let module = naga::front::wgsl::parse_str(text).map_err(|e| e.emit_to_string(text))?;
    Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(&module)
        .map(|_| ())
        .map_err(|e| format!("{e:?}"))
}

#[test]
fn naga_accepts_the_twenty_one_good_files_as_composed() {
    let mut passed = 0;
    for (name, text) in spike_files() {
        if name == "spike/bad-syntax" || name == "spike/bad-type" {
            continue;
        }
        let composed = compose(&name, &text, &[], &NoIncludes).unwrap_or_else(|e| panic!("{e}"));
        naga_accepts(composed.text()).unwrap_or_else(|e| panic!("{name}: {e}"));
        passed += 1;
    }
    assert_eq!(passed, 21);
}

#[test]
fn naga_refuses_the_type_error_the_composer_lets_through() {
    let (name, text) = spike_files()
        .into_iter()
        .find(|(n, _)| n == "spike/bad-type")
        .unwrap();
    let composed =
        compose(&name, &text, &[], &NoIncludes).expect("the composer checks structure, not types");
    assert!(naga_accepts(composed.text()).is_err());
}

#[test]
fn the_syntax_error_never_reaches_naga() {
    let (name, text) = spike_files()
        .into_iter()
        .find(|(n, _)| n == "spike/bad-syntax")
        .unwrap();
    assert!(compose(&name, &text, &[], &NoIncludes).is_err());
}
