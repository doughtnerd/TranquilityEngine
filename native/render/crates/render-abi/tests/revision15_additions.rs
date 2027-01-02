//! Layout revision 15, addition by addition (milestone CM4's task S2; `layouts.md` section 26). As
//! `revision11_additions.rs` does for revision 11, every number below is written out, not computed: a column's index,
//! scalar, lanes, heat, dirty group and its offset at two capacities (7 and 1,000 rows); a record's kind and stride, and
//! its fields' scalar, lanes and offset; a constant's value; a bit's mask. Each is checked against the declarations
//! (`FAMILY`), against the TypeScript the generator writes (`abi.generated.ts`) and against the C header it writes
//! (`render.h`).
//!
//! The numbers: `#1` the decal table (32), its capacity and its diagnostics; `#2` the probe's capture; `#3` the frame's
//! environment, cookie atlas, many-lights quality and frame records, and its `tier_flags` as a `u16`; `#4` the frame
//! records, kinds 26 to 30; `#5` the light atlases' records, 31 and 32; `#6` the texture formats and kinds; `#7` a
//! batch's `REFUSES_DECALS` (K76); `#8` the clusters' two shadow counters, named; `#9` which environment is shown; `#10`
//! the distance field's content (seam S4): the field instance table (33) and its capacity, a mesh's shape in the field
//! and the record of its voxels, 33. Revision 15 adds no export.

#[path = "../../../../common/wire/tests/support/c_check.rs"]
mod c_check;

use std::collections::BTreeMap;

use myco_wire::gen::c::header;
use myco_wire::gen::{camel, outputs, screaming};
use myco_wire::{Heat, RecordDesc, Scalar, TableDesc, TableKind, WireRecord, Writer};
use render_abi::exports::write_typescript;
use render_abi::tables::{
    batch_flags, cloud_layer_flags, mesh_field_flags, texture_format, texture_kind, tier_flags,
};
use render_abi::{
    AmbientOcclusion, Capacities, CloudValues, CookieRect, Decal, Diagnostics, FieldInstance,
    FrameSettings, GlobalIllumination, IesProfile, Light, Mesh, MeshField, Probe,
    SkyValues, VirtualShadows, ABI_VERSION, CONSTS, FAMILY,
};

use Heat::{Cold, Dirty, Hot};
use Scalar::{F32, F64, U16, U32, U8};

/// `ABI_VERSION` of layout revision 14 (`layouts.md` section 25), the modules built before this revision.
const REVISION_14: u32 = 0x69e9_0505;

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
        U8 => "u8",
        U16 => "u16",
        U32 => "u32",
        F32 => "f32",
        F64 => "f64",
        _ => unreachable!("revision 15 adds none"),
    }
}

fn scalar_bytes(s: Scalar) -> u32 {
    match s {
        U8 => 1,
        U16 => 2,
        F64 => 8,
        _ => 4,
    }
}

fn heat_name(h: Heat) -> &'static str {
    match h {
        Hot => "hot",
        Cold => "cold",
        Dirty => "dirty",
    }
}

/// The TypeScript's `export const … = { … } as const;` block that starts with `key`.
fn ts_block<'a>(ts: &'a str, key: &str) -> &'a str {
    let start = ts
        .find(key)
        .unwrap_or_else(|| panic!("the TypeScript has no `{key}`"));
    let end = start + ts[start..].find("} as const;").unwrap();
    &ts[start..end]
}

fn at(d: &RecordDesc, name: &str) -> u32 {
    let field = d.fields.iter().position(|f| *f == name);
    d.offset(field.unwrap_or_else(|| panic!("{}.{name}: no such field", d.name)))
}

/// A column revision 15 added: number, table, name, index, scalar, lanes, heat, offset at 7 and 1,000 rows. Every one
/// is TypeScript's to write and in the group `ALL`.
#[rustfmt::skip]
const COLUMNS: &[(u32, &TableDesc, &str, usize, Scalar, u32, Heat, u64, u64)] = &[
    // #1 the decal table
    (1, &Decal::DESC, "flags", 2, U16, 1, Hot, 32, 3008),
    (1, &Decal::DESC, "blend", 3, U8, 1, Hot, 48, 5008),
    (1, &Decal::DESC, "world", 4, F32, 16, Hot, 64, 6016),
    (1, &Decal::DESC, "draw_distance", 5, F32, 1, Hot, 512, 70016),
    (1, &Decal::DESC, "fade_range", 6, F32, 1, Hot, 544, 74016),
    (1, &Decal::DESC, "order", 7, F32, 1, Hot, 576, 78016),
    (1, &Decal::DESC, "material", 8, U32, 1, Hot, 608, 82016),
    (1, &Decal::DESC, "color", 9, F32, 4, Dirty, 640, 86016),
    (1, &Decal::DESC, "uv", 10, F32, 4, Dirty, 752, 102016),
    (1, &Decal::DESC, "angle_fade", 11, F32, 2, Dirty, 864, 118016),
    (1, &Decal::DESC, "edge_fade", 12, F32, 3, Dirty, 928, 126016),
    (1, &Decal::DESC, "normal_blend", 13, F32, 1, Dirty, 1024, 138016),
    (1, &Decal::DESC, "owner", 14, U32, 1, Cold, 1056, 142016),
    // #2 the probe's capture, after its last column
    (2, &Probe::DESC, "capture_slot", 14, U16, 1, Dirty, 624, 82016),
    (2, &Probe::DESC, "resolution", 15, U16, 1, Dirty, 640, 84016),
    (2, &Probe::DESC, "prefilter_version", 16, U32, 1, Dirty, 656, 86016),
    // #10 what a mesh is in the distance field, after its last column, and the field instance table
    (10, &Mesh::DESC, "field_shape", 20, U8, 1, Cold, 832, 107024),
    (10, &FieldInstance::DESC, "flags", 2, U16, 1, Hot, 32, 3008),
    (10, &FieldInstance::DESC, "drawable", 3, U32, 1, Hot, 48, 5008),
    (10, &FieldInstance::DESC, "terrain", 4, U32, 1, Hot, 80, 9008),
    (10, &FieldInstance::DESC, "heights", 5, F32, 2, Dirty, 112, 13008),
    (10, &FieldInstance::DESC, "albedo", 6, F32, 4, Dirty, 176, 21008),
    (10, &FieldInstance::DESC, "emission", 7, F32, 3, Dirty, 288, 37008),
];

/// A record revision 15 added: number, record, kind, stride (the 4-byte header included).
#[rustfmt::skip]
const RECORDS: &[(u32, &RecordDesc, u16, u32)] = &[
    (4, &SkyValues::DESC, 26, 280),
    (4, &CloudValues::DESC, 27, 128),
    (4, &AmbientOcclusion::DESC, 28, 24),
    (4, &VirtualShadows::DESC, 29, 44),
    (4, &GlobalIllumination::DESC, 30, 52),
    (5, &CookieRect::DESC, 31, 28),
    (5, &IesProfile::DESC, 32, 188),
    (10, &MeshField::DESC, 33, 32),
];

/// A record field revision 15 added, moved or shortened: number, record, name, scalar, lanes, offset.
#[rustfmt::skip]
const FIELDS: &[(u32, &RecordDesc, &str, Scalar, u32, u32)] = &[
    // #1 a count and the live rows, each after its record's last field
    (1, &Capacities::DESC, "decals", U32, 1, 140),
    (10, &Capacities::DESC, "field_instances", U32, 1, 144),
    (1, &Diagnostics::DESC, "rows_live_top", U32, 16, 268),
    // #9 which environment is shown, after them
    (9, &Diagnostics::DESC, "environment_settled", U32, 1, 332),
    // how far a reflection probe's picture is (D13b)
    (9, &Diagnostics::DESC, "probe_capture", U32, 1, 336),
    // #8 the clusters' two shadow counters, named where they were `reserved_kinds`
    (8, &Diagnostics::DESC, "cluster_shadow_instances", U32, 1, 248),
    (8, &Diagnostics::DESC, "cluster_shadow_layers", U32, 1, 252),
    // #3 the tier's flags, widened in reserved bytes; the byte they were in, and the one left of three
    (3, &FrameSettings::DESC, "many_lights", U8, 1, 253),
    (3, &FrameSettings::DESC, "reserved_bytes", U8, 1, 257),
    (3, &FrameSettings::DESC, "tier_flags", U16, 1, 258),
    // the grid of volumetric fog, which was the wind's fourth number (D12b)
    (3, &FrameSettings::DESC, "fog_wind", F32, 3, 192),
    (3, &FrameSettings::DESC, "fog_grid", F32, 1, 204),
    // and four of the settings' reserved words
    (3, &FrameSettings::DESC, "environment_image", U32, 1, 344),
    (3, &FrameSettings::DESC, "environment_prefilter_version", U32, 1, 348),
    (3, &FrameSettings::DESC, "cookie_atlas_size", U32, 1, 352),
    (3, &FrameSettings::DESC, "frame_record_bytes", U32, 1, 356),
    (3, &FrameSettings::DESC, "reserved", U32, 39, 360),
    // #4 the sky
    (4, &SkyValues::DESC, "flags", U16, 1, 4),
    (4, &SkyValues::DESC, "view_steps", U8, 1, 6),
    (4, &SkyValues::DESC, "light_steps", U8, 1, 7),
    (4, &SkyValues::DESC, "seconds", F64, 1, 8),
    (4, &SkyValues::DESC, "cloud_octaves", U8, 1, 16),
    (4, &SkyValues::DESC, "bake_size", U16, 1, 18),
    (4, &SkyValues::DESC, "bake_version", U32, 1, 20),
    (4, &SkyValues::DESC, "moon_texture", U32, 1, 24),
    (4, &SkyValues::DESC, "milky_way_texture", U32, 1, 28),
    (4, &SkyValues::DESC, "exposure", F32, 1, 32),
    (4, &SkyValues::DESC, "unit_scale", F32, 1, 36),
    (4, &SkyValues::DESC, "sun_direction", F32, 3, 40),
    (4, &SkyValues::DESC, "sun_radiance", F32, 1, 52),
    (4, &SkyValues::DESC, "moon_direction", F32, 3, 56),
    (4, &SkyValues::DESC, "moon_light", F32, 1, 68),
    (4, &SkyValues::DESC, "sun_tint", F32, 3, 72),
    (4, &SkyValues::DESC, "sun_disc_size", F32, 1, 84),
    (4, &SkyValues::DESC, "sun_disc_color", F32, 3, 88),
    (4, &SkyValues::DESC, "sun_disc_intensity", F32, 1, 100),
    (4, &SkyValues::DESC, "sun_disc_glow", F32, 1, 104),
    (4, &SkyValues::DESC, "moon_disc_size", F32, 1, 108),
    (4, &SkyValues::DESC, "moon_disc_intensity", F32, 1, 112),
    (4, &SkyValues::DESC, "moon_disc_glow", F32, 1, 116),
    (4, &SkyValues::DESC, "moon_color", F32, 3, 120),
    (4, &SkyValues::DESC, "rayleigh", F32, 1, 132),
    (4, &SkyValues::DESC, "mie", F32, 1, 136),
    (4, &SkyValues::DESC, "mie_anisotropy", F32, 1, 140),
    (4, &SkyValues::DESC, "ground_albedo", F32, 3, 144),
    (4, &SkyValues::DESC, "ground_light", F32, 3, 156),
    (4, &SkyValues::DESC, "gradient_zenith", F32, 3, 168),
    (4, &SkyValues::DESC, "gradient_horizon", F32, 3, 180),
    (4, &SkyValues::DESC, "gradient_ground", F32, 3, 192),
    (4, &SkyValues::DESC, "gradient_sharpness", F32, 1, 204),
    (4, &SkyValues::DESC, "star_density", F32, 1, 208),
    (4, &SkyValues::DESC, "star_brightness", F32, 1, 212),
    (4, &SkyValues::DESC, "star_twinkle", F32, 1, 216),
    (4, &SkyValues::DESC, "milky_way_intensity", F32, 1, 220),
    (4, &SkyValues::DESC, "star_rotation", F32, 9, 224),
    (4, &SkyValues::DESC, "horizon_color", F32, 3, 260),
    (4, &SkyValues::DESC, "horizon_blend", F32, 1, 272),
    (4, &SkyValues::DESC, "horizon_height", F32, 1, 276),
    // the clouds
    (4, &CloudValues::DESC, "layer_flags", U8, 2, 4),
    (4, &CloudValues::DESC, "view_steps", U8, 1, 6),
    (4, &CloudValues::DESC, "light", F32, 3, 8),
    (4, &CloudValues::DESC, "ambient", F32, 3, 20),
    (4, &CloudValues::DESC, "coverage", F32, 2, 32),
    (4, &CloudValues::DESC, "density", F32, 2, 40),
    (4, &CloudValues::DESC, "scale", F32, 2, 48),
    (4, &CloudValues::DESC, "speed", F32, 2, 56),
    (4, &CloudValues::DESC, "direction", F32, 2, 64),
    (4, &CloudValues::DESC, "altitude", F32, 2, 72),
    (4, &CloudValues::DESC, "bottom", F32, 2, 80),
    (4, &CloudValues::DESC, "top", F32, 2, 88),
    (4, &CloudValues::DESC, "cloud_type", F32, 2, 96),
    (4, &CloudValues::DESC, "color", F32, 6, 104),
    // a view's ambient occlusion
    (4, &AmbientOcclusion::DESC, "view", U32, 1, 4),
    (4, &AmbientOcclusion::DESC, "intensity", F32, 1, 8),
    (4, &AmbientOcclusion::DESC, "radius", F32, 1, 12),
    (4, &AmbientOcclusion::DESC, "ratio", F32, 1, 16),
    (4, &AmbientOcclusion::DESC, "samples", U16, 1, 20),
    // the virtual shadow maps
    (4, &VirtualShadows::DESC, "static_pages", U16, 1, 4),
    (4, &VirtualShadows::DESC, "static_pool_width", U16, 1, 6),
    (4, &VirtualShadows::DESC, "static_pool_height", U16, 1, 8),
    (4, &VirtualShadows::DESC, "composite_pages", U16, 1, 10),
    (4, &VirtualShadows::DESC, "composite_pool_width", U16, 1, 12),
    (4, &VirtualShadows::DESC, "composite_pool_height", U16, 1, 14),
    (4, &VirtualShadows::DESC, "pages_per_frame", U16, 1, 16),
    (4, &VirtualShadows::DESC, "sun_rays", U8, 1, 18),
    (4, &VirtualShadows::DESC, "sun_steps", U8, 1, 19),
    (4, &VirtualShadows::DESC, "local_rays", U8, 1, 20),
    (4, &VirtualShadows::DESC, "local_steps", U8, 1, 21),
    (4, &VirtualShadows::DESC, "mark_stride", U8, 1, 22),
    (4, &VirtualShadows::DESC, "slots", U8, 1, 23),
    (4, &VirtualShadows::DESC, "first_level", U8, 1, 24),
    (4, &VirtualShadows::DESC, "last_level", U8, 1, 25),
    (4, &VirtualShadows::DESC, "raster_clip", U8, 1, 26),
    (4, &VirtualShadows::DESC, "lod_bias", F32, 1, 28),
    (4, &VirtualShadows::DESC, "local_lod_bias", F32, 1, 32),
    (4, &VirtualShadows::DESC, "pairs", U32, 1, 36),
    (4, &VirtualShadows::DESC, "shadow_moves_distance", F32, 1, 40),
    // the global illumination
    (4, &GlobalIllumination::DESC, "field_size", U16, 1, 4),
    (4, &GlobalIllumination::DESC, "field_steps", U16, 1, 6),
    (4, &GlobalIllumination::DESC, "field_atlas_bytes", U32, 1, 8),
    (4, &GlobalIllumination::DESC, "field_instances", U32, 1, 12),
    (4, &GlobalIllumination::DESC, "field_meshes", U16, 1, 16),
    (4, &GlobalIllumination::DESC, "voxel_size", U16, 1, 18),
    (4, &GlobalIllumination::DESC, "voxels_per_brick", U8, 1, 20),
    (4, &GlobalIllumination::DESC, "voxel_lights", U8, 1, 21),
    (4, &GlobalIllumination::DESC, "probe_grid", U8, 3, 22),
    (4, &GlobalIllumination::DESC, "gather", U8, 1, 25),
    (4, &GlobalIllumination::DESC, "probes_per_frame", U16, 1, 26),
    (4, &GlobalIllumination::DESC, "probe_rays", U16, 1, 28),
    (4, &GlobalIllumination::DESC, "gather_screen_steps", U16, 1, 30),
    (4, &GlobalIllumination::DESC, "reflection_rays", U8, 1, 32),
    (4, &GlobalIllumination::DESC, "gather_direction_share", F32, 1, 36),
    (4, &GlobalIllumination::DESC, "gather_trace_distance", F32, 1, 40),
    (4, &GlobalIllumination::DESC, "reflection_roughness_most", F32, 1, 44),
    (4, &GlobalIllumination::DESC, "reflection_trace_distance", F32, 1, 48),
    // #5 the light atlases
    (5, &CookieRect::DESC, "row", U32, 1, 4),
    (5, &CookieRect::DESC, "image", U32, 1, 8),
    (5, &CookieRect::DESC, "version", U32, 1, 12),
    (5, &CookieRect::DESC, "x", U16, 1, 16),
    (5, &CookieRect::DESC, "y", U16, 1, 18),
    (5, &CookieRect::DESC, "width", U16, 1, 20),
    (5, &CookieRect::DESC, "height", U16, 1, 22),
    (5, &CookieRect::DESC, "mips", U8, 1, 24),
    (5, &CookieRect::DESC, "projection", U8, 1, 25),
    (5, &IesProfile::DESC, "row", U32, 1, 4),
    (5, &IesProfile::DESC, "samples", U8, 180, 8),
    // #10 a mesh's voxels
    (10, &MeshField::DESC, "mesh", U32, 1, 4),
    (10, &MeshField::DESC, "min", F32, 3, 8),
    (10, &MeshField::DESC, "voxel", F32, 1, 20),
    (10, &MeshField::DESC, "dims", U16, 3, 24),
    (10, &MeshField::DESC, "flags", U16, 1, 30),
];

/// Every constant revision 15 added: number, name, value.
#[rustfmt::skip]
const CONSTANTS: &[(u32, &str, u32)] = &[
    (1, "TABLE_DECAL", 32),
    (1, "DECAL_BLEND_ALPHA", 0),
    (1, "DECAL_BLEND_MULTIPLY", 1),
    (1, "DECAL_BLEND_ADDITIVE", 2),
    (6, "TEXTURE_FORMAT_RGBA16_FLOAT", 3),
    (6, "TEXTURE_FORMAT_RGBA32_FLOAT", 4),
    (6, "TEXTURE_FORMAT_RGB9E5_FLOAT", 5),
    (6, "TEXTURE_FORMAT_RG11B10_FLOAT", 6),
    (6, "TEXTURE_FORMAT_BC1", 16),
    (6, "TEXTURE_FORMAT_BC1_SRGB", 17),
    (6, "TEXTURE_FORMAT_BC3", 18),
    (6, "TEXTURE_FORMAT_BC3_SRGB", 19),
    (6, "TEXTURE_FORMAT_BC4", 20),
    (6, "TEXTURE_FORMAT_BC5", 21),
    (6, "TEXTURE_FORMAT_BC6H", 22),
    (6, "TEXTURE_FORMAT_BC7", 23),
    (6, "TEXTURE_FORMAT_BC7_SRGB", 24),
    (6, "TEXTURE_FORMAT_ETC2_RGB", 32),
    (6, "TEXTURE_FORMAT_ETC2_RGB_SRGB", 33),
    (6, "TEXTURE_FORMAT_ETC2_RGBA", 34),
    (6, "TEXTURE_FORMAT_ETC2_RGBA_SRGB", 35),
    (6, "TEXTURE_FORMAT_EAC_R11", 36),
    (6, "TEXTURE_FORMAT_EAC_RG11", 37),
    (6, "TEXTURE_FORMAT_ASTC_4X4", 48),
    (6, "TEXTURE_FORMAT_ASTC_4X4_SRGB", 49),
    (6, "TEXTURE_KIND_2D", 0),
    (6, "TEXTURE_KIND_CUBE", 0x1_0000),
    (6, "TEXTURE_KIND_3D", 0x2_0000),
    (6, "TEXTURE_KIND_MASK", 0xffff_0000),
    (3, "MANY_LIGHTS_OFF", 0),
    (3, "MANY_LIGHTS_LOW", 1),
    (3, "MANY_LIGHTS_MEDIUM", 2),
    (3, "MANY_LIGHTS_HIGH", 3),
    (4, "CLOUD_LAYERS_MOST", 2),
    (5, "COOKIE_PROJECTION_NONE", 0),
    (5, "COOKIE_PROJECTION_SPOT", 1),
    (5, "COOKIE_PROJECTION_POINT", 2),
    (5, "COOKIE_PROJECTION_DIRECTIONAL", 3),
    (5, "COOKIE_PROJECTION_AREA", 4),
    (5, "IES_SAMPLES", 180),
    (4, "VSM_RASTER_CLIP_DISCARD", 0),
    (4, "VSM_RASTER_CLIP_CLIP_DISTANCES", 1),
    (4, "GI_GATHER_WORLD_PROBES", 0),
    (4, "GI_GATHER_SCREEN_PROBES", 1),
    (4, "GI_GATHER_ADAPTIVE_PROBES", 2),
    (4, "GI_REFLECTION_RAYS_OFF", 0),
    (4, "GI_REFLECTION_RAYS_QUARTER", 1),
    (4, "GI_REFLECTION_RAYS_FULL", 2),
    (10, "TABLE_FIELD_INSTANCE", 33),
    (10, "FIELD_SHAPE_NONE", 0),
    (10, "FIELD_SHAPE_MESH", 1),
    (10, "FIELD_SHAPE_BOX", 2),
    (10, "FIELD_SHAPE_SPHERE", 3),
    (10, "FIELD_SHAPE_CAPSULE", 4),
    (10, "FIELD_SHAPE_CYLINDER", 5),
    (10, "FIELD_SHAPE_PLANE", 6),
    (10, "FIELD_SHAPE_QUAD", 7),
];

/// A bit revision 15 added: number, set, name, mask.
#[rustfmt::skip]
const BITS: &[(u32, &str, &str, u32)] = &[
    (1, "decal_flags", "LIVE", 0x1),
    (1, "decal_flags", "ENABLED", 0x2),
    (1, "decal_flags", "AFFECTS_ALBEDO", 0x4),
    (1, "decal_flags", "AFFECTS_NORMAL", 0x8),
    (1, "decal_flags", "AFFECTS_MASK", 0x10),
    (1, "decal_flags", "MASK_OCCLUSION", 0x20),
    (3, "tier_flags", "AMBIENT_OCCLUSION", 0x20),
    (3, "tier_flags", "VIRTUAL_SHADOWS", 0x40),
    (3, "tier_flags", "GLOBAL_ILLUMINATION", 0x80),
    (3, "environment_flags", "STUDIO", 0x4),
    (4, "sky_flags", "LIVE", 0x1),
    (4, "sky_flags", "GRADIENT", 0x2),
    (4, "sky_flags", "PHYSICAL", 0x4),
    (4, "sky_flags", "BAKE", 0x8),
    (4, "cloud_layer_flags", "ENABLED", 0x1),
    (4, "cloud_layer_flags", "VOLUMETRIC", 0x2),
    (7, "batch_flags", "REFUSES_DECALS", 0x800),
    (10, "field_instance_flags", "LIVE", 0x1),
    (10, "field_instance_flags", "ENABLED", 0x2),
    (10, "field_instance_flags", "CUTOUT", 0x4),
    (10, "mesh_field_flags", "OPEN", 0x1),
    (10, "mesh_field_flags", "TWO_SIDED", 0x2),
];

#[test]
fn every_new_column_is_at_its_index_and_offsets() {
    let ts = typescript();
    let defines = c_defines();
    for &(n, d, name, index, scalar, lanes, heat, at7, at1000) in COLUMNS {
        let label = format!("#{n} {}.{name}", d.name);
        let column = d
            .columns
            .get(index)
            .unwrap_or_else(|| panic!("{label}: no column {index}"));
        assert_eq!(column.name, name, "{label}: the column at {index}");
        assert_eq!((column.scalar, column.lanes), (scalar, lanes), "{label}");
        assert_eq!(
            (column.writer, column.heat, column.group),
            (Writer::Ts, heat, Some("ALL")),
            "{label}"
        );
        assert_eq!(d.column_offset(index, 7), at7, "{label}: offset at 7 rows");
        assert_eq!(
            d.column_offset(index, 1000),
            at1000,
            "{label}: offset at 1000 rows"
        );

        let block = ts_block(&ts, &format!("  name: \"{}\",\n  id: {},\n", d.name, d.id));
        let entry = format!(
            "{{ name: \"{}\", scalar: \"{}\", lanes: {lanes}, stride: {}, alignment: {}, writer: \"ts\", heat: \"{}\", group: \"ALL\",",
            camel(name),
            scalar_name(scalar),
            scalar_bytes(scalar) * lanes,
            if name == "world" { 64 } else { 16 },
            heat_name(heat),
        );
        assert!(block.contains(&entry), "{label}: no column entry `{entry}`");
        assert!(
            block.contains(&format!("\n    {}: {index},\n", camel(name))),
            "{label}: the TypeScript's column index"
        );
        let base = format!("RENDER_{}_COL_{}", screaming(d.name), name.to_ascii_uppercase());
        assert_eq!(
            [&base, &format!("{base}_CHECK_OFFSET")].map(|name| c_check::value(&defines, name)),
            [index as u64, at1000],
            "{label}: the header"
        );
    }
}

#[test]
fn the_two_tables_are_row_tables_after_the_last_and_the_other_tables_columns_are_their_last() {
    assert_eq!(FAMILY.tables.len(), 33);
    // #10 a field instance: 49 bytes, naming a drawable or a terrain and repeating nothing of it
    let d = &FAMILY.tables[32];
    assert_eq!((d.name, d.id, d.kind), ("FieldInstance", 33, TableKind::Row));
    assert_eq!((d.columns[0].name, d.columns[1].name), ("dirty", "gen"));
    assert_eq!(d.groups, ["ALL"]);
    assert_eq!(d.columns.len(), 8);
    assert_eq!(d.columns.iter().map(|c| c.stride()).sum::<u32>(), 49);
    // the mesh's old last column is where revision 11 put it
    assert_eq!(Mesh::DESC.columns.len(), 21);
    assert_eq!(Mesh::DESC.columns[19].name, "gpu_streams");
    assert_eq!(Mesh::DESC.column_offset(19, 1000), 103_024);
    let d = &FAMILY.tables[31];
    assert_eq!((d.name, d.id, d.kind), ("Decal", 32, TableKind::Row));
    assert_eq!((d.columns[0].name, d.columns[1].name), ("dirty", "gen"));
    assert_eq!(d.groups, ["ALL"]);
    assert_eq!(d.columns.len(), 15);
    assert_eq!(d.columns.iter().map(|c| c.stride()).sum::<u32>(), 146);
    // the probe's old last column is where revision 6 put it, and its three are the last
    assert_eq!(Probe::DESC.columns.len(), 17);
    assert_eq!(Probe::DESC.columns[13].name, "owner");
    assert_eq!(Probe::DESC.column_offset(13, 1000), 78_016);
    // an area light has what it needs from revision 6 (its shape, size and tangent): the light table gained no column
    for name in ["area_shape", "area_size", "tangent", "cookie"] {
        assert!(Light::DESC.columns.iter().any(|c| c.name == name), "{name}");
    }
    assert_eq!(
        Light::DESC.columns.last().map(|c| c.name),
        Some("shadow_caster_budget")
    );
}

#[test]
fn every_new_record_has_its_kind_and_stride() {
    let ts = typescript();
    let defines = c_defines();
    assert_eq!(FAMILY.records.len(), 33);
    for &(n, d, kind, stride) in RECORDS {
        let label = format!("#{n} {}", d.name);
        assert_eq!(FAMILY.records[usize::from(kind) - 1].name, d.name, "{label}");
        assert_eq!((d.opcode, d.stride), (0x2000 | kind, stride), "{label}");
        let block = ts_block(&ts, &format!("export const {} = {{\n", screaming(d.name)));
        assert!(
            block.contains(&format!("  opcode: 0x{:x},\n", 0x2000 | kind))
                && block.contains(&format!("  stride: {stride},\n")),
            "{label}: the TypeScript"
        );
        assert_eq!(
            c_check::value(&defines, &format!("RENDER_{}_STRIDE", screaming(d.name))),
            u64::from(stride),
            "{label}: the header"
        );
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
        let block = ts_block(&ts, &format!("export const {} = {{\n", screaming(d.name)));
        let entry = format!(
            "    {}: {{ offset: {offset}, type: \"{}\", lanes: {lanes} }},\n",
            camel(name),
            scalar_name(scalar),
        );
        assert!(
            block.contains(&entry),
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
    // and no field of a new record is missing above, but the reserved ones
    for &(n, d, ..) in RECORDS {
        for name in d.fields.iter().filter(|f| **f != "reserved") {
            assert!(
                FIELDS.iter().any(|f| f.1.name == d.name && f.2 == *name),
                "#{n} {}.{name} is not in FIELDS",
                d.name
            );
        }
    }
}

#[test]
fn every_new_constant_and_bit_has_its_value() {
    let ts = typescript();
    let defines = c_defines();
    for &(n, name, v) in CONSTANTS {
        let label = format!("#{n} {name}");
        let constant = CONSTS.iter().find(|c| c.name == name);
        assert_eq!(constant.map(|c| c.value), Some(v), "{label}");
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
    for &(n, set, name, mask) in BITS {
        let label = format!("#{n} {set}.{name}");
        let desc = FAMILY.flags.iter().find(|f| f.name == set).unwrap();
        let bits: Vec<u32> = desc
            .bits
            .iter()
            .filter(|b| b.name == name || 1 << b.bit == mask)
            .map(|b| 1 << b.bit)
            .collect();
        assert_eq!(bits, [mask], "{label}: one bit, and no other's");
        let block = ts_block(&ts, &format!("export const {} = {{\n", set.to_ascii_uppercase()));
        assert!(
            block.contains(&format!("  {name}: 0x{mask:x},\n")),
            "{label}: the TypeScript"
        );
        assert_eq!(
            c_check::value(
                &defines,
                &format!("RENDER_{}_{name}", set.to_ascii_uppercase())
            ),
            u64::from(mask),
            "{label}: the header"
        );
    }
}

#[test]
fn a_textures_kind_and_format_share_the_word_apart() {
    // `texture_alloc`'s one word names both: no format reaches the kind's bits, and no two formats are one number
    let mut formats: Vec<u32> = CONSTS
        .iter()
        .filter(|c| c.name.starts_with("TEXTURE_FORMAT_"))
        .map(|c| c.value)
        .collect();
    assert!(formats.iter().all(|f| f & texture_kind::MASK == 0));
    let count = formats.len();
    formats.sort_unstable();
    formats.dedup();
    assert_eq!((formats.len(), count), (23, 23));
    let word = texture_kind::CUBE | texture_format::RGBA16_FLOAT;
    assert_eq!(word & texture_kind::MASK, texture_kind::CUBE);
    assert_eq!(word & !texture_kind::MASK, texture_format::RGBA16_FLOAT);
    // what every texture before the revision was named with has the 2D kind
    assert_eq!(texture_format::RGBA8_SRGB & texture_kind::MASK, texture_kind::D2);
}

#[test]
fn the_records_that_grew_keep_every_other_field_where_it_was() {
    // the settings keep their stride, and the fields round the widened one do not move
    let s = &FrameSettings::DESC;
    assert_eq!(s.stride, 520);
    assert_eq!(360 + 39 * 4, 4 + 512);
    for (name, offset) in [
        ("lod_first_level", 252),
        ("occlusion_buffer", 254),
        ("occlusion_views", 255),
        ("particle_quality", 256),
        ("fog_light", 260),
        ("fade_time", 336),
    ] {
        assert_eq!(at(s, name), offset, "{name}");
    }
    assert_eq!(Capacities::DESC.stride, 148);
    assert_eq!(at(&Capacities::DESC, "lightmaps"), 136);
    assert_eq!(Diagnostics::DESC.stride, 340);
    assert_eq!(at(&Diagnostics::DESC, "buffers_live"), 264);
    assert_eq!(Diagnostics::DESC.fields.last(), Some(&"probe_capture"));
}

#[test]
fn the_new_fields_are_encoded_at_their_bytes() {
    let settings = FrameSettings {
        many_lights: 3,
        particle_quality: 2,
        tier_flags: tier_flags::SOFT_SHADOWS | tier_flags::GLOBAL_ILLUMINATION | 0x100,
        environment_image: 7,
        environment_prefilter_version: 3,
        cookie_atlas_size: 2048,
        frame_record_bytes: 408,
        ..FrameSettings::default()
    };
    let bytes = settings.encode();
    // a bit past the old byte's eight crosses, and the bytes round it are the neighbours' and the reserved ones
    assert_eq!(bytes[252..260], [0, 3, 0, 0, 2, 0, 0x90, 0x01]);
    let words: Vec<u32> = bytes[344..364]
        .chunks_exact(4)
        .map(|w| u32::from_le_bytes(w.try_into().unwrap()))
        .collect();
    assert_eq!(words, [7, 3, 2048, 408, 0]);
    assert_eq!(FrameSettings::decode(&bytes), Ok(settings));

    let clouds = CloudValues {
        layer_flags: [
            cloud_layer_flags::ENABLED,
            cloud_layer_flags::ENABLED | cloud_layer_flags::VOLUMETRIC,
        ],
        view_steps: 64,
        coverage: [0.25, 0.5],
        color: [1.0, 2.0, 3.0, 4.0, 5.0, 6.0],
        ..CloudValues::default()
    };
    let bytes = clouds.encode();
    assert_eq!(bytes[4..8], [1, 3, 64, 0]);
    // layer 1's lanes follow layer 0's
    assert_eq!(bytes[36..40], 0.5f32.to_le_bytes());
    assert_eq!(bytes[116..120], 4.0f32.to_le_bytes());
    assert_eq!(CloudValues::decode(&bytes), Ok(clouds));

    let mut samples = [0u8; 180];
    (samples[0], samples[179]) = (255, 9);
    let profile = IesProfile { row: 2, samples };
    let bytes = profile.encode();
    assert_eq!((bytes[8], bytes[187]), (255, 9));
    assert_eq!(IesProfile::decode(&bytes), Ok(profile));

    let field = MeshField {
        mesh: 5,
        min: [-1.0, 0.0, 2.0],
        voxel: 0.125,
        dims: [16, 9, 300],
        flags: mesh_field_flags::TWO_SIDED,
    };
    let bytes = field.encode();
    assert_eq!(bytes[16..20], 2.0f32.to_le_bytes());
    assert_eq!(bytes[24..32], [16, 0, 9, 0, 0x2c, 1, 2, 0]);
    assert_eq!(MeshField::decode(&bytes), Ok(field));

    let diagnostics = Diagnostics {
        buffers_live: 5,
        rows_live_top: core::array::from_fn(|i| 100 + i as u32),
        environment_settled: 6,
        probe_capture: 0x1ff,
        ..Diagnostics::default()
    };
    let bytes = diagnostics.encode();
    assert_eq!(bytes[268..272], 100u32.to_le_bytes());
    assert_eq!(bytes[328..332], 115u32.to_le_bytes());
    assert_eq!(bytes[332..336], 6u32.to_le_bytes());
    assert_eq!(bytes[336..340], [0xff, 1, 0, 0]);
    assert_eq!(Diagnostics::decode(&bytes), Ok(diagnostics));
}

#[test]
fn a_host_that_says_nothing_writes_zeros() {
    // every field's zero is its "off": a default record is its header and zeros
    fn zeros(bytes: &[u8]) -> bool {
        bytes[4..].iter().all(|b| *b == 0)
    }
    assert!(zeros(&FrameSettings::default().encode()));
    assert!(zeros(&Capacities::default().encode()));
    assert!(zeros(&Diagnostics::default().encode()));
    assert!(zeros(&SkyValues::default().encode()));
    assert!(zeros(&CloudValues::default().encode()));
    assert!(zeros(&AmbientOcclusion::default().encode()));
    assert!(zeros(&VirtualShadows::default().encode()));
    assert!(zeros(&GlobalIllumination::default().encode()));
    assert!(zeros(&MeshField::default().encode()));
    assert!(zeros(&CookieRect::default().encode()));
    assert!(zeros(&IesProfile::default().encode()));
    // and each enumeration's zero is the off, or what was drawn before it
    assert_eq!(batch_flags::REFUSES_DECALS & batch_flags::INDIRECT, 0);
}

#[test]
fn a_module_of_revision_14_is_another_version() {
    assert_ne!(ABI_VERSION, REVISION_14);
    // the `ABI_VERSION` `layouts.md` names, which `layouts_doc.rs` compares
    assert_eq!(ABI_VERSION, 0x842d_578f);
}
