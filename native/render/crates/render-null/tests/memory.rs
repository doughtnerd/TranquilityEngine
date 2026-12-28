//! A device that runs out of memory (task Q34): what does not fit is made as a browser makes it, and only the scope it
//! was made in says so, at a later poll.

use render_device::{
    buffer_usage, texture_usage, BufferDesc, ColorAttachment, ColorLoad, Device, DeviceError,
    PassCommand, RenderPassDesc, ScopeAnswer, ScopeId, TextureDesc, TextureDimension,
    TextureFormat, TextureViewDesc,
};
use render_null::{NullDevice, Rule};

fn buffer(size: u64) -> BufferDesc<'static> {
    BufferDesc {
        label: "vertices",
        size,
        usage: buffer_usage::VERTEX | buffer_usage::COPY_DST,
    }
}

/// 64 × 64, 4 bytes a texel: 16384 bytes.
const TEXTURE: TextureDesc<'static> = TextureDesc {
    label: "texture",
    width: 64,
    height: 64,
    depth_or_layers: 1,
    mip_levels: 1,
    samples: 1,
    dimension: TextureDimension::D2,
    format: TextureFormat::Rgba8Unorm,
    usage: texture_usage::RENDER_ATTACHMENT | texture_usage::COPY_DST,
};

#[test]
fn a_scope_says_at_a_later_poll_whether_all_made_in_it_fits_and_room_comes_back() {
    let mut device = NullDevice::new();
    device.set_memory(Some(1000));
    let first = device.scope_open().unwrap();
    let held = device.buffer_create(&buffer(600)).unwrap();
    device.scope_close();
    let second = device.scope_open().unwrap();
    let small = device.buffer_create(&buffer(100)).unwrap();
    let large = device.buffer_create(&buffer(500)).unwrap();
    device.scope_close();
    device.buffer_write(large, 0, &[1; 4]).unwrap(); // as a browser: taken
    assert_eq!(device.scope_take(first), ScopeAnswer::Waiting);
    assert_eq!(device.scope_take(second), ScopeAnswer::Waiting);
    device.poll();
    assert_eq!(device.scope_take(first), ScopeAnswer::Made);
    assert_eq!(device.scope_take(second), ScopeAnswer::NoMemory);
    assert!(device.refusals().is_empty(), "the scope was told, and nobody else");

    // what did not fit took no room, and what is destroyed gives its room back
    device.buffer_destroy(small);
    device.buffer_destroy(large);
    device.buffer_destroy(held);
    let third = device.scope_open().unwrap();
    device.buffer_create(&buffer(1000)).unwrap();
    device.scope_close();
    device.poll();
    assert_eq!(device.scope_take(third), ScopeAnswer::Made);
    assert_eq!(device.scope_take(ScopeId::NULL), ScopeAnswer::Made);
}

#[test]
fn a_pass_with_what_there_was_no_memory_for_is_refused() {
    let mut device = NullDevice::new();
    let texture = device.texture_create(&TEXTURE).unwrap();
    let target = device.texture_view_create(texture, &TextureViewDesc::layer("target", 0)).unwrap();
    device.set_memory(Some(16384 + 99));
    let scope = device.scope_open().unwrap();
    let vertices = device.buffer_create(&buffer(100)).unwrap();
    let large = device.texture_create(&TEXTURE).unwrap();
    device.scope_close();
    let view = device.texture_view_create(large, &TextureViewDesc::layer("large", 0)).unwrap();
    device.poll();
    assert_eq!(device.scope_take(scope), ScopeAnswer::NoMemory);
    let set = [PassCommand::SetVertexBuffer { slot: 0, buffer: vertices, offset: 0, size: 0 }];
    for (view, commands) in [(target, &set[..]), (view, &[])] {
        let encoder = device.encoder_begin("frame").unwrap();
        let color = [ColorAttachment { view, load: ColorLoad::Clear([0.0; 4]), store: true }];
        let pass = RenderPassDesc { label: "pass", color: &color, depth: None, timestamp: None };
        let refused = device.render_pass(encoder, &pass, commands, &[]);
        assert_eq!(refused, Err(DeviceError::OutOfMemory));
        assert_eq!(device.refusals().last().unwrap().rule, Rule::NoMemory);
    }
}

#[test]
fn out_of_a_scope_a_shortage_is_said_where_a_browser_logs_it() {
    let mut device = NullDevice::new();
    device.set_memory(Some(10));
    let made = device.buffer_create(&buffer(100)).unwrap();
    assert!(!made.is_null() && device.refusal().is_none());
    let said = device.refusals();
    assert_eq!((said.len(), said[0].rule, said[0].id), (1, Rule::NoMemory, made.0));
}

#[test]
fn one_scope_is_open_at_a_time() {
    let mut device = NullDevice::new();
    let open = device.scope_open().unwrap();
    assert_eq!(device.scope_open(), Err(DeviceError::BadDescriptor));
    device.scope_close();
    device.scope_close(); // nothing is open: nothing
    device.poll();
    assert_eq!(device.scope_take(open), ScopeAnswer::Made);
}
