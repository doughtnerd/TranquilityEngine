//! The generated TypeScript is up to date and reproducible (api-and-models.md section 4.1: "a guard test fails if
//! `abi.generated.ts` differs from the generator's output"). The same check as `render-abi-gen --check`.

use std::path::Path;

use myco_wire::gen::{outputs, typescript, write_or_check, RENDER_TS};
use render_abi::{ABI_VERSION, FAMILY};

fn repository_root() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../..")
}

#[test]
fn the_committed_file_is_what_the_generator_writes() {
    let stale = write_or_check(&repository_root(), &outputs(&FAMILY), true).unwrap();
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
