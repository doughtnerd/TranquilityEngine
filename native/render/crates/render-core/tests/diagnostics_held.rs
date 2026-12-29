//! What the core holds for the host, counted in the diagnostics record (the review's K63, first half): the meshes
//! allocated and not freed and the textures live, in words 2 and 3 of `Diagnostics.reserved_kinds`, read by index as
//! words 0 and 1 are (`layouts.md`, "Counters (R141)"). A host that loads, frees everything and loads again reads the
//! same two numbers: one that skips a `mesh_free` or a `texture_free` reads more. Through the interface `render-wasm`
//! uses (`mesh_alloc`, `mesh_commit`, `mesh_free`, `texture_alloc`, `texture_free`, `diagnostics`).

mod gbuffer_host;

use gbuffer_host::{common, Host, Watched};
use render_abi::tables::{mesh_vertex_layout, texture_format};
use render_core::{passes, Status};

/// The record's words 2 and 3: the meshes held and the textures live.
fn held(host: &mut Host) -> [u32; 2] {
    let words = common::diagnostics(&mut host.core).reserved_kinds;
    [words[2], words[3]]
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
