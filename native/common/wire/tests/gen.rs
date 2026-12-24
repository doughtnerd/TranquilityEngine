//! The TypeScript generator (feature `gen`): deterministic output, a faithful description of the descriptors, and a
//! `--check` that reports where a file differs. Run with `cargo test --features gen`.
#![cfg(feature = "gen")]

use std::fs;
use std::path::PathBuf;

use myco_wire::gen::{outputs, run, typescript, write_or_check};
use myco_wire::{wire_columns, wire_flags, wire_record, AbiDesc, Const, WireRecord};

wire_columns! {
    /// A table for the generator.
    pub table Things: family(0x72, 1), id(4), rows(u32), align(16) {
        /// Flags.
        hot   flags: u16 @ Ts, loop(cull), group(FLAGS);
        /// A key.
        cold  key: u64 @ Core;
        /// A matrix.
        dirty world_matrix: [f32; 16] @ Ts, loop(upload), group(TRANSFORM), align(64);
    }
    dirty_groups { TRANSFORM, FLAGS }
}

wire_columns! {
    /// A list for the generator.
    pub list Spans: family(0x72, 1), id(5), rows(u32), align(16) {
        /// The first entry.
        hot   first_entry: u32 @ Core, loop(upload);
        /// A level the host writes.
        cold  level: u8 @ Ts;
    }
}

wire_record! {
    /// A record for the generator.
    pub struct Packet: family(0x72, 1), kind(2) {
        /// A time.
        time: f64,
        /// A tail.
        tail_values: [u16; 3],
    }
}

wire_flags! {
    /// Some bits.
    pub mod thing_flags: u16 {
        /// First.
        FIRST = 0;
        /// Last.
        LAST = 15;
    }
}

const ABI: AbiDesc = AbiDesc {
    name: "test",
    id: 0x72,
    version: 1,
    doc: "A test boundary.",
    records: &[Packet::DESC],
    tables: &[Things::DESC, Spans::DESC],
    consts: &[Const {
        name: "STATUS_OK",
        value: 0,
        doc: "Done.",
    }],
    flags: &[thing_flags::DESC],
};

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("myco-wire-gen-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn the_output_is_deterministic_lf_and_free_of_paths() {
    let first = typescript(&ABI);
    assert_eq!(first, typescript(&ABI));
    assert!(!first.contains('\r'));
    assert!(first.ends_with("\n"));
    assert!(
        !first.contains("C:\\") && !first.contains("/Users/"),
        "no absolute path"
    );
}

#[test]
fn the_file_describes_the_descriptors() {
    let ts = typescript(&ABI);
    assert!(ts.contains(&format!(
        "export const ABI_VERSION = 0x{:08x};",
        ABI.version_hash()
    )));
    assert!(ts.contains("export const STATUS_OK = 0;"));
    assert!(ts.contains("export const THING_FLAGS = {"));
    assert!(ts.contains("LAST: 0x8000,"));
    // A record: the opcode (family 0x72, kind 2), the stride (4 + pad 4 + 8 + 6 = 22, rounded to 8 = 24), the offsets.
    assert!(ts.contains("export const PACKET = {"));
    assert!(ts.contains("opcode: 0x7202,"));
    assert!(ts.contains("stride: 24,"));
    assert!(ts.contains("time: { offset: 8, type: \"f64\", lanes: 1 },"));
    assert!(ts.contains("tailValues: { offset: 16, type: \"u16\", lanes: 3 },"));
    // A table: camelCase columns with lanes, stride, alignment, writer, heat and group; the dirty bit values.
    assert!(ts.contains("export const THINGS = {"));
    assert!(ts.contains("TRANSFORM: 0x1,"));
    assert!(ts.contains("FLAGS: 0x2,"));
    assert!(ts.contains(
        "{ name: \"worldMatrix\", scalar: \"f32\", lanes: 16, stride: 64, alignment: 64, writer: \"ts\", heat: \"dirty\", group: \"TRANSFORM\", loops: [\"upload\"] },"
    ));
    assert!(ts.contains("{ name: \"key\", scalar: \"u64\", lanes: 1, stride: 8, alignment: 16, writer: \"core\", heat: \"cold\", group: null, loops: [] },"));
    assert!(ts.contains("worldMatrix: 4,"));
    // The offsets Rust computes at 1,000 rows are in the file, from the same const fn.
    let offsets: Vec<String> = (0..Things::COLUMNS)
        .map(|i| Things::DESC.column_offset(i, 1000).to_string())
        .collect();
    assert!(ts.contains(&format!(
        "offsets: [{}], bytes: {}",
        offsets.join(", "),
        Things::block_bytes(1000)
    )));
    // A table says which kind it is: a row table's columns start with the hidden two, a list's with its own first.
    let things = &ts
        [ts.find("export const THINGS = {").unwrap()..ts.find("export const SPANS = {").unwrap()];
    assert!(things.contains("  kind: \"row\","));
    assert!(
        things.contains("dirty: 0,") && things.contains("gen: 1,") && things.contains("flags: 2,")
    );
    let spans = &ts[ts.find("export const SPANS = {").unwrap()..];
    assert!(spans.contains("  kind: \"list\","));
    assert!(
        spans.contains("  groups: {\n  },"),
        "a list has no dirty group"
    );
    assert!(spans.contains("firstEntry: 0,") && spans.contains("level: 1,"));
    assert!(
        !spans.contains("name: \"dirty\"") && !spans.contains("name: \"gen\""),
        "and no hidden column"
    );
    assert!(spans.contains(
        "{ name: \"firstEntry\", scalar: \"u32\", lanes: 1, stride: 4, alignment: 16, writer: \"core\", heat: \"hot\", group: null, loops: [\"upload\"] },"
    ));
    assert!(spans.contains(&format!(
        "offsets: [0, {}], bytes: {}",
        Spans::DESC.column_offset(1, 1000),
        Spans::block_bytes(1000)
    )));
    assert!(ts.contains("export const TABLES = [\n  THINGS,\n  SPANS,\n] as const;"));
    assert!(ts.contains("readonly kind: TableKind;"));
    // BigUint64Array and Float64Array for the 64-bit scalars.
    assert!(ts.contains("u64: BigUint64Array,") && ts.contains("f64: Float64Array,"));
}

#[test]
fn a_check_after_a_write_passes_and_a_second_run_changes_nothing() {
    let root = scratch("write");
    let outs = outputs(&ABI);
    assert_eq!(
        write_or_check(&root, &outs, false).unwrap().len(),
        1,
        "first run writes"
    );
    let path = root.join(&outs[0].path);
    let first = fs::read(&path).unwrap();
    assert!(
        write_or_check(&root, &outs, true).unwrap().is_empty(),
        "--check passes right after generating"
    );
    assert!(
        write_or_check(&root, &outs, false).unwrap().is_empty(),
        "a second run has nothing to write"
    );
    assert_eq!(first, fs::read(&path).unwrap(), "byte-identical");
    assert_eq!(run(&ABI, &root, &["--check".to_string()], "regenerate"), 0);

    // A checkout with CRLF line endings is the same file.
    fs::write(
        &path,
        String::from_utf8(first.clone())
            .unwrap()
            .replace('\n', "\r\n"),
    )
    .unwrap();
    assert!(write_or_check(&root, &outs, true).unwrap().is_empty());
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_check_of_a_file_that_differs_says_where_and_writes_nothing() {
    let root = scratch("stale");
    let outs = outputs(&ABI);
    write_or_check(&root, &outs, false).unwrap();
    let path = root.join(&outs[0].path);
    let good = fs::read_to_string(&path).unwrap();
    let edited = good.replacen("lanes: 16", "lanes: 15", 1);
    fs::write(&path, &edited).unwrap();

    let stale = write_or_check(&root, &outs, true).unwrap();
    assert_eq!(stale.len(), 1);
    assert!(
        stale[0].summary.contains("first difference at line"),
        "{}",
        stale[0].summary
    );
    assert!(
        stale[0].summary.contains("lanes: 15"),
        "{}",
        stale[0].summary
    );
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        edited,
        "--check does not write"
    );
    assert_eq!(run(&ABI, &root, &["--check".to_string()], "regenerate"), 1);

    assert_eq!(
        run(&ABI, &root, &[], "regenerate"),
        0,
        "a plain run rewrites it"
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), good);
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_missing_file_is_stale_and_a_diff_names_its_line() {
    let root = scratch("missing");
    let stale = write_or_check(&root, &outputs(&ABI), true).unwrap();
    assert_eq!(stale.len(), 1);
    assert_eq!(stale[0].summary, "the file does not exist");

    // A line that differs in the middle of the file: the check's message names it.
    let outs = outputs(&ABI);
    write_or_check(&root, &outs, false).unwrap();
    let path = root.join(&outs[0].path);
    let good = fs::read_to_string(&path).unwrap();
    let mut lines: Vec<&str> = good.lines().collect();
    assert!(lines.len() > 3);
    let second = lines[1].to_ascii_uppercase();
    assert_ne!(second, lines[1]);
    lines[1] = &second;
    fs::write(&path, lines.join("\n") + "\n").unwrap();
    let summary = &write_or_check(&root, &outs, true).unwrap()[0].summary;
    assert!(summary.contains("first difference at line 2:"), "{summary}");

    // A file that stops early: the first line the disk lacks.
    let first = good.lines().next().unwrap();
    fs::write(&path, format!("{first}\n")).unwrap();
    let summary = &write_or_check(&root, &outs, true).unwrap()[0].summary;
    assert!(summary.contains("1 lines on disk"), "{summary}");
    assert!(
        summary.contains("first difference at line 2: disk `<end of file>`"),
        "{summary}"
    );

    // The same lines without the final newline.
    fs::write(&path, good.trim_end_matches('\n')).unwrap();
    let summary = &write_or_check(&root, &outs, true).unwrap()[0].summary;
    assert_eq!(summary, "line endings or the final newline differ");
    fs::remove_dir_all(&root).unwrap();
}
