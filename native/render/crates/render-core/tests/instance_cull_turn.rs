//! A camera that turns over many culled ranges asks the device for a bind group only for a region that starts where
//! none started before (task F25c, ruling R148; `passes/scene.rs` `region_of`, `gpu::GpuContext::bind_group_kept`).
//!
//! The scene: 600 batches the GPU culls, of 1 to 37 cubes each, on a ring about the camera; the camera sees 120°
//! of it and turns a degree a frame for 90 frames, so a frame has more than 200 culled ranges, a region each, and
//! nearly every region starts somewhere else than the frame before (a batch's instances leave at one edge and
//! others come at the other, and the regions are packed back to back).
//!
//! What is held, frame by frame of the turn:
//! - the device is asked for exactly one group for each region whose first record no region of the same buffer
//!   started at before, and for no other (so for none, in a frame whose regions all start where regions started);
//! - the frame allocates nothing of the core's (the cache has the groups' share from `gpu::reserve`: no frame grows
//!   it), counted as `instance_cull_allocations.rs` counts;
//! - the cache holds no more groups for the regions than the buffer has places a region can start at.
//!
//! The test prints the turn's numbers (`--nocapture`): the groups asked of the device a frame, the most the cache
//! held, and the regions a frame.

mod gbuffer_host;
mod kinds_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::collections::{HashMap, HashSet};

use gbuffer_host::{common, BATCH, IN_DEVICE};
use kinds_host::{cube_at, Scene};
use render_abi::tables::{batch_flags, frame_flags};
use render_abi::{Batch, Capacities};
use render_core::instance_cull::layout::*;
use render_core::instance_cull::{kind_of, CULLED};
use render_core::passes::kinds::{BuiltIn, Kinds};
use render_core::Status;
use render_null::MadeKind;

thread_local! {
    static ALLOCATIONS: Cell<u64> = const { Cell::new(0) };
}

struct Counting;

fn count() {
    if !IN_DEVICE.try_with(Cell::get).unwrap_or(true) {
        let _ = ALLOCATIONS.try_with(|n| n.set(n.get() + 1));
    }
}

// SAFETY: every call goes to the system allocator unchanged.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        count();
        System.alloc(layout)
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        count();
        System.alloc_zeroed(layout)
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        count();
        System.realloc(ptr, layout, new_size)
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        System.dealloc(ptr, layout)
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

fn allocations(body: impl FnOnce()) -> u64 {
    let before = ALLOCATIONS.with(Cell::get);
    body();
    ALLOCATIONS.with(Cell::get) - before
}

/// The batches on the ring, the degrees between two batches' first cubes and between two cubes of a batch, and
/// half of what the camera sees.
const BATCHES: usize = 600;
const BATCH_STEP: f32 = 0.6;
const CUBE_STEP: f32 = 1.2;
const HALF_VIEW: f32 = 60.0;
/// The frames of the turn, a degree each.
const TURN: usize = 90;
/// The label the scene passes make an instances' group under.
const GROUP: &str = "gbuffer/instances/kind";

/// The cubes of batch `batch`: 1 to 37, in no order of size along the ring.
fn cubes_of(batch: usize) -> usize {
    1 + (batch * 7) % 37
}

/// The planes of a camera at the origin that looks `yaw` degrees from +Z about Y and sees [`HALF_VIEW`] degrees to
/// each side: two planes through the origin (a point at angle `a` is kept when `yaw - half <= a <= yaw + half`),
/// and four that keep everything.
fn planes(yaw: f32) -> [f32; 24] {
    let (low, high) = ((yaw - HALF_VIEW).to_radians(), (yaw + HALF_VIEW).to_radians());
    let mut planes = [0.0; 24];
    // sin(a - low) >= 0 and sin(high - a) >= 0, for the point (sin a, 0, cos a)
    planes[..4].copy_from_slice(&[low.cos(), 0.0, -low.sin(), 0.0]);
    planes[4..8].copy_from_slice(&[-high.cos(), 0.0, high.sin(), 0.0]);
    planes
}

/// What a frame of the turn did.
struct Turned {
    /// Groups the device was asked for, for instances.
    groups: usize,
    /// The regions' first records, and the buffer they are regions of.
    starts: Vec<u32>,
    buffer: u32,
    /// The instances of the smallest and the largest region.
    sizes: (u32, u32),
    /// Allocations of the core's in the frame's plan and execution.
    allocations: u64,
    /// Groups the cache held when the frame was planned.
    held: u32,
}

fn frame(scene: &mut Scene, kinds: &mut BuiltIn, yaw: f32) -> Turned {
    scene.device.inner.take_log();
    scene.device.take_writes();
    scene.device.take();
    scene.host.views[0].planes = planes(yaw);
    scene.begin();
    scene.host.core.frame.settings.flags |= frame_flags::GPU_CULLING;
    let mut status = Status::NotReady;
    let allocations = allocations(|| {
        scene.host.plan();
        status = scene.execute(kinds);
    });
    assert_eq!(status, Status::Ok, "{:?}", scene.host.core.graph.error());
    let log = scene.device.inner.take_log();
    let groups = log.made_of(MadeKind::BindGroup).filter(|made| made.label == GROUP).count();
    let regions = kind_of(kinds).plan().regions();
    let starts: Vec<u32> = regions.chunks_exact(REGION_WORDS).map(|region| region[REGION_FIRST]).collect();
    let counts = regions.chunks_exact(REGION_WORDS).map(|region| region[REGION_INSTANCES]);
    let sizes = (counts.clone().min().unwrap_or(0), counts.max().unwrap_or(0));
    let buffer = scene.host.core.graph.buffer(CULLED).map_or(0, |buffer| buffer.id.0);
    Turned {
        groups,
        starts,
        buffer,
        sizes,
        allocations,
        held: scene.host.core.frame.gpu.bind_groups,
    }
}

#[test]
fn a_turning_camera_asks_for_a_group_only_where_no_region_started_before() {
    let mut scene = Scene::new();
    let mut kinds = BuiltIn::default();
    assert!(kinds.reserve(&scene.host.capacities));
    scene.end(&mut kinds);

    // room for the ring, then the ring: batches of the scene's cube and material, each the GPU's to cull
    let drawables: usize = (0..BATCHES).map(cubes_of).sum();
    scene.host.capacities = Capacities {
        drawables: scene.host.capacities.drawables + drawables as u32,
        batches: scene.host.capacities.batches + BATCHES as u32,
        submeshes: scene.host.capacities.submeshes + BATCHES as u32,
        instances: 16_384,
        ranges: 2_048,
        log_rows: 32_768,
        ..scene.host.capacities
    };
    assert!(kinds.reserve(&scene.host.capacities));
    scene.begin();
    let log_rows = scene.host.capacities.log_rows;
    let flags = batch_flags::LIVE | batch_flags::THIN | batch_flags::GPU_CULLED;
    for batch in 0..BATCHES {
        let handle = scene.host.batch(scene.made.first.1, scene.made.material_handle);
        common::write(&mut scene.host.core, BATCH, Batch::flags.index(), common::row(handle), flags, 1, log_rows);
        for cube in 0..cubes_of(batch) {
            let angle = (batch as f32 * BATCH_STEP + cube as f32 * CUBE_STEP).to_radians();
            let radius = 10.0 + (batch % 5) as f32;
            scene.host.drawable(handle, cube_at([radius * angle.sin(), 0.0, radius * angle.cos()], 0.2));
        }
    }
    scene.end(&mut kinds);

    // the scene's pipelines and the kernels are made while the camera stands, looking at the ring's first batches
    for _ in 0..40 {
        frame(&mut scene, &mut kinds, HALF_VIEW);
    }
    let stood = frame(&mut scene, &mut kinds, HALF_VIEW);
    assert_eq!(stood.groups, 0, "a camera that stands asks for no group");

    // the places regions started at, by the buffer they are regions of, since the buffer was made
    let mut known: HashMap<u32, HashSet<u32>> = HashMap::new();
    known.entry(stood.buffer).or_default().extend(stood.starts.iter().copied());
    // the turn, then its numbers, then what is held of each frame (so a run that fails still says its numbers)
    let mut turn = Vec::new();
    for step in 1..=TURN {
        let turned = frame(&mut scene, &mut kinds, HALF_VIEW + step as f32);
        let seen = known.entry(turned.buffer).or_default();
        let new = turned.starts.iter().filter(|start| seen.insert(**start)).count();
        turn.push((step, new, turned));
    }
    let places: usize = known.values().map(HashSet::len).sum();
    let asked: usize = turn.iter().map(|(.., turned)| turned.groups).sum();
    let most = turn.iter().map(|(.., turned)| turned.groups).max().unwrap_or(0);
    let quiet = turn.iter().filter(|(.., turned)| turned.groups == 0).count();
    let moved = turn.windows(2).filter(|pair| pair[0].2.starts != pair[1].2.starts).count();
    let held = turn.iter().map(|(.., turned)| turned.held).max().unwrap_or(0);
    let ranges = turn.iter().map(|(.., turned)| turned.starts.len());
    let (fewest, largest) = (ranges.clone().min().unwrap_or(0), ranges.max().unwrap_or(0));
    println!(
        "turn: {TURN} frames, {fewest} to {largest} culled ranges a frame, the regions' starts other than the frame \
         before's in {moved} of {} frames; groups asked of the device: {asked} in all, {most} in the worst frame, none \
         in {quiet} frames; the cache held {held} groups at most ({places} places a region started at, in {} buffers)",
        TURN - 1,
        known.len(),
    );
    for (step, new, turned) in &turn {
        assert!(turned.starts.len() >= 200, "frame {step}: {} culled ranges", turned.starts.len());
        assert!(turned.sizes.0 < REGION_ALIGN && turned.sizes.1 > REGION_ALIGN, "frame {step}: sizes {:?}", turned.sizes);
        assert_eq!(turned.groups, *new, "frame {step}: a group for each region that starts at a new place, and no other");
        assert_eq!(turned.allocations, 0, "frame {step}: nothing of the core's is allocated");
    }
    // the turn moved the regions: it is the cache, not a scene that stands, that asked for so few
    assert!(moved > TURN / 2, "the regions moved in {moved} frames");
    // the cache holds a group a place a region started at, and the scene's few others
    assert!(held as usize <= places + render_core::gpu::GROUP_SLOTS, "{held} groups held for {places} places");
}
