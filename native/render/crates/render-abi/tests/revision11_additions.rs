//! Layout revision 11, addition by addition (milestone CM3's seam S0a; `layouts.md` section 12). As
//! `revision10_additions.rs` does for revision 10, every number below is written out, not computed: a column's index,
//! scalar, lanes, writer, heat, dirty group and its offset at two capacities (7 and 1,000 rows); a table's id, kind and
//! columns; a record field's offset; a constant's value; a bit. Each is checked against the declarations (`FAMILY`, the
//! Rust constants), against the TypeScript the generator writes (`abi.generated.ts`) and against the C header it
//! writes (`render.h`).
//!
//! The numbers: `#1` the mesh's streams (`Mesh.streams`, `morph_targets`, `cluster_model`, `gpu_streams`, the flag set
//! `mesh_streams`); `#2` the skin instance table (21) and the morph weight list (22), the skin output stride; `#3` the
//! static block table (23), `Drawable.block`, `occlusion_role::PROXY`; `#4` the cluster model (24) and page (25)
//! tables; `#5` the crowd archetype table (26) and agent list (27), the crowd LOD slots; `#6` the terrain table (28),
//! patch list (29) and detail table (30), the details' wind; `#7` `frame_flags::GPU_CULLING` and
//! `batch_flags::INDIRECT`; `#8` `Material.shading_model` and `shading_params`, `surface_flags::HASHED_ALPHA`; `#9` the
//! lightmap table (31) and `Batch.lightmap`; `#10` the kinds' pass names (80 to 90); `#11` the kinds' counters
//! (`Diagnostics`, appended); `#12` the new tables' capacities (`Capacities`, appended); `#13` the lists' counts
//! (`FrameSettings`' reserved words); `#14` the table ids. Revision 11 adds no record and no export.

#[path = "../../../../common/wire/tests/support/c_check.rs"]
mod c_check;

use std::collections::BTreeMap;

use myco_wire::gen::c::header;
use myco_wire::gen::{camel, outputs, screaming};
use myco_wire::{Heat, Scalar, TableDesc, TableKind, WireRecord, Writer};
use render_abi::exports::write_typescript;
use render_abi::tables::{
    batch_flags, crowd_lod, frame_flags, mesh_stream_bytes, mesh_streams, occlusion_role,
    pass_name, shading_model, surface_flags, MORPH_DELTA_STRIDE, SKIN_OUTPUT_STRIDE,
    TERRAIN_LAYERS_MOST,
};
use render_abi::{
    Batch, Capacities, ClusterModel, ClusterPage, CrowdAgent, CrowdArchetype, Diagnostics,
    Drawable, FrameSettings, Lightmap, Material, Mesh, MorphWeight, SkinInstance, StaticBlock,
    Terrain, TerrainDetail, TerrainPatch, CONSTS, FAMILY,
};

use Heat::{Cold, Hot};
use Scalar::{F32, U16, U32, U8};

/// The TypeScript file as `render-abi-gen` writes it (the family, then the exports by class).
fn typescript() -> String {
    let mut files = outputs(&FAMILY);
    write_typescript(&mut files[0].contents).unwrap();
    files.swap_remove(0).contents
}

/// The C header's `#define`s, by name.
fn c_defines() -> BTreeMap<String, String> {
    c_check::defines(&header(&FAMILY))
}

fn scalar_name(s: Scalar) -> &'static str {
    match s {
        Scalar::U8 => "u8",
        Scalar::U16 => "u16",
        Scalar::U32 => "u32",
        Scalar::F32 => "f32",
        _ => unreachable!("revision 11 adds u8, u16, u32 and f32 fields only"),
    }
}

fn scalar_bytes(s: Scalar) -> u32 {
    match s {
        Scalar::U8 => 1,
        Scalar::U16 => 2,
        Scalar::U32 | Scalar::F32 => 4,
        _ => unreachable!("revision 11 adds u8, u16, u32 and f32 fields only"),
    }
}

fn writer_name(w: Writer) -> &'static str {
    match w {
        Writer::Ts => "ts",
        Writer::Core => "core",
        Writer::Both => "both",
    }
}

fn heat_name(h: Heat) -> &'static str {
    match h {
        Heat::Hot => "hot",
        Heat::Cold => "cold",
        Heat::Dirty => "dirty",
    }
}

/// The text of one table's `export const … = { … } as const;` block in the TypeScript.
fn ts_table<'a>(ts: &'a str, d: &TableDesc) -> &'a str {
    let key = format!("  name: \"{}\",\n  id: {},\n", d.name, d.id);
    let start = ts
        .find(&key)
        .unwrap_or_else(|| panic!("the TypeScript has no table {}", d.name));
    let end = start + ts[start..].find("} as const;").unwrap();
    &ts[start..end]
}

/// The offsets a table's `check` gives at 1,000 rows.
fn ts_check_offsets(block: &str) -> Vec<u64> {
    let start = block
        .find("check: { capacity: 1000, offsets: [")
        .expect("a check at 1000 rows")
        + "check: { capacity: 1000, offsets: [".len();
    let end = start + block[start..].find(']').unwrap();
    block[start..end]
        .split(", ")
        .map(|w| w.parse().unwrap())
        .collect()
}

fn value(name: &str) -> u32 {
    CONSTS
        .iter()
        .find(|c| c.name == name)
        .unwrap_or_else(|| panic!("no constant {name}"))
        .value
}

/// A column revision 11 added: number, table, name, index, scalar, lanes, writer, heat, dirty group, offset at 7 and
/// 1,000 rows.
type Col = (
    u32,
    &'static TableDesc,
    &'static str,
    usize,
    Scalar,
    u32,
    Writer,
    Heat,
    Option<&'static str>,
    u64,
    u64,
);

const ALL: Option<&str> = Some("ALL");
const TS: Writer = Writer::Ts;
const CORE: Writer = Writer::Core;

#[rustfmt::skip]
const COLUMNS: &[Col] = &[
    // #1 the mesh's streams, after revision 1's last column
    (1, &Mesh::DESC, "streams", 16, U16, 1, TS, Cold, ALL, 736, 95024),
    (1, &Mesh::DESC, "morph_targets", 17, U16, 1, TS, Cold, ALL, 752, 97024),
    (1, &Mesh::DESC, "cluster_model", 18, U32, 1, TS, Cold, ALL, 768, 99024),
    (1, &Mesh::DESC, "gpu_streams", 19, U32, 1, CORE, Cold, None, 800, 103024),
    // #2 the skin instances and the morph weights
    (2, &SkinInstance::DESC, "flags", 2, U16, 1, TS, Hot, ALL, 32, 3008),
    (2, &SkinInstance::DESC, "mesh", 3, U32, 1, TS, Hot, ALL, 48, 5008),
    (2, &SkinInstance::DESC, "palette", 4, U32, 1, TS, Hot, ALL, 80, 9008),
    (2, &SkinInstance::DESC, "joints", 5, U16, 1, TS, Hot, ALL, 112, 13008),
    (2, &SkinInstance::DESC, "morph_first", 6, U32, 1, TS, Hot, ALL, 128, 15008),
    (2, &SkinInstance::DESC, "morph_count", 7, U16, 1, TS, Hot, ALL, 160, 19008),
    (2, &SkinInstance::DESC, "output", 8, U32, 1, CORE, Cold, None, 176, 21008),
    (2, &SkinInstance::DESC, "owner", 9, U32, 1, TS, Cold, ALL, 208, 25008),
    (2, &MorphWeight::DESC, "weight", 0, F32, 1, TS, Hot, None, 0, 0),
    // #3 the static blocks, and the drawable's last column
    (3, &StaticBlock::DESC, "flags", 2, U16, 1, TS, Hot, ALL, 32, 3008),
    (3, &StaticBlock::DESC, "layer_mask", 3, U32, 1, TS, Hot, ALL, 48, 5008),
    (3, &StaticBlock::DESC, "fade", 4, F32, 1, TS, Hot, ALL, 80, 9008),
    (3, &StaticBlock::DESC, "bounds", 5, F32, 6, TS, Hot, ALL, 112, 13008),
    (3, &StaticBlock::DESC, "caster_texel", 6, F32, 1, TS, Cold, ALL, 288, 37008),
    (3, &StaticBlock::DESC, "cell", 7, U32, 1, TS, Cold, ALL, 320, 41008),
    (3, &StaticBlock::DESC, "level", 8, U8, 1, TS, Cold, ALL, 352, 45008),
    (3, &Drawable::DESC, "block", 31, U32, 1, TS, Cold, Some("IDENTITY"), 2768, 374064),
    // #4 the clusters
    (4, &ClusterModel::DESC, "flags", 2, U16, 1, TS, Hot, ALL, 32, 3008),
    (4, &ClusterModel::DESC, "nodes", 3, U32, 1, TS, Cold, ALL, 48, 5008),
    (4, &ClusterModel::DESC, "groups", 4, U32, 1, TS, Cold, ALL, 80, 9008),
    (4, &ClusterModel::DESC, "clusters", 5, U32, 1, TS, Cold, ALL, 112, 13008),
    (4, &ClusterModel::DESC, "pages", 6, U32, 1, TS, Cold, ALL, 144, 17008),
    (4, &ClusterModel::DESC, "surfaces", 7, U16, 1, TS, Cold, ALL, 176, 21008),
    (4, &ClusterModel::DESC, "data", 8, U32, 1, TS, Cold, ALL, 192, 23008),
    (4, &ClusterPage::DESC, "flags", 2, U16, 1, TS, Hot, ALL, 32, 3008),
    (4, &ClusterPage::DESC, "model", 3, U32, 1, TS, Hot, ALL, 48, 5008),
    (4, &ClusterPage::DESC, "index", 4, U32, 1, TS, Cold, ALL, 80, 9008),
    (4, &ClusterPage::DESC, "first_group", 5, U32, 1, TS, Cold, ALL, 112, 13008),
    (4, &ClusterPage::DESC, "group_count", 6, U16, 1, TS, Cold, ALL, 144, 17008),
    (4, &ClusterPage::DESC, "level", 7, U8, 1, TS, Cold, ALL, 160, 19008),
    (4, &ClusterPage::DESC, "bytes", 8, U32, 1, TS, Cold, ALL, 176, 20016),
    (4, &ClusterPage::DESC, "pool_offset", 9, U32, 1, CORE, Cold, None, 208, 24016),
    (4, &ClusterPage::DESC, "wanted", 10, U32, 1, CORE, Cold, None, 240, 28016),
    (4, &ClusterPage::DESC, "drawn", 11, U32, 1, CORE, Cold, None, 272, 32016),
    // #5 the crowds
    (5, &CrowdArchetype::DESC, "flags", 2, U16, 1, TS, Hot, ALL, 32, 3008),
    (5, &CrowdArchetype::DESC, "meshes", 3, U32, 5, TS, Hot, ALL, 48, 5008),
    (5, &CrowdArchetype::DESC, "material", 4, U32, 1, TS, Cold, ALL, 192, 25008),
    (5, &CrowdArchetype::DESC, "impostor_material", 5, U32, 1, TS, Cold, ALL, 224, 29008),
    (5, &CrowdArchetype::DESC, "lod1", 6, F32, 1, TS, Hot, ALL, 256, 33008),
    (5, &CrowdArchetype::DESC, "max_distance", 7, F32, 1, TS, Hot, ALL, 288, 37008),
    (5, &CrowdArchetype::DESC, "size", 8, F32, 2, TS, Hot, ALL, 320, 41008),
    (5, &CrowdArchetype::DESC, "clips", 9, U32, 1, TS, Cold, ALL, 384, 49008),
    (5, &CrowdAgent::DESC, "position", 0, F32, 3, TS, Hot, None, 0, 0),
    (5, &CrowdAgent::DESC, "heading", 1, F32, 1, TS, Hot, None, 96, 12000),
    (5, &CrowdAgent::DESC, "clips", 2, U32, 1, TS, Hot, None, 128, 16000),
    (5, &CrowdAgent::DESC, "phases", 3, U32, 1, TS, Hot, None, 160, 20000),
    (5, &CrowdAgent::DESC, "look", 4, U32, 1, TS, Hot, None, 192, 24000),
    (5, &CrowdAgent::DESC, "archetype", 5, U16, 1, TS, Hot, None, 224, 28000),
    (5, &CrowdAgent::DESC, "flags", 6, U16, 1, TS, Hot, None, 240, 30000),
    // #6 the terrain
    (6, &Terrain::DESC, "flags", 2, U16, 1, TS, Hot, ALL, 32, 3008),
    (6, &Terrain::DESC, "origin", 3, F32, 4, TS, Hot, ALL, 48, 5008),
    (6, &Terrain::DESC, "size", 4, F32, 4, TS, Hot, ALL, 160, 21008),
    (6, &Terrain::DESC, "height", 5, U32, 1, TS, Cold, ALL, 272, 37008),
    (6, &Terrain::DESC, "splat", 6, U32, 2, TS, Cold, ALL, 304, 41008),
    (6, &Terrain::DESC, "albedo", 7, U32, 1, TS, Cold, ALL, 368, 49008),
    (6, &Terrain::DESC, "normal", 8, U32, 1, TS, Cold, ALL, 400, 53008),
    (6, &Terrain::DESC, "layer_count", 9, U8, 1, TS, Cold, ALL, 432, 57008),
    (6, &Terrain::DESC, "layers", 10, F32, 32, TS, Cold, ALL, 448, 58016),
    (6, &Terrain::DESC, "triplanar", 11, F32, 1, TS, Cold, ALL, 1344, 186016),
    (6, &Terrain::DESC, "owner", 12, U32, 1, TS, Cold, ALL, 1376, 190016),
    (6, &TerrainPatch::DESC, "terrain", 0, U32, 1, TS, Hot, None, 0, 0),
    (6, &TerrainPatch::DESC, "origin", 1, F32, 2, TS, Hot, None, 32, 4000),
    (6, &TerrainPatch::DESC, "span", 2, F32, 1, TS, Hot, None, 96, 12000),
    (6, &TerrainPatch::DESC, "skirt", 3, F32, 1, TS, Hot, None, 128, 16000),
    (6, &TerrainPatch::DESC, "range", 4, F32, 2, TS, Hot, None, 160, 20000),
    (6, &TerrainPatch::DESC, "level", 5, U8, 1, TS, Hot, None, 224, 28000),
    (6, &TerrainPatch::DESC, "stitch", 6, U8, 1, TS, Hot, None, 240, 29008),
    (6, &TerrainDetail::DESC, "flags", 2, U16, 1, TS, Hot, ALL, 32, 3008),
    (6, &TerrainDetail::DESC, "terrain", 3, U32, 1, TS, Hot, ALL, 48, 5008),
    (6, &TerrainDetail::DESC, "bounds", 4, F32, 6, TS, Hot, ALL, 80, 9008),
    (6, &TerrainDetail::DESC, "distance", 5, F32, 1, TS, Hot, ALL, 256, 33008),
    (6, &TerrainDetail::DESC, "mesh", 6, U32, 1, TS, Cold, ALL, 288, 37008),
    (6, &TerrainDetail::DESC, "material", 7, U32, 1, TS, Cold, ALL, 320, 41008),
    (6, &TerrainDetail::DESC, "healthy", 8, F32, 4, TS, Cold, ALL, 352, 45008),
    (6, &TerrainDetail::DESC, "dry", 9, F32, 4, TS, Cold, ALL, 464, 61008),
    (6, &TerrainDetail::DESC, "instance_count", 10, U32, 1, TS, Cold, ALL, 576, 77008),
    (6, &TerrainDetail::DESC, "instances", 11, U32, 1, TS, Cold, ALL, 608, 81008),
    (6, &TerrainDetail::DESC, "kind", 12, U8, 1, TS, Cold, ALL, 640, 85008),
    // #8 the material's shading model, after revision 9's last column
    (8, &Material::DESC, "shading_model", 24, U8, 1, TS, Cold, ALL, 976, 126032),
    (8, &Material::DESC, "shading_params", 25, F32, 8, TS, Cold, ALL, 992, 127040),
    // #9 the lightmaps, and the batch's last column
    (9, &Lightmap::DESC, "flags", 2, U16, 1, TS, Hot, ALL, 32, 3008),
    (9, &Lightmap::DESC, "light", 3, U32, 1, TS, Cold, ALL, 48, 5008),
    (9, &Lightmap::DESC, "direction", 4, U32, 1, TS, Cold, ALL, 80, 9008),
    (9, &Lightmap::DESC, "scale", 5, F32, 1, TS, Cold, ALL, 112, 13008),
    (9, &Batch::DESC, "lightmap", 9, U32, 1, TS, Cold, ALL, 208, 25008),
];

/// A table revision 11 added: number, table, id, kind, columns (a row table's hidden two included), row bytes.
#[rustfmt::skip]
const TABLES: &[(u32, &TableDesc, u32, TableKind, usize, u32)] = &[
    (2, &SkinInstance::DESC, 21, TableKind::Row, 10, 29),
    (2, &MorphWeight::DESC, 22, TableKind::List, 1, 4),
    (3, &StaticBlock::DESC, 23, TableKind::Row, 9, 46),
    (4, &ClusterModel::DESC, 24, TableKind::Row, 9, 27),
    (4, &ClusterPage::DESC, 25, TableKind::Row, 12, 36),
    (5, &CrowdArchetype::DESC, 26, TableKind::Row, 10, 53),
    (5, &CrowdAgent::DESC, 27, TableKind::List, 7, 32),
    // revision 13 appended to the terrain's three (revision13_additions.rs): 2 columns and 68 bytes, 1 and 8, 5 and 18
    (6, &Terrain::DESC, 28, TableKind::Row, 13 + 2, 194 + 68),
    (6, &TerrainPatch::DESC, 29, TableKind::List, 7 + 1, 30 + 8),
    (6, &TerrainDetail::DESC, 30, TableKind::Row, 13 + 5, 86 + 18),
    (9, &Lightmap::DESC, 31, TableKind::Row, 6, 17),
];

/// A record field revision 11 added: number, record, name, scalar, lanes, offset (the 4-byte header included).
type Field = (
    u32,
    &'static myco_wire::RecordDesc,
    &'static str,
    Scalar,
    u32,
    u32,
);

#[rustfmt::skip]
const FIELDS: &[Field] = &[
    (11, &Diagnostics::DESC, "gpu_culled_instances", U32, 1, 200),
    (11, &Diagnostics::DESC, "indirect_draws", U32, 1, 204),
    (11, &Diagnostics::DESC, "skinned_vertices", U32, 1, 208),
    (11, &Diagnostics::DESC, "cluster_pages_drawn", U32, 1, 212),
    (11, &Diagnostics::DESC, "cluster_pages_requested", U32, 1, 216),
    (11, &Diagnostics::DESC, "crowd_instances", U32, 1, 220),
    (11, &Diagnostics::DESC, "terrain_patches", U32, 1, 224),
    (11, &Diagnostics::DESC, "terrain_tiles", U32, 1, 228),
    // revision 11's four reserved words, 232 to 247: revision 12 named them and appended four more
    // (revision12_additions.rs)
    (11, &Diagnostics::DESC, "errors_reported", U32, 1, 232),
    (11, &Diagnostics::DESC, "host_refusals", U32, 1, 244),
    (12, &Capacities::DESC, "skin_instances", U32, 1, 96),
    (12, &Capacities::DESC, "morph_weights", U32, 1, 100),
    (12, &Capacities::DESC, "static_blocks", U32, 1, 104),
    (12, &Capacities::DESC, "cluster_models", U32, 1, 108),
    (12, &Capacities::DESC, "cluster_pages", U32, 1, 112),
    (12, &Capacities::DESC, "crowd_archetypes", U32, 1, 116),
    (12, &Capacities::DESC, "crowd_agents", U32, 1, 120),
    (12, &Capacities::DESC, "terrains", U32, 1, 124),
    (12, &Capacities::DESC, "terrain_patches", U32, 1, 128),
    (12, &Capacities::DESC, "terrain_details", U32, 1, 132),
    (12, &Capacities::DESC, "lightmaps", U32, 1, 136),
    (13, &FrameSettings::DESC, "morph_weight_count", U32, 1, 296),
    (13, &FrameSettings::DESC, "crowd_agent_count", U32, 1, 300),
    (13, &FrameSettings::DESC, "terrain_patch_count", U32, 1, 304),
    (6, &FrameSettings::DESC, "detail_wind", F32, 4, 308),
    (6, &FrameSettings::DESC, "detail_pulse", F32, 1, 324),
    // revision 12 took two more of the reserved words (revision12_additions.rs), revision 14 two
    // (revision14_additions.rs), revision 15 four (revision15_additions.rs)
    (13, &FrameSettings::DESC, "reserved", U32, 39, 360),
];

/// Every constant revision 11 added: number, name, value.
#[rustfmt::skip]
const CONSTANTS: &[(u32, &str, u32)] = &[
    (14, "TABLE_SKIN_INSTANCE", 21),
    (14, "TABLE_MORPH_WEIGHT", 22),
    (14, "TABLE_STATIC_BLOCK", 23),
    (14, "TABLE_CLUSTER_MODEL", 24),
    (14, "TABLE_CLUSTER_PAGE", 25),
    (14, "TABLE_CROWD_ARCHETYPE", 26),
    (14, "TABLE_CROWD_AGENT", 27),
    (14, "TABLE_TERRAIN", 28),
    (14, "TABLE_TERRAIN_PATCH", 29),
    (14, "TABLE_TERRAIN_DETAIL", 30),
    (14, "TABLE_LIGHTMAP", 31),
    (3, "OCCLUSION_ROLE_PROXY", 4),
    (10, "PASS_NAME_SKIN", 80),
    (10, "PASS_NAME_INSTANCE_CULL", 81),
    (10, "PASS_NAME_PYRAMID", 82),
    (10, "PASS_NAME_CLUSTERS_EARLY", 83),
    (10, "PASS_NAME_CLUSTERS_LATE", 84),
    (10, "PASS_NAME_CLUSTER_SHADOW_CULL", 85),
    (10, "PASS_NAME_CROWD_SHADOW_CULL", 86),
    (10, "PASS_NAME_CROWDS", 87),
    (10, "PASS_NAME_TERRAIN", 88),
    (10, "PASS_NAME_TERRAIN_DETAILS", 89),
    (10, "PASS_NAME_HAIR_PREPASS", 90),
    (8, "SHADING_MODEL_DEFAULT", 0),
    (8, "SHADING_MODEL_UNLIT", 1),
    (8, "SHADING_MODEL_HAIR", 2),
    (8, "SHADING_MODEL_SKIN", 3),
    (8, "SHADING_MODEL_EYE", 4),
    (8, "SHADING_MODEL_SUBSURFACE", 5),
    (8, "SHADING_MODEL_SPRITE", 6),
    (8, "SHADING_MODEL_IMPOSTOR", 7),
    (1, "MORPH_DELTA_STRIDE", 24),
    (2, "SKIN_OUTPUT_STRIDE", 48),
    (5, "CROWD_LOD_LOD0", 0),
    (5, "CROWD_LOD_LOD1", 1),
    (5, "CROWD_LOD_FAR", 2),
    (5, "CROWD_LOD_VAT", 3),
    (5, "CROWD_LOD_IMPOSTOR", 4),
    (6, "TERRAIN_LAYERS_MOST", 8),
];

/// A bit revision 11 added: number, set, name, mask. The new sets' every bit, and the three new bits of old sets.
#[rustfmt::skip]
const BITS: &[(u32, &str, &str, u32)] = &[
    (1, "mesh_streams", "TANGENT", 0x1),
    (1, "mesh_streams", "UV2", 0x2),
    (1, "mesh_streams", "COLOR", 0x4),
    (1, "mesh_streams", "JOINTS", 0x8),
    (1, "mesh_streams", "JOINTS_8", 0x10),
    (1, "mesh_streams", "MORPHS", 0x20),
    (2, "skin_flags", "LIVE", 0x1),
    (3, "static_block_flags", "LIVE", 0x1),
    (3, "static_block_flags", "PROXY", 0x2),
    (4, "cluster_model_flags", "LIVE", 0x1),
    (4, "cluster_page_flags", "LIVE", 0x1),
    (4, "cluster_page_flags", "RESIDENT", 0x2),
    (4, "cluster_page_flags", "PINNED", 0x4),
    (5, "crowd_archetype_flags", "LIVE", 0x1),
    (5, "crowd_archetype_flags", "CASTS", 0x2),
    (5, "crowd_agent_flags", "HIDDEN", 0x1),
    (5, "crowd_agent_flags", "CASTS", 0x2),
    (5, "crowd_agent_flags", "NEW", 0x4),
    (6, "terrain_flags", "LIVE", 0x1),
    (6, "terrain_flags", "CASTS", 0x2),
    (6, "terrain_flags", "HAS_ALBEDO", 0x4),
    (6, "terrain_flags", "HAS_NORMAL", 0x8),
    (6, "patch_stitch", "NEG_X", 0x1),
    (6, "patch_stitch", "POS_X", 0x2),
    (6, "patch_stitch", "NEG_Z", 0x4),
    (6, "patch_stitch", "POS_Z", 0x8),
    (6, "terrain_detail_flags", "LIVE", 0x1),
    (6, "terrain_detail_flags", "CASTS", 0x2),
    // (revision 14, amended in place: the register's K77)
    (6, "terrain_detail_flags", "KEEPS_NORMALS", 0x4),
    (9, "lightmap_flags", "LIVE", 0x1),
    (9, "lightmap_flags", "DIRECTIONAL", 0x2),
    (9, "lightmap_flags", "POINT", 0x4),
    (7, "frame_flags", "GPU_CULLING", 0x800),
    (7, "batch_flags", "INDIRECT", 0x400),
    (8, "surface_flags", "HASHED_ALPHA", 0x10),
];

#[test]
fn every_new_column_is_where_revision_11_put_it() {
    for &(n, d, name, index, scalar, lanes, writer, heat, group, at7, at1000) in COLUMNS {
        let label = format!("#{n} {}.{name}", d.name);
        let column = d
            .columns
            .get(index)
            .unwrap_or_else(|| panic!("{label}: no column {index}"));
        assert_eq!(column.name, name, "{label}: the column at {index}");
        assert_eq!((column.scalar, column.lanes), (scalar, lanes), "{label}");
        assert_eq!(column.stride(), scalar_bytes(scalar) * lanes, "{label}");
        assert_eq!(column.writer, writer, "{label}: writer");
        assert_eq!(column.heat, heat, "{label}: heat");
        assert_eq!(column.group, group, "{label}: dirty group");
        assert_eq!(d.column_offset(index, 7), at7, "{label}: offset at 7 rows");
        assert_eq!(
            d.column_offset(index, 1000),
            at1000,
            "{label}: offset at 1000 rows"
        );
    }
    // the old tables' new columns are their last, after the columns of revisions 1 to 10
    // (the last is revision 15's `field_shape`: revision15_additions.rs)
    assert_eq!(Mesh::DESC.columns.len(), 21);
    assert_eq!(Mesh::DESC.columns[15].name, "cpu_geom_len");
    // (revision 12 appended the material's six after them, filling the table: revision12_additions.rs)
    assert_eq!(Material::DESC.columns.len(), 26 + 6);
    assert_eq!(Material::DESC.columns[25].name, "shading_params");
    assert_eq!(Material::DESC.columns[23].name, "uv_rotation");
    assert_eq!(Batch::DESC.columns.len(), 10);
    assert_eq!(Batch::DESC.columns[8].name, "material_count");
    assert_eq!(Drawable::DESC.columns[30].name, "occluder");
    // #3: the drawable table is full, as the view table is: a packet section's mask is a u32, a bit a column
    assert_eq!(Drawable::DESC.columns.len(), u32::BITS as usize);
}

#[test]
fn every_new_table_has_its_id_kind_and_columns() {
    for &(n, d, id, kind, columns, row) in TABLES {
        let label = format!("#{n} {}", d.name);
        assert_eq!(d.id, id, "{label}: id");
        assert_eq!(d.kind, kind, "{label}: kind");
        assert_eq!(d.columns.len(), columns, "{label}: columns");
        let bytes: u32 = d.columns.iter().map(|c| c.stride()).sum();
        assert_eq!(bytes, row, "{label}: row bytes");
        match kind {
            // a row table: handles, the hidden `dirty` and `gen` first, one dirty group as the light table's
            TableKind::Row => {
                assert_eq!(
                    (d.columns[0].name, d.columns[1].name),
                    ("dirty", "gen"),
                    "{label}"
                );
                assert_eq!(d.groups, ["ALL"], "{label}: dirty groups");
                for c in &d.columns[2..] {
                    assert_eq!(
                        c.group.is_some(),
                        c.writer == Writer::Ts,
                        "{label}.{}: a column TypeScript writes names the group, the core's none",
                        c.name
                    );
                }
            }
            // a list: rewritten whole by TypeScript, no group
            TableKind::List => {
                assert!(d.groups.is_empty(), "{label}");
                assert!(d.columns.iter().all(|c| c.writer == Writer::Ts), "{label}");
            }
        }
        // in the declarations' order, at its id
        assert_eq!(FAMILY.tables[id as usize - 1].name, d.name, "{label}");
    }
    // #14: 31 tables, the last id `Diagnostics.rows_live` and `rows_live_high` count (and revision 15's, which
    // `rows_live_top` counts: revision15_additions.rs)
    assert_eq!(FAMILY.tables[30].id, 31);
    assert_eq!(FAMILY.tables.len(), 31 + 2);
    // the agent row is `render/crowds/layout.ts`' 32 bytes
    assert_eq!(CrowdAgent::DESC.columns.iter().map(|c| c.stride()).sum::<u32>(), 32);
}

#[test]
fn every_new_column_is_where_the_generated_typescript_puts_it() {
    let ts = typescript();
    for &(n, d, name, index, scalar, lanes, writer, heat, group, _, at1000) in COLUMNS {
        let label = format!("#{n} {}.{name}", d.name);
        let block = ts_table(&ts, d);
        let camel_name = camel(name);
        let entry = format!(
            "{{ name: \"{camel_name}\", scalar: \"{}\", lanes: {lanes}, stride: {}, alignment: 16, writer: \"{}\", heat: \"{}\",",
            scalar_name(scalar),
            scalar_bytes(scalar) * lanes,
            writer_name(writer),
            heat_name(heat),
        );
        assert!(block.contains(&entry), "{label}: no column entry `{entry}`");
        let line = block.lines().find(|l| l.contains(&entry)).unwrap();
        let group = match group {
            Some(g) => format!("group: \"{g}\","),
            None => "group: null,".to_string(),
        };
        assert!(line.contains(&group), "{label}: {line}");
        assert!(
            block.contains(&format!("\n    {camel_name}: {index},\n")),
            "{label}: the column index {index}"
        );
        assert_eq!(
            ts_check_offsets(block).get(index).copied(),
            Some(at1000),
            "{label}: the generated check offset at 1000 rows"
        );
    }
}

#[test]
fn every_new_column_is_where_the_generated_c_header_puts_it() {
    let defines = c_defines();
    let v = |name: String| c_check::value(&defines, &name);
    for &(n, d, name, index, scalar, lanes, _, _, _, _, at1000) in COLUMNS {
        let label = format!("#{n} {}.{name}", d.name);
        let base = format!(
            "RENDER_{}_COL_{}",
            screaming(d.name),
            name.to_ascii_uppercase()
        );
        assert_eq!(v(base.clone()), index as u64, "{label}: {base}");
        assert_eq!(
            v(format!("{base}_TYPE")),
            c_check::scalar_code(scalar),
            "{label}"
        );
        assert_eq!(v(format!("{base}_LANES")), u64::from(lanes), "{label}");
        assert_eq!(
            v(format!("{base}_SIZE")),
            u64::from(scalar_bytes(scalar) * lanes),
            "{label}"
        );
        assert_eq!(v(format!("{base}_CHECK_OFFSET")), at1000, "{label}");
    }
}

#[test]
fn every_new_record_field_is_at_its_offset() {
    let ts = typescript();
    let defines = c_defines();
    for &(n, d, name, scalar, lanes, offset) in FIELDS {
        let label = format!("#{n} {}.{name}", d.name);
        let i = d
            .fields
            .iter()
            .position(|x| *x == name)
            .unwrap_or_else(|| panic!("{label}: no such field"));
        assert_eq!(
            (d.types[i], d.lanes(i), d.offset(i)),
            (scalar, lanes, offset),
            "{label}"
        );
        assert!(
            offset + scalar_bytes(scalar) * lanes <= d.stride,
            "{label}: past the stride"
        );
        let entry = format!(
            "    {}: {{ offset: {offset}, type: \"{}\", lanes: {lanes} }},\n",
            camel(name),
            scalar_name(scalar),
        );
        assert!(
            ts.contains(&entry),
            "{label}: the TypeScript lacks `{}`",
            entry.trim()
        );
        let base = format!("RENDER_{}_{}", screaming(d.name), name.to_ascii_uppercase());
        assert_eq!(
            c_check::value(&defines, &format!("{base}_OFFSET")),
            u64::from(offset),
            "{label}: the header"
        );
    }
}

#[test]
fn the_records_grow_at_their_ends_and_frame_settings_keep_their_stride() {
    // #11 and #12 appended: Diagnostics from 200 bytes to 248, Capacities from 96 to 140; #6 and #13 took eight of
    // the settings' reserved words, so the payload is still 512 bytes (revision 12 appended four words to
    // Diagnostics: revision12_additions.rs; revision 14 one: revision14_additions.rs; revision 15 seventeen, and two to
    // Capacities: revision15_additions.rs)
    assert_eq!(Diagnostics::STRIDE, 248 + 16 + 4 + 68);
    assert_eq!(Capacities::STRIDE, 140 + 8);
    assert_eq!(FrameSettings::STRIDE, 520);
    let defines = c_defines();
    assert_eq!(
        c_check::value(&defines, "RENDER_DIAGNOSTICS_STRIDE"),
        248 + 16 + 4 + 68
    );
    assert_eq!(c_check::value(&defines, "RENDER_CAPACITIES_STRIDE"), 140 + 8);
    assert_eq!(336 + 45 * 4, 4 + 512);
    // the fields before them stand where revision 10 left them
    let at = |d: &myco_wire::RecordDesc, name: &str| {
        d.offset(d.fields.iter().position(|f| *f == name).unwrap())
    };
    assert_eq!(at(&Diagnostics::DESC, "shaders_made"), 196);
    assert_eq!(at(&Capacities::DESC, "palette_joints"), 92);
    assert_eq!(at(&FrameSettings::DESC, "shadow_caster_threshold"), 292);
    // and each round trips at its bytes
    let diagnostics = Diagnostics {
        gpu_culled_instances: 1,
        indirect_draws: 2,
        skinned_vertices: 3,
        cluster_pages_drawn: 4,
        cluster_pages_requested: 5,
        crowd_instances: 6,
        terrain_patches: 7,
        terrain_tiles: 8,
        ..Diagnostics::default()
    };
    let bytes = diagnostics.encode();
    assert_eq!(bytes.len(), 248 + 16 + 4 + 68);
    for (k, at) in (200..232).step_by(4).enumerate() {
        assert_eq!(&bytes[at..at + 4], &(k as u32 + 1).to_le_bytes(), "byte {at}");
    }
    assert_eq!(Diagnostics::decode(&bytes), Ok(diagnostics));
    let capacities = Capacities {
        skin_instances: 21,
        lightmaps: 31,
        ..Capacities::default()
    };
    let bytes = capacities.encode();
    assert_eq!(&bytes[96..100], &21u32.to_le_bytes());
    assert_eq!(&bytes[136..140], &31u32.to_le_bytes());
    assert_eq!(Capacities::decode(&bytes), Ok(capacities));
    let settings = FrameSettings {
        morph_weight_count: 9,
        crowd_agent_count: 16_384,
        terrain_patch_count: 300,
        detail_wind: [0.6, 0.8, 1.5, 0.25],
        detail_pulse: 0.5,
        ..FrameSettings::default()
    };
    let bytes = settings.encode();
    assert_eq!(&bytes[296..300], &9u32.to_le_bytes());
    assert_eq!(&bytes[300..304], &16_384u32.to_le_bytes());
    assert_eq!(&bytes[304..308], &300u32.to_le_bytes());
    assert_eq!(&bytes[308..312], &0.6f32.to_le_bytes());
    assert_eq!(&bytes[324..328], &0.5f32.to_le_bytes());
    assert_eq!(FrameSettings::decode(&bytes), Ok(settings));
    // every new field defaults to 0: what today's frame does
    assert_eq!(Capacities::default().encode()[96..140], [0; 44]);
    assert_eq!(Diagnostics::default().encode()[200..248], [0; 48]);
}

#[test]
fn every_new_constant_has_its_value() {
    let ts = typescript();
    let defines = c_defines();
    for &(n, name, v) in CONSTANTS {
        let label = format!("#{n} {name}");
        assert_eq!(value(name), v, "{label}");
        assert!(
            ts.contains(&format!("\nexport const {name} = {v};\n")),
            "{label}: the TypeScript"
        );
        assert_eq!(
            c_check::value(&defines, &format!("RENDER_{name}")),
            u64::from(v),
            "{label}: the header"
        );
    }
    // the Rust constants the crates use are the same numbers
    assert_eq!(occlusion_role::PROXY, 4);
    assert_eq!(
        [
            pass_name::SKIN,
            pass_name::INSTANCE_CULL,
            pass_name::PYRAMID,
            pass_name::CLUSTERS_EARLY,
            pass_name::CLUSTERS_LATE,
            pass_name::CLUSTER_SHADOW_CULL,
            pass_name::CROWD_SHADOW_CULL,
            pass_name::CROWDS,
            pass_name::TERRAIN,
            pass_name::TERRAIN_DETAILS,
            pass_name::HAIR_PREPASS,
        ],
        [80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90]
    );
    // #10: after the shadow maps' names, inside the timing tag's byte
    assert_eq!(pass_name::SKIN, pass_name::SHADOW_FIRST + pass_name::SHADOW_MOST);
    assert!(pass_name::HAIR_PREPASS < 256);
    assert_eq!((shading_model::DEFAULT, shading_model::IMPOSTOR), (0, 7));
    assert_eq!((crowd_lod::LOD0, crowd_lod::IMPOSTOR), (0, 4));
    assert_eq!(
        (MORPH_DELTA_STRIDE, SKIN_OUTPUT_STRIDE, TERRAIN_LAYERS_MOST),
        (24, 48, 8)
    );
    // #1: a stream's bytes a vertex, as the importer writes them
    assert_eq!(mesh_stream_bytes(mesh_streams::TANGENT, false), 16);
    assert_eq!(mesh_stream_bytes(mesh_streams::UV2, false), 8);
    assert_eq!(mesh_stream_bytes(mesh_streams::COLOR, false), 16);
    assert_eq!(mesh_stream_bytes(mesh_streams::JOINTS, false), 24);
    assert_eq!(mesh_stream_bytes(mesh_streams::JOINTS, true), 48);
    assert_eq!(mesh_stream_bytes(mesh_streams::MORPHS, false), 24);
    assert_eq!(mesh_stream_bytes(mesh_streams::JOINTS_8, true), 0);
}

#[test]
fn the_new_bits_take_free_bits() {
    let ts = typescript();
    let defines = c_defines();
    for &(n, set, name, mask) in BITS {
        let label = format!("#{n} {set}.{name}");
        let f = FAMILY
            .flags
            .iter()
            .find(|f| f.name == set)
            .unwrap_or_else(|| panic!("{label}: no set"));
        let bit = f
            .bits
            .iter()
            .find(|b| b.name == name)
            .unwrap_or_else(|| panic!("{label}: no bit"));
        assert_eq!(1u32 << bit.bit, mask, "{label}");
        // one bit, apart from every other bit of its set
        assert_eq!(f.bits.iter().filter(|b| b.bit == bit.bit).count(), 1, "{label}");
        let upper = set.to_ascii_uppercase();
        let at = ts
            .find(&format!("export const {upper} = {{"))
            .unwrap_or_else(|| panic!("{label}: the TypeScript"));
        let block = &ts[at..at + ts[at..].find("} as const;").unwrap()];
        assert!(
            block.contains(&format!("  {name}: 0x{mask:x},")),
            "{label}: {block}"
        );
        assert_eq!(
            c_check::value(&defines, &format!("RENDER_{upper}_{name}")),
            u64::from(mask),
            "{label}: the header"
        );
    }
    // the Rust constants are the same bits
    assert_eq!(frame_flags::GPU_CULLING, 0x800);
    assert_eq!(batch_flags::INDIRECT, 0x400);
    assert_eq!(surface_flags::HASHED_ALPHA, 0x10);
    assert_eq!(mesh_streams::MORPHS, 0x20);
}
