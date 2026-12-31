//! The frame's table of kinds, with its casters drawn into the pages (CM4, task D8b3a).
//!
//! The maps are a kind like any other, and a kind sees nothing of the table it stands in; but their raster draws every
//! kind's casters, with every kind's chunks. So the frame is drawn with [`Paged`] over the table: the table itself in
//! every way but two. Before the maps' passes are declared the casters are planned through all the kinds, and the
//! pipelines of the page raster are composed with their chunks. A table drawn without it has the maps' pages and
//! nothing that draws them, as one without the maps' kind has neither.

use alloc::string::String;
use core::any::Any;
use core::fmt;

use render_abi::Capacities;
use render_device::{ComputePipelineDesc, Device, RenderPipelineDesc, ShaderId};
use render_shader::kind::Hooks;

use super::raster::Raster;
use super::VirtualShadows;
use crate::gpu::Label;
use crate::graph::GraphState;
use crate::passes::kinds::{
    And, CasterPlan, DataLayout, DrawTextures, End, HostBuffer, Kind, Kinds, Owners, Range, Run, Setup, StreamLayout,
    ViewPlan,
};
use crate::passes::CoreFrame;
use crate::pipeline::keys::Pass;
use crate::{FrameContext, Status};

/// A table of kinds, asked for the one of a type: the maps, or a kind whose casters are its own to list.
pub trait Holds {
    fn held<K: 'static>(&self) -> Option<&K>;
    fn held_mut<K: 'static>(&mut self) -> Option<&mut K>;
}

impl Holds for End {
    fn held<K: 'static>(&self) -> Option<&K> {
        None
    }

    fn held_mut<K: 'static>(&mut self) -> Option<&mut K> {
        None
    }
}

impl<This: Kind + 'static, Rest: Holds> Holds for And<This, Rest> {
    fn held<K: 'static>(&self) -> Option<&K> {
        (&self.0 as &dyn Any).downcast_ref().or_else(|| self.1.held())
    }

    fn held_mut<K: 'static>(&mut self) -> Option<&mut K> {
        (&mut self.0 as &mut dyn Any).downcast_mut().or_else(|| self.1.held_mut())
    }
}

/// See the module's notes.
#[derive(Debug)]
pub struct Paged<'a, T>(pub &'a mut T);

impl<T: Kinds + Holds> Paged<'_, T> {
    /// The raster, where `key` is one of its pipelines'.
    fn raster(&self, key: u32) -> Option<&Raster> {
        self.0.held::<VirtualShadows>().map(|maps| &maps.raster).filter(|_| Raster::owns(key))
    }
}

impl<T: Kinds + Holds> Kinds for Paged<'_, T> {
    const COUNT: usize = T::COUNT;

    fn reserve(&mut self, capacities: &Capacities) -> bool {
        self.0.reserve(capacities)
    }

    fn passes_wanted(&self, before: Pass, graph: &GraphState, frame: &FrameContext) -> usize {
        self.0.passes_wanted(before, graph, frame)
    }

    fn setup(&mut self, base: usize, before: Pass, setup: &mut Setup<'_>, owners: &mut Owners) {
        if before == VirtualShadows::BEFORE {
            // the plan is made through the whole table, so it is out of it meanwhile
            if let Some(mut plan) = self.0.held_mut().map(VirtualShadows::take_plan) {
                plan.make(self.0, setup.frame, setup.graph);
                if let Some(maps) = self.0.held_mut::<VirtualShadows>() {
                    maps.give_plan(plan);
                }
            }
        }
        self.0.setup(base, before, setup, owners);
    }

    fn execute<D: Device>(&mut self, at: usize, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        self.0.execute(at, run, frame)
    }

    fn range_draws(&mut self, range: &Range, plan: &mut ViewPlan<'_>) -> bool {
        self.0.range_draws(range, plan)
    }

    fn view_draws(&mut self, plan: &mut ViewPlan<'_>) {
        self.0.view_draws(plan);
    }

    fn caster_range_draws(&mut self, range: &Range, plan: &mut CasterPlan<'_>) -> bool {
        self.0.caster_range_draws(range, plan)
    }

    fn caster_draws(&mut self, plan: &mut CasterPlan<'_>) {
        self.0.caster_draws(plan);
    }

    fn hooks(&self, key: u8) -> Hooks {
        self.0.hooks(key)
    }

    fn shaders(&self) -> render_shader::frame::Shaders<'_> {
        self.0.shaders()
    }

    fn host_buffers(&self) -> &[HostBuffer] {
        self.0.host_buffers()
    }

    fn refuse(&mut self, count: u32, what: fmt::Arguments<'_>) {
        self.0.refuse(count, what);
    }

    fn stream_layout(&self, key: u8, streams: u16) -> StreamLayout {
        self.0.stream_layout(key, streams)
    }

    fn each_data(&self, each: &mut impl FnMut(u8, DataLayout)) {
        self.0.each_data(each);
    }

    fn each_draw_textures(&self, each: &mut impl FnMut(u8, DrawTextures)) {
        self.0.each_draw_textures(each);
    }

    fn owns(&self, range: u8) -> bool {
        self.0.owns(range)
    }

    fn pipeline_module_key(&self, key: u32) -> u64 {
        match self.raster(key) {
            Some(raster) => raster.module_key(key, self.0),
            None => self.0.pipeline_module_key(key),
        }
    }

    fn pipeline_module_text(&self, key: u32, text: &mut String) -> bool {
        match self.raster(key) {
            Some(raster) => raster.module_text(key, text, self.0),
            None => self.0.pipeline_module_text(key, text),
        }
    }

    fn pipeline_label(&self, key: u32) -> Label<'_> {
        match self.raster(key) {
            Some(raster) => raster.label_of(key),
            None => self.0.pipeline_label(key),
        }
    }

    fn pipeline_describe<R>(&self, key: u32, shader: ShaderId, make: impl FnOnce(&RenderPipelineDesc<'_>) -> R) -> R {
        match self.raster(key) {
            Some(raster) => raster.describe(key, shader, self.0, make),
            None => self.0.pipeline_describe(key, shader, make),
        }
    }

    fn pipeline_is_compute(&self, key: u32) -> bool {
        self.0.pipeline_is_compute(key)
    }

    fn pipeline_describe_compute<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&ComputePipelineDesc<'_>) -> R,
    ) -> Option<R> {
        self.0.pipeline_describe_compute(key, shader, make)
    }
}
