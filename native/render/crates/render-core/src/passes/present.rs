//! The core frame's present (task D23; design row D23 of `docs/design/0827-render-core/core-frame.md` §5): every
//! camera's `finish` ([`crate::graph::names`]) drawn over the canvas, in camera order, on the frame's present surface
//! (the handle `execute_frame` was given).
//!
//! # Present surfaces
//!
//! A present surface is the core's handle (1 and up; 0 is none) for a canvas the host attached ([`attach`]): it keeps
//! the canvas, the device's [`SurfaceId`] on it, the epoch of the device that made that id, and the size and format it
//! was configured with ([`configure`]). **A handle outlives its device:** an id is given to a device only when its
//! epoch is that device's; on another device the surface is made again on the kept canvas (and configured at the kept
//! size) the first time the handle is used there, by [`begin`] or [`configure`]. Only the handle a frame or a configure
//! names is made again, so a handle the host no longer uses never takes its canvas over from a newer one. [`release`]
//! destroys the device's surface (when it is of the device given) and ends the handle; the canvas is the host's.
//!
//! # A frame
//!
//! The dispatcher (`super::execute_core_frame`) calls [`begin`] before any pass's `setup`, with the frame's device and
//! surface: it brings the pass's own device objects (the finish's bind-group layout) and the surface onto the device's
//! epoch, and sets the graph's surface size from the surface's configured size, so geometry, colour and tone map
//! declare their targets at the size this frame presents at. Then [`setup`] (last of the passes) declares the read of
//! `finish` and asks for the pipeline of the surface's format; after the graph compiled, [`execute`] acquires the
//! surface's texture and records one render pass into it: a clear to opaque black, then for each view whose
//! `present_surface` is this surface, in row order (the cameras' order), a fullscreen triangle in the view's rectangle
//! (`View.rect`, fractions of the canvas from the bottom left) that reads the finish at its own pixel. A draw whose
//! pipeline is not ready is skipped and counted ([`Pipelines::resolve`]); the clear still presents. The device presents
//! what was acquired when `execute_frame` ends its frame.
//!
//! **Never a copy.** `finish` is `rgba8unorm`; a surface is the device's format (`Device::surface_format`, often
//! `bgra8unorm`), which a texture copy refuses. The draw's fragment writes the finish's sRGB-encoded values as they
//! are, or decodes them first for an `-srgb` surface, whose write encodes again (`native/render/shaders/present.wgsl`).
//!
//! **Memory.** [`reserve`] (from `frame_begin`) grows the command scratch; a frame allocates nothing. [`attach`] grows
//! the surface list (between frames, class A2).

use alloc::boxed::Box;
use alloc::string::String;
use alloc::vec::Vec;
use core::any::Any;

use render_abi::{Capacities, Status, View};
use render_device::{
    shader_stage, BindGroupLayoutDesc, BindGroupLayoutEntry, BindGroupLayoutId, BindingResource,
    BindingType, ColorAttachment, ColorLoad, ColorTarget, CullMode, Device, DeviceError, FrontFace,
    PassCommand, PipelineId, PresentMode, RenderPassDesc, RenderPipelineDesc, ShaderId, SurfaceDesc,
    SurfaceId, TextureFormat, TextureSampleType, TextureViewDimension, Topology,
};

use super::CoreFrame;
use crate::gpu::{BindEntry, Label};
use crate::graph::{names, GraphState, PassId};
use crate::pipeline::{keys, PipelineSource, Pipelines, NO_SLOT};
use crate::FrameContext;

/// The pass's WGSL (`native/render/shaders/present.wgsl`).
pub(super) const SOURCE: &str = include_str!("../../../../shaders/present.wgsl");
/// What the surface is cleared to before the cameras are drawn: opaque black, what a canvas no camera covers shows.
const CLEAR: [f64; 4] = [0.0, 0.0, 0.0, 1.0];
/// The pass's render pass, as the device labels it (`<pass>/<feature>/<view>`).
const PASS_LABEL: &str = "present/canvas/surface";
/// The finish's bind-group layout.
const LAYOUT_LABEL: &str = "present/canvas/finish";
/// The finish's bind group.
const GROUP_LABEL: Label<'static> = Label::new("present", "canvas", "finish");
/// The views a frame presents at most (the cull's room).
const MAX_VIEWS: usize = crate::cull::MAX_VIEWS as usize;
/// Commands of one render pass at most: the pipeline and the bind group, then a viewport, a scissor and a draw a view.
const MAX_COMMANDS: usize = 2 + 3 * MAX_VIEWS;
/// The pass's own key values start here: a key's local value is this plus a surface format's code
/// ([`format_code`]), so the values below it (0 to 255) are no pipeline of this pass.
const KEY_BASE: u32 = 0x100;

/// One present surface.
struct Surface {
    /// The core's handle (never 0).
    handle: u32,
    /// What the surface presents on: the host's canvas (a `JsValue` on the web; `undefined` in the null build).
    canvas: Box<dyn Any>,
    /// The device's surface on the canvas, of the device of epoch `epoch`; null until made.
    id: SurfaceId,
    /// The epoch of the device `id` is of; 0 for none.
    epoch: u32,
    /// The size it was last configured at, in pixels; 0 before the first configure.
    width: u32,
    height: u32,
    /// The format it was configured in (the device's answer).
    format: TextureFormat,
}

impl core::fmt::Debug for Surface {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Surface")
            .field("handle", &self.handle)
            .field("id", &self.id)
            .field("epoch", &self.epoch)
            .field("size", &[self.width, self.height])
            .field("format", &self.format)
            .finish()
    }
}

/// The pass's state across frames: the present surfaces, the device objects of the pass's own, and this frame's
/// declaration.
#[derive(Debug)]
pub struct PresentState {
    surfaces: Vec<Surface>,
    /// The handle the next attach gives.
    next_handle: u32,
    /// The epoch of the device [`Self::layout`] is of; 0 for none.
    epoch: u32,
    /// The finish's bind-group layout (a texture read in the fragment stage), on the device of `epoch`.
    layout: BindGroupLayoutId,
    /// The surface this frame presents on, as [`begin`] found it ready: its handle, 0 for none.
    current: u32,
    /// This frame's pass, [`PassId::NONE`] in a frame the pass declared nothing.
    pass: PassId,
    /// The pipeline slot of the current surface's format, [`NO_SLOT`] for none.
    slot: u32,
    /// The render pass's commands, rebuilt each frame within the room [`reserve`] made.
    commands: Vec<PassCommand>,
}

impl Default for PresentState {
    fn default() -> Self {
        PresentState {
            surfaces: Vec::new(),
            next_handle: 1,
            epoch: 0,
            layout: BindGroupLayoutId::NULL,
            current: 0,
            pass: PassId::NONE,
            slot: NO_SLOT,
            commands: Vec::new(),
        }
    }
}

impl PresentState {
    fn find(&self, handle: u32) -> Option<usize> {
        if handle == 0 {
            return None;
        }
        self.surfaces.iter().position(|s| s.handle == handle)
    }
}

/// A surface format's code in a key ([`KEY_BASE`] plus it), and back. The formats a canvas presents in: WebGPU's
/// preferred ones (`bgra8unorm`, `rgba8unorm`), its HDR one (`rgba16float`), and their `-srgb` views.
const fn format_code(format: TextureFormat) -> Option<u32> {
    match format {
        TextureFormat::Bgra8Unorm => Some(1),
        TextureFormat::Rgba8Unorm => Some(2),
        TextureFormat::Rgba16Float => Some(3),
        TextureFormat::Bgra8UnormSrgb => Some(4),
        TextureFormat::Rgba8UnormSrgb => Some(5),
        _ => None,
    }
}

/// The surface format and fragment entry of the pass's key `key`; `None` for a key that is no pipeline of the pass.
fn key_format(key: u32) -> Option<(TextureFormat, &'static str, &'static str)> {
    match keys::local(key).checked_sub(KEY_BASE)? {
        1 => Some((TextureFormat::Bgra8Unorm, "fs_main", "bgra8unorm")),
        2 => Some((TextureFormat::Rgba8Unorm, "fs_main", "rgba8unorm")),
        3 => Some((TextureFormat::Rgba16Float, "fs_main", "rgba16float")),
        4 => Some((TextureFormat::Bgra8UnormSrgb, "fs_decode", "bgra8unorm-srgb")),
        5 => Some((TextureFormat::Rgba8UnormSrgb, "fs_decode", "rgba8unorm-srgb")),
        _ => None,
    }
}

/// The pipeline key that presents on a surface of `format`; `None` for a format a canvas does not present in.
fn key_for(format: TextureFormat) -> Option<u32> {
    keys::key(keys::Pass::Present, KEY_BASE + format_code(format)?)
}

/// Where a view of rectangle `rect` (x, y, width, height as fractions of the canvas, from the bottom left: `View.rect`)
/// draws on a surface of `width` × `height` pixels: x, y, width, height in pixels from the top left, its edges rounded
/// to whole pixels (so views that share an edge share it exactly) and clamped to the surface. `None` for a rectangle
/// that covers no pixel (or is not a number).
fn viewport_pixels(rect: [f32; 4], width: u32, height: u32) -> Option<[u32; 4]> {
    let edge = |fraction: f32, size: u32| -> u32 {
        let pixels = fraction * size as f32;
        if pixels.is_nan() || pixels <= 0.0 {
            0
        } else {
            (libm::roundf(pixels) as u32).min(size)
        }
    };
    let [x, y, w, h] = rect;
    let (left, right) = (edge(x, width), edge(x + w, width));
    // from the bottom left to the top left: the rectangle's top edge is 1 - (y + h) of the way down
    let (top, bottom) = (edge(1.0 - (y + h), height), edge(1.0 - y, height));
    (right > left && bottom > top).then_some([left, top, right - left, bottom - top])
}

/// The finish's bind-group layout on `device`, and its epoch, when the pass has none of that device's: the one of the
/// device before is dead with it and is never given to this one.
fn sync_layout<D: Device>(state: &mut PresentState, device: &mut D) {
    let epoch = device.epoch();
    if state.epoch == epoch && !state.layout.is_null() {
        return;
    }
    if state.epoch != epoch {
        state.layout = BindGroupLayoutId::NULL;
    }
    state.epoch = epoch;
    if let Ok(layout) = device.bind_group_layout_create(&BindGroupLayoutDesc {
        label: LAYOUT_LABEL,
        entries: &[BindGroupLayoutEntry {
            binding: 0,
            visibility: shader_stage::FRAGMENT,
            ty: BindingType::Texture {
                sample: TextureSampleType::Float { filterable: false },
                dimension: TextureViewDimension::D2,
                multisampled: false,
            },
        }],
    }) {
        state.layout = layout;
    }
}

/// Sizes `surface`'s device surface to `width` × `height` in the device's format.
fn configure_on<D: Device>(
    surface: &mut Surface,
    device: &mut D,
    width: u32,
    height: u32,
) -> Result<(), DeviceError> {
    let format = device.surface_format(surface.id)?;
    device.surface_configure(
        surface.id,
        &SurfaceDesc {
            width,
            height,
            format,
            present_mode: PresentMode::Fifo,
        },
    )?;
    surface.width = width;
    surface.height = height;
    surface.format = format;
    Ok(())
}

/// Brings `surface` onto `device`: when its id is of another device (or none), the surface is made again on the kept
/// canvas, and configured at the kept size when it had one. The id of the device before is forgotten, never destroyed
/// on this one. Whether the surface is now `device`'s.
fn bring<D: Device>(surface: &mut Surface, device: &mut D) -> bool {
    let epoch = device.epoch();
    if surface.epoch == epoch && !surface.id.is_null() {
        return true;
    }
    surface.id = SurfaceId::NULL;
    surface.epoch = 0;
    let Ok(id) = device.surface_create(surface.canvas.as_ref()) else {
        return false;
    };
    surface.id = id;
    surface.epoch = epoch;
    if surface.width != 0 && surface.height != 0 {
        let (width, height) = (surface.width, surface.height);
        if configure_on(surface, device, width, height).is_err() {
            // made, not configured: the next configure sizes it
            surface.width = 0;
            surface.height = 0;
        }
    }
    true
}

/// Gives up the texture acquired from `surface` this frame, which nothing was recorded into, so that `frame_end` does
/// not present it: the surface API's way is a configure (`Device::surface_configure`: "a texture acquired and not yet
/// presented is given up"), here at the size and format it has. When the device refuses that, the surface is ended
/// (`Device::surface_destroy` gives the texture up too) and made again on its canvas, at its size, the next time the
/// handle is used ([`bring`]).
fn give_up<D: Device>(surface: &mut Surface, device: &mut D) {
    let (width, height) = (surface.width, surface.height);
    if configure_on(surface, device, width, height).is_err() {
        device.surface_destroy(surface.id);
        surface.id = SurfaceId::NULL;
        surface.epoch = 0;
    }
}

/// `present_surface_attach`'s body (class A2; `render-wasm`'s `exports/present.rs`): a present surface on `canvas`
/// for `device` (`Device::surface_create`). Returns its handle; 0 when the device refused the canvas or no room could
/// be had. It presents nothing until [`configure`] has sized it. Allocates (the surface list grows by one).
pub fn attach<D: Device>(passes: &mut super::PassesState, device: &mut D, canvas: Box<dyn Any>) -> u32 {
    let state = &mut passes.present;
    if state.surfaces.try_reserve(1).is_err() {
        return 0;
    }
    let Ok(id) = device.surface_create(canvas.as_ref()) else {
        return 0;
    };
    sync_layout(state, device);
    let handle = state.next_handle;
    state.next_handle = state.next_handle.wrapping_add(1).max(1);
    state.surfaces.push(Surface {
        handle,
        canvas,
        id,
        epoch: device.epoch(),
        width: 0,
        height: 0,
        format: TextureFormat::Bgra8Unorm,
    });
    handle
}

/// `present_surface_configure`'s body (class A2): sizes present surface `surface` to `width` × `height` pixels in the
/// device's format, making it again first when it is of another device, and makes that the graph's surface size
/// (what the passes' surface-sized targets are made at from the next frame). `device` is `None` before an attach and
/// after a loss.
///
/// Returns `Ok`; `BadArgument` for a handle that is not a live surface or a size of 0; `NoDevice` without a device;
/// `Device` when the device refused (the surface keeps the size it had).
pub fn configure<D: Device>(
    passes: &mut super::PassesState,
    graph: &mut GraphState,
    device: Option<&mut D>,
    surface: u32,
    width: u32,
    height: u32,
) -> Status {
    let state = &mut passes.present;
    let Some(at) = state.find(surface) else {
        return Status::BadArgument;
    };
    if width == 0 || height == 0 {
        return Status::BadArgument;
    }
    let Some(device) = device else {
        return Status::NoDevice;
    };
    sync_layout(state, device);
    let held = &mut state.surfaces[at];
    if !bring(held, device) || configure_on(held, device, width, height).is_err() {
        return Status::Device;
    }
    graph.set_surface_size(width, height);
    Status::Ok
}

/// `present_surface_release`'s body (class A2): ends present surface `surface`, destroying its device surface when that
/// is `device`'s (an id of a device since replaced is only forgotten). When no configured surface is left, the graph
/// has no surface size again. Returns `Ok`, or `BadArgument` for a handle that is not a live surface (0, or released).
pub fn release<D: Device>(
    passes: &mut super::PassesState,
    graph: &mut GraphState,
    device: Option<&mut D>,
    surface: u32,
) -> Status {
    let state = &mut passes.present;
    let Some(at) = state.find(surface) else {
        return Status::BadArgument;
    };
    let gone = state.surfaces.remove(at);
    if let Some(device) = device {
        if gone.epoch == device.epoch() && !gone.id.is_null() {
            device.surface_destroy(gone.id);
        }
    }
    if state.current == surface {
        state.current = 0;
    }
    if !state.surfaces.iter().any(|s| s.width != 0) {
        graph.set_surface_size(0, 0);
    }
    Status::Ok
}

/// Before any pass's `setup` (the dispatcher's call; class A2): brings the pass's layout and present surface `surface`
/// (`execute_frame`'s argument; 0: none) onto `device`, and when that surface is configured, sets the graph's surface
/// size to its size and makes it the surface this frame presents on. A surface the device cannot have this frame
/// presents nothing, and the graph keeps the size it had. Allocates nothing.
///
/// The layout is made with the first surface, and from then on made again on each new device here, before the
/// pipeline manager is serviced: the manager asks again for every key on a new device (the present pipeline's
/// included, whether or not this frame presents), and a key is described with the layout this pass holds then.
pub fn begin<D: Device>(
    state: &mut PresentState,
    graph: &mut GraphState,
    device: &mut D,
    surface: u32,
) {
    state.current = 0;
    if state.epoch != 0 {
        sync_layout(state, device);
    }
    let Some(at) = state.find(surface) else {
        return;
    };
    sync_layout(state, device);
    let held = &mut state.surfaces[at];
    if !bring(held, device) || held.width == 0 || held.height == 0 {
        return;
    }
    graph.set_surface_size(held.width, held.height);
    state.current = surface;
}

/// Grows the pass's command scratch to its fixed room. The only place a frame of the pass allocates.
pub fn reserve(state: &mut PresentState, _capacities: &Capacities) -> Status {
    let more = MAX_COMMANDS.saturating_sub(state.commands.len());
    if state.commands.try_reserve(more).is_err() {
        return Status::MemoryRefused;
    }
    Status::Ok
}

/// Declares the read of `finish` this frame and asks `pipelines` for the pipeline of the frame's surface's format
/// ([`Pipelines::request`]) before the manager is serviced, so it is asked of the device this frame. A frame with no
/// surface to present on ([`begin`] found none ready), no surface size or no layout declares nothing. Allocates
/// nothing.
pub fn setup(
    state: &mut PresentState,
    graph: &mut GraphState,
    _frame: &FrameContext,
    pipelines: &mut Pipelines,
) {
    state.pass = PassId::NONE;
    state.slot = NO_SLOT;
    let Some(at) = state.find(state.current) else {
        return;
    };
    if state.layout.is_null() || graph.surface_size().contains(&0) {
        return;
    }
    let Some(key) = key_for(state.surfaces[at].format) else {
        return;
    };
    state.slot = pipelines.request(key, NO_SLOT);
    state.pass = graph
        .add_pass(keys::Pass::Present.name())
        .sample(names::FINISH)
        .id();
}

/// Draws every camera's finish over the frame's present surface, in camera order (see the module's notes). Returns
/// `Ok` (also when nothing is presented this frame: no surface, no texture from the surface this frame), or `Device`
/// when the device refused. Allocates nothing on the core's heap.
pub fn execute<D: Device>(state: &mut PresentState, frame: &mut CoreFrame<'_, D>) -> Status {
    let Some(targets) = frame.graph.targets(state.pass) else {
        return Status::Ok;
    };
    let Some(finish) = targets.read(names::FINISH) else {
        return Status::Ok;
    };
    let Some(at) = state.find(state.current) else {
        return Status::Ok;
    };
    let device = &mut *frame.device;
    if state.epoch != device.epoch() || state.layout.is_null() {
        return Status::Ok;
    }
    let surface = &mut state.surfaces[at];
    if surface.epoch != device.epoch() {
        return Status::Ok;
    }
    let view = match device.surface_acquire(surface.id) {
        Ok(view) => view,
        // hidden, or not ready in time: this frame is not presented
        Err(DeviceError::NoFrame) => return Status::Ok,
        // its size changed under it, or the platform took it: configured, or made, again, and asked once more
        Err(error @ (DeviceError::SurfaceOutdated | DeviceError::SurfaceLost)) => {
            let again = if error == DeviceError::SurfaceLost {
                device.surface_destroy(surface.id);
                surface.epoch = 0;
                bring(surface, device)
            } else {
                let (width, height) = (surface.width, surface.height);
                configure_on(surface, device, width, height).is_ok()
            };
            match device.surface_acquire(surface.id) {
                Ok(view) if again => view,
                _ => return Status::Ok,
            }
        }
        Err(_) => return Status::Device,
    };
    let Ok(group) = frame.gpu.bind_group(
        device,
        GROUP_LABEL,
        state.layout,
        &[BindEntry {
            binding: 0,
            resource: BindingResource::TextureView(finish.view),
            generation: finish.generation,
        }],
    ) else {
        give_up(surface, device);
        return Status::Device;
    };

    // the views shown on this surface, in row order: the cameras' order
    let (handle, width, height) = (surface.handle, surface.width, surface.height);
    let commands = &mut state.commands;
    commands.clear();
    let scene = &frame.frame.scene;
    // timed as the present pass of this frame (C9)
    let timing = super::timing_tag(
        frame.frame.settings.frame,
        render_abi::tables::pass_name::PRESENT,
    );
    let rows = usize::from(frame.frame.settings.view_count)
        .min(scene.rows(View::DESC.id) as usize)
        .min(MAX_VIEWS);
    let views = scene.views();
    // SAFETY: inside `execute_frame`, after the plan that published the view table and before the next
    // `frame_begin`; each column is read once at a time and nothing writes the table meanwhile.
    let (rects, shown) = unsafe { (views.column(View::rect), views.column(View::present_surface)) };
    let mut pipeline = PipelineId::NULL;
    for row in 0..rows.min(rects.len()).min(shown.len()) {
        if shown[row] != handle {
            continue;
        }
        let Some([x, y, w, h]) = viewport_pixels(rects[row], width, height) else {
            continue;
        };
        // each draw asks, so each one skipped is counted
        let drawn = frame.pipelines.resolve(state.slot);
        if drawn.is_null() || commands.len() + 5 > commands.capacity() {
            continue;
        }
        if pipeline != drawn {
            pipeline = drawn;
            commands.push(PassCommand::SetPipeline(drawn));
            commands.push(PassCommand::SetBindGroup {
                index: 0,
                group,
                offset_first: 0,
                offset_count: 0,
            });
        }
        commands.push(PassCommand::SetViewport {
            x: x as f32,
            y: y as f32,
            width: w as f32,
            height: h as f32,
            min_depth: 0.0,
            max_depth: 1.0,
        });
        commands.push(PassCommand::SetScissor {
            x,
            y,
            width: w,
            height: h,
        });
        commands.push(PassCommand::Draw {
            first_vertex: 0,
            vertex_count: 3,
            first_instance: 0,
            instance_count: 1,
        });
    }

    let Ok(encoder) = device.encoder_begin(PASS_LABEL) else {
        give_up(&mut state.surfaces[at], device);
        return Status::Device;
    };
    let colour = [ColorAttachment {
        view,
        load: ColorLoad::Clear(CLEAR),
        store: true,
    }];
    let desc = RenderPassDesc {
        label: PASS_LABEL,
        color: &colour,
        depth: None,
        timestamp: Some(timing),
    };
    let drawn = device.render_pass(encoder, &desc, commands, &[]);
    let sent = device.submit(encoder);
    if drawn.is_ok() && sent.is_ok() {
        Status::Ok
    } else {
        Status::Device
    }
}

/// The pass's pipelines: one a surface format ([`key_for`]), each a fullscreen triangle of `present.wgsl` with the
/// finish's layout, into one colour target of that format, without depth or blending.
impl PipelineSource for PresentState {
    fn module_key(&self, key: u32) -> u64 {
        u64::from(keys::local(key))
    }

    fn module_text(&self, key: u32, text: &mut String) -> bool {
        if key_format(key).is_none() {
            return false;
        }
        text.push_str(SOURCE);
        true
    }

    fn label(&self, key: u32) -> Label<'_> {
        let format = key_format(key).map_or("none", |(_, _, name)| name);
        Label::new(keys::Pass::Present.name(), "canvas", format)
    }

    fn describe<R>(
        &self,
        key: u32,
        shader: ShaderId,
        make: impl FnOnce(&RenderPipelineDesc<'_>) -> R,
    ) -> R {
        let Some((format, fragment, _)) = key_format(key) else {
            return make(&keys::unmade(shader));
        };
        let layouts = [self.layout];
        let targets = [ColorTarget {
            format,
            blend: None,
            write_mask: 0xf,
        }];
        make(&RenderPipelineDesc {
            label: "present",
            shader,
            vertex_entry: "vs_main",
            fragment_entry: Some(fragment),
            layouts: &layouts,
            vertex_buffers: &[],
            topology: Topology::TriangleList,
            cull: CullMode::None,
            front_face: FrontFace::Ccw,
            depth: None,
            color_targets: &targets,
            samples: 1,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_views_rectangle_from_the_bottom_left_is_its_viewport_from_the_top_left() {
        // the whole canvas
        assert_eq!(viewport_pixels([0.0, 0.0, 1.0, 1.0], 640, 360), Some([0, 0, 640, 360]));
        // split screen, left and right halves: they share the edge at 320 exactly
        assert_eq!(viewport_pixels([0.0, 0.0, 0.5, 1.0], 641, 360), Some([0, 0, 321, 360]));
        assert_eq!(viewport_pixels([0.5, 0.0, 0.5, 1.0], 641, 360), Some([321, 0, 320, 360]));
        // the bottom quarter on the right: low y is the canvas's bottom, which is the texture's last rows
        assert_eq!(viewport_pixels([0.75, 0.0, 0.25, 0.25], 400, 200), Some([300, 150, 100, 50]));
        // the top half: y 0.5 from the bottom is row 0 from the top
        assert_eq!(viewport_pixels([0.0, 0.5, 1.0, 0.5], 400, 200), Some([0, 0, 400, 100]));
        // past the canvas: clamped; covering nothing, or not a number: none
        assert_eq!(viewport_pixels([-0.5, -0.5, 2.0, 2.0], 100, 100), Some([0, 0, 100, 100]));
        assert_eq!(viewport_pixels([0.2, 0.2, 0.0, 0.5], 100, 100), None);
        assert_eq!(viewport_pixels([f32::NAN, 0.0, 1.0, 1.0], 100, 100), None);
    }

    #[test]
    fn each_canvas_format_has_its_own_key_and_entry_and_no_other_value_is_a_pipeline() {
        let formats = [
            (TextureFormat::Bgra8Unorm, "fs_main"),
            (TextureFormat::Rgba8Unorm, "fs_main"),
            (TextureFormat::Rgba16Float, "fs_main"),
            (TextureFormat::Bgra8UnormSrgb, "fs_decode"),
            (TextureFormat::Rgba8UnormSrgb, "fs_decode"),
        ];
        let mut seen = Vec::new();
        for (format, entry) in formats {
            let key = key_for(format).expect("a canvas format");
            assert_eq!(keys::pass_of(key), Some(keys::Pass::Present));
            assert_eq!(key_format(key).map(|(f, e, _)| (f, e)), Some((format, entry)));
            assert!(!seen.contains(&key));
            seen.push(key);
        }
        assert_eq!(key_for(TextureFormat::Depth32Float), None);
        for local in [0, 1, 7, KEY_BASE, KEY_BASE + 6] {
            assert_eq!(key_format(keys::key(keys::Pass::Present, local).unwrap()), None);
        }
    }
}
