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
