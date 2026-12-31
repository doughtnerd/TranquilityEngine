//! The clusters' frame, from the scene's rows (task D8b′): which views draw clusters, which drawables are cluster
//! instances, which bins they draw in, and each record the kernels read of them ([`super::layout`]). The
//! bookkeeping `src/engine/render/babylon/clusterDraws.ts` keeps by object, kept here by row.
//!
//! - **A cluster view** is a view whose pass row is flagged `pass_flags::CLUSTERS` (a view pass or the core
//!   frame's geometry pass): [`VIEWS_MOST`] a frame; one past that draws no cluster and is counted.
//! - **A cluster instance** is a drawable that is live, visible and `CLUSTERED`, whose level 0 batch's mesh names a
//!   live cluster model (`Mesh.cluster_model`): [`INSTANCES_MOST`] a frame, the rest counted. The batch stage has
//!   already left such a row out of a `CLUSTERS` pass's lists (`batch/lists.rs`).
//! - **A bin** is a material row and a winding: the materials of the instances' level 0 batches that the core
//!   composes and that are opaque or cutout. A surface whose material is not such has no bin, and its clusters are
//!   not drawn (the host flags a drawable `CLUSTERED` only when every surface has one, as `clusterDraws.ts` does).
//!   Every cluster view has the frame's bins ([`BINS_A_FRAME`] at most), back to back, and has them again for its
//!   late phase after every view's ([`Plan::late_first_bin`]).
//! - **A view's two phases** (task D8b″) are two blocks ([`Plan::view`]): the early one tests the pyramid the
//!   frame before drew, the late one this frame's, each where the caller says the view's pyramid is.
//! - **A lightmapped bin** (K12, task K49): a renderer with a place in its scene's bake draws from a batch that names
//!   an atlas, which a draw binds as its own two textures. So its surfaces' bins are an atlas's too: a material and a
//!   winding have a bin for each atlas their instances name, and one for the instances that name none, chained from the
//!   first ([`Plan::bin_for`]). The rectangle is the instance's (`INSTANCE_SCALE_OFFSET`), the second UV set the
//!   pages' (`STREAM_LIGHTMAP_UV`). A shadow bin is no atlas's: a caster reads none.
//! - **The shadow views and their bins** (tasks D8b4 and K49) are [`Plan::shadows`] ([`super::shadow`]): a view a
//!   cascade's or a local light's pass row flagged `CLUSTERS`, and a shadow bin for every surface that casts, in the
//!   bin map's second column.
//!   An instance casts, and is a mover or not by the cascades' rule and by the local maps', as the casters stage says
//!   of its drawable (`casters::CastersOut::cluster_caster`): its record's `INSTANCE_CASTS`, `INSTANCE_MOVING` and
//!   `INSTANCE_LOCAL_MOVING`. An HLOD proxy's record has its block's caster texel (`INSTANCE_CASTER_TEXEL`), under
//!   which it is in no cascade, as the plain proxies are not.
//!
//! - **A bin to come** (FX35, the end of the register's K57; [`Plan::ahead`], [`Shadows::ahead`]) is the bin a
//!   drawable that is live but not `CLUSTERED` yet, or not visible yet (FX36: a renderer disabled, pooled, spawned
//!   hidden; flagged or not, as a component's pipelines are made when it is registered, seen or not), would draw in
//!   once it is both: its level 0 batch's mesh
//!   names a live cluster model already (the host writes `Mesh.cluster_model` with the model's row, shown or not,
//!   and flags the drawable only once the core has settled, shown or not). The early kind gives each cluster view
//!   a record of it that draws nothing, so the passes ask for its pipelines (`clusters_early.rs`, "The kernels are
//!   asked for ahead"), and the frame that flags the drawable, or first shows a flagged one, draws its clusters at
//!   once. **Its shadow bin is asked for only in a frame that draws a shadow map** (the shadow passes key a bin by a
//!   row's view, and kept maps have none): a row hidden where nothing makes a map draw has its caster bin's pipeline
//!   asked for in the frame that shows it, which draws them. A bin is keyed by its material, its winding, whether it is
//!   lightmapped ([`Bin::lightmapped`]; not by which atlas) and what its meshes carry ([`Bin::coloured`],
//!   [`Bin::tangents`]: of every instance in it), so what is to come is every key that some of the meshes of the material and winding make of it, **the frame's own instances among
//!   them** (FX37): each mesh's own, which a bin is keyed as once the others of it went, and what they carry
//!   together. Whichever of them comes or goes, the bin's next key was asked for. There is no limit to them but the
//!   materials there are ([`Plan::ahead`] makes them as they are read). A row drawn plain for good though its mesh
//!   names a model (another renderer's of the same mesh) has none ([`never_clustered`]).
//!
//! Allocates in [`Plan::reserve`] alone. The drawable scan is a plain loop over the flags column (one test a row,
//! and for a row that is live its batch's mesh, to know a bin to come); it is not yet on the SIMD path.

use alloc::vec::Vec;

use render_abi::tables::{
    batch_flags, cluster_model_flags, drawable_flags, material_surface, mesh_streams, mesh_vertex_layout, pass_flags, pass_kind,
    surface_flags,
};
use render_abi::{Batch, Capacities, ClusterModel, Drawable, Material, Mesh, Pass, StaticBlock, View};

use super::layout::*;
use super::shadow::{self, Shadows};
use crate::scene::handles::index_of;
use crate::FrameContext;

/// The cluster views a frame has at most (the layout's: the per-view records' places follow from it).
pub use super::layout::VIEWS_MOST;
/// The cluster instances a frame has at most.
pub const INSTANCES_MOST: u32 = 65_536;
/// The bins a frame has at most: every cluster view has them all, once for each phase, and the draw list's header
/// has a word for each of those. A surface whose material would make one more has no bin, and is counted
/// ([`Plan::surfaces_without_bin`]) and said (`drops::TEXT_SURFACES`).
pub const BINS_A_FRAME: u32 = CAMERA_BINS_MOST / (2 * VIEWS_MOST as u32);
/// A view's queues' rooms, in items: the clusters the walk pushes, the clusters to draw, and what the early phase
/// keeps for the late one.
pub const ROOM_CLUSTERS: u32 = 262_144;
pub const ROOM_VISIBLE: u32 = 131_072;
pub const ROOM_LATE_INSTANCES: u32 = 4_096;
pub const ROOM_LATE_NODES: u32 = 16_384;
pub const ROOM_LATE_CLUSTERS: u32 = 65_536;
/// A view's items, over its queues.
pub const ITEMS_A_VIEW: u32 =
    ROOM_CLUSTERS + ROOM_VISIBLE + ROOM_LATE_INSTANCES + ROOM_LATE_NODES + ROOM_LATE_CLUSTERS;
/// An error under this many pixels is not seen (ADR 0781 section 4.4's threshold; from memory, not re-read), until
/// the host says another ([`Plan::set_pixel_error`]): the quality tier's `clusterPixelError` over its `lodBias`, as
/// the TypeScript renderer's views have it (`babylon/clusterDraws.ts`: `pixelError`).
pub const PIXEL_ERROR: f32 = 1.0;
/// The bounds a threshold the host sets is kept in: wider than the tiers reach (`clusterPixelError` 0.25 to 8 over
/// a `lodBias` of 0.1 to 5: 0.05 to 80 pixels; the far end stops at 64, past which a cut is a few triangles a
/// model whatever the number).
pub const PIXEL_ERROR_LEAST: f32 = 1.0 / 64.0;
pub const PIXEL_ERROR_MOST: f32 = 64.0;

/// A bin: the material row its clusters draw with (0: the default material), whether its instances mirror, and
/// the material's `geometry_flags` (0 for the default material), which its draws carry as a mesh's do
/// (`layout::LIST_FLAGS`). `coloured`: the material multiplies by vertex colours and one of the bin's instances is of
/// a mesh that has them (an instance of one that has none pulls white: what its own draw would show). `tangents`: one
/// of the bin's instances is of a mesh that has tangents, as a mesh's range says of its own (the review's K18: its
/// pages store them, and the pull hands them over; an instance of a mesh that has none pulls a zero tangent, and is
/// shaded in the derivatives' frame as its own draw would be). `lightmapped`: its instances are of batches with a
/// place in a bake and of meshes with a second UV set, which a mesh's range is lightmapped by; `lightmap` their atlas's
/// row, and `batch` one of the batches, which the atlas's textures are found by.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Bin {
    pub material: u32,
    pub mirrored: bool,
    pub coloured: bool,
    pub tangents: bool,
    pub lightmapped: bool,
    pub lightmap: u32,
    pub batch: u32,
    pub flags: u32,
}

/// What an instance's surfaces are told apart by beside their materials: its winding, whether its mesh has colours and
/// tangents, its batch, and whether that is lightmapped.
#[derive(Clone, Copy, Debug)]
struct Look {
    mirrored: bool,
    coloured: bool,
    tangents: bool,
    lightmapped: bool,
    batch: u32,
}

/// The bit of `ahead_of` for a key: what of a bin's meshes and batches is in its variant.
fn carried(coloured: bool, tangents: bool, lightmapped: bool) -> u32 {
    1 << (u32::from(coloured) | u32::from(tangents) << 1 | u32::from(lightmapped) << 2)
}

/// A view's pyramid, as a phase of its cull tests it (`passes/kinds/pyramid.rs`' contract): the size of the depth
/// it was built from, and the view's first texel in the buffer.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Tested {
    pub size: [u32; 2],
    pub first: u32,
}

/// Which of a view's two blocks [`Plan::view`] writes. The early phase tests the pyramid the frame before drew
/// (through the view-projection that frame drew with, and where each instance was) and counts in the view's early
/// bins; the late phase tests this frame's and counts in its late bins. `pyramid`: where the view's is, `None`
/// for a phase that tests none (everything the other tests keep is drawn).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Phase {
    pub late: bool,
    pub pyramid: Option<Tested>,
}

/// A cluster view: its view row, its pass row, and its first bin of the frame.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ViewSlot {
    pub view: u32,
    pub pass: u32,
    pub first_bin: u32,
}

/// The frame's clusters: see the module's notes.
#[derive(Debug, Default)]
pub struct Plan {
    /// The frame it was built for, plus 1; 0: none.
    built: u32,
    pub views: [ViewSlot; VIEWS_MOST],
    pub view_count: usize,
    /// Cluster views past [`VIEWS_MOST`]: they draw no cluster.
    pub views_left_out: u32,
    /// Surfaces of the frame's instances whose material is one past [`BINS_A_FRAME`]: not drawn.
    pub surfaces_without_bin: u32,
    /// By instance: its drawable row.
    rows: Vec<u32>,
    /// By instance: its first entry of the bin map.
    first_bin: Vec<u32>,
    /// Instances past [`INSTANCES_MOST`]: not drawn.
    pub instances_left_out: u32,
    /// Instances flagged `CLUSTERED` whose model's records are not in the core (`ClusterModel.data` 0): not drawn.
    pub instances_without_data: u32,
    /// The frame's bins: every cluster view has them all.
    bins: Vec<Bin>,
    /// The bin map ([`BIN_MAP_WORDS`] words an entry).
    bin_map: Vec<u32>,
    /// By material row and winding: the frame it was last given a bin in (plus 1), and the first bin. And by bin: the
    /// next of its material and winding, another atlas's ([`NONE`]: the last).
    bin_of: Vec<[u32; 2]>,
    next_bin: Vec<u32>,
    /// By material row and winding: the frame a mesh with it was last seen (plus 1), drawn by its clusters or to be;
    /// and a bit ([`carried`]) for what each such mesh carries, then for each key to come
    /// ([`Self::bins_to_come`]).
    ahead_of: Vec<[u32; 2]>,
    /// The frame's entries of `ahead_of`, in the order they were found: room for every one there is.
    ahead_seen: Vec<u32>,
    /// The views' error threshold, in pixels, as the host set it ([`Plan::set_pixel_error`]); 0: none set,
    /// [`PIXEL_ERROR`].
    pixel_error: f32,
    /// The frame's shadow views and shadow bins, and their rooms (task D8b4).
    pub shadows: Shadows,
}

/// The columns [`Plan::build`] reads.
struct Columns<'a> {
    flags: &'a [u16],
    world: &'a [[f32; 16]],
    level_batch: &'a [[u32; 8]],
    lod_group: &'a [u32],
    block: &'a [u32],
    batch_flags: &'a [u16],
    batch_mesh: &'a [u32],
    batch_material: &'a [u32],
    batch_material_count: &'a [u16],
    batch_lightmap: &'a [u32],
    mesh_model: &'a [u32],
    mesh_layout: &'a [u16],
    mesh_streams: &'a [u16],
    model_flags: &'a [u16],
    model_data: &'a [u32],
    model_surfaces: &'a [u16],
    material_surface: &'a [u8],
    material_surface_flags: &'a [u16],
    material_geometry_flags: &'a [u8],
    /// What a surface's shadow bin is found by.
    casting: shadow::Materials<'a>,
    /// Who casts through its clusters: the casters stage's word.
    casters: &'a crate::casters::CastersOut,
}

impl Plan {
    /// Makes room for a frame at `capacities`. False when there is no memory.
    pub fn reserve(&mut self, capacities: &Capacities) -> bool {
        fn grow<T: Clone + Default>(list: &mut Vec<T>, room: usize, fill: bool) -> bool {
            if list.try_reserve_exact(room.saturating_sub(list.len())).is_err() {
                return false;
            }
            if fill {
                list.resize(room, T::default());
            }
            true
        }
        let instances = (capacities.drawables.min(INSTANCES_MOST)) as usize;
        let materials = capacities.materials as usize + 1;
        grow(&mut self.rows, instances, false)
            && grow(&mut self.first_bin, instances, false)
            && grow(&mut self.bins, BINS_A_FRAME as usize, false)
            && grow(&mut self.next_bin, BINS_A_FRAME as usize, false)
            // eight surfaces an instance on average; an instance whose entries do not fit is left out and counted
            && grow(&mut self.bin_map, instances * 8 * BIN_MAP_WORDS, false)
            && grow(&mut self.bin_of, materials * 2, true)
            && grow(&mut self.ahead_of, materials * 2, true)
            && grow(&mut self.ahead_seen, materials * 2, false)
            && self.shadows.reserve(capacities)
    }

    /// The views' error threshold, in pixels: a cluster whose error projects under it is drawn, not refined.
    pub fn pixel_error(&self) -> f32 {
        if self.pixel_error > 0.0 {
            self.pixel_error
        } else {
            PIXEL_ERROR
        }
    }

    /// Sets the views' error threshold from the next block written ([`Plan::view`], each frame): `pixels`, kept
    /// between [`PIXEL_ERROR_LEAST`] and [`PIXEL_ERROR_MOST`]. What is no threshold (zero, negative, not finite)
    /// changes nothing. Returns the threshold in effect.
    pub fn set_pixel_error(&mut self, pixels: f32) -> f32 {
        if pixels.is_finite() && pixels > 0.0 {
            self.pixel_error = pixels.clamp(PIXEL_ERROR_LEAST, PIXEL_ERROR_MOST);
        }
        self.pixel_error()
    }

    /// The cluster instances of the frame.
    pub fn instances(&self) -> u32 {
        self.rows.len() as u32
    }

    /// The frame's bins: every cluster view's.
    pub fn bins(&self) -> &[Bin] {
        &self.bins
    }

    /// The bins to come (the module's notes): what the frame's meshes, drawn by their clusters or to be, may come to
    /// draw in and no bin of the frame is keyed as. `flags` is 0: nothing is drawn of them.
    pub fn ahead(&self) -> impl Iterator<Item = Bin> + '_ {
        self.ahead_seen.iter().flat_map(move |&key| {
            let keyed = self.ahead_of[key as usize][1];
            (0..8u32)
                .filter(move |carried| keyed & 1 << carried != 0)
                .map(move |carried| Bin {
                    material: key / 2,
                    mirrored: key & 1 != 0,
                    coloured: carried & 1 != 0,
                    tangents: carried & 2 != 0,
                    lightmapped: carried & 4 != 0,
                    ..Bin::default()
                })
        })
    }

    /// The bin map's words.
    pub fn bin_map(&self) -> &[u32] {
        &self.bin_map
    }

    /// The cluster views.
    pub fn views(&self) -> &[ViewSlot] {
        &self.views[..self.view_count]
    }

    /// The slot of view row `view`, where it draws clusters.
    pub fn slot_of(&self, view: u32) -> Option<usize> {
        self.views().iter().position(|slot| slot.view == view)
    }

    /// Whether the frame draws clusters: a cluster view and an instance.
    pub fn draws(&self) -> bool {
        self.view_count != 0 && !self.rows.is_empty()
    }

    /// Whether any pass row of the frame is a cluster view's: what [`Self::build`] finds views from, without
    /// building.
    pub fn wanted(frame: &FrameContext) -> bool {
        let scene = &frame.scene;
        if scene.rows(Pass::DESC.id) == 0 || scene.rows(ClusterModel::DESC.id) == 0 {
            return false;
        }
        let passes = scene.passes();
        let rows = usize::from(frame.settings.pass_count).min(passes.capacity() as usize);
        // SAFETY: read between the plan that published the tables and the frame's last pass; nothing writes them.
        let (kinds, flags) = unsafe { (passes.column(Pass::kind), passes.column(Pass::flags)) };
        (0..rows).any(|p| is_cluster_pass(kinds[p], flags[p]))
    }

    /// Builds the frame's views, instances and bins from `frame`'s rows, once a frame (a second call in the frame
    /// does nothing). Allocates nothing.
    pub fn build(&mut self, frame: &FrameContext) {
        let serial = frame.settings.frame.wrapping_add(1).max(1);
        if self.built == serial {
            return;
        }
        self.built = serial;
        self.view_count = 0;
        self.views_left_out = 0;
        self.surfaces_without_bin = 0;
        self.instances_left_out = 0;
        self.instances_without_data = 0;
        self.rows.clear();
        self.first_bin.clear();
        self.bins.clear();
        self.next_bin.clear();
        self.bin_map.clear();
        self.ahead_seen.clear();
        self.shadows.begin();
        let scene = &frame.scene;
        if scene.rows(Pass::DESC.id) == 0
            || scene.rows(View::DESC.id) == 0
            || scene.rows(ClusterModel::DESC.id) == 0
        {
            return;
        }
        let (passes, drawables, batches, meshes, models, materials) = (
            scene.passes(),
            scene.drawables(),
            scene.batches(),
            scene.meshes(),
            scene.cluster_models(),
            scene.materials(),
        );
        let pass_rows = usize::from(frame.settings.pass_count).min(passes.capacity() as usize);
        let view_rows = u32::from(frame.settings.view_count);
        let drawable_rows = (scene.rows(Drawable::DESC.id) as usize).min(drawables.capacity() as usize);
        // SAFETY: as `wanted`'s.
        let (pass_kind, pass_flags, pass_view, c) = unsafe {
            (
                &passes.column(Pass::kind)[..pass_rows],
                &passes.column(Pass::flags)[..pass_rows],
                &passes.column(Pass::view)[..pass_rows],
                Columns {
                    flags: &drawables.column(Drawable::flags)[..drawable_rows],
                    world: drawables.column(Drawable::world),
                    level_batch: drawables.column(Drawable::level_batch),
                    lod_group: drawables.column(Drawable::lod_group),
                    block: drawables.column(Drawable::block),
                    batch_flags: batches.column(Batch::flags),
                    batch_mesh: batches.column(Batch::mesh),
                    batch_material: batches.column(Batch::material),
                    batch_material_count: batches.column(Batch::material_count),
                    batch_lightmap: batches.column(Batch::lightmap),
                    mesh_model: meshes.column(Mesh::cluster_model),
                    mesh_layout: meshes.column(Mesh::vertex_layout),
                    mesh_streams: meshes.column(Mesh::streams),
                    model_flags: models.column(ClusterModel::flags),
                    model_data: models.column(ClusterModel::data),
                    model_surfaces: models.column(ClusterModel::surfaces),
                    material_surface: materials.column(Material::surface),
                    material_surface_flags: materials.column(Material::surface_flags),
                    material_geometry_flags: materials.column(Material::geometry_flags),
                    casting: shadow::Materials {
                        flags: materials.column(Material::flags),
                        surface: materials.column(Material::surface),
                        texture: materials.column(Material::base_color_texture),
                        shader: materials.column(Material::shader),
                        features: materials.column(Material::features),
                    },
                    casters: &frame.casters,
                },
            )
        };
        self.instances_of(&c, serial);

        // the views: a view once, whichever of its passes is flagged (the views `cluster_views` gives, in its
        // order: the bins a frame has at most fit the header for every view there can be, so none is left out
        // for its bins)
        let bins = self.bins.len() as u32;
        for p in 0..pass_rows {
            let view = u32::from(pass_view[p]);
            if !is_cluster_pass(pass_kind[p], pass_flags[p]) || view >= view_rows {
                continue;
            }
            if self.slot_of(view).is_some() {
                continue;
            }
            if self.view_count == VIEWS_MOST {
                self.views_left_out += 1;
                continue;
            }
            self.views[self.view_count] = ViewSlot {
                view,
                pass: p as u32,
                first_bin: self.view_count as u32 * bins,
            };
            self.view_count += 1;
        }
        // the shadow views, after the cameras' in every buffer the views share
        self.shadows.find(frame, self.view_count, self.bins_total());
    }

    /// The bins of the frame, over every cluster view and both phases.
    pub fn bins_total(&self) -> u32 {
        2 * self.view_count as u32 * self.bins.len() as u32
    }

    /// Cluster view `slot`'s first bin of its late phase: the late bins follow every view's early ones.
    pub fn late_first_bin(&self, slot: usize) -> u32 {
        (self.view_count + slot) as u32 * self.bins.len() as u32
    }

    /// The instances and the bins, and the bins to come.
    fn instances_of(&mut self, c: &Columns<'_>, serial: u32) {
        for (row, &flags) in c.flags.iter().enumerate().skip(1) {
            if flags & drawable_flags::LIVE == 0 {
                continue;
            }
            let batch = index_of(c.level_batch[row][0]) as usize;
            let Some(&mesh) = c.batch_mesh.get(batch) else {
                continue;
            };
            let mesh = index_of(mesh) as usize;
            let model = c.mesh_model.get(mesh).copied().unwrap_or(0) as usize;
            if batch == 0
                || model == 0
                || c.model_flags.get(model).is_none_or(|&f| f & cluster_model_flags::LIVE == 0)
            {
                continue;
            }
            // drawn as a mesh until the host flags it, or not shown yet (flagged or not): its bins are known already
            if flags & drawable_flags::CLUSTERED == 0 || flags & drawable_flags::VISIBLE == 0 {
                self.to_come(c, row, flags, batch, mesh, model, serial);
                continue;
            }
            // the model's records are not in the core yet: nothing to walk (the host keeps such a drawable out of
            // `CLUSTERED`, so it draws as a mesh; one that is flagged all the same is counted)
            if c.model_data[model] == 0 {
                self.instances_without_data += 1;
                continue;
            }
            let surfaces = usize::from(c.model_surfaces[model]);
            let entries = surfaces * BIN_MAP_WORDS;
            if self.rows.len() == self.rows.capacity()
                || self.bin_map.capacity() - self.bin_map.len() < entries
            {
                self.instances_left_out += 1;
                continue;
            }
            let look = look_of(c, row, batch, mesh);
            let base = index_of(c.batch_material[batch]);
            let count = usize::from(c.batch_material_count[batch]).max(1);
            // an instance that casts nothing through its clusters has no shadow bin: a frame none casts in has no
            // shadow view
            let caster = c.casters.cluster_caster(row as u32).is_some();
            self.rows.push(row as u32);
            self.first_bin.push((self.bin_map.len() / BIN_MAP_WORDS) as u32);
            for surface in 0..surfaces {
                let material = material_of(c, base, count, surface);
                let bin = self.bin_for(c, material, &look, serial);
                if let Some(bin) = self.bins.get_mut(bin as usize) {
                    bin.tangents |= look.tangents;
                    bin.coloured |= look.coloured && reads_colours(c, material);
                    self.carries(c, material, &look, serial);
                }
                // the surface's bin in a shadow view: one for what casts as a mesh of the material would
                let casts = if caster {
                    self.shadows.bin_for(&c.casting, material, look.mirrored, serial)
                } else {
                    NONE
                };
                self.bin_map.extend_from_slice(&[bin, casts]);
            }
        }
        self.bins_to_come(serial);
    }

    /// Drawable `row` is drawn as a mesh, or not shown yet, and will be drawn by its clusters (its mesh names
    /// `model`): the bins its surfaces will draw in are noted, as [`Self::instances_of`] finds an instance's. Nothing
    /// for a row that is [`never_clustered`].
    #[allow(clippy::too_many_arguments)]
    fn to_come(
        &mut self,
        c: &Columns<'_>,
        row: usize,
        flags: u16,
        batch: usize,
        mesh: usize,
        model: usize,
        serial: u32,
    ) {
        if never_clustered(c, row, batch) {
            return;
        }
        let look = look_of(c, row, batch, mesh);
        let base = index_of(c.batch_material[batch]);
        let count = usize::from(c.batch_material_count[batch]).max(1);
        // what the casters stage will say of it once it is flagged (`casters::CastersOut::cluster_caster`)
        let casts = flags & drawable_flags::CAST_SHADOW != 0
            && c.batch_flags.get(batch).is_some_and(|&bits| bits & batch_flags::HOST_CASTS == 0);
        for surface in 0..usize::from(c.model_surfaces[model]) {
            let material = material_of(c, base, count, surface);
            if casts {
                self.shadows.ahead_for(&c.casting, material, look.mirrored, serial);
            }
            if composed(c, material) {
                self.carries(c, material, &look, serial);
            }
        }
    }

    /// Notes what an instance that looks like `look` with a surface of `material` carries that its bin is keyed by,
    /// drawn by its clusters or to be ([`Self::bins_to_come`]).
    fn carries(&mut self, c: &Columns<'_>, material: u32, look: &Look, serial: u32) {
        let key = material as usize * 2 + usize::from(look.mirrored);
        let Some(known) = self.ahead_of.get_mut(key) else {
            return;
        };
        if known[0] != serial {
            // (never past its capacity, a place for each entry of `ahead_of`)
            *known = [serial, 0];
            self.ahead_seen.push(key as u32);
        }
        known[1] |= carried(look.coloured && reads_colours(c, material), look.tangents, look.lightmapped);
    }

    /// The bins to come, from what [`Self::carries`] noted: for each material and winding, what any of its meshes
    /// carry together, those of lightmapped batches and the others apart; but the bins the frame draws, which are
    /// asked for.
    fn bins_to_come(&mut self, serial: u32) {
        for &key in &self.ahead_seen {
            let keyed = &mut self.ahead_of[key as usize][1];
            for lightmapped in [false, true] {
                // (of the four sets there are, one mesh with colours alone and one with tangents alone make another
                // together than one of them is)
                let apart = carried(true, false, lightmapped) | carried(false, true, lightmapped);
                if *keyed & apart == apart {
                    *keyed |= carried(true, true, lightmapped);
                }
            }
            let mut drawn = match self.bin_of.get(key as usize) {
                Some(known) if known[0] == serial => known[1],
                _ => NONE,
            };
            while let Some(bin) = self.bins.get(drawn as usize) {
                *keyed &= !carried(bin.coloured, bin.tangents, bin.lightmapped);
                drawn = self.next_bin[drawn as usize];
            }
        }
    }

    /// The camera's bin of a material, a winding and an atlas: [`NONE`] for a material the core does not draw in the
    /// geometry pass, and past [`BINS_A_FRAME`].
    fn bin_for(&mut self, c: &Columns<'_>, material: u32, look: &Look, serial: u32) -> u32 {
        let at = material as usize;
        if !composed(c, material) {
            return NONE;
        }
        let Some(known) = self.bin_of.get_mut(at * 2 + usize::from(look.mirrored)) else {
            return NONE;
        };
        let lightmap = if look.lightmapped {
            c.batch_lightmap.get(look.batch as usize).copied().unwrap_or(0)
        } else {
            0
        };
        // the bins there are of the material and the winding, one an atlas
        let mut last = NONE;
        let mut bin = if known[0] == serial { known[1] } else { NONE };
        while let Some(held) = self.bins.get(bin as usize) {
            if held.lightmapped == look.lightmapped && held.lightmap == lightmap {
                return bin;
            }
            last = bin;
            bin = self.next_bin[bin as usize];
        }
        if self.bins.len() >= BINS_A_FRAME as usize || self.bins.len() == self.bins.capacity() {
            self.surfaces_without_bin += 1;
            return NONE;
        }
        let bin = self.bins.len() as u32;
        match self.next_bin.get_mut(last as usize) {
            Some(next) => *next = bin,
            None => *known = [serial, bin],
        }
        self.next_bin.push(NONE);
        // what a mesh's draw of the material carries in its instance's tags (`passes/kinds/mesh.rs`)
        let flags = if material == 0 {
            0
        } else {
            u32::from(c.material_geometry_flags[at])
        };
        self.bins.push(Bin {
            material,
            mirrored: look.mirrored,
            lightmapped: look.lightmapped,
            lightmap,
            batch: look.batch,
            flags,
            ..Bin::default()
        });
        bin
    }

    /// Instance `i`'s record; returns its model's row and its batch's, whose lightmap's `geometry::lit` bits are the
    /// caller's to add (`passes/kinds/tables.rs`' `packing`, which has them for a mesh's records too).
    pub fn instance(&self, frame: &FrameContext, i: usize, out: &mut [u32; INSTANCE_WORDS]) -> (usize, usize) {
        let row = self.rows[i] as usize;
        let scene = &frame.scene;
        let (drawables, batches, meshes) = (scene.drawables(), scene.batches(), scene.meshes());
        // SAFETY: as `wanted`'s; `row` is a row `build` read this frame.
        let (world, previous, bounds, flags, layers, block, batch) = unsafe {
            (
                &drawables.column(Drawable::world)[row],
                &drawables.column(Drawable::prev_world)[row],
                &drawables.column(Drawable::world_bounds)[row],
                drawables.column(Drawable::flags)[row],
                drawables.column(Drawable::layer_mask)[row],
                drawables.column(Drawable::block)[row],
                index_of(drawables.column(Drawable::level_batch)[row][0]) as usize,
            )
        };
        // SAFETY: as above; `build` found the batch and its mesh inside their tables.
        let (model, lightmapped) = unsafe {
            let mesh = index_of(batches.column(Batch::mesh)[batch]) as usize;
            let lightmapped = batches.column(Batch::flags)[batch] & batch_flags::LIGHTMAP != 0;
            (meshes.column(Mesh::cluster_model)[mesh], lightmapped)
        };
        *out = [0; INSTANCE_WORDS];
        for k in 0..16 {
            out[INSTANCE_WORLD + k] = world[k].to_bits();
            out[INSTANCE_PREVIOUS + k] = previous[k].to_bits();
        }
        // The lightmap rectangle, vec4 0 of the row's parameters, as the batch stage writes a mesh's instance's
        // (`batch/streams.rs`); 0, none, for a batch with no lightmap. The vertex stage places the second UV set in it
        // and hands it to the slots (`clusters_scene.wgsl`: `VertexCtx.inst_st`).
        if lightmapped {
            // SAFETY: as above.
            let params = unsafe { &drawables.column(Drawable::params)[row] };
            for k in 0..4 {
                out[INSTANCE_SCALE_OFFSET + k] = params[k].to_bits();
            }
        }
        for k in 0..3 {
            out[INSTANCE_BOX_MIN + k] = bounds[k].to_bits();
            out[INSTANCE_BOX_MAX + k] = bounds[4 + k].to_bits();
        }
        // a model's errors are in its own units: the largest of the matrix's three scales carries them to the world
        let scale = (0..3)
            .map(|axis| {
                let a = &world[axis * 4..axis * 4 + 3];
                libm::sqrtf(a[0] * a[0] + a[1] * a[1] + a[2] * a[2])
            })
            .fold(0.0f32, f32::max);
        out[INSTANCE_ERROR_SCALE] = scale.to_bits();
        // an HLOD proxy's: the least texel of a cascade it casts into, as its plain mesh's rule reads it
        // (`casters/cascades.rs`, `casts_at`); a table of no rows has no proxy
        if block != 0 && scene.rows(StaticBlock::DESC.id) != 0 {
            let blocks = scene.static_blocks();
            // SAFETY: as above.
            let texels = unsafe { blocks.column(StaticBlock::caster_texel) };
            let least = texels.get(block as usize).copied().unwrap_or(0.0);
            out[INSTANCE_CASTER_TEXEL] = if least > 0.0 { least.to_bits() } else { 0 };
        }
        out[INSTANCE_FIRST_BIN] = self.first_bin[i];
        let mut bits = 0;
        // who casts through its clusters, and as a mover or not, is the casters stage's to say: it found the
        // drawable among the casters pass's instances with a material that casts, and knows how it moved
        if let Some(moves) = frame.casters.cluster_caster(row as u32) {
            bits |= INSTANCE_CASTS;
            if moves.cascades {
                bits |= INSTANCE_MOVING;
            }
            if moves.local {
                bits |= INSTANCE_LOCAL_MOVING;
            }
        }
        if flags & drawable_flags::OCCLUDABLE != 0 {
            bits |= INSTANCE_OCCLUDABLE;
        }
        if mirrors(world) {
            bits |= INSTANCE_MIRRORED;
        }
        out[INSTANCE_FLAGS] = bits | crate::lights::lit_of(flags) << INSTANCE_LIT_SHIFT;
        out[INSTANCE_LAYERS] = layers;
        // where its model's hierarchy starts: the store's to say (the frame's upload writes it over this, and hides
        // an instance whose model the store has not)
        out[INSTANCE_ROOT] = NONE;
        (model as usize, batch)
    }

    /// Model row `row`'s `data`: the token of the model's records in the core (`crate::clusters::store`), 0 for a
    /// row whose records are not in and for a row the frame has not.
    pub fn token(frame: &FrameContext, row: usize) -> u32 {
        if frame.scene.rows(ClusterModel::DESC.id) == 0 {
            return 0;
        }
        let models = frame.scene.cluster_models();
        // SAFETY: as `wanted`'s.
        let data = unsafe { models.column(ClusterModel::data) };
        data.get(row).copied().unwrap_or(0)
    }

    /// Cluster view `slot`'s block (`VIEW_*`) for one of its two phases.
    pub fn view(&self, frame: &FrameContext, slot: usize, phase: Phase, out: &mut [u32; VIEW_WORDS]) {
        *out = [0; VIEW_WORDS];
        let at = self.views[slot];
        let (v, p) = (at.view as usize, at.pass as usize);
        let scene = &frame.scene;
        let (views, passes) = (scene.views(), scene.passes());
        // SAFETY: as `wanted`'s; the rows are rows `build` read this frame.
        let (planes, clip, previous, matrix, projection, height, scale, near, far, lo, hi) = unsafe {
            (
                &views.column(View::planes)[v],
                &views.column(View::view_projection)[v],
                &views.column(View::prev_view_projection)[v],
                &views.column(View::view_matrix)[v],
                &views.column(View::projection)[v],
                views.column(View::height)[v],
                views.column(View::dr_scale)[v],
                views.column(View::near)[v],
                views.column(View::far)[v],
                passes.column(Pass::layer_mask_lo)[p],
                passes.column(Pass::layer_mask_hi)[p],
            )
        };
        for k in 0..24 {
            out[VIEW_PLANES + k] = planes[k].to_bits();
        }
        for k in 0..16 {
            out[VIEW_CLIP + k] = clip[k].to_bits();
            out[VIEW_PYRAMID_CLIP + k] = previous[k].to_bits();
        }
        // the eye: the view matrix's translation back through its rotation
        for axis in 0..3 {
            let eye = -(matrix[axis * 4] * matrix[12]
                + matrix[axis * 4 + 1] * matrix[13]
                + matrix[axis * 4 + 2] * matrix[14]);
            out[VIEW_EYE + axis] = eye.to_bits();
        }
        // pixels a world unit one unit away (perspective) or anywhere (orthographic), at the resolution the view
        // draws at
        let drawn = f32::from(height) * if scale > 0.0 { scale } else { 1.0 };
        out[VIEW_PIXEL_SCALE] = (drawn * projection[5].abs() * 0.5).to_bits();
        out[VIEW_PIXEL_ERROR] = self.pixel_error().to_bits();
        out[VIEW_NEAR] = near.to_bits();
        out[VIEW_PLANE_COUNT] = 6;
        let orthographic = projection[15] == 1.0;
        out[VIEW_FLAGS] = if orthographic { VIEW_ORTHOGRAPHIC } else { 0 };
        if let Some(Tested { size, first }) = phase.pyramid.filter(|tested| tested.size != [0, 0]) {
            out[VIEW_FLAGS] |= VIEW_OCCLUSION;
            out[VIEW_PYRAMID_WIDTH] = size[0];
            out[VIEW_PYRAMID_HEIGHT] = size[1];
            out[VIEW_PYRAMID_FIRST] = first;
            let last = pyramid_levels(size[0], size[1]) - 1;
            out[VIEW_PYRAMID_TOP] = first + pyramid_start(size[0], size[1], last);
        }
        out[VIEW_BIN_SET] = BIN_SET_CAMERA;
        out[VIEW_LAYERS] = u32::from(lo) | (u32::from(hi) << 16);
        out[VIEW_VISIBLE_FIRST] = slot as u32 * ROOM_VISIBLE;
        out[VIEW_VISIBLE_CAPACITY] = ROOM_VISIBLE;
        out[VIEW_FIRST_BIN] = if phase.late { self.late_first_bin(slot) } else { at.first_bin };
        out[VIEW_FIRST_QUEUE] = slot as u32 * QUEUES_A_VIEW;
        out[VIEW_INDEX] = slot as u32;
        out[VIEW_INSTANCES] = self.instances();
        out[VIEW_BINS] = self.bins.len() as u32;
        out[VIEW_PHASE] = if phase.late { PHASE_LATE } else { PHASE_EARLY };
        let far_inverse = if far.is_finite() && far > 0.0 { 1.0 / far } else { 0.0 };
        let (a, b) = if orthographic {
            (far - near, near)
        } else {
            (far_inverse - 1.0 / near, 1.0 / near)
        };
        out[VIEW_UNPROJECT_A] = a.to_bits();
        out[VIEW_UNPROJECT_B] = b.to_bits();
    }

    /// Cluster view `slot`'s queues, empty: each queue's first item and its room.
    pub fn queues(slot: usize, out: &mut [u32; QUEUE_WORDS * QUEUES_A_VIEW as usize]) {
        *out = [0; QUEUE_WORDS * QUEUES_A_VIEW as usize];
        let rooms = [
            ROOM_CLUSTERS,
            ROOM_VISIBLE,
            ROOM_LATE_INSTANCES,
            ROOM_LATE_NODES,
            ROOM_LATE_CLUSTERS,
        ];
        let mut first = slot as u32 * ITEMS_A_VIEW;
        for (q, room) in rooms.into_iter().enumerate() {
            out[q * QUEUE_WORDS + QUEUE_FIRST] = first;
            out[q * QUEUE_WORDS + QUEUE_CAPACITY] = room;
            first += room;
        }
    }
}

/// The view rows of the frame's cluster views, in the order [`Plan::build`] gives them slots (a view once, in pass
/// order; [`VIEWS_MOST`] at most): what the depth pyramid is built for. Returns how many.
pub fn cluster_views(frame: &FrameContext, out: &mut [u32; VIEWS_MOST]) -> usize {
    if !Plan::wanted(frame) || frame.scene.rows(View::DESC.id) == 0 {
        return 0;
    }
    let passes = frame.scene.passes();
    let rows = usize::from(frame.settings.pass_count).min(passes.capacity() as usize);
    let view_rows = u32::from(frame.settings.view_count);
    // SAFETY: as `Plan::wanted`'s.
    let (kinds, flags, views) = unsafe {
        (
            passes.column(Pass::kind),
            passes.column(Pass::flags),
            passes.column(Pass::view),
        )
    };
    let mut count = 0;
    for p in 0..rows {
        let view = u32::from(views[p]);
        if is_cluster_pass(kinds[p], flags[p])
            && view < view_rows
            && count < VIEWS_MOST
            && !out[..count].contains(&view)
        {
            out[count] = view;
            count += 1;
        }
    }
    count
}

/// Whether drawable `row`, whose level 0 batch is `batch`, is drawn plain for good, whatever model its mesh names: the
/// host flags none of these `CLUSTERED` (`frame/worldRows.ts`, "What draws plain on purpose"), and their mesh names a
/// model for another renderer's sake. A member of an `LODGroup`, a static block's row or an HLOD proxy's, a lightmapped
/// batch's, and a renderer's that refuses decals (K76).
fn never_clustered(c: &Columns<'_>, row: usize, batch: usize) -> bool {
    c.lod_group.get(row).is_some_and(|&group| group != 0)
        || c.block.get(row).is_some_and(|&block| block != 0)
        || c.batch_flags.get(batch).is_some_and(|&bits| bits & (batch_flags::LIGHTMAP | batch_flags::REFUSES_DECALS) != 0)
}

/// What drawable `row` of `batch` and `mesh` is told apart by, as a mesh's range is (`passes/kinds/mesh.rs`).
fn look_of(c: &Columns<'_>, row: usize, batch: usize, mesh: usize) -> Look {
    let streams = c.mesh_streams[mesh];
    let lightmapped = c.batch_flags.get(batch).is_some_and(|&bits| bits & batch_flags::LIGHTMAP != 0);
    Look {
        // its matrix's to say: no host writes `drawable_flags::MIRRORED`
        mirrored: c.world.get(row).is_some_and(mirrors),
        // the colours are in the layout or in a stream
        coloured: mesh_vertex_layout::has_color(c.mesh_layout[mesh]) || streams & mesh_streams::COLOR != 0,
        tangents: streams & mesh_streams::TANGENT != 0,
        // (a mesh with no second UV set has nowhere in an atlas: `GeometryVariant::new`)
        lightmapped: lightmapped && streams & mesh_streams::UV2 != 0,
        batch: batch as u32,
    }
}

/// Whether material row `material` multiplies by its meshes' vertex colours.
fn reads_colours(c: &Columns<'_>, material: u32) -> bool {
    material != 0 && c.material_surface_flags[material as usize] & surface_flags::VERTEX_COLOR != 0
}

/// The material row of surface `surface` of a batch whose materials are `count` rows from `base`: 0 (the default
/// material) for a batch with none, and for a surface past them.
fn material_of(c: &Columns<'_>, base: u32, count: usize, surface: usize) -> u32 {
    if base != 0 && surface < count && (base as usize + surface) < c.material_surface.len() {
        base + surface as u32
    } else {
        0
    }
}

/// Whether the core draws material row `material` in the geometry pass: the default material, and one that is
/// opaque or cutout and that the core composes.
fn composed(c: &Columns<'_>, material: u32) -> bool {
    let at = material as usize;
    material == 0
        || ((c.material_surface[at] == material_surface::OPAQUE
            || c.material_surface[at] == material_surface::CUTOUT)
            && c.material_surface_flags[at] & surface_flags::CORE_COMPOSES != 0)
}

/// Whether a matrix mirrors: the determinant of its three axes is negative (as `passes/cascades.rs` asks of a
/// mesh's instances; a drawable's `MIRRORED` flag is not the host's to write, so it is not read).
fn mirrors(m: &[f32; 16]) -> bool {
    let det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9])
        + m[8] * (m[1] * m[6] - m[2] * m[5]);
    det < 0.0
}

/// Whether a pass row is a cluster view's.
fn is_cluster_pass(kind: u8, flags: u16) -> bool {
    (kind == pass_kind::VIEW || kind == pass_kind::GEOMETRY) && flags & pass_flags::CLUSTERS != 0
}
