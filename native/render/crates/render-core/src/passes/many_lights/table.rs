//! The pass's light table (`src/engine/render/manyLights/lightTable.ts`): a row of `layout::light` for each of the frame's
//! local lights the rule holds ([`holds`]), in the order of their records. Written when a row changed.

use alloc::vec::Vec;

use render_abi::tables::{area_shape, light_kind};
use render_device::{Device, DeviceResult};
use render_shader::lighting::area_tables;

use super::changes::{Changes, Told};
use super::rules::{holds, packed};
use crate::gpu::PooledBuffer;
use crate::kernels::lights::layout::{light, light_flags, light_type, NONE, UNLIMITED_RANGE};
use crate::passes::lighting::{Local, Sent};
use crate::passes::scene::{bytes_of, room};

pub const WORDS: usize = light::WORDS as usize;

/// The softness a light's shadow has unless its component says another (`Light.shadowSoftness`): at it the samples are
/// taken over a sphere of the light's own radius.
const USUAL_SOFTNESS: f32 = 0.3;

/// A row (`lightTable.ts`' `pack`).
pub fn row(of: &Local) -> [u32; WORDS] {
    let mut row = [0; WORDS];
    let mut put = |at: u32, values: &[f32]| {
        for (word, value) in row[at as usize..].iter_mut().zip(values) {
            *word = value.to_bits();
        }
    };
    let (area, spot) = (of.kind == light_kind::AREA, of.kind == light_kind::SPOT);
    // (an area light has no end: its size is its falloff)
    let range = if of.range > 0.0 && !area { of.range } else { UNLIMITED_RANGE as f32 };
    put(light::POSITION, &of.position);
    put(light::RANGE, &[range]);
    put(light::COLOR, &of.radiance);
    put(light::DIRECTION, &of.direction);
    put(light::SOURCE_RADIUS, &[if area { 0.0 } else { of.source * of.softness / USUAL_SOFTNESS }]);
    // an area light's half sides; a cookie's axes of the others
    let axes = match (area, of.cookie) {
        (true, _) => of.size.map(|side| side * 0.5),
        (false, Some(_)) => [1.0; 2],
        (false, None) => [0.0; 2],
    };
    put(light::AXIS_X, &of.right.map(|v| v * axes[0]));
    put(light::AXIS_Y, &of.up.map(|v| v * axes[1]));
    let [scale, bias] = if spot { of.cone } else { [0.0, 1.0] };
    put(light::CONE_SCALE, &[scale]);
    put(light::CONE_OFFSET, &[bias]);
    let shape = match of.shape {
        area_shape::DISC => 1,
        area_shape::TUBE => 2,
        _ => 0,
    };
    let casts = if of.casts { light_flags::CASTS_SHADOWS } else { 0 };
    row[light::TYPE as usize] = match of.kind {
        light_kind::SPOT => light_type::SPOT,
        light_kind::AREA => light_type::AREA,
        _ => light_type::POINT,
    };
    row[light::IES as usize] = NONE;
    row[light::COOKIE as usize] = of.cookie.and_then(packed).unwrap_or(NONE);
    row[light::FLAGS as usize] = casts
        | if area { shape << light_flags::SHAPE_SHIFT } else { 0 }
        | u32::from(half(of.volumetric)) << light_flags::FOG_SHIFT;
    row[light::VIRTUAL_MAP as usize] = NONE;
    row
}

/// `value`, 0 or more, as a half float: its bits, rounded to the nearest; the largest for one past it.
fn half(value: f32) -> u16 {
    let bits = value.min(65504.0).to_bits();
    if bits < 0x3300_0001 {
        return 0;
    }
    let exponent = (bits >> 23) as i32 - 127;
    let whole = bits & 0x007f_ffff | 0x0080_0000;
    // a number under 2^-14 has fewer digits, and no exponent
    let (shift, base) = if exponent < -14 { ((-exponent - 1) as u32, 0) } else { (13, ((exponent + 14) as u32) << 10) };
    let kept = whole >> shift;
    let rest = whole & ((1 << shift) - 1);
    let up = rest > 1 << (shift - 1) || (rest == 1 << (shift - 1) && kept & 1 == 1);
    (base + kept + u32::from(up)) as u16
}

/// The frame's rows, and what the device has of them.
#[derive(Debug, Default)]
pub struct Table {
    words: Vec<u32>,
    /// The row of the light table each of them is of.
    lights: Vec<u32>,
    sent: Sent,
    changes: Changes,
}

impl Table {
    /// Room for `lights` lights; false when memory was refused.
    pub fn reserve(&mut self, lights: usize) -> bool {
        room(&mut self.words, lights * WORDS)
            && room(&mut self.lights, lights)
            && self.sent.reserve(lights * WORDS)
            && self.changes.reserve(lights)
    }

    pub fn clear(&mut self) {
        self.words.clear();
        self.lights.clear();
    }

    /// Adds `light` where the pass holds it and there is room.
    pub fn add(&mut self, light: &Local) {
        if holds(light) && self.words.capacity() - self.words.len() >= WORDS {
            self.words.extend_from_slice(&row(light));
            self.lights.push(light.row);
        }
    }

    /// The lights it holds, by their rows of the light table.
    pub fn lights(&self) -> impl Iterator<Item = u32> + '_ {
        self.lights.iter().copied()
    }

    /// Names in each row that casts a shadow the maps the rays read it of: `first` says the first row of those of a light,
    /// by its row of the light table, and none for a light without.
    pub fn name_maps(&mut self, first: impl Fn(u32) -> Option<u32>) {
        for (row, &of) in self.words.chunks_exact_mut(WORDS).zip(&self.lights) {
            let flags = &mut row[light::FLAGS as usize];
            let map = first(of).filter(|_| *flags & light_flags::CASTS_SHADOWS != 0);
            *flags = *flags & !light_flags::VIRTUAL_MAP | if map.is_some() { light_flags::VIRTUAL_MAP } else { 0 };
            row[light::VIRTUAL_MAP as usize] = map.unwrap_or(NONE);
        }
    }

    pub fn count(&self) -> u32 {
        (self.words.len() / WORDS) as u32
    }

    /// Writes into `buffer` what changed; all of it where it does not hold the last rows (`kept`).
    pub fn write<D: Device>(&mut self, device: &mut D, buffer: PooledBuffer, kept: bool) -> DeviceResult<()> {
        self.sent.write(device, buffer, kept, &self.words)
    }

    /// Writes into `buffer` the lights that went and came since the last frame that wrote them ([`Changes`]); how many.
    pub fn write_changes<D: Device>(&mut self, device: &mut D, buffer: PooledBuffer) -> DeviceResult<Told> {
        let told = self.changes.find(&self.words);
        self.changes.write(device, buffer)?;
        Ok(told)
    }
}

/// Writes `lighting::area_tables`, the two an area light's shape is read from, as the kernels read them (`shade.ts`'
/// `LTC_WORDS`): the first table's texels, the second's, four floats each, then a word that says they are there.
pub fn write_area_tables<D: Device>(device: &mut D, buffer: PooledBuffer) -> DeviceResult<()> {
    const SIDE: usize = area_tables::HEIGHT as usize;
    const ROW: usize = SIDE * 4;
    let bytes = |word: usize| word as u64 * 4;
    for (at, half) in area_tables::DATA.chunks_exact(ROW * 2).enumerate() {
        // (a row of the texture is one of each table)
        let (row, second) = (at / 2, at % 2);
        let mut words = [0; ROW];
        for (word, half) in words.iter_mut().zip(half.chunks_exact(2)) {
            *word = whole(u16::from_le_bytes([half[0], half[1]])).to_bits();
        }
        device.buffer_write(buffer.id, bytes((second * SIDE + row) * ROW), bytes_of(&words))?;
    }
    device.buffer_write(buffer.id, bytes(2 * SIDE * ROW), bytes_of(&[1.0f32.to_bits()]))
}

/// The number the half float of bits `half` is.
fn whole(half: u16) -> f32 {
    let (sign, exponent, digits) = (u32::from(half >> 15) << 31, u32::from(half >> 10 & 31), u32::from(half & 1023));
    let size = match exponent {
        0 => (digits as f32 / 16_777_216.0).to_bits(),
        31 => 0x7f80_0000 | digits << 13,
        _ => (exponent + 112) << 23 | digits << 13,
    };
    f32::from_bits(sign | size)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_half_float_is_the_nearest() {
        let known = [(0.0, 0), (1.0, 0x3c00), (0.5, 0x3800), (3.0, 0x4200), (1.0e9, 0x7bff), (65504.0, 0x7bff)];
        for (value, bits) in known {
            assert_eq!(half(value), bits, "{value}");
        }
        // the least of the whole ones and the largest of the others, the least of all, and one that rounds to it or to 0
        for (value, bits) in [(6.103_515_6e-5, 0x0400), (6.097_555e-5, 0x03ff), (5.960_464_5e-8, 1), (4.0e-8, 1), (2.0e-8, 0)] {
            assert_eq!(half(value), bits, "{value}");
        }
        // one digit more than it has goes to the even neighbour
        assert_eq!([half(1.0 + 1.0 / 2048.0), half(1.0 + 3.0 / 2048.0)], [0x3c00, 0x3c02]);
    }

    #[test]
    fn a_half_float_and_its_number_are_each_others() {
        for bits in 0..0x7c00 {
            assert_eq!(half(whole(bits)), bits, "{bits:#x}");
        }
        assert_eq!([whole(0xbc00), whole(0x3555)], [-1.0, 0.333_251_95]);
    }

    /// A lamp a light's record says little of.
    fn lamp(kind: u8) -> Local {
        Local {
            row: 7,
            kind,
            shape: area_shape::RECTANGLE,
            size: [3.0, 5.0],
            layers: u32::MAX,
            position: [1.0, 2.0, 3.0],
            range: 9.0,
            radiance: [10.0, 11.0, 12.0],
            direction: [0.0, -1.0, 0.0],
            right: [1.0, 0.0, 0.0],
            up: [0.0, 0.0, 1.0],
            cone: [4.0, -3.0],
            casts: false,
            source: 0.25,
            softness: 0.6,
            volumetric: 0.5,
            profiled: false,
            cookie: None,
        }
    }

    /// A row's words where its number is a float, by `lightTable.ts`' `pack`.
    fn floats(row: &[u32; WORDS], at: u32, count: usize) -> Vec<f32> {
        row[at as usize..][..count].iter().map(|&word| f32::from_bits(word)).collect()
    }

    #[test]
    fn a_row_says_what_each_kind_of_light_is() {
        let [point, spot, area] = [light_kind::POINT, light_kind::SPOT, light_kind::AREA].map(|kind| row(&lamp(kind)));
        for of in [&point, &spot, &area] {
            assert_eq!(floats(of, light::POSITION, 3), [1.0, 2.0, 3.0]);
            assert_eq!(floats(of, light::COLOR, 3), [10.0, 11.0, 12.0]);
            assert_eq!(floats(of, light::DIRECTION, 3), [0.0, -1.0, 0.0]);
            assert_eq!([of[light::IES as usize], of[light::COOKIE as usize], of[light::VIRTUAL_MAP as usize]], [NONE; 3]);
            assert_eq!(of[light::FLAGS as usize] >> light_flags::FOG_SHIFT, 0x3800, "half its light in the fog");
        }
        let types = [&point, &spot, &area].map(|of| of[light::TYPE as usize]);
        assert_eq!(types, [light_type::POINT, light_type::SPOT, light_type::AREA]);
        // twice the usual softness: a sphere of twice the light's own radius; an area light is no sphere
        let radius = [&point, &spot, &area].map(|of| floats(of, light::SOURCE_RADIUS, 1)[0]);
        assert_eq!(radius, [0.5, 0.5, 0.0]);
        let cones = [&point, &spot, &area].map(|of| [floats(of, light::CONE_SCALE, 1)[0], floats(of, light::CONE_OFFSET, 1)[0]]);
        assert_eq!(cones, [[0.0, 1.0], [4.0, -3.0], [0.0, 1.0]]);
        // an area light's half sides, and no end
        let ranges = [&point, &spot, &area].map(|of| floats(of, light::RANGE, 1)[0]);
        assert_eq!(ranges, [9.0, 9.0, UNLIMITED_RANGE as f32]);
        assert_eq!([floats(&area, light::AXIS_X, 3), floats(&area, light::AXIS_Y, 3)], [[1.5, 0.0, 0.0], [0.0, 0.0, 2.5]]);
        assert_eq!([floats(&point, light::AXIS_X, 3), floats(&spot, light::AXIS_Y, 3)], [[0.0; 3]; 2]);
    }

    #[test]
    fn a_row_says_its_shadow_its_shape_its_end_and_its_cookie() {
        let flags = |of: &Local| row(of)[light::FLAGS as usize] & ((1 << light_flags::FOG_SHIFT) - 1);
        let casting = Local { casts: true, ..lamp(light_kind::POINT) };
        assert_eq!([flags(&lamp(light_kind::POINT)), flags(&casting)], [0, light_flags::CASTS_SHADOWS]);
        let shapes = [area_shape::RECTANGLE, area_shape::DISC, area_shape::TUBE];
        let shapes = shapes.map(|shape| flags(&Local { shape, ..lamp(light_kind::AREA) }));
        assert_eq!(shapes, [0, 1, 2].map(|shape| shape << light_flags::SHAPE_SHIFT));
        let endless = row(&Local { range: 0.0, ..lamp(light_kind::POINT) });
        assert_eq!(floats(&endless, light::RANGE, 1), [UNLIMITED_RANGE as f32]);
        // a cookie's place, and the axes it is thrown along
        let place = [512, 1024, 256, 64];
        let thrown = row(&Local { cookie: Some(place), ..lamp(light_kind::SPOT) });
        assert_eq!(Some(thrown[light::COOKIE as usize]), packed(place));
        assert_eq!([floats(&thrown, light::AXIS_X, 3), floats(&thrown, light::AXIS_Y, 3)], [[1.0, 0.0, 0.0], [0.0, 0.0, 1.0]]);
    }
}
