//! Labels (ruling R24, `api-and-models.md` section 7.5): every GPU object the context makes is named
//! `<pass>/<feature>/<asset-or-view>`, so browser GPU tools, PIX and RenderDoc show what made it. A [`Label`] is the
//! three parts; [`LabelText`] joins them on the stack, so naming an object allocates nothing.

use render_device::{DeviceError, DeviceResult};

/// The longest label, in bytes. A longer one is refused rather than cut: two cut labels could read the same.
pub const LABEL_BYTES: usize = 128;

/// A label's three parts. `pass` and `feature` hold no `/`; `asset` may (an asset's path). None is empty.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Label<'a> {
    /// The pass that uses the object (`cascades`, `geometry`), or `frame` for what every pass shares.
    pub pass: &'a str,
    /// The feature or stage within it (`shadow`, `instances`).
    pub feature: &'a str,
    /// The asset or view it is for (`main`, a mesh's name).
    pub asset: &'a str,
}

impl<'a> Label<'a> {
    /// A label of three parts.
    pub const fn new(pass: &'a str, feature: &'a str, asset: &'a str) -> Self {
        Label {
            pass,
            feature,
            asset,
        }
    }

    /// The label joined with `/`, or [`DeviceError::BadDescriptor`] for a part that is empty, a `/` in the first two
    /// parts, or a label longer than [`LABEL_BYTES`].
    pub fn text(&self) -> DeviceResult<LabelText> {
        let parts_ok = !self.pass.is_empty()
            && !self.feature.is_empty()
            && !self.asset.is_empty()
            && !self.pass.contains('/')
            && !self.feature.contains('/');
        let len = self.pass.len() + self.feature.len() + self.asset.len() + 2;
        if !parts_ok || len > LABEL_BYTES {
            return Err(DeviceError::BadDescriptor);
        }
        let mut text = LabelText::NONE;
        text.push(self.pass);
        text.push("/");
        text.push(self.feature);
        text.push("/");
        text.push(self.asset);
        Ok(text)
    }

    /// The label's key in the pools: a hash of its parts, so an object is reused only under the name it was made
    /// with (the device interface cannot rename one).
    pub(crate) fn key(&self) -> u64 {
        let mut hash = Fnv::new();
        hash.bytes(self.pass.as_bytes());
        hash.u32(0x2f);
        hash.bytes(self.feature.as_bytes());
        hash.u32(0x2f);
        hash.bytes(self.asset.as_bytes());
        hash.finish()
    }
}

/// A label's text, on the stack.
#[derive(Clone, Copy)]
pub struct LabelText {
    bytes: [u8; LABEL_BYTES],
    len: usize,
}

impl LabelText {
    /// No label: what an object whose label was refused is reported under.
    pub(super) const NONE: LabelText = LabelText {
        bytes: [0; LABEL_BYTES],
        len: 0,
    };

    /// `label` whole, for an object a module of the core makes without the context, under a name of its own. One
    /// longer than [`LABEL_BYTES`] is none.
    pub(crate) fn of(label: &str) -> LabelText {
        let mut text = LabelText::NONE;
        if label.len() <= LABEL_BYTES {
            text.push(label);
        }
        text
    }

    fn push(&mut self, part: &str) {
        self.bytes[self.len..self.len + part.len()].copy_from_slice(part.as_bytes());
        self.len += part.len();
    }

    /// The joined label.
    pub fn as_str(&self) -> &str {
        // Whole `str`s and `/` joined: always UTF-8.
        core::str::from_utf8(&self.bytes[..self.len]).unwrap_or("")
    }
}

impl core::fmt::Debug for LabelText {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// 64-bit FNV-1a: the keys of the pools and the bind-group cache. Not for anything an attacker chooses.
#[derive(Clone, Copy)]
pub(crate) struct Fnv(u64);

impl Fnv {
    pub(crate) const fn new() -> Self {
        Fnv(0xcbf2_9ce4_8422_2325)
    }

    pub(crate) fn bytes(&mut self, bytes: &[u8]) {
        for &byte in bytes {
            self.0 = (self.0 ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3);
        }
    }

    pub(crate) fn u32(&mut self, value: u32) {
        self.bytes(&value.to_le_bytes());
    }

    pub(crate) fn u64(&mut self, value: u64) {
        self.bytes(&value.to_le_bytes());
    }

    pub(crate) const fn finish(self) -> u64 {
        self.0
    }
}
