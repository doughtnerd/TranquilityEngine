//! `render-abi-gen [--check]`: writes (or, with `--check`, checks) `src/engine/render/core/abi.generated.ts` from
//! `render_abi::FAMILY`. Run from anywhere; the repository root is found from this crate's manifest dir.
//! `npm run build:render` runs it; `--check` exits 1 and says where the committed file differs.

use std::path::Path;
use std::process::ExitCode;

fn main() -> ExitCode {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../..");
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = myco_wire::gen::run(
        &render_abi::FAMILY,
        &root,
        &args,
        "cargo run -p render-abi --bin render-abi-gen (npm run build:render)",
    );
    if code == 0 {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}
