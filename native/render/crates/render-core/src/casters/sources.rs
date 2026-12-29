//! The caster feed's sources (CM3 seam S0i): **casters no drawable row holds**, told to the core frame's shadow
//! plan by whoever knows them. The drawables' casters reach the plan through their rows ([`super::motion`]: a row
//! that came, moved, settled or went). A crowd's agents, a terrain's patches and anything else that casts without a
//! drawable row have no row to follow, so each is a **source**: it tells the plan's feed where its casters are and
//! were ([`CasterSource::feed`]), gives the boxes the cascades' depth range must hold ([`CasterSource::boxes`]),
//! and says how many boxes it tells in a frame at most ([`CasterSource::reserve`]), which the feed is sized by.
//!
//! # The contract
//!
//! - **When.** On a core frame with shadows on, once a frame, in the casters stage: after [`super::motion`] began
//!   the frame's feed (the feed is empty but for the rows that went) and before the caster rows are classified and
//!   the feed is ended, so before the plan reads it (`frame.rs`, `plan_shadows`, which the stage calls with the
//!   sources' boxes). The sources are fed in table order, the engine's ([`BuiltIn`]) before a caller's.
//! - **What a source tells** (`render_plan::shadows::CasterFeed`, world space in the frame's render origin, `min
//!   xyz, max xyz`): `changed` and `mover` by the cascades' rule, `local_changed` and `local_mover` by the local
//!   maps', `touched` where a caster came, went or moved (a map that keeps no still casters apart). A caster that
//!   went is told where it was, in the frame it is gone (the source remembers its last frame's boxes, moved with
//!   the render origin: `crowds::plan::CrowdFeed` is the model).
//! - **Room.** [`CasterSource::reserve`] is the boxes the source pushes on any one of the feed's lists in a frame
//!   at most, from the frame's capacities; `frame_begin` sizes the feed by the caster rows and the sum of the
//!   sources'. A source that tells more loses nothing but the cache: the feed overflows, and the plan draws every
//!   layer again that frame (`CasterFeed`'s rule).
//! - **Boxes.** After the feed, [`CasterSource::boxes`] are this frame's casters' boxes: the casters' box takes
//!   them with the drawables' (`frame.rs`, `casters_box`), so a caster above every drawable is inside the cascades'
//!   depth range.
//! - **A source reads the scene's rows and the frame's settings** and keeps what it must remember; it allocates
//!   nothing in a frame (what it keeps is sized by its own reserve, or fixed).
//!
//! # The table
//!
//! The engine's sources are a static table, [`BuiltIn`], **one line a source**, held by the stage's state; a source
//! registers by adding its line. The stage and the frame are generic over a second table the caller hands in
//! (`run_with`, `frame::plan_with`, `frame::frame_begin_with`: the engine passes none), fed after the engine's: a
//! test's source is drawn into the plan the same way the engine's are.

use render_abi::{Capacities, FrameSettings};
use render_plan::shadows::CasterFeed;

use crate::crowds::plan::CrowdFeed;
use crate::scene::SceneOut;

/// One source of casters no drawable row holds (the module's notes are the contract).
pub trait CasterSource {
    /// The boxes [`Self::feed`] pushes on any one of the feed's lists in a frame at most, for `capacities`: the
    /// feed has room for them beside the caster rows'. Past it the plan draws every layer again that frame.
    fn reserve(&self, capacities: &Capacities) -> usize;

    /// Tells `feed` this frame's casters and where last frame's were (`tick`: the caster stage's frame count, one
    /// more each frame the stage runs; a source that was not fed the tick before knows nothing of last frame's).
    fn feed(&mut self, tick: u32, scene: SceneOut, settings: &FrameSettings, feed: &mut CasterFeed);

    /// The boxes of the frame's casters as the last [`Self::feed`] found them. Allocates nothing.
    fn boxes(&self) -> impl Iterator<Item = &[f32; 6]>;
}

/// The boxes of a table of sources, for the casters' box.
pub trait Boxes {
    /// Hands every source's boxes to `take`, in table order.
    fn each_box(&self, take: &mut dyn FnMut(&[f32; 6]));
}

/// A table of sources: `()` (none) or `(source, rest)`. Every method asks the sources in table order.
pub trait Sources: Boxes {
    /// The sum of the sources' [`CasterSource::reserve`].
    fn reserve(&self, capacities: &Capacities) -> usize;
    /// Each source's [`CasterSource::feed`].
    fn feed(&mut self, tick: u32, scene: SceneOut, settings: &FrameSettings, feed: &mut CasterFeed);
}

impl Boxes for () {
    fn each_box(&self, _take: &mut dyn FnMut(&[f32; 6])) {}
}

impl Sources for () {
    fn reserve(&self, _capacities: &Capacities) -> usize {
        0
    }
    fn feed(&mut self, _tick: u32, _scene: SceneOut, _settings: &FrameSettings, _feed: &mut CasterFeed) {}
}

impl<S: CasterSource, Rest: Sources> Boxes for (S, Rest) {
    fn each_box(&self, take: &mut dyn FnMut(&[f32; 6])) {
        for b in self.0.boxes() {
            take(b);
        }
        self.1.each_box(take);
    }
}

impl<S: CasterSource, Rest: Sources> Sources for (S, Rest) {
    fn reserve(&self, capacities: &Capacities) -> usize {
        self.0.reserve(capacities).saturating_add(self.1.reserve(capacities))
    }
    fn feed(&mut self, tick: u32, scene: SceneOut, settings: &FrameSettings, feed: &mut CasterFeed) {
        self.0.feed(tick, scene, settings, feed);
        self.1.feed(tick, scene, settings, feed);
    }
}

/// Two tables' boxes, the first's first: the engine's sources and the caller's, as the plan's casters' box reads
/// them.
pub(crate) struct Both<'a, A, B>(pub &'a A, pub &'a B);

impl<A: Boxes, B: Boxes> Boxes for Both<'_, A, B> {
    fn each_box(&self, take: &mut dyn FnMut(&[f32; 6])) {
        self.0.each_box(take);
        self.1.each_box(take);
    }
}

/// **The engine's sources, one line each**, in the order they are fed: `(First, (Second, ()))`.
pub type BuiltIn = (
    CrowdFeed, // D8c′: the crowds' casting agents, a box an archetype
    (
        crate::terrain::feed::TerrainFeed, // D17a: the casting terrains, a box each
        (crate::terrain::details::feed::DetailFeed, ()), // D17a part 2: the casting details, a box a terrain
    ),
);
