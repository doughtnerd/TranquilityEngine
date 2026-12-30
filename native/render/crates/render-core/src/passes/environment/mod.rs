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

use crate::gpu::harmonics::Harmonics;
use crate::gpu::{GpuContext, PooledTexture};
use filter::{Filter, Job, Light};

/// Exponents of a map's cube: 256 texels a face, 4,096 samples a texel (`babylon/environmentRig.ts`' `ENV_SIZE`,
/// Babylon's `HDRFiltering.quality` for a map).
const MAP: (u32, u32) = (8, 12);
/// The studio's: 128 and 256 (`babylon/studioCube.ts`).
const STUDIO: (u32, u32) = (7, 8);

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

/// What a frame is lit by from everywhere.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct EnvironmentLight {
    /// The prefiltered cube's view and its generation, for group 3's binding 13; none: there is no environment light
    /// (or none yet), the intensity is 0, and the binding wants a black cube.
    pub cube: Option<(TextureViewId, u32)>,
    /// Irradiance ÷ π by the turned direction, at an intensity of 1.
    pub harmonics: Harmonics,
    /// What the harmonics and the cube's light are multiplied by: the component's intensity, the studio's share taken.
    pub intensity: f32,
    /// The rotation's cosine and sine.
    pub turn: [f32; 2],
    /// Texels a face, and the cube's last level.
    pub side: u32,
    pub last_level: u32,
    /// The cube is the map's, not the studio's: the skybox is drawn of it alone (`environment_flags::SKYBOX`), and so
    /// not while a first map is filtered.
    pub of_map: bool,
}

impl EnvironmentLight {
    /// The view's row of it, `EnvironmentLight` of `shaders/environment/light.wgsl`: the nine harmonics (w 0); the
    /// rotation's cosine and sine, the intensity, and `side`; the last level. 176 bytes.
    pub fn row(&self) -> [[f32; 4]; 11] {
        let mut row = [[0.0; 4]; 11];
        for (row, [r, g, b]) in row.iter_mut().zip(self.harmonics.0) {
            *row = [r, g, b, 0.0];
        }
        row[9] = [self.turn[0], self.turn[1], self.intensity, self.side as f32];
        row[10] = [self.last_level as f32, 0.0, 0.0, 0.0];
        row
    }
}

/// What a cube is of.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Of {
    Studio,
    /// The image's handle, the host's version of its texels, and its view's generation (another device's texture of
    /// the same handle has another).
    Image(u32, u32, u32),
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
}

impl EnvironmentState {
    /// What this frame is lit by, after its [`prepare`].
    pub fn light(&self, inputs: &EnvironmentInputs) -> EnvironmentLight {
        let turn = [libm::cosf(inputs.rotation), libm::sinf(inputs.rotation)];
        let Some(shown) = &self.shown else {
            return EnvironmentLight {
                turn,
                ..EnvironmentLight::default()
            };
        };
        let share = if shown.of == Of::Studio { studio::INTENSITY } else { 1.0 };
        EnvironmentLight {
            cube: Some((shown.view, shown.generation)),
            harmonics: shown.harmonics,
            intensity: inputs.intensity.max(0.0) * share,
            turn,
            side: shown.side,
            last_level: shown.last_level,
            of_map: shown.of != Of::Studio,
        }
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
/// ([`GpuContext::texture_answers`]) and before any pass binds what [`EnvironmentState::light`] says. What the device
/// refuses is said under its label, once; the light that was shown stays.
pub fn prepare<D: Device>(
    state: &mut EnvironmentState,
    inputs: &EnvironmentInputs,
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
