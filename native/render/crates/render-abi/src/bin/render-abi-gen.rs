//! `render-abi-gen [--check]`: writes (or, with `--check`, checks) `src/engine/render/core/abi.generated.ts` from
//! `render_abi::FAMILY` and, after it in the same file, the exports' allocation classes and `MAY_GROW` from
//! `render_abi::exports`. Run from anywhere; the repository root is found from this crate's manifest dir.
//! `npm run build:render` runs it; `--check` exits 1 and says where the committed file differs.
//!
//! `render-abi-gen --c-header [--check]` does the same for the C header instead (task C14; `api-and-models.md` sections
//! 4.1 and 5.3): `native/render/include/render.h`, from the same `FAMILY` (`myco_wire::gen::c`). The TypeScript file is
//! left alone in that mode, so each mode is one file and one check.

use std::path::Path;
use std::process::ExitCode;

use myco_wire::gen::{c, outputs, write_or_check};

const COMMAND: &str = "cargo run -p render-abi --bin render-abi-gen (npm run build:render)";
const COMMAND_C: &str =
    "cargo run -p render-abi --bin render-abi-gen -- --c-header (npm run build:render)";

fn main() -> ExitCode {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../..");
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some(unknown) = args.iter().find(|a| *a != "--check" && *a != "--c-header") {
        eprintln!("render-abi-gen: unknown argument {unknown}; usage: render-abi-gen [--c-header] [--check]");
        return ExitCode::FAILURE;
    }
    let check = args.iter().any(|arg| arg == "--check");
    let header = args.iter().any(|arg| arg == "--c-header");
    let (files, command) = if header {
        (vec![c::output(&render_abi::FAMILY)], COMMAND_C)
    } else {
        let mut files = outputs(&render_abi::FAMILY);
        // a `String` never refuses a write
        let _ = render_abi::exports::write_typescript(&mut files[0].contents);
        (files, COMMAND)
    };
    match write_or_check(&root, &files, check) {
        Ok(stale) if check && !stale.is_empty() => {
            for s in &stale {
                eprintln!("render-abi-gen: stale {}: {}", s.path.display(), s.summary);
            }
            eprintln!("render-abi-gen: run `{command}`");
            ExitCode::FAILURE
        }
        Ok(stale) => {
            for s in &stale {
                println!("render-abi-gen: wrote {}", s.path.display());
            }
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("render-abi-gen: {e}");
            ExitCode::FAILURE
        }
    }
}
