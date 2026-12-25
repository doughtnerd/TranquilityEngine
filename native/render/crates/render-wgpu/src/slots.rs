//! The backend's import slots (`api-and-models.md` section 4.5, layout revision 6, task B20): which texture id each
//! slot holds, sized from `Capacities.import_slots` and not from a fixed count.
//!
//! **Who allocates slots.** The host does (`src/engine/render/core/ImportSlots.ts`): it hands a slot out, imports a
//! texture into it (`seam_texture_import`), and releases it (`seam_texture_release`) once no row named it for a whole
//! frame. This list only says what each slot holds on this device, so a draw finds the texture a row names in
//! constant time ([`ImportSlots::get`]).
//!
//! **The capacity.** [`ImportSlots::reserve`] takes the host's `Capacities.import_slots` of the last `frame_begin`
//! (0: [`DEFAULT_IMPORT_SLOTS`], the fixed count before revision 6) and grows the list to it: the only place the list
//! allocates. It never shrinks: a slot handed out under a larger capacity stays readable. A slot at or past the
//! capacity is refused.
//!
//! **Ids.** A texture id carries its pool slot's generation (`pool.rs`), so an id kept after its texture was released
//! never names a texture imported later; [`ImportSlots::clear`] empties a slot only while it holds that very id.
//!
//! No wgpu in this file, so it builds and is tested on the host.

/// The slots the backend holds while the host's `Capacities.import_slots` is 0: the fixed count revision 5 had.
pub const DEFAULT_IMPORT_SLOTS: u32 = 4096;

/// A slot the host asked for that is at or past the capacity.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct PastCapacity;

/// The texture id each slot holds (0: none), and how many slots there are.
#[derive(Debug, Default)]
pub(crate) struct ImportSlots {
    ids: Vec<u32>,
}

impl ImportSlots {
    /// Grows the list to `capacity` slots (0: [`DEFAULT_IMPORT_SLOTS`]). Never shrinks it. `Err` when the memory for
    /// the list was refused; the list is then as it was.
    pub(crate) fn reserve(&mut self, capacity: u32) -> Result<(), ()> {
        let wanted = if capacity == 0 {
            DEFAULT_IMPORT_SLOTS
        } else {
            capacity
        } as usize;
        if wanted <= self.ids.len() {
            return Ok(());
        }
        self.ids
            .try_reserve_exact(wanted - self.ids.len())
            .map_err(|_| ())?;
        self.ids.resize(wanted, 0);
        Ok(())
    }

    /// How many slots there are: one past the highest a texture can be imported into.
    pub(crate) fn capacity(&self) -> u32 {
        self.ids.len() as u32
    }

    /// Makes `slot` hold `id`. Returns the id it held before (0: none), whose texture is then no longer the slot's.
    pub(crate) fn put(&mut self, slot: u32, id: u32) -> Result<u32, PastCapacity> {
        let held = self.ids.get_mut(slot as usize).ok_or(PastCapacity)?;
        Ok(core::mem::replace(held, id))
    }

    /// The id `slot` holds, `None` for an empty slot or one past the capacity: the draw path's lookup.
    pub(crate) fn get(&self, slot: u32) -> Option<u32> {
        match self.ids.get(slot as usize) {
            Some(&id) if id != 0 => Some(id),
            _ => None,
        }
    }

    /// Empties `slot` if it still holds `id`; an id the slot no longer holds (it was imported into again) leaves it
    /// as it is.
    pub(crate) fn clear(&mut self, slot: u32, id: u32) {
        if let Some(held) = self.ids.get_mut(slot as usize) {
            if *held == id && id != 0 {
                *held = 0;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reserved(capacity: u32) -> ImportSlots {
        let mut slots = ImportSlots::default();
        slots.reserve(capacity).unwrap();
        slots
    }

    #[test]
    fn the_capacity_is_the_hosts_or_the_default_and_never_shrinks() {
        let mut slots = ImportSlots::default();
        assert_eq!(
            slots.capacity(),
            0,
            "nothing reserved before the first frame"
        );
        slots.reserve(0).unwrap();
        assert_eq!(slots.capacity(), DEFAULT_IMPORT_SLOTS);
        slots.reserve(9000).unwrap();
        assert_eq!(slots.capacity(), 9000);
        slots.reserve(64).unwrap();
        assert_eq!(
            slots.capacity(),
            9000,
            "a slot handed out under the larger capacity stays readable"
        );

        let mut small = reserved(64);
        assert_eq!(small.capacity(), 64);
        small.reserve(65).unwrap();
        assert_eq!(small.capacity(), 65);
    }

    #[test]
    fn an_import_is_found_by_its_slot_and_replaces_what_the_slot_held() {
        let mut slots = reserved(8);
        assert_eq!(slots.get(3), None);
        assert_eq!(slots.put(3, 0x0010_0001), Ok(0));
        assert_eq!(slots.get(3), Some(0x0010_0001));
        // another texture into the same slot: the one before is handed back, no longer the slot's
        assert_eq!(slots.put(3, 0x0000_0002), Ok(0x0010_0001));
        assert_eq!(slots.get(3), Some(0x0000_0002));
        assert_eq!(slots.get(2), None);
        assert_eq!(slots.get(4), None);
    }

    #[test]
    fn a_release_empties_the_slot_and_the_slot_takes_another_texture_after() {
        let mut slots = reserved(8);
        slots.put(5, 7).unwrap();
        slots.clear(5, 7);
        assert_eq!(slots.get(5), None);
        // reused with a different texture
        assert_eq!(slots.put(5, 9), Ok(0));
        assert_eq!(slots.get(5), Some(9));
    }

    #[test]
    fn a_stale_id_never_empties_a_slot_that_holds_another() {
        let mut slots = reserved(8);
        slots.put(1, 7).unwrap();
        slots.put(1, 9).unwrap();
        slots.clear(1, 7);
        assert_eq!(
            slots.get(1),
            Some(9),
            "the id released was imported over: the new one stays"
        );
        // and a null id empties nothing
        slots.clear(1, 0);
        assert_eq!(slots.get(1), Some(9));
    }

    #[test]
    fn releasing_an_empty_slot_does_nothing() {
        let mut slots = reserved(8);
        slots.clear(2, 7);
        assert_eq!(slots.get(2), None);
        assert_eq!(slots.put(2, 7), Ok(0));
    }

    #[test]
    fn a_slot_at_or_past_the_capacity_is_refused() {
        let mut slots = reserved(8);
        assert_eq!(slots.put(8, 1), Err(PastCapacity));
        assert_eq!(slots.put(u32::MAX, 1), Err(PastCapacity));
        assert_eq!(slots.get(8), None);
        assert_eq!(slots.get(u32::MAX), None);
        slots.clear(8, 1); // nothing to empty, and no fault
        assert_eq!(slots.put(7, 1), Ok(0), "the last slot is inside");
        // grown: the slot is inside now
        slots.reserve(16).unwrap();
        assert_eq!(slots.put(8, 2), Ok(0));
        assert_eq!(
            slots.get(7),
            Some(1),
            "what the slots held is kept when the list grows"
        );
    }
}
