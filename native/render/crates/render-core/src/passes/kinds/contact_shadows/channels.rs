//! Which lights have a channel of the contact shadows this frame (ruling R163; `render/lights/lightRules.ts`'
//! `contactShadowChannels`): the main sun first, then the nearest to the camera of the point, spot and area lights that
//! ask, four in all. A light that has a channel keeps it, the same one, until another is clearly nearer, so a camera that
//! moves between two lights does not flicker from one to the other.

use render_abi::tables::{light_flags, light_kind, tier_flags};
use render_abi::{Light, View};

use super::super::screen_pass::Lens;
use crate::FrameContext;

/// The channels of the mask.
pub const COUNT: usize = 4;
/// How near a light that has a channel counts as, of how near it is.
const KEEPS: f32 = 0.85;

/// The lights that have a channel, by channel: a light row each, 0 for none.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Channels([u32; COUNT]);

/// The columns the choice reads.
struct Lights<'a> {
    flags: &'a [u16],
    kind: &'a [u8],
    length: &'a [f32],
    /// Where each stands, then its range.
    position: &'a [[f32; 4]],
    direction: &'a [[f32; 4]],
    layers: &'a [u32],
    color: &'a [[f32; 4]],
    intensity: &'a [f32],
}

/// `use_them` of the frame's lights; `None` where the tier draws no contact shadows, or there is no light.
fn with_lights<R>(frame: &FrameContext, use_them: impl FnOnce(&Lights<'_>) -> R) -> Option<R> {
    let rows = frame.scene.rows(Light::DESC.id) as usize;
    if frame.settings.tier_flags & tier_flags::CONTACT_SHADOWS == 0 || rows == 0 {
        return None;
    }
    let table = frame.scene.lights();
    let rows = rows.min(table.capacity() as usize);
    // SAFETY: read between the plan that published the table and the frame's last pass; nothing writes it.
    let lights = unsafe {
        Lights {
            flags: &table.column(Light::flags)[..rows],
            kind: &table.column(Light::kind)[..rows],
            length: &table.column(Light::contact_shadow_length)[..rows],
            position: &table.column(Light::position_range)[..rows],
            direction: &table.column(Light::direction)[..rows],
            layers: &table.column(Light::layer_mask)[..rows],
            color: &table.column(Light::color)[..rows],
            intensity: &table.column(Light::intensity)[..rows],
        }
    };
    Some(use_them(&lights))
}

impl Lights<'_> {
    /// Whether row `row` is on, asks, and lights something.
    fn asks(&self, row: usize) -> bool {
        const ON: u16 = light_flags::LIVE | light_flags::ENABLED | light_flags::CONTACT_SHADOWS;
        self.flags[row] & ON == ON
            && self.length[row] > 0.0
            && self.layers[row] != 0
            && self.kind[row] != light_kind::AMBIENT
    }

    /// The main sun's row, 0 for none: `lighting::lights`' rule, the brightest directional light that is flagged
    /// `MAIN`, else the brightest.
    fn sun(&self) -> usize {
        const ON: u16 = light_flags::LIVE | light_flags::ENABLED;
        let mut best = (0, (false, f32::NEG_INFINITY));
        for row in 1..self.flags.len() {
            if self.kind[row] != light_kind::DIRECTIONAL || self.flags[row] & ON != ON || self.layers[row] == 0 {
                continue;
            }
            let [r, g, b, _] = self.color[row];
            let bright = self.intensity[row].max(0.0) * (0.2126 * r + 0.7152 * g + 0.0722 * b);
            let is = (self.flags[row] & light_flags::MAIN != 0, bright);
            if is > best.1 {
                best = (row, is);
            }
        }
        best.0
    }

    /// Whether some light may have a channel: of the directional lights only the main one.
    fn any(&self) -> bool {
        let sun = self.sun();
        (1..self.flags.len()).any(|row| self.asks(row) && (row == sun || self.kind[row] != light_kind::DIRECTIONAL))
    }

    /// The channels of a camera at `eye`, `held` having been the frame before's.
    fn choose(&self, held: Channels, eye: [f32; 3]) -> Channels {
        let main = self.sun();
        let sun = main != 0 && self.asks(main);
        let first = usize::from(sun);
        // the nearest, by how near each counts as; the ties keep the rows' order
        let mut nearest = [(f32::INFINITY, 0u32); COUNT];
        for row in 1..self.flags.len() {
            if self.kind[row] == light_kind::DIRECTIONAL || !self.asks(row) {
                continue;
            }
            let square: f32 = (0..3).map(|axis| self.position[row][axis] - eye[axis]).map(|d| d * d).sum();
            let row = row as u32;
            let counts = if held.0.contains(&row) { square * KEEPS * KEEPS } else { square };
            let mut coming = (counts, row);
            for place in &mut nearest[..COUNT - first] {
                if coming.0 < place.0 {
                    core::mem::swap(&mut coming, place);
                }
            }
        }
        let mut out = [0; COUNT];
        if sun {
            out[0] = main as u32;
        }
        let chosen = |row: u32| row != 0 && nearest.iter().any(|&(_, near)| near == row);
        for channel in first..COUNT {
            if chosen(held.0[channel]) {
                out[channel] = held.0[channel];
            }
        }
        for (_, row) in nearest {
            if row != 0 && !out.contains(&row) {
                if let Some(free) = out[first..].iter_mut().find(|channel| **channel == 0) {
                    *free = row;
                }
            }
        }
        Channels(out)
    }
}

/// Whether some light of the frame asks for contact shadows, on a tier that draws them.
pub fn asked(frame: &FrameContext) -> bool {
    with_lights(frame, |lights| lights.any()).unwrap_or(false)
}

impl Channels {
    /// The channel of light row `light_row` **plus one**, 0 for a light that has none: what `Light.contact` of
    /// `lighting/group.wgsl`'s records holds.
    pub fn channel_of(&self, light_row: u32) -> u32 {
        if light_row == 0 {
            return 0;
        }
        self.0.iter().position(|&row| row == light_row).map_or(0, |channel| channel as u32 + 1)
    }

    /// The frame's choice, these having been the frame before's. The camera is the first view's: the main camera's,
    /// as `frame.views` orders them.
    pub(in crate::passes) fn next(self, frame: &FrameContext) -> Channels {
        if frame.settings.view_count == 0 || frame.scene.rows(View::DESC.id) == 0 {
            return Channels::default();
        }
        with_lights(frame, |lights| {
            if lights.any() {
                lights.choose(self, Lens::of(frame, 0).eye())
            } else {
                Channels::default()
            }
        })
        .unwrap_or_default()
    }

    /// Channel by channel, the light as the march takes it in the view of `lens` (xyz the way to a directional light, or
    /// where another stands; w 1 or 2 for which, 0 for none), and the lengths.
    pub(super) fn seen_by(&self, frame: &FrameContext, lens: &Lens) -> ([[f32; 4]; COUNT], [f32; COUNT]) {
        let nothing = ([[0.0; 4]; COUNT], [0.0; COUNT]);
        with_lights(frame, |lights| {
            let (mut out, mut lengths) = nothing;
            for (channel, &row) in self.0.iter().enumerate() {
                let row = row as usize;
                if row == 0 {
                    continue;
                }
                let sun = lights.kind[row] == light_kind::DIRECTIONAL;
                let [x, y, z, _] = if sun { towards(lights.direction[row]) } else { lights.position[row] };
                let v = &lens.view;
                let moved = if sun { 0.0 } else { 1.0 };
                let along = |axis: usize| x * v[axis] + y * v[4 + axis] + z * v[8 + axis] + moved * v[12 + axis];
                out[channel] = [along(0), along(1), along(2), if sun { 1.0 } else { 2.0 }];
                lengths[channel] = lights.length[row];
            }
            (out, lengths)
        })
        .unwrap_or(nothing)
    }
}

/// The way to a light that travels along `direction`, of length 1.
fn towards([x, y, z, _]: [f32; 4]) -> [f32; 4] {
    let length = libm::sqrtf(x * x + y * y + z * z).max(f32::MIN_POSITIVE);
    [-x / length, -y / length, -z / length, 0.0]
}

#[cfg(test)]
mod tests {
    use alloc::vec;

    use super::*;

    const ASKS: u16 = light_flags::LIVE | light_flags::ENABLED | light_flags::CONTACT_SHADOWS;

    /// Point lights at `x` along a line, in rows from 2; row 1 is a sun when `sun`.
    fn choose(held: Channels, sun: bool, along: &[f32], eye: f32) -> Channels {
        let rows = along.len() + 2;
        let mut position = vec![[0.0; 4]; rows];
        for (at, &x) in along.iter().enumerate() {
            position[at + 2] = [x, 0.0, 0.0, 9.0];
        }
        let mut kind = vec![light_kind::POINT; rows];
        kind[1] = light_kind::DIRECTIONAL;
        let mut flags = vec![ASKS; rows];
        flags[0] = 0;
        if !sun {
            flags[1] = light_flags::LIVE | light_flags::ENABLED;
        }
        let lights = Lights {
            flags: &flags,
            kind: &kind,
            length: &vec![0.3; rows],
            position: &position,
            direction: &vec![[0.0, -1.0, 0.0, 0.0]; rows],
            layers: &vec![1; rows],
            color: &vec![[1.0; 4]; rows],
            intensity: &vec![1.0; rows],
        };
        lights.choose(held, [eye, 0.0, 0.0])
    }

    #[test]
    fn the_sun_is_first_and_the_nearest_have_the_rest() {
        let none = Channels::default();
        let with = choose(none, true, &[9.0, 1.0, 5.0, 3.0, 7.0], 0.0);
        assert_eq!(with, Channels([1, 3, 5, 4]));
        assert_eq!([1, 3, 5, 4].map(|row| with.channel_of(row)), [1, 2, 3, 4]);
        assert_eq!([0, 2, 6, 99].map(|row| with.channel_of(row)), [0; 4]);
        assert_eq!(choose(none, false, &[9.0, 1.0, 5.0, 3.0, 7.0], 0.0), Channels([3, 5, 4, 6]));
        assert_eq!(choose(none, true, &[], 0.0), Channels([1, 0, 0, 0]));
    }

    #[test]
    fn a_light_keeps_its_channel_until_another_is_clearly_nearer() {
        // the third place is between the lights of rows 4 and 5, at -4 and at 4
        let lights = [0.0, 1.0, -4.0, 4.0];
        let held = choose(Channels::default(), true, &lights, -0.1);
        assert_eq!(held, Channels([1, 2, 3, 4]));
        // a camera that wavers about the middle changes nothing
        for eye in [0.1, 0.2, -0.2, 0.25] {
            assert_eq!(choose(held, true, &lights, eye), held, "{eye}");
        }
        // clearly past it, the other takes the channel that came free, and the rest stay in theirs
        assert_eq!(choose(held, true, &lights, 0.5), Channels([1, 2, 3, 5]));
        // the first of them gone, the others stay where they are
        assert_eq!(choose(Channels([1, 9, 3, 4]), true, &lights[..3], 0.0), Channels([1, 2, 3, 4]));
    }
}
