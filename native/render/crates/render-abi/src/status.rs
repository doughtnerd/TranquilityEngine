//! The status codes the exports return (api-and-models.md section 5.1: "returns status").
//!
//! They are part of the boundary, so they live here, where every crate that answers an export can name them and
//! where P2's generator can emit them into the TypeScript file as the family's constants.

/// The result of an export that reports one. `Ok` is 0, so the host's check is one comparison.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Status {
    /// Done.
    Ok = 0,
    /// The export exists and its body does not yet: a later task of the build plan fills it.
    NotImplemented = 1,
    /// No core: `core_init` has not run, or `core_dispose` has.
    NotInitialised = 2,
    /// `core_init` while a core exists. Call `core_dispose` first.
    AlreadyInitialised = 3,
    /// A null address, a length that cannot hold the record, an unknown table or handle.
    BadArgument = 4,
    /// The memory a reserve asked for was refused. The core keeps what it had.
    MemoryRefused = 5,
    /// The export draws and no device is attached.
    NoDevice = 6,
    /// The device refused a call (the error ring says which).
    Device = 7,
    /// `execute_seam` (layout revision 3, ruling R49): the core drew nothing this frame because something a draw
    /// needs is not there yet (a pipeline still being made, a mesh's geometry, an imported texture). Not an error:
    /// the host draws the frame's cascades itself and asks again next frame.
    NotReady = 8,
    /// `execute_group` (layout revision 7, `api-and-models.md` section 4.5, ruling R62): the core decided, before
    /// encoding anything, that some chains the host did not leave could not be encoded; the `done` bitset names the
    /// rows it encoded, and the host has Babylon draw the others whole.
    Partial = 9,
}

impl Status {
    /// The value an export returns.
    #[inline]
    pub const fn code(self) -> u32 {
        self as u32
    }

    /// Whether this is [`Status::Ok`].
    #[inline]
    pub const fn is_ok(self) -> bool {
        matches!(self, Status::Ok)
    }
}
