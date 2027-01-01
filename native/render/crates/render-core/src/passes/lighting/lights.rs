//! The suns and the ambient light of a frame's row, and the records of its local lights, from the light table (14) as
//! `frame/lightRows.ts` writes it.
//!
//! **The suns** are the live, enabled directional rows, [`SUNS`] at most. The first is the frame's main light: the one
//! flagged `MAIN` (the brightest of those), else the brightest (`worldSun`'s rule; `lights/mod.rs` keeps the same). The
//! others follow by falling brightness, ties by row, each with its own map ([`sun_shadow_of`]); one that is black is
//! passed over, and those past the fourth are left out, which the frame says once ([`Lights::left_out`]). A sun's
//! direction is its row's (where the light travels), its radiance the row's linear colour times its intensity.
//!
//! **The ambient light** is every live, enabled ambient row: irradiance over π, the same from every direction (Babylon's
//! hemispheric light with equal sky and ground colours, less its false highlight: ruling R159). Those that light every
//! layer are summed into the row; one that does not is a record of its own after the local lights', which the shader
//! adds for an instance on its layers.
//!
//! **The local lights' records** ([`LightRecord`], `graph::names::LIGHT_RECORDS`): one a light the lights stage clusters,
//! in the order it names them (`LightsOut::records`), whatever the views. They are written when one of them changed.
//!
//! **What shapes a light** (task D9b) is in its record or, of a cookie, in one of its own among the frame's captures
//! ([`Lights::cookies`]): an area light's shape, size and node's +X; a spot's profile; the cookie of any light but an ambient
//! one, a sun's in its row. The pictures and the profiles are drawn into [`atlas`].
//!
//! **A World with no light on gets Babylon's default rig** (`render/babylon/defaultRig.ts`,
//! `lighting.ts` 645-651: the default lights are on exactly while no Light component is on): an ambient light of
//! 0.35, white, and a white sun of intensity 1 along `(-4, -10, 6)` normalised, its specular
//! white. The rule is here, not in the host's rows: the default lights are not components, and rows for them would be
//! seen by every reader of the table (the lights stage's lists, the editor's owner column, the shadow work) as lights
//! the World has. Babylon's SPECULARTERM ([`flag::SPECULAR`]) is on while any live light but an ambient one has a colour that is not black
//! (a point, spot or directional light's specular is its colour, `lighting.ts` 1138; an ambient's is black, 1136), or
//! while the default rig lights the World. **A row whose `layer_mask` is 0 lights nothing**: it is passed over when the
//! suns are chosen, the ambients summed and the specular term judged (Babylon's light then excludes every mesh,
//! `layerMasks.ts` 44-50, `Lights/light.js` 429-430), but it still counts as a Light that is on, so the default rig
//! stays off (Babylon's `on`, `lighting.ts` 527, 566 and 645-651, reads no mask: a World whose every light is masked
//! off draws unlit). Any other mask is the shader's: a light passes over an instance on none of its layers.

pub(super) mod atlas;
mod cookies;

use alloc::vec::Vec;

use render_abi::tables::{area_shape, light_flags, light_kind, shadow_quality};
use render_abi::Light;
use render_device::{Device, DeviceResult};
use render_shader::lighting::{
    flag, sun_shadow_of, LightRecord, LightingRow, Sun, LIGHT_WORDS, SUNS,
};

use atlas::LightAtlas;
use cookies::{CookieLights, Lens};

use super::captures::Records;
use super::sent::Sent;
use super::Maps;
use crate::gpu::PooledBuffer;
use crate::passes::kinds::contact_shadows::Channels;
use crate::passes::local_shadows::record_of;
use crate::FrameContext;

/// Babylon's default rig (`render/babylon/defaultRig.ts`, `DEFAULT_RIG`): the ambient light's intensity (white sky and
/// ground colours, along +Y) and the sun's (white, along [`default_sun_direction`]).
const DEFAULT_AMBIENT: f32 = 0.35;
const DEFAULT_SUN: f32 = 1.0;

/// `DEFAULT_SUN`'s direction: `new Vector3(-4, -10, 6).normalize()` as Babylon computes it (doubles, each component
/// times the reciprocal of the length, `Vector3.normalizeFromLength`), sent as 32-bit floats.
fn default_sun_direction() -> [f32; 3] {
    let (x, y, z) = (-4.0f64, -10.0f64, 6.0f64);
    let scale = 1.0 / libm::sqrt(x * x + y * y + z * z);
    [(x * scale) as f32, (y * scale) as f32, (z * scale) as f32]
}

/// The records of the frame's local lights, and what the device has of them.
#[derive(Debug, Default)]
pub(super) struct Lights {
    /// [`LIGHT_WORDS`] a record.
    records: Vec<u32>,
    sent: Sent,
    /// The cookies' pictures and the profiles, and how each light that has a cookie projects it.
    pub(super) atlas: LightAtlas,
    cookies: CookieLights,
    /// The World has more directional lights than a view is lit by.
    pub(super) left_out: bool,
}

/// The light table's columns this module reads.
struct Columns<'a> {
    flags: &'a [u16],
    kinds: &'a [u8],
    masks: &'a [u32],
    places: &'a [[f32; 4]],
    directions: &'a [[f32; 4]],
    colours: &'a [[f32; 4]],
    intensities: &'a [f32],
    angles: &'a [[f32; 2]],
    tangents: &'a [[f32; 4]],
    shapes: &'a [u8],
    sizes: &'a [[f32; 2]],
    cookies: &'a [u32],
    tilings: &'a [[f32; 4]],
    profiles: &'a [u32],
    sources: &'a [f32],
    shadows: &'a [[f32; 4]],
    volumetric: &'a [f32],
}

/// A point, spot or area light as a pass that lights with it beside the loop is told of it (`passes/many_lights`): what
/// its record says, and what of its row the record leaves out.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(in crate::passes) struct Local {
    /// Its row in the light table, and `light_kind`.
    pub(in crate::passes) row: u32,
    pub(in crate::passes) kind: u8,
    /// An area light's `area_shape`, width and height.
    pub(in crate::passes) shape: u8,
    pub(in crate::passes) size: [f32; 2],
    pub(in crate::passes) layers: u32,
    pub(in crate::passes) position: [f32; 3],
    /// Metres; 0: without end.
    pub(in crate::passes) range: f32,
    /// Its linear colour times its intensity.
    pub(in crate::passes) radiance: [f32; 3],
    /// The way it shines, and its node's +X and +Y, square to it (a mirrored node's +Y is the other way).
    pub(in crate::passes) direction: [f32; 3],
    pub(in crate::passes) right: [f32; 3],
    pub(in crate::passes) up: [f32; 3],
    /// A spot's [`cone`].
    pub(in crate::passes) cone: [f32; 2],
    /// It casts a shadow, on a tier that has any.
    pub(in crate::passes) casts: bool,
    /// `Light.source_size` and the softness of its shadow.
    pub(in crate::passes) source: f32,
    pub(in crate::passes) softness: f32,
    /// How strongly it lights the fog beside its radiance.
    pub(in crate::passes) volumetric: f32,
    /// A spot has a photometric profile, drawn yet or not.
    pub(in crate::passes) profiled: bool,
    /// Its cookie's picture in `graph::names::LIGHT_ATLAS`, texels: x, y, width, height.
    pub(in crate::passes) cookie: Option<[u16; 4]>,
}

/// A light as the World is lit by it, whoever looks ([`Lights::each_world_light`]).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(in crate::passes) struct WorldLight {
    /// `light_kind`: a sun, a point, a spot or an area light.
    pub(in crate::passes) kind: u8,
    /// An area light's `area_shape`, width and height.
    pub(in crate::passes) shape: u8,
    pub(in crate::passes) size: [f32; 2],
    /// Of none that is a sun.
    pub(in crate::passes) position: [f32; 3],
    /// Metres; 0: without end.
    pub(in crate::passes) range: f32,
    /// The way it shines, of length 1.
    pub(in crate::passes) direction: [f32; 3],
    /// Its linear colour times its intensity.
    pub(in crate::passes) radiance: [f32; 3],
    /// A spot's [`cone`].
    pub(in crate::passes) cone: [f32; 2],
    /// It casts a shadow, on a tier that has any.
    pub(in crate::passes) casts: bool,
    /// Its cookie's record ([`cookies::record`]), once its picture is drawn.
    pub(in crate::passes) cookie: Option<[[f32; 4]; 4]>,
}

/// The directional lights a view is lit by: the main one, then the brightest others.
#[derive(Debug, Default)]
struct Suns {
    /// (row, brightness) of the brightest flagged `MAIN`, and of the brightest.
    flagged: Option<(usize, f32)>,
    brightest: Option<(usize, f32)>,
    /// The brightest that are not black, falling, and how many there are.
    held: [(usize, f32); SUNS],
    shining: usize,
}

impl Suns {
    /// The directional light at row `light` is on.
    fn add(&mut self, table: &Columns<'_>, light: usize) {
        let colour = table.colours[light];
        // the row's colour is linear: its luminance times the intensity (`frame/lightRows.ts`' importance)
        let bright =
            table.intensities[light].max(0.0) * (0.2126 * colour[0] + 0.7152 * colour[1] + 0.0722 * colour[2]);
        if self.brightest.is_none_or(|(_, b)| bright > b) {
            self.brightest = Some((light, bright));
        }
        if table.flags[light] & light_flags::MAIN != 0 && self.flagged.is_none_or(|(_, b)| bright > b) {
            self.flagged = Some((light, bright));
        }
        if bright > 0.0 {
            let held = self.shining.min(SUNS);
            self.shining += 1;
            let at = self.held[..held].iter().position(|&(_, b)| bright > b).unwrap_or(held);
            if at < SUNS {
                self.held[at..].rotate_right(1);
                self.held[at] = (light, bright);
            }
        }
    }

    fn main(&self) -> Option<(usize, f32)> {
        self.flagged.or(self.brightest)
    }

    /// The rows, the main light first; as many as a view is lit by.
    fn order(&self) -> impl Iterator<Item = usize> + '_ {
        let main = self.main().map(|(light, _)| light);
        let others = self.held[..self.shining.min(SUNS)].iter().map(|&(light, _)| light);
        main.into_iter().chain(others.filter(move |&light| Some(light) != main)).take(SUNS)
    }

    /// There are more than a view is lit by. (A main light that is flagged may be a black one, which is not among those
    /// that shine.)
    fn left_out(&self) -> bool {
        self.main().is_some_and(|(_, bright)| self.shining + usize::from(bright <= 0.0) > SUNS)
    }
}

impl<'a> Columns<'a> {
    /// The columns of `lights`, the frame's light table, and how many rows of them it holds.
    fn of(lights: &'a Light, frame: &FrameContext) -> (Columns<'a>, usize) {
        // SAFETY: inside `execute_frame`, after the `plan` that published the scene's tables; the light rows are the
        // host's and nothing writes them before the next `frame_begin`.
        let columns = unsafe {
            Columns {
                flags: lights.column(Light::flags),
                kinds: lights.column(Light::kind),
                masks: lights.column(Light::layer_mask),
                places: lights.column(Light::position_range),
                directions: lights.column(Light::direction),
                colours: lights.column(Light::color),
                intensities: lights.column(Light::intensity),
                angles: lights.column(Light::spot_angles),
                tangents: lights.column(Light::tangent),
                shapes: lights.column(Light::area_shape),
                sizes: lights.column(Light::area_size),
                cookies: lights.column(Light::cookie),
                tilings: lights.column(Light::cookie_tiling),
                profiles: lights.column(Light::ies),
                sources: lights.column(Light::source_size),
                shadows: lights.column(Light::shadow_params),
                volumetric: lights.column(Light::volumetric),
            }
        };
        let rows = (frame.scene.rows(Light::DESC.id) as usize)
            .min(columns.flags.len())
            .min(columns.kinds.len())
            .min(columns.masks.len())
            .min(columns.places.len())
            .min(columns.directions.len())
            .min(columns.colours.len())
            .min(columns.intensities.len())
            .min(columns.angles.len())
            .min(columns.tangents.len())
            .min(columns.shapes.len())
            .min(columns.sizes.len())
            .min(columns.cookies.len())
            .min(columns.tilings.len())
            .min(columns.profiles.len())
            .min(columns.sources.len())
            .min(columns.shadows.len())
            .min(columns.volumetric.len());
        (columns, rows)
    }

    /// The light's linear colour times its intensity.
    fn radiance(&self, light: usize) -> [f32; 3] {
        let [r, g, b, _] = self.colours[light];
        let intensity = self.intensities[light].max(0.0);
        [r * intensity, g * intensity, b * intensity]
    }

    /// Where the picture of the cookie of the light at row `light` is; `None`: it has none, or none that is drawn yet.
    fn picture<'b>(&self, light: usize, atlas: &'b LightAtlas) -> Option<&'b atlas::Place> {
        // (of the area lights a rectangle alone has a picture)
        if self.kinds[light] == light_kind::AREA && self.shapes[light] != area_shape::RECTANGLE {
            return None;
        }
        atlas.cookie(self.cookies[light])
    }

    /// The point, spot or area light at row `light`, with shadows where `shadowed`.
    fn local(&self, light: usize, shadowed: bool, atlas: &LightAtlas) -> Local {
        let [x, y, z, range] = self.places[light];
        let (kind, direction) = (self.kinds[light], self.direction(light));
        let right = self.tangent(light, direction);
        let [outer, inner] = self.angles[light];
        Local {
            row: light as u32,
            kind,
            shape: self.shapes[light],
            size: self.sizes[light].map(|metres| metres.max(0.0)),
            layers: self.masks[light],
            position: [x, y, z],
            range: range.max(0.0),
            radiance: self.radiance(light),
            direction,
            right,
            up: cookies::upright(direction, right, self.tilings[light][1]),
            cone: cone(outer, inner),
            casts: shadowed && self.flags[light] & light_flags::CASTS_SHADOWS != 0,
            source: self.sources[light].max(0.0),
            softness: self.shadows[light][2].max(0.0),
            volumetric: self.volumetric[light].max(0.0),
            profiled: kind == light_kind::SPOT && self.profiles[light] != 0,
            cookie: self.picture(light, atlas).map(|place| [place.x, place.y, place.width, place.height]),
        }
    }

    /// The place among `cookies` plus one of the cookie of the light at row `light`, added to them; 0: it has none, or its
    /// picture is not drawn yet. A light shines along `direction`.
    fn cookie(&self, light: usize, direction: [f32; 3], out: &mut CookieLights, atlas: &LightAtlas, frame: &FrameContext) -> u32 {
        let Some(place) = self.picture(light, atlas) else {
            return 0;
        };
        out.push(place, &self.lens(light, direction), frame.settings.render_origin)
    }

    /// How the light at row `light`, which shines along `direction`, projects its cookie.
    fn lens(&self, light: usize, direction: [f32; 3]) -> Lens {
        Lens {
            kind: self.kinds[light],
            direction,
            tangent: self.tangent(light, direction),
            tiling: self.tilings[light],
            cone: self.angles[light][0],
        }
    }

    /// The node's +X of the light at row `light`, square to `direction` and of length 1.
    fn tangent(&self, light: usize, direction: [f32; 3]) -> [f32; 3] {
        let [x, y, z, _] = self.tangents[light];
        cookies::across(direction, [x, y, z])
    }

    /// The record of the point, spot or area light at row `light`, whose cookie is the one at `cookie`
    /// ([`Self::cookie`]). `marks`: [`LightRecord::SAMPLED`], and `UNMAPPED` of one that casts.
    #[allow(clippy::too_many_arguments)]
    fn record(
        &self,
        light: usize,
        cookie: u32,
        maps: Maps<'_>,
        contact: &Channels,
        atlas: &LightAtlas,
        marks: u32,
        frame: &FrameContext,
    ) -> LightRecord {
        let [x, y, z, range] = self.places[light];
        let kind = self.kinds[light];
        let area = kind == light_kind::AREA;
        let direction = self.direction(light);
        let [outer, inner] = self.angles[light];
        // (a light of the virtual maps' pages has a map too)
        let map = frame.served.shadow_of(light as u32).unwrap_or_else(|| record_of(maps.locals, light as u32));
        let marks = if map != 0 { marks & !LightRecord::UNMAPPED } else { marks };
        LightRecord {
            position: [x, y, z],
            range: range.max(0.0),
            colour: self.radiance(light),
            layers: self.masks[light],
            direction,
            radius: Sun::RADIUS,
            tangent: if area { self.tangent(light, direction) } else { [0.0; 3] },
            kind: LightRecord::kind(kind, if area { self.shapes[light] } else { 0 }, light as u32) | marks,
            size: match kind {
                light_kind::SPOT => cone(outer, inner),
                light_kind::AREA => self.sizes[light].map(|metres| metres.max(0.0)),
                _ => [0.0; 2],
            },
            shadow_contact: LightRecord::pair(map, contact.channel_of(light as u32)),
            // a spot's profile alone: another light's would change what a project draws today
            cookie_profile: LightRecord::pair(
                cookie,
                if kind == light_kind::SPOT { atlas.profile(self.profiles[light]) } else { 0 },
            ),
        }
    }

    /// The way the directional light at row `light` shines, of length 1.
    fn sun_direction(&self, light: usize) -> [f32; 3] {
        let [x, y, z, _] = self.directions[light];
        unit([x, y, z]).unwrap_or([0.0, -1.0, 0.0])
    }

    /// The way the point, spot or area light at row `light` shines, of length 1.
    fn direction(&self, light: usize) -> [f32; 3] {
        let [x, y, z, _] = self.directions[light];
        unit([x, y, z]).unwrap_or([0.0, 0.0, 1.0])
    }
}

/// `d` at length 1; `None` for one of length 0 or that is no number.
fn unit(d: [f32; 3]) -> Option<[f32; 3]> {
    let length = libm::sqrtf(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
    (length > 0.0 && length.is_finite()).then(|| d.map(|v| v / length))
}

/// Whether the frame's tier has shadows.
fn has_shadows(frame: &FrameContext) -> bool {
    frame.settings.shadow_quality != shadow_quality::OFF
}

/// The scale and the bias that take the cosine between a spot's direction and the way to a point to the root of its
/// falloff (glTF's, as Babylon's `SpotLight._computeAngleValues`, spotLight.pure.js 331-332): 0 at half the `outer`
/// angle, 1 at half the `inner` one, both whole cones' in radians.
fn cone(outer: f32, inner: f32) -> [f32; 2] {
    let edge = libm::cos(f64::from(outer) * 0.5);
    let scale = 1.0 / (libm::cos(f64::from(inner) * 0.5) - edge).max(0.001);
    [scale as f32, (-edge * scale) as f32]
}

impl Lights {
    /// Room for the records of `lights` lights. False when memory was refused.
    pub(super) fn reserve(&mut self, lights: usize) -> bool {
        let words = lights * LIGHT_WORDS;
        self.records.try_reserve_exact(words.saturating_sub(self.records.len())).is_ok()
            && self.sent.reserve(words)
            && self.cookies.reserve(lights)
            && (lights == 0 || self.atlas.reserve())
    }

    /// Writes the suns and the ambient light into `row`, and makes the frame's records, from its light table: see the
    /// module's notes. The lights' maps are those of `shadows`, what the shadow passes give this frame, their contact shadows' channels
    /// those of `contact`. `sampled`: which local lights the many lights' table holds, `None` where no view is to be lit
    /// from it. No allocation.
    pub(super) fn pack(
        &mut self,
        row: &mut LightingRow,
        shadows: Maps<'_>,
        contact: &Channels,
        sampled: Option<fn(&Local) -> bool>,
        frame: &FrameContext,
    ) {
        let lights = frame.scene.lights();
        let (table, rows) = Columns::of(&lights, frame);
        let shadowed = has_shadows(frame);
        self.records.clear();
        self.cookies.clear();
        self.left_out = false;
        // SAFETY: as the columns'.
        for &light in unsafe { frame.lights.records.get() } {
            let light = light as usize;
            let cookie = table.cookie(light, table.direction(light), &mut self.cookies, &self.atlas, frame);
            let marks = sampled.map_or(0, |holds| {
                let local = table.local(light, shadowed, &self.atlas);
                let unmapped = if local.casts { LightRecord::UNMAPPED } else { 0 };
                if holds(&local) { LightRecord::SAMPLED | unmapped } else { 0 }
            });
            let record = table.record(light, cookie, shadows, contact, &self.atlas, marks, frame);
            if record.cookie_profile >> 16 != 0 {
                row.counts[0] |= flag::PROFILES;
            }
            if table.kinds[light] == light_kind::AREA {
                row.counts[0] |= flag::AREA;
            }
            self.push(&record);
        }
        let locals = self.count();
        let (mut any, mut specular) = (false, false);
        let mut suns = Suns::default();
        let mut ambient = [0.0f32; 3];
        for light in 1..rows {
            let bits = table.flags[light];
            if bits & light_flags::LIVE == 0 {
                continue;
            }
            // a light whose layer mask is 0 lights no mesh (Babylon excludes every layer, `layerMasks.ts` 46-47, so
            // `canAffectMesh` is false, `Lights/light.js` 429-430, and no material counts it, its specular included);
            // it is still a Light that is on, so the default rig stays off (`lighting.ts` 527 and 566: `on` reads no
            // mask)
            if table.masks[light] == 0 {
                any |= bits & light_flags::ENABLED != 0;
                continue;
            }
            let kind = table.kinds[light];
            let colour = table.colours[light];
            // Babylon keeps a Light that is off at zero intensity: its specular colour still turns the term on
            if kind != light_kind::AMBIENT
                && (colour[0] != 0.0 || colour[1] != 0.0 || colour[2] != 0.0)
            {
                specular = true;
            }
            if bits & light_flags::ENABLED == 0 {
                continue;
            }
            any = true;
            let radiance = table.radiance(light);
            match kind {
                light_kind::DIRECTIONAL => suns.add(&table, light),
                light_kind::AMBIENT if table.masks[light] == u32::MAX => {
                    for (sum, c) in ambient.iter_mut().zip(radiance) {
                        *sum += c;
                    }
                }
                light_kind::AMBIENT if radiance != [0.0; 3] => {
                    self.push(&LightRecord {
                        colour: radiance,
                        layers: table.masks[light],
                        kind: LightRecord::kind(kind, 0, light as u32),
                        ..LightRecord::default()
                    });
                    row.ambient_masked = [locals, self.count() - locals, 0, 0];
                }
                _ => {}
            }
        }
        if !any {
            let [x, y, z] = default_sun_direction();
            row.suns[0] = Sun {
                direction: [x, y, z, Sun::RADIUS],
                radiance: [DEFAULT_SUN, DEFAULT_SUN, DEFAULT_SUN, 0.0],
                which: [0, 0, u32::MAX, 0],
            };
            row.counts[0] |= flag::SPECULAR;
            row.counts[1] = 1;
            row.ambient_radiance = [DEFAULT_AMBIENT, DEFAULT_AMBIENT, DEFAULT_AMBIENT, 0.0];
            return;
        }
        if specular {
            row.counts[0] |= flag::SPECULAR;
        }
        row.ambient_radiance = [ambient[0], ambient[1], ambient[2], 0.0];
        for (out, light) in row.suns.iter_mut().zip(suns.order()) {
            let [dx, dy, dz, _] = table.directions[light];
            let [r, g, b] = table.radiance(light);
            // as the row has it: the shader reads its length as Babylon does
            let [x, y, z] = if unit([dx, dy, dz]).is_some() { [dx, dy, dz] } else { [0.0, -1.0, 0.0] };
            let ahead = table.sun_direction(light);
            let cookie = table.cookie(light, ahead, &mut self.cookies, &self.atlas, frame);
            *out = Sun {
                direction: [x, y, z, Sun::RADIUS],
                radiance: [r, g, b, 0.0],
                which: [
                    light as u32,
                    frame.served.shadow_of(light as u32).unwrap_or_else(|| sun_shadow_of(shadows.suns, Some(light as u32))),
                    table.masks[light],
                    LightRecord::pair(contact.channel_of(light as u32), cookie),
                ],
            };
            row.counts[1] += 1;
        }
        self.left_out = suns.left_out();
    }

    /// Gives `each` the frame's local lights, in the order of their records.
    pub(super) fn each_local(&self, frame: &FrameContext, mut each: impl FnMut(&Local)) {
        let lights = frame.scene.lights();
        let (table, _) = Columns::of(&lights, frame);
        let shadowed = has_shadows(frame);
        // SAFETY: as the columns'.
        for &light in unsafe { frame.lights.records.get() } {
            each(&table.local(light as usize, shadowed, &self.atlas));
        }
    }

    /// The sides in texels of the texture its cookies' pictures are in (`graph::names::LIGHT_ATLAS`).
    pub(super) fn atlas_size(&self) -> [u32; 2] {
        self.atlas.size()
    }

    /// Gives `each` the lights the World is lit by, whatever view sees them: the suns as a view has them, the main one
    /// first (Babylon's default rig's where no light is on), then the local lights in the order of their records.
    pub(super) fn each_world_light(&self, frame: &FrameContext, mut each: impl FnMut(&WorldLight)) {
        let lights = frame.scene.lights();
        let (table, rows) = Columns::of(&lights, frame);
        let shadowed = has_shadows(frame);
        let (mut any, mut suns) = (false, Suns::default());
        for light in 1..rows {
            if table.flags[light] & light_flags::ENABLED == 0 || table.flags[light] & light_flags::LIVE == 0 {
                continue;
            }
            any = true;
            if table.kinds[light] == light_kind::DIRECTIONAL && table.masks[light] != 0 {
                suns.add(&table, light);
            }
        }
        if !any {
            let direction = default_sun_direction();
            each(&WorldLight { kind: light_kind::DIRECTIONAL, direction, radiance: [DEFAULT_SUN; 3], ..WorldLight::default() });
            return;
        }
        let cookie = |light: usize, direction: [f32; 3]| {
            let place = table.picture(light, &self.atlas)?;
            Some(cookies::record(place, &table.lens(light, direction), frame.settings.render_origin))
        };
        for light in suns.order() {
            let direction = table.sun_direction(light);
            each(&WorldLight {
                kind: light_kind::DIRECTIONAL,
                direction,
                radiance: table.radiance(light),
                casts: shadowed && table.flags[light] & light_flags::CASTS_SHADOWS != 0,
                cookie: cookie(light, direction),
                ..WorldLight::default()
            });
        }
        // SAFETY: as the columns'.
        for &light in unsafe { frame.lights.records.get() } {
            let of = table.local(light as usize, shadowed, &self.atlas);
            each(&WorldLight {
                kind: of.kind,
                shape: of.shape,
                size: of.size,
                position: of.position,
                range: of.range,
                direction: of.direction,
                radiance: of.radiance,
                cone: of.cone,
                casts: of.casts,
                cookie: cookie(light as usize, of.direction),
            });
        }
    }

    fn push(&mut self, record: &LightRecord) {
        self.records.extend_from_slice(record.words());
    }

    /// The records this frame.
    pub(super) fn count(&self) -> u32 {
        (self.records.len() / LIGHT_WORDS) as u32
    }

    /// The records of the lights' cookies this frame ([`super::Given::captures`]' last kind), after [`Self::pack`].
    pub(super) fn cookies(&self) -> Records<'_> {
        Records { count: self.cookies.count(), words: self.cookies.words() }
    }

    /// Writes the records into `buffer`: those that changed, or all where it does not hold the last ones (`kept`).
    pub(super) fn write<D: Device>(
        &mut self,
        device: &mut D,
        buffer: PooledBuffer,
        kept: bool,
    ) -> DeviceResult<()> {
        self.sent.write(device, buffer, kept, &self.records)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_default_sun_is_babylons_normalised_vector() {
        // (-4, -10, 6) / √152: √152 = 12.328828005937952
        let d = default_sun_direction();
        assert_eq!(
            d,
            [
                (-4.0 / 12.328828005937952f64) as f32,
                (-10.0 / 12.328828005937952f64) as f32,
                (6.0 / 12.328828005937952f64) as f32
            ]
        );
    }
}
