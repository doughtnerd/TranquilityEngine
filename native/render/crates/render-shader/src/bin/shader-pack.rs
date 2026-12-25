//! `shader-pack`: writes the shader pack (`api-and-models.md` section 6.1; what `npm run build:shaders` runs).
//!
//! ```text
//! shader-pack --abi-from <abi.generated.ts> --out <shaders.pack> <dir>...
//! shader-pack --abi <u32> --out <shaders.pack> <dir>...
//! ```
//!
//! Every `*.wgsl` file under each `<dir>` becomes a module named by its path below that directory, with `/` between
//! folders and no `.wgsl` (`<dir>/common/view.wgsl` is `common/view`). The pack is stamped with the core's
//! `ABI_VERSION` (read from the generated TypeScript, `export const ABI_VERSION = 0x...;`, or given) and this crate's
//! slot table hash, then loaded back and checked before the command succeeds. The same files give the same bytes.

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use render_shader::{slot_table_hash, write_pack, Pack, Stamp};

fn main() -> ExitCode {
    match run(std::env::args().skip(1).collect()) {
        Ok(summary) => {
            println!("{summary}");
            ExitCode::SUCCESS
        }
        Err(message) => {
            eprintln!("shader-pack: {message}");
            ExitCode::FAILURE
        }
    }
}

const USAGE: &str =
    "usage: shader-pack (--abi <u32> | --abi-from <abi.generated.ts>) --out <file> <dir>...";

fn run(args: Vec<String>) -> Result<String, String> {
    let mut abi: Option<u32> = None;
    let mut out: Option<PathBuf> = None;
    let mut dirs: Vec<PathBuf> = Vec::new();
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--abi" => {
                abi = Some(
                    parse_u32(&args.next().ok_or(USAGE)?).ok_or("--abi takes a 32-bit integer")?,
                )
            }
            "--abi-from" => abi = Some(abi_from(Path::new(&args.next().ok_or(USAGE)?))?),
            "--out" => out = Some(PathBuf::from(args.next().ok_or(USAGE)?)),
            flag if flag.starts_with("--") => {
                return Err(format!("unknown option {flag}\n{USAGE}"))
            }
            dir => dirs.push(PathBuf::from(dir)),
        }
    }
    let (Some(abi_version), Some(out), false) = (abi, out, dirs.is_empty()) else {
        return Err(USAGE.into());
    };

    let mut modules: Vec<(String, String)> = Vec::new();
    for dir in &dirs {
        let mut files = Vec::new();
        collect(dir, &mut files).map_err(|e| format!("{}: {e}", dir.display()))?;
        for path in files {
            let name = module_name(dir, &path)
                .ok_or_else(|| format!("{}: not a module name", path.display()))?;
            let text =
                std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))?;
            modules.push((name, text));
        }
    }
    let pairs: Vec<(&str, &str)> = modules
        .iter()
        .map(|(n, t)| (n.as_str(), t.as_str()))
        .collect();
    let stamp = Stamp {
        abi_version,
        slot_table_hash: slot_table_hash(),
    };
    let bytes = write_pack(&pairs, stamp).map_err(|e| e.to_string())?;
    let pack =
        Pack::parse(&bytes, stamp).map_err(|e| format!("the written pack does not load: {e}"))?;
    if let Some(parent) = out.parent().filter(|p| !p.as_os_str().is_empty()) {
        std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    }
    std::fs::write(&out, &bytes).map_err(|e| format!("{}: {e}", out.display()))?;
    Ok(format!(
        "shader-pack: {} modules, {} bytes, ABI {abi_version:#010x} -> {}",
        pack.len(),
        bytes.len(),
        out.display()
    ))
}

/// Every `*.wgsl` file under `dir`, sorted.
fn collect(dir: &Path, files: &mut Vec<PathBuf>) -> std::io::Result<()> {
    let mut entries: Vec<PathBuf> = std::fs::read_dir(dir)?
        .map(|e| e.map(|e| e.path()))
        .collect::<Result<_, _>>()?;
    entries.sort();
    for path in entries {
        if path.is_dir() {
            collect(&path, files)?;
        } else if path.extension().is_some_and(|e| e == "wgsl") {
            files.push(path);
        }
    }
    Ok(())
}

/// The module name of `path` below `dir`: its components joined by `/`, without `.wgsl`.
fn module_name(dir: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(dir).ok()?.with_extension("");
    let parts: Option<Vec<&str>> = relative
        .components()
        .map(|c| c.as_os_str().to_str())
        .collect();
    Some(parts?.join("/"))
}

/// The value of `export const ABI_VERSION = ...;` in the generated TypeScript.
fn abi_from(path: &Path) -> Result<u32, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    text.lines()
        .find_map(|line| line.trim().strip_prefix("export const ABI_VERSION = "))
        .and_then(|value| parse_u32(value.trim_end_matches(';').trim()))
        .ok_or_else(|| {
            format!(
                "{}: no `export const ABI_VERSION = <u32>;` line",
                path.display()
            )
        })
}

fn parse_u32(text: &str) -> Option<u32> {
    match text.strip_prefix("0x").or_else(|| text.strip_prefix("0X")) {
        Some(hex) => u32::from_str_radix(hex, 16).ok(),
        None => text.parse().ok(),
    }
}
