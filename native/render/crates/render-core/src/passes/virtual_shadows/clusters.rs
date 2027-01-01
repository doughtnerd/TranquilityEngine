//! The casters drawn by their clusters (CM4, task D8b3a, the review's K78): each is cut to each page it stands over.
//!
//! **A page is a view of its own.** The cull pairs a clustered caster with a page as it does any other. [`WALK`] goes
//! down its model's hierarchy for the pair and [`CUT`] draws the clusters whose error is under one texel **of the
//! page**, in the light's space: a sun level's texel, a local map's at its mip and the cluster's distance
//! (`rules.ts`' `vsmErrorTexels`). The cameras have no part in it: a camera chose the page, and with it the texel. The
//! TypeScript's raster cut a caster once a view by a pixel's footprint, so a page two views read was drawn as the
//! nearer asked, and a page of a coarse level at a triangle a pixel. There is no bias of the detail either: a page's
//! resolution carries it.
//!
//! **A row a surface.** A clustered instance has a row of `vsm.casters` for each surface of its model (a submesh of its
//! mesh), as it would have without clusters: `caster_flags::CLUSTERS`, the hierarchy's first node in `GEOMETRY`, the
//! surface in `MATERIAL`, and the bin of the surface's material. So its material's edits, its motion and its boxes are
//! the rows' of any caster. A model of several surfaces is walked once for each.
//!
//! **A pair of a cluster** is a pair of its caster with the cluster in `POOL`: bit 0 the pool, bit 1 set, the cluster
//! from bit 2 (`clusters.wgsl`; `caster.wgsl`, PAGED). The cull's own pair of the row stays in the bin and draws
//! nothing: it has no bit 1.
//!
//! **A page that holds a cluster coarser than its texel** (the finer ones were not in memory; ruling R137) is flagged
//! `entry_flags::COARSE`, the finer group is marked as wanted with the frame's marks (`passes/kinds/clusters_early.rs`,
//! "Streaming"), and [`REFRESH`] has the page drawn again when the store next changes. A page that has all it asks for
//! is not touched by the streaming.
//!
//! **What has no room** in the queue or among the pairs is counted with the pairs the cull drops, and its page is not
//! read (`pressure.rs`).

use alloc::string::String;

use render_abi::tables::{caster_key, mesh_vertex_layout};
use render_abi::{Batch, ClusterModel, Drawable, Mesh};

use super::chains::{same, MAP_ROWS, PAGE_TABLE};
use super::{crowds, details};
use super::paged::Holds;
use super::raster::HASHED;
use crate::clusters::layout::MODEL_FIRST_NODE;
use crate::clusters::plan::Plan;
use crate::clusters::store::Store;
use crate::graph::spec::{Bind, Binding, Create, Dispatch, Made, PassSpec, Source, Step};
use crate::graph::{BufferDecl, GraphState};
use crate::kernels::texts;
use crate::kernels::vsm::{self, TIERS};
use crate::passes::kinds::{raster, Buffer, BufferSlot, Buffers, ClustersEarly, DrawRecord, Kind, CASTER_TURN};
use crate::pipeline::keys::Pass;
use crate::scene::handles::index_of;
use crate::terrain::details::chunks::RECORDS as DETAIL_RECORDS;
use crate::FrameContext;

// The clusters' own buffers (`passes/kinds/clusters_early.rs`): their records, what the frame's kernels count and mark,
// and the one vertex a cluster's draw is given.
const NODES: &str = "clusters.nodes";
const GROUPS: &str = "clusters.groups";
const RECORDS: &str = "clusters.records";
const COUNTED: &str = "clusters.counted";
const CORNERS: &str = "clusters.corners";

const LISTS: &str = "vsm.lists";
const FLAT_PAIRS: &str = "vsm.flat_pairs";
const CASTERS: &str = "vsm.casters";
/// The clusters to cut, and the cut's workgroups.
pub const QUEUE: &str = "vsm.cluster_queue";
pub const CUT_SIZE: &str = "vsm.cluster_size";

/// Clusters to cut for each pair the tier has room for: most of what a page's walk reaches is drawn.
const QUEUED_A_PAIR: u64 = 2;
const PAIR_BYTES: u64 = 16;

const KEYS: u8 = Pass::VirtualShadows.id();
const REFRESH_KEY: u32 = 40;
const WALK_KEY: u32 = 41;
const CUT_KEY: u32 = 43;

const SHARED: &str = include_str!("../../../../../shaders/virtual_shadows/clusters.wgsl");
const REFRESH_TEXT: &str = include_str!("../../../../../shaders/virtual_shadows/clusters_refresh.wgsl");
const WALK_TEXT: &str = include_str!("../../../../../shaders/virtual_shadows/clusters_walk.wgsl");
const CUT_TEXT: &str = include_str!("../../../../../shaders/virtual_shadows/clusters_cut.wgsl");

const fn on(binding: u32, name: &'static str, bind: Bind) -> Binding {
    Binding::new(binding, Source::Graph(name), bind)
}

/// Over every entry of every map.
pub const REFRESH: PassSpec<'static> = PassSpec {
    first_key: REFRESH_KEY,
    bindings: &[on(1, PAGE_TABLE, Bind::StorageReadWrite)],
    steps: &[Step { entry: "refresh", dispatch: Dispatch::Fixed([super::page_math::LOCAL_ENTRIES.div_ceil(64), super::maps::MAPS as u32, 1]) }],
    module: REFRESH_TEXT,
    ..PassSpec::compute("vsm.cluster_refresh", "virtual_shadows/cluster_refresh/kernel", KEYS)
};

/// A thread a pair, sized as the bins' scatter is: `ARM` runs before it.
pub const WALK: PassSpec<'static> = PassSpec {
    first_key: WALK_KEY,
    bindings: &[
        on(1, LISTS, Bind::StorageReadWrite),
        on(2, FLAT_PAIRS, Bind::StorageRead),
        on(3, CASTERS, Bind::StorageRead),
        on(4, NODES, Bind::StorageRead),
        on(5, GROUPS, Bind::StorageRead),
        on(6, QUEUE, Bind::StorageWrite),
        on(7, CUT_SIZE, Bind::StorageWrite),
        on(8, PAGE_TABLE, Bind::StorageReadWrite),
        on(10, MAP_ROWS, Bind::Uniform),
    ],
    steps: &[
        Step { entry: "begin", dispatch: Dispatch::Fixed([1, 1, 1]) },
        Step { entry: "walk", dispatch: vsm::BIN_SCATTER.sized() },
    ],
    module: WALK_TEXT,
    ..PassSpec::compute("vsm.cluster_walk", "virtual_shadows/cluster_walk/kernel", KEYS)
};

/// A thread a queued cluster.
pub const CUT: PassSpec<'static> = PassSpec {
    first_key: CUT_KEY,
    bindings: &[
        on(1, LISTS, Bind::StorageReadWrite),
        on(2, FLAT_PAIRS, Bind::StorageReadWrite),
        on(3, CASTERS, Bind::StorageRead),
        on(4, RECORDS, Bind::StorageRead),
        on(5, QUEUE, Bind::StorageRead),
        on(6, "vsm.bins", Bind::StorageReadWrite),
        on(7, COUNTED, Bind::StorageReadWrite),
        on(8, PAGE_TABLE, Bind::StorageReadWrite),
        on(10, MAP_ROWS, Bind::Uniform),
    ],
    steps: &[Step { entry: "cut", dispatch: Dispatch::Indirect { source: Source::Graph(CUT_SIZE), offset: 0, stride: 0 } }],
    module: CUT_TEXT,
    ..PassSpec::compute("vsm.cluster_cut", "virtual_shadows/cluster_cut/kernel", KEYS)
};

/// The queue and the cut's size at a tier of `pairs` bytes of pairs. A frame's own: nothing is kept in them.
pub const fn creates(pairs: u64) -> [Create; 2] {
    [
        Create { name: QUEUE, made: Made::Buffer(BufferDecl::new(PAIR_BYTES + pairs * QUEUED_A_PAIR)) },
        Create { name: CUT_SIZE, made: Made::Buffer(BufferDecl::new(16)) },
    ]
}

/// The generated kernels' records and rules, and the box and the square of a page, of `kernels/vsm.wgsl`.
const RULES: [[u32; 2]; 2] = [vsm::CULL.parts[0], vsm::CULL.parts[6]];

/// The text of the kernel `key` is a pipeline of: after the generated kernels' rules. False when it is none of these.
pub fn module_text(key: u32, text: &mut String) -> bool {
    let own: &[&str] = match key & 0xfff {
        REFRESH_KEY => &[REFRESH_TEXT],
        WALK_KEY | 42 => &[SHARED, WALK_TEXT],
        CUT_KEY => &[SHARED, CUT_TEXT],
        crowds::PLACE_KEY => &[crowds::PLACE_TEXT],
        details::MARK_KEY => &[DETAIL_RECORDS, details::SHARED, details::MARK_TEXT],
        details::CULL_KEY => &[DETAIL_RECORDS, details::SHARED, details::CULL_TEXT],
        _ => return false,
    };
    let Some(rules) = texts::read(vsm::CULL.text) else {
        return false;
    };
    for [from, to] in RULES.iter().take(own.len()) {
        text.push_str(rules.get(*from as usize..*to as usize).unwrap_or(""));
    }
    own.iter().for_each(|part| text.push_str(part));
    true
}

const _: () = assert!(same(vsm::CULL.name, "vsm.cull") && TIERS.len() == 3);

/// What a clustered caster is drawn from this frame.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Model {
    /// Its hierarchy's first node.
    pub root: u32,
    /// Its records' token: another when the same places hold another model.
    pub token: u32,
}

/// The frame's clusters.
pub struct Clusters<'a> {
    store: &'a Store,
    frame: &'a FrameContext,
    /// The records, the pool and the one vertex; none while no page of any model is in memory.
    buffers: Option<[BufferSlot; 3]>,
}

impl<'a> Clusters<'a> {
    /// None in a frame whose clusters draw nothing: a clustered caster is then drawn by its mesh, as a camera draws it.
    pub fn of<T: Holds>(kinds: &'a T, frame: &'a FrameContext, graph: &GraphState, buffers: &mut Buffers) -> Option<Self> {
        if !Plan::wanted(frame) {
            return None;
        }
        let store = kinds.held::<ClustersEarly>()?.store();
        let pool = store.pool().filter(|_| graph.created(COUNTED) && graph.created(RECORDS));
        let buffers = pool.map(|pool| [RECORDS, pool.name, CORNERS].map(|name| buffers.slot(Buffer::Graph(name))));
        Some(Clusters { store, frame, buffers })
    }

    /// Counts what came into memory and left it.
    pub fn version(&self) -> u32 {
        self.store.version()
    }

    /// The model of drawable row `drawable`; none while its records are on their way.
    pub fn model(&self, drawable: u32) -> Option<Model> {
        self.buffers?;
        let scene = &self.frame.scene;
        let (drawables, batches, meshes, models) =
            (scene.drawables(), scene.batches(), scene.meshes(), scene.cluster_models());
        // SAFETY: read between the plan that published the tables and the frame's last pass; nothing writes them.
        let (batch, mesh, model, data) = unsafe {
            (
                drawables.column(Drawable::level_batch),
                batches.column(Batch::mesh),
                meshes.column(Mesh::cluster_model),
                models.column(ClusterModel::data),
            )
        };
        let batch = index_of(batch.get(drawable as usize)?[0]) as usize;
        let mesh = index_of(*mesh.get(batch)?) as usize;
        let row = index_of(*model.get(mesh)?) as usize;
        let token = *data.get(row)?;
        let root = self.store.model(row, token)?[MODEL_FIRST_NODE];
        Some(Model { root, token })
    }

    /// The draw of the clusters of a surface whose mesh's caster is `plain`: the caster of the same material, its
    /// vertices pulled from the pool (`clusters_pull.wgsl`, PAGED). The places of the draw list and of the instances,
    /// which a page's draw does not read, hold the records.
    pub fn record(&self, plain: &DrawRecord) -> Option<DrawRecord> {
        let [records, pool, corners] = self.buffers?;
        let keeps = caster_key::CUTOUT
            | caster_key::DOUBLE_SIDED
            | u32::from(CASTER_TURN)
            | HASHED;
        let variant = u32::from(plain.variant) & keeps | caster_key::NORMAL | caster_key::UV;
        Some(DrawRecord {
            material: plain.material,
            own: plain.own,
            shader: plain.shader,
            ..DrawRecord::own(ClustersEarly::KEY, corners, BufferSlot::NONE)
                .with_vertices(mesh_vertex_layout::POSITION_NORMAL_UV, 0, false)
                .with_indices(0, crate::clusters::layout::DRAW_VERTICES)
                .with_surface(plain.material, variant as u16, plain.raster & raster::MIRRORED)
                .with_data(&[records, records, records, pool])
        })
    }
}
