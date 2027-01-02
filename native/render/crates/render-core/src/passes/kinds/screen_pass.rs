//! What the kinds that work a term out for every pixel share (CM4, task D11c): the views the geometry pass draws and
//! where, and the passes over a view's rectangle, with the view's block bound at a dynamic offset.

use alloc::vec::Vec;

use render_abi::tables::pass_kind;
use render_abi::{Pass as PassRow, View};
use render_device::{
    BindGroupId, BindGroupLayoutEntry, BindingResource, BindingType, PassCommand, TextureSampleType,
    TextureViewDimension,
};

use super::super::rect::view_pixels;
use super::super::scene::{OwnTargets, UNIFORM_STRIDE};
use crate::gpu::{BindEntry, PooledBuffer, PooledTexture};
use crate::graph::{names, GraphState, Size};
use crate::FrameContext;

/// A view the geometry pass draws this frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Seen {
    /// Its row of the view table.
    pub view: usize,
    /// Its target set: 0 the shared targets, `k` own set `k`.
    pub set: usize,
    /// Where it draws in the set's targets, in pixels from the top left: x, y, width, height.
    pub rect: [u32; 4],
}

/// The graph's view of target set `set`.
pub fn view_of(set: usize) -> u16 {
    if set == 0 {
        0
    } else {
        OwnTargets::view(set)
    }
}

/// The size of target set `set`'s textures.
pub fn size_of(targets: &OwnTargets, set: usize) -> Size {
    if set == 0 {
        Size::Surface
    } else {
        let [width, height] = targets.size(set);
        Size::Fixed { width, height }
    }
}

/// Gives `each` the views the geometry pass draws into targets it made in `graph`, in its order.
pub fn geometry_views(frame: &FrameContext, graph: &GraphState, targets: &OwnTargets, mut each: impl FnMut(Seen)) {
    let size = graph.surface_size();
    if size.contains(&0) || frame.scene.rows(PassRow::DESC.id) == 0 {
        return;
    }
    let (passes, views) = (frame.scene.passes(), frame.scene.views());
    // SAFETY: read between the plan that published the tables and the frame's last pass; nothing writes them.
    let (kinds, of, wants, rects) = unsafe {
        (
            passes.column(PassRow::kind),
            passes.column(PassRow::view),
            views.column(View::geometry_targets),
            views.column(View::rect),
        )
    };
    let view_rows = usize::from(frame.settings.view_count).min(rects.len());
    for p in 0..usize::from(frame.settings.pass_count).min(kinds.len()) {
        let view = usize::from(of[p]);
        if kinds[p] != pass_kind::GEOMETRY || view >= view_rows || wants[view] == 0 {
            continue;
        }
        let Some(rect) = view_pixels(rects[view], size) else {
            continue;
        };
        let set = targets.of(view as u32);
        if !graph.created_in(names::GBUFFER_VIEW_DEPTH, view_of(set)) {
            continue;
        }
        let rect = if set == 0 {
            rect
        } else {
            let [width, height] = targets.size(set);
            [0, 0, width, height]
        };
        each(Seen { view, set, rect });
    }
}

/// How a view's camera sees, for a shader that turns a pixel and a depth into a place.
#[derive(Clone, Copy, Debug)]
pub struct Lens {
    /// The world to the view, column-major.
    pub view: [f32; 16],
    pub projection: [f32; 16],
    pub near: f32,
    /// The far plane; a very far one for a view with none.
    pub far: f32,
}

impl Lens {
    pub fn of(frame: &FrameContext, view: usize) -> Lens {
        let views = frame.scene.views();
        // SAFETY: as `geometry_views`'.
        unsafe {
            let far = views.column(View::far)[view];
            Lens {
                view: views.column(View::view_matrix)[view],
                projection: views.column(View::projection)[view],
                near: views.column(View::near)[view],
                far: if far.is_finite() && far > 0.0 { far } else { 1.0e30 },
            }
        }
    }

    pub fn is_orthographic(&self) -> bool {
        self.projection[15] == 1.0
    }

    /// The view to the world, column-major.
    pub fn world(&self) -> [f32; 16] {
        super::decals::camera_world(&self.view)
    }

    /// A pixel of `rect` to its x and y in the view, `pixel * place.xy + place.zw`: a metre away in a perspective view,
    /// and as they are in an orthographic one.
    pub fn place(&self, rect: [u32; 4]) -> [f32; 4] {
        let p = &self.projection;
        let [x, y, width, height] = rect.map(|pixels| pixels as f32);
        let across = [2.0 / (width * p[0]), -2.0 / (height * p[5])];
        // the clip space's x is `p0 x + p8 z` over z in a perspective view, `p0 x + p12` in an orthographic one
        let middle = if self.is_orthographic() { [p[12], p[13]] } else { [p[8], p[9]] };
        let first = [(-1.0 - middle[0]) / p[0], (1.0 - middle[1]) / p[5]];
        [across[0], across[1], first[0] - x * across[0], first[1] - y * across[1]]
    }

    /// Where the camera is.
    pub fn eye(&self) -> [f32; 3] {
        let world = self.world();
        [world[12], world[13], world[14]]
    }

    /// This view's space to the clip space `previous` (the frame before's world to clip) of what stood still, the render
    /// origin having moved by `shift` since; and what a clip-space point there is multiplied by for its view depth.
    pub fn to_previous(&self, previous: &[f32; 16], shift: [f32; 4]) -> ([f32; 16], [f32; 4]) {
        let mut world = self.world();
        for axis in 0..3 {
            world[12 + axis] += shift[axis];
        }
        // the depth of a clip-space point: its w, or, with a w of 1, the depth range undone
        let p = &self.projection;
        let depth = if self.is_orthographic() {
            [0.0, 0.0, 1.0 / p[10], -p[14] / p[10]]
        } else {
            [0.0, 0.0, 0.0, 1.0]
        };
        (times(previous, &world), depth)
    }
}

/// What a pass that keeps something a pixel takes for the frame before's world to clip space in the view of row `view`:
/// that frame's own, with this frame's move of the picture (`View.jitter`) in place of that frame's. So what stood still
/// before a still camera is found in the pixel it is in now, and what is kept is read as it was stored: looked up by where
/// that frame drew it, it would lie up to a pixel away, and every frame would smooth it once more. (Unreal's velocities
/// have both moves taken out, which is the same place.) What was drawn with the matrix itself, a depth pyramid, is looked up
/// by `View.prev_view_projection`.
pub fn seen_before(frame: &FrameContext, view: usize) -> [f32; 16] {
    let views = frame.scene.views();
    // SAFETY: as `geometry_views`'.
    let (mut clip, now, before) = unsafe {
        (
            views.column(View::prev_view_projection)[view],
            views.column(View::jitter)[view],
            views.column(View::prev_jitter)[view],
        )
    };
    move_picture(&mut clip, [now[0] - before[0], now[1] - before[1]]);
    clip
}

/// Moves the picture `clip` gives, a matrix to clip space, by `by` of its units.
pub fn move_picture(clip: &mut [f32; 16], by: [f32; 2]) {
    for column in clip.chunks_exact_mut(4) {
        column[0] += by[0] * column[3];
        column[1] += by[1] * column[3];
    }
}

/// The camera is another one when it moved this far in a frame, metres: `render/temporalHistory.ts`' `TAA_RESET_DISTANCE`.
const CUT_DISTANCE: f32 = 5.0;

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
        let now_side = |axis: usize| now.rect[2 + axis].max(1) as f32;
        let same_lens = self.projection.iter().zip(&now.projection).enumerate().all(|(at, (before, now))| {
            // the anti-aliasing moves these by less than a pixel (`View.jitter`), which is 2 parts of the side
            let slack = match at {
                8 | 12 => 2.0 / now_side(0),
                9 | 13 => 2.0 / now_side(1),
                _ => 1e-5 * before.abs().max(1.0),
            };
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
pub fn times(a: &[f32; 16], b: &[f32; 16]) -> [f32; 16] {
    core::array::from_fn(|at| {
        let (column, row) = (at / 4, at % 4);
        (0..4).map(|k| a[k * 4 + row] * b[column * 4 + k]).sum()
    })
}

/// The words of a uniform's stride.
pub const BLOCK_WORDS: usize = UNIFORM_STRIDE as usize / 4;

/// Adds `words` to `blocks`, filled up to a uniform's stride.
pub fn block(blocks: &mut Vec<u32>, words: &[u32]) {
    let end = blocks.len() + BLOCK_WORDS;
    blocks.extend_from_slice(words);
    blocks.resize(end, 0);
}

/// The bytes of a buffer of `count` blocks, rounded up to a power of two of them: a view more makes no new buffer.
pub fn blocks_bytes(count: usize) -> u64 {
    count.next_power_of_two() as u64 * u64::from(UNIFORM_STRIDE)
}

/// A layout's entry of the view's block, at binding 0.
pub const fn block_entry(visibility: u32, words: usize) -> BindGroupLayoutEntry {
    BindGroupLayoutEntry {
        binding: 0,
        visibility,
        ty: BindingType::UniformBuffer {
            dynamic_offset: true,
            min_size: words as u64 * 4,
        },
    }
}

/// A layout's entry of a texture read a texel at a time.
pub const fn texels_entry(binding: u32, visibility: u32, dimension: TextureViewDimension) -> BindGroupLayoutEntry {
    BindGroupLayoutEntry {
        binding,
        visibility,
        ty: BindingType::Texture {
            sample: TextureSampleType::Float { filterable: false },
            dimension,
            multisampled: false,
        },
    }
}

/// The group's entry of the views' blocks.
pub fn bind_block(buffer: PooledBuffer, words: usize) -> BindEntry {
    BindEntry {
        binding: 0,
        resource: BindingResource::Buffer {
            buffer: buffer.id,
            offset: 0,
            size: words as u64 * 4,
        },
        generation: buffer.generation,
    }
}

/// The group's entry of a texture.
pub fn bind_texture(binding: u32, texture: PooledTexture) -> BindEntry {
    BindEntry {
        binding,
        resource: BindingResource::TextureView(texture.view),
        generation: texture.generation,
    }
}

/// The most commands [`draw_view`] adds.
pub const VIEW_COMMANDS: usize = 4;

/// Draws the triangle that covers `rect` with `group`, whose block is the `at`th.
pub fn draw_view(commands: &mut Vec<PassCommand>, group: BindGroupId, at: usize, rect: [u32; 4]) {
    let [x, y, width, height] = rect;
    commands.push(PassCommand::SetBindGroup {
        index: 0,
        group,
        offset_first: at as u32,
        offset_count: 1,
    });
    commands.push(PassCommand::SetViewport {
        x: x as f32,
        y: y as f32,
        width: width as f32,
        height: height as f32,
        min_depth: 0.0,
        max_depth: 1.0,
    });
    commands.push(PassCommand::SetScissor { x, y, width, height });
    commands.push(PassCommand::Draw {
        first_vertex: 0,
        vertex_count: 3,
        first_instance: 0,
        instance_count: 1,
    });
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
    fn a_moved_picture_is_moved_by_as_much_wherever_it_is() {
        let clip = SAW.projection;
        let mut moved = clip;
        move_picture(&mut moved, [0.25, -0.5]);
        for place in [[0.0, 0.0, 1.0, 1.0], [3.0, -2.0, 8.0, 1.0]] {
            let of = |clip: &[f32; 16]| -> [f32; 2] {
                let at = |row: usize| (0..4).map(|k| clip[k * 4 + row] * place[k]).sum::<f32>();
                [at(0) / at(3), at(1) / at(3)]
            };
            let (was, now) = (of(&clip), of(&moved));
            assert_eq!([now[0] - was[0], now[1] - was[1]], [0.25, -0.5]);
        }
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
        jittered.projection[8] = 0.03;
        assert!(SAW.goes_on(&jittered, none));
        jittered.projection[8] = 0.04;
        assert!(!SAW.goes_on(&jittered, none));
        for other in [Kept { id: 8, ..SAW }, Kept { set: 1, ..SAW }, Kept { rect: [0, 0, 64, 33], ..SAW }] {
            assert!(!SAW.goes_on(&other, none));
        }
    }
}
