//! **A layer never drawn reads as lit** (task C18): a persistent shadow array is made zeroed (WebGPU's), and a zero
//! depth (or a zero distance in a point light's cube) reads as shadow everywhere. On the frame an array is made (the
//! graph's `history_valid` false: nothing has written it), the shadow passes clear every layer that frame's own draws
//! do not clear to what a map with no caster holds (depth 1; a point face's distance 1, its clear colour), one render
//! pass a layer, and tell the plan to forget it, so a layer left for a later frame (no graph room), one whose light
//! has no rows yet, or one the plan thinks it kept (a cache that outlived its array) reads as lit until it is drawn.
//! Babylon's maps start cleared the same way (a render target texture is cleared before its first draw). Only an
//! array's first frame pays: once made, a layer holds what it was last given.

use render_abi::Status;
use render_device::{
    ColorAttachment, ColorLoad, DepthAttachment, DepthLoad, Device, RenderPassDesc,
    TextureViewDimension,
};

use super::super::CoreFrame;
use crate::gpu::{Label, ViewSpec};

/// What a cleared layer holds: a depth map's far depth, or a point face's colour (its distance metric past every
/// caster, Babylon's clear colour of a cube shadow map).
#[derive(Clone, Copy, Debug)]
pub(in crate::passes) enum Cleared {
    Depth(f32),
    Colour([f64; 4]),
}

/// Clears each layer `cleared` names of the first `layers` of the frame graph's texture `name`, made this frame, each in
/// a render pass labelled `label` (`<pass>/clear/<target>`) of one encoder. Nothing when it names none or the graph
/// holds no such texture this frame. [`Status::Device`] when the device refused.
pub(in crate::passes) fn clear_layers<D: Device>(
    frame: &mut CoreFrame<'_, D>,
    name: &str,
    layers: u32,
    cleared: impl Fn(u32) -> bool,
    label: &'static str,
    feature: Label<'static>,
    value: Cleared,
) -> Status {
    if !(0..layers).any(&cleared) {
        return Status::Ok;
    }
    let Some(texture) = frame.graph.texture(name) else {
        return Status::Ok;
    };
    let Ok(encoder) = frame.device.encoder_begin(label) else {
        return Status::Device;
    };
    let mut status = Status::Ok;
    for layer in 0..layers {
        if !cleared(layer) {
            continue;
        }
        let spec = ViewSpec {
            dimension: TextureViewDimension::D2,
            base_layer: layer,
            layer_count: 1,
            base_mip: 0,
            mip_count: 1,
        };
        let Ok(view) = frame
            .gpu
            .texture_view(frame.device, &texture, feature, &spec)
        else {
            status = Status::Device;
            break;
        };
        let colour = [ColorAttachment {
            view: view.view,
            load: ColorLoad::Clear(match value {
                Cleared::Colour(c) => c,
                Cleared::Depth(_) => [0.0; 4],
            }),
            store: true,
        }];
        let desc = match value {
            Cleared::Depth(depth) => RenderPassDesc {
                label,
                color: &[],
                depth: Some(DepthAttachment {
                    view: view.view,
                    load: DepthLoad::Clear(depth),
                    store: true,
                }),
                timestamp: None,
            },
            Cleared::Colour(_) => RenderPassDesc {
                label,
                color: &colour,
                depth: None,
                timestamp: None,
            },
        };
        if frame.device.render_pass(encoder, &desc, &[], &[]).is_err() {
            status = Status::Device;
            break;
        }
    }
    if frame.device.submit(encoder).is_err() {
        status = Status::Device;
    }
    status
}
