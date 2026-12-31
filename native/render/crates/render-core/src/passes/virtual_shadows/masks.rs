//! The masks (CM4, task D8b3b; `render/vsm/project.ts`): what the pages let through at each pixel of a view, of the sun and
//! of the lights in its sixteen slots.
//!
//! 1. **The projection** (`kernels::vsm::PROJECT`, the last links of `chains::min_max`): a view at a time, all in the pass that
//!    works out the drawn pages' depth bounds. The sun's shadow is filtered over 3 x 3 texels, or traced (the tier's
//!    `sun_rays` by `sun_steps`) where the light is soft; a local light's the same with `local_rays`. [`words`] is a
//!    view's block, the same numbers the view was marked with, so a pixel reads the page it asked for.
//! 2. **The packing** ([`Masks`]): one render pass a target set, which writes what the kernel left into layers of
//!    `screen_light` (`LightLayer::SunMask`, `LightLayer::LocalMask`), so that the lit passes, at WebGPU's sixteen textures
//!    a stage, bind nothing more (`virtual_shadows/masks.wgsl`).
//!
//! **One layer holds the sun and eight lights, a second the other eight.** The second is there while more than eight lights
//! of the frame cast shadows ([`super::Served::wide`]); with no more, the slots are the first eight. Two layers with the sun
//! in one of its own would be three, of 8 bytes a pixel each.
//!
//! **The kernel's own textures live for the frame**: every pixel that is read is written first, so the graph gives their
//! memory to whatever else the frame needs, 12 bytes a pixel.
//!
//! **Its place.** `screen_light`'s first maker of a frame decides where the passes that write it stand. Occlusion, contact
//! shadows, these and the mirrors' clears are set up in that order, and each is of a kind no earlier than the one before
//! (`PassKind::Ao`, then `ContactShadows` for the rest), so whichever a frame lacks, the first of those it has comes first.

use alloc::vec::Vec;

use render_abi::VirtualShadows as Record;
use render_device::{
    shader_stage, BindGroupLayoutDesc, BindGroupLayoutEntry, BindGroupLayoutId, BindingType, ColorLoad, ColorTarget, Device,
    DeviceResult, PassCommand, RenderPassDesc, RenderPipelineDesc, ShaderId, TextureFormat, TextureSampleType,
    TextureViewDimension,
};

use super::chains::{self, PAGE_TEXELS};
use super::schedule::View;
use crate::gpu::Label;
use crate::graph::{PassId, PassKind, PassWork, Subresource};
use crate::kernels::vsm::layout::params;
use crate::passes::kinds::screen_pass::{bind_texture, geometry_views, size_of, texels_entry, view_of};
use crate::passes::kinds::{Run, Setup};
use crate::passes::lighting::{light_pass, screen_layer, LightLayer};
use crate::passes::scene::{own_targets, room, MAX_OWN};
use crate::passes::{render_pass, timing_tag, CoreFrame};
use crate::pipeline::keys::{self, Pass};
use crate::pipeline::{KeyState, NO_SLOT};

/// The words of a view's block (`VsmProjectParams`), and the bytes from one to the next.
pub const WORDS: usize = 56;
pub const STRIDE: usize = 256;
/// How far the receiver is moved off its surface, texels of the page read (`VSM_NORMAL_BIAS`).
pub const NORMAL_BIAS: f32 = 0.5;
/// The widest cone the sun is traced with, and a local light, degrees (`VSM_MAX_CONE_DEGREES`, `VSM_MAX_LOCAL_CONE_DEGREES`).
const WIDEST_SUN: f64 = 10.0;
const WIDEST_LOCAL: f64 = 30.0;

/// How the sun's shadow is read.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct SunLook {
    /// The Light's `shadowNormalBias`, metres.
    pub normal_bias: f32,
    /// The angle its disc is seen under times its softness, degrees; 0: a hard shadow.
    pub cone: f64,
}

/// Writes a view's block into `out` ([`WORDS`]), of its slot of `vsm.params` (`rows::ViewWords`, so of the numbers it was
/// marked with). `turn`: what turns the rays' noise.
pub fn words(out: &mut [u32], view: &[u32], record: &Record, sun: SunLook, turn: u32) {
    let of = |at: u32| view[at as usize];
    let columns = |width: u16| u32::from(width) / PAGE_TEXELS;
    let half = |degrees: f64| libm::tan(degrees.to_radians() / 2.0) as f32;
    let cone = sun.cone.clamp(0.0, WIDEST_SUN);
    out[..16].copy_from_slice(&view[params::TO_WORLD as usize..][..16]);
    out[16..20].copy_from_slice(&view[params::RAY_X as usize..][..4]);
    out[20..24].copy_from_slice(&view[params::RAY_Y as usize..][..4]);
    out[24..28].copy_from_slice(&view[params::VIEWPORT as usize..][..4]);
    let rest = [
        of(params::FAR),
        of(params::FOOTPRINT),
        of(params::FOOTPRINT_BASE),
        of(params::SUN_BIAS),
        // the sun's levels are the table's first rows
        0,
        of(params::SUN_LEVELS),
        NORMAL_BIAS.to_bits(),
        sun.normal_bias.to_bits(),
        columns(record.static_pool_width),
        columns(record.composite_pool_width),
        record.static_pages.into(),
        record.composite_pages.into(),
    ];
    out[28..40].copy_from_slice(&rest);
    out[40..44].copy_from_slice(&view[params::EYE as usize..][..4]);
    let rest = [
        if cone > 0.0 { record.sun_rays.into() } else { 0 },
        record.sun_steps.into(),
        half(cone).to_bits(),
        turn,
        of(params::LOCAL_BIAS),
        record.local_rays.into(),
        record.local_steps.into(),
        of(params::FIRST_LIGHT),
        of(params::LIGHTS),
        of(params::TILES_X),
        half(WIDEST_LOCAL).to_bits(),
        0,
    ];
    out[44..WORDS].copy_from_slice(&rest);
}

/// The packing's pass, and its render passes' label.
const NAME: &str = "vsm.masks";
const LABEL: &str = "virtualShadows/draw/masks";
const SOURCE: &str = include_str!("../../../../../shaders/virtual_shadows/masks.wgsl");
/// The pipelines' keys, after the raster's quads': of one layer and of two.
const KEYS: [u32; 2] = [66, 67];
const TARGET: ColorTarget = ColorTarget { format: TextureFormat::Rgba16Float, blend: None, write_mask: 0xf };
/// The commands of a view: its rectangle and its draw.
const VIEW_COMMANDS: usize = 3;

const fn entries() -> [BindGroupLayoutEntry; 2] {
    [
        texels_entry(0, shader_stage::FRAGMENT, TextureViewDimension::D2),
        BindGroupLayoutEntry {
            binding: 1,
            visibility: shader_stage::FRAGMENT,
            ty: BindingType::Texture {
                sample: TextureSampleType::Uint,
                dimension: TextureViewDimension::D2,
                multisampled: false,
            },
        },
    ]
}

/// The packing of the masks into `screen_light`.
#[derive(Debug)]
pub struct Masks {
    layout: Option<BindGroupLayoutId>,
    epoch: u32,
    slots: [u32; 2],
    /// Which of [`KEYS`] the frame draws with, and whether it is ready.
    at: usize,
    ready: bool,
    /// Each target set's pass this frame, and the rectangles its views drew.
    sets: [PassId; 1 + MAX_OWN],
    commands: Vec<PassCommand>,
}

impl Default for Masks {
    fn default() -> Self {
        Masks {
            layout: None,
            epoch: 0,
            slots: [NO_SLOT; 2],
            at: 0,
            ready: false,
            sets: [PassId::NONE; 1 + MAX_OWN],
            commands: Vec::new(),
        }
    }
}

impl Masks {
    pub fn reserve(&mut self) -> bool {
        room(&mut self.commands, 2 + super::VIEWS * VIEW_COMMANDS)
    }

    pub fn idle(&mut self) {
        self.sets = [PassId::NONE; 1 + MAX_OWN];
        self.ready = false;
    }

    /// Asks for both pipelines, so that a light more in the World waits for none.
    pub fn ask(&mut self, setup: &mut Setup<'_>) {
        self.idle();
        self.slots = [NO_SLOT; 2];
        self.at = usize::from(setup.frame.served.wide());
        if self.layout.is_none() || self.epoch != setup.frame.device_epoch {
            return;
        }
        for (slot, local) in self.slots.iter_mut().zip(KEYS) {
            if let Some(key) = keys::key(Pass::VirtualShadows, local) {
                *slot = setup.pipelines.request_on(key, NO_SLOT, self.epoch);
            }
        }
        self.ready = self.slots.iter().all(|&slot| setup.pipelines.state(slot) == Some(KeyState::Ready));
    }

    /// Whether a frame may read the masks: their pipelines are ready.
    pub fn ready(&self) -> bool {
        self.ready
    }

    /// Declares a pass in every target set the geometry pass draws, which clears the layers to all of the light and, in one
    /// that has a view with a mask, packs them.
    pub fn declare(&mut self, setup: &mut Setup<'_>) {
        let targets = own_targets(setup.frame, setup.graph.surface_size());
        let mut geometry = 0u32;
        geometry_views(setup.frame, setup.graph, &targets, |seen| geometry |= 1 << seen.set);
        for set in (0..=targets.count()).filter(|set| geometry & 1 << set != 0) {
            let kind = PassKind::ContactShadows;
            let masked = chains::MASKS.iter().all(|name| setup.graph.created_in(name, view_of(set)));
            let mut pass =
                light_pass(setup.graph, setup.frame, NAME, kind, LightLayer::SunMask, set, size_of(&targets, set));
            pass.work(PassWork::Fullscreen);
            if self.at == 1 {
                let (layer, clear) = screen_layer(setup.frame, LightLayer::LocalMask);
                pass.colour_at(crate::graph::names::SCREEN_LIGHT, Subresource::layer(layer), ColorLoad::Clear(clear), true);
            }
            if self.ready && masked {
                pass.sample(chains::MASKS[0]).sample(chains::MASKS[1]);
            }
            self.sets[set] = pass.id();
        }
    }

    /// Makes the layout on a new device.
    pub fn attach<D: Device>(&mut self, device: &mut D) -> DeviceResult<()> {
        if self.layout.is_some() && self.epoch == device.epoch() {
            return Ok(());
        }
        self.layout = None;
        let desc = BindGroupLayoutDesc { label: "virtualShadows/layout/masks", entries: &entries() };
        self.layout = Some(device.bind_group_layout_create(&desc)?);
        self.epoch = device.epoch();
        Ok(())
    }

    /// Records the passes of `run`, over the rectangles of `views`, each in the graph view `views_of` says.
    pub fn execute<D: Device>(
        &mut self,
        run: &Run<'_>,
        frame: &mut CoreFrame<'_, D>,
        views: &[View],
        views_of: &[u16],
    ) -> DeviceResult<()> {
        if !self.sets.iter().any(|&pass| run.has(pass)) {
            return Ok(());
        }
        let encoder = frame.device.encoder_begin(LABEL)?;
        let mut drawn = Ok(());
        for set in 0..self.sets.len() {
            if run.has(self.sets[set]) {
                let mine = views.iter().zip(views_of).filter(|&(_, &view)| view == view_of(set));
                drawn = drawn.and_then(|()| self.draw(set, frame, encoder, mine.map(|(view, _)| view.rect)));
            }
        }
        // submitted whatever happened: an encoder begun is ended
        let sent = frame.device.submit(encoder);
        drawn.and(sent)
    }

    fn draw<D: Device>(
        &mut self,
        set: usize,
        frame: &mut CoreFrame<'_, D>,
        encoder: render_device::EncoderId,
        rects: impl Iterator<Item = [u32; 4]>,
    ) -> DeviceResult<()> {
        let Some(targets) = frame.graph.targets(self.sets[set]) else {
            return Ok(());
        };
        self.commands.clear();
        // (a pass that only clears reads neither)
        let [sun, lights] = chains::MASKS.map(|name| targets.read(name));
        if let (Some(layout), Some(sun), Some(lights)) = (self.layout, sun, lights) {
            let label = Label::new(Pass::VirtualShadows.name(), "group", "masks");
            let entries = [bind_texture(0, sun), bind_texture(1, lights)];
            let group = frame.gpu.bind_group(frame.device, label, layout, &entries)?;
            let pipeline = frame.pipelines.resolve(self.slots[self.at]);
            if !pipeline.is_null() {
                self.commands.push(PassCommand::SetPipeline(pipeline));
                self.commands.push(PassCommand::SetBindGroup { index: 0, group, offset_first: 0, offset_count: 0 });
                for [x, y, width, height] in rects {
                    self.commands.push(PassCommand::SetViewport {
                        x: x as f32,
                        y: y as f32,
                        width: width as f32,
                        height: height as f32,
                        min_depth: 0.0,
                        max_depth: 1.0,
                    });
                    self.commands.push(PassCommand::SetScissor { x, y, width, height });
                    self.commands.push(PassCommand::Draw {
                        first_vertex: 0,
                        vertex_count: 3,
                        first_instance: 0,
                        instance_count: 1,
                    });
                }
            }
        }
        render_pass(
            frame.device,
            &mut frame.drawn,
            encoder,
            &RenderPassDesc {
                label: LABEL,
                color: targets.colour,
                depth: None,
                timestamp: Some(timing_tag(frame.frame.settings.frame, super::PASS_NAME)),
            },
            &self.commands,
            &[],
        )
    }

    /// Whether `key` is one of the packing's.
    pub fn owns(key: u32) -> bool {
        KEYS.contains(&keys::local(key))
    }

    /// The module both pipelines are of.
    pub const MODULE: u64 = KEYS[0] as u64;
    pub const TEXT: &str = SOURCE;

    pub fn describe<R>(&self, key: u32, shader: ShaderId, make: impl FnOnce(&RenderPipelineDesc<'_>) -> R) -> R {
        let Some(layout) = self.layout else {
            return make(&keys::unmade(shader));
        };
        let both = keys::local(key) == KEYS[1];
        make(&RenderPipelineDesc {
            label: "ignored",
            vertex_entry: "vertex_screen",
            fragment_entry: Some(if both { "fragment_both" } else { "fragment_first" }),
            layouts: &[layout],
            color_targets: if both { &[TARGET; 2] } else { &[TARGET] },
            ..keys::unmade(shader)
        })
    }
}
