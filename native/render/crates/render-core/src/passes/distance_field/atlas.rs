//! Which mesh fields are in the atlas, and where (`src/engine/render/distanceField/atlas.ts`, ADR 0784 §2): the
//! decisions are the TypeScript's, held by `native/render/testdata/distance_field/atlas.vectors.txt`.
//!
//! - **Pages** are cubes of 256³ bytes. Boxes are placed on shelves: a page is cut into slabs along z, a slab into
//!   shelves along y, a shelf filled along x.
//! - **Residency.** A mesh with an instance near the camera is whole: its level 0 and its mip of half the resolution.
//!   Past the budget, or the pages' room, the farthest meshes drop to their mip; once all are there the farthest drop
//!   out. A box that finds no room has every page packed anew, once a frame at most and only in a frame that may.
//!
//! **What differs from the TypeScript: when the bytes go.** There every box placed is uploaded that frame, so a level's
//! first frame uploads all its meshes at once. Here a frame uploads [`UPLOAD_BYTES`] at most (Unreal's
//! `r.DistanceFields.TextureUploadLimitKBytes`, 8192), one box at least: the mips first, then the level 0s, each nearest
//! first, so a mesh is coarse for a while before it is missing for one. A mesh's row names a level only once its bytes
//! are there ([`Atlas::take`]). A frame that packed the pages anew uploads all of what moved: the boxes' old places are
//! written over, and a field that waited would be a hole in what was whole.

use alloc::vec::Vec;

use crate::kernels::field::layout::{self, field_entry, field_entry_flags};

/// Texels a side of a page.
pub const PAGE_SIZE: u32 = layout::ATLAS_PAGE_SIZE;
/// Bytes uploaded a frame at most, in a frame that packs nothing anew.
pub const UPLOAD_BYTES: u64 = 8192 * 1024;
const NONE: u32 = layout::NONE;

/// The kernels' row of a mesh (`layout::field_entry`).
pub type Entry = [u32; field_entry::WORDS as usize];

/// A field's measures.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct FieldBox {
    /// Its minimum corner, mesh space.
    pub min: [f32; 3],
    /// Level 0's voxel, mesh units.
    pub voxel: f32,
    /// Level 0's voxels an axis.
    pub dims: [u32; 3],
}

impl FieldBox {
    /// A level's voxels an axis: 0 the whole field, 1 the mip.
    pub fn level(&self, level: usize) -> [u32; 3] {
        match level {
            0 => self.dims,
            _ => self.dims.map(|d| d.div_ceil(2)),
        }
    }

    /// A level's bytes.
    pub fn bytes(&self, level: usize) -> u64 {
        self.level(level).iter().map(|&d| u64::from(d)).product()
    }
}

/// What of a mesh has a place.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Residency {
    #[default]
    Out,
    Mip,
    Whole,
}

/// A box of the atlas to write.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Upload {
    pub mesh: u32,
    /// 0: the whole field, 1: its mip.
    pub level: u8,
    pub page: u32,
    pub texel: [u32; 3],
    pub dims: [u32; 3],
}

#[derive(Clone, Copy, Debug)]
struct Place {
    page: u32,
    texel: [u32; 3],
}

#[derive(Debug)]
struct Shelf {
    y: u32,
    height: u32,
    /// The next free x.
    end: u32,
    boxes: u32,
}

#[derive(Debug)]
struct Slab {
    z: u32,
    depth: u32,
    /// The next free y.
    end: u32,
    shelves: Vec<Shelf>,
}

#[derive(Debug, Default)]
struct Page {
    slabs: Vec<Slab>,
    /// The next free z.
    end: u32,
}

impl Page {
    fn place(&mut self, [w, h, d]: [u32; 3]) -> Option<[u32; 3]> {
        for slab in self.slabs.iter_mut().filter(|slab| slab.depth >= d) {
            let fits = |shelf: &&mut Shelf| {
                shelf.height >= h
                    && shelf.end + w <= PAGE_SIZE
                    && (shelf.boxes > 0 || shelf.height <= h * 2)
            };
            if let Some(shelf) = slab.shelves.iter_mut().find(fits) {
                let x = shelf.end;
                shelf.end += w;
                shelf.boxes += 1;
                return Some([x, shelf.y, slab.z]);
            }
            if slab.end + h <= PAGE_SIZE {
                let y = slab.end;
                slab.end += h;
                slab.shelves.push(shelf_at(y, [w, h]));
                return Some([0, y, slab.z]);
            }
        }
        if self.end + d > PAGE_SIZE {
            return None;
        }
        let z = self.end;
        self.end += d;
        self.slabs.push(Slab {
            z,
            depth: d,
            end: h,
            shelves: Vec::from([shelf_at(0, [w, h])]),
        });
        Some([0, 0, z])
    }

    /// A box leaves: its shelf is empty again with its last box, and what is empty at the end of its slab and of the
    /// page gives its room back.
    fn free(&mut self, [_, y, z]: [u32; 3]) {
        let Some(slab) = self.slabs.iter_mut().find(|slab| slab.z == z) else {
            return;
        };
        let Some(shelf) = slab.shelves.iter_mut().find(|shelf| shelf.y == y) else {
            return;
        };
        shelf.boxes -= 1;
        if shelf.boxes > 0 {
            return;
        }
        shelf.end = 0;
        while let Some(last) = slab.shelves.pop_if(|shelf| shelf.boxes == 0) {
            slab.end = last.y;
        }
        while let Some(last) = self.slabs.pop_if(|slab| slab.shelves.is_empty()) {
            self.end = last.z;
        }
    }
}

fn shelf_at(y: u32, [w, height]: [u32; 2]) -> Shelf {
    Shelf {
        y,
        height,
        end: w,
        boxes: 1,
    }
}

#[derive(Clone, Copy, Debug, Default)]
struct Mesh {
    field: Option<FieldBox>,
    instances: u32,
    distance: f32,
    residency: Residency,
    wanted: Residency,
    places: [Option<Place>; 2],
    /// Which levels' bytes are in their place.
    here: [bool; 2],
    changed: bool,
    /// Counts the fields it was given.
    version: u32,
}

impl Mesh {
    fn bytes(&self, residency: Residency) -> u64 {
        let field = self.field.unwrap_or_default();
        match residency {
            Residency::Out => 0,
            Residency::Mip => field.bytes(1),
            Residency::Whole => field.bytes(0) + field.bytes(1),
        }
    }
}

/// What the atlas holds.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Counts {
    /// Bytes with a place.
    pub bytes: u64,
    /// Meshes the budget holds at their mip.
    pub at_mip: u32,
    /// Meshes with an instance near and no place.
    pub dropped: u32,
    /// Times every page was packed anew, ever.
    pub repacks: u32,
    /// Boxes whose bytes are not there yet.
    pub waiting: u32,
}

/// The atlas, by the scene's mesh rows.
#[derive(Debug, Default)]
pub struct Atlas {
    pages: Vec<Page>,
    budget: u64,
    meshes: Vec<Mesh>,
    order: Vec<u32>,
    changed: Vec<u32>,
    queue: Vec<(u8, u32)>,
    counts: Counts,
    /// The pages were packed anew since the last [`Self::take`].
    moved: bool,
}

impl Atlas {
    /// An atlas of `pages` pages, whose fields take `budget` bytes at most. Every field given stays given.
    pub fn start(&mut self, pages: usize, budget: u64) {
        self.pages.clear();
        self.pages.resize_with(pages, Page::default);
        let page = u64::from(PAGE_SIZE).pow(3);
        self.budget = budget.min(pages as u64 * page);
        self.counts = Counts::default();
        self.moved = false;
        for mesh in 0..self.meshes.len() {
            let held = &mut self.meshes[mesh];
            held.residency = Residency::Out;
            held.places = [None; 2];
            held.here = [false; 2];
            self.mark(mesh);
        }
    }

    /// Makes room for mesh rows up to `rows` (excluded).
    pub fn reserve(&mut self, rows: usize) {
        if rows > self.meshes.len() {
            self.meshes.resize(rows, Mesh::default());
        }
    }

    /// Mesh rows known.
    pub fn len(&self) -> usize {
        self.meshes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.meshes.is_empty()
    }

    /// `mesh`'s field, or none.
    pub fn field(&self, mesh: usize) -> Option<&FieldBox> {
        self.meshes.get(mesh)?.field.as_ref()
    }

    /// Steps whenever `mesh` is given a field, or loses it.
    pub fn version(&self, mesh: usize) -> u32 {
        self.meshes.get(mesh).map_or(0, |mesh| mesh.version)
    }

    pub fn residency(&self, mesh: usize) -> Residency {
        self.meshes
            .get(mesh)
            .map_or(Residency::Out, |mesh| mesh.residency)
    }

    pub fn counts(&self) -> Counts {
        self.counts
    }

    /// `mesh` has this field now, or none. One it had leaves its place.
    pub fn set(&mut self, mesh: usize, field: Option<FieldBox>) {
        self.reserve(mesh + 1);
        if self.meshes[mesh].field.is_some() {
            self.reside(mesh, Residency::Out);
        }
        self.meshes[mesh] = Mesh {
            field,
            distance: f32::INFINITY,
            changed: self.meshes[mesh].changed,
            version: self.meshes[mesh].version.wrapping_add(1),
            ..Mesh::default()
        };
        self.mark(mesh);
    }

    /// The instances of `mesh` near the camera, and the nearest's distance.
    pub fn want(&mut self, mesh: usize, instances: u32, distance: f32) {
        self.meshes[mesh].instances = instances;
        self.meshes[mesh].distance = distance;
    }

    /// The frame's residency from what [`Self::want`] said. `pack`: a box that finds no room may have every page packed
    /// anew, which uploads all of them again; without, its mesh keeps its mip, or nothing, until a frame that may.
    pub fn update(&mut self, pack: bool) {
        let mut order = core::mem::take(&mut self.order);
        order.clear();
        for mesh in 0..self.meshes.len() {
            if self.meshes[mesh].field.is_none() {
                continue;
            }
            match self.meshes[mesh].instances {
                0 => drop(self.reside(mesh, Residency::Out)),
                _ => order.push(mesh as u32),
            }
        }
        let distance = |mesh: u32| self.meshes[mesh as usize].distance;
        order.sort_unstable_by(|&a, &b| distance(a).total_cmp(&distance(b)).then(a.cmp(&b)));
        // The budget: everything whole, then from the farthest to their mips, then out, until it fits.
        let mut total = 0;
        for &mesh in &order {
            let mesh = &mut self.meshes[mesh as usize];
            mesh.wanted = Residency::Whole;
            total += mesh.bytes(Residency::Whole);
        }
        for to in [Residency::Mip, Residency::Out] {
            for &mesh in order.iter().rev() {
                if total <= self.budget {
                    break;
                }
                let mesh = &mut self.meshes[mesh as usize];
                total -= mesh.bytes(mesh.wanted) - mesh.bytes(to);
                mesh.wanted = to;
            }
        }
        // What drops makes room for what comes.
        for &mesh in &order {
            let Mesh {
                wanted, residency, ..
            } = self.meshes[mesh as usize];
            if wanted < residency {
                self.reside(mesh as usize, wanted);
            }
        }
        let mut packed = false;
        for &mesh in &order {
            let mesh = mesh as usize;
            let wanted = self.meshes[mesh].wanted;
            if self.meshes[mesh].residency >= wanted || self.reside(mesh, wanted) {
                continue;
            }
            if pack && !packed {
                packed = true;
                self.pack(&order);
                if self.meshes[mesh].residency >= wanted || self.reside(mesh, wanted) {
                    continue;
                }
            }
            if wanted == Residency::Whole && self.meshes[mesh].residency != Residency::Mip {
                self.reside(mesh, Residency::Mip);
            }
        }
        let count = |r| order.iter().filter(|&&m| self.residency(m as usize) == r).count() as u32;
        (self.counts.at_mip, self.counts.dropped) = (count(Residency::Mip), count(Residency::Out));
        self.order = order;
    }

    /// The boxes to write this frame, of the pages of `made` (a bit each), into `out`: `budget` bytes at most, one at
    /// least, and all of them after the pages were packed anew. From here on their meshes' rows name them.
    pub fn take(&mut self, budget: u64, made: u32, out: &mut Vec<Upload>) {
        out.clear();
        if self.counts.waiting == 0 {
            return;
        }
        let mut queue = core::mem::take(&mut self.queue);
        queue.clear();
        for (at, mesh) in self.meshes.iter().enumerate() {
            for level in 0..2 {
                let ready = mesh.places[level].is_some_and(|place| made >> place.page & 1 != 0);
                if ready && !mesh.here[level] {
                    queue.push((level as u8, at as u32));
                }
            }
        }
        let distance = |mesh: u32| self.meshes[mesh as usize].distance;
        queue.sort_unstable_by(|a, b| {
            let nearer = distance(a.1).total_cmp(&distance(b.1));
            b.0.cmp(&a.0).then(nearer).then(a.1.cmp(&b.1))
        });
        let whole = core::mem::replace(&mut self.moved, false);
        let mut left = if whole { u64::MAX } else { budget };
        for &(level, at) in &queue {
            let mesh = &mut self.meshes[at as usize];
            let (Some(field), Some(place)) = (mesh.field, mesh.places[usize::from(level)]) else {
                continue;
            };
            let bytes = field.bytes(usize::from(level));
            if bytes > left && !out.is_empty() {
                break;
            }
            left = left.saturating_sub(bytes);
            mesh.here[usize::from(level)] = true;
            self.counts.waiting -= 1;
            self.mark(at as usize);
            out.push(Upload {
                mesh: at,
                level,
                page: place.page,
                texel: place.texel,
                dims: field.level(usize::from(level)),
            });
        }
        self.queue = queue;
    }

    /// The pages something has a place in, a bit each.
    pub fn pages_used(&self) -> u32 {
        let bits = self.pages.iter().enumerate();
        bits.fold(0, |bits, (n, page)| bits | u32::from(page.end > 0) << n)
    }

    /// The pages hold nothing of what was written to them (a device that was lost).
    pub fn forget(&mut self) {
        self.counts.waiting = 0;
        for mesh in 0..self.meshes.len() {
            let held = &mut self.meshes[mesh];
            held.here = [false; 2];
            self.counts.waiting += held.places.iter().flatten().count() as u32;
            if held.field.is_some() {
                self.mark(mesh);
            }
        }
    }

    /// Meshes whose row changed since [`Self::changes_taken`].
    pub fn changed(&self) -> &[u32] {
        &self.changed
    }

    pub fn changes_taken(&mut self) {
        for &mesh in &self.changed {
            self.meshes[mesh as usize].changed = false;
        }
        self.changed.clear();
    }

    /// `mesh`'s row for the kernels: the levels whose bytes are in their place. Zeros for no field.
    pub fn entry(&self, mesh: usize) -> Entry {
        let mut words = Entry::default();
        let Some(held) = self.meshes.get(mesh) else {
            return words;
        };
        let Some(field) = held.field else {
            return words;
        };
        for a in 0..3 {
            words[field_entry::LOCAL_MIN as usize + a] = field.min[a].to_bits();
            words[field_entry::DIMS as usize + a] = field.dims[a];
        }
        words[field_entry::VOXEL as usize] = field.voxel.to_bits();
        let of = [
            (field_entry::PAGE, field_entry::TEXEL),
            (field_entry::MIP_PAGE, field_entry::MIP_TEXEL),
        ];
        let here = |level: usize| held.places[level].filter(|_| held.here[level]);
        for (level, (page, texel)) in of.into_iter().enumerate() {
            words[page as usize] = NONE;
            if let Some(place) = here(level) {
                words[page as usize] = place.page;
                words[texel as usize..texel as usize + 3].copy_from_slice(&place.texel);
            }
        }
        words[field_entry::FLAGS as usize] = match (here(0), here(1)) {
            (Some(_), _) => field_entry_flags::RESIDENT,
            (None, Some(_)) => field_entry_flags::MIP_ONLY,
            (None, None) => 0,
        };
        words
    }

    fn mark(&mut self, mesh: usize) {
        if !core::mem::replace(&mut self.meshes[mesh].changed, true) {
            self.changed.push(mesh as u32);
        }
    }

    fn place(&mut self, mesh: usize, level: usize) -> bool {
        let dims = self.meshes[mesh].field.unwrap_or_default().level(level);
        if dims.iter().any(|&d| d > PAGE_SIZE) {
            return false;
        }
        let places = self.pages.iter_mut().map(|page| page.place(dims)).enumerate();
        let mut found = places.filter_map(|(page, texel)| Some((page as u32, texel?)));
        let Some((page, texel)) = found.next() else {
            return false;
        };
        self.meshes[mesh].places[level] = Some(Place { page, texel });
        self.counts.waiting += 1;
        true
    }

    fn free(&mut self, mesh: usize, level: usize) {
        let held = &mut self.meshes[mesh];
        let here = core::mem::replace(&mut held.here[level], false);
        if let Some(place) = held.places[level].take() {
            self.counts.waiting -= u32::from(!here);
            if let Some(page) = self.pages.get_mut(place.page as usize) {
                page.free(place.texel);
            }
        }
    }

    /// Gives `mesh` the places of `to`, or takes them; false, and nothing changed, when a box finds no room.
    fn reside(&mut self, mesh: usize, to: Residency) -> bool {
        let from = self.meshes[mesh].residency;
        if from == to {
            return true;
        }
        let wants = [to == Residency::Whole, to != Residency::Out];
        let has = self.meshes[mesh].places.map(|place| place.is_some());
        // The larger box first, which the shelves favour.
        if wants[0] && !has[0] && !self.place(mesh, 0) {
            return false;
        }
        if wants[1] && !has[1] && !self.place(mesh, 1) {
            if !has[0] {
                self.free(mesh, 0);
            }
            return false;
        }
        for level in 0..2 {
            if !wants[level] {
                self.free(mesh, level);
            }
        }
        let held = &mut self.meshes[mesh];
        self.counts.bytes = self.counts.bytes + held.bytes(to) - held.bytes(from);
        held.residency = to;
        self.mark(mesh);
        true
    }

    /// Every page anew: the boxes placed again, nearest first, all to be written again.
    fn pack(&mut self, order: &[u32]) {
        self.counts.repacks += 1;
        self.moved = true;
        for page in &mut self.pages {
            page.slabs.clear();
            page.end = 0;
        }
        self.counts.waiting = 0;
        self.counts.bytes = 0;
        for mesh in 0..self.meshes.len() {
            let held = &mut self.meshes[mesh];
            if held.residency != Residency::Out {
                held.residency = Residency::Out;
                held.places = [None; 2];
                held.here = [false; 2];
                self.mark(mesh);
            }
        }
        for &mesh in order {
            let mesh = mesh as usize;
            let wanted = self.meshes[mesh].wanted;
            if wanted != Residency::Out && !self.reside(mesh, wanted) && wanted == Residency::Whole {
                self.reside(mesh, Residency::Mip);
            }
        }
    }
}
