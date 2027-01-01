//! What the persistent resources of a run hold when they are new, and which are ("What a new resource holds" in the
//! notes of [`super`]). A resource is known by its object in the GPU context, so it is new again after a new device, a
//! resize, or a frame that did not declare it, whoever did it, and nobody has to say so.
//!
//! **The buffers a spec starts are one state** (a free list, and the table that says what is taken from it): when one of
//! them is new they all start again, and all of them are new.

use alloc::vec::Vec;

use render_abi::Status;
use render_device::Device;

use super::objects::grow;
use super::{Create, Made, Start};
use crate::graph::{GraphState, Lifetime};

/// Bytes written at once: a start may be of a buffer of many megabytes (the virtual shadow maps' page table).
const CHUNK: usize = 64 * 1024;

/// A persistent resource the run made, by its object.
#[derive(Clone, Copy, Debug)]
struct Kept {
    name: &'static str,
    view: u16,
    object: (u32, u32),
    /// Whether the spec says what it holds when it is new.
    started: bool,
    /// Whether the run's work was recorded since the object was made.
    worked: bool,
}

/// The persistent resources of a run, as it last saw them.
#[derive(Debug, Default)]
pub(super) struct Starts {
    kept: Vec<Kept>,
    chunk: Vec<u8>,
}

/// Whether the graph keeps what `create` makes from frame to frame.
fn persists(create: &Create) -> bool {
    let lifetime = match create.made {
        Made::Buffer(decl) => decl.lifetime,
        Made::Rows { each, .. } => each.lifetime,
        Made::Texture(decl) => decl.lifetime,
    };
    lifetime == Lifetime::Persistent
}

impl Starts {
    /// Room for `resources` of them, and for the bytes of a start where there is one; false when there is no memory.
    pub(super) fn reserve(&mut self, resources: usize, starts: bool) -> bool {
        grow(&mut self.kept, resources) && (!starts || grow(&mut self.chunk, CHUNK))
    }

    /// Finds which of `creates`, made in view `view` this frame, are new, and writes what `starts` says they hold. In
    /// the creating pass's `execute`, before anything of the frame uses them. An object seen before costs a look;
    /// allocates nothing. [`Status::Device`] for a write the device refused, which the next frame tries again.
    pub(super) fn begin<D: Device>(
        &mut self,
        creates: &[Create],
        starts: &[Start<'_>],
        view: u16,
        graph: &GraphState,
        device: &mut D,
    ) -> Status {
        let mut again = false;
        for start in starts {
            let object = graph.object_in(start.name, view);
            let held = self.place(start.name, view).map(|at| self.kept[at].object);
            again |= object.is_some() && object != held && creates.iter().any(|create| create.name == start.name);
        }
        if again {
            // (a write the device refuses leaves them all to the next frame)
            self.kept.retain(|kept| !(kept.started && kept.view == view));
        }
        for create in creates.iter().filter(|create| persists(create)) {
            let Some(object) = graph.object_in(create.name, view) else {
                continue;
            };
            let place = self.place(create.name, view);
            if place.is_some_and(|at| self.kept[at].object == object) {
                continue;
            }
            let start = starts.iter().find(|start| start.name == create.name);
            if start.is_some_and(|start| !self.write(start, view, graph, device)) {
                return Status::Device;
            }
            let kept = Kept {
                name: create.name,
                view,
                object,
                started: start.is_some(),
                worked: false,
            };
            match place {
                Some(at) => self.kept[at] = kept,
                None if self.kept.len() < self.kept.capacity() => self.kept.push(kept),
                None => return Status::MemoryRefused,
            }
        }
        Status::Ok
    }

    fn place(&self, name: &str, view: u16) -> Option<usize> {
        self.kept
            .iter()
            .position(|kept| kept.view == view && kept.name == name)
    }

    /// Writes the words of `start` into its buffer, a chunk at a time; false for the device's refusal.
    fn write<D: Device>(
        &mut self,
        start: &Start<'_>,
        view: u16,
        graph: &GraphState,
        device: &mut D,
    ) -> bool {
        let Some(buffer) = graph.buffer_in(start.name, view) else {
            return true;
        };
        let mut offset = 0;
        self.chunk.clear();
        let mut send = |chunk: &mut Vec<u8>| {
            let sent = chunk.is_empty() || device.buffer_write(buffer.id, offset, chunk).is_ok();
            offset += chunk.len() as u64;
            chunk.clear();
            sent
        };
        for words in start.words {
            let mut word = words.first;
            for _ in 0..words.count {
                if self.chunk.len() + 4 > CHUNK && !send(&mut self.chunk) {
                    return false;
                }
                self.chunk.extend_from_slice(&word.to_le_bytes());
                word = word.wrapping_add(words.step);
                for _ in 1..words.every {
                    if self.chunk.len() + 4 > CHUNK && !send(&mut self.chunk) {
                        return false;
                    }
                    self.chunk.extend_from_slice(&[0; 4]);
                }
            }
        }
        send(&mut self.chunk)
    }

    /// Whether the run's work was never recorded with the object view `view`'s instance of `name` is this frame, or, of one
    /// the spec starts, with that of another it starts.
    pub(super) fn is_new(&self, graph: &GraphState, name: &str, view: u16) -> bool {
        let whole = |kept: &Kept| kept.worked && graph.object_in(kept.name, view) == Some(kept.object);
        let Some(kept) = self.place(name, view).map(|at| self.kept[at]) else {
            return true;
        };
        let mut state = self.kept.iter().filter(|other| other.started && other.view == view);
        !whole(&kept) || (kept.started && !state.all(whole))
    }

    /// The run's work was recorded: what it holds now is its own.
    pub(super) fn worked(&mut self) {
        for kept in &mut self.kept {
            kept.worked = true;
        }
    }
}
