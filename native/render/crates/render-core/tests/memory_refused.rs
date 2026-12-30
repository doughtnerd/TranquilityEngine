//! A mesh and a texture the device has no memory for (task Q34): the device says so only after it made them, as a
//! browser does (`render_null`'s `set_memory`), and the core names each once with its size, draws neither while there
//! is no room, tries again, and draws both once there is; and the frames that wait for an answer allocate nothing.
//! Through the interface `render-wasm` uses (`mesh_alloc`, `mesh_commit`, `texture_alloc`, `texture_write`,
//! `texture_answer`, `frame::execute_frame`).

mod gbuffer_host;

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

use gbuffer_host::{at_x, errors, Host, ViewRow, Watched, F1_TARGETS, IN_DEVICE, PASS_LABEL};
use render_abi::tables::{material_surface, mesh_vertex_layout, texture_format};
use render_core::gpu::{texture_answer, GENERATE_MIPS};
use render_core::scene::handles::index_of;
use render_core::{passes, Status};
use render_device::{buffer_usage, BindingResource, Device};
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

const LAYOUT: u16 = mesh_vertex_layout::POSITION_NORMAL_UV;
/// The cube's bytes: 24 vertices of 32 bytes, 36 indices of 4.
const CUBE_BYTES: u64 = 24 * 32 + 36 * 4;

/// A scene whose first cube both scene passes draw, on a device that then has no memory left.
fn full() -> (Host, Watched) {
    let mut device = Watched::new();
    let mut host = Host::new();
    host.views = vec![ViewRow { targets: F1_TARGETS, ..ViewRow::camera([0.0, 0.0, 1.0, 1.0]) }];
    host.begin();
    let mesh = host.cube(&mut device);
    drawable(&mut host, mesh, 0);
    host.plan();
    host.execute(&mut device);
    for _ in 0..5 {
        host.frame(&mut device);
    }
    assert_eq!(drawn(&mut host, &mut device), 1);
    device.inner.set_memory(Some(0));
    (host, device)
}

/// A drawable of `mesh`, with a material of its own that names `texture`.
fn drawable(host: &mut Host, mesh: u32, texture: u32) {
    let material = host.material(material_surface::OPAQUE, 0);
    host.material_texture(material, 0, texture);
    let batch = host.batch(mesh, material);
    host.drawable(batch, at_x(0.1));
}

fn commit(host: &mut Host, device: &mut Watched, mesh: u32) -> bool {
    let core = &mut host.core;
    passes::mesh_commit(&mut core.passes, &mut core.frame.results, device, mesh)
}

/// Executes the frame planned and answers how many cubes its geometry pass drew. The device refused no call of it: no
/// pass named what there was no memory for.
fn execute(host: &mut Host, device: &mut Watched) -> usize {
    device.inner.take_log();
    let refused = device.inner.refusals().len();
    host.execute(device);
    assert_eq!(device.inner.refusals()[refused..], []);
    let log = device.inner.log();
    let passes = log.passes.iter().filter(|pass| pass.label == PASS_LABEL);
    passes.map(|pass| pass.draws.len()).sum()
}

fn drawn(host: &mut Host, device: &mut Watched) -> usize {
    host.begin();
    host.plan();
    execute(host, device)
}

/// The words of every refusal said.
fn said(host: &mut Host) -> Vec<String> {
    let errors = errors(&mut host.core.frame.results);
    let results = &host.core.frame.results;
    errors.iter().map(|error| results.refused(error.text_id).unwrap().to_owned()).collect()
}

#[test]
fn a_mesh_there_is_no_memory_for_is_named_once_never_drawn_and_drawn_once_there_is_room() {
    let (mut host, mut device) = full();
    host.begin();
    let mesh = host.cube(&mut device);
    drawable(&mut host, mesh, 0);
    assert!(host.core.passes.mesh_waits(mesh), "taken, and its memory not vouched for yet");
    assert!(said(&mut host).is_empty());
    host.plan();
    assert_eq!(execute(&mut host, &mut device), 1);
    let words = format!(
        "mesh row {} is not drawn: the device has no memory for its {CUBE_BYTES} bytes",
        index_of(mesh)
    );
    assert_eq!(said(&mut host), [words.clone()]);

    // its bytes are gone: the host is told, whenever it asks, and hands them over again
    assert!(host.core.passes.mesh_lost(mesh));
    assert!(!commit(&mut host, &mut device, mesh));
    assert!(!host.core.passes.mesh_refused_for_good(mesh));
    host.begin();
    host.cube_commit(&mut device, mesh, LAYOUT, 0);
    assert!(!host.core.passes.mesh_lost(mesh));
    host.plan();
    device.take_writes();
    assert_eq!(execute(&mut host, &mut device), 1);
    // from here on they are kept: each later try is a commit alone, and writes nothing until there is room
    for _ in 0..3 {
        assert!(!host.core.passes.mesh_lost(mesh));
        assert!(commit(&mut host, &mut device, mesh) && host.core.passes.mesh_waits(mesh));
        assert_eq!(drawn(&mut host, &mut device), 1);
    }
    let vertices = |device: &mut Watched| {
        let writes = device.take_writes();
        let to_vertices = |buffer| {
            device.inner.buffer(buffer).is_some_and(|made| made.usage & buffer_usage::VERTEX != 0)
        };
        writes.iter().filter(|(to, _, bytes)| bytes.len() == 24 * 32 && to_vertices(*to)).count()
    };
    assert_eq!(vertices(&mut device), 0);
    assert_eq!(said(&mut host), [words.clone()], "said once, however often it is tried");
    // no buffer of a try is left behind, nor pooled for another mesh
    device.inner.take_log();
    host.begin();
    let other = host.cube(&mut device);
    assert_eq!(device.inner.log().made_of(MadeKind::Buffer).count(), 2);
    host.plan();
    assert_eq!(execute(&mut host, &mut device), 1);
    assert_eq!(said(&mut host).len(), 2, "another mesh");
    assert!(host.core.passes.mesh_free(&mut device, other));

    // room returns: the next try is taken, and drawn in the frame that hears so
    device.inner.set_memory(None);
    device.take_writes();
    assert!(commit(&mut host, &mut device, mesh));
    assert_eq!(drawn(&mut host, &mut device), 2);
    assert_eq!(vertices(&mut device), 1);
    assert!(commit(&mut host, &mut device, mesh) && !host.core.passes.mesh_waits(mesh));
    assert_eq!(drawn(&mut host, &mut device), 2);
    assert_eq!(said(&mut host).len(), 2);
}

#[test]
fn a_mesh_freed_or_handed_over_again_before_the_answer_says_and_draws_nothing_of_it() {
    let (mut host, mut device) = full();
    host.begin();
    let (freed, again) = (host.cube(&mut device), host.cube(&mut device));
    drawable(&mut host, freed, 0);
    drawable(&mut host, again, 0);
    assert!(host.core.passes.mesh_free(&mut device, freed));
    device.inner.set_memory(None);
    host.cube_commit(&mut device, again, LAYOUT, 0);
    host.plan();
    assert_eq!(execute(&mut host, &mut device), 2, "the first cube, and the one handed over again");
    assert!(said(&mut host).is_empty());
}

#[test]
fn an_answer_is_dropped_with_its_device() {
    let (mut host, mut device) = full();
    host.begin();
    let mesh = host.cube(&mut device);
    let shape = [4, 4, 1];
    let context = &mut host.core.gpu.context;
    let texture = context.texture_alloc(Some(&mut device), shape, texture_format::RGBA8_SRGB, 1);
    assert_eq!(context.texture_write(&mut device, texture, 0, &[9; 64]), Status::Ok);
    drawable(&mut host, mesh, texture);
    host.plan();

    // lost before it answered: the next device's ids and scopes begin at the same numbers
    let mut next = Watched::new();
    let ours = next.scope_open().unwrap();
    next.scope_close();
    host.execute(&mut next);
    assert!(said(&mut host).is_empty());
    assert!(!host.core.passes.mesh_waits(mesh) && !host.core.passes.mesh_lost(mesh));
    let context = &mut host.core.gpu.context;
    assert_eq!(context.texture_answer(texture), texture_answer::MADE, "nothing waits");
    assert_eq!(next.scope_take(ours), render_device::ScopeAnswer::Made, "nobody took another's answer");
    // handed over again, as to any new device: a first try
    host.cube_commit(&mut next, mesh, LAYOUT, 0);
    assert!(!next.take_writes().is_empty());
}

/// Whether the last geometry pass drew with a group that shows the texture there is `width` texels wide.
fn textured(device: &Watched, width: u32) -> bool {
    let inner = &device.inner;
    let pass = inner.log().passes.iter().rev().find(|pass| pass.label == PASS_LABEL).unwrap();
    let mut groups = pass.draws.iter().flat_map(|draw| draw.bind_groups);
    groups.any(|group| {
        let entries = inner.bind_group(group).unwrap_or_default();
        entries.iter().any(|entry| match entry.resource {
            BindingResource::TextureView(view) => inner
                .view(view)
                .and_then(|view| inner.texture(view.texture))
                .is_some_and(|texture| texture.width == width),
            _ => false,
        })
    })
}

#[test]
fn a_texture_there_is_no_memory_for_is_named_once_and_its_fallback_drawn_until_there_is() {
    for (mips, bytes) in [(1, 32 * 32 * 4), (GENERATE_MIPS, (1024 + 256 + 64 + 16 + 4 + 1) * 4)] {
        let (mut host, mut device) = full();
        // (the fallback, and the mesh, are there before memory runs out)
        device.inner.set_memory(None);
        host.begin();
        let mesh = host.cube(&mut device);
        let level = [7; 32 * 32 * 4];
        let context = &mut host.core.gpu.context;
        let format = texture_format::RGBA8_SRGB;
        device.inner.set_memory(Some(0));
        let texture = context.texture_alloc(Some(&mut device), [32, 32, 1], format, mips);
        assert_ne!(texture, 0);
        assert_eq!(context.texture_write(&mut device, texture, 0, &level), Status::Ok);
        assert_eq!(context.texture_answer(texture), texture_answer::WAITING);
        device.inner.set_memory(None);
        drawable(&mut host, mesh, texture);
        host.plan();
        assert_eq!(execute(&mut host, &mut device), 2);
        assert!(!textured(&device, 32));
        let words = format!(
            "texture {texture} (32 x 32, 1 layer(s), {bytes} bytes) draws as its fallback: the device has no memory \
             for it"
        );
        assert_eq!(said(&mut host), [words]);

        // the level taken went with it: the host is told, once, and offers it until it is taken
        let context = &mut host.core.gpu.context;
        assert_eq!(context.texture_answer(texture), texture_answer::AGAIN);
        assert_eq!(context.texture_answer(texture), texture_answer::MADE, "told");
        device.inner.set_memory(Some(0));
        for _ in 0..3 {
            let context = &mut host.core.gpu.context;
            let offered = context.texture_write(&mut device, texture, 0, &level);
            assert_eq!(offered, Status::Device, "not taken, so nothing of it can be lost again");
            assert_eq!(drawn(&mut host, &mut device), 2);
            assert!(!textured(&device, 32));
            assert_ne!(host.core.gpu.context.texture_answer(texture), texture_answer::AGAIN);
        }
        assert_eq!(said(&mut host).len(), 1);

        // room returns
        device.inner.set_memory(None);
        let context = &mut host.core.gpu.context;
        assert_eq!(context.texture_write(&mut device, texture, 0, &level), Status::Device);
        drawn(&mut host, &mut device);
        let context = &mut host.core.gpu.context;
        assert_eq!(context.texture_write(&mut device, texture, 0, &level), Status::Ok);
        for _ in 0..8 {
            // (the chain's pipeline, then the chain, then the pipeline that reads the map: only it binds one)
            assert_eq!(drawn(&mut host, &mut device), 2);
        }
        assert!(textured(&device, 32));
        assert_eq!(said(&mut host).len(), 1);
    }
}

#[test]
fn a_texture_freed_before_the_answer_says_nothing() {
    let (mut host, mut device) = full();
    host.begin();
    let context = &mut host.core.gpu.context;
    let format = texture_format::RGBA8;
    let freed = [0; 2].map(|_| context.texture_alloc(Some(&mut device), [4, 4, 1], format, 1));
    for texture in freed {
        assert_eq!(context.texture_free(Some(&mut device), texture), Status::Ok);
    }
    device.inner.set_memory(None);
    // the next texture of one's slot is another, with an answer of its own; the other's slot stays free
    let next = context.texture_alloc(Some(&mut device), [4, 4, 1], format, 1);
    assert_eq!(context.texture_write(&mut device, next, 0, &[1; 64]), Status::Ok);
    host.plan();
    host.execute(&mut device);
    assert!(said(&mut host).is_empty());
    assert_eq!(host.core.gpu.context.texture_answer(next), texture_answer::MADE);
}

#[test]
fn frames_that_wait_for_and_hear_an_answer_allocate_nothing() {
    let (mut host, mut device) = full();
    device.inner.set_memory(None);
    // a try that waits in every one of these frames, and is refused in it: a mesh's, whose bytes are kept
    host.begin();
    let mesh = host.cube(&mut device);
    device.inner.set_memory(Some(0));
    host.cube_commit(&mut device, mesh, LAYOUT, 0);
    host.plan();
    host.execute(&mut device);
    host.begin();
    host.cube_commit(&mut device, mesh, LAYOUT, 0);
    host.plan();
    host.execute(&mut device);
    for frame in 0..200 {
        host.begin();
        host.plan();
        let counted = allocations(|| {
            commit(&mut host, &mut device, mesh);
            host.execute(&mut device);
        });
        assert_eq!(counted, 0, "frame {frame}, of a try refused");
    }
    device.inner.set_memory(None);
    commit(&mut host, &mut device, mesh);
    host.frame(&mut device);
    for frame in 0..200 {
        host.begin();
        host.plan();
        assert_eq!(allocations(|| host.execute(&mut device)), 0, "steady frame {frame}");
    }
}
