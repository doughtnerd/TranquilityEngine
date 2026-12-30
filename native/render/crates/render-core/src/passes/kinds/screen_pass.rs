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

    /// Where the camera is.
    pub fn eye(&self) -> [f32; 3] {
        let world = super::decals::camera_world(&self.view);
        [world[12], world[13], world[14]]
    }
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
