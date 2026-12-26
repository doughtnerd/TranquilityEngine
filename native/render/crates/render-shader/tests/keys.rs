//! Variant keys (section 3.4): the feature table's bits, a key made from names in any order, the packed bytes and the
//! hash of a pipeline key (a value fixed here, so a change of layout or hash fails), and the defines in bit order.

use render_shader::key::{
    FeatureTable, KeyError, PipelineKey, ShaderKey, FEATURE_BITS, PIPELINE_KEY_BYTES,
};
use render_shader::Define;

const NAMES: &[&str] = &["UV", "CUTOUT", "SHADOWS"];

#[test]
fn a_table_is_checked() {
    assert!(FeatureTable::new(NAMES).is_ok());
    assert_eq!(
        FeatureTable::new(&["UV", "CUT OUT"]),
        Err(KeyError::BadFeatureName("CUT OUT"))
    );
    assert_eq!(
        FeatureTable::new(&["UV", "CUTOUT", "UV"]),
        Err(KeyError::DuplicateFeature { first: 0, again: 2 })
    );
    static MANY: [&str; FEATURE_BITS + 1] = ["F"; FEATURE_BITS + 1];
    assert_eq!(
        FeatureTable::new(&MANY),
        Err(KeyError::TooManyFeatures(FEATURE_BITS + 1))
    );
}

#[test]
fn names_give_bits_in_table_order_whatever_order_they_come_in() {
    let table = FeatureTable::new(NAMES).unwrap();
    let a = table.key(7, &["SHADOWS", "UV"]).unwrap();
    let b = table.key(7, &["UV", "SHADOWS", "UV"]).unwrap();
    assert_eq!(a, b);
    assert_eq!(a.features, [0b101, 0, 0, 0]);
    assert_eq!(a.shader, 7);
    assert_eq!(table.key(7, &["UV", "FOG"]), Err("FOG"));
    let defines: Vec<Define<'_>> = table.defines(&a).collect();
    assert_eq!(defines, [Define::on("UV"), Define::on("SHADOWS")]);
    assert!(table.has(&a, "SHADOWS") && !table.has(&a, "CUTOUT") && !table.has(&a, "FOG"));
}

#[test]
fn a_bit_past_the_table_is_refused() {
    let table = FeatureTable::new(NAMES).unwrap();
    assert_eq!(table.check(&ShaderKey::new(0).with_bit(2)), Ok(()));
    assert_eq!(
        table.check(&ShaderKey::new(0).with_bit(200)),
        Err(KeyError::UnknownBit(200))
    );
    // the mask's last bit, and one past the mask, which a key cannot hold
    let top = ShaderKey::new(0).with_bit(255);
    assert_eq!(top.features, [0, 0, 0, 1 << 63]);
    assert_eq!(top.highest_bit(), Some(255));
    assert_eq!(ShaderKey::new(0).with_bit(256), ShaderKey::new(0));
}

#[test]
fn a_pipeline_key_packs_every_field_little_endian() {
    let key = PipelineKey {
        shader: ShaderKey {
            shader: 0x0403_0201,
            features: [0x0807_0605_0403_0201, 0, 0, 0x8000_0000_0000_0000],
        },
        pass: 0x24,
        vertex_layout: 0x0201,
        target: 0x0403,
        state: 0x0807_0605,
    };
    let bytes = key.bytes();
    assert_eq!(bytes.len(), PIPELINE_KEY_BYTES);
    assert_eq!(&bytes[0..4], &[1, 2, 3, 4]);
    assert_eq!(&bytes[4..12], &[1, 2, 3, 4, 5, 6, 7, 8]);
    assert_eq!(bytes[35], 0x80);
    assert_eq!(&bytes[36..48], &[0x24, 0, 1, 2, 3, 4, 5, 6, 7, 8, 0, 0]);
    // each field changes the bytes and the hash
    let base = PipelineKey::default();
    let changed = [
        PipelineKey { pass: 1, ..base },
        PipelineKey {
            vertex_layout: 1,
            ..base
        },
        PipelineKey { target: 1, ..base },
        PipelineKey { state: 1, ..base },
        PipelineKey {
            shader: ShaderKey::new(1),
            ..base
        },
        PipelineKey {
            shader: ShaderKey::new(0).with_bit(130),
            ..base
        },
    ];
    for (i, k) in changed.iter().enumerate() {
        assert_ne!(k.hash(), base.hash(), "field {i}");
        for other in &changed[..i] {
            assert_ne!(k.hash(), other.hash());
        }
    }
}

#[test]
fn the_hash_is_fnv1a_64_of_the_bytes() {
    // FNV-1a 64 of 48 zero bytes, worked by hand from the offset basis and prime.
    let mut expected: u64 = 0xcbf2_9ce4_8422_2325;
    for _ in 0..48 {
        expected = expected.wrapping_mul(0x0000_0100_0000_01b3);
    }
    assert_eq!(PipelineKey::default().hash(), expected);
    assert_eq!(
        ShaderKey::new(3).hash(),
        render_shader::fnv1a64(&ShaderKey::new(3).bytes())
    );
}

#[test]
fn every_key_enumerates_the_low_bits() {
    let table = FeatureTable::new(NAMES).unwrap();
    let keys: Vec<ShaderKey> = table.every_key(9, 3).collect();
    assert_eq!(keys.len(), 8);
    assert_eq!(keys[5], table.key(9, &["UV", "SHADOWS"]).unwrap());
    assert_eq!(
        table.every_key(9, 30).count(),
        8,
        "no more bits than the table has"
    );
}
