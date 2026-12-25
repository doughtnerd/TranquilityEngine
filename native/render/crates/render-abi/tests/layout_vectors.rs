//! The Rust declarations and the generated TypeScript lay every table out the same way, byte for byte (ADR 0827
//! section 10.1, task B13). `native/render/testdata/layout/layout.vectors.txt` holds, for every table of the family at
//! seven capacities, what the generated `columnOffsets` and `makeViews` give: each column's offset, the block's size,
//! and an FNV-1a hash of the block after a seeded set of writes through the TypeScript views (written by
//! `layout.vectors.ts` beside it, whose header gives the format). Here the same table is laid out by the Rust
//! declarations (`TableDesc::column_offset`), the same scalars are written at the places the rule gives, and the offsets,
//! the size and the hash must be the TypeScript's: a column the two put in different places, or a lane of a different
//! width, changes the hash.

use std::alloc::{alloc_zeroed, dealloc, Layout};

use render_abi::FAMILY;

const TEXT: &str = include_str!("../../../testdata/layout/layout.vectors.txt");

fn fnv(bytes: &[u8]) -> u32 {
    let mut h = 0x811c_9dc5u32;
    for &b in bytes {
        h = (h ^ u32::from(b)).wrapping_mul(0x0100_0193);
    }
    h
}

fn unhex(text: &str) -> Vec<u8> {
    (0..text.len() / 2)
        .map(|i| u8::from_str_radix(&text[i * 2..i * 2 + 2], 16).unwrap())
        .collect()
}

#[test]
fn every_table_is_laid_out_as_the_generated_typescript_lays_it_out() {
    let mut tables = 0;
    let mut layouts = 0;
    let mut writes = 0;
    let mut lines = TEXT.lines().peekable();
    while let Some(line) = lines.next() {
        let mut words = line.split_whitespace();
        assert_eq!(words.next(), Some("table"), "{line}");
        let name = words.next().unwrap();
        let id: u32 = words.next().unwrap().parse().unwrap();
        let columns: usize = words.next().unwrap().parse().unwrap();
        let desc = FAMILY
            .tables
            .iter()
            .find(|t| t.name == name)
            .unwrap_or_else(|| panic!("the TypeScript has a table {name} the family has not"));
        assert_eq!(desc.id, id, "{name}");
        assert_eq!(desc.columns.len(), columns, "{name}");
        tables += 1;

        // each layout case, up to the table's end
        loop {
            let line = lines.next().unwrap();
            if line == "end" {
                break;
            }
            let mut words = line.split_whitespace();
            assert_eq!(words.next(), Some("layout"), "{line}");
            let capacity: u32 = words.next().unwrap().parse().unwrap();
            let bytes: u64 = words.next().unwrap().parse().unwrap();
            let hash = u32::from_str_radix(words.next().unwrap(), 16).unwrap();
            let offsets: Vec<u64> = words.map(|w| w.parse().unwrap()).collect();
            let label = format!("{name} at {capacity}");

            assert_eq!(offsets.len(), columns, "{label}");
            for (i, &offset) in offsets.iter().enumerate() {
                assert_eq!(
                    desc.column_offset(i, capacity),
                    offset,
                    "{label}: column {} ({})",
                    i,
                    desc.columns[i].name
                );
            }
            assert_eq!(
                desc.block_bytes(capacity),
                bytes,
                "{label}: the block's size"
            );

            // the same writes into a block laid out by the Rust rule
            let layout =
                Layout::from_size_align((bytes as usize).max(1), desc.block_align() as usize)
                    .unwrap();
            // SAFETY: a non-zero size.
            let block = unsafe { alloc_zeroed(layout) };
            assert!(!block.is_null());
            // SAFETY: the block is `bytes` long (at least 1) and is not shared.
            let all = unsafe { std::slice::from_raw_parts_mut(block, (bytes as usize).max(1)) };
            while lines.peek().is_some_and(|l| l.starts_with("w ")) {
                let mut words = lines.next().unwrap().split_whitespace();
                words.next();
                let column: usize = words.next().unwrap().parse().unwrap();
                let row: u64 = words.next().unwrap().parse().unwrap();
                let lane: u64 = words.next().unwrap().parse().unwrap();
                let value = unhex(words.next().unwrap());
                let c = &desc.columns[column];
                assert_eq!(
                    value.len() as u32,
                    c.scalar.size(),
                    "{label}: a write's width"
                );
                assert!(row < u64::from(capacity), "{label}");
                assert!(lane < u64::from(c.lanes), "{label}");
                let at = desc.column_offset(column, capacity)
                    + (row * u64::from(c.lanes) + lane) * u64::from(c.scalar.size());
                all[at as usize..at as usize + value.len()].copy_from_slice(&value);
                // it reads back from where it was put
                assert_eq!(&all[at as usize..at as usize + value.len()], &value[..]);
                writes += 1;
            }
            assert_eq!(
                fnv(&all[..bytes as usize]),
                hash,
                "{label}: the block's bytes"
            );
            // SAFETY: allocated above with this layout.
            unsafe { dealloc(block, layout) };
            layouts += 1;
        }
    }
    assert_eq!(
        tables,
        FAMILY.tables.len(),
        "every table of the family is in the vectors"
    );
    assert_eq!(layouts, tables * 7);
    assert!(writes > tables * 5 * 20, "{writes} writes");
}

const RECORDS: &str = include_str!("../../../testdata/layout/records.vectors.txt");

/// `snake_case` as the generated TypeScript spells it.
fn camel(name: &str) -> String {
    let mut out = String::new();
    let mut upper = false;
    for c in name.chars() {
        if c == '_' {
            upper = true;
        } else if upper {
            out.extend(c.to_uppercase());
            upper = false;
        } else {
            out.push(c);
        }
    }
    out
}

#[test]
fn every_record_is_laid_out_as_the_generated_typescript_lays_it_out() {
    let mut lines = RECORDS.lines();
    let mut seen = 0;
    while let Some(line) = lines.next() {
        let mut words = line.split_whitespace();
        assert_eq!(words.next(), Some("record"), "{line}");
        let ts_name = words.next().unwrap();
        let opcode: u16 = words.next().unwrap().parse().unwrap();
        let version: u16 = words.next().unwrap().parse().unwrap();
        let stride: u32 = words.next().unwrap().parse().unwrap();
        let fields: usize = words.next().unwrap().parse().unwrap();
        let record = FAMILY
            .records
            .iter()
            .find(|r| r.opcode == opcode)
            .unwrap_or_else(|| panic!("{ts_name}: no record of opcode {opcode:#x}"));
        assert_eq!(record.version, version, "{ts_name}");
        assert_eq!(record.stride, stride, "{ts_name}: the record's size");
        assert_eq!(record.fields.len(), fields, "{ts_name}");
        for i in 0..fields {
            let mut words = lines.next().unwrap().split_whitespace();
            assert_eq!(words.next(), Some("field"));
            assert_eq!(words.next().unwrap().parse::<usize>().unwrap(), i);
            let name = words.next().unwrap();
            let offset: u32 = words.next().unwrap().parse().unwrap();
            let scalar = words.next().unwrap();
            let lanes: u32 = words.next().unwrap().parse().unwrap();
            let label = format!("{ts_name}.{name}");
            assert_eq!(camel(record.fields[i]), name, "{label}: the field's name");
            assert_eq!(record.offset(i), offset, "{label}");
            assert_eq!(record.lanes(i), lanes, "{label}");
            assert_eq!(
                format!("{:?}", record.types[i]).to_lowercase(),
                scalar,
                "{label}: the scalar"
            );
        }
        // the writes, into the bytes the Rust offsets name
        let hash =
            u32::from_str_radix(lines.next().unwrap().strip_prefix("hash ").unwrap(), 16).unwrap();
        let mut bytes = vec![0u8; stride as usize];
        bytes[0..2].copy_from_slice(&opcode.to_le_bytes());
        bytes[2..4].copy_from_slice(&version.to_le_bytes());
        loop {
            let line = lines.next().unwrap();
            if line == "end" {
                break;
            }
            let mut words = line.split_whitespace();
            assert_eq!(words.next(), Some("w"), "{line}");
            let field: usize = words.next().unwrap().parse().unwrap();
            let lane: u32 = words.next().unwrap().parse().unwrap();
            let value = unhex(words.next().unwrap());
            let at = (record.offset(field) + lane * record.types[field].size()) as usize;
            assert_eq!(value.len() as u32, record.types[field].size());
            bytes[at..at + value.len()].copy_from_slice(&value);
        }
        assert_eq!(fnv(&bytes), hash, "{ts_name}: the record's bytes");
        seen += 1;
    }
    assert_eq!(
        seen,
        FAMILY.records.len(),
        "every record of the family is in the vectors"
    );
}
