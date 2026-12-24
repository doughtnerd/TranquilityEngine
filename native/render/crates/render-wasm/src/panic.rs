//! The panic buffer (`api-and-models.md` sections 3.6 and 5.1, `architecture.md` section 2.1): the module is built
//! with `panic = "abort"`, so a panic ends the instance in a trap. The hook installed here writes the message into a
//! fixed 4 KiB block first; the memory outlives the trapped instance, and the host reads the message at `panic_ptr`.
//!
//! The block: bytes 0 to 3 hold the message's length as a little-endian `u32` (0: no panic has happened), then that
//! many bytes of UTF-8, cut at a character boundary when the message is longer than the block.
//!
//! The hook formats into the block and allocates nothing, so it works when the panic is an exhausted heap.

use core::cell::UnsafeCell;
use core::fmt::{self, Write};
use std::sync::Once;

/// The block's size.
pub(crate) const PANIC_BYTES: usize = 4096;
/// The bytes before the text: its length.
const PREFIX: usize = 4;

struct Block(UnsafeCell<[u8; PANIC_BYTES]>);

// SAFETY: the block is written only by the panic hook, which runs once in an instance that aborts right after, and
// read by the host. The wasm module has one thread; the native test build's hook is the only writer there too.
unsafe impl Sync for Block {}

static BLOCK: Block = Block(UnsafeCell::new([0; PANIC_BYTES]));

/// Where the host reads the message.
pub(crate) fn ptr() -> *const u8 {
    BLOCK.0.get().cast()
}

/// Installs the hook, once. The hook that was there before still runs after it (the test harness prints through
/// it; on wasm32 it prints nowhere).
pub(crate) fn install() {
    static INSTALL: Once = Once::new();
    INSTALL.call_once(|| {
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            // SAFETY: see `Block`'s `Sync`.
            let block = unsafe { &mut *BLOCK.0.get() };
            let text = write(block, &info);
            report(text);
            previous(info);
        }));
    });
}

/// The message to the console as well (api-and-models.md section 7.5).
#[cfg(target_arch = "wasm32")]
fn report(text: &str) {
    crate::console_error(text);
}

#[cfg(not(target_arch = "wasm32"))]
fn report(_text: &str) {}

/// Writes `message` into `block` in the block's format and returns the text as written.
fn write<'a>(block: &'a mut [u8; PANIC_BYTES], message: &dyn fmt::Display) -> &'a str {
    let (prefix, text) = block.split_at_mut(PREFIX);
    let mut writer = Truncating {
        text: &mut *text,
        len: 0,
        cut: false,
    };
    // `Truncating` never fails; a `Display` that does leaves what it wrote before.
    let _ = write!(writer, "{message}");
    let len = writer.len;
    prefix.copy_from_slice(&(len as u32).to_le_bytes());
    // Only whole characters were copied, from `&str`s.
    core::str::from_utf8(&text[..len]).unwrap_or("")
}

/// A writer that keeps what fits, in whole characters, and drops the rest.
struct Truncating<'a> {
    text: &'a mut [u8],
    len: usize,
    /// A piece did not fit whole: every later piece is dropped, so nothing lands after a cut.
    cut: bool,
}

impl Write for Truncating<'_> {
    fn write_str(&mut self, s: &str) -> fmt::Result {
        if self.cut {
            return Ok(());
        }
        let room = self.text.len() - self.len;
        let mut take = s.len().min(room);
        while !s.is_char_boundary(take) {
            take -= 1;
        }
        self.text[self.len..self.len + take].copy_from_slice(&s.as_bytes()[..take]);
        self.len += take;
        self.cut = take < s.len();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn length(block: &[u8; PANIC_BYTES]) -> usize {
        u32::from_le_bytes([block[0], block[1], block[2], block[3]]) as usize
    }

    #[test]
    fn a_message_is_written_after_its_length() {
        let mut block = [0xAAu8; PANIC_BYTES];
        let text = write(&mut block, &format_args!("row {} of {}", 7, "drawable")).to_string();
        assert_eq!(text, "row 7 of drawable");
        assert_eq!(length(&block), 17);
        assert_eq!(&block[4..21], b"row 7 of drawable");
    }

    #[test]
    fn a_message_longer_than_the_block_is_cut_at_a_character_boundary() {
        // 4,092 bytes of text fit; "é" is two bytes, so an odd offset leaves one byte that cannot hold it
        let message = format!("x{}", "é".repeat(4000));
        let mut block = [0u8; PANIC_BYTES];
        let text = write(&mut block, &message).to_string();
        assert_eq!(text.len(), 4091);
        assert_eq!(length(&block), 4091);
        assert!(message.starts_with(&text));
        assert!(text.ends_with('é'));
    }

    #[test]
    fn pieces_after_the_cut_are_dropped() {
        struct Pieces;
        impl fmt::Display for Pieces {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&"a".repeat(4091))?;
                f.write_str("é")?; // does not fit in the one byte left
                f.write_str("b") // would fit, and must not follow a dropped character
            }
        }
        let mut block = [0u8; PANIC_BYTES];
        let text = write(&mut block, &Pieces).to_string();
        assert_eq!(text.len(), 4091);
        assert!(text.bytes().all(|b| b == b'a'));
        assert_eq!(length(&block), 4091);
    }

    #[test]
    fn the_hook_leaves_the_panic_message_in_the_block() {
        install();
        let caught = std::panic::catch_unwind(|| panic!("the cull saw row {}", 123_456));
        assert!(caught.is_err());
        // SAFETY: the hook has returned; nothing else writes the block.
        let block = unsafe { &*BLOCK.0.get() };
        let text = core::str::from_utf8(&block[PREFIX..PREFIX + length(block)]).unwrap();
        assert!(text.contains("the cull saw row 123456"), "{text}");
        assert!(text.contains("panic.rs"), "{text}");
    }
}
