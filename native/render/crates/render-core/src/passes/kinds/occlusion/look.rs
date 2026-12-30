//! What the occlusion's shader is told of a view (`OcclusionView` of `shaders/occlusion/occlusion.wgsl`), and whether the
//! frame before's result is still the view's. Pure functions.

use render_abi::AmbientOcclusion;

use super::super::screen_pass::Lens;

/// The words of a view's block.
pub const VIEW_WORDS: usize = 44;
/// The word that says the frame before's result is this view's.
pub const REMEMBERS: usize = 21;
/// The frames a pixel's occlusion is the mean of at most, however long it stood still.
const FRAMES_MOST: f32 = 12.0;
/// The camera is another one when it moved this far in a frame, metres: `render/temporalHistory.ts`' `TAA_RESET_DISTANCE`.
const CUT_DISTANCE: f32 = 5.0;
/// `AO_SETTINGS`' share of a side from which the occlusion is worked out a pixel a texel; below it, two by two pixels.
const WHOLE_FROM: f32 = 0.75;

/// Whether a record asks for occlusion at all: an intensity, a radius or a sample count of 0 is none.
pub fn asks(record: &AmbientOcclusion) -> bool {
    record.intensity > 0.0 && record.radius > 0.0 && record.samples > 0
}

/// The slices of a tier's `samples` and the steps along each side of one: `slices * 2 * steps` is `samples`, for the
/// tiers' own 8, 16, 32 and 48.
pub fn shape(samples: u16) -> [u32; 2] {
    let samples = u32::from(samples);
    let slices = match samples {
        32.. => 4,
        8.. => 2,
        _ => 1,
    };
    [slices, (samples / (2 * slices)).max(1)]
}

/// The size a view of `width` by `height` pixels is worked out at, and the pixels a texel covers each way.
pub fn work(ratio: f32, [width, height]: [u32; 2]) -> [u32; 3] {
    let covers = if ratio > WHOLE_FROM { 1 } else { 2 };
    [width.div_ceil(covers), height.div_ceil(covers), covers]
}

/// What a view was seen by the frame before.
#[derive(Clone, Copy, Debug)]
pub struct Kept {
    /// `View.view_id`.
    pub id: u32,
    pub set: usize,
    pub rect: [u32; 4],
    pub eye: [f32; 3],
    pub projection: [f32; 16],
}

impl Kept {
    /// Whether the view `now` sees goes on from this one: the same pixels, the same lens, and an eye that did not jump
    /// (`render/temporalHistory.ts`' `CameraCutDetector`). `shift`: how far the render origin moved since.
    pub fn goes_on(&self, now: &Kept, shift: [f32; 4]) -> bool {
        let moved: f32 = (0..3).map(|a| now.eye[a] + shift[a] - self.eye[a]).map(|d| d * d).sum();
        let same_lens = self.projection.iter().zip(&now.projection).enumerate().all(|(at, (before, now))| {
            // the jitter of a temporal pass moves these a pixel or two
            let slack = if matches!(at, 8 | 9 | 12 | 13) { 0.01 } else { 1e-5 * before.abs().max(1.0) };
            (before - now).abs() <= slack
        });
        self.id == now.id
            && self.set == now.set
            && self.rect == now.rect
            && moved <= CUT_DISTANCE * CUT_DISTANCE
            && same_lens
    }
}

/// `a * b`, column-major.
fn times(a: &[f32; 16], b: &[f32; 16]) -> [f32; 16] {
    core::array::from_fn(|at| {
        let (column, row) = (at / 4, at % 4);
        (0..4).map(|k| a[k * 4 + row] * b[column * 4 + k]).sum()
    })
}

/// A view's block.
pub struct Look<'a> {
    pub record: &'a AmbientOcclusion,
    pub lens: &'a Lens,
    pub rect: [u32; 4],
    /// [`work`]'s.
    pub work: [u32; 3],
    /// The view's layer of the textures the occlusion is worked out in.
    pub layer: u32,
    pub frame: u32,
    /// The world to the clip space of the frame before, and how far the render origin moved since.
    pub previous: &'a [f32; 16],
    pub shift: [f32; 4],
    /// The share of itself the depth may be off by: its format's.
    pub depth_error: f32,
}

impl Look<'_> {
    /// Its words; [`REMEMBERS`] is left 0.
    pub fn words(&self) -> [u32; VIEW_WORDS] {
        let Look { record, lens, rect, work, layer, .. } = self;
        let p = &lens.projection;
        let flat = lens.is_orthographic();
        let (width, height) = (rect[2] as f32, rect[3] as f32);
        // the clip space's x is `p0 x + p8 z` over z in a perspective view, `p0 x + p12` in an orthographic one
        let middle = if flat { [p[12], p[13]] } else { [p[8], p[9]] };
        let place = [
            2.0 / (width * p[0]),
            -2.0 / (height * p[5]),
            (-1.0 - middle[0]) / p[0],
            (1.0 - middle[1]) / p[5],
        ];
        let [slices, steps] = shape(record.samples);
        let look = [record.radius, 0.5 * record.intensity, slices as f32, steps as f32];
        let more = [f32::from(u8::from(flat)), lens.far, self.depth_error, FRAMES_MOST];
        let mut world = super::super::decals::camera_world(&lens.view);
        for axis in 0..3 {
            world[12 + axis] += self.shift[axis];
        }
        let to_previous = times(self.previous, &world);
        // the depth of a clip-space point: its w, or, with a w of 1, the depth range undone
        let previous_depth = if flat {
            [0.0, 0.0, 1.0 / p[10], -p[14] / p[10]]
        } else {
            [0.0, 0.0, 0.0, 1.0]
        };
        let mut out = [0u32; VIEW_WORDS];
        out[..4].copy_from_slice(rect);
        out[4..8].copy_from_slice(&[work[0], work[1], work[2], *layer]);
        out[20] = self.frame;
        let floats = |out: &mut [u32], values: &[f32]| {
            for (word, value) in out.iter_mut().zip(values) {
                *word = value.to_bits();
            }
        };
        floats(&mut out[8..], &place);
        floats(&mut out[12..], &look);
        floats(&mut out[16..], &more);
        floats(&mut out[24..], &to_previous);
        floats(&mut out[40..], &previous_depth);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAW: Kept = Kept {
        id: 7,
        set: 0,
        rect: [0, 0, 64, 32],
        eye: [1.0, 2.0, 3.0],
        projection: [1.0, 0.0, 0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, -0.1, 0.0],
    };

    #[test]
    fn a_tiers_samples_are_shared_out_whole() {
        for (samples, shape_of) in [(8, [2, 2]), (16, [2, 4]), (32, [4, 4]), (48, [4, 6]), (1, [1, 1]), (6, [1, 3])] {
            assert_eq!(shape(samples), shape_of, "{samples}");
        }
        assert_eq!(work(0.5, [65, 32]), [33, 16, 2]);
        assert_eq!(work(1.0, [65, 32]), [65, 32, 1]);
    }

    #[test]
    fn a_view_goes_on_until_it_jumps_or_is_another() {
        let none = [0.0; 4];
        assert!(SAW.goes_on(&SAW, none));
        assert!(SAW.goes_on(&Kept { eye: [5.0, 2.0, 3.0], ..SAW }, none));
        assert!(!SAW.goes_on(&Kept { eye: [7.0, 2.0, 3.0], ..SAW }, none));
        // the origin moved with the camera: it stands where it stood
        assert!(SAW.goes_on(&Kept { eye: [-99.0, 2.0, 3.0], ..SAW }, [100.0, 0.0, 0.0, 0.0]));
        assert!(!SAW.goes_on(&SAW, [100.0, 0.0, 0.0, 0.0]));
        let mut zoomed = SAW;
        zoomed.projection[0] = 1.1;
        assert!(!SAW.goes_on(&zoomed, none));
        let mut jittered = SAW;
        jittered.projection[8] = 0.002;
        assert!(SAW.goes_on(&jittered, none));
        for other in [Kept { id: 8, ..SAW }, Kept { set: 1, ..SAW }, Kept { rect: [0, 0, 64, 33], ..SAW }] {
            assert!(!SAW.goes_on(&other, none));
        }
    }
}
