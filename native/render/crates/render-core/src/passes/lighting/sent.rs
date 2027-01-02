//! A buffer the lighting writes: whether what is on the device is what the frame holds, so that a frame in which nothing
//! moved writes nothing.

use alloc::vec::Vec;

use render_device::{Device, DeviceResult};

use crate::gpu::PooledBuffer;
use crate::passes::scene::bytes_of;

/// The words a buffer was last written with.
#[derive(Debug, Default)]
pub(in crate::passes) struct Sent {
    words: Vec<u32>,
}

impl Sent {
    /// Room for `words` words. False when memory was refused.
    pub(in crate::passes) fn reserve(&mut self, words: usize) -> bool {
        self.words.try_reserve_exact(words.saturating_sub(self.words.len())).is_ok()
    }

    /// Whether `words` are what the buffer was last written with.
    pub(in crate::passes) fn holds(&self, words: &[u32]) -> bool {
        self.words == words
    }

    /// The buffer is another, which holds none of it: all is written next.
    pub(in crate::passes) fn forget(&mut self) {
        self.words.clear();
    }

    /// Writes `words` from the beginning of `buffer`: all of them when `kept` is false (the buffer does not hold what it
    /// was last written with), else from the first to the last that is another than was written.
    pub(in crate::passes) fn write<D: Device>(
        &mut self,
        device: &mut D,
        buffer: PooledBuffer,
        kept: bool,
        words: &[u32],
    ) -> DeviceResult<()> {
        let held = if kept { self.words.as_slice() } else { &[] };
        let other = |at: &usize| held.get(*at) != Some(&words[*at]);
        let Some(first) = (0..words.len()).find(other) else {
            return Ok(());
        };
        let last = (first..words.len()).rfind(other).unwrap_or(first);
        device.buffer_write(buffer.id, first as u64 * 4, bytes_of(&words[first..=last]))?;
        self.words.clear();
        self.words.extend_from_slice(words);
        Ok(())
    }
}
