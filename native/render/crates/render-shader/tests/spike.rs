//! Task C5's acceptance: the boot spike's 23 WGSL files (`spikes/render-core/boot/README.md` section 6: 20 generated
//! 1,518-line variants, the scene shader, two deliberately broken files) compose and pass the composer's check, and a
//! pack built from them loads back equal. The copies are in `native/render/testdata/shaders/vectors/spike/`, written
//! by `write-spike.mjs` beside them from the spike's own generator.
//!
//! naga is not a dependency of any crate of the workspace on the host, so "compile" here is the composer's own check;
//! naga's parse and validate of the same files is the test given in task C5's report, for the crate that takes naga.
//! Of the two broken files, `bad-syntax` fails the composer's check; `bad-type` (a type error) is naga's and Tint's to
//! refuse, and passes it.

use std::path::PathBuf;

use render_shader::{
    compose, slot_table_hash, text_hash, write_pack, ComposeErrorKind, NoIncludes, Pack,
    SourceLine, Stamp,
};

fn spike_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../testdata/shaders/vectors/spike")
}

/// The 23 files as `(name, text)`, the name being `spike/<file stem>`, in name order.
fn spike_files() -> Vec<(String, String)> {
    let mut files: Vec<(String, String)> = std::fs::read_dir(spike_dir())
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

const BROKEN: [&str; 2] = ["spike/bad-syntax", "spike/bad-type"];

#[test]
fn there_are_twenty_three() {
    let files = spike_files();
    assert_eq!(files.len(), 23);
    assert_eq!(
        files
            .iter()
            .filter(|(n, _)| n.starts_with("spike/variant-"))
            .count(),
        20
    );
    assert!(files.iter().any(|(n, _)| n == "spike/scene"));
    for broken in BROKEN {
        assert!(files.iter().any(|(n, _)| n == broken));
    }
}

#[test]
fn the_twenty_one_good_files_compose_unchanged_and_pass_the_check() {
    for (name, text) in spike_files()
        .iter()
        .filter(|(n, _)| !BROKEN.contains(&n.as_str()))
    {
        let c = compose(name, text, &[], &NoIncludes).unwrap_or_else(|e| panic!("{e}"));
        // No directive in them: composing gives the text back, normalised, each line ending in `\n`.
        let lf = text.replace("\r\n", "\n");
        let expected = if lf.ends_with('\n') {
            lf.clone()
        } else {
            format!("{lf}\n")
        };
        assert_eq!(c.text(), expected, "{name}");
        assert!(
            c.text().contains("@vertex fn vs") && c.text().contains("@fragment fn fs"),
            "{name}"
        );
        // The line map is the identity.
        let lines = c.text().lines().count() as u32;
        if name.starts_with("spike/variant-") {
            assert_eq!(lines, 1518, "{name}");
        }
        for line in [1, lines / 2, lines] {
            assert_eq!(
                c.source_line(line),
                Some(SourceLine { module: name, line }),
                "{name}:{line}"
            );
        }
        assert_eq!(c.hash(), text_hash(&expected), "{name}");
    }
}

#[test]
fn the_broken_syntax_file_is_refused_at_its_line() {
    let files = spike_files();
    let (name, text) = files.iter().find(|(n, _)| n == "spike/bad-syntax").unwrap();
    let e = compose(name, text, &[], &NoIncludes).unwrap_err();
    assert_eq!((e.module.as_str(), e.line), ("spike/bad-syntax", 1));
    assert!(matches!(e.kind, ComposeErrorKind::Wgsl(_)));
    assert_eq!(e.to_string(), "spike/bad-syntax:1: a `(` is not closed");
}

#[test]
fn the_twenty_three_build_a_pack_that_loads_back_equal() {
    let files = spike_files();
    let pairs: Vec<(&str, &str)> = files
        .iter()
        .map(|(n, t)| (n.as_str(), t.as_str()))
        .collect();
    let stamp = Stamp {
        abi_version: 0xb789_e2e7,
        slot_table_hash: slot_table_hash(),
    };
    let bytes = write_pack(&pairs, stamp).unwrap();
    assert_eq!(
        write_pack(&pairs, stamp).unwrap(),
        bytes,
        "the pack is the same bytes twice"
    );
    let pack = Pack::parse(&bytes, stamp).unwrap();
    assert_eq!(pack.len(), 23);
    for (name, text) in &files {
        let module = pack.module(name).unwrap();
        assert_eq!(module.text, text.replace("\r\n", "\n"), "{name}");
        assert_eq!(module.hash, text_hash(text));
        if BROKEN.contains(&name.as_str()) {
            continue;
        }
        // Composed from the pack, the same module as composed from the file.
        let from_pack = pack.compose(name, &[]).unwrap();
        let from_file = compose(name, text, &[], &NoIncludes).unwrap();
        assert_eq!(from_pack, from_file, "{name}");
    }
}
