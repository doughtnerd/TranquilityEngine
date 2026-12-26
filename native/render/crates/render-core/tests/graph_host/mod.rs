//! What the frame graph's tests (task D1) share: the core's graph state driven as `passes::execute_core_frame` drives
//! it (the GPU context's frame, `graph::begin`, the passes' declarations, `graph::compile`, each running pass's
//! render pass on its targets, the context's collect, the device's frame end), on the null device.

#![allow(dead_code)]

use render_core::gpu::{self, GpuState, KEEP_FRAMES};
use render_core::graph::{self, GraphState};
use render_core::{Capacities, FrameContext, Status};
use render_device::{Device, RenderPassDesc};
use render_null::{MadeKind, NullDevice};

fn clock() -> u64 {
    0
}

/// What the core keeps across frames for the graph.
pub struct Host {
    pub graph: GraphState,
    pub gpu: GpuState,
    pub frame: FrameContext,
}

impl Host {
    pub fn new(width: u32, height: u32) -> Self {
        let mut host = Host {
            graph: GraphState::default(),
            gpu: GpuState::default(),
            frame: FrameContext::new(clock),
        };
        assert!(graph::reserve(&mut host.graph, &Capacities::default()).is_ok());
        assert!(gpu::reserve(&mut host.gpu, &Capacities::default()).is_ok());
        host.graph.set_surface_size(width, height);
        host
    }

    /// The first half of a frame: the GPU context's frame, then the graph's begin, `setup`, compile.
    pub fn compile<D: Device, R>(
        &mut self,
        device: &mut D,
        setup: impl FnOnce(&mut GraphState) -> R,
    ) -> (Status, R) {
        gpu::run(&mut self.gpu, &mut self.frame);
        graph::begin(&mut self.graph, &self.frame);
        let passes = setup(&mut self.graph);
        let status = graph::compile(
            &mut self.graph,
            &mut self.frame,
            &mut self.gpu.context,
            device,
        );
        (status, passes)
    }

    /// The second half: each running pass with an attachment begins and ends a render pass on its targets, labelled
    /// with its name; then the context's collect and the device's frame end.
    pub fn execute<D: Device>(&mut self, device: &mut D) {
        for (pass, name) in self.graph.order() {
            let targets = self.graph.targets(pass).unwrap();
            if targets.colour.is_empty() && targets.depth.is_none() {
                continue;
            }
            let encoder = device.encoder_begin(name).unwrap();
            device
                .render_pass(
                    encoder,
                    &RenderPassDesc {
                        label: name,
                        color: targets.colour,
                        depth: targets.depth,
                        timestamp: None,
                    },
                    &[],
                    &[],
                )
                .unwrap();
            device.submit(encoder).unwrap();
        }
        self.gpu.context.collect(device, KEEP_FRAMES);
        device.frame_end().unwrap();
    }

    /// A whole frame of `setup`'s passes; its compile must succeed.
    pub fn frame<D: Device, R>(
        &mut self,
        device: &mut D,
        setup: impl FnOnce(&mut GraphState) -> R,
    ) -> R {
        let (status, passes) = self.compile(device, setup);
        assert_eq!(status, Status::Ok, "{:?}", self.graph.error());
        self.execute(device);
        passes
    }
}

/// The textures `device` has made, live or not.
pub fn textures_made(device: &NullDevice) -> usize {
    device.log().made_of(MadeKind::Texture).count()
}

/// The textures `device` has made under `label`.
pub fn made_named(device: &NullDevice, label: &str) -> usize {
    device
        .log()
        .made_of(MadeKind::Texture)
        .filter(|made| made.label == label)
        .count()
}

/// A graph target's label.
pub fn label(pass: &str, name: &str) -> String {
    format!("{pass}/{}/{name}", graph::TARGET_FEATURE)
}
