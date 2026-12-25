//! The C header generator (`myco_wire::gen::c`, task C14): deterministic ASCII output with include and `extern "C"`
//! guards, every constant equal to the descriptors, and a header a C compiler builds (C99 and C++17 alone, C11 with
//! `_Static_assert`s of every offset and size; skipped with a message when no compiler is found). Run with
//! `cargo test --features gen`.
#![cfg(feature = "gen")]

#[path = "support/c_check.rs"]
mod c_check;

use myco_wire::gen::c::{header, output, RENDER_H};
use myco_wire::{wire_columns, wire_flags, wire_record, AbiDesc, Const, WireRecord};

wire_columns! {
    /// A table for the generator: 4 × 4 matrices, and a doc with a */ in it.
    pub table Things: family(0x72, 1), id(4), rows(u32), align(16) {
        /// Flags.
        hot   flags: u16 @ Ts, loop(cull), group(FLAGS);
        /// A key.
        cold  key: u64 @ Core;
        /// A matrix.
        dirty world_matrix: [f32; 16] @ Ts, loop(upload), group(TRANSFORM), align(64);
    }
    dirty_groups { TRANSFORM, FLAGS }
}

wire_columns! {
    /// A list for the generator.
    pub list Spans: family(0x72, 1), id(5), rows(u32), align(16) {
        /// The first entry.
        hot   first_entry: u32 @ Core, loop(upload);
        /// A level the host writes.
        cold  level: u8 @ Ts;
    }
}

wire_record! {
    /// A record for the generator: padding before an f64, an array, a C keyword, padding at the end.
    pub struct Packet: family(0x72, 1), kind(2) {
        /// A byte.
        class: u8,
        /// A time.
        time: f64,
        /// A tail.
        tail_values: [u16; 3],
    }
}

wire_record! {
    /// A record with no padding.
    pub struct Small: family(0x72, 1), kind(3) {
        /// A word.
        word: u32,
    }
}

wire_flags! {
    /// Some bits.
    pub mod thing_flags: u16 {
        /// First.
        FIRST = 0;
        /// Last.
        LAST = 15;
    }
}

wire_flags! {
    /// Bits of a 64-bit key.
    pub mod key_bits: u64 {
        /// Low.
        LOW = 1;
        /// High: past 32 bits.
        HIGH = 40;
    }
}

const ABI: AbiDesc = AbiDesc {
    name: "test",
    id: 0x72,
    version: 1,
    doc: "A test boundary.",
    records: &[Packet::DESC, Small::DESC],
    tables: &[Things::DESC, Spans::DESC],
    consts: &[
        Const {
            name: "STATUS_OK",
            value: 0,
            doc: "Done.",
        },
        Const {
            name: "BIG",
            value: u32::MAX,
            doc: "The largest.",
        },
    ],
    flags: &[thing_flags::DESC, key_bits::DESC],
};

#[test]
fn the_header_is_deterministic_ascii_lf_and_free_of_paths() {
    let first = header(&ABI);
    assert_eq!(first, header(&ABI));
    assert!(!first.contains('\r'));
    assert!(first.ends_with("#endif /* MYCO_TEST_H */\n"));
    assert!(first.is_ascii(), "the header is ASCII");
    assert!(
        !first.contains("C:\\") && !first.contains("/Users/"),
        "no absolute path"
    );
    // The non-ASCII sign is spelt out, and a doc's `*/` cannot end its comment.
    assert!(first.contains("4 x 4 matrices"));
    assert!(first.contains("a * / in it"));
    assert_eq!(output(&ABI).path, std::path::Path::new(RENDER_H));
}

#[test]
fn the_header_has_its_guards_and_only_stdint() {
    let h = header(&ABI);
    let code: Vec<&str> = h
        .lines()
        .filter(|l| l.starts_with('#') || l.starts_with("extern") || l.starts_with('}'))
        .collect();
    assert_eq!(
        &code[..3],
        &[
            "#ifndef MYCO_TEST_H",
            "#define MYCO_TEST_H",
            "#include <stdint.h>"
        ]
    );
    assert_eq!(code.iter().filter(|l| l.starts_with("#include")).count(), 1);
    let tail: Vec<&str> = code.iter().rev().take(4).rev().copied().collect();
    assert_eq!(
        tail,
        [
            "#ifdef __cplusplus",
            "}",
            "#endif",
            "#endif /* MYCO_TEST_H */"
        ]
    );
    let opening = h.find("extern \"C\" {").unwrap();
    assert!(opening < h.find("#define TEST_FAMILY_ID").unwrap());
}

#[test]
fn every_constant_equals_the_descriptors() {
    let h = header(&ABI);
    let compared = c_check::agrees(&ABI, &h);
    assert!(compared > 60, "only {compared} constants compared");
    // Spot checks by hand: Packet is header 4, class at 4, pad to 8, time at 8, tail at 16 (3 x u16), stride 24.
    assert!(h.contains("#define TEST_PACKET_TIME_OFFSET 8u\n"));
    assert!(h.contains("#define TEST_PACKET_TAIL_VALUES_OFFSET 16u\n"));
    assert!(h.contains("#define TEST_PACKET_STRIDE 24u\n"));
    assert!(h.contains("    uint8_t class_;\n    uint8_t pad_0_[3];\n"));
    assert!(h.contains("    uint16_t tail_values[3];\n    uint8_t pad_1_[2];\n} TestPacket;"));
    assert!(h.contains("#define TEST_KEY_BITS_HIGH UINT64_C(0x10000000000)\n"));
    assert!(h.contains("#define TEST_BIG 4294967295u\n"));
    assert!(h.contains("#define TEST_THINGS_COL_WORLD_MATRIX 4u\n"));
    assert!(h.contains("typedef float TestThingsWorldMatrix[16];\n"));
    assert!(h.contains("#define TEST_SPANS_KIND TEST_TABLE_KIND_LIST\n"));
}

#[test]
fn declaration_order_is_kept() {
    let h = header(&ABI);
    let at = |s: &str| h.find(s).unwrap_or_else(|| panic!("{s}"));
    assert!(at("TEST_STATUS_OK ") < at("TEST_BIG "));
    assert!(at("TEST_BIG ") < at("TEST_THING_FLAGS_FIRST "));
    assert!(at("TEST_THING_FLAGS_LAST ") < at("TEST_KEY_BITS_LOW "));
    assert!(at("TEST_KEY_BITS_HIGH ") < at("TEST_PACKET_OPCODE "));
    assert!(at("} TestPacket;") < at("TEST_SMALL_OPCODE "));
    assert!(at("TEST_SMALL_OPCODE ") < at("TEST_THINGS_TABLE_ID "));
    assert!(at("TEST_THINGS_COL_DIRTY ") < at("TEST_THINGS_COL_GEN "));
    assert!(at("TEST_THINGS_COL_KEY ") < at("TEST_THINGS_COL_WORLD_MATRIX "));
    assert!(at("TEST_THINGS_TABLE_ID ") < at("TEST_SPANS_TABLE_ID "));
}

#[test]
fn a_c_compiler_builds_the_header_and_its_static_asserts() {
    match c_check::compile(&ABI, &header(&ABI), "test.h", "wire") {
        Some(cc) => eprintln!("gen_c: compiled with {cc}"),
        None => eprintln!("gen_c: no C compiler found; compile check skipped"),
    }
}
