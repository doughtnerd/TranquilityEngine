//! What the level-of-detail and occlusion stages publish (`LodOut`, `OcclusionOut`; tasks B4 and B5), as a test
//! fills it: owned columns of `views × rows` entries (bit sets of `views × words` words), by drawable row, and the
//! outputs that name them. The batching stage reads them through [`super::Host::plan_with`].

use render_core::lod::{LevelSource, LodOut, NO_LEVEL};
use render_core::occlusion::OcclusionOut;
use render_core::published::{words_for, Published};

use super::Input;

/// The columns of both outputs. A row no test set reads as a row without a slot: level 0, steady, casting at 0.
pub struct Stages {
    pub views: u32,
    pub rows: u32,
    pub words: u32,
    levels: Vec<u8>,
    fade_levels: Vec<u8>,
    fade: Vec<f32>,
    caster_levels: Vec<u8>,
    fading: Vec<u32>,
    changed: Vec<u32>,
    occluded: Vec<u32>,
    /// Whether the occlusion stage tested any view: an output with no view occludes nothing.
    pub tested: bool,
}

impl Stages {
    pub fn new(views: u32, rows: u32) -> Stages {
        let words = words_for(rows);
        let cells = (views * rows) as usize;
        let bits = (views * words) as usize;
        let mut stages = Stages {
            views,
            rows,
            words,
            levels: vec![0; cells],
            fade_levels: vec![NO_LEVEL; cells],
            fade: vec![0.0; cells],
            caster_levels: vec![0; cells],
            fading: vec![0; bits],
            changed: vec![0; bits],
            occluded: vec![0; bits],
            tested: false,
        };
        stages.clear();
        stages
    }

    /// Every row back to a row without a slot, nothing occluded.
    pub fn clear(&mut self) {
        self.levels.fill(0);
        self.fade_levels.fill(NO_LEVEL);
        self.fade.fill(0.0);
        self.caster_levels.fill(0);
        self.fading.fill(0);
        self.changed.fill(0);
        self.occluded.fill(0);
    }

    /// Drawable row `row`'s levels in view `view`, as the host's view inputs would give them in `input`; its
    /// `fading` bit is set when it fades between two levels (the stage's contract). `hidden` is not the stage's.
    pub fn set_levels(&mut self, view: u32, row: u32, input: Input) {
        let at = (view * self.rows + row) as usize;
        self.levels[at] = input.levels;
        self.fade_levels[at] = input.fade_levels;
        self.fade[at] = input.fade;
        self.caster_levels[at] = input.caster_levels;
        let word = (view * self.words + row / 32) as usize;
        let bit = 1u32 << (row % 32);
        if input.fade != 0.0 && input.levels != input.fade_levels {
            self.fading[word] |= bit;
        } else {
            self.fading[word] &= !bit;
        }
    }

    /// Drawable row `row` occluded in view `view`, or not.
    pub fn set_occluded(&mut self, view: u32, row: u32, occluded: bool) {
        self.tested = true;
        let word = (view * self.words + row / 32) as usize;
        let bit = 1u32 << (row % 32);
        if occluded {
            self.occluded[word] |= bit;
        } else {
            self.occluded[word] &= !bit;
        }
    }

    /// The level-of-detail stage's output naming these columns, whose levels are the core's.
    pub fn lod(&self) -> LodOut {
        LodOut {
            source: LevelSource::Core,
            views: self.views,
            rows: self.rows,
            words: self.words,
            levels: Published::of(&self.levels),
            fade_levels: Published::of(&self.fade_levels),
            fade: Published::of(&self.fade),
            caster_levels: Published::of(&self.caster_levels),
            fading: Published::of(&self.fading),
            changed: Published::of(&self.changed),
            lod_culled: 0,
            fades: 0,
        }
    }

    /// The occlusion stage's output naming the bit sets; the default (nothing tested) when no row was set.
    pub fn occlusion(&self) -> OcclusionOut {
        if !self.tested {
            return OcclusionOut::default();
        }
        OcclusionOut {
            views: self.views,
            rows: self.rows,
            words: self.words,
            occluded: Published::of(&self.occluded),
            ..OcclusionOut::default()
        }
    }
}
