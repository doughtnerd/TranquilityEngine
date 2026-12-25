//! The shader pack through its writer and loader: a round trip, determinism, lookups, and each refusal.

use render_shader::{
    fnv1a64, slot_table_hash, text_hash, write_pack, Define, Pack, PackError, PackWriteError,
    Stamp, PACK_VERSION,
};

const STAMP: Stamp = Stamp {
    abi_version: 0xb789_e2e7,
    slot_table_hash: 0x0123_4567_89ab_cdef,
};

const MODULES: [(&str, &str); 4] = [
    (
        "main",
        "#include <lib/light>\n#ifdef SHADOW\nfn shadow() {}\n#endif\n@fragment fn fs() {}\n",
    ),
    ("lib/light", "#include <lib/common>\nfn light() {}\n"),
    ("lib/common", "struct Common { x: f32 }\r\n"),
    ("empty", ""),
];

fn pack_bytes() -> Vec<u8> {
    write_pack(&MODULES, STAMP).unwrap()
}

/// `bytes` with the header's body hash written again, as a writer with a fault would leave it: the loader's later
/// checks then see the fault rather than a body-hash mismatch.
fn rehash(mut bytes: Vec<u8>) -> Vec<u8> {
    let body = fnv1a64(&bytes[40..]);
    bytes[32..40].copy_from_slice(&body.to_le_bytes());
    bytes
}

fn put_u32(bytes: &mut [u8], at: usize, value: u32) {
    bytes[at..at + 4].copy_from_slice(&value.to_le_bytes());
}

#[test]
fn a_pack_loads_back_equal() {
    let bytes = pack_bytes();
    let pack = Pack::parse(&bytes, STAMP).unwrap();
    assert_eq!(pack.len(), 4);
    // Name order, texts normalised.
    let names: Vec<&str> = pack.modules().map(|m| m.name).collect();
    assert_eq!(names, ["empty", "lib/common", "lib/light", "main"]);
    for (name, text) in MODULES {
        let module = pack.module(name).unwrap();
        assert_eq!(module.text, text.replace("\r\n", "\n"));
        assert_eq!(module.hash, text_hash(text));
    }
    assert!(pack.module("lib").is_none());
    assert!(pack.module("zzz").is_none());
    assert!(pack.module("").is_none());
}

#[test]
fn a_module_is_composed_from_the_pack_by_name_and_defines() {
    let bytes = pack_bytes();
    let pack = Pack::parse(&bytes, STAMP).unwrap();
    let plain = pack.compose("main", &[]).unwrap();
    assert_eq!(
        plain.text(),
        "struct Common { x: f32 }\nfn light() {}\n@fragment fn fs() {}\n"
    );
    let shadow = pack.compose("main", &[Define::on("SHADOW")]).unwrap();
    assert_eq!(
        shadow.text(),
        "struct Common { x: f32 }\nfn light() {}\nfn shadow() {}\n@fragment fn fs() {}\n"
    );
    assert_ne!(plain.hash(), shadow.hash());
    let missing = pack.compose("nowhere", &[]).unwrap_err();
    assert_eq!(missing.to_string(), "nowhere: no module named `nowhere`");
}

#[test]
fn the_writer_is_deterministic_whatever_the_order_and_line_endings() {
    let a = pack_bytes();
    let b = pack_bytes();
    assert_eq!(a, b);
    let mut reversed = MODULES;
    reversed.reverse();
    let crlf: Vec<(String, String)> = reversed
        .iter()
        .map(|(n, t)| (n.to_string(), t.replace("\r\n", "\n").replace('\n', "\r\n")))
        .collect();
    let crlf: Vec<(&str, &str)> = crlf.iter().map(|(n, t)| (n.as_str(), t.as_str())).collect();
    assert_eq!(write_pack(&crlf, STAMP).unwrap(), a);
}

#[test]
fn the_writer_refuses_bad_and_duplicate_names() {
    assert_eq!(
        write_pack(&[("a", ""), ("a", "x")], STAMP),
        Err(PackWriteError::DuplicateName("a".into()))
    );
    for bad in ["", "/a", "a/", "a//b", "../a", "a/./b", "a b", "a\\b"] {
        assert_eq!(
            write_pack(&[(bad, "")], STAMP),
            Err(PackWriteError::BadName(bad.into())),
            "{bad:?}"
        );
    }
}

#[test]
fn the_header_is_the_documented_layout() {
    let bytes = pack_bytes();
    assert_eq!(&bytes[0..8], b"MYCOSHPK");
    assert_eq!(
        u32::from_le_bytes(bytes[8..12].try_into().unwrap()),
        PACK_VERSION
    );
    assert_eq!(
        u32::from_le_bytes(bytes[12..16].try_into().unwrap()),
        STAMP.abi_version
    );
    assert_eq!(
        u64::from_le_bytes(bytes[16..24].try_into().unwrap()),
        STAMP.slot_table_hash
    );
    assert_eq!(u32::from_le_bytes(bytes[24..28].try_into().unwrap()), 4);
    assert_eq!(
        u32::from_le_bytes(bytes[28..32].try_into().unwrap()) as usize,
        bytes.len()
    );
    assert_eq!(
        u64::from_le_bytes(bytes[32..40].try_into().unwrap()),
        fnv1a64(&bytes[40..])
    );
    // The first row is "empty": its name starts right after the four rows.
    assert_eq!(
        u32::from_le_bytes(bytes[40..44].try_into().unwrap()),
        40 + 4 * 24
    );
    assert_eq!(u32::from_le_bytes(bytes[44..48].try_into().unwrap()), 5);
}

// ---------------------------------------------------------------------------------------------------------------------
// Refusals

#[test]
fn a_truncated_pack_is_refused() {
    let bytes = pack_bytes();
    for len in [0, 7, 8, 39] {
        let found = Pack::parse(&bytes[..len], STAMP).unwrap_err();
        assert_eq!(
            found,
            PackError::Truncated {
                needed: 40,
                found: len
            },
            "{len}"
        );
    }
    let short = &bytes[..bytes.len() - 1];
    assert_eq!(
        Pack::parse(short, STAMP).unwrap_err(),
        PackError::Truncated {
            needed: bytes.len(),
            found: bytes.len() - 1
        }
    );
    let mut long = bytes.clone();
    long.push(0);
    assert_eq!(
        Pack::parse(&long, STAMP).unwrap_err(),
        PackError::TrailingBytes {
            stated: bytes.len(),
            found: bytes.len() + 1
        }
    );
}

#[test]
fn another_file_is_not_a_pack() {
    assert_eq!(
        Pack::parse(
            b"struct A { x: f32 }\nfn main() {}\n_________________",
            STAMP
        )
        .unwrap_err(),
        PackError::BadMagic
    );
    assert_eq!(Pack::parse(b"fn", STAMP).unwrap_err(), PackError::BadMagic);
}

#[test]
fn a_pack_of_another_version_or_stamp_is_refused() {
    let mut bytes = pack_bytes();
    put_u32(&mut bytes, 8, 2);
    assert_eq!(
        Pack::parse(&bytes, STAMP).unwrap_err(),
        PackError::Version {
            found: 2,
            expected: PACK_VERSION
        }
    );

    let bytes = pack_bytes();
    let other_abi = Stamp {
        abi_version: 1,
        ..STAMP
    };
    assert_eq!(
        Pack::parse(&bytes, other_abi).unwrap_err(),
        PackError::AbiVersion {
            found: STAMP.abi_version,
            expected: 1
        }
    );
    let other_slots = Stamp {
        slot_table_hash: slot_table_hash(),
        ..STAMP
    };
    assert_eq!(
        Pack::parse(&bytes, other_slots).unwrap_err(),
        PackError::SlotTable {
            found: STAMP.slot_table_hash,
            expected: slot_table_hash()
        }
    );
}

#[test]
fn an_offset_out_of_bounds_is_refused() {
    let len = pack_bytes().len() as u32;
    // Row 1's text runs one byte past the end.
    let mut bytes = pack_bytes();
    let row = 40 + 24;
    let text_at = u32::from_le_bytes(bytes[row + 8..row + 12].try_into().unwrap());
    put_u32(&mut bytes, row + 12, len - text_at + 1);
    assert_eq!(
        Pack::parse(&rehash(bytes), STAMP).unwrap_err(),
        PackError::OffsetOutOfBounds { module: 1 }
    );
    // Row 2's name starts inside the module table.
    let mut bytes = pack_bytes();
    put_u32(&mut bytes, 40 + 2 * 24, 40);
    assert_eq!(
        Pack::parse(&rehash(bytes), STAMP).unwrap_err(),
        PackError::OffsetOutOfBounds { module: 2 }
    );
    // An offset plus a length that wraps.
    let mut bytes = pack_bytes();
    put_u32(&mut bytes, 40, u32::MAX);
    put_u32(&mut bytes, 44, u32::MAX);
    assert_eq!(
        Pack::parse(&rehash(bytes), STAMP).unwrap_err(),
        PackError::OffsetOutOfBounds { module: 0 }
    );
    // A count whose table runs past the end.
    let mut bytes = pack_bytes();
    put_u32(&mut bytes, 24, 1000);
    assert_eq!(
        Pack::parse(&rehash(bytes), STAMP).unwrap_err(),
        PackError::TableOutOfBounds
    );
    let mut bytes = pack_bytes();
    put_u32(&mut bytes, 24, u32::MAX);
    assert_eq!(
        Pack::parse(&rehash(bytes), STAMP).unwrap_err(),
        PackError::TableOutOfBounds
    );
}

#[test]
fn a_hash_mismatch_is_refused() {
    // A changed text byte: the body no longer hashes to the header's value.
    let mut bytes = pack_bytes();
    let last = bytes.len() - 2;
    bytes[last] ^= 1;
    assert_eq!(Pack::parse(&bytes, STAMP).unwrap_err(), PackError::BodyHash);
    // With the body hash written again, the text's own hash still tells. The last module is "main".
    assert_eq!(
        Pack::parse(&rehash(bytes), STAMP).unwrap_err(),
        PackError::TextHash { module: 3 }
    );
    // A changed row hash.
    let mut bytes = pack_bytes();
    bytes[40 + 24 + 16] ^= 0x80;
    assert_eq!(
        Pack::parse(&rehash(bytes), STAMP).unwrap_err(),
        PackError::TextHash { module: 1 }
    );
}

#[test]
fn names_out_of_order_or_invalid_or_not_utf8_are_refused() {
    // Swap rows 1 and 2.
    let mut bytes = pack_bytes();
    let (r1, r2) = (40 + 24, 40 + 48);
    let row1: Vec<u8> = bytes[r1..r1 + 24].to_vec();
    let row2: Vec<u8> = bytes[r2..r2 + 24].to_vec();
    bytes[r1..r1 + 24].copy_from_slice(&row2);
    bytes[r2..r2 + 24].copy_from_slice(&row1);
    assert_eq!(
        Pack::parse(&rehash(bytes), STAMP).unwrap_err(),
        PackError::NotSorted { module: 2 }
    );
    // A name byte made a space, and one made a byte that is not UTF-8.
    let name_at = |bytes: &[u8], row: usize| {
        u32::from_le_bytes(bytes[40 + row * 24..44 + row * 24].try_into().unwrap()) as usize
    };
    let mut bytes = pack_bytes();
    let at = name_at(&bytes, 0);
    bytes[at] = b' ';
    assert_eq!(
        Pack::parse(&rehash(bytes), STAMP).unwrap_err(),
        PackError::BadName { module: 0 }
    );
    let mut bytes = pack_bytes();
    let at = name_at(&bytes, 0);
    bytes[at] = 0xff;
    assert_eq!(
        Pack::parse(&rehash(bytes), STAMP).unwrap_err(),
        PackError::NotUtf8 { module: 0 }
    );
}

#[test]
fn an_empty_pack_is_a_pack() {
    let bytes = write_pack(&[], STAMP).unwrap();
    assert_eq!(bytes.len(), 40);
    let pack = Pack::parse(&bytes, STAMP).unwrap();
    assert!(pack.is_empty());
    assert!(pack.module("main").is_none());
}
