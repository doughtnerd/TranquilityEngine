//! render-wasm's build script: embeds the source hash (`source_hash.rs`) of `native/render/` and its path
//! dependencies as `$OUT_DIR/source_hash.bin`, read by `src/lib.rs`, so a committed wasm that no longer matches its
//! sources fails `npm test` and `npm run check:render-hash` (api-and-models.md section 7.4).

#[path = "source_hash.rs"]
mod source_hash;

use std::env;
use std::fs;
use std::path::PathBuf;

fn main() {
    let manifest =
        PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("cargo sets CARGO_MANIFEST_DIR"));
    let root = manifest.join("..").join("..");

    // Re-run when a hashed file changes or a file is added. Not on the root itself: cargo scans a directory
    // recursively, and the root holds `target/`.
    for path in source_hash::watched(&root) {
        println!("cargo:rerun-if-changed={}", path.display());
    }

    let hash = source_hash::source_hash(&root);
    let out = PathBuf::from(env::var("OUT_DIR").expect("cargo sets OUT_DIR"));
    fs::write(out.join("source_hash.bin"), hash).expect("OUT_DIR is writable");
}
