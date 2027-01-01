//! The light atlas (task D9b; `graph::names::LIGHT_ATLAS`): the light cookies' pictures and the lights' photometric
//! profiles, one texture that every lit pixel's lights read (`lighting/cookies.wgsl`).
//!
//! **What it holds.** A square of the tier's side (`FrameSettings.cookie_atlas_size`) with each cookie's rectangle and its
//! border where the host's allocator put it (`lights/cookieAtlas.ts`), down [`LEVELS`] levels; under the square
//! [`PROFILES`] rows, the last row the first profile's, a sample a texel in alpha, which the sRGB format leaves linear.
//!
//! **What a frame sends**: a `CookieRect` for each cookie its lights have, and `IesProfile`s, all of them or some in turn. A
//! row stays as it was last sent until it is sent again, so a frame's records may be lost (a merged packet keeps the
//! later frame's alone) and what they said comes back with the next ones. Rows past [`COOKIES`] or [`PROFILES`] are not held.
//!
//! **What a frame draws**: the rows whose image, place, projection or version is not the one last drawn, each once, and
//! nothing else ([`LightAtlas::execute`], `shaders/cookies/atlas.wgsl`): level 0 from the image, each level from the one
//! above it. A row whose image is not whole yet, or whose pipelines are not, waits. A row sent for a place that another
//! has is the cookie that came where the other went: the other is forgotten. **A light has its cookie from the frame
//! after it was drawn** ([`LightAtlas::cookie`]): the lights' records are made before the frame's passes run.
//!
//! **The texture** is the graph's, persistent: it is declared while a frame has records, and [`KEPT_FRAMES`] after, so a lamp
//! that flickers keeps its picture; then its memory goes. A lost device, another side and a frame without a surface empty it, and
//! everything is drawn again.

use alloc::vec::Vec;

use render_abi::tables::cookie_projection;
use render_abi::{CookieRect, IesProfile, Status};
use render_device::{
    buffer_usage, shader_stage, texture_usage, BindGroupLayoutDesc, BindGroupLayoutEntry, BindGroupLayoutId,
    BindingResource, BindingType, ColorAttachment, ColorLoad, ColorTarget, CullMode, Device, DeviceError, DeviceResult,
    EncoderId, FrontFace, PassCommand, PipelineId, PipelineState, RenderPassDesc, RenderPipelineDesc, ShaderId,
    TextureFormat, TextureSampleType, TextureViewDimension, TextureViewId, TextureWrite, Topology,
};

use crate::gpu::{BindEntry, GpuContext, Label, PooledBuffer, PooledTexture, ViewSpec};
use crate::graph::{names, GraphState, PassId, PassKind, Subresource, TextureDecl};
use crate::passes::kinds::Run;
use crate::passes::scene::bytes_of;
use crate::passes::{render_pass, CoreFrame};
use crate::FrameContext;

/// The shader (`native/render/shaders/cookies/atlas.wgsl`), as the file has it.
const SOURCE: &str = include_str!("../../../../../../shaders/cookies/atlas.wgsl");
/// The graph pass.
const PASS: &str = "lightAtlas";
/// Cookies at once: the most a tier may have (`cookieLights`, 64), and the shader's array.
const COOKIES: usize = 64;
/// Profiles at once.
const PROFILES: usize = 64;
/// Samples a profile.
const SAMPLES: usize = 180;
/// Levels: a cookie's largest rectangle, 512 texels, down to 4.
const LEVELS: u32 = 8;
/// Texels a row at least, so that a profile fits where the tier has no cookies.
const LEAST_WIDTH: u32 = 256;
/// Texels of a cookie's own picture round it (`COOKIE_BORDER`).
const BORDER: u32 = 4;
/// The frames the texture outlives the last record that was sent.
const KEPT_FRAMES: u32 = 600;
const FORMAT: TextureFormat = TextureFormat::Rgba8UnormSrgb;
/// Words of a cookie in the shader's block.
const WORDS: usize = 8;
/// The two pipelines' fragments: level 0, and the others.
const ENTRIES: [&str; 2] = ["fs_picture", "fs_level"];

/// Where a cookie's picture is in the atlas: its rectangle in texels, without its border, and its levels.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Place {
    pub(super) x: u16,
    pub(super) y: u16,
    pub(super) width: u16,
    pub(super) height: u16,
    pub(super) mips: u8,
    projection: u8,
}

impl Place {
    /// Whether the two, borders and all, share a texel.
    fn meets(&self, other: &Place) -> bool {
        let clear = |a: u16, size: u16, b: u16| u32::from(a) + u32::from(size) + 2 * BORDER <= u32::from(b);
        !(clear(self.x, self.width, other.x)
            || clear(other.x, other.width, self.x)
            || clear(self.y, self.height, other.y)
            || clear(other.y, other.height, self.y))
    }

    /// Whether it is, borders and all, in a square of `side` texels.
    fn fits(&self, side: u32) -> bool {
        let inside = |at: u16, size: u16| {
            size != 0 && u32::from(at) >= BORDER && u32::from(at) + u32::from(size) + BORDER <= side
        };
        inside(self.x, self.width) && inside(self.y, self.height)
    }
}

/// What a row's picture is of: the image and the version of its texels, and where.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Picture {
    image: u32,
    version: u32,
    place: Place,
}

#[derive(Clone, Copy, Debug, Default)]
struct Cookie {
    asked: Option<Picture>,
    drawn: Option<Picture>,
}

#[derive(Clone, Copy, Debug)]
struct Profile {
    samples: [u8; SAMPLES],
    held: bool,
    drawn: bool,
}

/// The device's objects.
#[derive(Debug, Default)]
struct Drawing {
    layout: BindGroupLayoutId,
    shader: ShaderId,
    pipelines: [PipelineId; ENTRIES.len()],
    /// The cookies' block.
    block: Option<PooledBuffer>,
    /// The device refused one of them for good.
    refused: bool,
}

/// See the module's notes.
#[derive(Debug)]
pub(in crate::passes::lighting) struct LightAtlas {
    epoch: u32,
    /// The square's side, 0 for none.
    side: u32,
    pass: PassId,
    /// The frames since one had a record; none: the texture is not there.
    idle: Option<u32>,
    cookies: Vec<Cookie>,
    profiles: Vec<Profile>,
    drawing: Drawing,
    block: Vec<u32>,
    commands: Vec<PassCommand>,
}

impl Default for LightAtlas {
    fn default() -> Self {
        LightAtlas {
            epoch: 0,
            side: 0,
            pass: PassId::NONE,
            idle: None,
            cookies: Vec::new(),
            profiles: Vec::new(),
            drawing: Drawing::default(),
            block: Vec::new(),
            commands: Vec::new(),
        }
    }
}

impl LightAtlas {
    /// Room for every row, in `frame_begin`, once. False when memory was refused.
    pub(super) fn reserve(&mut self) -> bool {
        const NO_PROFILE: Profile = Profile { samples: [0; SAMPLES], held: false, drawn: false };
        if !self.profiles.is_empty() {
            return true;
        }
        let room = self.cookies.try_reserve_exact(COOKIES).is_ok()
            && self.block.try_reserve_exact(COOKIES * WORDS).is_ok()
            && self.commands.try_reserve_exact(1 + 2 * COOKIES).is_ok()
            && self.profiles.try_reserve_exact(PROFILES).is_ok();
        if room {
            self.cookies.resize(COOKIES, Cookie::default());
            self.profiles.resize(PROFILES, NO_PROFILE);
        }
        room
    }

    /// Takes the frame's records and declares the texture, with the pass that draws into it. Before the lights' records are
    /// made ([`super::Lights::pack`]), and after [`Self::reserve`].
    pub(in crate::passes::lighting) fn setup(&mut self, graph: &mut GraphState, frame: &FrameContext) {
        self.pass = PassId::NONE;
        if self.profiles.is_empty() {
            return;
        }
        let side = frame.settings.cookie_atlas_size;
        if self.epoch != frame.device_epoch {
            self.empty();
        }
        if self.side != side {
            // (another square, in which every cookie has another place)
            self.empty();
            self.cookies.fill(Cookie::default());
            self.side = side;
        }
        let mut sent = false;
        for rect in frame.records.each::<CookieRect>() {
            sent = true;
            self.ask(&rect);
        }
        for profile in frame.records.each::<IesProfile>() {
            sent = true;
            if let Some(row) = self.profiles.get_mut(profile.row as usize) {
                if !row.held || row.samples != profile.samples {
                    *row = Profile { samples: profile.samples, held: true, drawn: false };
                }
            }
        }
        self.idle = if sent { Some(0) } else { self.idle.map(|frames| frames + 1).filter(|&frames| frames < KEPT_FRAMES) };
        if self.idle.is_none() || graph.surface_size().contains(&0) {
            self.empty();
            return;
        }
        let [width, height] = self.size();
        let decl = TextureDecl::fixed(FORMAT, width, height)
            .mips(LEVELS)
            .usage(texture_usage::RENDER_ATTACHMENT | texture_usage::TEXTURE_BINDING | texture_usage::COPY_DST)
            .persistent();
        let mut pass = graph.add_pass(PASS);
        // (before the many lights, the first that read it)
        pass.kind(PassKind::ManyLights);
        pass.create(names::LIGHT_ATLAS, decl)
            .colour_at(names::LIGHT_ATLAS, Subresource::layer(0), ColorLoad::Load, true);
        self.pass = pass.id();
    }

    fn ask(&mut self, rect: &CookieRect) {
        let at = rect.row as usize;
        if at >= self.cookies.len() {
            return;
        }
        let place = Place {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
            mips: rect.mips.clamp(1, LEVELS as u8),
            projection: rect.projection,
        };
        let there = rect.image != 0 && rect.projection != cookie_projection::NONE && place.fits(self.side);
        let asked = there.then_some(Picture { image: rect.image, version: rect.version, place });
        let held = self.cookies[at];
        if asked == held.asked {
            return;
        }
        // whoever had the place before is gone from it
        for cookie in &mut self.cookies {
            if asked.is_some() && cookie.asked.is_some_and(|held| held.place.meets(&place)) {
                *cookie = Cookie::default();
            }
        }
        self.cookies[at] = Cookie { asked, drawn: held.drawn.filter(|drawn| asked.is_some() && drawn.place == place) };
    }

    /// The texture holds nothing any more.
    fn empty(&mut self) {
        for cookie in &mut self.cookies {
            cookie.drawn = None;
        }
        for profile in &mut self.profiles {
            profile.drawn = false;
        }
        self.idle = None;
    }

    /// The texture's sides, texels.
    pub(super) fn size(&self) -> [u32; 2] {
        [self.side.max(LEAST_WIDTH), self.side + PROFILES as u32]
    }

    /// Where the picture is of a light whose `cookie` column is `cookie` (its row plus one); `None`: it has none, or none
    /// yet.
    pub(super) fn cookie(&self, cookie: u32) -> Option<&Place> {
        // (with new texels to come its picture is still the old one, there: `ask` forgets one that moved)
        Some(&self.cookies.get((cookie as usize).checked_sub(1)?)?.drawn.as_ref()?.place)
    }

    /// `ies`, a light's column (its profile's row plus one), where the profile is in the atlas; else 0.
    pub(super) fn profile(&self, ies: u32) -> u32 {
        let row = (ies as usize).checked_sub(1).and_then(|row| self.profiles.get(row));
        if row.is_some_and(|row| row.held && row.drawn) { ies } else { 0 }
    }

    /// Draws what changed, where `run` has the pass.
    pub(in crate::passes::lighting) fn execute<D: Device>(&mut self, run: &Run<'_>, frame: &mut CoreFrame<'_, D>) -> Status {
        if !run.has(self.pass) {
            return Status::Ok;
        }
        let Some(atlas) = frame.graph.texture(names::LIGHT_ATLAS) else {
            return Status::Ok;
        };
        if self.epoch != frame.device.epoch() {
            // (the ids went with their device)
            self.epoch = frame.device.epoch();
            self.drawing = Drawing::default();
        }
        if !frame.graph.history_valid(names::LIGHT_ATLAS) {
            let idle = self.idle;
            self.empty();
            self.idle = idle;
        }
        match self.write_profiles(&atlas, frame).and_then(|()| self.draw_cookies(&atlas, frame)) {
            Err(DeviceError::Lost) => Status::Device,
            Err(_) => {
                self.drawing.refused = true;
                let words = format_args!("the device could not draw the light cookies: their lights shine without them");
                frame.frame.results.push_refused_as(Status::BadArgument, "lighting/cookies", 0, words);
                Status::Ok
            }
            Ok(()) => Status::Ok,
        }
    }

    fn write_profiles<D: Device>(&mut self, atlas: &PooledTexture, frame: &mut CoreFrame<'_, D>) -> DeviceResult<()> {
        let last = self.size()[1] - 1;
        for (at, profile) in self.profiles.iter_mut().enumerate() {
            if !profile.held || profile.drawn {
                continue;
            }
            let mut texels = [0u8; SAMPLES * 4];
            for (texel, sample) in texels.chunks_exact_mut(4).zip(profile.samples) {
                texel[3] = sample;
            }
            let write = TextureWrite {
                mip: 0,
                origin: [0, last - at as u32, 0],
                size: [SAMPLES as u32, 1, 1],
                bytes_per_row: texels.len() as u32,
                rows_per_image: 1,
            };
            frame.device.texture_write(atlas.texture, &write, &texels)?;
            profile.drawn = true;
        }
        Ok(())
    }

    fn draw_cookies<D: Device>(&mut self, atlas: &PooledTexture, frame: &mut CoreFrame<'_, D>) -> DeviceResult<()> {
        let waits = |cookie: &Cookie| cookie.asked.is_some() && cookie.asked != cookie.drawn;
        if self.drawing.refused || !self.cookies.iter().any(waits) || !self.drawing.ready(frame.gpu, frame.device)? {
            return Ok(());
        }
        // those whose image is there, a bit a row
        let mut now = 0u64;
        let mut levels = 0;
        for (at, cookie) in self.cookies.iter().enumerate() {
            let Some(asked) = cookie.asked.filter(|_| waits(cookie)) else {
                continue;
            };
            if frame.gpu.material_binding(frame.device, 0, asked.image, 0)?.textured {
                now |= 1 << at;
                levels = levels.max(u32::from(asked.place.mips));
            }
        }
        if now == 0 {
            return Ok(());
        }
        let block = self.write_block(frame)?;
        let encoder = frame.device.encoder_begin("lighting/atlas/cookies")?;
        let mut drawn = Ok(());
        for level in 0..levels {
            drawn = drawn.and_then(|()| self.draw_level(level, now, atlas, block, encoder, frame));
        }
        // submitted whatever happened: an encoder begun is ended
        let sent = frame.device.submit(encoder);
        drawn.and(sent)?;
        for cookie in self.cookies.iter_mut().enumerate().filter(|(at, _)| now & 1 << at != 0).map(|(_, cookie)| cookie) {
            cookie.drawn = cookie.asked;
        }
        Ok(())
    }

    /// The block of every row, written whole.
    fn write_block<D: Device>(&mut self, frame: &mut CoreFrame<'_, D>) -> DeviceResult<PooledBuffer> {
        let [width, height] = self.size();
        self.block.clear();
        for cookie in &self.cookies {
            let place = cookie.asked.map_or(Place::default(), |asked| asked.place);
            let rect = [place.x, place.y, place.width, place.height].map(u32::from);
            self.block.extend(rect);
            self.block.extend([u32::from(place.projection), u32::from(place.mips), width, height]);
        }
        let block = match self.drawing.block {
            Some(block) => block,
            None => {
                let label = Label::new("lighting", "atlas", "cookies");
                let bytes = (COOKIES * WORDS * 4) as u64;
                let usage = buffer_usage::UNIFORM | buffer_usage::COPY_DST;
                *self.drawing.block.insert(frame.gpu.buffer(frame.device, label, bytes, usage)?)
            }
        };
        frame.device.buffer_write(block.id, 0, bytes_of(&self.block))?;
        Ok(block)
    }

    /// Level `level` of the cookies `now` that have it: each from its image, or all from the level above.
    fn draw_level<D: Device>(
        &mut self,
        level: u32,
        now: u64,
        atlas: &PooledTexture,
        block: PooledBuffer,
        encoder: EncoderId,
        frame: &mut CoreFrame<'_, D>,
    ) -> DeviceResult<()> {
        let one = |mip| ViewSpec { dimension: TextureViewDimension::D2, base_layer: 0, layer_count: 1, base_mip: mip, mip_count: 1 };
        let label = Label::new("lighting", "atlas", "level");
        let block = bind_block(block);
        self.commands.clear();
        self.commands.push(PassCommand::SetPipeline(self.drawing.pipelines[usize::from(level != 0)]));
        if level != 0 {
            let above = frame.gpu.texture_view(frame.device, atlas, label, &one(level - 1))?;
            let group = frame.gpu.bind_group(frame.device, label, self.drawing.layout, &[block, bind_picture(above.view, above.generation)])?;
            self.commands.push(set_group(group));
        }
        for at in (0..self.cookies.len()).filter(|at| now & 1 << at != 0) {
            let Some(asked) = self.cookies[at].asked.filter(|asked| level < u32::from(asked.place.mips)) else {
                continue;
            };
            if level == 0 {
                let image = frame.gpu.material_binding(frame.device, 0, asked.image, 0)?;
                let label = Label::new("lighting", "atlas", "image");
                let group = [block, bind_picture(image.view, image.generation)];
                let group = frame.gpu.bind_group(frame.device, label, self.drawing.layout, &group)?;
                self.commands.push(set_group(group));
            }
            self.commands.push(PassCommand::Draw {
                first_vertex: 6 * level,
                vertex_count: 6,
                first_instance: at as u32,
                instance_count: 1,
            });
        }
        let into = frame.gpu.texture_view(frame.device, atlas, label, &one(level))?;
        render_pass(
            frame.device,
            &mut frame.drawn,
            encoder,
            &RenderPassDesc {
                label: "lighting/atlas/level",
                color: &[ColorAttachment { view: into.view, load: ColorLoad::Load, store: true }],
                depth: None,
                timestamp: None,
            },
            &self.commands,
            &[],
        )
    }
}

fn bind_block(block: PooledBuffer) -> BindEntry {
    BindEntry {
        binding: 0,
        resource: BindingResource::Buffer { buffer: block.id, offset: 0, size: (COOKIES * WORDS * 4) as u64 },
        generation: block.generation,
    }
}

const fn bind_picture(view: TextureViewId, generation: u32) -> BindEntry {
    BindEntry { binding: 1, resource: BindingResource::TextureView(view), generation }
}

const fn set_group(group: render_device::BindGroupId) -> PassCommand {
    PassCommand::SetBindGroup { index: 0, group, offset_first: 0, offset_count: 0 }
}

impl Drawing {
    /// Whether everything is made and compiled on `device`; asked for on the first call. An error once the device has
    /// refused any of it.
    fn ready<D: Device>(&mut self, gpu: &mut GpuContext, device: &mut D) -> DeviceResult<bool> {
        if self.pipelines[ENTRIES.len() - 1].is_null() {
            self.make(gpu, device)?;
        }
        let mut ready = true;
        for pipeline in self.pipelines {
            match device.render_pipeline_state(pipeline) {
                PipelineState::Ready => {}
                PipelineState::Pending => ready = false,
                PipelineState::Failed => return Err(DeviceError::Unsupported),
            }
        }
        Ok(ready)
    }

    fn make<D: Device>(&mut self, gpu: &mut GpuContext, device: &mut D) -> DeviceResult<()> {
        if self.shader.is_null() {
            self.shader = gpu.shader(device, Label::new("lighting", "atlas", "shader"), SOURCE)?;
        }
        if self.layout.is_null() {
            self.layout = device.bind_group_layout_create(&BindGroupLayoutDesc {
                label: "lighting/atlas/layout",
                entries: &[
                    BindGroupLayoutEntry {
                        binding: 0,
                        visibility: shader_stage::VERTEX | shader_stage::FRAGMENT,
                        ty: BindingType::UniformBuffer { dynamic_offset: false, min_size: (COOKIES * WORDS * 4) as u64 },
                    },
                    BindGroupLayoutEntry {
                        binding: 1,
                        visibility: shader_stage::FRAGMENT,
                        ty: BindingType::Texture {
                            sample: TextureSampleType::Float { filterable: false },
                            dimension: TextureViewDimension::D2,
                            multisampled: false,
                        },
                    },
                ],
            })?;
        }
        for (pipeline, entry) in self.pipelines.iter_mut().zip(ENTRIES) {
            if !pipeline.is_null() {
                continue;
            }
            *pipeline = gpu.render_pipeline(
                device,
                Label::new("lighting", "atlas", entry),
                &RenderPipelineDesc {
                    label: entry,
                    shader: self.shader,
                    vertex_entry: "vs_cookie",
                    fragment_entry: Some(entry),
                    layouts: &[self.layout],
                    vertex_buffers: &[],
                    topology: Topology::TriangleList,
                    cull: CullMode::None,
                    front_face: FrontFace::Ccw,
                    depth: None,
                    color_targets: &[ColorTarget { format: FORMAT, blend: None, write_mask: 0xf }],
                    samples: 1,
                },
            )?;
        }
        Ok(())
    }
}
