//! The cascade cache's decisions, ported from the engine's TypeScript (`render/lights/cachedCascade.ts`' `CachedCascade`
//! and `render/babylon/cascadeCache.ts`' `CascadeCache.draw`), and the same rules for a local light's face (a spot
//! map, a point light's cube face).
//!
//! A cascade keeps what its still casters drew while its light-space box holds ([`CachedCascade::place`]: the same
//! radius and rotation, the centre within the guard's slack, the depth range still covering the slice's ball or the
//! casters in it at both ends, which is where it is not the TypeScript's: S2 and S3, R107) and no still caster
//! that changed reaches it ([`CachedCascade::changed`]); every [`REFRESH_FRAMES`] it draws again, staggered by cascade.
//! A frame's moving casters are drawn over the kept layer: the layer is saved before the first frame of movers and
//! restored from the save before each later one, and restored once more the frame after the last.
//!
//! The rows each decision makes ([`Draw`]), in order:
//!
//! | Decision | Rows |
//! |---|---|
//! | redrawn whole (`all`: the box moved again within [`BRIEF`] frames of the last move) | draw all, clear (kept after, when it drew no mover: R113) |
//! | redrawn (`still`: new, stale, a still caster reached it, the refresh) | draw still, clear; then movers as below |
//! | kept (`nothing`) | movers as below |
//! | movers this frame, none saved since the still draw | save, draw moving over |
//! | movers this frame, saved | restore (if movers drew last frame), draw moving over |
//! | no movers, movers drew last frame | restore |

/// `CASCADE_GUARD`: how much wider than Babylon's a cached cascade is drawn, so a camera that moves a little keeps it.
pub const GUARD: f64 = 0.1;
/// `CASCADE_REFRESH_FRAMES`: a kept cascade draws again after this many frames.
pub const REFRESH_FRAMES: u32 = 240;
/// A box that moves again within this many frames of its last move is drawn whole, not split (`BRIEF`).
pub const BRIEF: u32 = 3;
/// Texels added around a mover's rectangle (`MARGIN`).
const MARGIN: f64 = 3.0;
/// How far past a kept depth range what it has to cover may lie, metres: the rounding of depths read through `f32`
/// matrices.
const DEPTH_TOLERANCE: f64 = 1e-3;
/// The rotation elements of a view matrix (`TURN`).
const TURN: [usize; 9] = [0, 1, 2, 4, 5, 6, 8, 9, 10];

/// What a cascade is placed with each frame (`WantedCascade`): Babylon's view matrix for it (before the cache gives it
/// back the one it drew with), its centre, its radius and its light-space depth range.
#[derive(Clone, Copy, Debug)]
pub struct Wanted {
    pub view: [f32; 16],
    pub centre: [f64; 3],
    pub radius: f64,
    pub near: f64,
    pub far: f64,
    /// The casters' own depths in `view`, nearest then farthest; `None` when nothing casts.
    pub casters: Option<[f64; 2]>,
    /// The cascade's casters are clamped to its depth range (`cascade_flags::DEPTH_CLAMP`), not clipped by it.
    pub clamped: bool,
}

/// What the still casters' part of a layer does this frame (`first()`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum First {
    /// Every caster drawn together, cleared first: nothing is kept.
    All,
    /// The still casters drawn again, cleared first.
    Still,
    /// The still casters' depth is kept.
    Nothing,
}

/// One cascade's cache (`CachedCascade`).
#[derive(Clone, Copy, Debug)]
pub struct CachedCascade {
    view: Option<[f32; 16]>,
    radius: f64,
    near: f64,
    far: f64,
    age: u32,
    since: u32,
    stagger: u32,
    whole: bool,
    stale: bool,
    saved: bool,
    /// Movers were drawn over the layer last frame (`over` not empty).
    over: bool,
    /// The map's size in texels.
    size: f64,
}

impl CachedCascade {
    /// A cache for a layer `size` texels wide, its refresh `stagger` of the way through [`REFRESH_FRAMES`] (cascade
    /// `i` of `n`: `i / n`).
    pub fn new(size: u32, index: u32, count: u32) -> Self {
        // `Math.floor(stagger * CASCADE_REFRESH_FRAMES)` with `stagger = i / n`
        let share = index as f64 / count.max(1) as f64;
        let stagger = super::babylon::floor(share * REFRESH_FRAMES as f64) as u32;
        CachedCascade {
            view: None,
            radius: 0.0,
            near: 0.0,
            far: 0.0,
            age: 0,
            since: stagger,
            stagger,
            whole: false,
            stale: true,
            saved: false,
            over: false,
            size: size as f64,
        }
    }

    /// Places this frame's cascade: true when the drawn one still holds it (the row keeps the matrices it was drawn
    /// with), false when it is drawn anew from `want`'s.
    pub fn place(&mut self, want: &Wanted) -> bool {
        if self.holds(want) {
            self.age += 1;
            self.whole = false;
            self.since += 1;
            if self.since >= REFRESH_FRAMES {
                self.stale = true;
            }
            return true;
        }
        self.whole = self.view.is_some() && self.age < BRIEF;
        self.age = 0;
        self.stale = true;
        self.view = Some(want.view);
        self.radius = want.radius;
        self.near = want.near;
        self.far = want.far;
        false
    }

    fn holds(&self, want: &Wanted) -> bool {
        let Some(v) = &self.view else { return false };
        if want.radius != self.radius {
            return false;
        }
        for i in TURN {
            if (v[i] as f64 - want.view[i] as f64).abs() > 1e-5 {
                return false;
            }
        }
        let [x, y, z] = want.centre;
        let slack = self.radius * GUARD;
        let along = |m: &[f32; 16], a: usize| {
            x * m[a] as f64 + y * m[4 + a] as f64 + z * m[8 + a] as f64 + m[12 + a] as f64
        };
        if along(v, 0).abs() > slack || along(v, 1).abs() > slack {
            return false;
        }
        // The kept depth range, drawn tighter than the ball around the slice where no caster reaches its ends, holds
        // while it covers what the layer needs at both (S2 and S3 of CM3's reviews; Babylon's cache asks for the ball's
        // far end whatever the casters, and never looks at the near one while the depth is clamped):
        // - far: a receiver past every caster is lit or shadowed as one at the range's end, so the nearer of the ball's
        //   end and the farthest caster (the ball's alone for PCSS, which reads distances);
        // - near: a caster before the range is flattened onto it, which no receiver of the ball sees while the range
        //   begins before the ball or before every caster; unclamped, every caster has to be inside.
        let depth = along(v, 2);
        let (ball_near, ball_far) = (depth - self.radius, depth + self.radius);
        let moved = depth - along(&want.view, 2);
        let [nearest, farthest] = match want.casters {
            Some([near, far]) => [near + moved, far + moved],
            None => [f64::INFINITY, f64::NEG_INFINITY],
        };
        let (near, far) = if want.clamped {
            (ball_near.max(nearest), ball_far.min(farthest))
        } else {
            (ball_near.min(nearest), ball_far)
        };
        near >= self.near - DEPTH_TOLERANCE && far <= self.far + DEPTH_TOLERANCE
    }

    /// Still casters whose boxes changed this frame (`changed`): a box that reaches the layer makes it stale.
    pub fn changed(&mut self, boxes: &[[f32; 6]]) {
        for b in boxes {
            if self.stale {
                return;
            }
            if self.reaches(b) {
                self.stale = true;
            }
        }
    }

    /// Everything kept is let go (`forget`): settings changed, the map is new.
    pub fn forget(&mut self) {
        self.stale = true;
        self.saved = false;
        self.over = false;
    }

    /// What the still casters do this frame (`first`).
    pub fn first(&mut self) -> First {
        if self.whole {
            self.forget();
            return First::All;
        }
        if self.stale {
            First::Still
        } else {
            First::Nothing
        }
    }

    /// The still casters were drawn (`drew(true)`: the core draws every caster it lists).
    pub fn drew(&mut self) {
        self.forget();
        self.stale = false;
        self.since = if self.since >= REFRESH_FRAMES {
            0
        } else {
            self.stagger
        };
    }

    /// This frame's moving casters (`movers`, those of them `listed` keeps: the ones the layer's moving list holds, as
    /// Babylon's cache is given the boxes of the casters its list kept): whether to save the layer before drawing them,
    /// whether to restore it from the save (movers drew over it last frame), and whether any reaches it (`any`: the
    /// moving pass is drawn).
    pub fn movers(&mut self, boxes: &[[f32; 6]], listed: impl Fn(&[f32; 6]) -> bool) -> Movers {
        let any = boxes.iter().any(|b| listed(b) && self.reaches(b));
        let restore = self.over;
        let save = any && !self.saved;
        if save {
            self.saved = true;
        }
        self.over = any;
        Movers { save, restore, any }
    }

    /// `reach`: the box's light-space footprint covers a texel of the layer and is not beyond its far end.
    fn reaches(&self, b: &[f32; 6]) -> bool {
        let Some(v) = &self.view else { return false };
        let b = b.map(|x| x as f64);
        let (cx, cy, cz) = (
            (b[0] + b[3]) / 2.0,
            (b[1] + b[4]) / 2.0,
            (b[2] + b[5]) / 2.0,
        );
        let (ex, ey, ez) = (
            (b[3] - b[0]) / 2.0,
            (b[4] - b[1]) / 2.0,
            (b[5] - b[2]) / 2.0,
        );
        let e = |i: usize| v[i] as f64;
        let at = |a: usize| cx * e(a) + cy * e(4 + a) + cz * e(8 + a) + e(12 + a);
        let by = |a: usize| ex * e(a).abs() + ey * e(4 + a).abs() + ez * e(8 + a).abs();
        if at(2) - by(2) > self.far {
            return false;
        }
        let half = self.radius * (1.0 + GUARD);
        let texels = self.size / 2.0 / half;
        let lo = |a: usize| {
            let t = super::babylon::floor((at(a) - by(a) + half) * texels) - MARGIN;
            if t > 0.0 {
                t
            } else {
                0.0
            }
        };
        let hi = |a: usize| {
            let t = super::babylon::ceil((at(a) + by(a) + half) * texels) + MARGIN;
            if t < self.size {
                t
            } else {
                self.size
            }
        };
        lo(0) < hi(0) && lo(1) < hi(1)
    }
}

/// [`CachedCascade::movers`]' answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Movers {
    pub save: bool,
    pub restore: bool,
    pub any: bool,
}

/// The draws of one layer this frame, in order: `CascadeCache.draw`'s sequence.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Draw {
    /// Every caster, cleared first.
    pub all: bool,
    /// The still casters, cleared first.
    pub still: bool,
    /// Save the layer into its cache layer (after `still`, before `moving`).
    pub save: bool,
    /// Restore the layer from its cache layer.
    pub restore: bool,
    /// The moving casters over what the layer holds.
    pub moving: bool,
}

impl Draw {
    /// Nothing is drawn, saved or restored: the layer is kept whole.
    pub fn kept(&self) -> bool {
        !(self.all || self.still || self.moving || self.restore || self.save)
    }
}

/// One layer's frame: `first`, the still draw, then the movers `listed` keeps (`CascadeCache.draw`; [`CachedCascade::
/// movers`]). `boxed` is the list of every caster's test (the box's planes alone and the small-caster rule, R113).
///
/// **A layer drawn whole is kept (R113).** The pass of every caster tests the box's planes alone, as the still pass
/// does, so when it drew no mover (no mover `boxed` keeps) the layer holds exactly what the still pass would draw: it
/// is marked drawn ([`CachedCascade::drew`]) and the next frame whose box holds keeps it, where Babylon's cache lets it
/// go (`CachedCascade.first` forgets on "all") and pays a still redraw. One that drew a mover is let go as before: it
/// holds the mover where it stood, and nothing was saved to restore without it.
pub fn decide(
    cache: &mut CachedCascade,
    movers: &[[f32; 6]],
    listed: impl Fn(&[f32; 6]) -> bool,
    boxed: impl Fn(&[f32; 6]) -> bool,
) -> (First, Draw) {
    let first = cache.first();
    let mut draw = Draw::default();
    if first == First::All {
        draw.all = true;
        if !movers.iter().any(|b| boxed(b)) {
            cache.drew();
        }
        return (first, draw);
    }
    if first == First::Still {
        draw.still = true;
        cache.drew();
    }
    let m = cache.movers(movers, listed);
    if m.save {
        draw.save = true;
    } else if m.restore {
        draw.restore = true;
    }
    draw.moving = m.any;
    (first, draw)
}

/// A local light's face (a spot map, a point light's cube face): kept until the light changes or a still caster within
/// its reach changes (`localShadows.ts`' rules), its movers drawn over it the cascades' way.
#[derive(Clone, Copy, Debug, Default)]
pub struct FaceCache {
    /// Drawn at least once with the light as it is.
    pub drawn: bool,
    saved: bool,
    over: bool,
}

impl FaceCache {
    /// Let go of what is kept.
    pub fn forget(&mut self) {
        *self = FaceCache::default();
    }

    /// The face's frame: `changed` a still caster reached it, `movers` a moving caster reaches it now, `split`
    /// whether the face keeps its still casters apart (a point face, which has a cache layer; a spot map has none and
    /// draws every caster whenever anything in it changes or moves).
    pub fn decide(&mut self, changed: bool, movers: bool, split: bool) -> Draw {
        let mut draw = Draw::default();
        if !split {
            if !self.drawn || changed || movers || self.over {
                draw.all = true;
            }
            self.drawn = true;
            self.over = movers;
            return draw;
        }
        if !self.drawn || changed {
            draw.still = true;
            self.drawn = true;
            self.saved = false;
            self.over = false;
        }
        if movers && !self.saved {
            draw.save = true;
            self.saved = true;
        } else if self.over {
            draw.restore = true;
        }
        draw.moving = movers;
        self.over = movers;
        draw
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identity_at(z: f32) -> [f32; 16] {
        let mut m = [0.0; 16];
        m[0] = 1.0;
        m[5] = 1.0;
        m[10] = 1.0;
        m[15] = 1.0;
        m[14] = z;
        m
    }

    /// Every mover is on the layer's moving list.
    fn every(_: &[f32; 6]) -> bool {
        true
    }

    #[test]
    fn a_mover_its_list_leaves_out_draws_no_moving_pass() {
        let mut c = CachedCascade::new(1024, 0, 4);
        c.place(&want(20.0));
        decide(&mut c, &[], every, every);
        let mover = [[-1.0, -1.0, -1.0, 1.0, 1.0, 1.0]];
        c.place(&want(20.0));
        // Babylon's cache sees only the boxes its moving list kept: one the list leaves out (behind the camera, too
        // small) is no mover of the layer's
        assert!(decide(&mut c, &mover, |_| false, every).1.kept());
        c.place(&want(20.0));
        assert!(decide(&mut c, &mover, every, every).1.moving);
    }

    fn want(z: f32) -> Wanted {
        Wanted {
            view: identity_at(z),
            centre: [0.0, 0.0, 0.0],
            radius: 10.0,
            near: 0.0,
            far: 40.0,
            casters: None,
            clamped: true,
        }
    }

    /// [`want`]'s box moved 5 m along x, its view following it.
    fn moved() -> Wanted {
        let mut w = want(20.0);
        w.centre = [5.0, 0.0, 0.0];
        w.view[12] = -5.0;
        w
    }

    #[test]
    fn a_new_cascade_draws_its_still_casters_then_keeps_them() {
        let mut c = CachedCascade::new(1024, 0, 4);
        assert!(!c.place(&want(20.0)));
        assert_eq!(
            decide(&mut c, &[], every, every).1,
            Draw {
                still: true,
                ..Draw::default()
            }
        );
        assert!(c.place(&want(20.0)));
        let (first, draw) = decide(&mut c, &[], every, every);
        assert_eq!(first, First::Nothing);
        assert!(draw.kept());
    }

    #[test]
    fn movers_save_once_then_restore_and_a_last_restore_follows() {
        let mut c = CachedCascade::new(1024, 0, 4);
        c.place(&want(20.0));
        decide(&mut c, &[], every, every);
        let mover = [[-1.0, -1.0, -1.0, 1.0, 1.0, 1.0]];
        c.place(&want(20.0));
        assert_eq!(
            decide(&mut c, &mover, every, every).1,
            Draw {
                save: true,
                moving: true,
                ..Draw::default()
            }
        );
        c.place(&want(20.0));
        assert_eq!(
            decide(&mut c, &mover, every, every).1,
            Draw {
                restore: true,
                moving: true,
                ..Draw::default()
            }
        );
        c.place(&want(20.0));
        assert_eq!(
            decide(&mut c, &[], every, every).1,
            Draw {
                restore: true,
                ..Draw::default()
            }
        );
        c.place(&want(20.0));
        assert!(decide(&mut c, &[], every, every).1.kept());
    }

    #[test]
    fn a_still_caster_that_changes_inside_redraws_and_outside_does_not() {
        let mut c = CachedCascade::new(1024, 0, 4);
        c.place(&want(20.0));
        decide(&mut c, &[], every, every);
        c.changed(&[[100.0, 100.0, 0.0, 101.0, 101.0, 1.0]]);
        c.place(&want(20.0));
        assert!(decide(&mut c, &[], every, every).1.kept());
        c.changed(&[[0.0, 0.0, 0.0, 1.0, 1.0, 1.0]]);
        c.place(&want(20.0));
        assert_eq!(
            decide(&mut c, &[], every, every).1,
            Draw {
                still: true,
                ..Draw::default()
            }
        );
    }

    #[test]
    fn a_box_that_moves_again_soon_is_drawn_whole() {
        let mut c = CachedCascade::new(1024, 0, 4);
        c.place(&want(20.0));
        decide(&mut c, &[], every, every);
        assert!(!c.place(&moved()));
        assert_eq!(decide(&mut c, &[], every, every).0, First::All);
        // R113: drawn whole by its box with no mover in it, the layer holds what the still pass would draw: kept
        assert!(c.place(&moved()));
        let (first, draw) = decide(&mut c, &[], every, every);
        assert_eq!(first, First::Nothing);
        assert!(draw.kept(), "no still redraw after a whole draw");
    }

    #[test]
    fn a_whole_draw_that_drew_a_mover_is_let_go_and_one_whose_movers_are_outside_its_box_kept() {
        let mover = [[-1.0, -1.0, -1.0, 1.0, 1.0, 1.0]];
        let whole = |c: &mut CachedCascade, boxed: fn(&[f32; 6]) -> bool| {
            c.place(&want(20.0));
            decide(c, &[], every, every);
            assert!(!c.place(&moved()));
            assert!(decide(c, &mover, boxed, boxed).1.all);
            assert!(c.place(&moved()));
            decide(c, &mover, boxed, boxed)
        };
        // the mover was drawn into the layer: nothing saved without it, so the still casters are drawn again
        let mut c = CachedCascade::new(1024, 0, 4);
        let (first, draw) = whole(&mut c, every);
        assert_eq!(first, First::Still);
        assert!(draw.still && draw.save && draw.moving);
        // a mover the box leaves out: the layer is the still casters' alone, kept whole
        let mut c = CachedCascade::new(1024, 0, 4);
        let (first, draw) = whole(&mut c, |_| false);
        assert_eq!(first, First::Nothing);
        assert!(draw.kept());
    }

    #[test]
    fn the_refresh_redraws_after_its_frames_staggered_by_cascade() {
        let mut a = CachedCascade::new(1024, 0, 2);
        let mut b = CachedCascade::new(1024, 1, 2);
        for c in [&mut a, &mut b] {
            c.place(&want(20.0));
            decide(c, &[], every, every);
        }
        let (mut first_a, mut first_b) = (None, None);
        for frame in 1..=REFRESH_FRAMES * 2 {
            for (c, at) in [(&mut a, &mut first_a), (&mut b, &mut first_b)] {
                c.place(&want(20.0));
                if decide(c, &[], every, every).1.still && at.is_none() {
                    *at = Some(frame);
                }
            }
        }
        assert_eq!(first_a, Some(REFRESH_FRAMES));
        assert_eq!(first_b, Some(REFRESH_FRAMES / 2));
    }

    #[test]
    fn a_point_face_splits_and_a_spot_map_draws_whole() {
        let mut f = FaceCache::default();
        assert_eq!(
            f.decide(false, false, true),
            Draw {
                still: true,
                ..Draw::default()
            }
        );
        assert!(f.decide(false, false, true).kept());
        assert_eq!(
            f.decide(false, true, true),
            Draw {
                save: true,
                moving: true,
                ..Draw::default()
            }
        );
        assert_eq!(
            f.decide(false, true, true),
            Draw {
                restore: true,
                moving: true,
                ..Draw::default()
            }
        );
        assert_eq!(
            f.decide(false, false, true),
            Draw {
                restore: true,
                ..Draw::default()
            }
        );
        let mut s = FaceCache::default();
        assert_eq!(
            s.decide(false, false, false),
            Draw {
                all: true,
                ..Draw::default()
            }
        );
        assert!(s.decide(false, false, false).kept());
        assert!(s.decide(false, true, false).all);
        assert!(
            s.decide(false, false, false).all,
            "the frame after movers draws without them"
        );
        assert!(s.decide(false, false, false).kept());
    }
}
