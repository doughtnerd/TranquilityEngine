//! The source hash rule (`source_hash.rs`), checked on a fixed fixture whose digest
//! `src/engine/render/core/wasm/sourceHash.test.ts` checks too, so Rust and TypeScript agree.

#[path = "../source_hash.rs"]
mod source_hash;

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use source_hash::{hashed_files, source_hash, to_hex};

/// The digest of the fixture (the same constant as FIXTURE_HASH in sourceHash.test.ts).
const FIXTURE_HASH: &str = "21bd467580976565457fec2282f773b3";

/// The digest of the fixture's root alone, without the directories beside it (OWN_HASH in sourceHash.test.ts).
const OWN_HASH: &str = "1b6c1475235390860fcb378bb2b00600";

const OWN_KEYS: [&str; 8] = [
    ".cargo/config.toml",
    "Cargo.lock",
    "Cargo.toml",
    "crates/a/Cargo.toml",
    "crates/a/src/lib.rs",
    "crates/b/src/lib.rs",
    "rust-toolchain.toml",
    "shaders/caster.wgsl",
];

const SHARED_KEYS: [&str; 5] = [
    "../common/wire/Cargo.toml",
    "../common/wire/src/lib.rs",
    "../visibility/Cargo.toml",
    "../visibility/crates/vis-cull/src/lib.rs",
    "../visibility/crates/vis-raster/Cargo.toml",
];

/// A fixture under the system temp dir, removed on drop (even when a test panics): a `native/` with the root
/// (`render/`) and what sits beside it.
struct Fixture {
    native: PathBuf,
}

impl Fixture {
    fn new(tag: &str) -> Self {
        static COUNTER: AtomicUsize = AtomicUsize::new(0);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let native = std::env::temp_dir().join(format!(
            "myco-render-source-hash-{tag}-{}-{nanos}-{n}",
            std::process::id()
        ));
        fs::create_dir_all(native.join("render")).unwrap();
        Fixture { native }
    }

    fn root(&self) -> PathBuf {
        self.native.join("render")
    }

    /// `rel` is relative to `native/`.
    fn write(&self, rel: &str, contents: &str) {
        let path = self.native.join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, contents).unwrap();
    }

    /// The root's own files. With `eol_crlf` false, the `\r\n` become `\n` (the all-LF variant).
    fn populate(&self, eol_crlf: bool) {
        let fix = |s: &str| {
            if eol_crlf {
                s.to_string()
            } else {
                s.replace("\r\n", "\n")
            }
        };
        self.write(
            "render/Cargo.toml",
            &fix("[workspace]\r\nmembers = [\"crates/*\"]\r\n"),
        );
        self.write(
            "render/rust-toolchain.toml",
            "[toolchain]\nchannel = \"1.99.1\"\n",
        );
        self.write("render/Cargo.lock", "# lock\n");
        self.write(
            "render/.cargo/config.toml",
            "[target.wasm32-unknown-unknown]\n",
        );
        self.write("render/crates/a/Cargo.toml", "[package]\nname = \"a\"\n");
        self.write("render/crates/a/src/lib.rs", &fix("pub fn a() {}\r\n"));
        self.write("render/crates/b/src/lib.rs", "pub fn b() {}\n");
        self.write(
            "render/shaders/caster.wgsl",
            &fix("@vertex\r\nfn main() {}\r\n"),
        );
        // Left out: skipped directories at any depth, and other file types.
        self.write("render/crates/a/tests/t.rs", "fn t() {}\n");
        self.write("render/target/debug/x.rs", "fn x() {}\n");
        self.write("render/vectors/core.json", "{}\n");
        self.write("render/README.md", "# render\n");
        self.write("render/build.mjs", "export {};\n");
    }

    /// What sits beside the root: the path dependencies, and things that are not.
    fn populate_shared(&self) {
        self.write(
            "common/wire/Cargo.toml",
            "[package]\nname = \"myco-wire\"\n",
        );
        self.write("common/wire/src/lib.rs", "pub fn wire() {}\n");
        self.write("visibility/Cargo.toml", "[workspace]\n");
        self.write(
            "visibility/crates/vis-cull/src/lib.rs",
            "pub fn cull() {}\n",
        );
        self.write(
            "visibility/crates/vis-raster/Cargo.toml",
            "[package]\nname = \"vis-raster\"\n",
        );
        // Left out: skipped directories, what is not a listed dependency, and (absent) `common/simd`.
        self.write("common/wire/tests/t.rs", "fn t() {}\n");
        self.write("common/wire/target/x.rs", "fn x() {}\n");
        self.write("common/other/src/lib.rs", "pub fn other() {}\n");
        self.write("visibility/Cargo.lock", "# lock\n");
        self.write("visibility/crates/vis-wasm/src/lib.rs", "pub fn w() {}\n");
    }

    fn keys(&self) -> Vec<String> {
        hashed_files(&self.root())
            .into_iter()
            .map(|(key, _)| key)
            .collect()
    }

    fn hash(&self) -> String {
        to_hex(&source_hash(&self.root()))
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.native);
    }
}

#[test]
fn the_fixture_hashes_to_the_published_vector() {
    let fixture = Fixture::new("vector");
    fixture.populate(true);
    fixture.populate_shared();
    assert_eq!(fixture.hash(), FIXTURE_HASH);
}

#[test]
fn a_root_with_nothing_beside_it_hashes_as_its_own_files() {
    let fixture = Fixture::new("own");
    fixture.populate(true);
    assert_eq!(fixture.keys(), OWN_KEYS);
    assert_eq!(fixture.hash(), OWN_HASH);
}

#[test]
fn path_dependencies_are_hashed_under_their_relative_path_and_sorted_with_the_rest() {
    let fixture = Fixture::new("keys");
    fixture.populate(true);
    fixture.populate_shared();
    let expected: Vec<&str> = SHARED_KEYS.iter().chain(OWN_KEYS.iter()).copied().collect();
    assert_eq!(fixture.keys(), expected);
}

#[test]
fn crlf_and_lf_checkouts_hash_the_same() {
    let crlf = Fixture::new("crlf");
    crlf.populate(true);
    crlf.populate_shared();
    let lf = Fixture::new("lf");
    lf.populate(false);
    lf.populate_shared();
    assert_eq!(crlf.hash(), lf.hash());
}

#[test]
fn a_changed_file_changes_the_hash() {
    let fixture = Fixture::new("change");
    fixture.populate(true);
    fixture.populate_shared();
    let before = fixture.hash();
    fixture.write("render/crates/a/src/lib.rs", "pub fn a() { 1; }\n");
    let own = fixture.hash();
    assert_ne!(own, before);
    fixture.write("render/shaders/caster.wgsl", "@fragment\nfn main() {}\n");
    let shader = fixture.hash();
    assert_ne!(shader, own);
    fixture.write(
        "visibility/crates/vis-cull/src/lib.rs",
        "pub fn cull() { 1; }\n",
    );
    assert_ne!(fixture.hash(), shader);
}

#[test]
fn a_path_dependency_that_appears_changes_the_hash() {
    let fixture = Fixture::new("appears");
    fixture.populate(true);
    fixture.populate_shared();
    let before = fixture.hash();
    fixture.write("common/simd/src/lib.rs", "pub fn lanes() {}\n");
    assert_ne!(fixture.hash(), before);
    assert!(fixture
        .keys()
        .contains(&"../common/simd/src/lib.rs".to_string()));
}

#[test]
fn the_real_tree_hashes_and_embeds_in_the_module() {
    // the module's embedded hash is the hash of this very tree at build time (the file may have changed since, so only
    // the shape is checked; the staleness check against the committed wasm is the TypeScript test's)
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..");
    let live = to_hex(&source_hash(&root));
    assert_eq!(live.len(), 32);
    assert_eq!(render_wasm::source_hash().len(), 32);
    // the path dependencies are in it
    let keys: Vec<String> = hashed_files(&root)
        .into_iter()
        .map(|(key, _)| key)
        .collect();
    for prefix in [
        "../common/wire/",
        "../visibility/crates/vis-cull/",
        "../visibility/crates/vis-raster/",
    ] {
        assert!(keys.iter().any(|key| key.starts_with(prefix)), "{prefix}");
    }
    assert!(keys.contains(&"../visibility/Cargo.toml".to_string()));
}
