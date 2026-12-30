//! What the core holds for the host, counted in the diagnostics record (the review's K63): the meshes allocated and
//! not freed and the textures live, in `Diagnostics.meshes_held` and `textures_live` (layout revision 14 named them;
//! they were words 2 and 3 of `reserved_kinds`, read by index). A host that loads, frees everything and loads again
//! reads the same two numbers: one that skips a `mesh_free` or a `texture_free` reads more. Through the interface
//! `render-wasm` uses (`mesh_alloc`, `mesh_commit`, `mesh_free`, `texture_alloc`, `texture_free`, `diagnostics`).
//! The host's buffers are `render-wasm`'s to count (`buffers_live`; its `tests/buffer_exports.rs`): the core leaves
//! that word 0.

mod gbuffer_host;

use gbuffer_host::{common, Host, Watched};
use render_abi::tables::{mesh_vertex_layout, texture_format};
use render_core::{passes, Status};

/// The record's two fields: the meshes held and the textures live. The words beside them are not theirs: the
/// clusters' two shadow counters and the boundary's buffers stay 0 in a core that drew no cluster.
fn held(host: &mut Host) -> [u32; 2] {
    let record = common::diagnostics(&mut host.core);
    let clusters = [record.cluster_shadow_instances, record.cluster_shadow_layers];
    assert_eq!((clusters, record.buffers_live), ([0, 0], 0));
    [record.meshes_held, record.textures_live]
}

/// The host frees what it no longer needs whether or not the core has a device then (one lost, the next not attached
/// yet): what it frees is held no more, and the next device finds the count right.
#[test]
fn a_mesh_or_a_texture_freed_while_there_is_no_device_is_held_no_more() {
    const LAYOUT: u16 = mesh_vertex_layout::POSITION_NORMAL_UV;
    let (mut host, mut device) = (Host::new(), Watched::new());
    host.begin();
    let meshes = [host.cube(&mut device), host.cube(&mut device)];
    let mut texture = |host: &mut Host| {
        let context = &mut host.core.gpu.context;
        context.texture_alloc(Some(&mut device), [4, 4, 1], texture_format::RGBA8_SRGB, 1)
    };
    let textures = [texture(&mut host), texture(&mut host)];
    assert_eq!(held(&mut host), [2, 2]);
    drop(device);

    // the committed mesh, whose buffers went with the device; a handle of another generation, or a second free, none
    assert!(!host.core.passes.mesh_forget(meshes[0] ^ (1 << 20)));
    assert!(host.core.passes.mesh_forget(meshes[0]));
    assert!(!host.core.passes.mesh_forget(meshes[0]));
    let context = &mut host.core.gpu.context;
    assert_eq!(context.texture_free(None::<&mut Watched>, textures[0]), Status::Ok);
    assert_eq!(context.texture_free(None::<&mut Watched>, textures[0]), Status::BadArgument);
    assert_eq!(held(&mut host), [1, 1]);
    // one allocated and not committed, in the freed row
    let staged = passes::mesh_alloc(&mut host.core.passes, meshes[0], 24 * 32, 36 * 2, u32::from(LAYOUT));
    assert!(!staged.is_null());
    assert_eq!(held(&mut host), [2, 1]);
    // a commit with no device gives back the staged room alone: the mesh is still the host's to free
    assert!(host.core.passes.mesh_unstage(meshes[0]));
    assert_eq!(held(&mut host), [2, 1]);
    assert!(host.core.passes.mesh_forget(meshes[0]));
    assert_eq!(held(&mut host), [1, 1]);

    // the next device: what is left is what was not freed, and it is freed as ever
    let mut next = Watched::new();
    let again = host.cube(&mut next);
    assert_eq!(held(&mut host), [2, 1]);
    for mesh in [meshes[1], again] {
        assert!(host.core.passes.mesh_free(&mut next, mesh));
    }
    let context = &mut host.core.gpu.context;
    assert_eq!(context.texture_free(Some(&mut next), textures[1]), Status::Ok);
    assert_eq!(held(&mut host), [0, 0]);
}

#[test]
fn the_meshes_and_textures_the_core_holds_are_counted_and_a_free_takes_one_off() {
    const LAYOUT: u16 = mesh_vertex_layout::POSITION_NORMAL_UV;
    let (mut host, mut device) = (Host::new(), Watched::new());
    host.begin();
    assert_eq!(held(&mut host), [0, 0], "a core that was handed nothing");
    let meshes = [host.cube(&mut device), host.cube(&mut device), host.cube(&mut device)];
    let texture = |host: &mut Host, device: &mut Watched| {
        let context = &mut host.core.gpu.context;
        let made = context.texture_alloc(Some(device), [4, 4, 1], texture_format::RGBA8_SRGB, 1);
        assert_ne!(made, 0);
        made
    };
    let textures = [texture(&mut host, &mut device), texture(&mut host, &mut device)];
    assert_eq!(held(&mut host), [3, 2]);
    // a mesh handed over again in its row is the same mesh; one allocated and not committed yet is held too
    host.cube_commit(&mut device, meshes[1], LAYOUT, 0);
    assert_eq!(held(&mut host), [3, 2]);
    // a free the core refuses (a handle of another generation, a texture not live) takes nothing off
    assert!(!host.core.passes.mesh_free(&mut device, meshes[0] ^ (1 << 20)));
    let context = &mut host.core.gpu.context;
    assert_eq!(context.texture_free(Some(&mut device), textures[0] ^ (1 << 20)), Status::BadArgument);
    assert_eq!(held(&mut host), [3, 2]);
    // each free takes one off, and a second free of the same handle none
    assert!(host.core.passes.mesh_free(&mut device, meshes[0]));
    assert!(!host.core.passes.mesh_free(&mut device, meshes[0]));
    assert_eq!(held(&mut host), [2, 2]);
    let context = &mut host.core.gpu.context;
    assert_eq!(context.texture_free(Some(&mut device), textures[1]), Status::Ok);
    assert_eq!(context.texture_free(Some(&mut device), textures[1]), Status::BadArgument);
    assert_eq!(held(&mut host), [2, 1]);
    // loaded again: the freed row and slot are counted once more
    let again = host.cube(&mut device);
    let texture_again = texture(&mut host, &mut device);
    assert_eq!(held(&mut host), [3, 2]);
    // a mesh allocated and never committed is held: its free gives its room back
    let staged = passes::mesh_alloc(&mut host.core.passes, meshes[0], 24 * 32, 36 * 2, u32::from(LAYOUT));
    assert!(!staged.is_null());
    assert_eq!(held(&mut host), [4, 2]);
    // everything freed: the counts are where they started
    for mesh in [meshes[0], meshes[1], meshes[2], again] {
        assert!(host.core.passes.mesh_free(&mut device, mesh));
    }
    for texture in [textures[0], texture_again] {
        assert_eq!(host.core.gpu.context.texture_free(Some(&mut device), texture), Status::Ok);
    }
    assert_eq!(held(&mut host), [0, 0]);
}
