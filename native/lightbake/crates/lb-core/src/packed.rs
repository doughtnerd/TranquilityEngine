//! The packed forms used where the buffers cross as bytes (the desktop editor's Tauri commands): one scene blob, and
//! one result blob per atlas. `src/plugins/lightmaps/editor/bakeCore.ts` writes and reads the same layout.
//!
//! All words are 4 bytes, little-endian.
//!
//! **Scene blob:** a header of 10 `u32`: magic `0x314B424C` ("LBK1" in byte order), vertex count `V`, triangle count
//! `T`, material count `M`, light count `L`, environment width `EW` and height `EH`, flags (bit 0: vertex colours
//! present; bit 1: an instance section; bit 2: a material texture section), atlas-material count `A`, 0. Then, in order: positions `f32 × 3V`, normals `f32 × 3V`, uv2 `f32 × 2V`,
//! vertex colours `f32 × 4V` (only when flagged), indices `u32 × 3T`, triangles `u32 × 2T`, materials
//! `f32 × 12M`, lights `f32 × 20L`, environment `f32 × 3·EW·EH`, then `A` atlas materials, each `u32` atlas, `u32`
//! width `w`, `u32` height `h`, albedo `f32 × 4wh`, emission `f32 × 3wh`. Then, when flagged, the instance section
//! (ADR 0807 §6, [`crate::instances`]): `u32` mesh count `MC`, instance count `IC`, slot count `SC`; each mesh
//! `u32` vertex count `v`, triangle count `t`, has-UV0 (0 or 1), positions `f32 × 3v`, normals `f32 × 3v`, UV0
//! `f32 × 2v` (when it has them), indices `u32 × 3t`, slots `u32 × t`; each instance `u32` mesh, first slot, slot
//! count, then its matrix `f32 × 12`; the slot table `u32 × SC`. Then, when flagged, the material texture section:
//! `u32` count; each `u32` material, width `w`, height `h`, `f32` tiling u, v, RGBA `f32 × 4wh`. The meaning of
//! each array is in [`crate::scene`].
//!
//! **Atlas result blob:** a header of 4 `u32`: width `W`, height `H`, flags (bit 0: directional), rays traced (low 32
//! bits). Then irradiance `f32 × 3WH`, direction `f32 × 3WH` (only when directional), mask `u8 × WH`.
use crate::atlas::AtlasResult;
use crate::instances::{InstanceInput, InstancesInput, MeshInput};
use crate::scene::{BakeError, Scene, SceneInput, LIGHT_FLOATS, MATERIAL_FLOATS};

/// The scene blob's magic word.
pub const SCENE_MAGIC: u32 = 0x314B_424C;
/// Words in the scene blob's header.
pub const SCENE_HEADER_WORDS: usize = 10;

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl Reader<'_> {
    fn u32(&mut self) -> Result<u32, BakeError> {
        let b = self
            .bytes
            .get(self.at..self.at + 4)
            .ok_or(BakeError::Length("scene blob"))?;
        self.at += 4;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }
    fn words(&mut self, n: usize) -> Result<&[u8], BakeError> {
        let len = n.checked_mul(4).ok_or(BakeError::Length("scene blob"))?;
        let b = self
            .bytes
            .get(self.at..self.at + len)
            .ok_or(BakeError::Length("scene blob"))?;
        self.at += len;
        Ok(b)
    }
    fn f32s(&mut self, n: usize) -> Result<Vec<f32>, BakeError> {
        Ok(self
            .words(n)?
            .chunks_exact(4)
            .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
            .collect())
    }
    fn u32s(&mut self, n: usize) -> Result<Vec<u32>, BakeError> {
        Ok(self
            .words(n)?
            .chunks_exact(4)
            .map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]]))
            .collect())
    }
}

/// Reads a scene blob and builds the scene (with its atlas materials).
pub fn scene_from_bytes(bytes: &[u8]) -> Result<Scene, BakeError> {
    let mut r = Reader { bytes, at: 0 };
    if r.u32()? != SCENE_MAGIC {
        return Err(BakeError::Setting("scene blob magic"));
    }
    let v = r.u32()? as usize;
    let t = r.u32()? as usize;
    let m = r.u32()? as usize;
    let l = r.u32()? as usize;
    let ew = r.u32()?;
    let eh = r.u32()?;
    let flags = r.u32()?;
    let a = r.u32()? as usize;
    let _reserved = r.u32()?;
    let positions = r.f32s(v * 3)?;
    let normals = r.f32s(v * 3)?;
    let uv2 = r.f32s(v * 2)?;
    let colors = if flags & 1 != 0 {
        r.f32s(v * 4)?
    } else {
        Vec::new()
    };
    let indices = r.u32s(t * 3)?;
    let triangles = r.u32s(t * 2)?;
    let materials = r.f32s(m * MATERIAL_FLOATS)?;
    let lights = r.f32s(l * LIGHT_FLOATS)?;
    let environment = r.f32s(ew as usize * eh as usize * 3)?;
    let mut scene = Scene::new(&SceneInput {
        positions: &positions,
        normals: &normals,
        uv2: &uv2,
        indices: &indices,
        triangles: &triangles,
        vertex_colors: &colors,
        materials: &materials,
        lights: &lights,
        env_width: ew,
        env_height: eh,
        environment: &environment,
    })?;
    for _ in 0..a {
        let atlas = r.u32()?;
        let w = r.u32()?;
        let h = r.u32()?;
        let n = w as usize * h as usize;
        let albedo = r.f32s(n * 4)?;
        let emission = r.f32s(n * 3)?;
        scene.set_atlas_material(atlas, w, h, &albedo, &emission)?;
    }
    if flags & 2 != 0 {
        let mc = r.u32()? as usize;
        let ic = r.u32()? as usize;
        let sc = r.u32()? as usize;
        let mut buffers = Vec::with_capacity(mc.min(1 << 20));
        for _ in 0..mc {
            let v = r.u32()? as usize;
            let t = r.u32()? as usize;
            let has_uv0 = r.u32()? != 0;
            let positions = r.f32s(v * 3)?;
            let normals = r.f32s(v * 3)?;
            let uv0 = if has_uv0 { r.f32s(v * 2)? } else { Vec::new() };
            let indices = r.u32s(t * 3)?;
            let slots = r.u32s(t)?;
            buffers.push((positions, normals, uv0, indices, slots));
        }
        let mut instances = Vec::with_capacity(ic.min(1 << 20));
        for _ in 0..ic {
            let mesh = r.u32()?;
            let first_slot = r.u32()?;
            let slot_count = r.u32()?;
            let m = r.f32s(12)?;
            let mut matrix = [0.0; 12];
            matrix.copy_from_slice(&m);
            instances.push(InstanceInput {
                mesh,
                matrix,
                first_slot,
                slot_count,
            });
        }
        let slots = r.u32s(sc)?;
        let meshes: Vec<MeshInput> = buffers
            .iter()
            .map(|(p, n, uv0, i, s)| MeshInput {
                positions: p,
                normals: n,
                uv0,
                indices: i,
                slots: s,
            })
            .collect();
        scene.set_instances(&InstancesInput {
            meshes: &meshes,
            instances: &instances,
            slots: &slots,
        })?;
    }
    if flags & 4 != 0 {
        let n = r.u32()? as usize;
        for _ in 0..n {
            let material = r.u32()?;
            let w = r.u32()?;
            let h = r.u32()?;
            let tiling = [f32::from_bits(r.u32()?), f32::from_bits(r.u32()?)];
            let rgba = r.f32s(w as usize * h as usize * 4)?;
            scene.set_material_texture(material, w, h, tiling, &rgba)?;
        }
    }
    if r.at != bytes.len() {
        return Err(BakeError::Length("scene blob"));
    }
    Ok(scene)
}

/// One atlas material for [`scene_to_bytes`]: atlas, width, height, albedo RGBA, emission RGB.
pub type AtlasMaterialInput<'a> = (u32, u32, u32, &'a [f32], &'a [f32]);

/// One material texture for [`scene_to_bytes_with`]: material, width, height, tiling, RGBA.
pub type MaterialTextureInput<'a> = (u32, u32, u32, [f32; 2], &'a [f32]);

/// Writes a scene blob (the inverse of [`scene_from_bytes`]; the TypeScript side has its own writer).
pub fn scene_to_bytes(input: &SceneInput, atlas_materials: &[AtlasMaterialInput]) -> Vec<u8> {
    scene_to_bytes_with(input, atlas_materials, None, &[])
}

/// Writes a scene blob with instanced geometry and material textures.
pub fn scene_to_bytes_with(
    input: &SceneInput,
    atlas_materials: &[AtlasMaterialInput],
    instances: Option<&InstancesInput>,
    textures: &[MaterialTextureInput],
) -> Vec<u8> {
    let mut out = Vec::new();
    let mut put = |w: u32| out.extend_from_slice(&w.to_le_bytes());
    put(SCENE_MAGIC);
    put((input.positions.len() / 3) as u32);
    put((input.indices.len() / 3) as u32);
    put((input.materials.len() / MATERIAL_FLOATS) as u32);
    put((input.lights.len() / LIGHT_FLOATS) as u32);
    put(input.env_width);
    put(input.env_height);
    put(u32::from(!input.vertex_colors.is_empty())
        | if instances.is_some() { 2 } else { 0 }
        | if textures.is_empty() { 0 } else { 4 });
    put(atlas_materials.len() as u32);
    put(0);
    let fs = |out: &mut Vec<u8>, d: &[f32]| {
        d.iter()
            .for_each(|v| out.extend_from_slice(&v.to_le_bytes()))
    };
    let us = |out: &mut Vec<u8>, d: &[u32]| {
        d.iter()
            .for_each(|v| out.extend_from_slice(&v.to_le_bytes()))
    };
    fs(&mut out, input.positions);
    fs(&mut out, input.normals);
    fs(&mut out, input.uv2);
    fs(&mut out, input.vertex_colors);
    us(&mut out, input.indices);
    us(&mut out, input.triangles);
    fs(&mut out, input.materials);
    fs(&mut out, input.lights);
    fs(&mut out, input.environment);
    for &(atlas, w, h, albedo, emission) in atlas_materials {
        us(&mut out, &[atlas, w, h]);
        fs(&mut out, albedo);
        fs(&mut out, emission);
    }
    if let Some(i) = instances {
        us(
            &mut out,
            &[
                i.meshes.len() as u32,
                i.instances.len() as u32,
                i.slots.len() as u32,
            ],
        );
        for m in i.meshes {
            let has_uv0 = !m.uv0.is_empty();
            us(
                &mut out,
                &[
                    (m.positions.len() / 3) as u32,
                    (m.indices.len() / 3) as u32,
                    has_uv0 as u32,
                ],
            );
            fs(&mut out, m.positions);
            fs(&mut out, m.normals);
            fs(&mut out, m.uv0);
            us(&mut out, m.indices);
            us(&mut out, m.slots);
        }
        for inst in i.instances {
            us(&mut out, &[inst.mesh, inst.first_slot, inst.slot_count]);
            fs(&mut out, &inst.matrix);
        }
        us(&mut out, i.slots);
    }
    if !textures.is_empty() {
        us(&mut out, &[textures.len() as u32]);
        for &(material, w, h, tiling, rgba) in textures {
            us(&mut out, &[material, w, h]);
            fs(&mut out, &tiling);
            fs(&mut out, rgba);
        }
    }
    out
}

/// Writes an atlas result blob.
pub fn atlas_result_to_bytes(r: &AtlasResult) -> Vec<u8> {
    let n = r.width as usize * r.height as usize;
    let dir_len = r.direction.as_ref().map_or(0, |d| d.len());
    let mut out = Vec::with_capacity(16 + (r.irradiance.len() + dir_len) * 4 + n);
    for w in [
        r.width,
        r.height,
        r.direction.is_some() as u32,
        r.rays as u32,
    ] {
        out.extend_from_slice(&w.to_le_bytes());
    }
    r.irradiance
        .iter()
        .for_each(|v| out.extend_from_slice(&v.to_le_bytes()));
    if let Some(d) = &r.direction {
        d.iter()
            .for_each(|v| out.extend_from_slice(&v.to_le_bytes()));
    }
    out.extend_from_slice(&r.mask);
    out
}

/// Writes floats as little-endian bytes (probe results).
pub fn f32s_to_bytes(values: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(values.len() * 4);
    values
        .iter()
        .for_each(|v| out.extend_from_slice(&v.to_le_bytes()));
    out
}
