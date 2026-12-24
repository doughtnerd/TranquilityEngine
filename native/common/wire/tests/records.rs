//! `wire_record!` with array fields and 64-bit scalars (R34), and the ABI version hash, through the public interface.

use myco_wire::columns::{HIDDEN_DIRTY, HIDDEN_GEN};
use myco_wire::record::{offset_lanes, stride_lanes, HEADER_BYTES};
use myco_wire::{
    wire_record, AbiDesc, Col, ColumnDesc, Const, Heat, RecordDesc, Scalar, TableDesc, TableKind,
    Value, WireError, WireRecord, Writer,
};

wire_record! {
    /// Every kind of field.
    pub struct Mixed: family(0x71, 2), kind(5) {
        /// A count.
        count: u32,
        /// A byte.
        tag: u8,
        /// A matrix.
        matrix: [f32; 16],
        /// A time.
        time: f64,
        /// An origin.
        origin: [f64; 3],
        /// A key.
        key: u64,
        /// A half.
        half: u16,
        /// A signed pair.
        pair: [i16; 2],
        /// A tail longer than the derive of Default reaches.
        tail: [u32; 40],
    }
}

wire_record! {
    /// A record of scalars, as before.
    pub struct Plain: family(0x71, 2), kind(6) {
        /// A byte.
        a: u8,
        /// A word.
        b: u32,
    }
}

wire_record! {
    /// A record with no field.
    pub struct Empty: family(0x71, 2), kind(7) {
    }
}

fn sample() -> Mixed {
    let mut m = Mixed {
        count: 0xDEAD_BEEF,
        tag: 7,
        time: 1234.5678901234,
        origin: [1.0e10, -2.5, f64::MIN_POSITIVE],
        key: 0xFEDC_BA98_7654_3210,
        half: 0xBEEF,
        pair: [-3, 32000],
        ..Mixed::default()
    };
    for (i, x) in m.matrix.iter_mut().enumerate() {
        *x = i as f32 * 0.25 - 1.0;
    }
    for (i, x) in m.tail.iter_mut().enumerate() {
        *x = i as u32 * 0x0101_0101;
    }
    m
}

#[test]
fn an_array_field_takes_lanes_times_size_and_aligns_to_its_element() {
    let d = &Mixed::DESC;
    // header 4; count 4..8; tag 8; matrix aligned to 4: 12..76; time aligned to 8: 80..88; origin 88..112; key 112..120;
    // half 120..122; pair 122..126; tail aligned to 4: 126 -> 128..288; stride rounded up to 8: 288.
    let offsets: Vec<u32> = (0..9).map(|i| d.offset(i)).collect();
    assert_eq!(offsets, [4, 8, 12, 80, 88, 112, 120, 122, 128]);
    assert_eq!(d.stride, 288);
    assert_eq!(Mixed::STRIDE, 288);
    assert_eq!(
        (d.lanes(2), d.lanes(4), d.lanes(8), d.lanes(0)),
        (16, 3, 40, 1)
    );
    assert_eq!(d.types[3], Scalar::F64);
    assert_eq!(d.types[5], Scalar::U64);
}

#[test]
fn the_stride_rounds_to_the_widest_field_and_a_plain_record_is_unchanged() {
    // No 64-bit field: rounded to 4, as before.
    assert_eq!(Plain::STRIDE, 12);
    assert_eq!(
        Plain::DESC.lanes,
        &[] as &[u32],
        "a record without arrays stores no lane counts"
    );
    assert_eq!(Plain::DESC.offset(1), 8);
    assert_eq!(Empty::STRIDE, HEADER_BYTES);
    // One u64 after the header: padded to 8, rounded to 8.
    assert_eq!(stride_lanes(&[Scalar::U64], &[]), 16);
    assert_eq!(offset_lanes(&[Scalar::U64], &[], 0), 8);
    // An f64 array of three after a u8: 4 + 1 -> 8, 24 bytes: 32.
    assert_eq!(stride_lanes(&[Scalar::U8, Scalar::F64], &[1, 3]), 32);
    assert_eq!(offset_lanes(&[Scalar::U8, Scalar::F64], &[1, 3], 1), 8);
}

#[test]
fn a_record_with_arrays_u64_and_f64_round_trips() {
    let record = sample();
    let bytes = record.encode();
    assert_eq!(bytes.len(), 288);
    assert_eq!(&bytes[0..2], &Mixed::OPCODE.to_le_bytes());
    assert_eq!(Mixed::OPCODE, 0x7105);
    assert_eq!(u16::from_le_bytes([bytes[2], bytes[3]]), 2);
    assert_eq!(Mixed::decode(&bytes), Ok(record));
    // The 64-bit fields are little-endian at their offsets.
    assert_eq!(&bytes[112..120], &0xFEDC_BA98_7654_3210u64.to_le_bytes());
    assert_eq!(&bytes[80..88], &1234.5678901234f64.to_le_bytes());
    // A short buffer, a wrong opcode and a wrong version are refused.
    assert_eq!(
        Mixed::decode(&bytes[..287]),
        Err(WireError::Short {
            needed: 288,
            got: 287
        })
    );
    let mut wrong = bytes.clone();
    wrong[0] ^= 1;
    assert!(matches!(
        Mixed::decode(&wrong),
        Err(WireError::Opcode { .. })
    ));
    wrong = bytes.clone();
    wrong[2] = 9;
    assert!(matches!(
        Mixed::decode(&wrong),
        Err(WireError::Version {
            expected: 2,
            got: 9
        })
    ));
}

#[test]
fn a_hand_written_default_is_all_zero_and_encode_into_zeroes_the_padding() {
    let zero = Mixed::default();
    assert_eq!(zero.tail, [0; 40]);
    assert_eq!(zero.matrix, [0.0; 16]);
    let mut out = vec![0xAAu8; 300];
    sample().encode_into(&mut out).unwrap();
    assert!(
        out[8 + 1..12].iter().all(|&b| b == 0),
        "padding between fields is zero"
    );
    assert!(out[126..128].iter().all(|&b| b == 0));
    assert_eq!(
        Mixed::decode(&out),
        Ok(sample()),
        "bytes past the stride are not read"
    );
}

#[test]
fn vector_values_have_one_entry_a_lane() {
    let values = sample().values();
    assert_eq!(values.len(), 1 + 1 + 16 + 1 + 3 + 1 + 1 + 2 + 40);
    assert_eq!(values[0], ("count", Value::Int(0xDEAD_BEEF)));
    assert_eq!(values[2], ("matrix", Value::Float(-1.0)));
    assert_eq!(values[3], ("matrix", Value::Float(-0.75)));
}

// ---------------------------------------------------------------------------------------------------------------------
// ABI_VERSION

const A: ColumnDesc = ColumnDesc {
    name: "a",
    doc: "first",
    scalar: Scalar::U32,
    lanes: 1,
    align: 16,
    writer: Writer::Ts,
    heat: Heat::Cold,
    loops: &[],
    group: None,
};

const B: ColumnDesc = ColumnDesc {
    name: "b",
    doc: "second",
    scalar: Scalar::F32,
    lanes: 4,
    align: 16,
    writer: Writer::Core,
    heat: Heat::Dirty,
    loops: &["upload"],
    group: Some("MESH"),
};

fn table(columns: Vec<ColumnDesc>) -> TableDesc {
    let mut all = vec![HIDDEN_DIRTY, HIDDEN_GEN];
    all.extend(columns);
    TableDesc {
        name: "T",
        doc: "A table.",
        family: 1,
        version: 1,
        id: 1,
        kind: TableKind::Row,
        rows: Scalar::U32,
        align: 16,
        columns: Box::leak(all.into_boxed_slice()),
        groups: &["MESH"],
    }
}

fn hash_of(table: TableDesc) -> u32 {
    abi_of(table, &[]).version_hash()
}

fn abi_of(table: TableDesc, records: &'static [RecordDesc]) -> AbiDesc {
    AbiDesc {
        name: "test",
        id: 1,
        version: 1,
        doc: "",
        records,
        tables: Box::leak(vec![table].into_boxed_slice()),
        consts: &[Const {
            name: "K",
            value: 1,
            doc: "",
        }],
        flags: &[],
    }
}

#[test]
fn the_version_changes_with_the_layout_and_not_with_a_doc_comment() {
    let base = hash_of(table(vec![A, B]));
    assert_eq!(
        base,
        hash_of(table(vec![A, B])),
        "the same descriptors, the same hash"
    );

    // Not the documentation, and not the loops a column lists (documentation too).
    let mut documented = A;
    documented.doc = "a different sentence";
    let mut renamed_doc = table(vec![documented, B]);
    renamed_doc.doc = "Another table doc.";
    assert_eq!(hash_of(renamed_doc), base);
    let mut other_loops = B;
    other_loops.loops = &["upload", "another"];
    assert_eq!(hash_of(table(vec![A, other_loops])), base);

    // The type, the lanes, the alignment, the order, the writer, the heat, the group and a name do.
    let mut wider = A;
    wider.scalar = Scalar::I32;
    assert_ne!(hash_of(table(vec![wider, B])), base, "a column's type");
    let mut lanes = B;
    lanes.lanes = 8;
    assert_ne!(hash_of(table(vec![A, lanes])), base, "its lanes");
    let mut aligned = A;
    aligned.align = 64;
    assert_ne!(hash_of(table(vec![aligned, B])), base, "its alignment");
    assert_ne!(hash_of(table(vec![B, A])), base, "the order of the columns");
    let mut writer = A;
    writer.writer = Writer::Core;
    assert_ne!(hash_of(table(vec![writer, B])), base, "its writer");
    let mut heat = A;
    heat.heat = Heat::Hot;
    assert_ne!(hash_of(table(vec![heat, B])), base, "its heat");
    let mut group = B;
    group.group = None;
    assert_ne!(hash_of(table(vec![A, group])), base, "its group");
    let mut name = A;
    name.name = "aa";
    assert_ne!(hash_of(table(vec![name, B])), base, "its name");
    assert_ne!(hash_of(table(vec![A])), base, "a missing column");
    // A row table and a list of the same columns are different layouts to their writers (R39).
    let mut list = table(vec![A, B]);
    list.kind = TableKind::List;
    assert_ne!(hash_of(list), base, "the table's kind");
}

#[test]
fn the_version_covers_records_constants_and_the_family() {
    let plain: &'static [RecordDesc] = Box::leak(vec![Plain::DESC].into_boxed_slice());
    let t = table(vec![A]);
    let base = abi_of(t, plain).version_hash();
    assert_ne!(base, abi_of(t, &[]).version_hash(), "a record");
    let mut doc = Plain::DESC;
    doc.doc = "another doc";
    doc.docs = &["x", "y"];
    let documented: &'static [RecordDesc] = Box::leak(vec![doc].into_boxed_slice());
    assert_eq!(
        abi_of(t, documented).version_hash(),
        base,
        "a record's docs"
    );
    let mut wide = Plain::DESC;
    wide.types = &[Scalar::U8, Scalar::U64];
    wide.stride = 16;
    let changed: &'static [RecordDesc] = Box::leak(vec![wide].into_boxed_slice());
    assert_ne!(
        abi_of(t, changed).version_hash(),
        base,
        "a record's field type"
    );
    let mut value = abi_of(t, plain);
    value.consts = &[Const {
        name: "K",
        value: 2,
        doc: "",
    }];
    assert_ne!(value.version_hash(), base, "a constant's value");
    let mut family = abi_of(t, plain);
    family.version = 2;
    assert_ne!(family.version_hash(), base, "the family's version");
}

#[test]
fn a_column_index_remembers_its_type() {
    // Col is `Copy` and an index; `index()` is what `table_column_ptr` takes.
    let c: Col<[f32; 4]> = Col::new(5);
    let d = c;
    assert_eq!((c.index(), d.index()), (5, 5));
}
