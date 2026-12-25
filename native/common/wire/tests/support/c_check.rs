//! Checks of a generated C header (`myco_wire::gen::c`) against the descriptors it was written from, shared by
//! `tests/gen_c.rs` (a test family) and `render-abi/tests/c_header.rs` (the render family), which include this file
//! with `#[path]`. Not a test target itself (a file in a `tests/` subfolder).
//!
//! Two independent oracles, both computed here from the descriptors, never from the emitter's own code:
//!
//! - [`agrees`] reads every `#define` of the header and compares each constant with the descriptor's number;
//! - [`static_asserts`] writes a C11 translation unit of `_Static_assert` lines (`offsetof`, `sizeof` and the
//!   constants), and a `main` that checks each table's `column_offset` function at several capacities; [`compile`]
//!   builds it with the C compiler it finds (`CC`, else `cl`, `clang`, `gcc` or `cc` on `PATH`), and is skipped with a
//!   message when there is none.
//!
//! The names follow the header's convention, restated here: the family's name in SCREAMING_SNAKE_CASE then `_` before
//! every macro, `<Family><Record>` for a record's struct and `<Family><Table><Column>` for a column's element typedef
//! (PascalCase), a struct member named as the field unless it is a C or C++ keyword (then with a trailing `_`).
#![allow(dead_code)]

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use myco_wire::{AbiDesc, Heat, Scalar, TableKind, Writer};

/// `PassRange` → `PASS_RANGE` (also `drawable_flags` → `DRAWABLE_FLAGS`).
pub fn screaming(name: &str) -> String {
    let mut out = String::new();
    for (i, c) in name.chars().enumerate() {
        if c.is_ascii_uppercase() && i > 0 {
            out.push('_');
        }
        out.push(c.to_ascii_uppercase());
    }
    out
}

/// `world_bounds` → `WorldBounds`, `render` → `Render`, `FrameSettings` unchanged.
pub fn pascal(name: &str) -> String {
    name.split('_')
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(c) => c.to_ascii_uppercase().to_string() + chars.as_str(),
                None => String::new(),
            }
        })
        .collect()
}

/// The keywords a struct member may not be named (C99, C11 and C++17); the header appends `_`.
const KEYWORDS: &[&str] = &[
    "alignas",
    "alignof",
    "and",
    "and_eq",
    "asm",
    "auto",
    "bitand",
    "bitor",
    "bool",
    "break",
    "case",
    "catch",
    "char",
    "class",
    "compl",
    "const",
    "const_cast",
    "constexpr",
    "continue",
    "decltype",
    "default",
    "delete",
    "do",
    "double",
    "dynamic_cast",
    "else",
    "enum",
    "explicit",
    "export",
    "extern",
    "false",
    "float",
    "for",
    "friend",
    "goto",
    "if",
    "inline",
    "int",
    "long",
    "mutable",
    "namespace",
    "new",
    "noexcept",
    "not",
    "not_eq",
    "nullptr",
    "operator",
    "or",
    "or_eq",
    "private",
    "protected",
    "public",
    "register",
    "reinterpret_cast",
    "restrict",
    "return",
    "short",
    "signed",
    "sizeof",
    "static",
    "static_assert",
    "static_cast",
    "struct",
    "switch",
    "template",
    "this",
    "thread_local",
    "throw",
    "true",
    "try",
    "typedef",
    "typeid",
    "typename",
    "union",
    "unsigned",
    "using",
    "virtual",
    "void",
    "volatile",
    "wchar_t",
    "while",
    "xor",
    "xor_eq",
];

pub fn member(field: &str) -> String {
    if KEYWORDS.contains(&field) {
        format!("{field}_")
    } else {
        field.to_string()
    }
}

/// The code a `_TYPE` constant holds: the scalars in the order of `myco_wire::Scalar`'s declaration.
pub fn scalar_code(s: Scalar) -> u64 {
    [
        Scalar::U8,
        Scalar::I8,
        Scalar::U16,
        Scalar::I16,
        Scalar::U32,
        Scalar::I32,
        Scalar::F32,
        Scalar::U64,
        Scalar::F64,
    ]
    .iter()
    .position(|x| *x == s)
    .unwrap() as u64
}

/// Every `#define NAME VALUE` of `header`, by name. Panics on a name defined twice.
pub fn defines(header: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for line in header.lines() {
        let Some(rest) = line.strip_prefix("#define ") else {
            continue;
        };
        let (name, value) = rest.split_once(' ').unwrap_or((rest, ""));
        let old = out.insert(name.to_string(), value.trim().to_string());
        assert!(old.is_none(), "{name} is defined twice");
    }
    out
}

/// The number a macro stands for: a decimal or hex literal with a `u` suffix, `UINT64_C(...)`, or another macro.
pub fn value(defines: &BTreeMap<String, String>, name: &str) -> u64 {
    let text = defines
        .get(name)
        .unwrap_or_else(|| panic!("the header does not define {name}"));
    let mut text = text.as_str();
    if let Some(inner) = text
        .strip_prefix("UINT64_C(")
        .and_then(|t| t.strip_suffix(')'))
    {
        text = inner;
    }
    let digits = text.trim_end_matches('u');
    if let Some(hex) = digits.strip_prefix("0x") {
        return u64::from_str_radix(hex, 16).unwrap_or_else(|_| panic!("{name} = {text}"));
    }
    if let Ok(n) = digits.parse::<u64>() {
        return n;
    }
    value(defines, text)
}

/// Every constant of `header` against `abi`'s descriptors. Returns how many constants were compared.
pub fn agrees(abi: &AbiDesc, header: &str) -> usize {
    let d = defines(header);
    let p = format!("{}_", screaming(abi.name));
    let mut n = 0;
    let mut eq = |name: String, expected: u64| {
        assert_eq!(value(&d, &name), expected, "{name}");
        n += 1;
    };
    eq(format!("{p}FAMILY_ID"), abi.id as u64);
    eq(format!("{p}FAMILY_VERSION"), abi.version as u64);
    eq(format!("{p}ABI_VERSION"), abi.version_hash() as u64);
    eq(format!("{p}WIRE_HEADER_BYTES"), 4);
    eq(format!("{p}WIRE_HEADER_OPCODE"), 0);
    eq(format!("{p}WIRE_HEADER_VERSION"), 2);
    eq(format!("{p}CHECK_CAPACITY"), 1000);
    for c in abi.consts {
        eq(format!("{p}{}", c.name), c.value as u64);
    }
    for flags in abi.flags {
        for bit in flags.bits {
            eq(
                format!("{p}{}_{}", flags.name.to_ascii_uppercase(), bit.name),
                1u64 << bit.bit,
            );
        }
    }
    for r in abi.records {
        let rp = format!("{p}{}", screaming(r.name));
        eq(format!("{rp}_OPCODE"), r.opcode as u64);
        eq(format!("{rp}_VERSION"), r.version as u64);
        eq(format!("{rp}_STRIDE"), r.stride as u64);
        eq(format!("{rp}_FIELD_COUNT"), r.fields.len() as u64);
        for (i, f) in r.fields.iter().enumerate() {
            let fp = format!("{rp}_{}", f.to_ascii_uppercase());
            eq(format!("{fp}_OFFSET"), r.offset(i) as u64);
            eq(
                format!("{fp}_SIZE"),
                r.types[i].size() as u64 * r.lanes(i) as u64,
            );
            eq(format!("{fp}_LANES"), r.lanes(i) as u64);
            eq(format!("{fp}_TYPE"), scalar_code(r.types[i]));
        }
    }
    for t in abi.tables {
        let tp = format!("{p}{}", screaming(t.name));
        eq(format!("{tp}_TABLE_ID"), t.id as u64);
        eq(
            format!("{tp}_KIND"),
            match t.kind {
                TableKind::Row => 0,
                TableKind::List => 1,
            },
        );
        eq(format!("{tp}_ROWS_TYPE"), scalar_code(t.rows));
        eq(format!("{tp}_ALIGNMENT"), t.block_align() as u64);
        eq(format!("{tp}_COLUMN_COUNT"), t.columns.len() as u64);
        eq(format!("{tp}_CHECK_BYTES"), t.block_bytes(1000));
        for (i, g) in t.groups.iter().enumerate() {
            eq(format!("{tp}_GROUP_{}", g.to_ascii_uppercase()), 1u64 << i);
        }
        for (i, c) in t.columns.iter().enumerate() {
            let cp = format!("{tp}_COL_{}", c.name.to_ascii_uppercase());
            eq(cp.clone(), i as u64);
            eq(format!("{cp}_TYPE"), scalar_code(c.scalar));
            eq(format!("{cp}_LANES"), c.lanes as u64);
            eq(
                format!("{cp}_SIZE"),
                c.lanes as u64 * c.scalar.size() as u64,
            );
            eq(format!("{cp}_ALIGN"), c.align.max(16) as u64);
            eq(
                format!("{cp}_WRITER"),
                match c.writer {
                    Writer::Ts => 0,
                    Writer::Core => 1,
                    Writer::Both => 2,
                },
            );
            eq(
                format!("{cp}_HEAT"),
                match c.heat {
                    Heat::Hot => 0,
                    Heat::Dirty => 1,
                    Heat::Cold => 2,
                },
            );
            eq(format!("{cp}_CHECK_OFFSET"), t.column_offset(i, 1000));
        }
    }
    n
}

/// Capacities at which the C `column_offset` functions are compared with Rust's.
const CAPACITIES: [u32; 5] = [0, 1, 7, 1000, 65537];

/// A C11 translation unit that includes `header_name` and asserts, at compile time, every record struct's member
/// offsets, member sizes and size, and every table column's element size, against `abi`'s descriptors; its `main`
/// returns how many of the tables' `column_offset` results differ from Rust's at [`CAPACITIES`].
pub fn static_asserts(abi: &AbiDesc, header_name: &str) -> String {
    let p = format!("{}_", screaming(abi.name));
    let lower = abi.name.to_ascii_lowercase();
    let family = pascal(abi.name);
    let mut out = String::new();
    let _ = writeln!(out, "#include <stddef.h>");
    let _ = writeln!(out, "#include \"{header_name}\"");
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "_Static_assert({p}ABI_VERSION == 0x{:08x}u, \"ABI_VERSION\");",
        abi.version_hash()
    );
    for r in abi.records {
        let s = format!("{family}{}", r.name);
        let rp = format!("{p}{}", screaming(r.name));
        let _ = writeln!(
            out,
            "_Static_assert(sizeof({s}) == {}u, \"{s} size\");",
            r.stride
        );
        let _ = writeln!(
            out,
            "_Static_assert(sizeof({s}) == {rp}_STRIDE, \"{s} stride\");"
        );
        let _ = writeln!(
            out,
            "_Static_assert(offsetof({s}, wire_opcode) == 0 && offsetof({s}, wire_version) == 2, \"{s} header\");"
        );
        for (i, f) in r.fields.iter().enumerate() {
            let m = member(f);
            let size = r.types[i].size() * r.lanes(i);
            let _ = writeln!(
                out,
                "_Static_assert(offsetof({s}, {m}) == {}u, \"{s}.{m} offset\");",
                r.offset(i)
            );
            let _ = writeln!(
                out,
                "_Static_assert(sizeof((({s} *)0)->{m}) == {size}u, \"{s}.{m} size\");"
            );
            let _ = writeln!(
                out,
                "_Static_assert({rp}_{}_OFFSET == offsetof({s}, {m}), \"{s}.{m} constant\");",
                f.to_ascii_uppercase()
            );
        }
    }
    for t in abi.tables {
        let tp = format!("{p}{}", screaming(t.name));
        for (i, c) in t.columns.iter().enumerate() {
            let e = format!("{family}{}{}", pascal(t.name), pascal(c.name));
            let _ = writeln!(
                out,
                "_Static_assert(sizeof({e}) == {}u, \"{e} size\");",
                c.lanes * c.scalar.size()
            );
            let _ = writeln!(
                out,
                "_Static_assert({tp}_COL_{} == {i}u, \"{e} index\");",
                c.name.to_ascii_uppercase()
            );
        }
    }
    let _ = writeln!(out);
    let _ = writeln!(out, "int main(void) {{");
    let _ = writeln!(out, "    int wrong = 0;");
    for t in abi.tables {
        let f = format!(
            "{lower}_{}_column_offset",
            screaming(t.name).to_ascii_lowercase()
        );
        for cap in CAPACITIES {
            for i in 0..t.columns.len() {
                let _ = writeln!(
                    out,
                    "    wrong += {f}({i}u, {cap}u) != UINT64_C({});",
                    t.column_offset(i, cap)
                );
            }
            let _ = writeln!(
                out,
                "    wrong += {f}({}u, {cap}u) != UINT64_C({});",
                t.columns.len(),
                t.block_bytes(cap)
            );
        }
    }
    let _ = writeln!(out, "    return wrong;");
    let _ = writeln!(out, "}}");
    out
}

/// A C compiler: the program and the arguments that come before the file names.
pub struct Compiler {
    pub program: String,
    pub args: Vec<String>,
    /// `cl`-style flags (MSVC) rather than `cc`-style.
    pub msvc: bool,
}

/// The C compiler to use: `CC` (split on spaces, so `CC="clang --target=..."` works), else the first of `cl`,
/// `clang`, `gcc`, `cc` found on `PATH`. None when there is none.
pub fn find_compiler() -> Option<Compiler> {
    let from_env = std::env::var("CC").ok().filter(|s| !s.trim().is_empty());
    let (program, args) = match from_env {
        Some(cc) => {
            let mut parts = cc.split_whitespace().map(str::to_string);
            (parts.next()?, parts.collect())
        }
        None => {
            let path = std::env::var_os("PATH")?;
            let exts: &[&str] = if cfg!(windows) {
                &[".exe", ".cmd", ".bat"]
            } else {
                &[""]
            };
            let found = ["cl", "clang", "gcc", "cc"].iter().find_map(|name| {
                std::env::split_paths(&path).find_map(|dir| {
                    exts.iter()
                        .map(|ext| dir.join(format!("{name}{ext}")))
                        .find(|p| p.is_file())
                })
            })?;
            (found.to_string_lossy().into_owned(), Vec::new())
        }
    };
    let stem = Path::new(&program)
        .file_stem()
        .map(|s| s.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let msvc = stem == "cl" || stem == "clang-cl";
    Some(Compiler {
        program,
        args,
        msvc,
    })
}

impl Compiler {
    fn command(&self) -> Command {
        let mut cmd = Command::new(&self.program);
        cmd.args(&self.args);
        cmd
    }

    fn run(&self, mut cmd: Command, what: &str) {
        let out = cmd
            .output()
            .unwrap_or_else(|e| panic!("cannot start {}: {e}", self.program));
        assert!(
            out.status.success(),
            "{what} failed with {}:\n{}\n{}",
            self.program,
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
    }

    /// Compiles `file` to an object in `dir`, as `std` (`c99`, `c11` or `c++17`), with every warning an error.
    pub fn object(&self, dir: &Path, file: &Path, std: &str) {
        let mut cmd = self.command();
        cmd.current_dir(dir);
        if self.msvc {
            let lang = if std.starts_with("c++") { "/TP" } else { "/TC" };
            // cl has no C99 mode: its C11 is the strictest it offers
            let std = match std {
                "c99" | "c11" => "/std:c11",
                _ => "/std:c++17",
            };
            cmd.args(["/nologo", "/c", "/W4", "/WX", std, lang])
                .arg(file);
        } else {
            let lang = if std.starts_with("c++") { "c++" } else { "c" };
            cmd.args(["-c", "-x", lang, &format!("-std={std}")])
                .args(["-pedantic", "-Wall", "-Wextra", "-Werror", "-o"])
                .arg(dir.join("out.o"))
                .arg(file);
        }
        self.run(cmd, &format!("compiling {} as {std}", file.display()));
    }

    /// Links `file` into an executable in `dir` and runs it; `Some(exit code)`, or `None` when the executable cannot
    /// run on this machine (a cross compiler) or cannot be linked.
    pub fn run_exe(&self, dir: &Path, file: &Path) -> Option<i32> {
        let exe = dir.join(if cfg!(windows) { "check.exe" } else { "check" });
        let mut cmd = self.command();
        cmd.current_dir(dir);
        if self.msvc {
            cmd.args(["/nologo", "/W4", "/std:c11", "/TC"])
                .arg(file)
                .arg(format!("/Fe:{}", exe.display()));
        } else {
            cmd.args(["-x", "c", "-std=c11"])
                .arg(file)
                .arg("-o")
                .arg(&exe);
        }
        let linked = cmd.output().ok()?;
        if !linked.status.success() {
            eprintln!(
                "c_check: could not link an executable with {} (a cross compiler?); the column_offset functions were compiled, not run:\n{}",
                self.program,
                String::from_utf8_lossy(&linked.stderr)
            );
            return None;
        }
        match Command::new(&exe).output() {
            Ok(out) => out.status.code(),
            Err(e) => {
                eprintln!(
                    "c_check: the executable built by {} does not run here ({e}); the column_offset functions were compiled, not run",
                    self.program
                );
                None
            }
        }
    }
}

/// A fresh directory under the system's temporary folder.
pub fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("myco-c-check-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

/// Writes `header` as `header_name` in a scratch directory and, with the compiler [`find_compiler`] finds, compiles:
/// the header alone as C99 and as C++17, then [`static_asserts`] as C11, then runs it where it can. Returns the
/// compiler's name, or `None` (with a message on stderr) when no compiler was found.
pub fn compile(
    abi: &AbiDesc,
    header: &str,
    header_name: &str,
    scratch_name: &str,
) -> Option<String> {
    let Some(cc) = find_compiler() else {
        eprintln!(
            "c_check: SKIPPED: no C compiler (set CC, or put cl, clang, gcc or cc on PATH); the header was checked by parsing only"
        );
        return None;
    };
    let dir = scratch(scratch_name);
    fs::write(dir.join(header_name), header).unwrap();
    let alone = dir.join("alone.c");
    fs::write(
        &alone,
        format!("#include \"{header_name}\"\nint mycocheck_alone(void) {{ return (int)({}_ABI_VERSION & 1u); }}\n", screaming(abi.name)),
    )
    .unwrap();
    cc.object(&dir, &alone, "c99");
    let alone_cpp = dir.join("alone.cpp");
    fs::write(
        &alone_cpp,
        format!("#include \"{header_name}\"\nextern \"C\" int mycocheck_alone(void);\nint mycocheck_cpp() {{ return (int)({}_ABI_VERSION & 1u); }}\n", screaming(abi.name)),
    )
    .unwrap();
    cc.object(&dir, &alone_cpp, "c++17");
    let asserts = dir.join("asserts.c");
    fs::write(&asserts, static_asserts(abi, header_name)).unwrap();
    cc.object(&dir, &asserts, "c11");
    if let Some(code) = cc.run_exe(&dir, &asserts) {
        assert_eq!(
            code, 0,
            "{code} column_offset results of the C header differ from Rust's"
        );
        eprintln!("c_check: ran the column_offset checks: all equal");
    }
    let _ = fs::remove_dir_all(&dir);
    Some(cc.program)
}
