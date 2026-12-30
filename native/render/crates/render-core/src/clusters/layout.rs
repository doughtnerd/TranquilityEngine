//! The clusters' GPU records (task D8b′), in `u32` words: what the kernels (`shaders/kinds/clusters_cull.wgsl`), the
//! vertex pull (`shaders/kinds/clusters_vertex.wgsl`) and the twin ([`super::twin`]) all read.
//!
//! The model's records are `src/engine/render/clusters/layout.ts`' word for word (`MESH`, `NODE_SLOT`, `GROUP`,
//! `CLUSTER`, `INSTANCE`, `WORK_ITEM`, `VISIBLE`, `BIN`, `DRAW_ARGS`, `COUNTERS`, the marks), so a page built by the
//! model pipeline (`models/clusters/`) is the same bytes in both renderers. The view block and the queues are the
//! core's own: a view's record and its kernel parameters are one uniform block a view ([`VIEW_STRIDE`] bytes apart,
//! a dynamic offset a repetition, ruling R112), and the hierarchy is walked by its instance's thread, so there is no
//! node queue a level ([`super`]'s notes say why).
//!
//! Every constant here that a kernel reads is declared in the WGSL under the same name
//! (`native/render/crates/render-core/tests/clusters_wgsl.rs` compares them).

/// A record's field that names nothing (`CLUSTER_NONE`).
pub const NONE: u32 = 0xffff_ffff;

/// A model (`MESH`): where its nodes, groups, clusters and pages start in the scene's tables, and how many.
pub const MODEL_WORDS: usize = 8;
pub const MODEL_FIRST_NODE: usize = 0;
pub const MODEL_FIRST_GROUP: usize = 1;
pub const MODEL_FIRST_CLUSTER: usize = 2;
pub const MODEL_FIRST_PAGE: usize = 3;
pub const MODEL_NODES: usize = 4;
pub const MODEL_GROUPS: usize = 5;
pub const MODEL_CLUSTERS: usize = 6;
pub const MODEL_SURFACES: usize = 7;

/// A hierarchy node is [`NODE_CHILDREN`] slots of [`NODE_SLOT_WORDS`] words: a child's bounding sphere, box, the
/// largest error under it, and the child (a node; a group with [`CHILD_LEAF`]; [`CHILD_EMPTY`]).
pub const NODE_SLOT_WORDS: usize = 12;
pub const NODE_SPHERE: usize = 0;
pub const NODE_BOX_MIN: usize = 4;
pub const NODE_ERROR: usize = 7;
pub const NODE_BOX_MAX: usize = 8;
pub const NODE_CHILD: usize = 11;
pub const NODE_CHILDREN: u32 = 8;
pub const CHILD_LEAF: u32 = 0x8000_0000;
pub const CHILD_EMPTY: u32 = 0xffff_ffff;

/// A group: its clusters, its page, whether the page is in the pool.
pub const GROUP_WORDS: usize = 4;
pub const GROUP_FIRST_CLUSTER: usize = 0;
pub const GROUP_CLUSTERS: usize = 1;
pub const GROUP_PAGE: usize = 2;
pub const GROUP_FLAGS: usize = 3;
pub const GROUP_RESIDENT: u32 = 1;

/// A cluster: the sphere and error its level of detail is chosen by, its box, its triangles and surface, where its
/// vertex block and index bytes are in the pool, its group and the group that refines it.
pub const CLUSTER_WORDS: usize = 16;
pub const CLUSTER_SPHERE: usize = 0;
pub const CLUSTER_BOX_MIN: usize = 4;
pub const CLUSTER_ERROR: usize = 7;
pub const CLUSTER_BOX_MAX: usize = 8;
pub const CLUSTER_PACKED: usize = 11;
pub const CLUSTER_VERTEX: usize = 12;
pub const CLUSTER_INDEX: usize = 13;
pub const CLUSTER_GROUP: usize = 14;
pub const CLUSTER_REFINED: usize = 15;
pub const TRIANGLES_MASK: u32 = 0xff;
pub const SURFACE_SHIFT: u32 = 8;
pub const SURFACE_MASK: u32 = 0xffff;
pub const LEVEL_SHIFT: u32 = 24;
pub const LEVEL_MASK: u32 = 0x7f;
/// The group that refines the cluster is in the pool: the cluster is drawn only where its own error is fine enough.
pub const FINER_RESIDENT: u32 = 0x8000_0000;

/// An instance: world matrix, last frame's, lightmap scale and offset, world box, the scale its model's errors are
/// multiplied by, its caster texel, its first entry of the bin map, flags, layers, and the root of its model's
/// hierarchy.
pub const INSTANCE_WORDS: usize = 48;
pub const INSTANCE_WORLD: usize = 0;
pub const INSTANCE_PREVIOUS: usize = 16;
pub const INSTANCE_SCALE_OFFSET: usize = 32;
pub const INSTANCE_BOX_MIN: usize = 36;
pub const INSTANCE_ERROR_SCALE: usize = 39;
pub const INSTANCE_BOX_MAX: usize = 40;
/// The least texel, in metres, of a cascade the instance casts into (task K49; f32): an HLOD proxy's block's
/// `StaticBlock.caster_texel`, 0 for every other instance (it casts into every map). Held against the view's
/// [`VIEW_TEXEL`], as `casters/cascades.rs` holds a plain proxy's (ADR 0786 section 2.4, "Shadows"). `layout.ts` has
/// the instance's model here, which no kernel reads ([`INSTANCE_ROOT`] is what the walk needs of it).
pub const INSTANCE_CASTER_TEXEL: usize = 43;
pub const INSTANCE_FIRST_BIN: usize = 44;
pub const INSTANCE_FLAGS: usize = 45;
pub const INSTANCE_LAYERS: usize = 46;
/// The first node of the instance's model in the scene's node table (the model record's `MODEL_FIRST_NODE`, which
/// the frame's upload reads from the store for it): where its thread starts its walk. `layout.ts`' padding word.
/// The kernels so bind no table of models: a model's record has nothing else a kernel reads, and a table of its
/// own was a ninth storage buffer of the walk's stage (`graph::spec::STAGE_STORAGE_MOST`).
pub const INSTANCE_ROOT: usize = 47;
pub const INSTANCE_CASTS: u32 = 1;
pub const INSTANCE_OCCLUDABLE: u32 = 2;
pub const INSTANCE_HIDDEN: u32 = 4;
pub const INSTANCE_MIRRORED: u32 = 8;
/// The instance is a moving caster (task D8b4): the casters stage's own word for it (moved within the settle
/// frames, or one that always moves), so a cascade's still view and its moving view split the clusters' casters
/// exactly as its still and moving passes split the plain ones ([`VIEW_CASTERS`]).
pub const INSTANCE_MOVING: u32 = 16;
/// The instance is a moving caster by the **local** maps' rule (task K49; it moved within the settle frames, not
/// doubled for one seen moving again): what a local light's still and moving views split by ([`VIEW_LOCAL`]).
pub const INSTANCE_LOCAL_MOVING: u32 = 32;
/// From this bit on, how the instance takes the light (`render_shader::geometry::lit`), for its draws alone.
pub const INSTANCE_LIT_SHIFT: u32 = 8;

/// The bin map: an instance's surface `s` draws in bin `map[first_bin + s][set]`, [`NONE`] for none.
pub const BIN_MAP_WORDS: usize = 2;
pub const BIN_SET_CAMERA: u32 = 0;
pub const BIN_SET_SHADOW: u32 = 1;

/// The planes a view has at most.
pub const MAX_PLANES: u32 = 12;

/// A view's block: `layout.ts`' `VIEW` (96 words), then the kernel's parameters for the view.
pub const VIEW_WORDS: usize = 112;
/// Bytes of the block a repetition binds, and bytes between two views' blocks (a multiple of the device's dynamic
/// offset alignment).
pub const VIEW_BYTES: u64 = (VIEW_WORDS * 4) as u64;
pub const VIEW_STRIDE: u64 = 512;
pub const VIEW_PLANES: usize = 0;
pub const VIEW_CLIP: usize = 48;
/// The view-projection the pyramid was drawn with (last frame's).
pub const VIEW_PYRAMID_CLIP: usize = 64;
pub const VIEW_EYE: usize = 80;
pub const VIEW_PIXEL_SCALE: usize = 84;
pub const VIEW_PIXEL_ERROR: usize = 85;
pub const VIEW_NEAR: usize = 86;
pub const VIEW_MIN_SIZE: usize = 87;
pub const VIEW_PLANE_COUNT: usize = 88;
pub const VIEW_FLAGS: usize = 89;
pub const VIEW_BIN_SET: usize = 90;
pub const VIEW_LAYERS: usize = 91;
/// The first slot of the view's part of the draw list, and its slots.
pub const VIEW_VISIBLE_FIRST: usize = 92;
pub const VIEW_VISIBLE_CAPACITY: usize = 93;
/// The view's first bin of the frame (its bins are back to back): a bin's arguments and its start are at this
/// plus its index.
pub const VIEW_FIRST_BIN: usize = 94;
/// The view's first queue.
pub const VIEW_FIRST_QUEUE: usize = 95;
/// The view's place among the frame's cluster views (its counters' and its dispatch records').
pub const VIEW_INDEX: usize = 96;
/// The instances the kernels test.
pub const VIEW_INSTANCES: usize = 97;
/// The bins the view has.
pub const VIEW_BINS: usize = 98;
/// [`PHASE_EARLY`], [`PHASE_LATE`].
pub const VIEW_PHASE: usize = 99;
/// The pyramid's level 0, in texels (0: the view has no pyramid yet).
pub const VIEW_PYRAMID_WIDTH: usize = 100;
pub const VIEW_PYRAMID_HEIGHT: usize = 101;
/// A pyramid texel's depth `d` is `1 / (d * a + b)` metres from the camera's plane (perspective), `d * a + b`
/// (orthographic).
pub const VIEW_UNPROJECT_A: usize = 102;
pub const VIEW_UNPROJECT_B: usize = 103;
/// The first texel of the view's pyramid in the pyramid buffer.
pub const VIEW_PYRAMID_FIRST: usize = 104;
/// The view's coarsest texel in the pyramid buffer (its last level's one texel: the farthest depth of the whole
/// view). 0 there says the pyramid was never written, and no box is tested against it: a buffer just made is
/// zeros, and depth 0 would hide everything.
pub const VIEW_PYRAMID_TOP: usize = 105;
/// Which casters a shadow view takes (task D8b4; a view of the camera's bin set reads 0, every instance):
/// [`CASTERS_ALL`], or only those that stand still ([`CASTERS_STILL`]: no [`INSTANCE_MOVING`]) or only those that
/// move ([`CASTERS_MOVING`]), as a cascade's pass row's `which` says of the plain casters.
pub const VIEW_CASTERS: usize = 106;
/// A cascade's texel in metres (task K49; f32), which an instance's [`INSTANCE_CASTER_TEXEL`] is held against; 0 for
/// a view that holds no instance back by it (a camera's; a local light's, which takes every proxy, as its plain list
/// does).
pub const VIEW_TEXEL: usize = 107;
/// The cosine of the widest angle a point of a local light's map is seen at (task K49; f32): from its axis to its
/// corner. What an error's obliquity is bounded by ([`VIEW_LOCAL`]).
pub const VIEW_CORNER: usize = 108;
pub const CASTERS_ALL: u32 = 0;
pub const CASTERS_STILL: u32 = 1;
pub const CASTERS_MOVING: u32 = 2;
pub const VIEW_ORTHOGRAPHIC: u32 = 1;
pub const VIEW_OCCLUSION: u32 = 2;
/// `VIEW_MIN_SIZE` is a radius in metres, whatever the distance (task D8b4): an instance is big enough when the
/// half diagonal of its box is at least that. A cascade's rule (R113a: `render_plan::shadows::layer_big_enough`,
/// the threshold at the cascade's near split, in the same 32-bit arithmetic), which no eye plays a part in.
pub const VIEW_SIZE_FIXED: u32 = 4;
/// The view is a local light's map or face (task K49): a perspective from the light. Its casters split by the local
/// maps' mover rule ([`INSTANCE_LOCAL_MOVING`]), and an error is measured **in the map's own texels at the caster's
/// depth**, from the map's plane and not the distance (`twin::error_pixels`): a face is a quarter turn wide, and at its
/// corner an error spans three times the texels the distance alone would say.
pub const VIEW_LOCAL: u32 = 8;

pub const PHASE_EARLY: u32 = 0;
pub const PHASE_LATE: u32 = 1;

/// What the late phase tells the next frame's early phase (a uniform block, written by the host of the late
/// kernels after they ran): whether they ran. An early cull keeps back what is behind the pyramid only when they
/// did, since what it keeps back is drawn by them alone.
pub const LATE_STATE_WORDS: usize = 4;
pub const LATE_STATE_RAN: usize = 0;

/// A queue: how many items were pushed (past `capacity`: dropped, and counted), where its items start, its room.
pub const QUEUE_WORDS: usize = 8;
pub const QUEUE_COUNT: usize = 0;
pub const QUEUE_FIRST: usize = 4;
pub const QUEUE_CAPACITY: usize = 5;
pub const QUEUE_DROPPED: usize = 6;
/// A view's queues, in order: the clusters of the groups the walk reached; the clusters to draw, not yet by bin;
/// and what the early phase found behind the pyramid (instances, nodes, clusters), for the late phase.
pub const QUEUES_A_VIEW: u32 = 5;
pub const QUEUE_CLUSTERS: u32 = 0;
pub const QUEUE_VISIBLE: u32 = 1;
pub const QUEUE_LATE_INSTANCES: u32 = 2;
pub const QUEUE_LATE_NODES: u32 = 3;
pub const QUEUE_LATE_CLUSTERS: u32 = 4;

/// An item of a queue: an instance and a node or a cluster of its model.
pub const WORK_ITEM_WORDS: usize = 2;
/// A slot of the draw list: an instance and a cluster.
pub const VISIBLE_WORDS: usize = 2;
/// A bin of a view in one phase: its clusters, its first slot of the draw list, the scatter's cursor, and the
/// clusters of the view the phase before this one drew, over all its bins (the late phase's slots start after
/// them, and its scatter leaves the first that many of the visible queue alone).
pub const BIN_WORDS: usize = 4;
pub const BIN_COUNT: usize = 0;
pub const BIN_START: usize = 1;
pub const BIN_CURSOR: usize = 2;
pub const BIN_BEFORE: usize = 3;
/// A bin's indirect arguments (`drawIndirect`): vertices, instances, first vertex, first instance.
pub const DRAW_ARGS_WORDS: usize = 4;
/// A view's counters.
pub const COUNTERS_WORDS: usize = 16;
pub const COUNTER_VISIBLE_INSTANCES: usize = 0;
pub const COUNTER_VISIBLE_CLUSTERS: usize = 1;
pub const COUNTER_TRIANGLES: usize = 2;
pub const COUNTER_TESTED_CLUSTERS: usize = 3;
/// What a view's kernels had no room for, a word a cause and a phase (the review's K9: nothing is dropped without
/// its count, and the kinds say each on the error ring: [`super::drops`]). In the early phase: nodes past a walk's
/// stack ([`WALK_STACK`]), clusters past the walk's queue, clusters to draw past the visible queue, and what the
/// early phase keeps back for the late one past the late queues (whole instances, nodes, clusters): those are
/// not drawn in their frame, and the frame after tests them again.
pub const COUNTER_DROPPED_NODES: usize = 4;
pub const COUNTER_DROPPED_CLUSTERS: usize = 5;
pub const COUNTER_DROPPED_VISIBLE: usize = 6;
pub const COUNTER_DROPPED_LATE_INSTANCES: usize = 7;
pub const COUNTER_DROPPED_LATE_NODES: usize = 8;
pub const COUNTER_DROPPED_LATE_CLUSTERS: usize = 9;
/// In the late phase: nodes past a walk's stack, clusters the late walk found past the late clusters' queue, and
/// clusters to draw past the visible queue.
pub const COUNTER_LATE_DROPPED_NODES: usize = 10;
pub const COUNTER_LATE_DROPPED_CLUSTERS: usize = 11;
pub const COUNTER_LATE_DROPPED_VISIBLE: usize = 12;
/// The clusters the view drew while it wanted the group that refines them and the group was out of the pool (task
/// D8b4, ruling R137): what the view drew coarser than its error asks. Each such cluster also marks the group
/// wanted ([`MARK_WANTED`]); the marks are every view's, this is the view's own count, by which a kept shadow
/// layer knows it was drawn before its pages were in.
pub const COUNTER_WANTED: usize = 13;
/// A view's dispatch record in each of the two places that size a dispatch (the cut's sizes, written by the walk;
/// the scatter's, written by the cut): three workgroup counts and a word of padding. The host writes `[0, 1, 1, 0]`
/// each frame and a kernel raises the first.
pub const DISPATCH_WORDS: usize = 4;

/// The cluster views a frame has at most (`plan::VIEWS_MOST`): what sizes the per-view records below.
pub const VIEWS_MOST: usize = 16;
/// The cascades' shadow views a frame has at most (task D8b4): a view a cascade pass row the clusters draw into, two
/// a cascade layer (its still row and its moving row; a layer drawn whole has one), for the 16 layers 4 cascaded
/// lights of 4 cascades have.
pub const CASCADE_VIEWS_MOST: usize = 32;
/// The local lights' shadow views a frame has at most (task K49): a view a spot light's map or a point light's face
/// (each face its own view; a face with movers over a kept picture has the moving row's alone) that is **drawn** this
/// frame: a kept one has none. Sixteen point lights' faces, all drawn anew in one frame. A row past them is not
/// flagged for the clusters and draws the plain meshes (`shadow::flag_local_rows`).
pub const LOCAL_VIEWS_MOST: usize = 96;
/// The shadow views a frame has at most: each kind its own, so that no number of local lights takes a cascade's. A
/// shadow view's place among the frame's views ([`VIEW_INDEX`]) is [`VIEWS_MOST`] plus its place among the shadow
/// views, whatever the frame's cameras.
pub const SHADOW_VIEWS_MOST: usize = CASCADE_VIEWS_MOST + LOCAL_VIEWS_MOST;
/// The views the per-view records below have room for: the cameras', then the shadow views'.
pub const COUNTED_VIEWS: usize = VIEWS_MOST + SHADOW_VIEWS_MOST;
/// **What the cuts count, in one buffer** (`clusters.counted`): the views' counters, then the scatter's sizes, then
/// the streaming marks, each from a fixed word. All three are atomic words the frame's upload clears and the cuts
/// of both phases write, and none is read by a kernel that writes another buffer in their place, so one binding
/// serves where three took three of a stage's eight storage buffers (`graph::spec::STAGE_STORAGE_MOST`; the walk
/// counts in the same buffer). The bins' kernel binds none of it and sizes its scatter from it; the counters are
/// read back from its first [`COUNTED_SIZES`] words and the marks from [`COUNTED_MARKS`] on. The cut's own sizes
/// stay a buffer of their own: the cut binds this one for writing, and a buffer a pass writes cannot size a
/// dispatch of the same pass.
pub const COUNTED_COUNTERS: usize = 0;
/// The first word of the scatter's sizes: a [`DISPATCH_WORDS`] record a view.
pub const COUNTED_SIZES: usize = COUNTED_VIEWS * COUNTERS_WORDS;
/// The first word of the marks ([`marks_words`] of them).
pub const COUNTED_MARKS: usize = COUNTED_SIZES + COUNTED_VIEWS * DISPATCH_WORDS;
/// The bins the frame's cameras have at most, over every cluster view and both phases (a view's bins twice: the
/// early phase's, then after every view's the late phase's): 4096 bins a view, twice, for 16 views.
pub const CAMERA_BINS_MOST: u32 = 131_072;
/// The bins a shadow view has at most (task D8b4; `super::shadow`): one for every solid caster of a winding, one a
/// material a caster is tested or coded with. And the shadow views' bins of a frame, which follow the cameras'.
pub const SHADOW_BINS_A_VIEW: u32 = 1024;
pub const SHADOW_BINS_MOST: u32 = SHADOW_VIEWS_MOST as u32 * SHADOW_BINS_A_VIEW;
/// The bins a frame has at most: the cameras', then the shadow views'.
pub const LIST_BINS_MOST: u32 = CAMERA_BINS_MOST + SHADOW_BINS_MOST;
/// The draw list's header, which its slots follow: two words a bin of the frame, in two planes of
/// [`LIST_BINS_MOST`] words. From word 0, a bin's first slot (the bins' kernel writes it, and the vertex stage
/// reads its bin's there). From word [`LIST_FLAGS`], a bin's geometry flags.
pub const LIST_HEADER_WORDS: u32 = 2 * LIST_BINS_MOST;
/// The first word of the bins' geometry flags in the draw list's header: bin `g` of the frame has
/// `Material.geometry_flags` of its material at `LIST_FLAGS + g` (0 for the default material), written by the
/// frame's upload for each view's bins of each phase. A bin's draws give it as the template's `flags` varying, as
/// a mesh's draw gives its instance's `tags.x` (receives decals, planar receiver): a cluster instance has
/// surfaces of several materials, so the word is the bin's and not the instance's.
pub const LIST_FLAGS: u32 = LIST_BINS_MOST;

/// The marks: two words for every 32 groups, the groups a view wants finer and the groups it drew.
pub const MARKS_PER_32: usize = 2;
pub const MARK_WANTED: u32 = 0;
pub const MARK_DRAWN: u32 = 1;

/// The vertices a cluster's draw has: three for each of the triangles a cluster has at most
/// (`CLUSTER_MAX_TRIANGLES`). A triangle past the cluster's count is degenerate.
pub const DRAW_VERTICES: u32 = 384;
/// The items a workgroup takes.
pub const WORKGROUP: u32 = 64;
/// The entries of a thread's stack as it walks a hierarchy: seven siblings a level and the node itself, for
/// [`WALK_DEPTH`] levels. A node pushed past it is dropped and counted (`COUNTER_DROPPED_NODES`).
pub const WALK_STACK: u32 = 64;
pub const WALK_DEPTH: u32 = 9;

/// A vertex block's header (`models/clusters/types.ts`' `QUANTIZED`): the mesh's streams, the position grid's origin
/// and step, the cluster's UV range; then the records, two position words and one for each stream.
pub const BLOCK_HEADER_WORDS: u32 = 9;
pub const BLOCK_STREAMS: u32 = 0;
pub const BLOCK_ORIGIN: u32 = 1;
pub const BLOCK_STEP: u32 = 4;
pub const BLOCK_UV_ORIGIN: u32 = 5;
pub const BLOCK_UV_STEP: u32 = 7;
pub const BLOCK_POSITION_WORDS: u32 = 2;
pub const STREAM_NORMAL: u32 = 1;
pub const STREAM_TANGENT: u32 = 2;
/// In a tangent's word: the bitangent's sign, the y half's lowest bit (set: -1; `models/clusters/types.ts`).
pub const TANGENT_SIGN_BIT: u32 = 1 << 16;
pub const STREAM_UV: u32 = 4;
pub const STREAM_LIGHTMAP_UV: u32 = 8;
pub const STREAM_COLOR: u32 = 16;

/// The words of the marks of `groups` groups.
pub const fn marks_words(groups: u32) -> usize {
    groups.div_ceil(32) as usize * MARKS_PER_32
}

/// The word of group `group`'s mark `which` ([`MARK_WANTED`], [`MARK_DRAWN`]) in marks that start at word `first`,
/// and its bit.
pub const fn mark_word(first: u32, group: u32, which: u32) -> u32 {
    first + (group >> 5) * MARKS_PER_32 as u32 + which
}

pub const fn mark_bit(group: u32) -> u32 {
    1 << (group & 31)
}

/// The depth pyramid (`passes/kinds/pyramid.rs`' contract): the levels a pyramid has at most, a level's size from
/// the size of the depth it was built from, and where a level starts in the buffer.
pub const PYRAMID_LEVELS_MOST: u32 = 12;

/// Level `level`'s width or height for a depth of `size` texels on that axis: half the level before it, rounded
/// down, never less than 1. Level 0 is half the depth.
pub const fn pyramid_extent(size: u32, level: u32) -> u32 {
    let extent = size >> (level + 1);
    if extent == 0 {
        1
    } else {
        extent
    }
}

/// The levels of the pyramid of a `width` × `height` depth: down to 1 × 1, [`PYRAMID_LEVELS_MOST`] at most.
pub const fn pyramid_levels(width: u32, height: u32) -> u32 {
    let mut levels = 1;
    while levels < PYRAMID_LEVELS_MOST
        && (pyramid_extent(width, levels - 1) > 1 || pyramid_extent(height, levels - 1) > 1)
    {
        levels += 1;
    }
    levels
}

/// The first texel of level `level` in the buffer: the levels are row by row, level after level.
pub const fn pyramid_start(width: u32, height: u32, level: u32) -> u32 {
    let mut start = 0;
    let mut at = 0;
    while at < level {
        start += pyramid_extent(width, at) * pyramid_extent(height, at);
        at += 1;
    }
    start
}

/// The texels of the whole pyramid of a `width` × `height` depth.
pub const fn pyramid_texels(width: u32, height: u32) -> u32 {
    pyramid_start(width, height, pyramid_levels(width, height))
}
