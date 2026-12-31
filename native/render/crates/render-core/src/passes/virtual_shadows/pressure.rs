//! The bias a full pool adds (`render/vsm/pressure.ts`; ADR 0782 section 3, step 4): a frame that could not give a page
//! to more than a hundredth of what asked is pressed, eight of them in a row halve half the shadows' resolution a step,
//! and two seconds without a failure give a quarter step back. So a full pool draws coarser before anything goes without.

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
