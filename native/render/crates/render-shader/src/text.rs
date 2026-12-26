//! Source text as the composer and the pack see it: line endings normalised, and the stable hash of a text.

use alloc::string::String;

/// The FNV-1a 64-bit offset basis and prime (the family `render-abi`'s 32-bit `ABI_VERSION` hash belongs to).
const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;

/// The FNV-1a 64-bit hash of `bytes`. Stable across platforms and runs: no seed, no pointer, no platform word size.
pub fn fnv1a64(bytes: &[u8]) -> u64 {
    fnv1a64_extend(FNV_OFFSET, bytes)
}

/// [`fnv1a64`] continued over `bytes` from `hash`: `fnv1a64_extend(fnv1a64(a), b)` is `fnv1a64` of `a` then `b`.
pub(crate) fn fnv1a64_extend(mut hash: u64, bytes: &[u8]) -> u64 {
    for &byte in bytes {
        hash ^= byte as u64;
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    hash
}

/// The hash of a WGSL text: [`fnv1a64`] of its bytes after [`normalise`], so a Windows checkout (CRLF) and any other
/// give the same number. The pipeline cache's key for a composed module (`api-and-models.md` section 6.5: modules are
/// de-duplicated by text hash).
pub fn text_hash(text: &str) -> u64 {
    if needs_normalising(text) {
        fnv1a64(normalise(text).as_bytes())
    } else {
        fnv1a64(text.as_bytes())
    }
}

/// Whether [`normalise`] would change `text`.
pub fn needs_normalising(text: &str) -> bool {
    text.starts_with('\u{feff}') || text.as_bytes().contains(&b'\r')
}

/// `text` with a leading byte-order mark dropped and every line ending made `\n`: `\r\n` and a lone `\r` alike. The
/// form every text takes before it is composed, hashed or written into a pack.
pub fn normalise(text: &str) -> String {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            out.push('\n');
        } else {
            out.push(c);
        }
    }
    out
}
