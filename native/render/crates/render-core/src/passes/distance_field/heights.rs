//! The terrains' heights for the merge: one buffer of samples in metres, and a record a map (`layout::heightmap`).
//!
//! The TypeScript copies each terrain's samples from the CPU and uploads all of them whenever one changes. The core has
//! no samples on the CPU: they are in the terrain's height texture (`Terrain.height`). So a kernel reads them there
//! ([`HEIGHTS`]), **one map a frame**, in the merge's own compute pass and before it. A terrain is in the field from
//! the frame after its map was read; until then it is left out and counted, as a mesh without its voxels.
//!
//! **A map is read again** when its texture is another, when the terrain's field row is written (which is how the host
//! says the texels of the same texture changed), and when the buffer is a new one (it grew, or the device was replaced).
//! In the last case the field's still content already holds the terrains, so nothing merges until all are read again
//! ([`Heights::restoring`]).

use alloc::vec::Vec;

use render_device::{Device, TextureSampleType, TextureViewDimension};

use super::{KEYS, MERGE_PARAMS};
use crate::gpu::GpuContext;
use crate::graph::spec::{Bind, Binding, Dispatch, GivenTexture, PassSpec, Source, Step};
use crate::kernels::field::layout;

/// Terrains the field holds at most (`merge.ts`' `MAX_HEIGHTMAPS`).
pub const MAPS: usize = 64;
/// Samples the buffer holds at most: 128 MB of them, WebGPU's floor for a storage binding.
const SAMPLES_MOST: u64 = 32 * 1024 * 1024;
/// The graph's buffer of samples and the kernels' records of them.
pub const SAMPLES: &str = "field.heights";
/// The kernel's place in the chain's repetitions, which is its record's in the parameters.
pub(super) const REPEAT: usize = super::clipmap::CLIPMAPS;
/// The slot of the texture it reads.
pub(super) const TEXTURE: usize = layout::MAX_ATLAS_PAGES as usize;

/// The kernel that reads a map.
pub(super) const HEIGHTS: PassSpec<'static> = PassSpec {
    first_key: REPEAT as u32 + 1,
    bindings: &[
        Binding::new(0, Source::Graph(MERGE_PARAMS), Bind::Uniform).each(16, 256),
        Binding::new(1, Source::Graph(SAMPLES), Bind::StorageReadWrite),
        Binding::new(
            2,
            Source::Given(TEXTURE as u8),
            Bind::Texture {
                sample: TextureSampleType::Float { filterable: false },
                dimension: TextureViewDimension::D2Array,
            },
        ),
    ],
    steps: &[Step {
        entry: "main",
        dispatch: Dispatch::Size { divisor: [8, 8] },
    }],
    module: include_str!("heights.wgsl"),
    ..PassSpec::compute("field.heights_read", "distance_field/heights/kernel", KEYS)
};

/// What a terrain's map is.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Map {
    /// The texture (`Terrain.height`).
    pub texture: u32,
    /// Samples a side.
    pub samples: u32,
    /// Metres of the largest sample.
    pub range: f32,
    /// Metres between two samples, as the field's matrix has them.
    pub cell: f32,
}

#[derive(Clone, Copy, Debug, Default)]
struct Held {
    /// The field row it is of; 0: the slot is free (row 0 is no terrain's).
    row: u32,
    map: Map,
    /// Its first sample.
    first: u32,
    /// The generation of the texture's view it was read from.
    generation: u32,
    /// Whether the buffer holds it now, and whether it ever did.
    read: bool,
    was_read: bool,
    /// What the buffer holds of it is of older texels: read again, and merged with what is there meanwhile.
    stale: bool,
    /// Its texture is not on this device.
    missing: bool,
}

#[derive(Clone, Copy, Debug)]
struct Job {
    slot: usize,
    view: GivenTexture,
}

/// The maps.
#[derive(Debug)]
pub struct Heights {
    held: [Held; MAPS],
    /// Samples the buffer holds.
    capacity: u32,
    job: Option<Job>,
    cursor: usize,
    /// Field rows whose map came, or left.
    told: Vec<u32>,
    changed: bool,
}

impl Default for Heights {
    fn default() -> Self {
        Heights {
            held: [Held::default(); MAPS],
            capacity: 4,
            job: None,
            cursor: 0,
            told: Vec::new(),
            changed: true,
        }
    }
}

impl Heights {
    /// Room for what a frame tells; the only call that allocates.
    pub fn reserve(&mut self) {
        self.told.reserve(2 * MAPS - self.told.len().min(2 * MAPS));
    }

    /// Forgets every map.
    pub fn clear(&mut self) {
        self.held = [Held::default(); MAPS];
        self.job = None;
        self.told.clear();
        self.changed = true;
    }

    /// The buffer's bytes.
    pub fn bytes(&self) -> u64 {
        u64::from(self.capacity) * 4
    }

    /// The map of field row `row`, now `map`; `anew`: read its texture again whatever it is. Its slot, or none when
    /// every slot or all the room is taken.
    pub fn set(&mut self, row: u32, map: Map, anew: bool) -> Option<usize> {
        let slot = self.slot_of(row).or_else(|| self.slot_of(0))?;
        let held = self.held[slot];
        if held.row == row && held.map == map {
            self.held[slot].stale |= anew;
            return Some(slot);
        }
        self.changed = true;
        let need = |held: &Held| u64::from(held.map.samples).pow(2);
        if held.row == row && held.map.samples == map.samples {
            self.held[slot].stale = true;
            self.held[slot].map = map;
            return Some(slot);
        }
        let others = self.held.iter().filter(|other| other.row != 0 && other.row != row);
        let wanted = u64::from(map.samples).pow(2);
        if others.map(need).sum::<u64>() + wanted > SAMPLES_MOST {
            self.free(slot);
            return None;
        }
        self.held[slot] = Held::default();
        let ends = self.held.iter().filter(|held| held.row != 0);
        let end = ends.map(|held| u64::from(held.first) + need(held)).max().unwrap_or(0);
        self.held[slot].row = row;
        self.held[slot].map = map;
        if end + wanted <= u64::from(self.capacity) {
            self.held[slot].first = end as u32;
        } else {
            self.pack();
        }
        Some(slot)
    }

    /// Field row `row` has no map now.
    pub fn remove(&mut self, row: u32) {
        if let Some(slot) = self.slot_of(row) {
            self.free(slot);
        }
    }

    fn free(&mut self, slot: usize) {
        self.held[slot] = Held::default();
        self.changed = true;
    }

    fn slot_of(&self, row: u32) -> Option<usize> {
        self.held.iter().position(|held| held.row == row)
    }

    /// Places the maps one after the other, in a larger buffer when they need one. One that moved is read again.
    fn pack(&mut self) {
        let mut at = 0u32;
        for held in self.held.iter_mut().filter(|held| held.row != 0) {
            held.read &= held.first == at;
            held.first = at;
            at += held.map.samples.pow(2);
        }
        if at > self.capacity {
            self.capacity = at.next_power_of_two();
            self.forget();
        }
    }

    /// The buffer holds nothing of what was read into it.
    pub fn forget(&mut self) {
        for held in &mut self.held {
            held.read = false;
        }
        self.job = None;
    }

    /// Another device's textures: what was not there may be.
    pub fn new_device(&mut self) {
        self.forget();
        for held in &mut self.held {
            held.missing = false;
        }
    }

    /// Whether the map in `slot` is one the merge can read: it was read once, and is there or on its way back.
    pub fn is_there(&self, slot: usize) -> bool {
        self.held[slot].was_read && !self.held[slot].missing
    }

    /// Whether the buffer lacks a map the field's content is made with: nothing may merge before it is read.
    pub fn restoring(&self) -> bool {
        self.held.iter().any(|held| held.row != 0 && held.was_read && !held.read && !held.missing)
    }

    /// Whether the buffer holds a map.
    pub fn any(&self) -> bool {
        self.held.iter().any(|held| held.read)
    }

    /// Terrains whose map is not there yet.
    pub fn waiting(&self) -> u32 {
        let waits = |slot: &usize| self.held[*slot].row != 0 && !self.is_there(*slot);
        (0..MAPS).filter(waits).count() as u32
    }

    /// The next field row whose map came or left and that was not handed over yet.
    pub fn next_told(&mut self) -> Option<usize> {
        self.told.pop().map(|row| row as usize)
    }

    /// The texture to read this frame.
    pub(super) fn job(&self) -> Option<GivenTexture> {
        self.job.map(|job| job.view)
    }

    /// The groups' size and the kernel's record of the frame's map.
    pub(super) fn record(&self) -> ([u32; 2], [u32; 4]) {
        let Some(Job { slot, .. }) = self.job else {
            return ([0; 2], [0; 4]);
        };
        let Held { map, first, .. } = self.held[slot];
        let scale = f64::from(map.range) / 65535.0;
        ([map.samples; 2], [first, map.samples, map.samples, (scale as f32).to_bits()])
    }

    /// The kernels' records, when they changed.
    pub(super) fn records(&mut self, all: bool) -> Option<[[u32; 4]; MAPS]> {
        if !core::mem::take(&mut self.changed) && !all {
            return None;
        }
        use layout::heightmap as at;
        Some(core::array::from_fn(|slot| {
            let Held { row, map, first, .. } = self.held[slot];
            let mut words = [0; at::WORDS as usize];
            if row != 0 {
                words[at::FIRST as usize] = first;
                words[at::COLUMNS as usize] = map.samples;
                words[at::ROWS as usize] = map.samples;
                words[at::CELL as usize] = map.cell.to_bits();
            }
            words
        }))
    }

    /// In the frame's execution, before its work: whether the texture the work was declared with is still the job's.
    pub(super) fn ready<D: Device>(&mut self, gpu: &mut GpuContext, device: &mut D) -> bool {
        match self.job {
            None => true,
            Some(job) => {
                let same = view_of(self.held[job.slot].map.texture, gpu, device) == Some(job.view);
                if !same {
                    self.job = None;
                }
                same
            }
        }
    }

    /// The frame's map was read.
    pub(super) fn was_read(&mut self) {
        let Some(Job { slot, view }) = self.job.take() else {
            return;
        };
        let held = &mut self.held[slot];
        held.read = true;
        held.was_read = true;
        held.stale = false;
        held.generation = view.generation;
        self.told.push(held.row);
    }

    /// Picks the map of the next frame, and finds the textures that came, went or were replaced.
    pub(super) fn next<D: Device>(&mut self, gpu: &mut GpuContext, device: &mut D) {
        self.job = None;
        for step in 0..MAPS {
            let slot = (self.cursor + step) % MAPS;
            if self.held[slot].row == 0 {
                continue;
            }
            let view = view_of(self.held[slot].map.texture, gpu, device);
            let held = &mut self.held[slot];
            if held.was_read && held.missing != view.is_none() {
                self.told.push(held.row);
            }
            held.missing = view.is_none();
            let Some(view) = view else {
                held.read = false;
                continue;
            };
            held.stale |= held.generation != view.generation;
            if (!held.read || held.stale) && self.job.is_none() {
                self.job = Some(Job { slot, view });
            }
        }
        if let Some(job) = self.job {
            self.cursor = (job.slot + 1) % MAPS;
        }
    }
}

/// The view of height texture `handle`, when it is whole on this device.
fn view_of<D: Device>(handle: u32, gpu: &mut GpuContext, device: &mut D) -> Option<GivenTexture> {
    let binding = gpu.array_binding(device, handle, 0).ok()?;
    binding.textured.then_some(GivenTexture {
        view: binding.view,
        generation: binding.generation,
    })
}
