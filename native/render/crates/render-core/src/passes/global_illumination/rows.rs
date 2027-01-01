//! What lights the World and what it is lit on, as the kernels read them: the field's instances' mean colours
//! (`src/engine/render/gi/materials.ts`), and the frame's lights (`gi/lights.ts`).
//!
//! **The lights are the frame's own** (`lighting::each_world_light`): what lights a surface lights the World, and a
//! light that is off, or baked in a World whose global illumination is off, is in neither. The main sun is the kernels'
//! sun. Another is a point so far away that its light falls alike everywhere ([`FAR`]), so it is in every cell of the
//! lights' grid: such lights stand first in the table, where a full cell leaves none of them out.
//!
//! **An area light is a disc as large** (`GiLight.source`) that shines half a sphere, as a cosine's; a tube shines all
//! round. So what it lights from afar is what the surfaces' own integral finds, and what stands close to it is no brighter
//! than the light itself. (Unreal leaves an area light's shape out of its surface cache's light too, but for its source
//! radius.)

use alloc::vec::Vec;

use render_abi::tables::{area_shape, light_kind};
use render_abi::FieldInstance;
use render_device::{Device, DeviceResult};
use render_shader::lighting::SUNS;

use super::world::{Sun, COOKIE_WORDS};
use crate::gpu::PooledBuffer;
use crate::kernels::gi::layout::{gi_light, gi_light_flags, gi_light_kind, gi_material, gi_material_flags};
use crate::passes::lighting::{Sent, WorldLight};
use crate::passes::scene::{bytes_of, fill, room};
use crate::scene::SceneOut;

/// The words of a light and of a colour's row.
pub const LIGHT_WORDS: usize = gi_light::WORDS as usize;
pub const COLOUR_WORDS: usize = gi_material::WORDS as usize;
/// Metres to a sun that stands in the table.
const FAR: f32 = 100_000.0;
/// The tangent of half the sun's disc.
const SUN_CONE: f32 = 0.0047;

/// What a cookie's row says its light is (`lights/cookieRows.ts`' `COOKIE_KINDS`).
mod cookie_kind {
    pub const SPOT: f32 = 1.0;
    pub const POINT: f32 = 2.0;
    pub const DIRECTIONAL: f32 = 3.0;
    pub const AREA: f32 = 4.0;
}

/// The colours of the field's instances, a row an instance.
#[derive(Debug, Default)]
pub struct Colours {
    words: Vec<u32>,
    /// The rows that are not on the device yet: the first, and the one after the last.
    changed: [usize; 2],
}

impl Colours {
    /// Takes the rows that were written; every row where `anew`. False when there is no memory.
    pub fn follow(&mut self, scene: &SceneOut, anew: bool) -> bool {
        let table = scene.field_instances();
        // SAFETY: after the plan nothing writes the table until the next frame begins (R38).
        let (albedo, emission) =
            unsafe { (table.column(FieldInstance::albedo), table.column(FieldInstance::emission)) };
        let rows = albedo.len();
        if !fill(&mut self.words, rows * COLOUR_WORDS, 0) {
            return false;
        }
        let mut take = |row: usize| {
            let held = &mut self.words[row * COLOUR_WORDS..][..COLOUR_WORDS];
            let now = colour(albedo[row], emission[row]);
            if held != now {
                held.copy_from_slice(&now);
                let [first, end] = self.changed;
                self.changed = if first < end { [first.min(row), end.max(row + 1)] } else { [row, row + 1] };
            }
        };
        if anew {
            (0..rows).for_each(take);
        } else {
            // SAFETY: between the plan that published this and the next `frame_begin`.
            unsafe { scene.written(FieldInstance::DESC.id).rows() }.iter().for_each(|&row| take(row as usize));
        }
        true
    }

    /// The rows there are.
    pub fn rows(&self) -> u32 {
        (self.words.len() / COLOUR_WORDS) as u32
    }

    /// Writes what changed into `buffer`; every row where it holds none (`kept` false).
    pub fn write<D: Device>(&mut self, device: &mut D, buffer: PooledBuffer, kept: bool) -> DeviceResult<()> {
        let [first, end] = if kept { self.changed } else { [0, self.rows() as usize] };
        if first < end {
            let words = &self.words[first * COLOUR_WORDS..end * COLOUR_WORDS];
            device.buffer_write(buffer.id, (first * COLOUR_WORDS) as u64 * 4, bytes_of(words))?;
        }
        self.changed = [0; 2];
        Ok(())
    }
}

/// A row (`GiMaterialTable.set`).
fn colour(albedo: [f32; 4], emission: [f32; 3]) -> [u32; COLOUR_WORDS] {
    let mut row = [0; COLOUR_WORDS];
    let [r, g, b, opacity] = albedo;
    let light = emission.map(|channel| channel.max(0.0));
    for (at, value) in [r, g, b].into_iter().enumerate() {
        row[gi_material::ALBEDO as usize + at] = value.max(0.0).to_bits();
        row[gi_material::EMISSIVE as usize + at] = light[at].to_bits();
    }
    row[gi_material::OPACITY as usize] = opacity.clamp(0.0, 1.0).to_bits();
    row[gi_material::FLAGS as usize] = if light != [0.0; 3] { gi_material_flags::EMISSIVE } else { 0 };
    row
}

/// The frame's lights.
#[derive(Debug, Default)]
pub struct Lights {
    words: Vec<u32>,
    sent: Sent,
    sun: Sun,
}

impl Lights {
    /// Room for `lights` rows of the light table. False when memory was refused.
    pub fn reserve(&mut self, lights: usize) -> bool {
        let words = (lights + SUNS) * LIGHT_WORDS;
        room(&mut self.words, words) && self.sent.reserve(words)
    }

    pub fn begin(&mut self) {
        self.words.clear();
        self.sun = Sun::default();
    }

    /// Takes the next of the frame's lights, the main sun first. `atlas`: the cookies' atlas' sides, texels.
    pub fn add(&mut self, light: &WorldLight, atlas: [u32; 2]) {
        let main = self.words.is_empty() && self.sun == Sun::default();
        if light.kind == light_kind::DIRECTIONAL && main {
            self.sun = Sun {
                direction: light.direction.map(|way| -way),
                irradiance: light.radiance,
                cone_tan: SUN_CONE,
                cookie: cookie(light, atlas),
            };
        } else if self.words.capacity() - self.words.len() >= LIGHT_WORDS {
            self.words.extend_from_slice(&row(light, atlas));
        }
    }

    pub fn sun(&self) -> Sun {
        self.sun
    }

    pub fn count(&self) -> u32 {
        (self.words.len() / LIGHT_WORDS) as u32
    }

    /// Whether they are others than were last written.
    pub fn changed(&self) -> bool {
        !self.sent.holds(&self.words)
    }

    /// Writes into `buffer` what changed; all of it where it does not hold the last rows (`kept`).
    pub fn write<D: Device>(&mut self, device: &mut D, buffer: PooledBuffer, kept: bool) -> DeviceResult<()> {
        self.sent.write(device, buffer, kept, &self.words)
    }
}

/// A light's row (`GI_LIGHT`).
fn row(light: &WorldLight, atlas: [u32; 2]) -> [u32; LIGHT_WORDS] {
    let (mut position, mut range, mut colour) = (light.position, light.range.max(0.0), light.radiance);
    let (mut kind, mut edges, mut source) = (gi_light_kind::POINT, [-1.0, -1.0], 0.0);
    match light.kind {
        light_kind::DIRECTIONAL => {
            position = light.direction.map(|way| -way * FAR);
            range = 0.0;
            colour = colour.map(|channel| channel * (FAR * FAR));
        }
        light_kind::SPOT => {
            // (the root of the falloff is 0 at the outer edge and 1 at the inner one)
            let [scale, bias] = light.cone;
            (kind, edges) = (gi_light_kind::SPOT, [-bias / scale, (1.0 - bias) / scale]);
        }
        light_kind::AREA => {
            let [width, height] = light.size.map(|side| side.max(0.0));
            let share = if light.shape == area_shape::DISC { core::f32::consts::FRAC_PI_4 } else { 1.0 };
            let area = width * height * share;
            // (as the surfaces have it: an area light has no end)
            range = 0.0;
            colour = colour.map(|channel| channel * area);
            source = area * core::f32::consts::FRAC_1_PI;
            if light.shape != area_shape::TUBE {
                (kind, edges) = (gi_light_kind::SPOT, [0.0, 1.0]);
            }
        }
        _ => {}
    }
    let mut row = [0; LIGHT_WORDS];
    let mut put = |at: u32, values: &[f32]| {
        for (word, value) in row[at as usize..].iter_mut().zip(values) {
            *word = value.to_bits();
        }
    };
    put(gi_light::POSITION, &position);
    put(gi_light::RANGE, &[range]);
    put(gi_light::DIRECTION, &light.direction);
    put(gi_light::COLOR, &colour);
    put(gi_light::COS_OUTER, &edges[..1]);
    put(gi_light::COS_INNER, &edges[1..]);
    put(gi_light::SOURCE, &[source]);
    put(gi_light::COOKIE, &cookie(light, atlas));
    row[gi_light::KIND as usize] = kind;
    row[gi_light::FLAGS as usize] = if light.casts { gi_light_flags::SHADOWS } else { 0 };
    row
}

/// The row of `light`'s cookie (`writeCookieRow`), zeros without one.
fn cookie(light: &WorldLight, atlas: [u32; 2]) -> [f32; COOKIE_WORDS] {
    let Some([rect, right, up, lens]) = light.cookie else {
        return [0.0; COOKIE_WORDS];
    };
    let ([x, y, width, height], [across, down]) = (rect, atlas.map(|side| side as f32));
    let ([px, py, pz], [ax, ay, az]) = (light.position, light.direction);
    let (place, shape) = match light.kind {
        light_kind::DIRECTIONAL => {
            let metres = [lens[0], lens[1]].map(|repeats| 1.0 / repeats);
            ([metres[0], metres[1], 0.0, cookie_kind::DIRECTIONAL], [lens[2], lens[3], 0.0, 0.0])
        }
        light_kind::SPOT => ([px, py, pz, cookie_kind::SPOT], [ax, ay, az, 0.5 / lens[0]]),
        light_kind::AREA => ([px, py, pz, cookie_kind::AREA], [ax, ay, az, 0.0]),
        _ => ([px, py, pz, cookie_kind::POINT], [ax, ay, az, 0.0]),
    };
    let rows = [
        [x / across, y / down, width / across, height / down],
        place,
        [right[0], right[1], right[2], width.max(height)],
        [up[0], up[1], up[2], right[3]],
        shape,
    ];
    let mut out = [0.0; COOKIE_WORDS];
    out.copy_from_slice(rows.as_flattened());
    out
}
