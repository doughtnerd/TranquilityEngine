//! A core frame with a cluster model in it, for the clusters' host-level tests: `kinds_host`'s scene (a camera, a
//! sun with cascades, two local lights, cubes) plus the rows a World with the `clusters3d` fixture's content has: a
//! cluster model of `clusters_host`'s two levels with its pages, a mesh that names it, and a drawable flagged
//! `CLUSTERED` in a geometry pass flagged `CLUSTERS`.

#![allow(dead_code)]

use crate::clusters_host::{Model, PAGES, PAGE_BYTES};
use crate::gbuffer_host::common;
use crate::kinds_host::Scene;
use render_abi::tables::{cluster_model_flags, cluster_page_flags, pass_flags};
use render_abi::{
    drawable_flags, ClusterModel, ClusterPage, Drawable, Mesh, Pass as PassRow, View,
};
use render_core::passes::kinds::{BuiltIn, Kinds};

/// Page `page`'s bytes: each byte its place in the page, plus the page.
pub fn page_bytes(page: usize) -> Vec<u8> {
    (0..PAGE_BYTES).map(|at| (at + page) as u8).collect()
}
use render_core::Status;
use render_null::DrawLog;

/// Frames before the one asserted on: the specs' layouts are made, their pipelines are ready (the manager builds a
/// few a frame, and the pyramid's twelve come last), every buffer is made.
pub const WARM: usize = 32;

/// Where the cluster instance stands: in front of `kinds_host`'s camera.
pub const AT: [f32; 3] = [0.0, 0.0, 3.0];

/// The scene and the rows the clusters were written to.
pub struct World {
    pub scene: Scene,
    /// The cluster model's row, its records' token in the store (0: not handed), and the drawable's row.
    pub model: usize,
    pub token: u32,
    pub drawable: usize,
    /// The model's page rows, by page: the coarse level's, then the fine level's.
    pub pages: [usize; 2],
    /// Whether the geometry pass is flagged `CLUSTERS` in the frames to come.
    pub clusters: bool,
}

fn world_at(at: [f32; 3]) -> [f32; 16] {
    let mut world = [0.0; 16];
    world[0] = 1.0;
    world[5] = 1.0;
    world[10] = 1.0;
    world[15] = 1.0;
    world[12..15].copy_from_slice(&at);
    world
}

impl World {
    /// The scene's first frame ended with `kinds`, then the cluster rows written in its second, which is left
    /// begun: [`World::end`] plans and draws it.
    pub fn new(kinds: &mut BuiltIn) -> World {
        let mut world = World::bare(kinds);
        world.hand(kinds);
        world
    }

    /// The model's records and both its pages to the kinds' store, as the boundary's calls hand them, and the
    /// records' token in the model row.
    pub fn hand(&mut self, kinds: &mut BuiltIn) {
        let store = render_core::clusters::store_of(kinds);
        let block = Model::two_levels(1).block(&PAGES);
        self.token = store.records(self.model, &block).expect("the records");
        for page in 0..PAGES.len() {
            store.page(self.model, page, &page_bytes(page)).expect("the page");
        }
        self.data(self.token);
    }

    /// [`World::new`] before the model's records are in the core: the rows alone, the model row's `data` 0.
    pub fn bare(kinds: &mut BuiltIn) -> World {
        let mut scene = Scene::new();
        scene.host.capacities.cluster_models = 4;
        scene.host.capacities.cluster_pages = 8;
        assert!(kinds.reserve(&scene.host.capacities));
        scene.end(kinds);
        scene.begin();

        let shape = Model::two_levels(1);
        let all = common::all_groups();
        let log_rows = scene.host.capacities.log_rows;
        let core = &mut scene.host.core;
        let model = render_core::scene::try_alloc(&mut core.scene, ClusterModel::DESC.id);
        assert_ne!(model, 0, "no cluster model row");
        let row = common::row(model);
        let table = ClusterModel::DESC.id;
        let groups = shape.group_count();
        macro_rules! put {
            ($table:expr, $column:expr, $row:expr, $value:expr) => {
                common::write(core, $table, $column.index(), $row, $value, all, log_rows)
            };
        }
        put!(table, ClusterModel::flags, row, cluster_model_flags::LIVE);
        put!(table, ClusterModel::nodes, row, 1u32);
        put!(table, ClusterModel::groups, row, groups);
        put!(table, ClusterModel::clusters, row, 5u32);
        put!(table, ClusterModel::pages, row, 2u32);
        put!(table, ClusterModel::surfaces, row, 1u16);
        // the coarse level's page (pinned) and the fine level's
        let table = ClusterPage::DESC.id;
        let mut pages = [0usize; 2];
        for (index, (first_group, group_count, level, pinned)) in
            [(2u32, 1u16, 1u8, true), (0, 2, 0, false)].into_iter().enumerate()
        {
            let page = render_core::scene::try_alloc(&mut core.scene, table);
            assert_ne!(page, 0, "no cluster page row");
            let page = common::row(page);
            pages[index] = page;
            let mut flags = cluster_page_flags::LIVE | cluster_page_flags::RESIDENT;
            if pinned {
                flags |= cluster_page_flags::PINNED;
            }
            put!(table, ClusterPage::flags, page, flags);
            put!(table, ClusterPage::model, page, model);
            put!(table, ClusterPage::index, page, index as u32);
            put!(table, ClusterPage::first_group, page, first_group);
            put!(table, ClusterPage::group_count, page, group_count);
            put!(table, ClusterPage::level, page, level);
            put!(table, ClusterPage::bytes, page, 4096u32);
        }
        // a mesh of the scene's names the model: its level 0 batch is the instance's
        let (_, mesh, _) = scene.made.first;
        let mesh_row = common::row(mesh);
        put!(Mesh::DESC.id, Mesh::cluster_model, mesh_row, model);
        let batch = scene.host.batch(mesh, scene.made.material_handle);
        let drawable = scene.host.drawable(batch, world_at(AT));
        let mut world = World {
            scene,
            model: row,
            token: 0,
            drawable: common::row(drawable),
            pages,
            clusters: true,
        };
        world.flags(drawable_flags::VISIBLE | drawable_flags::CLUSTERED | drawable_flags::OCCLUDABLE);
        world.flag_pass();
        world
    }

    /// The drawable's flags: live, and `flags`.
    pub fn flags(&mut self, flags: u16) {
        let log_rows = self.scene.host.capacities.log_rows;
        common::write(
            &mut self.scene.host.core,
            Drawable::DESC.id,
            Drawable::flags.index(),
            self.drawable,
            drawable_flags::LIVE | flags,
            common::group("FLAGS"),
            log_rows,
        );
    }

    /// The model's `data`: whether its records are in the core.
    pub fn data(&mut self, data: u32) {
        let log_rows = self.scene.host.capacities.log_rows;
        common::write(
            &mut self.scene.host.core,
            ClusterModel::DESC.id,
            ClusterModel::data.index(),
            self.model,
            data,
            common::all_groups(),
            log_rows,
        );
    }

    /// Page `page`'s `wanted` and `drawn`: the core's columns of its row.
    pub fn page_frames(&mut self, page: usize) -> [u32; 2] {
        let core = &mut self.scene.host.core;
        let (table, row) = (ClusterPage::DESC.id, self.pages[page]);
        [
            common::read(core, table, ClusterPage::wanted.index(), row),
            common::read(core, table, ClusterPage::drawn.index(), row),
        ]
    }

    fn flag_pass(&mut self) {
        let flags = if self.clusters { pass_flags::CLUSTERS } else { 0 };
        let column = PassRow::flags.index();
        // SAFETY: `cell` checked the row; the column's rows are `u16`.
        unsafe {
            common::cell::<u16>(&mut self.scene.host.core, PassRow::DESC.id, column, 0).write(flags)
        };
        // the view's size in pixels, which `kinds_host` leaves unset and an error in pixels is measured by
        let (width, height) = (View::width.index(), View::height.index());
        // SAFETY: as above.
        unsafe {
            common::cell::<u16>(&mut self.scene.host.core, View::DESC.id, width, 0).write(640);
            common::cell::<u16>(&mut self.scene.host.core, View::DESC.id, height, 0).write(360);
        }
    }

    /// Plans and draws the frame begun.
    pub fn end<K: Kinds>(&mut self, kinds: &mut K) -> Status {
        self.scene.host.plan();
        self.scene.execute(kinds)
    }

    /// Begins a frame: [`World::end`] plans and draws it.
    pub fn begin(&mut self) {
        self.scene.begin();
        self.flag_pass();
    }

    /// One frame.
    pub fn frame<K: Kinds>(&mut self, kinds: &mut K) {
        self.begin();
        let status = self.end(kinds);
        assert_eq!(status, Status::Ok, "{:?}", self.scene.host.core.graph.error());
    }

    /// The frame begun in [`World::new`] and [`WARM`] more.
    pub fn warm<K: Kinds>(&mut self, kinds: &mut K) {
        let status = self.end(kinds);
        assert_eq!(status, Status::Ok, "{:?}", self.scene.host.core.graph.error());
        for _ in 0..WARM {
            self.frame(kinds);
        }
    }

    /// One more frame, and what the device recorded in it.
    pub fn next<K: Kinds>(&mut self, kinds: &mut K) -> DrawLog {
        self.scene.device.inner.take_log();
        self.scene.device.take_writes();
        self.frame(kinds);
        self.scene.device.inner.take_log()
    }
}
