//! `render-abi-gen [--check]`: writes (or, with `--check`, checks) `src/engine/render/core/abi.generated.ts` from
//! `render_abi::FAMILY` and, after it in the same file, the exports' allocation classes and `MAY_GROW` from
//! `render_abi::exports`. Run from anywhere; the repository root is found from this crate's manifest dir.
//! `npm run build:render` runs it; `--check` exits 1 and says where the committed file differs.

use std::path::Path;
use std::process::ExitCode;

use myco_wire::gen::{outputs, write_or_check};

const COMMAND: &str = "cargo run -p render-abi --bin render-abi-gen (npm run build:render)";

fn main() -> ExitCode {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../..");
    let check = std::env::args().skip(1).any(|arg| arg == "--check");
    let mut files = outputs(&render_abi::FAMILY);
    // a `String` never refuses a write
    let _ = render_abi::exports::write_typescript(&mut files[0].contents);
    match write_or_check(&root, &files, check) {
        Ok(stale) if check && !stale.is_empty() => {
            for s in &stale {
                eprintln!("render-abi-gen: stale {}: {}", s.path.display(), s.summary);
            }
            eprintln!("render-abi-gen: run `{COMMAND}`");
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
