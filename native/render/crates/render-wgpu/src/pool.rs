//! Where the backend keeps the objects behind the device interface's ids: one [`Pool`] a kind of resource.
//!
//! An id is found in constant time (a pass looks one up for every command it runs), 0 is never an id, and an id that
//! was removed stays dead when its slot is used again: the id carries the slot's generation.
//!
//! No wgpu in this file, so it builds and is tested on the host.

/// The bits of an id that say which slot; the rest is the slot's generation.
const SLOT_BITS: u32 = 20;
const SLOT_MASK: u32 = (1 << SLOT_BITS) - 1;
/// Generations a slot counts before it starts again at 0 (an id removed that many reuses ago would be live again).
const GENERATIONS: u32 = 1 << (32 - SLOT_BITS);

struct Slot<T> {
    generation: u32,
    value: Option<T>,
}

/// Values by id. At most `2^20 - 1` live at once.
pub(crate) struct Pool<T> {
    slots: Vec<Slot<T>>,
    /// Indices of the empty slots.
    free: Vec<u32>,
}

impl<T> Default for Pool<T> {
    fn default() -> Self {
        Pool {
            slots: Vec::new(),
            free: Vec::new(),
        }
    }
}

impl<T> core::fmt::Debug for Pool<T> {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Pool")
            .field("live", &(self.slots.len() - self.free.len()))
            .finish()
    }
}

/// The slot index and generation an id names, or `None` for the null id.
fn parts(id: u32) -> Option<(usize, u32)> {
    let slot = id & SLOT_MASK;
    (slot != 0).then(|| ((slot - 1) as usize, id >> SLOT_BITS))
}

impl<T> Pool<T> {
    /// Keeps `value` and returns its id, or `None` when the pool is full.
    pub(crate) fn insert(&mut self, value: T) -> Option<u32> {
        let index = match self.free.pop() {
            Some(index) => index,
            None => {
                let index = self.slots.len() as u32;
                if index >= SLOT_MASK {
                    return None;
                }
                self.slots.push(Slot {
                    generation: 0,
                    value: None,
                });
                index
            }
        };
        let slot = &mut self.slots[index as usize];
        slot.value = Some(value);
        Some((slot.generation << SLOT_BITS) | (index + 1))
    }

    fn slot(&self, id: u32) -> Option<&Slot<T>> {
        let (index, generation) = parts(id)?;
        self.slots
            .get(index)
            .filter(|slot| slot.generation == generation)
    }

    /// The value `id` names, or `None` for the null id, an id of nothing, or one that was removed.
    pub(crate) fn get(&self, id: u32) -> Option<&T> {
        self.slot(id)?.value.as_ref()
    }

    /// As [`Pool::get`], writable.
    pub(crate) fn get_mut(&mut self, id: u32) -> Option<&mut T> {
        let (index, generation) = parts(id)?;
        self.slots
            .get_mut(index)
            .filter(|slot| slot.generation == generation)?
            .value
            .as_mut()
    }

    /// Takes the value `id` names out; the id is dead from here on.
    pub(crate) fn remove(&mut self, id: u32) -> Option<T> {
        let (index, generation) = parts(id)?;
        let slot = self
            .slots
            .get_mut(index)
            .filter(|slot| slot.generation == generation)?;
        let value = slot.value.take()?;
        slot.generation = (slot.generation + 1) % GENERATIONS;
        self.free.push(index as u32);
        Some(value)
    }

    /// Every value that is held, writable, in no promised order.
    pub(crate) fn values_mut(&mut self) -> impl Iterator<Item = &mut T> {
        self.slots.iter_mut().filter_map(|slot| slot.value.as_mut())
    }

    /// Takes every value out; every id is dead from here on.
    pub(crate) fn drain(&mut self) -> Vec<T> {
        let mut values = Vec::new();
        for (index, slot) in self.slots.iter_mut().enumerate() {
            if let Some(value) = slot.value.take() {
                slot.generation = (slot.generation + 1) % GENERATIONS;
                self.free.push(index as u32);
                values.push(value);
            }
        }
        values
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_id_is_never_null_and_finds_its_value() {
        let mut pool = Pool::default();
        let a = pool.insert("a").unwrap();
        let b = pool.insert("b").unwrap();
        assert_ne!(a, 0);
        assert_ne!(b, 0);
        assert_ne!(a, b);
        assert_eq!(pool.get(a), Some(&"a"));
        assert_eq!(pool.get(b), Some(&"b"));
        *pool.get_mut(a).unwrap() = "changed";
        assert_eq!(pool.get(a), Some(&"changed"));
    }

    #[test]
    fn the_null_id_and_an_id_of_nothing_find_nothing() {
        let mut pool = Pool::default();
        let a = pool.insert(1).unwrap();
        assert_eq!(pool.get(0), None);
        assert_eq!(pool.get_mut(0), None);
        assert_eq!(pool.remove(0), None);
        assert_eq!(pool.get(a + 1), None);
        assert_eq!(pool.get(u32::MAX), None);
    }

    #[test]
    fn a_removed_id_stays_dead_when_its_slot_is_used_again() {
        let mut pool = Pool::default();
        let old = pool.insert("old").unwrap();
        assert_eq!(pool.remove(old), Some("old"));
        assert_eq!(pool.get(old), None);
        assert_eq!(pool.remove(old), None);

        let new = pool.insert("new").unwrap();
        assert_ne!(new, old);
        // the same slot, so nothing grew
        assert_eq!(new & SLOT_MASK, old & SLOT_MASK);
        assert_eq!(pool.get(old), None);
        assert_eq!(pool.get_mut(old), None);
        assert_eq!(pool.get(new), Some(&"new"));
    }

    #[test]
    fn draining_takes_every_value_and_kills_every_id() {
        let mut pool = Pool::default();
        let a = pool.insert("a").unwrap();
        let b = pool.insert("b").unwrap();
        let c = pool.insert("c").unwrap();
        pool.remove(b);
        let mut values = pool.drain();
        values.sort_unstable();
        assert_eq!(values, ["a", "c"]);
        assert_eq!(pool.get(a), None);
        assert_eq!(pool.get(c), None);
        assert!(pool.drain().is_empty());
        // the slots are used again, under new ids
        let again: Vec<u32> = (0..3).map(|_| pool.insert("again").unwrap()).collect();
        for id in again {
            assert!(![a, b, c].contains(&id));
            assert!((id & SLOT_MASK) <= 3);
        }
    }

    #[test]
    fn every_held_value_is_visited_once_and_no_removed_one() {
        let mut pool = Pool::default();
        let ids: Vec<u32> = (0..6).map(|n| pool.insert(n).unwrap()).collect();
        pool.remove(ids[1]);
        pool.remove(ids[4]);
        for value in pool.values_mut() {
            *value += 10;
        }
        let mut seen: Vec<i32> = pool.values_mut().map(|value| *value).collect();
        seen.sort_unstable();
        assert_eq!(seen, [10, 12, 13, 15]);
        assert_eq!(pool.get(ids[0]), Some(&10));
        assert_eq!(pool.get(ids[1]), None);
    }

    #[test]
    fn removing_one_leaves_the_others() {
        let mut pool = Pool::default();
        let ids: Vec<u32> = (0..100).map(|n| pool.insert(n).unwrap()).collect();
        for &id in ids.iter().step_by(2) {
            pool.remove(id);
        }
        for (n, &id) in ids.iter().enumerate() {
            assert_eq!(pool.get(id), (n % 2 == 1).then_some(&(n as i32)));
        }
    }
}
