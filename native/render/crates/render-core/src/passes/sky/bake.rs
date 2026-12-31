//! The sky as the light of a World (CM4, task D12b; ADR 0112): a cube of it, drawn a face at a time by `sky/bake.wgsl`
//! and filtered as an image's is (`environment/filter.rs`), with its harmonics from the CPU's one projection
//! (`gpu/harmonics.rs`), whose texels come back from the GPU.
//!
//! **Its frames.** The host asks for a bake by its number (`SkyValues.bake_version`, `SkyBakeScheduler`'s decisions). The
//! first draws its faces in as few frames as their size lets it and filters in four, since a load waits for it; a later
//! one draws a face a frame and a share of the filter a frame, and the one before stays until it is whole. One that is
//! asked for meanwhile begins when this one is done: a clock that runs asks for the next before the last is shown. What it
//! is of (the settings, the sun, the wind, the fog) is what stood when it began.
//!
//! **A fog that the frame's lights light** has the light of the sky it covers in it, so its cube is made again, while the
//! light the fog has with it is another one than it was made with ([`ROUNDS`] times at most).

use render_device::{
    buffer_usage, texture_usage, Device, DeviceError, DeviceResult, EncoderId, ReadbackDesc, ReadbackId, ReadbackState,
    TextureViewDimension,
};

use super::kernels::{buffer, texture, Kernel, Kernels, FORMAT};
use super::look::WORDS;
use super::{Images, FACE_PLACES};
use crate::gpu::harmonics::{self, Harmonics};
use crate::gpu::{GpuContext, Label, PooledBuffer, PooledTexture, TextureSpec, ViewSpec};
use crate::passes::environment::filter::{self, Filter, Job, Light};

/// The exponent of the filtered cube's side at most, as an image's (`ENV_SIZE`), and of its samples a texel: a sky is
/// smooth, and has no sun in it to miss.
const SIDE_MOST: u32 = 8;
const SAMPLES: u32 = 10;
/// The exponent of a face's side where its harmonics are summed.
const HARMONICS_SIDE: u32 = 5;
/// The texels a first bake draws a frame, and never less than a face.
const TEXELS_A_FRAME: u32 = 6 * 256 * 256;
const ROUNDS: u32 = 3;
/// How much another light a lit fog has before its cube is made again.
const ANOTHER: f32 = 0.05;
/// The readback's channel, of the core's own.
const CHANNEL: u32 = 0x4D12_B000;

/// A bake that is done: what lights the World.
#[derive(Clone, Copy, Debug)]
pub struct Baked {
    pub version: u32,
    /// The filtered cube, seen as one, and the exponent of its side.
    pub cube: PooledTexture,
    pub side: u32,
    pub harmonics: Harmonics,
    /// The exponent of the side it was drawn at.
    drawn_at: u32,
    /// The light on the fog it was made with; how many times it was made again for it, and the frames it has been shown.
    light: Option<[f32; 3]>,
    round: u32,
    shown_for: u32,
}

/// A bake under way.
#[derive(Debug)]
struct Work {
    version: u32,
    side: u32,
    source: PooledTexture,
    texels: PooledBuffer,
    /// The faces drawn; then its levels are made and its texels asked for.
    faces: u32,
    answer: ReadbackId,
    harmonics: Option<Harmonics>,
    job: Option<Job>,
    filtered: Option<PooledTexture>,
    light: Option<[f32; 3]>,
    round: u32,
}

/// What a bake is asked for by.
#[derive(Clone, Copy, Debug)]
pub struct Ask {
    pub version: u32,
    /// Texels a face.
    pub size: u32,
    /// The light on a fog that the frame's lights light; none: the sky has no such fog.
    pub light: Option<[f32; 3]>,
}

#[derive(Debug, Default)]
pub struct Bake {
    filter: Filter,
    work: Option<Work>,
    done: Option<Baked>,
}

fn label(asset: &'static str) -> Label<'static> {
    Label::new("sky", "bake", asset)
}

/// Level `level` of the cube, its faces as layers.
const fn faces(level: u32) -> ViewSpec {
    ViewSpec { dimension: TextureViewDimension::D2Array, base_layer: 0, layer_count: 6, base_mip: level, mip_count: 1 }
}

impl Bake {
    pub fn done(&self) -> Option<&Baked> {
        self.done.as_ref()
    }

    /// The bake whose light the World's is now for good: 0 while a first is made, or one is made again for its fog.
    pub fn settled(&self, ask: &Ask) -> u32 {
        self.done.filter(|done| done.shown_for > 1 && !done.is_another(ask)).map_or(0, |done| done.version)
    }

    /// Forgets everything of a device that is gone.
    pub fn forget(&mut self) {
        *self = Bake::default();
    }

    /// Gives everything back.
    pub fn release<D: Device>(&mut self, gpu: &mut GpuContext, device: &mut D) {
        if let Some(work) = self.work.take() {
            work.drop_into(gpu, device);
        }
        if let Some(done) = self.done.take() {
            gpu.texture_release(done.cube);
        }
    }

    /// Whether [`Self::step`] begins a bake of `ask` if it is let to: the caller then writes the bake's look first.
    pub fn is_due(&self, ask: &Ask) -> bool {
        self.work.is_none()
            && ask.version != 0
            && self.done.is_none_or(|done| {
                done.version != ask.version || done.drawn_at != side_of(ask.size) || (done.shown_for > 1 && done.is_another(ask))
            })
    }

    /// Whether a bake that is under way has faces to draw.
    pub fn is_drawing(&self) -> bool {
        self.work.as_ref().is_some_and(|work| work.faces < 6)
    }

    /// Begins a bake of `ask`.
    pub fn begin<D: Device>(&mut self, ask: &Ask, gpu: &mut GpuContext, device: &mut D) -> DeviceResult<()> {
        let side = side_of(ask.size);
        let source = gpu.texture(
            device,
            label("source"),
            &TextureSpec {
                width: 1 << side,
                height: 1 << side,
                depth_or_layers: 6,
                mip_levels: side + 1,
                format: FORMAT,
                usage: texture_usage::TEXTURE_BINDING | texture_usage::STORAGE_BINDING,
                ..TextureSpec::default()
            },
        )?;
        let texels = gpu.buffer(
            device,
            label("texels"),
            texels_bytes(side) as u64,
            buffer_usage::STORAGE | buffer_usage::COPY_SRC,
        )?;
        let again = self.done.filter(|done| done.version == ask.version && done.is_another(ask));
        self.work = Some(Work {
            version: ask.version,
            side,
            source,
            texels,
            faces: 0,
            answer: ReadbackId::NULL,
            harmonics: None,
            job: None,
            filtered: None,
            light: ask.light,
            round: again.map_or(0, |done| done.round + 1),
        });
        Ok(())
    }

    /// Records the faces of this frame, and with the last of them the cube's levels and the texels' way back.
    #[allow(clippy::too_many_arguments)]
    pub fn draw<D: Device>(
        &mut self,
        kernels: &Kernels,
        look: PooledBuffer,
        places: PooledBuffer,
        around: &PooledTexture,
        images: &Images,
        gpu: &mut GpuContext,
        device: &mut D,
        encoder: EncoderId,
        frame: u32,
    ) -> DeviceResult<()> {
        let first = self.done.is_none();
        let Some(work) = self.work.as_mut().filter(|work| work.faces < 6) else {
            return Ok(());
        };
        let side = 1u32 << work.side;
        let into = gpu.texture_view(device, &work.source, label("source"), &faces(0))?;
        let count = if first { (TEXELS_A_FRAME / (side * side)).clamp(1, 6 - work.faces) } else { 1 };
        let entries = [
            buffer(0, look, WORDS as u64 * 4),
            kernels.sampler(1, false),
            texture(4, around),
            texture(5, &images.shape),
            texture(6, &images.detail),
            kernels.sampler(7, true),
            texture(8, &into),
            buffer(10, places, 16),
            images.moon.entry(11),
            images.milky_way.entry(12),
        ];
        let groups = side.div_ceil(8);
        kernels.run(gpu, device, encoder, Kernel::Face, &entries, Some(FACE_PLACES + work.faces), [groups, groups, count])?;
        work.faces += count;
        if work.faces < 6 {
            return Ok(());
        }
        for level in 1..=work.side {
            let above = gpu.texture_view(device, &work.source, label("source"), &faces(level - 1))?;
            let into = gpu.texture_view(device, &work.source, label("source"), &faces(level))?;
            let groups = (side >> level).div_ceil(8);
            let entries = [texture(2, &above), texture(8, &into)];
            kernels.run(gpu, device, encoder, Kernel::Reduce, &entries, None, [groups, groups, 6])?;
        }
        let level = work.side.saturating_sub(HARMONICS_SIDE);
        let of = gpu.texture_view(device, &work.source, label("source"), &faces(level))?;
        let groups = (side >> level).div_ceil(8);
        let entries = [texture(2, &of), buffer(9, work.texels, 0)];
        kernels.run(gpu, device, encoder, Kernel::Texels, &entries, None, [groups, groups, 6])?;
        work.ask(device, encoder, frame);
        Ok(())
    }

    /// Moves a bake whose faces are drawn along, once a frame before anything is drawn: the filter's share, and the
    /// harmonics once their texels are there. `scratch` holds the texels ([`SCRATCH_BYTES`]).
    pub fn advance<D: Device>(
        &mut self,
        scratch: &mut [u8],
        gpu: &mut GpuContext,
        device: &mut D,
        frame: u32,
    ) -> DeviceResult<()> {
        if let Some(done) = self.done.as_mut() {
            done.shown_for = done.shown_for.saturating_add(1);
        }
        let first = self.done.is_none();
        let Some(work) = self.work.as_mut().filter(|work| work.faces == 6) else {
            return Ok(());
        };
        if work.harmonics.is_none() {
            match device.readback_state(work.answer) {
                ReadbackState::Ready => {
                    let bytes = texels_bytes(work.side);
                    let texels = scratch.get_mut(..bytes).ok_or(DeviceError::BadDescriptor)?;
                    device.readback_take(work.answer, texels)?;
                    let side = 1 << work.side.min(HARMONICS_SIDE);
                    let mut of = [Harmonics::default(); 6];
                    for ((face, of), texels) in of.iter_mut().enumerate().zip(texels.chunks_exact(bytes / 6)) {
                        *of = harmonics::face(face as u32, side, texels);
                    }
                    work.harmonics = Some(Harmonics::sum(&of));
                }
                ReadbackState::Pending => {}
                // (dropped, or every place was taken: asked for again, the texels are still there)
                ReadbackState::Gone => {
                    let encoder = device.encoder_begin("sky/bake/texels")?;
                    work.ask(device, encoder, frame);
                    device.submit(encoder)?;
                }
            }
        }
        if work.filtered.is_none() && self.filter.ready(gpu, device)? {
            let mut job = match work.job.take() {
                Some(job) => job,
                None => {
                    let whole = ViewSpec { dimension: TextureViewDimension::Cube, mip_count: work.side + 1, ..faces(0) };
                    let cube = gpu.texture_view(device, &work.source, label("source"), &whole)?;
                    let light = Light::Cube(cube.view, cube.generation);
                    Job::new(gpu, device, light, work.side.min(SIDE_MOST), SAMPLES)?
                }
            };
            let most = if first { filter::SAMPLES_A_FIRST_FRAME } else { filter::SAMPLES_A_DRAW };
            match job.advance(most, &self.filter, gpu, device) {
                Ok(true) => work.filtered = Some(job.finish(gpu, device)?),
                Ok(false) => work.job = Some(job),
                Err(error) => {
                    job.drop_into(gpu);
                    return Err(error);
                }
            }
        }
        let (Some(cube), Some(harmonics)) = (work.filtered, work.harmonics) else {
            return Ok(());
        };
        let done = Baked {
            version: work.version,
            cube,
            side: work.side.min(SIDE_MOST),
            harmonics,
            drawn_at: work.side,
            light: work.light,
            round: work.round,
            shown_for: 0,
        };
        if let Some(mut work) = self.work.take() {
            work.filtered = None;
            work.drop_into(gpu, device);
        }
        if let Some(before) = self.done.replace(done) {
            gpu.texture_release(before.cube);
        }
        Ok(())
    }
}

/// The exponent of a face's side of `size` texels.
fn side_of(size: u32) -> u32 {
    size.clamp(16, 1024).ilog2()
}

/// The bytes of the texels the harmonics of a cube of 2^`side` a face are summed over.
const fn texels_bytes(side: u32) -> usize {
    let side = if side < HARMONICS_SIDE { side } else { HARMONICS_SIDE };
    6 * 8 * (1 << (2 * side))
}
/// At most.
pub const SCRATCH_BYTES: usize = texels_bytes(HARMONICS_SIDE);

impl Baked {
    /// Whether a lit fog has another light by now than this was made with.
    fn is_another(&self, ask: &Ask) -> bool {
        let (Some(now), Some(then)) = (ask.light, self.light) else {
            return ask.light.is_some() != self.light.is_some() && self.version == ask.version;
        };
        let most = now.iter().chain(&then).fold(0.0f32, |most, c| most.max(*c));
        self.round < ROUNDS && now.iter().zip(then).any(|(now, then)| (now - then).abs() > ANOTHER * most)
    }
}

impl Work {
    /// Asks for the texels. Refused (every place for an answer is taken): asked again the next frame.
    fn ask<D: Device>(&mut self, device: &mut D, encoder: EncoderId, frame: u32) {
        let desc = ReadbackDesc {
            source: self.texels.id,
            offset: 0,
            size: texels_bytes(self.side) as u64,
            channel: CHANNEL,
            frame,
        };
        self.answer = device.readback_request(encoder, &desc).unwrap_or(ReadbackId::NULL);
    }

    fn drop_into<D: Device>(self, gpu: &mut GpuContext, device: &mut D) {
        device.readback_cancel(self.answer);
        gpu.texture_release(self.source);
        gpu.buffer_release(self.texels);
        if let Some(job) = self.job {
            job.drop_into(gpu);
        }
        if let Some(cube) = self.filtered {
            gpu.texture_release(cube);
        }
    }
}
