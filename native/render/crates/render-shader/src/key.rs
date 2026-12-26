//! Variant keys (`api-and-models.md` section 3.4; task D2): which variant of which shader, and which pipeline of it.
//!
//! - [`FeatureTable`]: feature names to bits of the 256-bit mask, in a fixed order (`features.json`'s rule: append-only,
//!   so a recorded warm-up set stays valid). Bit `i` is the table's `i`-th name, and each name is the define the
//!   composer sees when the bit is on.
//! - [`ShaderKey`]: `{ shader, features: [u64; 4] }`, the variant. The same set of features gives the same key in
//!   whatever order the names were given, and the same key gives the same defines in the same order
//!   ([`FeatureTable::defines`]), so the composed text is the same bytes (section 6.5: pipeline keys hash it).
//! - [`PipelineKey`]: a [`ShaderKey`] and the pass, vertex layout, target and state. [`PipelineKey::bytes`] packs it
//!   in a fixed little-endian layout and [`PipelineKey::hash`] is FNV-1a 64 over those bytes; a cache compares the
//!   whole key on a hit (the hash only finds the place).
//!
//! Pure data: nothing allocated, no clock, no address read.

use crate::compose::Define;
use crate::text::fnv1a64;

/// Bits in a feature mask.
pub const FEATURE_BITS: usize = 256;

/// The variant: a shader id and its feature mask.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ShaderKey {
    /// The shader: one of the built-ins, or an id given to a graph or asset at load.
    pub shader: u32,
    /// Bit `i` of word `i / 64` is feature `i` of the shader's [`FeatureTable`].
    pub features: [u64; 4],
}

/// Bytes of [`ShaderKey::bytes`].
pub const SHADER_KEY_BYTES: usize = 36;

impl ShaderKey {
    /// The key of `shader` with no feature on.
    pub const fn new(shader: u32) -> Self {
        ShaderKey {
            shader,
            features: [0; 4],
        }
    }

    /// This key with bit `bit` on; unchanged for a bit past [`FEATURE_BITS`].
    pub const fn with_bit(mut self, bit: u32) -> Self {
        if (bit as usize) < FEATURE_BITS {
            self.features[bit as usize / 64] |= 1 << (bit % 64);
        }
        self
    }

    /// Whether bit `bit` is on.
    pub const fn has_bit(&self, bit: u32) -> bool {
        (bit as usize) < FEATURE_BITS && self.features[bit as usize / 64] & (1 << (bit % 64)) != 0
    }

    /// The key packed: the shader, then the four mask words, each little-endian.
    pub fn bytes(&self) -> [u8; SHADER_KEY_BYTES] {
        let mut out = [0u8; SHADER_KEY_BYTES];
        out[0..4].copy_from_slice(&self.shader.to_le_bytes());
        for (i, word) in self.features.iter().enumerate() {
            out[4 + i * 8..12 + i * 8].copy_from_slice(&word.to_le_bytes());
        }
        out
    }

    /// The key [`Self::bytes`] packed: what a recorded key (a warm-up set, task D19) is read back with.
    pub fn from_bytes(bytes: &[u8; SHADER_KEY_BYTES]) -> Self {
        let word = |at: usize| {
            let mut le = [0u8; 8];
            le.copy_from_slice(&bytes[at..at + 8]);
            u64::from_le_bytes(le)
        };
        ShaderKey {
            shader: u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]),
            features: [word(4), word(12), word(20), word(28)],
        }
    }

    /// FNV-1a 64 over [`Self::bytes`].
    pub fn hash(&self) -> u64 {
        fnv1a64(&self.bytes())
    }

    /// The highest bit that is on, if any.
    pub fn highest_bit(&self) -> Option<u32> {
        (0..4).rev().find_map(|word| {
            let bits = self.features[word];
            (bits != 0).then(|| word as u32 * 64 + 63 - bits.leading_zeros())
        })
    }
}

/// A pipeline of a variant (section 3.4).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct PipelineKey {
    pub shader: ShaderKey,
    /// The pass kind (`render/passPlan.ts`'s 36 values).
    pub pass: u8,
    /// The vertex layout's index.
    pub vertex_layout: u16,
    /// The index into the table of colour, depth and sample combinations.
    pub target: u16,
    /// Blend, cull, depth function and write masks.
    pub state: u32,
}

/// Bytes of [`PipelineKey::bytes`]: the shader key's 36, then the pass, a zero byte, the vertex layout, the target
/// and the state (45 bytes of fields, padded to 48 with zeros).
pub const PIPELINE_KEY_BYTES: usize = 48;

impl PipelineKey {
    /// The key packed, little-endian: [`ShaderKey::bytes`], `pass`, 0, `vertex_layout`, `target`, `state`, 0, 0, 0.
    pub fn bytes(&self) -> [u8; PIPELINE_KEY_BYTES] {
        let mut out = [0u8; PIPELINE_KEY_BYTES];
        out[0..36].copy_from_slice(&self.shader.bytes());
        out[36] = self.pass;
        out[38..40].copy_from_slice(&self.vertex_layout.to_le_bytes());
        out[40..42].copy_from_slice(&self.target.to_le_bytes());
        out[42..46].copy_from_slice(&self.state.to_le_bytes());
        out
    }

    /// FNV-1a 64 over [`Self::bytes`] (section 3.4).
    pub fn hash(&self) -> u64 {
        fnv1a64(&self.bytes())
    }
}

/// A shader's features, by bit: `names[i]` is bit `i`. Append-only: a name never moves, so a key recorded with an
/// older table means the same with a newer one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FeatureTable {
    names: &'static [&'static str],
}

/// Why a feature table or a key is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeyError {
    /// The table has more names than [`FEATURE_BITS`].
    TooManyFeatures(usize),
    /// A table name is not a define name (a letter or `_`, then letters, digits and `_`).
    BadFeatureName(&'static str),
    /// A table name appears twice: its two bits.
    DuplicateFeature { first: u32, again: u32 },
    /// A key names a bit the table has no name for.
    UnknownBit(u32),
}

impl core::fmt::Display for KeyError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match *self {
            KeyError::TooManyFeatures(n) => {
                write!(f, "{n} features, past the mask's {FEATURE_BITS}")
            }
            KeyError::BadFeatureName(name) => write!(f, "`{name}` is not a define name"),
            KeyError::DuplicateFeature { first, again } => {
                write!(f, "bits {first} and {again} have the same name")
            }
            KeyError::UnknownBit(bit) => write!(f, "bit {bit} has no feature name"),
        }
    }
}

impl FeatureTable {
    /// The table of `names`, checked: at most [`FEATURE_BITS`] names, each a define name, none twice.
    pub const fn new(names: &'static [&'static str]) -> Result<Self, KeyError> {
        if names.len() > FEATURE_BITS {
            return Err(KeyError::TooManyFeatures(names.len()));
        }
        let mut i = 0;
        while i < names.len() {
            if !is_define_name(names[i]) {
                return Err(KeyError::BadFeatureName(names[i]));
            }
            let mut j = 0;
            while j < i {
                if str_eq(names[i], names[j]) {
                    return Err(KeyError::DuplicateFeature {
                        first: j as u32,
                        again: i as u32,
                    });
                }
                j += 1;
            }
            i += 1;
        }
        Ok(FeatureTable { names })
    }

    /// The names, by bit.
    pub const fn names(&self) -> &'static [&'static str] {
        self.names
    }

    /// The bit of `name`.
    pub fn bit(&self, name: &str) -> Option<u32> {
        self.names.iter().position(|n| *n == name).map(|i| i as u32)
    }

    /// The key of `shader` with the features `names` on, in any order; `Err` with the first name the table lacks.
    pub fn key<'n>(&self, shader: u32, names: &[&'n str]) -> Result<ShaderKey, &'n str> {
        let mut key = ShaderKey::new(shader);
        for name in names {
            key = key.with_bit(self.bit(name).ok_or(*name)?);
        }
        Ok(key)
    }

    /// Checks that every bit of `key` has a name.
    pub fn check(&self, key: &ShaderKey) -> Result<(), KeyError> {
        match key.highest_bit() {
            Some(bit) if bit as usize >= self.names.len() => Err(KeyError::UnknownBit(bit)),
            _ => Ok(()),
        }
    }

    /// The defines of `key`'s features, in bit order (each with the value 1). Bits past the table give nothing
    /// ([`Self::check`] refuses them).
    pub fn defines<'t>(&'t self, key: &'t ShaderKey) -> impl Iterator<Item = Define<'static>> + 't {
        self.names
            .iter()
            .enumerate()
            .filter(move |(bit, _)| key.has_bit(*bit as u32))
            .map(|(_, name)| Define::on(name))
    }

    /// Whether `key` has the feature `name` (false for a name the table lacks).
    pub fn has(&self, key: &ShaderKey, name: &str) -> bool {
        self.bit(name).is_some_and(|bit| key.has_bit(bit))
    }

    /// Every key of `shader` over the first `bits` features (at most 24 of them, which is 16 million keys), in
    /// increasing mask order: what a test or the build tool enumerates.
    pub fn every_key(&self, shader: u32, bits: u32) -> impl Iterator<Item = ShaderKey> {
        let bits = bits.min(self.names.len() as u32).min(24);
        (0..1u64 << bits).map(move |mask| ShaderKey {
            shader,
            features: [mask, 0, 0, 0],
        })
    }
}

pub(crate) const fn is_define_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    if bytes.is_empty() || !(bytes[0].is_ascii_alphabetic() || bytes[0] == b'_') {
        return false;
    }
    let mut i = 1;
    while i < bytes.len() {
        if !(bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
            return false;
        }
        i += 1;
    }
    true
}

const fn str_eq(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0;
    while i < a.len() {
        if a[i] != b[i] {
            return false;
        }
        i += 1;
    }
    true
}
