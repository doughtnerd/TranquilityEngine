//! A core frame with a terrain in it, for the terrain's frame tests: `kinds_host`'s scene (a camera, a sun with two
//! cascades, a spot and a point light, still cubes that cast) plus what the host half makes of a terrain: its five
//! maps in the core's texture table, a material row that names the height and splat maps in its own slots 5 to 7,
//! the terrain's row (table 28: its matrix and its material row among its columns) and, each frame, the patch list
//! (table 29).

#![allow(dead_code)]

use crate::gbuffer_host::common;
use crate::kinds_host::Scene;
use render_abi::tables::{material_flags, material_surface, terrain_flags, texture_format};
use render_abi::{Terrain as TerrainRow, TerrainPatch};
use render_core::passes::kinds::{BuiltIn, Registry, Terrain};
use render_core::terrain::layout::{TERRAIN_SLOT_HEIGHT, TERRAIN_SLOT_SPLAT};
use render_core::terrain::select::Shape;
use render_core::Status;
use render_device::{BindGroupId, BindingResource, BufferId, TextureViewId};
use render_null::{DrawLog, DrawRecord};

/// Frames before the one asserted on: the pipelines are ready and every shadow map is kept.
pub const WARM: usize = 24;

/// The terrain: 128 m a side, 129 samples a side (16 finest patches, levels 0 to 2), its heights 4 m apart; not
/// scaled.
pub const SHAPE: Shape = Shape { size: [128.0, 128.0], height: 4.0, samples: 129, stretch: [1.0, 1.0] };
/// Where the terrain's corner stands until a test places it otherwise: the terrain is about the scene's origin, its
/// heights from 2 m under it to 2 m over it.
pub const CORNER: [f32; 3] = [-64.0, -2.0, -64.0];
/// The layers the terrain has.
pub const LAYERS: u8 = 3;

/// The matrix of a terrain that stands upright and unscaled with its corner at `corner`.
pub fn upright(corner: [f32; 3]) -> [f32; 16] {
    let [x, y, z] = corner;
    [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, x, y, z, 1.0]
}

/// A patch of the list, as the plugin's quadtree writes it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Patch {
    /// Its corner in the terrain's own space.
    pub corner: [f32; 2],
    pub span: f32,
    pub skirt: f32,
    pub level: u8,
    pub stitch: u8,
}

/// The finest patch `(ix, iz)` of [`SHAPE`], stitched as `stitch`.
pub fn patch(ix: u32, iz: u32, stitch: u8) -> Patch {
    Patch { corner: [ix as f32 * 32.0, iz as f32 * 32.0], span: 32.0, skirt: 1.5, level: 0, stitch }
}

/// The terrain's five maps, handles of the core's texture table.
#[derive(Clone, Copy, Debug)]
pub struct Maps {
    pub height: u32,
    pub splat: [u32; 2],
    pub albedo: u32,
    pub normal: u32,
}

pub struct World {
    pub scene: Scene,
    pub patches: Vec<Patch>,
    pub maps: Maps,
    /// The terrain's handle and its material's.
    pub terrain: u32,
    pub material: u32,
}

/// The engine's table's registry and its terrain kind.
pub fn registry(kinds: &mut BuiltIn) -> &mut Registry {
    &mut kinds.0
}

pub fn terrain(kinds: &BuiltIn) -> &Terrain {
    &kinds.1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .1 .0
}

impl World {
    /// The scene's first frame ended with `kinds`; then, in its second (left begun), the terrain's maps, material
    /// and row, live and casting, and `patches` as the list.
    pub fn new(kinds: &mut BuiltIn, patches: Vec<Patch>) -> World {
        let mut scene = Scene::new();
        scene.host.capacities.terrains = 4;
        scene.host.capacities.terrain_patches = 256;
        assert!(render_core::passes::kinds::Kinds::reserve(kinds, &scene.host.capacities));
        scene.end(kinds);
        scene.begin();
        let maps = Maps {
            height: texture(&mut scene, [SHAPE.samples, SHAPE.samples, 1], texture_format::RGBA8),
            splat: [texture(&mut scene, [64, 64, 1], texture_format::RGBA8), 0],
            albedo: texture(&mut scene, [4, 4, u32::from(LAYERS)], texture_format::RGBA8_SRGB),
            normal: texture(&mut scene, [4, 4, u32::from(LAYERS)], texture_format::RGBA8),
        };
        let material = scene.host.material(material_surface::OPAQUE, material_flags::CASTS);
        let terrain = render_core::scene::try_alloc(&mut scene.host.core.scene, TerrainRow::DESC.id);
        assert_ne!(terrain, 0);
        let mut world = World { scene, patches, maps, terrain, material };
        world.bind(maps);
        world.place(upright(CORNER));
        world.put(TerrainRow::material.index(), material);
        world.put(TerrainRow::size.index(), [SHAPE.size[0], SHAPE.size[1], SHAPE.height, SHAPE.samples as f32]);
        world.put(TerrainRow::layer_count.index(), LAYERS);
        let mut layers = [0f32; 32];
        for layer in 0..usize::from(LAYERS) {
            layers[layer * 4..layer * 4 + 4].copy_from_slice(&[0.2 + layer as f32 * 0.1, 0.5, 0.3, 4.0 + layer as f32]);
        }
        world.put(TerrainRow::layers.index(), layers);
        world.put(TerrainRow::triplanar.index(), 0.7f32);
        world.put(TerrainRow::owner.index(), 77u32);
        world.flags(terrain_flags::LIVE | terrain_flags::CASTS | terrain_flags::HAS_ALBEDO | terrain_flags::HAS_NORMAL);
        world.write_patches();
        world
    }

    /// Names `maps` in the terrain's row and in its material's own slots, as the host half does.
    pub fn bind(&mut self, maps: Maps) {
        self.maps = maps;
        self.put(TerrainRow::height.index(), maps.height);
        self.put(TerrainRow::splat.index(), maps.splat);
        self.put(TerrainRow::albedo.index(), maps.albedo);
        self.put(TerrainRow::normal.index(), maps.normal);
        let mut own = [0u32; 8];
        own[TERRAIN_SLOT_HEIGHT - 4] = maps.height;
        own[TERRAIN_SLOT_SPLAT - 4] = maps.splat[0];
        own[TERRAIN_SLOT_SPLAT - 3] = maps.splat[1];
        // the height and splat maps are clamped along both axes (`material_sampler` bits 0 and 1, four bits a slot)
        let samplers = 0b0011 << 4 | 0b0011 << 8 | 0b0011 << 12;
        self.scene.material_own(common::row(self.material), [0; 4], own, samplers, [0; 2]);
    }

    /// Writes a column of the terrain's row, in a frame begun.
    pub fn put<T>(&mut self, column: usize, value: T) {
        let log_rows = self.scene.host.capacities.log_rows;
        let (table, row) = (TerrainRow::DESC.id, common::row(self.terrain));
        common::write(&mut self.scene.host.core, table, column, row, value, 1, log_rows);
    }

    /// The terrain's matrix (`Terrain.world`): its own space to the world, column-major.
    pub fn place(&mut self, world: [f32; 16]) {
        self.put(TerrainRow::world.index(), world);
    }

    /// The terrain's flags.
    pub fn flags(&mut self, flags: u16) {
        self.put(TerrainRow::flags.index(), flags);
    }

    /// The patch list and its count, which the host rewrites every frame.
    fn write_patches(&mut self) {
        let core = &mut self.scene.host.core;
        core.frame.settings.terrain_patch_count = self.patches.len() as u32;
        let table = TerrainPatch::DESC.id;
        for (row, p) in self.patches.iter().enumerate() {
            // SAFETY: `cell` checked the row; each column is written with its own row type.
            unsafe {
                common::cell::<u32>(core, table, TerrainPatch::terrain.index(), row).write(self.terrain);
                common::cell::<[f32; 2]>(core, table, TerrainPatch::corner.index(), row).write(p.corner);
                common::cell::<f32>(core, table, TerrainPatch::span.index(), row).write(p.span);
                common::cell::<f32>(core, table, TerrainPatch::skirt.index(), row).write(p.skirt);
                common::cell::<[f32; 2]>(core, table, TerrainPatch::range.index(), row).write([0.0, SHAPE.height]);
                common::cell::<u8>(core, table, TerrainPatch::level.index(), row).write(p.level);
                common::cell::<u8>(core, table, TerrainPatch::stitch.index(), row).write(p.stitch);
            }
        }
    }

    pub fn begin(&mut self) {
        self.scene.begin();
        self.write_patches();
    }

    /// Plans and draws the frame begun.
    pub fn end(&mut self, kinds: &mut BuiltIn) -> Status {
        self.scene.host.plan();
        self.scene.execute(kinds)
    }

    pub fn frame(&mut self, kinds: &mut BuiltIn) {
        self.begin();
        let status = self.end(kinds);
        assert_eq!(status, Status::Ok, "{:?}", self.scene.host.core.graph.error());
    }

    /// The frame begun in [`World::new`] and [`WARM`] more.
    pub fn warm(&mut self, kinds: &mut BuiltIn) {
        let status = self.end(kinds);
        assert_eq!(status, Status::Ok, "{:?}", self.scene.host.core.graph.error());
        for _ in 0..WARM {
            self.frame(kinds);
        }
    }

    /// What the device recorded in the frame begun, ended now.
    pub fn finish(&mut self, kinds: &mut BuiltIn) -> DrawLog {
        self.scene.device.inner.take_log();
        self.scene.device.take_writes();
        let status = self.end(kinds);
        assert_eq!(status, Status::Ok, "{:?}", self.scene.host.core.graph.error());
        self.scene.device.inner.take_log()
    }

    /// What the device recorded in one more frame.
    pub fn next(&mut self, kinds: &mut BuiltIn) -> DrawLog {
        self.begin();
        self.finish(kinds)
    }

    /// The buffer bound at `binding` of group `group` of a draw's groups.
    pub fn buffer(&self, groups: &[BindGroupId], group: usize, binding: u32) -> BufferId {
        let entries = self.scene.device.inner.bind_group(groups[group]).expect("a bind group");
        match entries.iter().find(|entry| entry.binding == binding).expect("the binding").resource {
            BindingResource::Buffer { buffer, .. } => buffer,
            other => panic!("binding {binding} is {other:?}"),
        }
    }

    /// The texture view bound at `binding` of group 1 of a draw's groups.
    pub fn view(&self, groups: &[BindGroupId], binding: u32) -> TextureViewId {
        let entries = self.scene.device.inner.bind_group(groups[1]).expect("the draw's group 1");
        match entries.iter().find(|entry| entry.binding == binding).expect("the binding").resource {
            BindingResource::TextureView(view) => view,
            other => panic!("binding {binding} is {other:?}"),
        }
    }

    /// The size (width, height, layers) of the texture `view` shows.
    pub fn size_of(&self, view: TextureViewId) -> [u32; 3] {
        let record = self.scene.device.inner.view(view).expect("a live view");
        let texture = self.scene.device.inner.texture(record.texture).expect("its texture");
        [texture.width, texture.height, texture.depth_or_layers]
    }
}

/// A data texture of `size` (width, height, layers) in the core's table, with one level, every layer written.
pub fn texture(scene: &mut Scene, size: [u32; 3], format: u32) -> u32 {
    let handle = allocated(scene, size, format);
    fill(scene, handle, size, 128);
    handle
}

/// A texture of the core's table nothing is written to yet: not whole.
pub fn allocated(scene: &mut Scene, size: [u32; 3], format: u32) -> u32 {
    let context = &mut scene.host.core.gpu.context;
    let handle = context.texture_alloc(Some(&mut scene.device), size, format, 1);
    assert_ne!(handle, 0);
    handle
}

/// Writes every layer of `handle` (of `size`) with the byte `value`.
pub fn fill(scene: &mut Scene, handle: u32, size: [u32; 3], value: u8) {
    let context = &mut scene.host.core.gpu.context;
    let bytes = vec![value; (size[0] * size[1] * 4) as usize];
    for layer in 0..size[2] {
        assert_eq!(context.texture_write_layer(&mut scene.device, handle, 0, layer, &bytes), Status::Ok);
    }
}

/// The terrain's draws in the passes labelled `label`: the draws whose module is the terrain's.
pub fn draws<'a>(world: &World, log: &'a DrawLog, label: &str) -> Vec<&'a DrawRecord> {
    log.passes
        .iter()
        .filter(|pass| pass.label == label)
        .flat_map(|pass| pass.draws.iter())
        .filter(|draw| world.scene.device.module_text(draw.pipeline).contains("terrain_frame"))
        .collect()
}

/// How often the map of `label` was drawn into.
pub fn drawn(log: &DrawLog, label: &str) -> usize {
    log.passes.iter().filter(|pass| pass.label == label).count()
}

/// The words written to `buffer` in `writes`, put together from its start.
pub fn written(writes: &[(BufferId, u64, Vec<u8>)], buffer: BufferId) -> Vec<u32> {
    let mut out = Vec::new();
    for (_, at, bytes) in writes.iter().filter(|(id, _, _)| *id == buffer) {
        let end = *at as usize + bytes.len();
        if out.len() < end {
            out.resize(end, 0u8);
        }
        out[*at as usize..end].copy_from_slice(bytes);
    }
    out.chunks_exact(4).map(|w| u32::from_le_bytes([w[0], w[1], w[2], w[3]])).collect()
}
