//! How many pipelines a frame may start (`architecture.md` section 5.2, "Pipelines started a frame"): two; one after
//! a frame gap over 100 ms; two again after 30 frames in a row under 40 ms. Starting a pipeline costs the GPU process
//! work that holds frames back (the module, then the compile's share of it: `boot/README.md`, "two a frame: 200
//! pipelines in 9.0 s, longest gap 220 to 240 ms"), so a frame that came late starts fewer, and the page has to be
//! calm again for a while before it goes back to two. The 250 ms frame-gap gate is what this keeps.

/// Pipelines started a frame when the host asks for no other number (`FrameSettings.pipeline_budget` 0).
pub const DEFAULT_BUDGET: u32 = 2;
/// A frame gap over this many microseconds drops the budget to one.
pub const SLOW_GAP_MICROS: u64 = 100_000;
/// A frame gap under this many microseconds counts towards going back.
pub const CALM_GAP_MICROS: u64 = 40_000;
/// Calm frames in a row that give the budget back.
pub const CALM_FRAMES: u32 = 30;

/// The budget's state across frames.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Pacing {
    /// When the last frame began, by the host's clock (microseconds); `None` before the first.
    last: Option<u64>,
    /// Calm frames in a row since the budget dropped.
    calm: u32,
    /// The budget is down to one.
    slow: bool,
}

impl Pacing {
    /// The budget of the frame that begins at `now` (microseconds, the host's clock). `ceiling` is the host's
    /// `FrameSettings.pipeline_budget`, 0 for [`DEFAULT_BUDGET`]; a slow page starts at most one.
    pub fn next(&mut self, now: u64, ceiling: u32) -> u32 {
        if let Some(last) = self.last {
            let gap = now.saturating_sub(last);
            if gap > SLOW_GAP_MICROS {
                self.slow = true;
                self.calm = 0;
            } else if gap < CALM_GAP_MICROS {
                self.calm = self.calm.saturating_add(1);
                if self.calm >= CALM_FRAMES {
                    self.slow = false;
                }
            } else {
                self.calm = 0;
            }
        }
        self.last = Some(now);
        let ceiling = if ceiling == 0 {
            DEFAULT_BUDGET
        } else {
            ceiling
        };
        if self.slow {
            ceiling.min(1)
        } else {
            ceiling
        }
    }

    /// Whether the budget is down to one.
    pub fn slow(&self) -> bool {
        self.slow
    }
}
