//! The local lights' caster lists (task C18; `api-and-models.md` section 11, row C18: "local lights' caster lists and
//! per-face compaction in the core", equal to Babylon's per-face lists instance for instance): for each shadowed spot
//! and point light of the frame, for each face of its map (a spot light's one, a point light's six), the casters
//! pass's instances that cast into it.
//!
//! # What equals what
//!
//! Today `localShadows.ts`' `localShadowFrame` decides each point and spot light's map, and for the casters that
//! stand for many (a thin batch's casters, which is what the casters pass lists) it asks the batches for each face's
//! instances (`CascadeExpander.beginReach`, `meshBatches.ts`): the instances whose world box reaches the inside of the
//! face's **reach planes** (`reachPlanes`: the box around the light's range, six, then the four sides of the spot's
//! cone's square pyramid or of the cube face's frustum, each through the light), by `casterCulling.ts`' rule (ADR
//! 0739: a box is kept while its corner furthest along each plane's normal is within a millimetre of it), with **no
//! size rule** (a local light's `casterThreshold` is 0, `lighting.ts`), and of those the ones the face wants
//! (`wantedState`): every one, or with the map split into still casters and movers (ADR 0711 section 2) the still or
//! the moving ones, and without the ones drawn through clusters when the map draws the cluster casters.
//!
//! Here the planes are `reachPlanes`' arithmetic, operation for operation in doubles (`libm`'s `sin`, `cos` and
//! `sqrt`, as V8's), rounded to 32 bits as `WasmCasterCore` writes them, and the test is `vis-cull`'s, the same call
//! the cascades make ([`super::cascades`]) over the same boxes. `native/render/testdata/casters/local.vectors.ts` runs
//! the real `localShadowFrame` and `ScriptCasterCore` and writes what they give; `tests/casters_local_vectors.rs` holds
//! the stage to it.
//!
//! **A light's layers exclude no caster**: Babylon draws a shadow map's render list with no camera, so its object
//! renderer tests no layer mask (`objectRenderer.js`: `checkLayerMask && camera`), and `localShadowFrame` tests none.
//!
//! # Which lights
//!
//! The rows of the light table that are live, enabled, cast shadows and are point or spot lights, on a frame whose
//! `shadow_quality` is not off, and that the page has not marked [`LEFT`] (no Babylon map: a virtual-shadow tier's
//! local maps, ADR 0782 T24, or a cookie light the many-lights pass traces, ADR 0785 T20). These are the lights
//! `lighting.ts` gives a drawn local map. In ascending row order.
//!
//! # A face's lists
//!
//! One [`LocalFace`] a face, or two for a light marked [`SPLIT`] (its still casters, then its movers: `pass_which`),
//! each naming its ranges in [`LocalOut::ranges`] and its instances in [`LocalOut::entries`]. An entry is the instance
//! stream entry (table 13) of the casters pass's instance, so the face's instances are the casters pass's, instance for
//! instance, in its order (by batch row, then `sort_id`), split into one range a batch as the cascades' are. A face
//! with nothing in reach has no ranges and no entries. Which faces Babylon redraws this frame (ADR 0702: a face whose
//! casters did not change keeps what it drew) is the map's state, not the list's: the lists are what each face draws
//! when it draws.
//!
//! # Budgets and full lists (R44)
//!
//! A light's budget ([`set_local_light`]; 0: none, as today) is the most instances one of its face lists holds; the
//! rest of that list is left out from its end and counted. Faces past the face room, and instances past the entry
//! room (`Capacities.instances`) or ranges past the range room (`Capacities.ranges`), are left out and counted too.
//!
//! # When it runs
//!
//! Only when the page turns it on ([`set_local_casters`]; revision 7 makes it a frame flag) and the light stage ran
//! this frame (its grid is not empty: [`crate::lights::LightsOut::grid`]), which is off in the built module until
//! revision 7 gives it inputs. Off, or with no shadowed local light, the frame is the proof's: nothing here is read or
//! written, and the casters stage publishes the empty lists.

use alloc::vec::Vec;

use render_abi::tables::{light_flags, light_kind, pass_which};

use super::cascades::{Source, CLUSTERED, MOVING};
use crate::published::Published;

/// [`set_local_light`]'s flags: the map is split into still casters and movers this frame (`localShadows.ts`'
/// `split`: a point light's half-float distance cube once a mover was in reach and the cache copy is ready).
pub const SPLIT: u8 = 1;
/// The map draws the scene's cluster casters this frame (`LocalShadowClusters.canDraw` and `claim`): the instances
/// drawn through clusters are left out of its lists.
pub const CLUSTERS: u8 = 2;
/// The light has no local map of Babylon's to list for (a virtual-shadow tier, or traced by the many-lights pass).
pub const LEFT: u8 = 4;

/// The planes of a face's reach: the box around the light's range (six), then four sides.
pub const REACH_PLANES: usize = 10;

/// One face list: a face of a light's map, and which of its casters (`pass_which`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(C)]
pub struct LocalFace {
    /// The light's row (table 14).
    pub light: u32,
    /// The face: 0 for a spot light; a point light's in Babylon's order (+x, −x, −y, +y, +z, −z).
    pub face: u8,
    /// One of `pass_which`: all, still or moving.
    pub which: u8,
    /// Its ranges, `first_range..first_range + ranges` of [`LocalOut::ranges`].
    pub first_range: u32,
    pub ranges: u32,
    /// Its instances, `first_entry..first_entry + entries` of [`LocalOut::entries`].
    pub first_entry: u32,
    pub entries: u32,
}

/// One batch's instances in a face list.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(C)]
pub struct LocalRange {
    /// The batch row.
    pub batch: u32,
    /// Its instances, `first..first + count` of [`LocalOut::entries`].
    pub first: u32,
    pub count: u32,
}

/// What the stage publishes of the local lights (part of [`super::CastersOut`]). Valid until the next `frame_begin`.
#[derive(Clone, Copy, Debug, Default)]
pub struct LocalOut {
    /// Shadowed local lights listed this frame.
    pub lights: u32,
    /// The face lists, by light row, then face, then which.
    pub faces: Published<LocalFace>,
    pub ranges: Published<LocalRange>,
    /// Instance stream entries (table 13) of the casters pass's instances.
    pub entries: Published<u32>,
    /// Face lists left out: the face room was full.
    pub faces_left_out: u32,
    /// Instances left out: by a light's budget, the entry room, or their range left out.
    pub entries_left_out: u32,
    /// Ranges left out: the range room was full.
    pub ranges_left_out: u32,
}

impl LocalOut {
    /// Something was left out.
    pub fn truncated(&self) -> bool {
        self.faces_left_out != 0 || self.entries_left_out != 0 || self.ranges_left_out != 0
    }
}

/// The local lists' own state: the switch, the page's inputs by light row, and the published columns.
#[derive(Debug, Default)]
pub struct LocalState {
    on: bool,
    /// A reserve sized the columns since the switch was turned on.
    ready: bool,
    /// By light row: [`SPLIT`], [`CLUSTERS`], [`LEFT`].
    flags: Vec<u8>,
    /// By light row: the most instances a face list holds; 0: no limit.
    budget: Vec<u32>,
    faces: Vec<LocalFace>,
    ranges: Vec<LocalRange>,
    entries: Vec<u32>,
}

/// Turns the local lists on or off (the switch revision 7 makes a frame flag). Off, nothing is reserved, the page's
/// word on every light is forgotten (rows freed while off are not seen) and the stage publishes no local list; on,
/// the next `frame_begin` reserves the columns.
pub fn set_local_casters(state: &mut super::CastersState, on: bool) {
    let local = &mut state.local;
    local.on = on;
    if !on {
        local.ready = false;
        local.flags.fill(0);
        local.budget.fill(0);
    }
}

/// The page's word on light row `row` this frame (until revision 7 gives the light table the columns): its
/// [`SPLIT`], [`CLUSTERS`] and [`LEFT`] flags, and its budget (the most instances a face list holds; 0: no limit).
/// Kept until set again or the row is freed. Called between `frame_begin` and `plan`; false (and nothing kept) for a
/// row past the light capacity the last `frame_begin` reserved, or while the lists are off.
pub fn set_local_light(state: &mut super::CastersState, row: u32, flags: u8, budget: u32) -> bool {
    let local = &mut state.local;
    match (
        local.flags.get_mut(row as usize),
        local.budget.get_mut(row as usize),
    ) {
        (Some(f), Some(b)) if local.ready => {
            *f = flags;
            *b = budget;
            true
        }
        _ => false,
    }
}

/// Grows a column to `len` entries, the new ones `fill`.
fn grow<T: Copy>(values: &mut Vec<T>, len: usize, fill: T) -> bool {
    if values.len() < len {
        if values.try_reserve_exact(len - values.len()).is_err() {
            return false;
        }
        values.resize(len, fill);
    }
    true
}

/// Faces a light can have: six faces, each split in two.
const FACES_A_LIGHT: usize = 12;

/// Sizes the columns: inputs for `lights` rows, `lights × 12` face lists, `ranges` ranges and `instances` entries.
/// Nothing while the lists are off. False on a refusal (the lists then stay off until a reserve fits).
pub(super) fn reserve(local: &mut LocalState, lights: u32, ranges: u32, instances: u32) -> bool {
    if !local.on {
        return true;
    }
    let lights = lights as usize;
    let ok = grow(&mut local.flags, lights, 0)
        && grow(&mut local.budget, lights, 0)
        && grow(
            &mut local.faces,
            lights.saturating_mul(FACES_A_LIGHT),
            LocalFace::default(),
        )
        && grow(&mut local.ranges, ranges as usize, LocalRange::default())
        && grow(&mut local.entries, instances as usize, 0);
    local.ready = ok;
    ok
}

/// The light table's columns the lists read, `rows` rows from 0.
pub(super) struct Lights<'a> {
    pub flags: &'a [u16],
    pub kind: &'a [u8],
    pub position_range: &'a [[f32; 4]],
    pub direction: &'a [[f32; 4]],
    pub spot_angles: &'a [[f32; 2]],
    /// The rows freed this frame: their inputs are forgotten.
    pub freed: &'a [u32],
}

impl LocalState {
    /// The lists are on and reserved.
    pub(super) fn ready(&self) -> bool {
        self.on && self.ready
    }

    /// Forgets the inputs of the rows freed this frame.
    pub(super) fn forget(&mut self, freed: &[u32]) {
        for &row in freed {
            if let (Some(f), Some(b)) = (
                self.flags.get_mut(row as usize),
                self.budget.get_mut(row as usize),
            ) {
                *f = 0;
                *b = 0;
            }
        }
    }

    /// Whether row `row` is a shadowed local light the lists are for.
    #[inline]
    fn listed(&self, lights: &Lights<'_>, row: usize) -> bool {
        let on = light_flags::LIVE | light_flags::ENABLED | light_flags::CASTS_SHADOWS;
        let kind = lights.kind.get(row).copied().unwrap_or(u8::MAX);
        lights.flags.get(row).is_some_and(|&bits| bits & on == on)
            && (kind == light_kind::POINT || kind == light_kind::SPOT)
            && self.flags.get(row).is_some_and(|&f| f & LEFT == 0)
    }

    /// Whether any row is a shadowed local light the lists are for.
    pub(super) fn any(&self, lights: &Lights<'_>) -> bool {
        (1..self.rows(lights)).any(|row| self.listed(lights, row))
    }

    fn rows(&self, lights: &Lights<'_>) -> usize {
        lights
            .flags
            .len()
            .min(lights.kind.len())
            .min(lights.position_range.len())
            .min(lights.direction.len())
            .min(lights.spot_angles.len())
            .min(self.flags.len())
    }
}

/// `reachPlanes`' planes of face `face` of a light at `position_range` (x, y, z, range; a range of 0 has no limit),
/// pointing `direction` with the whole cone angle `angle` for a spot light (`spot`), or a point light's cube face
/// (`localShadows.ts`; `localShadowFrame` makes `state.reach`): four numbers a plane, inwards, rounded to 32 bits.
pub(super) fn reach_planes(
    position_range: [f32; 4],
    direction: [f32; 4],
    angle: f32,
    spot: bool,
    face: u8,
) -> [f32; 4 * REACH_PLANES] {
    use core::f64::consts::FRAC_PI_2;
    let (px, py, pz) = (
        f64::from(position_range[0]),
        f64::from(position_range[1]),
        f64::from(position_range[2]),
    );
    // `lighting.ts`' `lightRange`: no limit is Babylon's `Number.MAX_VALUE`
    let range = if position_range[3] > 0.0 {
        f64::from(position_range[3])
    } else {
        f64::MAX
    };
    let min = |a: f64, b: f64| if a < b { a } else { b };
    let mut planes = [[0.0f64; 4]; REACH_PLANES];
    planes[0] = [1.0, 0.0, 0.0, range - px];
    planes[1] = [-1.0, 0.0, 0.0, range + px];
    planes[2] = [0.0, 1.0, 0.0, range - py];
    planes[3] = [0.0, -1.0, 0.0, range + py];
    planes[4] = [0.0, 0.0, 1.0, range - pz];
    planes[5] = [0.0, 0.0, -1.0, range + pz];
    let (ax, ay, az, ux, uy, uz, vx, vy, vz, sin, cos);
    if spot {
        // `localShadowFrame`: the axis normalised, `|| 1` for a zero one, and the half angle's sine and cosine
        let d = [
            f64::from(direction[0]),
            f64::from(direction[1]),
            f64::from(direction[2]),
        ];
        let len = libm::sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
        let len = if len == 0.0 || len.is_nan() { 1.0 } else { len };
        (ax, ay, az) = (d[0] / len, d[1] / len, d[2] / len);
        let half = min(FRAC_PI_2, f64::from(angle) / 2.0);
        (sin, cos) = (libm::sin(half), libm::cos(half));
        // across the axis: the world axis it leans on least, crossed with it, then the two crossed
        let ox = if ax.abs() < 0.9 { 1.0 } else { 0.0 };
        let oy = 1.0 - ox;
        let (cx, cy, cz) = (ay * 0.0 - az * oy, az * ox - ax * 0.0, ax * oy - ay * ox);
        let len = libm::sqrt(cx * cx + cy * cy + cz * cz);
        let len = if len == 0.0 || len.is_nan() { 1.0 } else { len };
        (ux, uy, uz) = (cx / len, cy / len, cz / len);
        (vx, vy, vz) = (ay * uz - az * uy, az * ux - ax * uz, ax * uy - ay * ux);
    } else {
        // Babylon's face directions (`PointLight.getShadowDirection`): +x, −x, −y, +y, +z, −z
        let (k, s) = match face {
            0 => (0, 1.0),
            1 => (0, -1.0),
            2 => (1, -1.0),
            3 => (1, 1.0),
            4 => (2, 1.0),
            _ => (2, -1.0),
        };
        let pick = |on: bool, v: f64| if on { v } else { 0.0 };
        (ax, ay, az) = (pick(k == 0, s), pick(k == 1, s), pick(k == 2, s));
        (ux, uy, uz) = (
            if k == 0 { 0.0 } else { 1.0 },
            if k == 0 { 1.0 } else { 0.0 },
            0.0,
        );
        (vx, vy, vz) = (
            0.0,
            if k == 2 { 1.0 } else { 0.0 },
            if k == 2 { 0.0 } else { 1.0 },
        );
        // a cube face's half angle: Babylon's `shadowAngle` (a quarter turn) over two
        let half = min(FRAC_PI_2, FRAC_PI_2 / 2.0);
        (sin, cos) = (libm::sin(half), libm::cos(half));
    }
    // a side's inward normal is the axis by the sine, less (or plus) the direction across by the cosine; it passes
    // through the light
    for i in 0..4 {
        let (wx, wy, wz) = if i < 2 { (ux, uy, uz) } else { (vx, vy, vz) };
        let s = if i % 2 == 0 { -cos } else { cos };
        let (nx, ny, nz) = (ax * sin + wx * s, ay * sin + wy * s, az * sin + wz * s);
        planes[6 + i] = [nx, ny, nz, -(nx * px + ny * py + nz * pz)];
    }
    let mut out = [0.0f32; 4 * REACH_PLANES];
    for (to, from) in out.chunks_exact_mut(4).zip(&planes) {
        for (t, &f) in to.iter_mut().zip(from) {
            *t = f as f32;
        }
    }
    out
}

/// The face lists of every shadowed local light: the casters pass's instances (`source`), whose boxes are in
/// `cull`'s columns and whose bits are in `split`, `slots` of them. `picks` is scratch as long as `split`.
pub(super) fn build(
    local: &mut LocalState,
    lights: &Lights<'_>,
    source: Source<'_>,
    slots: u32,
    cull: &mut vis_cull::Casters,
    split: &[u8],
    picks: &mut [u32],
) -> LocalOut {
    let mut out = LocalOut::default();
    let rows = local.rows(lights);
    let (face_room, range_room, entry_room) =
        (local.faces.len(), local.ranges.len(), local.entries.len());
    let (mut faces, mut ranges, mut entries) = (0usize, 0usize, 0usize);
    let slots = slots.min(split.len() as u32).min(picks.len() as u32);
    for row in 1..rows {
        if !local.listed(lights, row) {
            continue;
        }
        out.lights += 1;
        let flags = local.flags[row];
        let budget = match local.budget[row] {
            0 => usize::MAX,
            most => most as usize,
        };
        let spot = lights.kind[row] == light_kind::SPOT;
        let face_count = if spot { 1 } else { 6 };
        let whiches: &[u8] = if flags & SPLIT != 0 {
            &[pass_which::STILL, pass_which::MOVING]
        } else {
            &[pass_which::ALL]
        };
        let clusters = if flags & CLUSTERS != 0 { CLUSTERED } else { 0 };
        for f in 0..face_count {
            let reach = slots > 0 && {
                let planes = reach_planes(
                    lights.position_range[row],
                    lights.direction[row],
                    lights.spot_angles[row][0],
                    spot,
                    f,
                );
                cull.cull(0, slots as usize, &planes, None);
                cull.counts(0).first().is_some_and(|&n| n > 0)
            };
            for &which in whiches {
                if faces >= face_room {
                    out.faces_left_out += 1;
                    continue;
                }
                let mut face = LocalFace {
                    light: row as u32,
                    face: f,
                    which,
                    first_range: ranges as u32,
                    ranges: 0,
                    first_entry: entries as u32,
                    entries: 0,
                };
                if reach {
                    let (reject, require) = match which {
                        pass_which::STILL => (MOVING | clusters, 0),
                        pass_which::MOVING => (clusters, MOVING),
                        _ => (clusters, 0),
                    };
                    let inside = cull.inside(0);
                    let mut slot = 0u32;
                    for at in 0..source.len() {
                        let (batch, first, count) = source.range(at, slot);
                        let from = slot as usize;
                        slot += count;
                        // the range's instances the face takes, in its order, without a branch an instance
                        let mut kept = 0usize;
                        for (i, (&inside, &bits)) in inside[from..from + count as usize]
                            .iter()
                            .zip(&split[from..from + count as usize])
                            .enumerate()
                        {
                            picks[kept] = first + i as u32;
                            kept += usize::from(
                                inside != 0 && bits & reject == 0 && bits & require == require,
                            );
                        }
                        if kept == 0 {
                            continue;
                        }
                        let allowed = budget.saturating_sub(face.entries as usize);
                        let fits = kept.min(allowed).min(entry_room - entries);
                        out.entries_left_out += (kept - fits) as u32;
                        if fits == 0 {
                            continue;
                        }
                        if ranges >= range_room {
                            out.ranges_left_out += 1;
                            out.entries_left_out += fits as u32;
                            continue;
                        }
                        local.entries[entries..entries + fits].copy_from_slice(&picks[..fits]);
                        local.ranges[ranges] = LocalRange {
                            batch,
                            first: entries as u32,
                            count: fits as u32,
                        };
                        ranges += 1;
                        entries += fits;
                        face.ranges += 1;
                        face.entries += fits as u32;
                    }
                }
                local.faces[faces] = face;
                faces += 1;
            }
        }
    }
    out.faces = Published::of(&local.faces[..faces]);
    out.ranges = Published::of(&local.ranges[..ranges]);
    out.entries = Published::of(&local.entries[..entries]);
    out
}
