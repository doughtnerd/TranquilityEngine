//! A frame's regions, items, records and draws (task F25), as the kernel reads them ([`super::layout`]): filled
//! while the views are planned, uploaded by the kind's frame pass. Its room is made once ([`Plan::reserve`]); a frame
//! allocates nothing.
//!
//! **Regions.** The instances a view sees of one range, with one value of the geometry flags, are a region: a run of
//! records that starts at a multiple of [`REGION_ALIGN`]. The records given are laid out as the compacted ones are
//! (an item's record is its region's first plus its place in the region), so a frame whose kernel did not run draws
//! the records given, region for region ([`super::twin::keep_all`]).
//!
//! **Room.** A range is planned whole or not at all ([`Plan::fits`], asked before anything of it is added): the
//! regions are [`REGIONS_MOST`] at most and as many as the frame's lists have ranges, the records what the lists
//! hold of instances (`Capacities.instances`) and the regions' padding, the draws two a range's draw.

use alloc::vec::Vec;

use render_abi::Capacities;

use super::layout::*;

/// The regions a frame has at most. A region's padding is at most `REGION_ALIGN - 1` records, so this bounds what
/// the padding costs (61,440 records, 8.8 MB a buffer); a frame past it draws the ranges that do not fit whole.
pub const REGIONS_MOST: u32 = 4096;

/// A culled view's part of the frame: its view row and pass row, and its items and draws.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ViewSlot {
    pub view: u32,
    pub pass: u32,
    pub first_item: u32,
    pub items: u32,
    pub first_draw: u32,
    pub draws: u32,
}

/// See the module's notes.
#[derive(Debug, Default)]
pub struct Plan {
    frame: Option<u32>,
    records: Vec<u32>,
    items: Vec<u32>,
    regions: Vec<u32>,
    args: Vec<u32>,
    record_count: u32,
    item_count: u32,
    region_count: u32,
    draw_count: u32,
    views: [ViewSlot; VIEWS_MOST],
    view_count: usize,
    whole: u32,
}

fn room(list: &mut Vec<u32>, words: usize) -> bool {
    if list.len() >= words {
        return true;
    }
    if list.try_reserve_exact(words - list.len()).is_err() {
        return false;
    }
    list.resize(words, 0);
    true
}

/// The regions a frame of `capacities` has at most.
fn regions_most(capacities: &Capacities) -> usize {
    capacities.ranges.min(REGIONS_MOST) as usize
}

/// The records a frame of `capacities` holds at most, the regions' padding included.
fn records_most(capacities: &Capacities) -> u32 {
    let instances = capacities.instances as usize;
    aligned((instances + regions_most(capacities) * (REGION_ALIGN as usize - 1)).min(u32::MAX as usize / 2) as u32)
}

/// The places a region can start at in the records of a frame of `capacities`: one each [`REGION_ALIGN`] records
/// of the most a frame holds. What bounds the bind groups the scene passes keep for the regions of one buffer of
/// records (`passes/scene.rs` `region_of`: a group a place, kept while the buffer lives), and so their share of
/// the context's cache (`gpu::reserve`).
pub(crate) fn starts_most(capacities: &Capacities) -> usize {
    (records_most(capacities) / REGION_ALIGN) as usize
}

impl Plan {
    /// Makes room for the frames `capacities` allows. The only place it allocates; false when there is no memory.
    pub fn reserve(&mut self, capacities: &Capacities) -> bool {
        let regions = regions_most(capacities);
        let instances = capacities.instances as usize;
        let records = records_most(capacities);
        room(&mut self.records, records as usize * INSTANCE_WORDS)
            && room(&mut self.items, instances * ITEM_WORDS)
            && room(&mut self.regions, regions * REGION_WORDS)
            && room(&mut self.args, 2 * regions * ARGS_WORDS)
    }

    /// Frame `frame` is the one planned from here on: empty when it is another than the last.
    pub fn begin(&mut self, frame: u32) {
        if self.frame == Some(frame) {
            return;
        }
        self.frame = Some(frame);
        self.record_count = 0;
        self.item_count = 0;
        self.region_count = 0;
        self.draw_count = 0;
        self.view_count = 0;
        self.whole = 0;
    }

    /// Whether view row `view` may take `regions` more regions of `instances` instances each and `draws` more
    /// draws: asked before a range is planned, so one that does not fit is left whole to the kinds after.
    pub fn fits(&self, view: u32, regions: u32, instances: u32, draws: u32) -> bool {
        let open = self.view_count != 0 && self.views[self.view_count - 1].view == view;
        if !open && (self.view_count == VIEWS_MOST || self.views[..self.view_count].iter().any(|slot| slot.view == view)) {
            return false;
        }
        let records = u64::from(aligned(self.record_count)) + u64::from(regions) * u64::from(aligned(instances));
        records * INSTANCE_WORDS as u64 <= self.records.len() as u64
            && (u64::from(self.item_count) + u64::from(regions) * u64::from(instances)) * ITEM_WORDS as u64
                <= self.items.len() as u64
            && (u64::from(self.region_count) + u64::from(regions)) * REGION_WORDS as u64 <= self.regions.len() as u64
            && (u64::from(self.draw_count) + u64::from(draws)) * ARGS_WORDS as u64 <= self.args.len() as u64
    }

    /// Counts a range that did not fit: drawn whole by the kinds after.
    pub fn leave_whole(&mut self) {
        self.whole += 1;
    }

    /// The ranges of this frame that did not fit.
    pub fn left_whole(&self) -> u32 {
        self.whole
    }

    /// View row `view`'s slot, opened when the view is not the one planned last. A view's ranges are planned one
    /// after the other ([`Self::fits`] refuses a view that comes back).
    pub fn slot(&mut self, view: u32, pass: u32) -> usize {
        if self.view_count == 0 || self.views[self.view_count - 1].view != view {
            self.views[self.view_count] = ViewSlot {
                view,
                pass,
                first_item: self.item_count,
                items: 0,
                first_draw: self.draw_count,
                draws: 0,
            };
            self.view_count += 1;
        }
        self.view_count - 1
    }

    /// A new region with room for `instances` records. Returns its index.
    pub fn region(&mut self, instances: u32) -> u32 {
        let first = aligned(self.record_count);
        self.record_count = first + instances;
        let at = self.region_count as usize * REGION_WORDS;
        self.regions[at..at + REGION_WORDS].copy_from_slice(&[first, 0, 0, 0]);
        self.region_count += 1;
        self.region_count - 1
    }

    /// Adds an instance to region `region` of the view planned: its record, its box this frame and whether it is
    /// where it was the frame before. Returns the record to fill.
    pub fn push(&mut self, region: u32, lo: [f32; 3], hi: [f32; 3], still: bool) -> &mut [u32; INSTANCE_WORDS] {
        let at = region as usize * REGION_WORDS;
        let record = self.regions[at + REGION_FIRST] + self.regions[at + REGION_INSTANCES];
        self.regions[at + REGION_INSTANCES] += 1;
        let item = &mut self.items[self.item_count as usize * ITEM_WORDS..][..ITEM_WORDS];
        for axis in 0..3 {
            item[ITEM_LO + axis] = lo[axis].to_bits();
            item[ITEM_HI + axis] = hi[axis].to_bits();
        }
        item[ITEM_REGION] = region | if still { ITEM_STILL } else { 0 };
        item[ITEM_RECORD] = record;
        self.item_count += 1;
        self.views[self.view_count - 1].items += 1;
        let from = record as usize * INSTANCE_WORDS;
        (&mut self.records[from..from + INSTANCE_WORDS]).try_into().unwrap()
    }

    /// Adds a draw of region `region` to the view planned: an indexed draw of `index_count` indices from
    /// `first_index`. Returns the byte its arguments start at.
    pub fn draw(&mut self, region: u32, index_count: u32, first_index: u32, base_vertex: i32) -> u32 {
        let at = self.draw_count as usize * ARGS_WORDS;
        let draw = &mut self.args[at..at + ARGS_WORDS];
        draw.fill(0);
        draw[ARGS_INDEX_COUNT] = index_count;
        draw[ARGS_FIRST_INDEX] = first_index;
        draw[ARGS_BASE_VERTEX] = base_vertex as u32;
        draw[ARGS_REGION] = region;
        draw[ARGS_TRIANGLES] = index_count / 3;
        self.draw_count += 1;
        self.views[self.view_count - 1].draws += 1;
        at as u32 * 4
    }

    /// Region `region`'s first record and the instances given so far.
    pub fn region_of(&self, region: u32) -> (u32, u32) {
        let at = region as usize * REGION_WORDS;
        (self.regions[at + REGION_FIRST], self.regions[at + REGION_INSTANCES])
    }

    /// The frame's views, in the order planned.
    pub fn views(&self) -> &[ViewSlot] {
        &self.views[..self.view_count]
    }

    /// The records given, padding included: [`Self::record_count`] records.
    pub fn records(&self) -> &[u32] {
        &self.records[..self.record_count as usize * INSTANCE_WORDS]
    }

    pub fn record_count(&self) -> u32 {
        self.record_count
    }

    pub fn items(&self) -> &[u32] {
        &self.items[..self.item_count as usize * ITEM_WORDS]
    }

    pub fn regions(&self) -> &[u32] {
        &self.regions[..self.region_count as usize * REGION_WORDS]
    }

    /// The draws' arguments, each with no instance: the kernel writes the count.
    pub fn args(&self) -> &[u32] {
        &self.args[..self.draw_count as usize * ARGS_WORDS]
    }

    /// The draws' arguments with every instance given ([`super::twin::keep_all`]): what a frame whose kernel did
    /// not run draws. The arguments stay so until the next frame is planned.
    pub fn args_kept(&mut self) -> &[u32] {
        let draws = self.draw_count as usize * ARGS_WORDS;
        let regions = self.region_count as usize * REGION_WORDS;
        super::twin::keep_all(&mut self.args[..draws], &self.regions[..regions]);
        &self.args[..draws]
    }

    pub fn draw_count(&self) -> u32 {
        self.draw_count
    }
}
