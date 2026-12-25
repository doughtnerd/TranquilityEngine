//! A key to slot index: open addressing over a power-of-two table, linear probing, no removal (the manager's keys
//! and modules are kept until the device goes, and then the whole index is cleared). Used when a pass asks for a key
//! and when the manager looks for a module, never per draw: a draw names its slot.

use alloc::vec::Vec;

/// The index's empty entry.
const EMPTY: u32 = u32::MAX;

/// Keys to slots.
#[derive(Debug, Default)]
pub(super) struct Index {
    keys: Vec<u64>,
    slots: Vec<u32>,
    len: usize,
}

/// A 64-bit mix (splitmix64's finaliser): keys that differ in a low bit land apart.
fn mix(mut x: u64) -> u64 {
    x ^= x >> 30;
    x = x.wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x ^= x >> 27;
    x = x.wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

impl Index {
    /// Room for `count` keys at a load of at most one half. The only place it allocates.
    pub fn reserve(&mut self, count: usize) -> Result<(), ()> {
        let want = (count.max(4) * 2).next_power_of_two();
        if self.keys.len() >= want {
            return Ok(());
        }
        let mut keys = Vec::new();
        let mut slots = Vec::new();
        keys.try_reserve_exact(want).map_err(|_| ())?;
        slots.try_reserve_exact(want).map_err(|_| ())?;
        keys.resize(want, 0);
        slots.resize(want, EMPTY);
        let old_keys = core::mem::replace(&mut self.keys, keys);
        let old_slots = core::mem::replace(&mut self.slots, slots);
        self.len = 0;
        for (key, slot) in old_keys.into_iter().zip(old_slots) {
            if slot != EMPTY {
                self.insert(key, slot);
            }
        }
        Ok(())
    }

    /// Whether one more key keeps the load at most one half.
    pub fn has_room(&self) -> bool {
        (self.len + 1) * 2 <= self.keys.len()
    }

    fn mask(&self) -> usize {
        self.keys.len() - 1
    }

    /// The slot of `key`, if it is in.
    pub fn get(&self, key: u64) -> Option<u32> {
        if self.keys.is_empty() {
            return None;
        }
        let mask = self.mask();
        let mut at = mix(key) as usize & mask;
        loop {
            let slot = self.slots[at];
            if slot == EMPTY {
                return None;
            }
            if self.keys[at] == key {
                return Some(slot);
            }
            at = (at + 1) & mask;
        }
    }

    /// Puts `key` in with `slot`. The caller has checked [`Self::has_room`] and that `key` is not in.
    pub fn insert(&mut self, key: u64, slot: u32) {
        let mask = self.mask();
        let mut at = mix(key) as usize & mask;
        while self.slots[at] != EMPTY {
            at = (at + 1) & mask;
        }
        self.keys[at] = key;
        self.slots[at] = slot;
        self.len += 1;
    }

    /// Takes every key out; keeps the room.
    pub fn clear(&mut self) {
        self.slots.fill(EMPTY);
        self.len = 0;
    }
}
