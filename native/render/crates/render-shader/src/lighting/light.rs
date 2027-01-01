//! A record of the storage buffer `lights` (binding 7), as `lighting/lights.wgsl` reads it: a point, spot or area light
//! the clusters name, or an ambient light that does not light every layer.

/// One light, 80 bytes (five `vec4u` of the binding).
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct LightRecord {
    /// Where it is: metres, origin-relative.
    pub position: [f32; 3],
    /// Its reach, metres; 0: without end.
    pub range: f32,
    /// Its linear colour times its intensity.
    pub colour: [f32; 3],
    /// The layers it lights.
    pub layers: u32,
    /// The way it shines, of length 1.
    pub direction: [f32; 3],
    /// Babylon's `Light.radius` ([`super::Sun::RADIUS`]).
    pub radius: f32,
    /// An area light's node's +X, of length 1, which its width lies along; zeros for any other light (a cookie's axes are in
    /// its own record).
    pub tangent: [f32; 3],
    /// [`LightRecord::kind`]: its kind, its shape and its row.
    pub kind: u32,
    /// A spot's cone: the scale and the bias that take the cosine between its direction and the way to a point to the
    /// root of its falloff. An area light's width and height.
    pub size: [f32; 2],
    /// [`LightRecord::pair`]: its record in `light_shadows` plus one, 0 without a map; its channel of the contact
    /// shadows plus one, 0 for none.
    pub shadow_contact: u32,
    /// [`LightRecord::pair`]: its cookie's record plus one; its profile plus one; 0 for none.
    pub cookie_profile: u32,
}

/// Bytes of a record.
pub const LIGHT_BYTES: usize = core::mem::size_of::<LightRecord>();
/// Words of a record.
pub const LIGHT_WORDS: usize = LIGHT_BYTES / 4;

const _: () = assert!(LIGHT_BYTES == 80, "five vec4u, nothing between the members");

impl LightRecord {
    /// The word [`Self::kind`]: `kind` (`render_abi::tables::light_kind`) in bits 0 to 2, [`Self::SAMPLED`], an area
    /// light's `shape` (`area_shape`) in 4 to 6, [`Self::UNMAPPED`], `row` of the light table above.
    pub const fn kind(kind: u8, shape: u8, row: u32) -> u32 {
        kind as u32 & 7 | (shape as u32 & 7) << 4 | row << 8
    }

    /// Of [`Self::kind`]: the many lights' table holds the light, so a pixel the pass lit has it already.
    pub const SAMPLED: u32 = 1 << 3;
    /// Of [`Self::kind`]: it casts a shadow and no map of its own says where.
    pub const UNMAPPED: u32 = 1 << 7;

    /// Two numbers in a word, `low` in its low half; one that does not fit is 0, which is "none" of both words' four.
    pub const fn pair(low: u32, high: u32) -> u32 {
        let low = if low > 0xffff { 0 } else { low };
        let high = if high > 0xffff { 0 } else { high };
        low | high << 16
    }

    /// The record as the buffer holds it.
    pub fn words(&self) -> &[u32; LIGHT_WORDS] {
        // SAFETY: the struct is `repr(C)` of 4-byte numbers alone (its size is asserted above), so it has the array's
        // size and alignment and no padding, and every bit pattern is a `u32`.
        unsafe { &*core::ptr::from_ref(self).cast::<[u32; LIGHT_WORDS]>() }
    }
}
