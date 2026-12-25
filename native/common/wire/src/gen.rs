//! The TypeScript generator for a whole boundary (cargo feature `gen`; needs `std`, no other dependency).
//!
//! Given an [`AbiDesc`] (records, tables, constants and flag bits) it writes one file, committed:
//! `src/engine/render/core/abi.generated.ts` for the render core. The file holds `ABI_VERSION`, the constants and flag
//! bits, every record's opcode, stride and field offsets, every table's kind (a row table or a list, R39) and columns
//! (`name`, scalar, lanes, stride, alignment, writer, heat, group, loops), a `makeViews` that builds one typed array a
//! column from the addresses the core exports, and `columnOffsets`, the layout rule of [`TableDesc::column_offset`] in
//! TypeScript, with the offsets Rust computes at capacity 1,000 so a test can compare the two.
//!
//! The output is deterministic: declaration order, no timestamps or paths, LF line endings. The C header of
//! `api-and-models.md` section 4.1 (`render.h`) is [`c`]'s, from the same descriptors; nothing here calls it, so
//! [`outputs`] is the TypeScript file alone.
//!
//! `anim-wire`'s own generator is untouched; its output stays byte-identical.

pub mod c;

use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};
use std::prelude::v1::*;

use crate::abi::AbiDesc;
use crate::columns::{TableDesc, TableKind};
use crate::record::{RecordDesc, HEADER_BYTES, HEADER_OPCODE, HEADER_VERSION};

/// Where the render core's file goes, relative to the repository root.
pub const RENDER_TS: &str = "src/engine/render/core/abi.generated.ts";

/// The capacity at which the file records every table's offsets, for the TypeScript test of `columnOffsets`.
pub const CHECK_CAPACITY: u32 = 1000;

/// One generated file: its path relative to the repository root and its contents.
pub struct Output {
    pub path: PathBuf,
    pub contents: String,
}

/// A file that differs from what the generator writes, and how.
pub struct Stale {
    pub path: PathBuf,
    pub summary: String,
}

/// The files the generator writes for `abi`.
pub fn outputs(abi: &AbiDesc) -> Vec<Output> {
    vec![Output {
        path: PathBuf::from(RENDER_TS),
        contents: typescript(abi),
    }]
}

/// Writes the outputs under `root` (or, with `check`, only compares them) and returns the files that differed.
/// CRLF in a file on disk (a Windows checkout) is read as LF.
pub fn write_or_check(root: &Path, outputs: &[Output], check: bool) -> Result<Vec<Stale>, String> {
    let mut stale = Vec::new();
    for output in outputs {
        let path = root.join(&output.path);
        let current = fs::read_to_string(&path)
            .ok()
            .map(|s| s.replace("\r\n", "\n"));
        if current.as_deref() == Some(output.contents.as_str()) {
            continue;
        }
        stale.push(Stale {
            path: output.path.clone(),
            summary: match &current {
                Some(old) => diff_summary(old, &output.contents),
                None => "the file does not exist".to_string(),
            },
        });
        if !check {
            if let Some(dir) = path.parent() {
                fs::create_dir_all(dir)
                    .map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
            }
            fs::write(&path, &output.contents)
                .map_err(|e| format!("cannot write {}: {e}", path.display()))?;
        }
    }
    Ok(stale)
}

/// Where two texts first differ, in a line.
fn diff_summary(old: &str, new: &str) -> String {
    let (a, b): (Vec<&str>, Vec<&str>) = (old.lines().collect(), new.lines().collect());
    let first = (0..a.len().max(b.len())).find(|&i| a.get(i) != b.get(i));
    let cut = |s: Option<&&str>| -> String {
        let s = s.copied().unwrap_or("<end of file>");
        s.chars().take(100).collect()
    };
    match first {
        Some(i) => format!(
            "{} lines on disk, {} generated; first difference at line {}: disk `{}`, generated `{}`",
            a.len(),
            b.len(),
            i + 1,
            cut(a.get(i)),
            cut(b.get(i))
        ),
        None => "line endings or the final newline differ".to_string(),
    }
}

/// The generator's `main`: writes `abi`'s files under `root`, or with `--check` in `args` reports the stale ones and
/// returns 1. `command` is what the message tells the reader to run.
pub fn run(abi: &AbiDesc, root: &Path, args: &[String], command: &str) -> i32 {
    let check = args.iter().any(|a| a == "--check");
    match write_or_check(root, &outputs(abi), check) {
        Ok(stale) if check && !stale.is_empty() => {
            for s in &stale {
                eprintln!("render-abi-gen: stale {}: {}", s.path.display(), s.summary);
            }
            eprintln!("render-abi-gen: run `{command}`");
            1
        }
        Ok(stale) => {
            for s in &stale {
                println!("render-abi-gen: wrote {}", s.path.display());
            }
            0
        }
        Err(e) => {
            eprintln!("render-abi-gen: {e}");
            1
        }
    }
}

/// `PassRange` → `PASS_RANGE`.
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

/// `world_bounds` → `worldBounds`.
pub fn camel(name: &str) -> String {
    let mut out = String::new();
    let mut upper = false;
    for c in name.chars() {
        if c == '_' {
            upper = true;
        } else if upper {
            out.push(c.to_ascii_uppercase());
            upper = false;
        } else {
            out.push(c);
        }
    }
    out
}

/// A JSDoc block from a doc string (each `///` line keeps one leading space, which is dropped).
fn jsdoc(out: &mut String, indent: &str, doc: &str) {
    let lines: Vec<String> = doc
        .lines()
        .map(|l| {
            l.strip_prefix(' ')
                .unwrap_or(l)
                .trim_end()
                .replace("*/", "* /")
        })
        .skip_while(|l| l.is_empty())
        .collect();
    let end = lines
        .iter()
        .rposition(|l| !l.is_empty())
        .map_or(0, |i| i + 1);
    let lines = &lines[..end];
    if lines.is_empty() {
        return;
    }
    if lines.len() == 1 {
        let _ = writeln!(out, "{indent}/** {} */", lines[0]);
        return;
    }
    let _ = writeln!(out, "{indent}/**");
    for line in lines {
        if line.is_empty() {
            let _ = writeln!(out, "{indent} *");
        } else {
            let _ = writeln!(out, "{indent} * {line}");
        }
    }
    let _ = writeln!(out, "{indent} */");
}

/// The whole TypeScript file.
pub fn typescript(abi: &AbiDesc) -> String {
    let mut out = String::new();
    let _ = writeln!(
        out,
        "// Generated by render-abi-gen (`npm run build:render`) from native/render/crates/render-abi/src/."
    );
    let _ = writeln!(
        out,
        "// Do not edit: change the Rust and rebuild. Internal to the render core (ADR 0827): never part of the public API."
    );
    let _ = writeln!(out);
    jsdoc(&mut out, "", abi.doc);
    let _ = writeln!(
        out,
        "export const ABI_FAMILY = {{ name: \"{}\", id: {}, version: {} }} as const;",
        abi.name, abi.id, abi.version
    );
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "/** The 32-bit FNV-1a hash of every descriptor below (api-and-models.md section 4.1). The module's `abi_version()` returns the same number. */"
    );
    let _ = writeln!(
        out,
        "export const ABI_VERSION = 0x{:08x};",
        abi.version_hash()
    );
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "/** The header every record starts with: the opcode (`u16`, the family id in the high byte), then the family's version (`u16`). */"
    );
    let _ = writeln!(
        out,
        "export const WIRE_HEADER = {{ bytes: {HEADER_BYTES}, opcode: {HEADER_OPCODE}, version: {HEADER_VERSION} }} as const;"
    );
    out.push_str(RUNTIME);
    for c in abi.consts {
        let _ = writeln!(out);
        jsdoc(&mut out, "", c.doc);
        let _ = writeln!(out, "export const {} = {};", c.name, c.value);
    }
    for flags in abi.flags {
        let _ = writeln!(out);
        jsdoc(&mut out, "", flags.doc);
        let _ = writeln!(out, "export const {} = {{", flags.name.to_ascii_uppercase());
        for bit in flags.bits {
            jsdoc(&mut out, "  ", bit.doc);
            let _ = writeln!(out, "  {}: 0x{:x},", bit.name, 1u64 << bit.bit);
        }
        let _ = writeln!(out, "}} as const;");
    }
    for record in abi.records {
        record_ts(&mut out, record);
    }
    for table in abi.tables {
        table_ts(&mut out, table);
    }
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "/** Every table, in declaration order; a table's id is its `id`, which `table_column_ptr` takes. */"
    );
    let _ = writeln!(out, "export const TABLES = [");
    for table in abi.tables {
        let _ = writeln!(out, "  {},", screaming(table.name));
    }
    let _ = writeln!(out, "] as const;");
    out
}

fn record_ts(out: &mut String, record: &RecordDesc) {
    let _ = writeln!(out);
    jsdoc(out, "", record.doc);
    let _ = writeln!(out, "export const {} = {{", screaming(record.name));
    let _ = writeln!(out, "  opcode: 0x{:04x},", record.opcode);
    let _ = writeln!(out, "  version: {},", record.version);
    let _ = writeln!(out, "  stride: {},", record.stride);
    let _ = writeln!(out, "  fields: {{");
    for (i, name) in record.fields.iter().enumerate() {
        jsdoc(out, "    ", record.docs[i]);
        let _ = writeln!(
            out,
            "    {}: {{ offset: {}, type: \"{}\", lanes: {} }},",
            camel(name),
            record.offset(i),
            record.types[i].ts_name(),
            record.lanes(i)
        );
    }
    let _ = writeln!(out, "  }},");
    let _ = writeln!(out, "}} as const;");
}

fn table_ts(out: &mut String, table: &TableDesc) {
    let _ = writeln!(out);
    jsdoc(out, "", table.doc);
    let _ = writeln!(out, "export const {} = {{", screaming(table.name));
    let _ = writeln!(out, "  name: \"{}\",", table.name);
    let _ = writeln!(out, "  id: {},", table.id);
    let _ = writeln!(out, "  kind: \"{}\",", table.kind.ts_name());
    let _ = writeln!(out, "  rows: \"{}\",", table.rows.ts_name());
    let _ = writeln!(out, "  alignment: {},", table.block_align());
    let _ = writeln!(
        out,
        "{}",
        match table.kind {
            TableKind::Row => "  /** Dirty groups: the bit a write of a column sets in `dirty`. */",
            TableKind::List =>
                "  /** A list has no dirty group: one writer rewrites it whole each frame. */",
        }
    );
    let _ = writeln!(out, "  groups: {{");
    for (i, group) in table.groups.iter().enumerate() {
        let _ = writeln!(out, "    {group}: 0x{:x},", 1u32 << i);
    }
    let _ = writeln!(out, "  }},");
    let _ = writeln!(out, "  columns: [");
    for column in table.columns {
        jsdoc(out, "    ", column.doc);
        let loops: Vec<String> = column.loops.iter().map(|l| format!("\"{l}\"")).collect();
        let group = column
            .group
            .map_or("null".to_string(), |g| format!("\"{g}\""));
        let _ = writeln!(
            out,
            "    {{ name: \"{}\", scalar: \"{}\", lanes: {}, stride: {}, alignment: {}, writer: \"{}\", heat: \"{}\", group: {}, loops: [{}] }},",
            camel(column.name),
            column.scalar.ts_name(),
            column.lanes,
            column.stride(),
            column.base_align(),
            column.writer.ts_name(),
            column.heat.ts_name(),
            group,
            loops.join(", ")
        );
    }
    let _ = writeln!(out, "  ],");
    let _ = writeln!(
        out,
        "  /** A column's index: what `table_column_ptr` takes. */"
    );
    let _ = writeln!(out, "  column: {{");
    for (i, column) in table.columns.iter().enumerate() {
        let _ = writeln!(out, "    {}: {},", camel(column.name), i);
    }
    let _ = writeln!(out, "  }},");
    let offsets: Vec<String> = (0..table.columns.len())
        .map(|i| table.column_offset(i, CHECK_CAPACITY).to_string())
        .collect();
    let _ = writeln!(
        out,
        "  /** What Rust's layout rule gives at {CHECK_CAPACITY} rows, for the test of `columnOffsets`. */"
    );
    let _ = writeln!(
        out,
        "  check: {{ capacity: {CHECK_CAPACITY}, offsets: [{}], bytes: {} }},",
        offsets.join(", "),
        table.block_bytes(CHECK_CAPACITY)
    );
    let _ = writeln!(out, "}} as const;");
}

/// The part of the file that does not depend on the descriptors.
const RUNTIME: &str = r#"
/** A scalar's name in the tables below. */
export type ScalarName = "u8" | "i8" | "u16" | "i16" | "u32" | "i32" | "f32" | "u64" | "f64";

/** The typed array each scalar is read and written through. */
export interface ScalarArrays {
  u8: Uint8Array;
  i8: Int8Array;
  u16: Uint16Array;
  i16: Int16Array;
  u32: Uint32Array;
  i32: Int32Array;
  f32: Float32Array;
  u64: BigUint64Array;
  f64: Float64Array;
}

/** Bytes in one scalar. */
export const SCALAR_BYTES = { u8: 1, i8: 1, u16: 2, i16: 2, u32: 4, i32: 4, f32: 4, u64: 8, f64: 8 } as const;

/** The typed-array constructor of each scalar (`u64`: `BigUint64Array`, `f64`: `Float64Array`). */
export const ARRAY_CONSTRUCTORS: { [K in ScalarName]: new (buffer: ArrayBufferLike, byteOffset: number, length: number) => ScalarArrays[K] } = {
  u8: Uint8Array,
  i8: Int8Array,
  u16: Uint16Array,
  i16: Int16Array,
  u32: Uint32Array,
  i32: Int32Array,
  f32: Float32Array,
  u64: BigUint64Array,
  f64: Float64Array,
};

/**
 * What a table is: a `row` table is written a row at a time through handles, so its first two columns are the hidden
 * `dirty` and `gen` and it has dirty groups and a log of written rows; a `list` is rewritten whole each frame by one
 * writer, so it has neither hidden column, no group and no log, and its columns count from 0.
 */
export type TableKind = "row" | "list";

/** What `makeViews` and `columnOffsets` read of a generated table. */
export interface TableShape {
  readonly name: string;
  readonly kind: TableKind;
  readonly alignment: number;
  readonly columns: readonly {
    readonly name: string;
    readonly scalar: ScalarName;
    readonly lanes: number;
    readonly stride: number;
    readonly alignment: number;
  }[];
}

/**
 * One typed array a column, by the column's name. A column of `lanes` scalars is `lanes` elements a row. A row
 * table's views include its hidden `dirty` and `gen`; a list has neither.
 */
export type TableViews<T extends TableShape> = { readonly [C in T["columns"][number] as C["name"]]: ScalarArrays[C["scalar"]] };

/**
 * Where the core put a table's columns: one address a column, by column index (`table_column_ptr`), and the row
 * capacity (`table_capacity`).
 */
export interface ColumnPlacement {
  readonly ptr: ArrayLike<number>;
  readonly capacity: number;
}

/**
 * The layout rule of `myco-wire` in TypeScript: column `c` starts at the next multiple of `max(16, alignment)` after
 * the previous column's end, and takes `capacity * stride` bytes. The core's `table_column_ptr` is the truth; this is
 * for tests and for sizing a block (`bytes`).
 */
export function columnOffsets(table: TableShape, capacity: number): { offsets: number[]; bytes: number } {
  const offsets: number[] = [];
  let at = 0;
  for (const column of table.columns) {
    const align = Math.max(16, column.alignment);
    at = Math.ceil(at / align) * align;
    offsets.push(at);
    at += capacity * column.stride;
  }
  return { offsets, bytes: at };
}

/**
 * One typed array a column over the core's memory, from the addresses it exports, for a row table or a list: every
 * column of `table.columns` gets a view, so a row table's `dirty` and `gen` are among them and a list has none.
 * **Views are stale after any call that can grow the memory** (api-and-models.md section 4.4): make them again from
 * the new `memory.buffer`.
 * Throws a `RangeError` when a column is misaligned or ends past the buffer.
 */
export function makeViews<T extends TableShape>(
  memory: { readonly buffer: ArrayBufferLike } | ArrayBufferLike,
  table: T,
  placement: ColumnPlacement,
): TableViews<T> {
  const buffer: ArrayBufferLike = "buffer" in memory ? memory.buffer : memory;
  if (placement.ptr.length !== table.columns.length) {
    throw new RangeError(`${table.name}: ${placement.ptr.length} column addresses for ${table.columns.length} columns`);
  }
  const views: Record<string, unknown> = {};
  table.columns.forEach((column, i) => {
    const ptr = placement.ptr[i];
    const size = SCALAR_BYTES[column.scalar];
    const end = ptr + placement.capacity * column.stride;
    if (!Number.isInteger(ptr) || ptr % size !== 0 || ptr % Math.max(16, column.alignment) !== 0) {
      throw new RangeError(`${table.name}.${column.name}: address ${ptr} is not aligned to ${Math.max(16, column.alignment)}`);
    }
    if (end > buffer.byteLength) {
      throw new RangeError(`${table.name}.${column.name}: ends at ${end}, past the memory's ${buffer.byteLength} bytes`);
    }
    views[column.name] = new ARRAY_CONSTRUCTORS[column.scalar](buffer, ptr, placement.capacity * column.lanes);
  });
  return views as TableViews<T>;
}
"#;
