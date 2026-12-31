//! The bias a full pool adds (`render/vsm/pressure.ts`; ADR 0782 section 3, step 4): a frame that could not give a page
//! to more than a hundredth of what asked is pressed, eight of them in a row halve half the shadows' resolution a step,
//! and two seconds without a failure give a quarter step back. So a full pool draws coarser before anything goes without.
//!
//! And how many pages a frame draws, by the room there is for its pairs ([`Pace`]).

/// The share of the requests a pressed frame failed.
const SHARE: f64 = 0.01;
/// Pressed frames in a row that raise the bias, and by how much.
const FRAMES: u32 = 8;
const STEP: f32 = 0.5;
/// Frames in a row without a failure that lower it, and by how much.
const RELIEF_FRAMES: u32 = 120;
const RELIEF_STEP: f32 = 0.25;
/// The most it adds.
const MOST: f32 = 2.0;

#[derive(Clone, Copy, Debug, Default)]
pub struct Pressure {
    bias: f32,
    pressed: u32,
    clean: u32,
}

impl Pressure {
    /// What is added to the sun's levels and the local lights' mips.
    pub fn bias(&self) -> f32 {
        self.bias
    }

    /// Takes the counters of a frame that came back.
    pub fn step(&mut self, requested: u32, failures: u32) {
        if failures == 0 {
            self.pressed = 0;
            self.clean += 1;
            if self.clean == RELIEF_FRAMES {
                self.clean = 0;
                self.bias = (self.bias - RELIEF_STEP).max(0.0);
            }
            return;
        }
        self.clean = 0;
        if f64::from(failures) <= f64::from(requested) * SHARE {
            self.pressed = 0;
            return;
        }
        self.pressed += 1;
        if self.pressed == FRAMES {
            self.pressed = 0;
            self.bias = (self.bias + STEP).min(MOST);
        }
    }
}

/// How many pages a frame may draw so that their pairs have room. A page some of whose pairs had none is not read and
/// is asked for again (`CULL`), so a frame that asks for more than fits may finish no page at all, and the next one
/// neither. The counters come some frames late; each says how many pages its own frame drew, so what is on its way does
/// not count twice.
#[derive(Clone, Copy, Debug, Default)]
pub struct Pace {
    /// None: as many as the tier says.
    most: Option<u32>,
}

impl Pace {
    /// Of a tier that draws `tier` pages a frame. One page always fits: it has a pair a caster at most, and there is
    /// room for as many as there are rows.
    pub fn pages(&self, tier: u32) -> u32 {
        self.most.map_or(tier, |most| most.clamp(1, tier))
    }

    /// Takes a frame's counters: the pages it drew, its pairs, and those that had no room.
    pub fn step(&mut self, drawn: u32, pairs: u32, dropped: u32) {
        if dropped != 0 {
            // as many as would have fitted, and a quarter less: pages are not alike
            let fitted = u64::from(drawn) * u64::from(pairs) * 3 / (4 * (u64::from(pairs) + u64::from(dropped)));
            self.most = Some((fitted as u32).max(1));
        } else if let Some(most) = self.most {
            self.most = Some(most.max(drawn.saturating_mul(2)));
        }
    }
}
