//! What the two mesh kinds share ([`super::Objects`], [`super::Instanced`]): a range of a batch's instances drawn
//! once for each submesh of its mesh, for a camera view ([`view_range`]) and for a shadow row ([`caster_range`]). The
//! plain mesh template: no hook, no stream of a kind's own ([`super::KEY_MESH`]).
//!
//! **The mesh's streams.** A view's draw names the streams the mesh has that a vertex stage reads (`Mesh.streams`'
//! tangents, second UV set and colours: [`super::streams::VERTEX_BUFFERS`]), and the passes bind each at its slot;
//! a caster names none (a shadow reads the position, the normal for its bias and the UV set for a cutout) unless its
//! material brings code of its own, which may read the tangents and the second UV set as it does in a view. A mesh of
//! revision 10 has none, and draws as it did. The variant follows them: a tangent stream gives a normal map the
//! mesh's own frame, a second UV set is read as one, and a colour, in the stream or in the layout, multiplies the
//! base colour of a material that says so (`surface_flags::VERTEX_COLOR`).
//!
//! **What is drawn in a view.** A submesh whose material row is opaque or a cutout and says the core frame can draw it
//! (`surface_flags::CORE_COMPOSES`); a submesh with no material row draws with the template's default material. A
//! transmissive or transparent surface is in neither scene pass (CM5). Only the instances the view sees are packed, so
//! a range is one instanced draw; a range whose visible instances mirror and do not is drawn twice, each draw leaving
//! the other handedness out in the vertex stage. A cutout whose row names a base colour texture (on a mesh with a UV
//! set) cannot be drawn without it ([`DrawRecord::required`]).
//!
//! **What casts.** A submesh whose material casts (`material_flags::CASTS`), is opaque or a cutout and whose shadow
//! does not move (`SHADOW_MOVES`: the host's, ruling R48); a submesh with no material row is a solid caster. A cutout
//! with a base colour texture on a mesh with a UV set tests it.
//!
//! **A material with code of its own** (a registered shader, or a plugin's feature on the row) casts through that
//! code (ruling R100): its vertex slots move the caster, `SHADOW_MOVES` or not; its surface slots cut it when the
//! surface is a cutout, over the texture's alpha or the white fallback's. Not cut in a shadow: an opaque surface's
//! `discard` (a cutout says it cuts, and an opaque caster keeps its depth-only pipeline), and a mesh with no UV set
//! (the casters' cutout variant reads one). The casters have no `view`, so code that moves by time cannot name it
//! there, and a blended surface does not cast (CM5).

use render_abi::tables::{
    batch_flags, caster_key, material_flags, material_surface, mesh_index_format, mesh_streams,
    mesh_vertex_layout, surface_flags,
};
use render_shader::geometry::GeometryVariant;

use super::streams::VERTEX_BUFFERS;
use super::tables::fades_with;
use super::{
    handed, mirrors, raster, BufferSlot, CasterPlan, DrawRecord, Instances, Range, ShaderWords, ViewPlan,
    BASE_MAP, CASTER_COLOUR, CASTER_TURN,
};
use crate::scene::handles::index_of;

/// A caster's bit for a cutout tested against a hashed threshold (`passes/shadows/caster.rs`, `HASHED`), beside
/// [`CASTER_TURN`] and [`CASTER_COLOUR`].
pub(super) const CASTER_HASHED: u32 = 1 << 11;

/// The packings of one range [`view_range`] remembers: one for each value of the geometry flags (two bits today:
/// receives decals, planar receiver).
const PACKINGS: usize = 4;

/// Where the draws of a range take their instance records from, and how each is called: the frame's packed records
/// and a direct draw ([`Packed`], the two mesh kinds'), or records a GPU pass writes and an indirect draw (the
/// instance cull's, `super::instance_cull`). Everything else of a draw is [`view_range_from`]'s, the same for both.
pub(super) trait Records {
    /// The range's records the view sees, with the geometry flags `flags` (and what its batch has of its
    /// own, `Tables::packing`): called once for each value of the flags. Returns where they start, how
    /// many there are, and their handedness ([`handed`] bits); the start is handed back to [`Self::draw`] as given.
    fn pack(&mut self, plan: &mut ViewPlan<'_>, range: &Range, flags: u32) -> (u32, u32, u8);

    /// `record` (a draw's mesh, index range, material and maps) with its instances, the `count` records from
    /// `first` of a [`Self::pack`], and its call.
    fn draw(&mut self, record: DrawRecord, first: u32, count: u32) -> DrawRecord;
}

/// The frame's packed records, drawn directly.
pub(super) struct Packed;

impl Records for Packed {
    fn pack(&mut self, plan: &mut ViewPlan<'_>, range: &Range, flags: u32) -> (u32, u32, u8) {
        plan.pack_batch(range.first, range.count, flags, range.batch)
    }

    fn draw(&mut self, record: DrawRecord, first: u32, count: u32) -> DrawRecord {
        record.with_instances(Instances::Packed { first, count })
    }
}

/// The geometry flag a surface that takes decals has (`src/engine/render/geometryFlags.ts`, bit 0): what the decals'
/// boxes read in `gbuffer.normal`'s alpha.
const RECEIVES_DECALS: u32 = 1;

/// Material row `material` of a submesh of batch `batch` (0: none): whether a view draws it, and with which geometry
/// flags: the material's, less [`RECEIVES_DECALS`] in a batch whose renderers refuse decals
/// (`batch_flags::REFUSES_DECALS`, K76). `None`: left out (a blended or transmissive surface, or one the core frame
/// cannot compose).
fn surface_flags_of(c: &super::Tables<'_>, batch: usize, material: u32) -> Option<u32> {
    if material == 0 {
        return Some(0);
    }
    let at = material as usize;
    let surface = c.material_surface[at];
    if (surface != material_surface::OPAQUE && surface != material_surface::CUTOUT)
        || c.material_surface_flags[at] & surface_flags::CORE_COMPOSES == 0
    {
        return None;
    }
    let flags = u32::from(c.material_geometry_flags[at]);
    let refuses = c
        .batch_flags
        .get(batch)
        .is_some_and(|&bits| bits & batch_flags::REFUSES_DECALS != 0);
    Some(if refuses { flags & !RECEIVES_DECALS } else { flags })
}

/// The material row of the submesh with slot `slot` of batch `batch`; 0 for a submesh with none.
fn material_of(c: &super::Tables<'_>, batch: usize, slot: u16) -> u32 {
    let material_base = index_of(c.batch_material[batch]);
    let material_count = u32::from(c.batch_material_count[batch]).max(1);
    if material_base != 0 && u32::from(slot) < material_count {
        let row = material_base + u32::from(slot);
        if (row as usize) < c.material_flags.len() {
            return row;
        }
    }
    0
}

/// What [`view_range_from`] asks of its [`Records`] for a range: how many times it packs the range (once for each
/// value of the geometry flags of the submeshes drawn) and how many submeshes it draws (each one or two draws, by
/// the handedness of the records).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Needs {
    pub packings: u32,
    pub submeshes: u32,
}

/// What `range` needs in a view ([`Needs`]), before anything of it is planned. `None`: a range that draws nothing,
/// or whose submeshes carry more values of the geometry flags than [`view_range_from`] remembers (it would pack one
/// again), which no material of the engine's makes.
pub(super) fn view_range_needs(range: &Range, plan: &ViewPlan<'_>) -> Option<Needs> {
    let c = plan.tables;
    let batch = range.batch as usize;
    if range.count == 0 || batch == 0 || batch >= c.batch_mesh.len() {
        return None;
    }
    let mesh_row = index_of(c.batch_mesh[batch]) as usize;
    if mesh_row == 0 || mesh_row >= c.mesh_layout.len() {
        return None;
    }
    mesh_vertex_layout::stride(c.mesh_layout[mesh_row])?;
    let submesh_first = c.batch_submesh_first[batch] as usize;
    let mut values = [0u32; PACKINGS];
    let mut needs = Needs::default();
    for submesh in submesh_first..submesh_first + c.batch_submesh_count[batch] as usize {
        let (Some(&index_count), Some(&slot)) = (c.submesh_count.get(submesh), c.submesh_slot.get(submesh)) else {
            continue;
        };
        if index_count == 0 {
            continue;
        }
        let Some(flags) = surface_flags_of(c, batch, material_of(c, batch, slot)) else {
            continue;
        };
        needs.submeshes += 1;
        if !values[..needs.packings as usize].contains(&flags) {
            if needs.packings as usize == PACKINGS {
                return None;
            }
            values[needs.packings as usize] = flags;
            needs.packings += 1;
        }
    }
    (needs.submeshes != 0).then_some(needs)
}

/// Plans `range`'s draws in a view, as draws of kind `kind`. A draw the frame's list has no room for is left out
/// and counted (a submesh of the range, whether or not the view sees an instance of it), and the frame says so
/// (`scene::plan`).
pub(super) fn view_range(kind: u8, range: &Range, plan: &mut ViewPlan<'_>) {
    view_range_from(kind, range, plan, &mut Packed);
}

/// [`view_range`] with the instances and the call of `records`.
pub(super) fn view_range_from(kind: u8, range: &Range, plan: &mut ViewPlan<'_>, records: &mut impl Records) {
    let c = plan.tables;
    let batch = range.batch as usize;
    if range.count == 0 || batch == 0 || batch >= c.batch_mesh.len() {
        return;
    }
    let mesh_handle = c.batch_mesh[batch];
    let mesh_row = index_of(mesh_handle) as usize;
    if mesh_row == 0 || mesh_row >= c.mesh_layout.len() {
        return;
    }
    let layout = c.mesh_layout[mesh_row];
    if mesh_vertex_layout::stride(layout).is_none() {
        return;
    }
    let mut of_mesh = 0u16;
    if mesh_vertex_layout::has_normal(layout) {
        of_mesh |= GeometryVariant::NORMAL;
    }
    if mesh_vertex_layout::has_uv(layout) {
        of_mesh |= GeometryVariant::UV;
    }
    let has_colour = mesh_vertex_layout::has_color(layout);
    // a batch that crossfades: the template's dither, by each instance's fade (the casters' `caster_key::FADE`)
    let fades = c
        .batch_flags
        .get(batch)
        .is_some_and(|&flags| flags & batch_flags::FADE != 0);
    if fades {
        of_mesh |= GeometryVariant::FADE;
    }
    // a batch drawn whole that crossfades in a twin: the passes ask for the twin's keys beside its own
    let twin = if fades_with(c.batch_flags, c.batch_fade, batch) { raster::TWIN } else { 0 };
    // the mesh's streams a vertex stage reads, each bound at its slot (`streams`): the tangents, the second UV set,
    // and the colours unless the layout holds them
    let mut stream_mask = c.mesh_streams.get(mesh_row).copied().unwrap_or(0) & VERTEX_BUFFERS;
    if has_colour {
        stream_mask &= !mesh_streams::COLOR;
    }
    if stream_mask & mesh_streams::TANGENT != 0 {
        of_mesh |= GeometryVariant::TANGENT;
    }
    if stream_mask & mesh_streams::UV2 != 0 {
        of_mesh |= GeometryVariant::UV2;
    }
    // a lightmapped batch, whether or not its atlas is there: the record says that, and the key stays what it is
    if c.batch_flags.get(batch).is_some_and(|&flags| flags & batch_flags::LIGHTMAP != 0) {
        of_mesh |= GeometryVariant::LIGHTMAP;
    }
    // the colours are the variant's from either place: the template reads one location
    let has_colour = has_colour || stream_mask & mesh_streams::COLOR != 0;
    let index_u32 = c.mesh_index_format[mesh_row] == mesh_index_format::U32;
    let submesh_first = c.batch_submesh_first[batch] as usize;
    // the range's records, packed once for each value of the geometry flags its submeshes' materials carry (a record
    // holds the flags), and the flags each packing carries. The engine's materials give every surface drawn here one
    // value, so its ranges pack once, which is what `Capacities.instances` has room for; a batch whose materials
    // differ packs once a value, not once a change of value along its submeshes
    let mut packed = [(0u32, 0u32, 0u8, 0u32); PACKINGS];
    let mut packings = 0usize;
    for submesh in submesh_first..submesh_first + c.batch_submesh_count[batch] as usize {
        let (Some(&index_start), Some(&index_count), Some(&slot)) = (
            c.submesh_start.get(submesh),
            c.submesh_count.get(submesh),
            c.submesh_slot.get(submesh),
        ) else {
            continue;
        };
        if index_count == 0 {
            continue;
        }
        let material = material_of(c, batch, slot);
        let mut variant = of_mesh;
        let Some(flags) = surface_flags_of(c, batch, material) else {
            continue;
        };
        let mut maps = 0u8;
        let mut needs_base = false;
        if material != 0 {
            let at = material as usize;
            let surface = c.material_surface[at];
            if surface == material_surface::CUTOUT {
                variant |= GeometryVariant::CUTOUT;
            }
            if c.material_flags[at] & material_flags::DOUBLE_SIDED != 0 {
                variant |= GeometryVariant::TWO_SIDED;
            }
            if c.material_surface_flags[at] & surface_flags::NORMAL_MAP_GREEN_DOWN != 0 {
                variant |= GeometryVariant::NORMAL_MAP_GREEN_DOWN;
            }
            if c.material_surface_flags[at] & surface_flags::NORMAL_MAP_OBJECT_SPACE != 0 {
                variant |= GeometryVariant::NORMAL_MAP_OBJECT_SPACE;
            }
            // read with a cutout alone (the variant drops it otherwise)
            if c.material_surface_flags[at] & surface_flags::HASHED_ALPHA != 0 {
                variant |= GeometryVariant::ALPHA_HASHED;
            }
            // the mesh's colours multiply the base colour where the material says so (Babylon's VERTEXCOLOR)
            if has_colour && c.material_surface_flags[at] & surface_flags::VERTEX_COLOR != 0 {
                variant |= GeometryVariant::VERTEX_COLOR;
            }
            // the maps the row's last binding bound, of the textures it still names
            maps = plan.maps(material);
            for (texture, handles) in c.material_textures.iter().enumerate() {
                if handles.get(at).is_none_or(|&handle| handle == 0) {
                    maps &= !(1 << texture);
                }
            }
            // a cutout reads its alpha from its base colour texture: it is planned with it, and drawn only when
            // it is bound
            needs_base = surface == material_surface::CUTOUT
                && variant & GeometryVariant::UV != 0
                && c.material_textures[0]
                    .get(at)
                    .is_some_and(|&handle| handle != 0);
            if needs_base {
                maps |= BASE_MAP;
            }
        }
        // no room for a draw: left out and counted (`ViewPlan::leave_out`; the frame says so), before its instances
        // take records no draw would read
        if plan.is_full() {
            plan.leave_out();
            continue;
        }
        // the records: this range's with these flags, packed the first time a submesh asks for them
        let known = packed[..packings]
            .iter()
            .find(|&&(.., packed_flags)| packed_flags == flags);
        let (first_instance, instances, kinds) = match known {
            Some(&(start, packed_count, kinds, _)) => (start, packed_count, kinds),
            None => {
                // each record with its fade where the batch fades and its lightmap rectangle where it is
                // lightmapped (`VertexCtx.inst_st`, R121)
                let (start, packed_count, kinds) = records.pack(plan, range, flags);
                // (past `PACKINGS` values the last is forgotten: packed again if asked for again)
                packings = (packings + 1).min(PACKINGS);
                packed[packings - 1] = (start, packed_count, kinds, flags);
                (start, packed_count, kinds)
            }
        };
        // the draw's record but its instances and its side
        let record = DrawRecord::mesh(kind, mesh_row as u32, mesh_handle)
            .with_vertices(layout, stream_mask, index_u32)
            .with_indices(index_start, index_count)
            .with_shader(c.material_shader.words(material as usize))
            .with_textures(c.lightmap_textures(batch))
            .with_maps(maps, if needs_base { BASE_MAP } else { 0 });
        if instances == 0 {
            // A fading range the view sees no instance of is in the plan for its keys alone (`scene::warms`: no
            // instance, nothing drawn): a row that fades in off screen (an HLOD proxy warming) has its pipelines
            // made before the camera turns to it (the correctness review's C10). Any other range the view does
            // not see plans nothing.
            if fades {
                plan.push(
                    record
                        .with_instances(Instances::Packed { first: 0, count: 0 })
                        .with_surface(material, variant, 0),
                );
            }
            continue;
        }
        let split = if kinds == handed::PLAIN | handed::MIRRORED {
            raster::SPLIT
        } else {
            0
        };
        for side in [handed::PLAIN, handed::MIRRORED] {
            if kinds & side == 0 {
                continue;
            }
            let mirrored = if side == handed::MIRRORED {
                raster::MIRRORED
            } else {
                0
            };
            // (a draw the list is full for is left out and counted there)
            plan.push(
                records
                    .draw(record, first_instance, instances)
                    .with_surface(material, variant, twin | split | mirrored),
            );
        }
    }
}

/// The caster key's bit for a material with code of its own (`shadows/caster.rs`' `ATTRIBUTES`: the vertex stage then
/// declares the mesh's UV set and streams for the code to read).
const CASTER_ATTRIBUTES: u32 = 1 << 13;

/// Whether a row of these words may bring code of its own: a registered shader's, or a plugin's behind a feature.
/// Keywords are a registered shader's, and a shading model alone brings none that moves or cuts a surface.
pub(super) fn brings_code(words: &ShaderWords) -> bool {
    words.shader != 0 || words.features != 0
}

/// Plans `range`'s casters in a shadow row, as draws of kind `kind`.
pub(super) fn caster_range(kind: u8, range: &Range, plan: &mut CasterPlan<'_>) {
    caster_range_from(kind, range, plan, &[]);
}

/// [`caster_range`] with the kind's own data buffers `data` on each record ([`DrawRecord::with_data`]; none: the
/// two mesh kinds'). The skin kind's casters are the mesh kinds' record for record but for them, the pass's own
/// instances included: its chunk moves each vertex to where the skin kernel put it (`super::skin`), and reads
/// which vertices by the draw's instance, the entry less the pass's base ([`CasterPlan::instance_base`], K41).
pub(super) fn caster_range_from(kind: u8, range: &Range, plan: &mut CasterPlan<'_>, data: &[BufferSlot]) {
    let c = plan.tables;
    let (first, count) = (range.first, range.count);
    let batch = range.batch as usize;
    if count == 0 || batch >= c.batch_flags.len() {
        return;
    }
    let mesh_handle = c.batch_mesh[batch];
    let mesh_row = index_of(mesh_handle) as usize;
    if mesh_row == 0 || mesh_row >= c.mesh_layout.len() {
        return;
    }
    let layout = c.mesh_layout[mesh_row];
    if mesh_vertex_layout::stride(layout).is_none() {
        return;
    }
    let mut of_mesh = 0u32;
    if mesh_vertex_layout::has_normal(layout) {
        of_mesh |= caster_key::NORMAL;
    }
    if mesh_vertex_layout::has_uv(layout) {
        of_mesh |= caster_key::UV;
    }
    if mesh_vertex_layout::has_color(layout) {
        of_mesh |= u32::from(CASTER_COLOUR);
    }
    if c.batch_flags[batch] & batch_flags::FADE != 0 {
        of_mesh |= caster_key::FADE;
    }
    let twin = if fades_with(c.batch_flags, c.batch_fade, batch) { raster::TWIN } else { 0 };
    // the streams a material's own code may read here (a caster's vertex context has no colour)
    let code_streams = c.mesh_streams.get(mesh_row).copied().unwrap_or(0)
        & (mesh_streams::TANGENT | mesh_streams::UV2);
    // the range's handedness, once for all its submeshes
    let from = (first as usize).min(c.inst_world.len());
    let to = (from + count as usize).min(c.inst_world.len());
    let mut kinds = 0u8;
    for world in &c.inst_world[from..to] {
        kinds |= if mirrors(world) {
            handed::MIRRORED
        } else {
            handed::PLAIN
        };
    }
    let index_u32 = c.mesh_index_format[mesh_row] == mesh_index_format::U32;
    let material_base = index_of(c.batch_material[batch]);
    let material_count = u32::from(c.batch_material_count[batch]).max(1);
    let submesh_first = c.batch_submesh_first[batch] as usize;
    for submesh in submesh_first..submesh_first + c.batch_submesh_count[batch] as usize {
        let (Some(&index_start), Some(&index_count), Some(&slot)) = (
            c.submesh_start.get(submesh),
            c.submesh_count.get(submesh),
            c.submesh_slot.get(submesh),
        ) else {
            continue;
        };
        if index_count == 0 {
            continue;
        }
        // no material row: a solid one that casts, as the casters stage has it
        let mut material = 0usize;
        if material_base != 0 && u32::from(slot) < material_count {
            let row = (material_base + u32::from(slot)) as usize;
            if row < c.material_flags.len() {
                material = row;
            }
        }
        // the row it is cast with, tested or solid: its shader or a plugin may move the caster or cut it
        let shader = c.material_shader.words(material);
        let coded = brings_code(&shader);
        let mut of_material = if coded { CASTER_ATTRIBUTES } else { 0 };
        let mut tested = 0u32;
        if material != 0 {
            let bits = c.material_flags[material];
            let surface = c.material_surface[material];
            if bits & material_flags::CASTS == 0
                || (surface != material_surface::OPAQUE && surface != material_surface::CUTOUT)
                || (bits & material_flags::SHADOW_MOVES != 0 && !coded)
            {
                // not a caster here: a blended surface's prepass (CM5), and a moving shadow whose code the row does
                // not name (the host's, R48)
                continue;
            }
            if bits & material_flags::DOUBLE_SIDED != 0 {
                of_material |= caster_key::DOUBLE_SIDED;
            }
            // a cutout tests its texture, or runs its own code over the white fallback's alpha
            if surface == material_surface::CUTOUT
                && (c.material_texture[material] != 0 || coded)
                && of_mesh & caster_key::UV != 0
            {
                of_material |= caster_key::CUTOUT;
                let radians = c.material_rotation[material];
                if radians != 0.0 && radians.is_finite() {
                    of_material |= u32::from(CASTER_TURN);
                }
                if c.material_surface_flags[material] & surface_flags::HASHED_ALPHA != 0 {
                    of_material |= CASTER_HASHED;
                }
                tested = material as u32;
            }
        }
        let record = DrawRecord::mesh(kind, mesh_row as u32, mesh_handle)
            .with_vertices(layout, if coded { code_streams } else { 0 }, index_u32)
            .with_indices(index_start, index_count)
            .with_instances(Instances::Packed { first, count })
            .with_shader(shader);
        let record = if data.is_empty() { record } else { record.with_data(data) };
        // and a shader that is not the built-in reads the row's own block and textures (seam S0h)
        let record = if record.shader == ShaderWords::default() {
            record
        } else {
            record.with_own(material as u32)
        };
        let variant = (of_mesh | of_material) as u16;
        let sides: [Option<u8>; 2] = if of_material & caster_key::DOUBLE_SIDED != 0 {
            // nothing is culled, so the winding does not matter
            [Some(0), None]
        } else {
            let split = if kinds == handed::PLAIN | handed::MIRRORED {
                raster::SPLIT
            } else {
                0
            };
            [
                (kinds & handed::PLAIN != 0).then_some(split),
                (kinds & handed::MIRRORED != 0).then_some(split | raster::MIRRORED),
            ]
        };
        for side in sides.into_iter().flatten() {
            // (a caster the list is full for is left out and counted there)
            plan.push(record.with_surface(tested, variant, twin | side));
        }
    }
}
