//! What a lookup of the pages themselves reads (CM4, task D8b3b; `render/vsm/receiver.ts`; `lighting/pages.wgsl`): the
//! `ShadowPages` uniform of the lighting group ([`render_shader::lighting::pages`]), filled here.
//!
//! **Who looks the pages up**: whatever the masks do not hold. They are of a view's nearest opaque surfaces, so not of a
//! blended surface, of a froxel of the fog, of a probe's face or of a mirror. Each such lookup is one bilinear compare in the
//! page its footprint asks for, or in the first coarser one that is there: the coarse pages of every map always are, so the
//! walk ends. Unreal reads its pages the same way for its translucent surfaces and its fog.
//!
//! **A face and a mirror mark nothing**, and read what the cameras asked for. Unreal's scene captures mark for themselves, in
//! maps of their own; a second set of the sun's levels is 18.6 MB of page table and a pool. What it costs in the picture: the
//! sun's shadow in a reflection of what no camera sees is as coarse as the coarse level, 4 to 8 times the camera's texel, and
//! past that level's window there is none.
//!
//! **Two parts.** The rows of the lights and of the maps are the schedule's, written when they changed. The list of the
//! composed pages is what the pages' kernels wrote this frame, so it is copied on the device ([`COPIES`]): a composed page's
//! place is of one frame, and the table still names it in the next.

use alloc::vec::Vec;

use render_device::Device;
use render_shader::lighting::pages::{
    BYTES, COMPOSED, COMPOSED_AT, HEAD_WORDS, ITEMS_AT, LIGHTS, LIGHT_WORDS, LIST_BYTES, MAP_WORDS, NO_SLOT,
};

use super::chains::PAGE_TEXELS;
use super::masks::{SunLook, NORMAL_BIAS};
use super::rows::{Settings, VIEWS};
use super::schedule::Schedule;
use crate::graph::{self, BufferDecl, BufferRange, GraphState, PassId, PassKind, PassWork};
use crate::kernels::vsm::layout::{list, lists, params};
use crate::kernels::vsm::TIERS;
use crate::passes::kinds::Run;
use crate::passes::scene::{bytes_of, fill};
use crate::passes::CoreFrame;
use crate::Status;

/// The buffer, which a frame in which any light reads the pages has.
pub const NAME: &str = "vsm.receivers";
/// The copies of the list: how many pages, and which. A pass each, for they have one destination.
const COPIES: [&str; 2] = ["vsm.composed.count", "vsm.composed.items"];
/// The passes a frame of it declares.
pub const PASSES: usize = 1 + COPIES.len();
/// The words that come from memory.
const WORDS: usize = COMPOSED_AT / 4;
const _: () = assert!(LIGHTS == super::served::LIGHTS && MAP_WORDS == super::maps::ROW);
const _: () = assert!(WORDS == HEAD_WORDS + LIGHTS * LIGHT_WORDS + super::maps::MAPS * MAP_WORDS);

/// The word `at` of what `tier`'s new buffer `name` holds.
fn starts_with(tier: usize, name: &str, at: u32) -> u32 {
    let mut first = 0;
    for run in TIERS[tier].buffer(name).map_or(&[][..], |buffer| buffer.start) {
        let within = u64::from(at) - first;
        if within < run.len() {
            let every = u64::from(run.every.max(1));
            return if within % every == 0 { run.first.wrapping_add(run.step.wrapping_mul((within / every) as u32)) } else { 0 };
        }
        first += run.len();
    }
    0
}

/// The pages a frame composes at most.
fn count_of(settings: &Settings) -> usize {
    usize::from(settings.record.composite_pages).min(COMPOSED)
}

/// The uniform's passes and its words.
#[derive(Debug, Default)]
pub struct Receivers {
    pass: PassId,
    copies: [PassId; COPIES.len()],
    words: Vec<u32>,
    sent: Vec<u32>,
}

impl Receivers {
    pub fn reserve(&mut self) -> bool {
        fill(&mut self.words, WORDS, 0) && fill(&mut self.sent, WORDS, 0)
    }

    pub fn idle(&mut self) {
        (self.pass, self.copies) = (PassId::NONE, [PassId::NONE; COPIES.len()]);
    }

    /// Declares the uniform, after the pages' kernels.
    pub fn declare(&mut self, graph: &mut GraphState, settings: &Settings) {
        let mut pass = graph.add_pass(NAME);
        pass.kind(PassKind::ManyLights).create_buffer(NAME, BufferDecl::new(BYTES as u64).persistent()).upload(NAME);
        self.pass = pass.id();
        // where the list and its items are is fixed when the buffers are made
        let row = lists::COMPOSE * list::WORDS;
        let items = u64::from(starts_with(settings.tier, "vsm.lists", row + list::FIRST)) * 8;
        let count = BufferRange::new(u64::from(row) * 4, LIST_BYTES as u64);
        let items = BufferRange::new(items, count_of(settings) as u64 * 8);
        let parts = [("vsm.lists", count, COMPOSED_AT), ("vsm.items", items, ITEMS_AT)];
        for ((id, name), (from, range, at)) in self.copies.iter_mut().zip(COPIES).zip(parts) {
            let mut pass = graph.add_pass(name);
            pass.kind(PassKind::ManyLights).work(PassWork::Copy).copy_buffer(from, range, NAME, at as u64);
            *id = pass.id();
        }
    }

    /// Writes what changed of the rows, and copies the list.
    pub fn execute<D: Device>(
        &mut self,
        run: &Run<'_>,
        frame: &mut CoreFrame<'_, D>,
        schedule: &Schedule,
        settings: &Settings,
        sun: SunLook,
    ) -> Status {
        if let Some(buffer) = frame.graph.targets(self.pass).filter(|_| run.has(self.pass)).and_then(|pass| pass.buffer(NAME)) {
            self.write(schedule, settings, sun, frame.frame.served.lights());
            if !frame.graph.history_valid(NAME) {
                // (all of it differs)
                self.sent.iter_mut().zip(&self.words).for_each(|(sent, word)| *sent = !word);
            }
            let differs = |(now, was): (&u32, &u32)| now != was;
            if let Some(first) = self.words.iter().zip(&self.sent).position(differs) {
                let end = self.words.iter().zip(&self.sent).rposition(differs).map_or(first, |last| last + 1);
                let bytes = bytes_of(&self.words[first..end]);
                if frame.device.buffer_write(buffer.id, first as u64 * 4, bytes).is_err() {
                    return Status::Device;
                }
                self.sent[first..end].copy_from_slice(&self.words[first..end]);
            }
        }
        for (copy, name) in self.copies.into_iter().zip(COPIES).filter(|&(copy, _)| run.has(copy)) {
            let Ok(encoder) = frame.device.encoder_begin(name) else {
                return Status::Device;
            };
            let copied = graph::copy(frame.graph, copy, frame.device, encoder);
            if frame.device.submit(encoder).is_err() || copied.is_err() {
                return Status::Device;
            }
        }
        Status::Ok
    }

    /// The words of the frame's `served` lights.
    fn write(&mut self, schedule: &Schedule, settings: &Settings, sun: SunLook, served: &[u32]) {
        let (head, rest) = self.words.split_at_mut(HEAD_WORDS);
        let (lights, maps) = rest.split_at_mut(LIGHTS * LIGHT_WORDS);
        // the biases are every view's: the record's and the pool's pressure
        let bias = |at: u32| schedule.view_params(0)[at as usize];
        let table = schedule.maps();
        let record = &settings.record;
        head.copy_from_slice(&[
            if schedule.has_sun() { table.sun_levels() as u32 } else { 0 },
            record.first_level.into(),
            table.coarse().unwrap_or(0),
            0,
            u32::from(record.static_pool_width) / PAGE_TEXELS,
            u32::from(record.composite_pool_width) / PAGE_TEXELS,
            0,
            0,
            bias(params::SUN_BIAS),
            bias(params::LOCAL_BIAS),
            NORMAL_BIAS.to_bits(),
            sun.normal_bias.to_bits(),
        ]);
        maps.copy_from_slice(schedule.map_words());
        lights.fill(0);
        for (row, &id) in lights.chunks_exact_mut(LIGHT_WORDS).zip(served) {
            let maps = table.of(id);
            let slots = (0..VIEWS).map(|view| schedule.slot_of(view, id).map_or(NO_SLOT, |slot| slot as u32) << (8 * view));
            let sphere = maps.map_or([0.0; 4], |maps| maps.sphere);
            row[..4].copy_from_slice(&sphere.map(f32::to_bits));
            row[4..].copy_from_slice(&[
                maps.map_or(0, |maps| maps.first),
                maps.map_or(0, |maps| maps.kind),
                slots.fold(0, |all, slot| all | slot),
                schedule.local(id).map_or(0.0, |local| local.normal_bias).to_bits(),
            ]);
        }
    }
}

/// Whether a pass of the graph's view `view` binds the pages where the lights' own maps and their records stand
/// (`render_shader::lighting::bind`), of a frame whose passes so far are `graph`'s.
///
/// A view with masks reads the pages through them, so where the frame has lights with maps of their own it keeps theirs:
/// more suns than one, or more lights than have slots. A view without masks reads the pages, for the frame's main lights are
/// there, and the lights with a map of their own light it without a shadow (`light_shadow`).
pub fn pages_of(graph: &GraphState, view: u16) -> bool {
    use crate::graph::names;
    let own = [names::SHADOW_CASCADES, names::SHADOW_SPOT, names::SHADOW_POINT].iter().any(|name| graph.created(name));
    graph.created(NAME) && (!own || !super::masks_view(graph, view))
}
