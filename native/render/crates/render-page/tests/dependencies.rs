//! Design row B18's first acceptance: the page-side module "builds without `render-wgpu`/`render-device`". This reads
//! the dependency tree cargo resolves for `render-page` (normal dependencies, every target: the wasm32 module's and the
//! host's) and fails when a crate that links a device, or the core that drives one, or the browser's GPU bindings, is
//! in it. Dev-dependencies are not part of the module and are left out.

use std::process::Command;

/// Crates the page-side module must never link: the core and its device side, and what a GPU backend brings in.
const FORBIDDEN: [&str; 5] = [
    "render-core",
    "render-device",
    "render-wgpu",
    "render-null",
    "render-wasm",
];

/// Name prefixes of crates the module must never link: wgpu and its family, naga, and the browser bindings.
const FORBIDDEN_PREFIXES: [&str; 5] = ["wgpu", "naga", "web-sys", "js-sys", "wasm-bindgen"];

/// The crates of `render-page`'s normal dependency tree, every target, by name (itself included).
fn tree() -> Vec<String> {
    let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".into());
    let output = Command::new(cargo)
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .args([
            "tree",
            "--locked",
            "--offline",
            "-p",
            "render-page",
            "-e",
            "normal",
            "--target",
            "all",
            "--prefix",
            "none",
            "--format",
            "{p}",
        ])
        .output()
        .expect("cargo runs");
    assert!(
        output.status.success(),
        "cargo tree failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let mut names: Vec<String> = String::from_utf8(output.stdout)
        .expect("cargo tree writes UTF-8")
        .lines()
        .filter_map(|line| line.split_whitespace().next())
        .map(str::to_owned)
        .collect();
    names.sort();
    names.dedup();
    names
}

#[test]
fn the_page_module_links_no_gpu_crate() {
    let names = tree();
    // the tree was read: the module and what it is made of are in it
    for wanted in ["render-page", "render-plan", "render-abi"] {
        assert!(
            names.iter().any(|n| n == wanted),
            "{wanted} missing from {names:?}"
        );
    }
    let linked: Vec<&String> = names
        .iter()
        .filter(|n| {
            FORBIDDEN.contains(&n.as_str()) || FORBIDDEN_PREFIXES.iter().any(|p| n.starts_with(p))
        })
        .collect();
    assert!(
        linked.is_empty(),
        "the page-side module links {linked:?} (its whole tree: {names:?})"
    );
}
