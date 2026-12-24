//! The generated TypeScript is up to date and reproducible (api-and-models.md section 4.1: "a guard test fails if
//! `abi.generated.ts` differs from the generator's output"). The same check as `render-abi-gen --check`.

use std::path::Path;

use myco_wire::gen::{outputs, typescript, write_or_check, Output, RENDER_TS};
use render_abi::exports::{write_typescript, Class, EXPORTS};
use render_abi::{ABI_VERSION, FAMILY};

/// The file as `render-abi-gen` writes it: the family, then the exports by allocation class.
fn generated() -> Vec<Output> {
    let mut files = outputs(&FAMILY);
    write_typescript(&mut files[0].contents).unwrap();
    files
}

fn repository_root() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../..")
}

#[test]
fn the_committed_file_is_what_the_generator_writes() {
    let stale = write_or_check(&repository_root(), &generated(), true).unwrap();
    let report: Vec<String> = stale
        .iter()
        .map(|s| format!("{}: {}", s.path.display(), s.summary))
        .collect();
    assert!(
        stale.is_empty(),
        "stale generated file; run `cargo run -p render-abi --bin render-abi-gen` (npm run build:render): {report:?}"
    );
}

#[test]
fn two_runs_are_byte_identical_and_carry_the_version() {
    let first = typescript(&FAMILY);
    assert_eq!(first, typescript(&FAMILY));
    assert!(first.contains(&format!("export const ABI_VERSION = 0x{ABI_VERSION:08x};")));
    assert_eq!(outputs(&FAMILY)[0].path, Path::new(RENDER_TS));
    // Every table and record of the family is in the file.
    for table in FAMILY.tables {
        assert!(
            first.contains(&format!("\"{}\"", table.name)),
            "{}",
            table.name
        );
    }
    for record in FAMILY.records {
        assert!(
            first.contains(&format!("opcode: 0x{:04x},", record.opcode)),
            "{}",
            record.name
        );
    }
}

/// Ruling R2: the host makes its views again after every export that can allocate, so the list is the exports of
/// class A1 and A2, no more and no fewer.
#[test]
fn may_grow_lists_the_exports_that_can_allocate_and_no_other() {
    let mut text = String::new();
    write_typescript(&mut text).unwrap();
    let (classes, may_grow) = text.split_once("export const MAY_GROW = [").unwrap();
    for export in EXPORTS {
        assert!(
            classes.contains(&format!("  {}: \"{}\",", export.name, export.class.name())),
            "{}",
            export.name
        );
        assert_eq!(
            may_grow.contains(&format!("  \"{}\",", export.name)),
            export.class != Class::A0,
            "{}",
            export.name
        );
    }
    // the calls a frame makes: `frame_begin` reserves, `plan` allocates nothing, `execute` calls the device
    let class = |name: &str| EXPORTS.iter().find(|e| e.name == name).unwrap().class;
    assert_eq!(class("frame_begin"), Class::A1);
    assert_eq!(class("plan"), Class::A0);
    assert_eq!(class("execute"), Class::A2);
    assert_eq!(class("table_try_alloc"), Class::A0);
    // R55: the write window opens before `frame_begin`, and the views the host took stay good across it
    assert_eq!(class("frame_open"), Class::A0);
    // an export is listed once
    for (at, export) in EXPORTS.iter().enumerate() {
        assert!(
            EXPORTS[..at].iter().all(|e| e.name != export.name),
            "{}",
            export.name
        );
    }
}
