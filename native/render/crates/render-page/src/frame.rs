//! The page's frame state: what the scene module (`render-core`'s `scene`, compiled into this crate from its own
//! source, see `lib.rs`) reads of a core besides its own state. It names three things of the core's crate root,
//! `Core`, `FrameContext` and `Stage`, and reads of them only what is here: the frame's `Capacities` and
//! `FrameSettings`, what its `run` publishes (`SceneOut`), and a clock for its timer. The page times nothing (its one
//! stage is the scene's own, read by no summary), so the clock answers 0.

use render_abi::{Capacities, FrameSettings};

use crate::scene::records::FrameRecords;
use crate::scene::{SceneOut, SceneState};

/// The stages a core times. The page runs one: the scene's own (`scene::run`, inside `packet_pack`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    /// The scene's stage: the frees, the logs, the dirty bytes.
    Log,
}

/// What the scene reads of the frame: the records `frame_begin` latched and what its stage published.
#[derive(Debug, Default)]
pub struct FrameContext {
    /// The last `frame_begin`'s capacities.
    pub capacities: Capacities,
    /// The last `frame_begin`'s settings.
    pub settings: FrameSettings,
    /// The frame records behind them, which its packet carries.
    pub records: FrameRecords,
    /// What the scene's stage published at the last `packet_pack`; empty from the next `frame_begin`.
    pub scene: SceneOut,
}

impl FrameContext {
    /// The page's clock: it times no stage.
    #[inline]
    pub fn now_micros(&self) -> u64 {
        0
    }

    /// The end of a timed stage: nothing on the page.
    #[inline]
    pub fn stage_end(&mut self, _stage: Stage, _started: u64) {}
}

/// The part of a core the page has: the scene and the frame it reads.
#[derive(Debug, Default)]
pub struct Core {
    pub scene: SceneState,
    pub frame: FrameContext,
}
