//! The occlusion core's source hash (ADR 0543, after the animation core's rule, ADR 0370 and audio 0157). Included by the
//! build scripts of `vis-wasm` and `vis-editor-wasm` (which embed the hash in their wasm) and by
//! `tests/source_hash.rs`; `src/engine/render/visibility/occlusion/wasm/sourceHash.test.ts` recomputes the same hash in
//! TypeScript, so the rule below must match it byte for byte.
//!
//! The rule:
//! - Files: every `*.rs`, `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml` and `config.toml`
//!   (`.cargo/config.toml` sets `+simd128`) under the root (`native/visibility/`), skipping any directory
//!   named `target`, `vectors` or `tests` at any depth.
//! - Each file's key is its path relative to the root with `/` separators. Files are taken in
//!   ascending byte order of their keys.
//! - Contents are normalised by replacing every `\r\n` with `\n` (a Windows checkout with
//!   `core.autocrlf` must hash like a Linux one).
//! - For each file, in order, the SHA-256 is fed: the key's UTF-8 bytes, one `0x00` byte, the
//!   normalised length as a little-endian `u64` (8 bytes), then the normalised contents.
//! - The hash is the digest's first 16 bytes. Its text form is 32 lowercase hex digits.
//!
//! What the modules embed (`source_hash_with_shared`) is this rule over the root and also the shared crate `myco-simd`
//! (`native/common/simd/`, `SHARED_*` below): keys `common/simd/<path>`, only `*.rs` and `Cargo.toml`, skipping
//! `target`, `vectors`, `tests`, `harness` and `wasm-check`, merged into the one sorted list. `source_hash` alone (the
//! rule above, the root only) is what `tests/source_hash.rs` checks on its fixture.
#![allow(dead_code)]

use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

/// Directories never descended into, at any depth.
pub const SKIPPED_DIRS: [&str; 3] = ["target", "vectors", "tests"];

/// File names hashed besides `*.rs`.
pub const HASHED_NAMES: [&str; 4] = [
    "Cargo.toml",
    "Cargo.lock",
    "rust-toolchain.toml",
    "config.toml",
];

/// The shared crate whose sources are compiled into the module: `myco-simd` (`native/common/simd/`, the 4-wide
/// vector, P2b). Its files are hashed under the key prefix `common/simd/`, merged into the same sorted list, by the
/// same normalisation. Only `*.rs` and `Cargo.toml` (not `Cargo.lock` or `rust-toolchain.toml`: the module is built
/// with this folder's), skipping the directories of `SKIPPED_DIRS` and the two that hold only checks (`harness`,
/// `wasm-check`).
pub const SHARED_KEY_PREFIX: &str = "common/simd";
/// Where it sits relative to the root.
pub const SHARED_RELATIVE_PATH: &str = "../common/simd";
pub const SHARED_SKIPPED_DIRS: [&str; 5] = ["target", "vectors", "tests", "harness", "wasm-check"];
pub const SHARED_NAMES: [&str; 1] = ["Cargo.toml"];

/// The hashed files under `root` as `(key, path)`: `key` relative to `root` with `/` separators, sorted by `key` in
/// ascending byte order. Symbolic links are neither followed nor hashed, and names that aren't UTF-8 are skipped;
/// neither occurs in a normal tree. Unreadable directories are skipped, not reported.
pub fn hashed_files(root: &Path) -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    collect(root, "", &SKIPPED_DIRS, &HASHED_NAMES, &mut out);
    out.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
    out
}

/// `hashed_files(root)` plus the shared crate's files (see `SHARED_KEY_PREFIX`), sorted together by key.
pub fn hashed_files_with_shared(root: &Path) -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    collect(root, "", &SKIPPED_DIRS, &HASHED_NAMES, &mut out);
    collect(
        &root.join(SHARED_RELATIVE_PATH),
        SHARED_KEY_PREFIX,
        &SHARED_SKIPPED_DIRS,
        &SHARED_NAMES,
        &mut out,
    );
    out.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
    out
}

fn collect(
    dir: &Path,
    prefix: &str,
    skipped_dirs: &[&str],
    names: &[&str],
    out: &mut Vec<(String, PathBuf)>,
) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let key = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        if file_type.is_dir() {
            if !skipped_dirs.contains(&name.as_str()) {
                collect(&entry.path(), &key, skipped_dirs, names, out);
            }
        } else if file_type.is_file() && (name.ends_with(".rs") || names.contains(&name.as_str())) {
            out.push((key, entry.path()));
        }
    }
}

/// `contents` with every `\r\n` replaced by `\n`.
pub fn normalise(contents: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(contents.len());
    let mut i = 0;
    while i < contents.len() {
        if contents[i] == b'\r' && contents.get(i + 1) == Some(&b'\n') {
            out.push(b'\n');
            i += 2;
        } else {
            out.push(contents[i]);
            i += 1;
        }
    }
    out
}

/// The source hash of `root` per the rule above. Panics if a hashed file can't be read: a build script must fail
/// loudly rather than embed a hash of a tree it didn't see.
pub fn source_hash(root: &Path) -> [u8; 16] {
    digest(hashed_files(root))
}

/// The source hash the modules embed: `source_hash`'s rule over `root` and the shared crate (`SHARED_KEY_PREFIX`),
/// so a committed module goes stale when the vector type changes.
pub fn source_hash_with_shared(root: &Path) -> [u8; 16] {
    digest(hashed_files_with_shared(root))
}

fn digest(files: Vec<(String, PathBuf)>) -> [u8; 16] {
    let mut hasher = Sha256::new();
    for (key, path) in files {
        let raw = fs::read(&path)
            .unwrap_or_else(|e| panic!("cannot read {} for the source hash: {e}", path.display()));
        let contents = normalise(&raw);
        hasher.update(key.as_bytes());
        hasher.update([0u8]);
        hasher.update((contents.len() as u64).to_le_bytes());
        hasher.update(&contents);
    }
    let digest = hasher.finalize();
    let mut out = [0u8; 16];
    out.copy_from_slice(&digest[..16]);
    out
}

/// 32 lowercase hex digits.
pub fn to_hex(hash: &[u8; 16]) -> String {
    hash.iter().map(|b| format!("{b:02x}")).collect()
}
