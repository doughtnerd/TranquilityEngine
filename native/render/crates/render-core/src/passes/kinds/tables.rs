//! The table columns the kinds plan their draws from (seam S0c): for a camera view the batch stage's lists
//! ([`Tables`]), for a shadow row the casters stage's ([`CasterTables`]). Read only, as the frame's `plan` left them;
//! a kind that needs a column these do not hold reads it from `frame.scene` itself, by the same rule.

use render_abi::tables::{batch_flags, lightmap_flags};
use render_abi::{Batch, Drawable, Instance, Lightmap, Material, Mesh, PassRange, Submesh};

use render_shader::geometry::{lit, InstanceValues};

use super::ShaderWords;
use crate::lights::lit_of;
use crate::FrameContext;

/// The scene's accessors a view's columns are taken from ([`tables`]).
pub struct Rows {
    drawables: Drawable,
    ranges: PassRange,
    batches: Batch,
    meshes: Mesh,
    submeshes: Submesh,
    materials: Material,
    instances: Instance,
    lightmaps: Lightmap,
}

impl Rows {
    /// The tables as the frame's plan left them, with the batch stage's lists. `None` once the scene has reserved
    /// again, and on a skipped frame.
    pub fn of(frame: &FrameContext) -> Option<Rows> {
        let scene = &frame.scene;
        Some(Rows {
            drawables: scene.drawables(),
            ranges: scene.pass_ranges(frame.batch.ranges)?,
            batches: scene.batches(),
            meshes: scene.meshes(),
            submeshes: scene.submeshes(),
            materials: scene.materials(),
            instances: scene.instances(frame.batch.instances)?,
            lightmaps: scene.lightmaps(),
        })
    }
}

/// The material table's columns a draw's shader words are read from (layout revision 12's `shader`, `keywords` and
/// `features`, revision 11's `shading_model`), by material row.
#[derive(Clone, Copy)]
pub struct MaterialShader<'a> {
    pub shader: &'a [u32],
    pub keywords: &'a [[u32; 2]],
    pub features: &'a [[u32; 2]],
    pub shading_model: &'a [u8],
}

impl<'a> MaterialShader<'a> {
    /// No row.
    pub const NONE: MaterialShader<'static> = MaterialShader {
        shader: &[],
        keywords: &[],
        features: &[],
        shading_model: &[],
    };

    /// The columns of `materials`.
    ///
    /// # Safety
    /// As [`tables`]': nothing writes the table while the slices are alive.
    unsafe fn of(materials: &'a Material) -> Self {
        // SAFETY: the caller's.
        unsafe {
            MaterialShader {
                shader: materials.column(Material::shader),
                keywords: materials.column(Material::keywords),
                features: materials.column(Material::features),
                shading_model: materials.column(Material::shading_model),
            }
        }
    }

    /// The shader words of material row `row`: what a record of a draw of that row carries
    /// ([`super::DrawRecord::with_shader`]). Row 0 (no material row) and a row past the table: the default, the
    /// built-in `lit`.
    pub fn words(&self, row: usize) -> ShaderWords {
        if row == 0 || row >= self.shader.len() {
            return ShaderWords::default();
        }
        ShaderWords::of_material(
            self.shader[row],
            self.keywords.get(row).copied().unwrap_or_default(),
            self.features.get(row).copied().unwrap_or_default(),
            self.shading_model.get(row).copied().unwrap_or_default(),
        )
    }
}

/// What a kind reads to plan a view's draws: the batch stage's ranges and instance streams, and every row of the
/// batch, mesh, submesh and material tables. Rows are indices into the tables (row 0 is never a row).
pub struct Tables<'a> {
    /// By drawable row: its layers and its `drawable_flags`.
    pub drawable_layers: &'a [u32],
    pub drawable_flags: &'a [u16],
    /// By drawable row: the views that see it (bit `v`: view `v`).
    pub vis_mask: &'a [u32],
    pub range_batch: &'a [u32],
    pub range_first: &'a [u32],
    pub range_count: &'a [u32],
    pub batch_flags: &'a [u16],
    pub batch_mesh: &'a [u32],
    pub batch_material: &'a [u32],
    pub batch_submesh_first: &'a [u32],
    pub batch_submesh_count: &'a [u16],
    pub batch_material_count: &'a [u16],
    /// A batch's crossfade twin, by row (0: none): [`fades_with`].
    pub batch_fade: &'a [u32],
    pub mesh_layout: &'a [u16],
    pub mesh_streams: &'a [u16],
    pub mesh_index_format: &'a [u8],
    pub submesh_start: &'a [u32],
    pub submesh_count: &'a [u32],
    pub submesh_slot: &'a [u16],
    pub material_surface: &'a [u8],
    pub material_flags: &'a [u8],
    pub material_surface_flags: &'a [u16],
    pub material_geometry_flags: &'a [u8],
    /// The four textures' handles, in `MATERIAL_TEXTURE_*` order.
    pub material_textures: [&'a [u32]; 4],
    /// The rows' shader words.
    pub material_shader: MaterialShader<'a>,
    /// The instance streams: an entry's world matrix, the frame before's, and its drawable row.
    pub inst_world: &'a [[f32; 16]],
    pub inst_prev: &'a [[f32; 16]],
    pub inst_row: &'a [u32],
    /// An entry's crossfade: written for the ranges of a batch with `batch_flags::FADE` alone (|f| the progress in
    /// sixteenths, negative for the level coming in).
    pub inst_fade: &'a [f32],
    /// An entry's lightmap rectangle (xy the scale, zw the offset): written for the ranges of a batch with
    /// `batch_flags::LIGHTMAP` alone.
    pub inst_st: &'a [[f32; 4]],
    /// The lightmap row a batch names, read with `batch_flags::LIGHTMAP`, and the lightmap table's columns.
    pub batch_lightmap: &'a [u32],
    pub lightmap_flags: &'a [u16],
    pub lightmap_light: &'a [u32],
    pub lightmap_direction: &'a [u32],
    pub lightmap_scale: &'a [f32],
}

/// What the instance records of a batch's range hold beside their matrices and their drawables' own values
/// ([`Tables::instance`]).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Packing {
    /// The geometry flags.
    pub flags: u32,
    /// The records carry their instance's crossfade.
    pub fades: bool,
    /// The records carry their instance's lightmap rectangle.
    pub lightmapped: bool,
    /// `geometry::lit` bits of the lightmap the batch's draws bind.
    pub lit: u32,
}

impl<'a> Tables<'a> {
    /// What the records of batch `batch`'s ranges hold, with the geometry flags `flags`: the crossfade and the
    /// rectangle where the batch has them (the only ranges the batch stage writes them for).
    pub fn packing(&self, batch: usize, flags: u32) -> Packing {
        let of_batch = self.batch_flags.get(batch).copied().unwrap_or(0);
        let mut lit = 0;
        let [light, direction] = self.lightmap_textures(batch);
        if light != 0 {
            let row = self.batch_lightmap[batch] as usize;
            let scale = self.lightmap_scale.get(row).copied().unwrap_or(1.0);
            lit = lit::LIGHTMAP | lit::lightmap_scale(scale);
            if direction != 0 {
                lit |= lit::LIGHTMAP_DIRECTIONS;
            }
            let flags = self.lightmap_flags.get(row).copied().unwrap_or(0);
            if flags & lightmap_flags::POINT != 0 {
                lit |= lit::LIGHTMAP_POINT;
            }
        }
        Packing {
            flags,
            fades: of_batch & batch_flags::FADE != 0,
            lightmapped: of_batch & batch_flags::LIGHTMAP != 0,
            lit,
        }
    }

    /// The record of entry `entry` of the instance streams, whose drawable row is `row`.
    pub fn instance(&self, entry: usize, row: usize, packing: &Packing) -> InstanceValues<'a> {
        InstanceValues {
            world: &self.inst_world[entry],
            prev_world: &self.inst_prev[entry],
            flags: packing.flags,
            fade: if packing.fades { self.inst_fade.get(entry).copied().unwrap_or(0.0) } else { 0.0 },
            layers: self.drawable_layers.get(row).copied().unwrap_or(lit::LAYERS_ALL),
            lit: packing.lit | lit_of(self.drawable_flags.get(row).copied().unwrap_or(0)),
            lightmap: if packing.lightmapped {
                self.inst_st.get(entry).copied().unwrap_or([0.0; 4])
            } else {
                [0.0; 4]
            },
        }
    }

    /// The atlases of the lightmap batch `batch` names, as a draw's own textures ([`super::DrawRecord::with_textures`]:
    /// slot 10 the RGBD light, slot 11 the direction where the atlas has one); none for a batch without
    /// `batch_flags::LIGHTMAP` and for a row that is not live. A handle of 0 is an atlas still loading: the white
    /// fallback is bound in its place.
    pub fn lightmap_textures(&self, batch: usize) -> [u32; super::DRAW_TEXTURES] {
        let lightmapped = |flags: &u16| flags & batch_flags::LIGHTMAP != 0;
        if !self.batch_flags.get(batch).is_some_and(lightmapped) {
            return [0; super::DRAW_TEXTURES];
        }
        let row = self.batch_lightmap.get(batch).copied().unwrap_or(0) as usize;
        let flags = self.lightmap_flags.get(row).copied().unwrap_or(0);
        if row == 0 || flags & lightmap_flags::LIVE == 0 {
            return [0; super::DRAW_TEXTURES];
        }
        let direction = if flags & lightmap_flags::DIRECTIONAL != 0 {
            self.lightmap_direction[row]
        } else {
            0
        };
        [self.lightmap_light[row], direction]
    }
}

/// The columns of `rows`.
pub fn tables(rows: &Rows) -> Tables<'_> {
    let Rows {
        drawables,
        ranges,
        batches,
        meshes,
        submeshes,
        materials,
        instances,
        lightmaps,
    } = rows;
    // SAFETY: the passes only read these columns, inside `execute_frame` after the `plan` that published them; nothing
    // writes a table between `plan` and the frame's last seam, and no `&mut` of them is alive here.
    unsafe {
        Tables {
            drawable_layers: drawables.column(Drawable::layer_mask),
            drawable_flags: drawables.column(Drawable::flags),
            vis_mask: drawables.column(Drawable::vis_mask),
            range_batch: ranges.column(PassRange::batch),
            range_first: ranges.column(PassRange::first),
            range_count: ranges.column(PassRange::count),
            batch_flags: batches.column(Batch::flags),
            batch_mesh: batches.column(Batch::mesh),
            batch_material: batches.column(Batch::material),
            batch_submesh_first: batches.column(Batch::submesh_first),
            batch_submesh_count: batches.column(Batch::submesh_count),
            batch_material_count: batches.column(Batch::material_count),
            batch_fade: batches.column(Batch::fade_batch),
            mesh_layout: meshes.column(Mesh::vertex_layout),
            mesh_streams: meshes.column(Mesh::streams),
            mesh_index_format: meshes.column(Mesh::index_format),
            submesh_start: submeshes.column(Submesh::index_start),
            submesh_count: submeshes.column(Submesh::index_count),
            submesh_slot: submeshes.column(Submesh::material_slot),
            material_surface: materials.column(Material::surface),
            material_flags: materials.column(Material::flags),
            material_surface_flags: materials.column(Material::surface_flags),
            material_geometry_flags: materials.column(Material::geometry_flags),
            material_textures: [
                materials.column(Material::base_color_texture),
                materials.column(Material::normal_texture),
                materials.column(Material::metal_rough_texture),
                materials.column(Material::emissive_texture),
            ],
            material_shader: MaterialShader::of(materials),
            inst_world: instances.column(Instance::inst_world),
            inst_prev: instances.column(Instance::inst_prev),
            inst_row: instances.column(Instance::inst_row),
            inst_fade: instances.column(Instance::inst_fade),
            inst_st: instances.column(Instance::inst_st),
            batch_lightmap: batches.column(Batch::lightmap),
            lightmap_flags: lightmaps.column(Lightmap::flags),
            lightmap_light: lightmaps.column(Lightmap::light),
            lightmap_direction: lightmaps.column(Lightmap::direction),
            lightmap_scale: lightmaps.column(Lightmap::scale),
        }
    }
}

/// Whether batch `batch`, drawn whole, crossfades in another ([`Tables::batch_fade`]: the same draw under
/// `batch_flags::FADE`): its draws say so ([`super::raster::TWIN`]). Not a batch that fades itself (a twin; an
/// impostor's card, which is its own).
pub(super) fn fades_with(batch_flags: &[u16], batch_fade: &[u32], batch: usize) -> bool {
    let fading = |row: usize| batch_flags.get(row).is_some_and(|flags| flags & batch_flags::FADE != 0);
    let twin = batch_fade.get(batch).copied().unwrap_or(0) as usize;
    twin != 0 && !fading(batch) && fading(twin)
}

/// The scene's accessors a shadow row's columns are taken from ([`caster_tables`]).
pub struct CasterRows {
    ranges: PassRange,
    batches: Batch,
    meshes: Mesh,
    submeshes: Submesh,
    materials: Material,
    instances: Instance,
}

impl CasterRows {
    /// The tables with the casters stage's lists. `None` when the stage published none this frame.
    pub fn of(frame: &FrameContext) -> Option<CasterRows> {
        let scene = &frame.scene;
        Some(CasterRows {
            ranges: scene.pass_ranges(frame.casters.ranges)?,
            batches: scene.batches(),
            meshes: scene.meshes(),
            submeshes: scene.submeshes(),
            materials: scene.materials(),
            instances: scene.instances(frame.casters.instances)?,
        })
    }
}

/// What a kind reads to plan a shadow row's casters: the casters stage's ranges and instance streams, and every row
/// of the batch, mesh, submesh and material tables.
pub struct CasterTables<'a> {
    pub range_batch: &'a [u32],
    pub range_first: &'a [u32],
    pub range_count: &'a [u32],
    pub batch_flags: &'a [u16],
    pub batch_mesh: &'a [u32],
    pub batch_material: &'a [u32],
    pub batch_submesh_first: &'a [u32],
    pub batch_submesh_count: &'a [u16],
    pub batch_material_count: &'a [u16],
    /// A batch's crossfade twin, as [`Tables::batch_fade`].
    pub batch_fade: &'a [u32],
    pub mesh_layout: &'a [u16],
    pub mesh_streams: &'a [u16],
    pub mesh_index_format: &'a [u8],
    pub submesh_start: &'a [u32],
    pub submesh_count: &'a [u32],
    pub submesh_slot: &'a [u16],
    pub material_surface: &'a [u8],
    pub material_flags: &'a [u8],
    /// The base colour texture's handle: what a cutout tests.
    pub material_texture: &'a [u32],
    /// The UV set's rotation, radians.
    pub material_rotation: &'a [f32],
    /// `surface_flags`: whether a cutout's threshold is hashed.
    pub material_surface_flags: &'a [u16],
    /// The rows' shader words.
    pub material_shader: MaterialShader<'a>,
    /// The casters' instance streams: an entry's world matrix.
    pub inst_world: &'a [[f32; 16]],
}

/// The columns of `rows`.
pub fn caster_tables(rows: &CasterRows) -> CasterTables<'_> {
    let CasterRows {
        ranges,
        batches,
        meshes,
        submeshes,
        materials,
        instances,
    } = rows;
    // SAFETY: as `tables`'.
    unsafe {
        CasterTables {
            range_batch: ranges.column(PassRange::batch),
            range_first: ranges.column(PassRange::first),
            range_count: ranges.column(PassRange::count),
            batch_flags: batches.column(Batch::flags),
            batch_mesh: batches.column(Batch::mesh),
            batch_material: batches.column(Batch::material),
            batch_submesh_first: batches.column(Batch::submesh_first),
            batch_submesh_count: batches.column(Batch::submesh_count),
            batch_material_count: batches.column(Batch::material_count),
            batch_fade: batches.column(Batch::fade_batch),
            mesh_layout: meshes.column(Mesh::vertex_layout),
            mesh_streams: meshes.column(Mesh::streams),
            mesh_index_format: meshes.column(Mesh::index_format),
            submesh_start: submeshes.column(Submesh::index_start),
            submesh_count: submeshes.column(Submesh::index_count),
            submesh_slot: submeshes.column(Submesh::material_slot),
            material_surface: materials.column(Material::surface),
            material_flags: materials.column(Material::flags),
            material_texture: materials.column(Material::base_color_texture),
            material_rotation: materials.column(Material::uv_rotation),
            material_surface_flags: materials.column(Material::surface_flags),
            material_shader: MaterialShader::of(materials),
            inst_world: instances.column(Instance::inst_world),
        }
    }
}
