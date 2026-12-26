//! The render core's source hash (api-and-models.md section 7.4, after the occlusion core's rule, ADR 0543, and the
//! animation core's, ADR 0370). Included by `build.rs` (which embeds the hash in the wasm) and by
//! `tests/source_hash.rs`; `native/render/build.mjs` (`--check`) and
//! `src/engine/render/core/wasm/sourceHash.test.ts` recompute the same hash in JavaScript, so the rule below must
//! match them byte for byte.
//!
//! The rule:
//! - Files: every `*.rs`, `*.wgsl` and `*.bin` (data a crate includes: `data/environment_brdf.bin`), and every `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml` and `config.toml`
//!   (`.cargo/config.toml` sets `+simd128`) under the root (`native/render/`), skipping any directory named
//!   `target`, `vectors` or `tests` at any depth.
//! - Path dependencies ([`SHARED`]): the same files under each listed directory beside the root, with the same
//!   skips, and each listed file. Their keys are the listed path plus the path below it. An entry that does not
//!   exist adds nothing, so a root without them hashes as its own files alone.
//! - Each file's key is its path relative to the root with `/` separators. Files are taken in ascending byte order
//!   of their keys.
//! - Contents are normalised by replacing every `\r\n` with `\n` (a Windows checkout with `core.autocrlf` must hash
//!   like a Linux one).
//! - For each file, in order, the SHA-256 is fed: the key's UTF-8 bytes, one `0x00` byte, the normalised length as a
//!   little-endian `u64` (8 bytes), then the normalised contents.
//! - The hash is the digest's first 16 bytes. Its text form is 32 lowercase hex digits.
#![allow(dead_code)]

use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

/// Directories never descended into, at any depth.
pub const SKIPPED_DIRS: [&str; 3] = ["target", "vectors", "tests"];

/// File names hashed whatever their extension.
pub const HASHED_NAMES: [&str; 4] = [
    "Cargo.toml",
    "Cargo.lock",
    "rust-toolchain.toml",
    "config.toml",
];

/// File name endings hashed: Rust sources, the shaders the passes include, and the data files a crate includes.
pub const HASHED_ENDINGS: [&str; 3] = [".rs", ".wgsl", ".bin"];

/// What the module is built from outside the root, relative to it: the path dependencies of the workspace manifest
/// (`myco-wire`, `vis-cull`, `vis-raster`, and `myco-simd` from wave 2 of the proof's build plan, which hashes as
/// nothing until it exists) and the manifest the visibility crates take their dependency versions from.
pub const SHARED: [&str; 5] = [
    "../common/simd",
    "../common/wire",
    "../visibility/Cargo.toml",
    "../visibility/crates/vis-cull",
    "../visibility/crates/vis-raster",
];

fn is_hashed(name: &str) -> bool {
    HASHED_NAMES.contains(&name) || HASHED_ENDINGS.iter().any(|ending| name.ends_with(ending))
}

/// The hashed files under `root` as `(key, path)`: `key` relative to `root` with `/` separators, sorted by `key` in
/// ascending byte order.
///
/// Keys are built from the names walked (never canonicalised, so the `..` of a shared entry stays in its key).
/// Symbolic links are neither followed nor hashed, and names that aren't UTF-8 are skipped; neither occurs in a
/// normal tree. Unreadable directories are skipped, not reported.
pub fn hashed_files(root: &Path) -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    collect(root, "", &mut out);
    for shared in SHARED {
        let path = join(root, shared);
        if path.is_dir() {
            collect(&path, shared, &mut out);
        } else if path.is_file() {
            out.push((shared.to_string(), path));
        }
    }
    out.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
    out
}

/// `root` joined with a `/`-separated relative path.
fn join(root: &Path, relative: &str) -> PathBuf {
    relative
        .split('/')
        .fold(root.to_path_buf(), |path, part| path.join(part))
}

fn collect(dir: &Path, prefix: &str, out: &mut Vec<(String, PathBuf)>) {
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
            if !SKIPPED_DIRS.contains(&name.as_str()) {
                collect(&entry.path(), &key, out);
            }
        } else if file_type.is_file() && is_hashed(&name) {
            out.push((key, entry.path()));
        }
    }
}

/// What a build script watches (`cargo:rerun-if-changed`) so the embedded hash follows the tree: each entry of the
/// root and of each shared directory that the hash can see (never a skipped directory: those hold `target/`, and
/// cargo scans a watched directory recursively), and each shared file.
///
/// A shared entry that does not exist is not watched (cargo re-runs a script on every build while a watched path is
/// missing). It cannot appear unnoticed: a new path dependency is a change to the root's `Cargo.toml`, which is
/// watched.
pub fn watched(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    watch_entries(root, &mut out);
    for shared in SHARED {
        let path = join(root, shared);
        if path.is_dir() {
            watch_entries(&path, &mut out);
        } else if path.is_file() {
            out.push(path);
        }
    }
    out
}

fn watch_entries(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = entry.path();
        if path.is_dir() {
            if !SKIPPED_DIRS.contains(&name.as_str()) {
                out.push(path);
            }
        } else if is_hashed(&name) {
            out.push(path);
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
    let mut hasher = Sha256::new();
    for (key, path) in hashed_files(root) {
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
