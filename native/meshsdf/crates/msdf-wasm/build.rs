//! msdf-wasm's build script: embeds the source hash of `native/meshsdf/` and lb-core (the rule in `source_hash.rs`).

#[path = "source_hash.rs"]
mod source_hash;

use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn watch(root: &Path) {
    for entry in fs::read_dir(root).expect("the root is readable").flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = entry.path();
        if path.is_dir() {
            if !source_hash::SKIPPED_DIRS.contains(&name.as_str()) {
                println!("cargo:rerun-if-changed={}", path.display());
            }
        } else if name.ends_with(".rs") || source_hash::HASHED_NAMES.contains(&name.as_str()) {
            println!("cargo:rerun-if-changed={}", path.display());
        }
    }
}

fn main() {
    let manifest =
        PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("cargo sets CARGO_MANIFEST_DIR"));
    let root = manifest.join("..").join("..");
    let lb_core = root
        .join("..")
        .join("lightbake")
        .join("crates")
        .join("lb-core");
    watch(&root);
    watch(&lb_core);
    let hash = source_hash::source_hash(&[("", &root), (source_hash::LB_CORE_PREFIX, &lb_core)]);
    let out = PathBuf::from(env::var("OUT_DIR").expect("cargo sets OUT_DIR"));
    fs::write(out.join("source_hash.bin"), hash).expect("OUT_DIR is writable");
}
