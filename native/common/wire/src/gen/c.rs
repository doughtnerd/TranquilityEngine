//! The C header generator (task C14; `api-and-models.md` sections 4.1 and 5.3): the same descriptors the TypeScript
//! file is written from, as one C99 header for a native host (`render.h` for the render core).
//!
//! What the header holds, in this order, every name prefixed with the family's name (`RENDER_`, `Render`, `render_`):
//!
//! - the include guard (`MYCO_RENDER_H`), `<stdint.h>` (the only include) and the `extern "C"` guard;
//! - the family's id and version, `ABI_VERSION`, the record header's layout, and the codes the `_TYPE`, `_KIND`,
//!   `_WRITER` and `_HEAT` constants below hold;
//! - the constants (the boundary's enumerations, such as the status codes, are constants in the descriptors), then the
//!   flag bits, each set in declaration order;
//! - every record: its opcode, version, stride and each field's offset, size, lanes and type as constants, and a plain
//!   `struct` with the record's exact layout (the header's two words, the fields in declaration order, every padding
//!   byte an explicit `uint8_t` array, so no compiler pads it differently), with a size check;
//! - every table: its id, kind, row-index type, alignment, dirty groups, and each column's index (what
//!   `table_column_ptr` takes), type, lanes, bytes a row, base alignment, writer and heat, a typedef of one row's
//!   element, the offsets the layout rule gives at [`CHECK_CAPACITY`] (as the TypeScript file's `check`), and
//!   `render_<table>_column_offset(column, capacity)`, the layout rule in C. Tables are struct-of-arrays, so they have
//!   no struct; a column's address comes from the core.
//!
//! Constants are macros (`#define`), so they are integer constant expressions in C and C++ alike; a value that does
//! not fit 32 bits is `UINT64_C(...)`. Doc comments become C comments; the header is ASCII (the few non-ASCII
//! characters of the docs are spelt out). The output is deterministic: declaration order, no timestamps or paths, LF
//! line endings.
//!
//! The TypeScript generator (the parent module) is unchanged by this one and never calls it.

use std::fmt::Write as _;
use std::path::PathBuf;
use std::prelude::v1::*;

use super::{camel, screaming, Output, CHECK_CAPACITY};
use crate::abi::AbiDesc;
use crate::columns::{Heat, TableDesc, TableKind, Writer, COLUMN_ALIGN};
use crate::record::{RecordDesc, Scalar, HEADER_BYTES, HEADER_OPCODE, HEADER_VERSION};

/// Where the render core's header goes, relative to the repository root (`api-and-models.md` section 4.1).
pub const RENDER_H: &str = "native/render/include/render.h";

/// The header for `abi`, at [`RENDER_H`].
pub fn output(abi: &AbiDesc) -> Output {
    Output {
        path: PathBuf::from(RENDER_H),
        contents: header(abi),
    }
}

/// The code a `_TYPE` constant holds for `scalar` (`RENDER_SCALAR_U8` is 0 ... `RENDER_SCALAR_F64` is 8).
const fn scalar_code(scalar: Scalar) -> u32 {
    match scalar {
        Scalar::U8 => 0,
        Scalar::I8 => 1,
        Scalar::U16 => 2,
        Scalar::I16 => 3,
        Scalar::U32 => 4,
        Scalar::I32 => 5,
        Scalar::F32 => 6,
        Scalar::U64 => 7,
        Scalar::F64 => 8,
    }
}

/// The C type of one `scalar`.
const fn c_type(scalar: Scalar) -> &'static str {
    match scalar {
        Scalar::U8 => "uint8_t",
        Scalar::I8 => "int8_t",
        Scalar::U16 => "uint16_t",
        Scalar::I16 => "int16_t",
        Scalar::U32 => "uint32_t",
        Scalar::I32 => "int32_t",
        Scalar::F32 => "float",
        Scalar::U64 => "uint64_t",
        Scalar::F64 => "double",
    }
}

const SCALARS: [Scalar; 9] = [
    Scalar::U8,
    Scalar::I8,
    Scalar::U16,
    Scalar::I16,
    Scalar::U32,
    Scalar::I32,
    Scalar::F32,
    Scalar::U64,
    Scalar::F64,
];

/// The macro prefix of `abi`'s names: `RENDER_`.
fn macro_prefix(abi: &AbiDesc) -> String {
    format!("{}_", screaming(abi.name))
}

/// `world_bounds` → `WorldBounds`; `FrameSettings` stays as it is.
fn pascal(name: &str) -> String {
    let camel = camel(name);
    let mut chars = camel.chars();
    match chars.next() {
        Some(first) => first.to_ascii_uppercase().to_string() + chars.as_str(),
        None => String::new(),
    }
}

/// The C type name of `record`'s struct in `abi`: `RenderFrameSettings`.
fn struct_name(abi: &AbiDesc, record: &RecordDesc) -> String {
    format!("{}{}", pascal(abi.name), pascal(record.name))
}

/// C and C++ keywords (and the names of `<stdint.h>`'s macros a field could clash with): a field or column with one of
/// these names gets a trailing `_` in the struct.
const RESERVED: &[&str] = &[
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

/// A struct member's name for field `name`: the name, or the name and `_` when it is a C or C++ keyword.
fn member_name(name: &str) -> String {
    if RESERVED.contains(&name) {
        format!("{name}_")
    } else {
        name.to_string()
    }
}

/// `text` with every non-ASCII character spelt out in ASCII (the header is ASCII, so no compiler warns about its
/// code page), and `*/` broken so a doc cannot end its comment.
fn ascii(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '\u{00d7}' => out.push('x'),
            '\u{2212}' | '\u{2013}' | '\u{2014}' => out.push('-'),
            '\u{00a7}' => out.push_str("section "),
            '\u{2192}' => out.push_str("->"),
            '\u{2264}' => out.push_str("<="),
            '\u{2265}' => out.push_str(">="),
            '\u{2018}' | '\u{2019}' => out.push('\''),
            '\u{201c}' | '\u{201d}' => out.push('"'),
            '\u{00b2}' => out.push_str("^2"),
            '\u{00b5}' | '\u{03bc}' => out.push('u'),
            c if c.is_ascii() => out.push(c),
            _ => out.push('?'),
        }
    }
    out.replace("*/", "* /")
}

/// A C comment from a doc string (each `///` line keeps one leading space, which is dropped). Nothing for an empty doc.
fn comment(out: &mut String, indent: &str, doc: &str) {
    let lines: Vec<String> = doc
        .lines()
        .map(|l| ascii(l.strip_prefix(' ').unwrap_or(l).trim_end()))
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

fn define(out: &mut String, name: &str, value: impl core::fmt::Display) {
    let _ = writeln!(out, "#define {name} {value}");
}

/// An unsigned literal: `12u`, or `UINT64_C(...)` past 32 bits.
fn unsigned(value: u64) -> String {
    if value <= u32::MAX as u64 {
        format!("{value}u")
    } else {
        format!("UINT64_C({value})")
    }
}

/// A mask literal: `0x10u`, or `UINT64_C(0x...)` past 32 bits.
fn mask(value: u64) -> String {
    if value <= u32::MAX as u64 {
        format!("0x{value:x}u")
    } else {
        format!("UINT64_C(0x{value:x})")
    }
}

fn section(out: &mut String, title: &str) {
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "/* ------------------------------------------------------------------------------------------------------------------"
    );
    let _ = writeln!(out, " * {title}");
    let _ = writeln!(out, " */");
}

/// The whole header.
pub fn header(abi: &AbiDesc) -> String {
    let p = macro_prefix(abi);
    let lower = abi.name.to_ascii_lowercase();
    let guard = format!("MYCO_{}H", p);
    let mut out = String::new();
    let _ = writeln!(
        out,
        "/* Generated by {lower}-abi-gen --c-header (npm run build:{lower}) from the {lower} family's declarations."
    );
    let _ = writeln!(
        out,
        " * Do not edit: change the Rust and rebuild. Internal to the {lower} core (ADR 0827): no stable API."
    );
    let _ = writeln!(out, " *");
    for line in ascii(abi.doc).lines() {
        let _ = writeln!(out, " * {line}");
    }
    let _ = writeln!(out, " *");
    let _ = writeln!(
        out,
        " * C99, nothing but <stdint.h>. Records are little-endian, as the core writes them; their structs assume a"
    );
    let _ = writeln!(
        out,
        " * little-endian host with IEEE 754 float and double (every target the core builds for). Tables are columns, not"
    );
    let _ = writeln!(
        out,
        " * structs: a column's address comes from the core (table_column_ptr), element i is at that address + i * its size."
    );
    let _ = writeln!(out, " */");
    let _ = writeln!(out, "#ifndef {guard}");
    let _ = writeln!(out, "#define {guard}");
    let _ = writeln!(out);
    let _ = writeln!(out, "#include <stdint.h>");
    let _ = writeln!(out);
    let _ = writeln!(out, "#ifdef __cplusplus");
    let _ = writeln!(out, "extern \"C\" {{");
    let _ = writeln!(out, "#endif");

    section(&mut out, "The family, the version hash and the codes below");
    let _ = writeln!(out);
    define(&mut out, &format!("{p}FAMILY_ID"), unsigned(abi.id as u64));
    define(
        &mut out,
        &format!("{p}FAMILY_VERSION"),
        unsigned(abi.version as u64),
    );
    let _ = writeln!(
        out,
        "/** The 32-bit FNV-1a hash of every descriptor below; the core's abi_version() returns the same number. */"
    );
    define(
        &mut out,
        &format!("{p}ABI_VERSION"),
        format!("0x{:08x}u", abi.version_hash()),
    );
    let _ = writeln!(
        out,
        "/** The header every record starts with: the opcode (uint16_t, the family id in the high byte), then the family's version (uint16_t). */"
    );
    define(
        &mut out,
        &format!("{p}WIRE_HEADER_BYTES"),
        unsigned(HEADER_BYTES as u64),
    );
    define(
        &mut out,
        &format!("{p}WIRE_HEADER_OPCODE"),
        unsigned(HEADER_OPCODE as u64),
    );
    define(
        &mut out,
        &format!("{p}WIRE_HEADER_VERSION"),
        unsigned(HEADER_VERSION as u64),
    );
    let _ = writeln!(
        out,
        "/** Every table column starts on a multiple of this many bytes (a column's own alignment may only raise it). */"
    );
    define(
        &mut out,
        &format!("{p}COLUMN_ALIGN"),
        unsigned(COLUMN_ALIGN as u64),
    );
    let _ = writeln!(
        out,
        "/** The capacity at which each table's CHECK_ constants record the layout rule's offsets. */"
    );
    define(
        &mut out,
        &format!("{p}CHECK_CAPACITY"),
        unsigned(CHECK_CAPACITY as u64),
    );
    let _ = writeln!(out, "/** What a _TYPE constant holds. */");
    for scalar in SCALARS {
        define(
            &mut out,
            &format!("{p}SCALAR_{}", scalar.ts_name().to_ascii_uppercase()),
            unsigned(scalar_code(scalar) as u64),
        );
    }
    let _ = writeln!(
        out,
        "/** What a table's _KIND holds: a row table (hidden dirty and gen columns first, dirty groups) or a list. */"
    );
    define(&mut out, &format!("{p}TABLE_KIND_ROW"), "0u");
    define(&mut out, &format!("{p}TABLE_KIND_LIST"), "1u");
    let _ = writeln!(out, "/** What a column's _WRITER holds. */");
    define(&mut out, &format!("{p}WRITER_TS"), "0u");
    define(&mut out, &format!("{p}WRITER_CORE"), "1u");
    define(&mut out, &format!("{p}WRITER_BOTH"), "2u");
    let _ = writeln!(out, "/** What a column's _HEAT holds. */");
    define(&mut out, &format!("{p}HEAT_HOT"), "0u");
    define(&mut out, &format!("{p}HEAT_DIRTY"), "1u");
    define(&mut out, &format!("{p}HEAT_COLD"), "2u");
    let _ = writeln!(out);
    let _ = writeln!(
        out,
        "/* The structs below need these; a host where they fail cannot read the records as structs. */"
    );
    let _ = writeln!(
        out,
        "typedef char {lower}_check_scalars[(sizeof(float) == 4 && sizeof(double) == 8 && sizeof(uint64_t) == 8) ? 1 : -1];"
    );

    if !abi.consts.is_empty() {
        section(&mut out, "Constants");
        for c in abi.consts {
            let _ = writeln!(out);
            comment(&mut out, "", c.doc);
            define(
                &mut out,
                &format!("{p}{}", c.name),
                unsigned(c.value as u64),
            );
        }
    }

    if !abi.flags.is_empty() {
        section(&mut out, "Flag bits");
        for flags in abi.flags {
            let _ = writeln!(out);
            comment(&mut out, "", flags.doc);
            let set = flags.name.to_ascii_uppercase();
            for bit in flags.bits {
                comment(&mut out, "", bit.doc);
                define(
                    &mut out,
                    &format!("{p}{set}_{}", bit.name),
                    mask(1u64 << bit.bit),
                );
            }
        }
    }

    if !abi.records.is_empty() {
        section(&mut out, "Records");
        for record in abi.records {
            record_c(&mut out, abi, record);
        }
    }

    if !abi.tables.is_empty() {
        section(&mut out, "Tables");
        let _ = writeln!(out);
        let _ = writeln!(
            out,
            "/**\n * The layout rule: where column `column` of a table whose columns have these strides (bytes a row) and base\n * alignments starts, in bytes from the block's start, for `capacity` rows. With `column == count` it is the\n * block's size. Each table below has its own form, which needs no arrays.\n */"
        );
        let _ = writeln!(
            out,
            "static inline uint64_t {lower}_column_offset(const uint32_t *stride, const uint32_t *align, uint32_t count,\n                                              uint32_t column, uint32_t capacity) {{"
        );
        let _ = writeln!(out, "    uint64_t at = 0;");
        let _ = writeln!(out, "    uint32_t i;");
        let _ = writeln!(out, "    for (i = 0; i < count; ++i) {{");
        let _ = writeln!(out, "        uint64_t a = align[i];");
        let _ = writeln!(out, "        at = (at + a - 1u) / a * a;");
        let _ = writeln!(out, "        if (i == column) {{");
        let _ = writeln!(out, "            return at;");
        let _ = writeln!(out, "        }}");
        let _ = writeln!(out, "        at += (uint64_t)capacity * stride[i];");
        let _ = writeln!(out, "    }}");
        let _ = writeln!(out, "    return at;");
        let _ = writeln!(out, "}}");
        for table in abi.tables {
            table_c(&mut out, abi, table);
        }
        let _ = writeln!(out);
        let _ = writeln!(out, "/** Every table's id, in declaration order. */");
        let ids: Vec<String> = abi
            .tables
            .iter()
            .map(|t| format!("{p}{}_TABLE_ID", screaming(t.name)))
            .collect();
        define(
            &mut out,
            &format!("{p}TABLE_COUNT"),
            unsigned(ids.len() as u64),
        );
        define(&mut out, &format!("{p}TABLE_IDS"), ids.join(", "));
    }

    let _ = writeln!(out);
    let _ = writeln!(out, "#ifdef __cplusplus");
    let _ = writeln!(out, "}}");
    let _ = writeln!(out, "#endif");
    let _ = writeln!(out);
    let _ = writeln!(out, "#endif /* {guard} */");
    out
}

fn record_c(out: &mut String, abi: &AbiDesc, record: &RecordDesc) {
    let p = macro_prefix(abi);
    let r = format!("{p}{}", screaming(record.name));
    let name = struct_name(abi, record);
    let _ = writeln!(out);
    comment(out, "", record.doc);
    define(
        out,
        &format!("{r}_OPCODE"),
        format!("0x{:04x}u", record.opcode),
    );
    define(
        out,
        &format!("{r}_VERSION"),
        unsigned(record.version as u64),
    );
    define(out, &format!("{r}_STRIDE"), unsigned(record.stride as u64));
    define(
        out,
        &format!("{r}_FIELD_COUNT"),
        unsigned(record.fields.len() as u64),
    );
    for (i, field) in record.fields.iter().enumerate() {
        let f = format!("{r}_{}", field.to_ascii_uppercase());
        let ty = record.types[i];
        define(
            out,
            &format!("{f}_OFFSET"),
            unsigned(record.offset(i) as u64),
        );
        define(
            out,
            &format!("{f}_SIZE"),
            unsigned(ty.size() as u64 * record.lanes(i) as u64),
        );
        define(out, &format!("{f}_LANES"), unsigned(record.lanes(i) as u64));
        define(
            out,
            &format!("{f}_TYPE"),
            format!("{p}SCALAR_{}", ty.ts_name().to_ascii_uppercase()),
        );
    }
    let _ = writeln!(out, "typedef struct {name} {{");
    let _ = writeln!(out, "    /** {r}_OPCODE. */");
    let _ = writeln!(out, "    uint16_t wire_opcode;");
    let _ = writeln!(out, "    /** {r}_VERSION. */");
    let _ = writeln!(out, "    uint16_t wire_version;");
    let mut at = HEADER_BYTES;
    let mut pads = 0;
    for (i, field) in record.fields.iter().enumerate() {
        let offset = record.offset(i);
        if offset > at {
            let _ = writeln!(out, "    uint8_t pad_{pads}_[{}];", offset - at);
            pads += 1;
        }
        comment(out, "    ", record.docs[i]);
        let ty = record.types[i];
        let lanes = record.lanes(i);
        if lanes == 1 {
            let _ = writeln!(out, "    {} {};", c_type(ty), member_name(field));
        } else {
            let _ = writeln!(out, "    {} {}[{lanes}];", c_type(ty), member_name(field));
        }
        at = offset + ty.size() * lanes;
    }
    if record.stride > at {
        let _ = writeln!(out, "    uint8_t pad_{pads}_[{}];", record.stride - at);
    }
    let _ = writeln!(out, "}} {name};");
    let _ = writeln!(
        out,
        "typedef char {}_check_{}[(sizeof({name}) == {r}_STRIDE) ? 1 : -1];",
        abi.name.to_ascii_lowercase(),
        screaming(record.name).to_ascii_lowercase()
    );
}

fn kind_name(kind: TableKind) -> &'static str {
    match kind {
        TableKind::Row => "ROW",
        TableKind::List => "LIST",
    }
}

fn writer_name(writer: Writer) -> &'static str {
    match writer {
        Writer::Ts => "TS",
        Writer::Core => "CORE",
        Writer::Both => "BOTH",
    }
}

fn heat_name(heat: Heat) -> &'static str {
    match heat {
        Heat::Hot => "HOT",
        Heat::Dirty => "DIRTY",
        Heat::Cold => "COLD",
    }
}

fn table_c(out: &mut String, abi: &AbiDesc, table: &TableDesc) {
    let p = macro_prefix(abi);
    let lower = abi.name.to_ascii_lowercase();
    let t = format!("{p}{}", screaming(table.name));
    let snake = screaming(table.name).to_ascii_lowercase();
    let type_prefix = format!("{}{}", pascal(abi.name), pascal(table.name));
    let count = table.columns.len();
    if count == 0 {
        // `wire_columns!` declares no table without columns (a row table has its two hidden ones); a zero-length C
        // array would not compile, so there is nothing to write.
        return;
    }
    let _ = writeln!(out);
    comment(out, "", table.doc);
    define(out, &format!("{t}_TABLE_ID"), unsigned(table.id as u64));
    define(
        out,
        &format!("{t}_KIND"),
        format!("{p}TABLE_KIND_{}", kind_name(table.kind)),
    );
    define(
        out,
        &format!("{t}_ROWS_TYPE"),
        format!("{p}SCALAR_{}", table.rows.ts_name().to_ascii_uppercase()),
    );
    define(
        out,
        &format!("{t}_ALIGNMENT"),
        unsigned(table.block_align() as u64),
    );
    define(out, &format!("{t}_COLUMN_COUNT"), unsigned(count as u64));
    for (i, group) in table.groups.iter().enumerate() {
        define(
            out,
            &format!("{t}_GROUP_{}", group.to_ascii_uppercase()),
            mask(1u64 << i),
        );
    }
    for (i, column) in table.columns.iter().enumerate() {
        let c = format!("{t}_COL_{}", column.name.to_ascii_uppercase());
        comment(out, "", column.doc);
        let loops = column.loops.join(", ");
        let group = column.group.unwrap_or("none");
        let _ = writeln!(
            out,
            "/*   {}, written by {}, read by: {}; dirty group: {group}. */",
            column.heat.ts_name(),
            column.writer.ts_name(),
            if loops.is_empty() { "-" } else { &loops }
        );
        define(out, &c, unsigned(i as u64));
        define(
            out,
            &format!("{c}_TYPE"),
            format!("{p}SCALAR_{}", column.scalar.ts_name().to_ascii_uppercase()),
        );
        define(out, &format!("{c}_LANES"), unsigned(column.lanes as u64));
        define(out, &format!("{c}_SIZE"), unsigned(column.stride() as u64));
        define(
            out,
            &format!("{c}_ALIGN"),
            unsigned(column.base_align() as u64),
        );
        define(
            out,
            &format!("{c}_WRITER"),
            format!("{p}WRITER_{}", writer_name(column.writer)),
        );
        define(
            out,
            &format!("{c}_HEAT"),
            format!("{p}HEAT_{}", heat_name(column.heat)),
        );
        define(
            out,
            &format!("{c}_CHECK_OFFSET"),
            unsigned(table.column_offset(i, CHECK_CAPACITY)),
        );
        let element = format!("{type_prefix}{}", pascal(column.name));
        if column.lanes == 1 {
            let _ = writeln!(out, "typedef {} {element};", c_type(column.scalar));
        } else {
            let _ = writeln!(
                out,
                "typedef {} {element}[{}];",
                c_type(column.scalar),
                column.lanes
            );
        }
    }
    define(
        out,
        &format!("{t}_CHECK_BYTES"),
        unsigned(table.block_bytes(CHECK_CAPACITY)),
    );
    let strides: Vec<String> = table
        .columns
        .iter()
        .map(|c| format!("{}u", c.stride()))
        .collect();
    let aligns: Vec<String> = table
        .columns
        .iter()
        .map(|c| format!("{}u", c.base_align()))
        .collect();
    let _ = writeln!(
        out,
        "/** Where column `column` of the table starts for `capacity` rows; `column == {t}_COLUMN_COUNT` gives the block's size. */"
    );
    let _ = writeln!(
        out,
        "static inline uint64_t {lower}_{snake}_column_offset(uint32_t column, uint32_t capacity) {{"
    );
    let _ = writeln!(
        out,
        "    static const uint32_t stride[{count}] = {{{}}};",
        strides.join(", ")
    );
    let _ = writeln!(
        out,
        "    static const uint32_t align[{count}] = {{{}}};",
        aligns.join(", ")
    );
    let _ = writeln!(
        out,
        "    return {lower}_column_offset(stride, align, {count}u, column, capacity);"
    );
    let _ = writeln!(out, "}}");
}
