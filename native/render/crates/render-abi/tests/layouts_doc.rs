//! `layouts.md` (`docs/design/0827-render-core/layouts.md`; task C19) is written from the layout, and stays so: every
//! table's, record's and flag set's section, the constants and the exports hold exactly the rows the declarations give
//! (`FAMILY`, `EXPORTS`), in order. A layout revision that moves, adds or renames anything fails here until the file
//! says so, which is the rule `api-and-models.md` §4.5 gives ("written into `layouts.md` in the commit that makes
//! it"). On a difference the message carries the section as it should read, to paste.
//!
//! The prose between the sections is free; only the lines of the generated sections are compared, line by line (a
//! Windows checkout holds the file with CRLF).
//!
//! The file is read from `docs/design/0827-render-core/layouts.md`, or, before the coordinator moves it there, from
//! `native/render/layouts.md`, where task C19 wrote it.

use std::path::{Path, PathBuf};

use myco_wire::{Heat, RecordDesc, Scalar, TableDesc, TableKind, Writer};
use render_abi::exports::EXPORTS;
use render_abi::{ABI_VERSION, CONSTS, FAMILY};

fn doc_path() -> PathBuf {
    let crate_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    let docs = crate_dir.join("../../../../docs/design/0827-render-core/layouts.md");
    if docs.exists() {
        return docs;
    }
    let beside = crate_dir.join("../../layouts.md");
    assert!(
        beside.exists(),
        "layouts.md is neither in docs/design/0827-render-core/ nor in native/render/"
    );
    beside
}

fn scalar(s: Scalar) -> &'static str {
    match s {
        Scalar::U8 => "u8",
        Scalar::I8 => "i8",
        Scalar::U16 => "u16",
        Scalar::I16 => "i16",
        Scalar::U32 => "u32",
        Scalar::I32 => "i32",
        Scalar::F32 => "f32",
        Scalar::U64 => "u64",
        Scalar::F64 => "f64",
    }
}

fn ty(s: Scalar, lanes: u32) -> String {
    if lanes == 1 {
        scalar(s).to_string()
    } else {
        format!("{}×{lanes}", scalar(s))
    }
}

/// The revision a declaration's doc names in its first words ("Revision 7. …"), else its parent's; empty for the
/// proof's revisions 1 to 5, which `proof-layouts.md` records.
fn rev(doc: &str, parent: &'static str) -> &'static str {
    let words = doc.trim_start();
    ["10", "11", "12", "13", "14", "15", "6", "7", "8", "9"]
        .into_iter()
        .find(|r| {
            words
                .strip_prefix("Revision ")
                .is_some_and(|rest| rest.starts_with(r))
        })
        .unwrap_or(parent)
}

/// A section of the file: its heading line and the lines it must hold (a summary line, then a table's rows).
struct Section {
    heading: String,
    summary: Option<String>,
    header: &'static str,
    rows: Vec<String>,
}

const TABLE_HEADER: &str = "| # | Column | Type | Writer | Heat | Group | At 1,000 rows | Rev |";
const RECORD_HEADER: &str = "| Field | Type | Offset | Rev |";
const FLAGS_HEADER: &str = "| Bit | Name | Value | Rev |";
const CONSTS_HEADER: &str = "| Name | Value | Rev |";
const EXPORTS_HEADER: &str = "| Export | Class |";

fn table_section(t: &TableDesc) -> Section {
    let table_rev = rev(t.doc, "");
    let rows = t
        .columns
        .iter()
        .enumerate()
        .map(|(i, c)| {
            let writer = match c.writer {
                Writer::Ts => "Ts",
                Writer::Core => "Core",
                Writer::Both => "Both",
            };
            let heat = match c.heat {
                Heat::Hot => "hot",
                Heat::Dirty => "dirty",
                Heat::Cold => "cold",
            };
            format!(
                "| {i} | `{}` | {} | {writer} | {heat} | {} | {} | {} |",
                c.name,
                ty(c.scalar, c.lanes),
                c.group.unwrap_or(""),
                t.column_offset(i, 1000),
                rev(c.doc, table_rev)
            )
        })
        .collect();
    let kind = match t.kind {
        TableKind::Row => "A row table",
        TableKind::List => "A list",
    };
    let groups = if t.groups.is_empty() {
        "no dirty group".to_string()
    } else {
        format!("dirty groups {}", t.groups.join(", "))
    };
    let row_bytes: u32 = t.columns.iter().map(|c| c.stride()).sum();
    Section {
        heading: format!("### Table {}: `{}`", t.id, t.name),
        summary: Some(format!(
            "{kind}, {} columns, {groups}; {row_bytes} bytes a row, {} bytes at 1,000 rows.",
            t.columns.len(),
            t.block_bytes(1000)
        )),
        header: TABLE_HEADER,
        rows,
    }
}

fn record_section(r: &RecordDesc) -> Section {
    let record_rev = rev(r.doc, "");
    let rows = (0..r.fields.len())
        .map(|i| {
            format!(
                "| `{}` | {} | {} | {} |",
                r.fields[i],
                ty(r.types[i], r.lanes(i)),
                r.offset(i),
                rev(r.docs[i], record_rev)
            )
        })
        .collect();
    Section {
        heading: format!("### Record {}: `{}`", r.opcode & 0xff, r.name),
        summary: Some(format!(
            "Opcode `0x{:04x}`, {} bytes (the 4-byte header included).",
            r.opcode, r.stride
        )),
        header: RECORD_HEADER,
        rows,
    }
}

fn sections() -> Vec<Section> {
    let mut out: Vec<Section> = FAMILY.tables.iter().map(table_section).collect();
    out.extend(FAMILY.records.iter().map(record_section));
    for f in FAMILY.flags {
        let set_rev = rev(f.doc, "");
        out.push(Section {
            heading: format!("### `{}`", f.name),
            summary: None,
            header: FLAGS_HEADER,
            rows: f
                .bits
                .iter()
                .map(|b| {
                    format!(
                        "| {} | `{}` | `0x{:x}` | {} |",
                        b.bit,
                        b.name,
                        1u64 << b.bit,
                        rev(b.doc, set_rev)
                    )
                })
                .collect(),
        });
    }
    out.push(Section {
        heading: "## 5. Constants".to_string(),
        summary: None,
        header: CONSTS_HEADER,
        rows: CONSTS
            .iter()
            .map(|c| format!("| `{}` | {} | {} |", c.name, c.value, rev(c.doc, "")))
            .collect(),
    });
    out.push(Section {
        heading: "## 6. Exports".to_string(),
        summary: None,
        header: EXPORTS_HEADER,
        rows: EXPORTS
            .iter()
            .map(|e| format!("| `{}` | {} |", e.name, e.class.name()))
            .collect(),
    });
    out
}

fn expected_text(s: &Section) -> String {
    let mut text = format!("{}\n\n", s.heading);
    if let Some(summary) = &s.summary {
        text += &format!("{summary}\n\n");
    }
    let separator = "|---".repeat(s.header.matches('|').count() - 1) + "|";
    text += &format!("{}\n{separator}\n", s.header);
    for row in &s.rows {
        text += &format!("{row}\n");
    }
    text
}

#[test]
fn layouts_md_holds_every_section_the_layout_gives() {
    let path = doc_path();
    let file = std::fs::read_to_string(&path)
        .unwrap()
        .replace("\r\n", "\n");
    let lines: Vec<&str> = file.lines().collect();
    let mut problems = Vec::new();
    for s in sections() {
        let Some(start) = lines.iter().position(|l| *l == s.heading) else {
            problems.push(format!(
                "no heading `{}`; it should read:\n\n{}",
                s.heading,
                expected_text(&s)
            ));
            continue;
        };
        let end = lines[start + 1..]
            .iter()
            .position(|l| l.starts_with('#'))
            .map_or(lines.len(), |k| start + 1 + k);
        let body = &lines[start + 1..end];
        let table: Vec<&str> = body
            .iter()
            .copied()
            .filter(|l| l.starts_with('|'))
            .collect();
        let summary_ok = s
            .summary
            .as_ref()
            .is_none_or(|summary| body.iter().any(|l| l == summary));
        let rows_ok = table.len() >= 2
            && table[0] == s.header
            && table[2..]
                .iter()
                .copied()
                .eq(s.rows.iter().map(String::as_str));
        if !(summary_ok && rows_ok) {
            problems.push(format!(
                "`{}` differs; it should read:\n\n{}",
                s.heading,
                expected_text(&s)
            ));
        }
    }
    // the version the file names is the declarations'
    let version = format!("`ABI_VERSION` `0x{ABI_VERSION:08x}`");
    if !file.contains(&version) {
        problems.push(format!("the file does not name {version}"));
    }
    assert!(
        problems.is_empty(),
        "{} is stale ({} sections):\n\n{}",
        path.display(),
        problems.len(),
        problems.join("\n")
    );
}
