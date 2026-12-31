//! The environment's light (CM4, task D13a; rulings R158, R160, R164, R167): from an `Environment`'s map, or the studio
//! room, to what the colour pass reads: a cube prefiltered by GGX, nine spherical harmonics, and a few numbers.
//!
//! [`prepare`] is called once a frame before any pass binds, outside the graph; [`EnvironmentState::light`] then says
//! what this frame is lit by ([`EnvironmentLight`]).
//!
//! # What a frame sends
//!
//! `FrameSettings.environment_image`: a texture of light of the table (`crate::gpu`'s `textures.rs`, "Radiance"), a
//! panorama or a cube, **not filtered**, or a cube whose levels the host wrote, which is filtered already and bound as
//! it is; `environment_prefilter_version` steps when the image's texels are written again. With no image,
//! `environment_flags::STUDIO` asks for the studio room; with neither there is no environment light.
//! `environment[0]` is the light's intensity as the component has it: **the studio's share of it
//! ([`studio::INTENSITY`]) is taken here**, because only the core knows from which frame on the map is what is shown.
//!
//! # Its frames
//!
//! A map in the place of another is filtered over some thirty frames ([`filter`]), and the one before stays until it is
//! whole. A first map (none shown before) is filtered in four, since a load waits for it, with the studio room in its
//! place meanwhile, as Babylon has it while a map loads (`babylon/environmentRig.ts`). A change of the intensity, the
//! rotation or the blur changes the numbers alone. A frame like the one before draws nothing, makes nothing and
//! allocates nothing. On another device all of it is made again: the studio at once, the map when the host has sent
//! its texels again.
//!
//! **Settled** ([`EnvironmentState::settled`], `Diagnostics.environment_settled`): the version of the last image that a
//! frame was lit by, or that the device refused for good. A host waits for it (ADR 0189).
//!
//! **The image is let go** once it is settled, unless it is a filtered cube, which is what is bound: its texture is
//! destroyed ([`GpuContext::radiance_release`]) and its handle stays the host's. The cube of it is shown until the
//! host asks for another image or none, or writes its texels again, under another version. A replaced device has
//! neither, so there the host sends the texels again.
//!
//! # The conventions, each today's
//!
//! - **The world** is left-handed, +Y up, +Z forward (ADR 0164), and so is Babylon's scene: no axis is turned about.
//! - **A cube** is +X, -X, +Y, -Y, +Z, -Z, each face as WebGPU lays it out. **A panorama's** middle is +Z, a quarter of
//!   its width right of that +X, its top +Y.
//! - **The rotation** turns the environment about +Y, clockwise seen from above: at 90° what the map has at +Z stands
//!   at world +X. A world direction `d` is looked up at `(d.x·cos − d.z·sin, d.y, d.x·sin + d.z·cos)`; Babylon sets
//!   its cube's `rotationY` to minus the angle and multiplies by its row-vector matrix, which is this.
//! - **The harmonics** hold irradiance ÷ π and are looked up by the same turned direction, of the normal.
//! - **The levels**: alpha (roughness squared) is at level `0.8 · log2(side · alpha)`, Babylon's `lodGenerationScale`,
//!   256 texels a face (`ENV_SIZE`), the studio 128; 4,096 samples a texel, the studio 256.
//! - **Exposure**: a map's radiance is what its file holds; the `EXPOSURE` line of a Radiance file is not applied, as
//!   Babylon does not.

pub mod filter;
pub mod studio;

use render_abi::tables::environment_flags;
use render_abi::FrameSettings;
use render_device::{Device, DeviceResult, TextureViewId};
use render_shader::lighting::EnvironmentLight;

use crate::gpu::harmonics::Harmonics;
use crate::gpu::{GpuContext, PooledTexture};
use crate::passes::lighting::Sky;
use filter::{Filter, Job, Light};

/// Exponents of a map's cube: 256 texels a face, 4,096 samples a texel (`babylon/environmentRig.ts`' `ENV_SIZE`,
/// Babylon's `HDRFiltering.quality` for a map).
const MAP: (u32, u32) = (8, 12);
/// The studio's: 128 and 256 (`babylon/studioCube.ts`).
const STUDIO: (u32, u32) = (7, 8);

/// The textures of the GPU context's pool (`gpu::TEXTURE_SLOTS`) at most: the cube that is shown, the source and the
/// cube of the next, and the source of the one before, which the pool keeps a few frames.
pub(super) const POOL_TEXTURES: usize = 4;

/// What a frame's settings say of the environment.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct EnvironmentInputs {
    pub image: u32,
    pub version: u32,
    pub studio: bool,
    pub intensity: f32,
    /// Radians about +Y.
    pub rotation: f32,
}

impl EnvironmentInputs {
    pub fn of(settings: &FrameSettings) -> EnvironmentInputs {
        EnvironmentInputs {
            image: settings.environment_image,
            version: settings.environment_prefilter_version,
            studio: settings.environment_flags & environment_flags::STUDIO != 0,
            intensity: settings.environment[0],
            rotation: settings.environment[3],
        }
    }
}

/// What a cube is of.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Of {
    Studio,
    /// The image's handle, the host's version of its texels, and its view's generation (another device's texture of
    /// the same handle has another).
    Image(u32, u32, u32),
    /// The World's sky, by its cube: one version may be baked again (a slot's generation alone is not a cube's).
    Sky(TextureViewId, u32),
}

#[derive(Clone, Copy, Debug)]
struct Shown {
    of: Of,
    view: TextureViewId,
    generation: u32,
    /// The pool's texture; none for a cube of the table's, bound as it is.
    made: Option<PooledTexture>,
    harmonics: Harmonics,
    side: u32,
    last_level: u32,
}

/// The light of the World's sky (`crate::passes::sky`), which bakes and keeps it: shown as it is, in the World's own
/// directions, for the sky's hold the Environment's rotation.
#[derive(Clone, Copy, Debug)]
pub struct Baked {
    /// The filtered cube, its harmonics and the exponent of its side; none before a first.
    pub shown: Option<(PooledTexture, Harmonics, u32)>,
    /// The bake that the World's light stays that of; 0: it is about to change.
    pub settled: u32,
}

/// The environment across frames.
#[derive(Debug, Default)]
pub struct EnvironmentState {
    epoch: u32,
    filter: Filter,
    shown: Option<Shown>,
    job: Option<(Of, Harmonics, Job)>,
    /// What the device refused to make, the studio room and a map: not asked for again on this device.
    refused: [Option<Of>; 2],
    settled: u32,
    /// The environment is the World's sky: `settled` is of its bakes.
    of_sky: bool,
}

impl EnvironmentState {
    /// What this frame is lit by from everywhere, after its [`prepare`], for the lighting group ([`crate::passes::lighting::Given`]);
    /// none: there is no environment light, or none yet. The harmonics are those of an intensity of 1; the intensity
    /// is the component's, never below 0, the studio's share taken.
    pub fn sky(&self, inputs: &EnvironmentInputs) -> Option<Sky> {
        let shown = self.shown.as_ref()?;
        let share = if shown.of == Of::Studio { studio::INTENSITY } else { 1.0 };
        let rotation = if matches!(shown.of, Of::Sky(..)) { 0.0 } else { inputs.rotation };
        let (sine, cosine) = libm::sincosf(rotation);
        Some(Sky {
            cube: (shown.view, shown.generation),
            light: EnvironmentLight {
                harmonics: shown.harmonics.0.map(|[r, g, b]| [r, g, b, 0.0]),
                turn: [cosine, sine, inputs.intensity.max(0.0) * share, shown.side as f32],
                levels: [shown.last_level as f32, 0.0, 0.0, 0.0],
            },
        })
    }

    /// The side and the last level of the cube while the light is an image's, not the studio's: a skybox is drawn of it
    /// alone (`environment_flags::SKYBOX`), and so not while a first map is filtered.
    pub fn of_map(&self) -> Option<[f32; 2]> {
        let shown = self.shown.filter(|shown| matches!(shown.of, Of::Image(..)))?;
        Some([shown.side, shown.last_level].map(|v| v as f32))
    }

    /// The version of the last image that was shown, or refused for good, on this device; 0: none.
    pub fn settled(&self) -> u32 {
        self.settled
    }

    fn show(&mut self, gpu: &mut GpuContext, shown: Option<Shown>) {
        if let Some(made) = self.shown.and_then(|old| old.made) {
            gpu.texture_release(made);
        }
        self.shown = shown;
    }

    fn drop_job(&mut self, gpu: &mut GpuContext) {
        if let Some((_, _, job)) = self.job.take() {
            job.drop_into(gpu);
        }
    }
}

/// Moves the environment `inputs` ask for along: once a frame, after the texture table's answers
/// ([`GpuContext::texture_answers`]) and before any pass binds what [`EnvironmentState::sky`] says. What the device
/// refuses is said under its label, once; the light that was shown stays. `baked`: the World's sky is its environment.
pub fn prepare<D: Device>(
    state: &mut EnvironmentState,
    inputs: &EnvironmentInputs,
    baked: Option<&Baked>,
    gpu: &mut GpuContext,
    device: &mut D,
) {
    if state.epoch != device.epoch() {
        // (the pool forgot its textures with their device)
        state.epoch = device.epoch();
        state.shown = None;
        state.job = None;
        state.refused = [None; 2];
        state.settled = 0;
    }
    if state.of_sky != baked.is_some() {
        state.of_sky = baked.is_some();
        state.settled = 0;
    }
    if let Some(baked) = baked {
        state.drop_job(gpu);
        state.settled = baked.settled;
        let shown = baked.shown.map(|(cube, harmonics, side)| Shown {
            of: Of::Sky(cube.view, cube.generation),
            view: cube.view,
            generation: cube.generation,
            made: None,
            harmonics,
            side: 1 << side,
            last_level: side,
        });
        // (a cube of the table's may be gone; one made here lights the World until the sky does)
        let stays = shown.is_none() && state.shown.is_some_and(|shown| shown.made.is_some());
        if !stays && state.shown.map(|shown| shown.of) != shown.map(|shown| shown.of) {
            state.show(gpu, shown);
        }
        return;
    }
    if inputs.image == 0 && !inputs.studio {
        state.show(gpu, None);
        state.drop_job(gpu);
        return;
    }
    let image = match inputs.image {
        0 => None,
        image => gpu.radiance(device, image),
    };
    // a cube of the table's is shown for as long as the table has it
    let gone = |shown: &Shown| shown.made.is_none() && image.is_none_or(|image| image.view != shown.view);
    if state.shown.as_ref().is_some_and(gone) {
        state.show(gpu, None);
    }
    let asked = image.map(|image| (Of::Image(inputs.image, inputs.version, image.generation), image));
    if let Some((of, image)) = asked.filter(|(_, image)| image.filtered) {
        state.drop_job(gpu);
        if state.shown.is_none_or(|shown| shown.of != of) {
            state.show(
                gpu,
                Some(Shown {
                    of,
                    view: image.view,
                    generation: image.generation,
                    made: None,
                    harmonics: image.harmonics,
                    side: image.width,
                    last_level: image.levels - 1,
                }),
            );
        }
        state.settled = inputs.version;
        return;
    }
    // what to make: the map; and the studio, where it is asked for or nothing is shown in the map's place
    let stands = state.shown.is_some() || state.refused[0].is_some();
    let (of, light, (side, samples)) = match (stands, asked) {
        (true, Some((of, image))) => {
            let light = if image.cube {
                Light::Cube(image.view, image.generation)
            } else {
                Light::Panorama(image.view, image.generation)
            };
            (of, light, MAP)
        }
        // the image's texels are on their way, or were let go: what is shown stays
        (true, None) if inputs.image != 0 => {
            state.drop_job(gpu);
            return;
        }
        _ => (Of::Studio, Light::Studio, STUDIO),
    };
    if state.shown.is_some_and(|shown| shown.of == of) || state.refused.contains(&Some(of)) {
        state.drop_job(gpu);
        if of != Of::Studio {
            state.settled = inputs.version;
            gpu.radiance_release(device, inputs.image);
        }
        return;
    }
    if state.job.as_ref().is_some_and(|(making, ..)| *making != of) {
        state.drop_job(gpu);
    }
    let harmonics = match asked {
        Some((_, image)) if of != Of::Studio => image.harmonics,
        _ => Harmonics::default(),
    };
    let step = |state: &mut EnvironmentState, gpu: &mut GpuContext, device: &mut D| -> DeviceResult<()> {
        if !state.filter.ready(gpu, device)? {
            return Ok(());
        }
        let (_, harmonics, mut job) = match state.job.take() {
            Some(job) => job,
            None => {
                let harmonics = if of == Of::Studio { studio::light() } else { harmonics };
                (of, harmonics, Job::new(gpu, device, light, side, samples)?)
            }
        };
        let most = match &state.shown {
            Some(shown) if shown.of != Of::Studio => filter::SAMPLES_A_DRAW,
            _ => filter::SAMPLES_A_FIRST_FRAME,
        };
        match job.advance(most, &state.filter, gpu, device) {
            Ok(false) => state.job = Some((of, harmonics, job)),
            Ok(true) => {
                let made = job.finish(gpu, device)?;
                let shown = Shown {
                    of,
                    view: made.view,
                    generation: made.generation,
                    made: Some(made),
                    harmonics,
                    side: 1 << side,
                    last_level: side,
                };
                state.show(gpu, Some(shown));
            }
            Err(error) => {
                job.drop_into(gpu);
                return Err(error);
            }
        }
        Ok(())
    };
    if step(state, gpu, device).is_err() {
        state.refused[usize::from(of != Of::Studio)] = Some(of);
    }
}
