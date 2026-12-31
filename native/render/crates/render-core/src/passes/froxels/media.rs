//! What the frame's grids are filled with (`media` of `shaders/fog/media.wgsl`; CM4, task D12a): the lights' shares of
//! the fog, then each view's fog volumes and particles.

use alloc::vec::Vec;

use render_abi::{Capacities, FogVolume, FrameSettings, Light};

use super::look::drift;
use super::particles::{self, Particle, Seen};
use crate::lights::volumes::{medium, Medium, MAX_VOLUMES};
use crate::passes::scene::room;
use crate::FrameContext;

/// The words of a row of `media`, and the rows of a volume.
const ROW: usize = 4;
const VOLUME_ROWS: usize = 6;

/// Where a view's part of `media` is, in rows.
#[derive(Clone, Copy, Debug, Default)]
pub struct Held {
    /// Its first volume, and how many it has.
    pub volumes: u32,
    pub count: u32,
    /// Its first particle and its first tile's list; `None` without any.
    pub particles: Option<[u32; 2]>,
}

/// The frame's `media`.
#[derive(Debug, Default)]
pub struct Media {
    words: Vec<u32>,
    order: Vec<(f32, u32)>,
}

impl Media {
    /// Room for everything but particles, whose room grows as they come. False when memory was refused.
    pub fn reserve(&mut self, capacities: &Capacities) -> bool {
        let lights = (capacities.lights as usize).max(1).next_multiple_of(ROW);
        room(&mut self.words, lights + capacities.views as usize * MAX_VOLUMES * VOLUME_ROWS * ROW)
    }

    pub fn words(&self) -> &[u32] {
        &self.words
    }

    /// Begins a frame's: how strongly each light lights the fog. Row 0 is the default rig's sun, whose share is whole.
    pub fn begin(&mut self, frame: &FrameContext) {
        self.words.clear();
        let lights = frame.scene.rows(Light::DESC.id) as usize;
        let table = frame.scene.lights();
        // SAFETY: read between the plan that published the tables and the frame's last pass; nothing writes them.
        let shares = unsafe { table.column(Light::volumetric) };
        let of = |row: usize| if row == 0 { 1.0 } else { shares.get(row).map_or(0.0, |share| share.max(0.0)) };
        let room = self.words.capacity() / ROW * ROW;
        self.words.extend((0..lights.max(1).next_multiple_of(ROW).min(room)).map(|row| of(row).to_bits()));
    }

    /// Adds what view `view` sees: its fog volumes, as the light stage chose them, and the particles in its grid.
    pub fn view(&mut self, frame: &FrameContext, view: u32, particles: &[Particle], seen: Seen<'_>) -> Held {
        let mut held = Held { volumes: self.rows(), ..Held::default() };
        // SAFETY: as `begin`'s.
        for &row in unsafe { frame.lights.view_fog_volumes(view) } {
            let Some(record) = volume(frame, row as usize) else {
                continue;
            };
            if self.words.len() + record.len() > self.words.capacity() {
                break;
            }
            self.words.extend(record.map(f32::to_bits));
            held.count += 1;
        }
        let lists = self.rows();
        held.particles = particles::bin(particles, seen, &mut self.order, &mut self.words)
            .map(|words| [lists + (words / ROW) as u32, lists]);
        held
    }

    fn rows(&self) -> u32 {
        (self.words.len() / ROW) as u32
    }
}

/// The record of the fog volume in `row`; `None` for one whose matrix has no inverse.
fn volume(frame: &FrameContext, row: usize) -> Option<[f32; VOLUME_ROWS * ROW]> {
    let table = frame.scene.fog_volumes();
    // SAFETY: as `Media::begin`'s.
    let (noise, wind) = unsafe { (table.column(FogVolume::noise).get(row)?, table.column(FogVolume::wind)[row]) };
    let settings: &FrameSettings = &frame.settings;
    let Medium { to_unit, look, falloff } = medium(frame, row)?;
    let mut out = [0.0; VOLUME_ROWS * ROW];
    out[..12].copy_from_slice(&to_unit);
    out[12..16].copy_from_slice(&look);
    out[16..18].copy_from_slice(&[falloff, noise[0].clamp(0.0, 1.0)]);
    out[20..].copy_from_slice(&drift(settings, [wind[0], wind[1], wind[2]], noise[1]));
    Some(out)
}
