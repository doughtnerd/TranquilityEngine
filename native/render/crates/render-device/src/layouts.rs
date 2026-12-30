//! What the bindings of a layout, and of all the layouts of a pipeline together, are held to by name ([`LayoutRule`]):
//! who may write what, which texture a shader can write, and how many textures and storage buffers one stage sees of
//! what the device allows ([`Caps::max_sampled_textures`], [`Caps::max_storage_textures`],
//! [`Caps::max_storage_buffers`]). Every backend asks it before the platform is asked:
//! a browser answers a layout past its limits as if it were one, and fails each pipeline made with it.

use crate::textures::rules;
use crate::{shader_stage, BindGroupLayoutEntry, BindingType, Caps, TextureViewDimension};

rules! {
    /// The rule a bind-group layout's entries broke, or the entries of all of a pipeline's layouts.
    LayoutRule {
        StorageVisibility => "a read-write storage buffer or a storage texture is not seen from the vertex stage",
        StorageTextureDimension => "a storage texture is bound as 2D, 2D array or 3D, not as a cube",
        StorageTextureFormat => "a storage texture has a format its device's shaders can write (r8unorm: with texture-formats-tier1)",
        StageTextures => "a stage sees at most maxSampledTexturesPerShaderStage sampled textures",
        StageStorageTextures => "a stage sees at most maxStorageTexturesPerShaderStage storage textures",
        StageStorageBuffers => "a stage sees at most maxStorageBuffersPerShaderStage storage buffers",
    }
}

/// Whether WebGPU lets a binding of type `ty` be seen from the stages `visibility` (bits of [`shader_stage`]): a
/// read-only storage buffer from any stage; **a read-write one and a storage texture from the fragment and compute
/// stages only**, never the vertex stage (`createBindGroupLayout`'s validation). Every other type is seen from any stage.
/// A backend refuses a layout that fails it ([`crate::DeviceError::BadDescriptor`]) before the platform is asked.
pub const fn storage_binding_valid(ty: &BindingType, visibility: u32) -> bool {
    match ty {
        BindingType::StorageBuffer {
            read_only: false, ..
        }
        | BindingType::StorageTexture { .. } => visibility & shader_stage::VERTEX == 0,
        _ => true,
    }
}

/// Whether each of `entries` is one a layout can hold, and [`stages_check`] of them.
pub fn layout_check(entries: &[BindGroupLayoutEntry], caps: &Caps) -> Result<(), LayoutRule> {
    for entry in entries {
        if !storage_binding_valid(&entry.ty, entry.visibility) {
            return Err(LayoutRule::StorageVisibility);
        }
        if let BindingType::StorageTexture { format, dimension } = entry.ty {
            if matches!(
                dimension,
                TextureViewDimension::Cube | TextureViewDimension::CubeArray
            ) {
                return Err(LayoutRule::StorageTextureDimension);
            }
            if !format.stores_on(caps) {
                return Err(LayoutRule::StorageTextureFormat);
            }
        }
    }
    stages_check(entries.iter(), caps)
}

/// Whether each stage sees no more sampled and storage textures and storage buffers among `entries` (a layout's, or those of all of a
/// pipeline's layouts) than a device of `caps` allows.
pub fn stages_check<'a>(
    entries: impl Iterator<Item = &'a BindGroupLayoutEntry> + Clone,
    caps: &Caps,
) -> Result<(), LayoutRule> {
    for stage in [
        shader_stage::VERTEX,
        shader_stage::FRAGMENT,
        shader_stage::COMPUTE,
    ] {
        let (mut sampled, mut stored, mut buffers) = (0, 0, 0);
        for entry in entries.clone().filter(|entry| entry.visibility & stage != 0) {
            match entry.ty {
                BindingType::Texture { .. } => sampled += 1,
                BindingType::StorageTexture { .. } => stored += 1,
                BindingType::StorageBuffer { .. } => buffers += 1,
                _ => {}
            }
        }
        if sampled > caps.max_sampled_textures {
            return Err(LayoutRule::StageTextures);
        }
        if stored > caps.max_storage_textures {
            return Err(LayoutRule::StageStorageTextures);
        }
        if buffers > caps.max_storage_buffers {
            return Err(LayoutRule::StageStorageBuffers);
        }
    }
    Ok(())
}
