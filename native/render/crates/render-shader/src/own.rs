//! What an owner of code (a registered material shader, a plugin) brings beside its code: **values** of its own in the
//! material's block and **textures** of its own in the material's slots (task D5a, ruling R122; `layouts.md` section
//! 16). The composer writes their declarations, so no contribution writes a binding of its own.
//!
//! - **Values.** [`Own::fields`] are the members of the owner's struct, laid out by WGSL's uniform rules
//!   ([`layout`]) from byte [`Own::offset`] of the material's one block (`geometry::bind::MATERIAL_VALUES`). Code
//!   reads `plugin.<owner>.<field>`. WebGPU lets an entry point use one variable a binding, so every owner a variant
//!   selects is a member of the one `var<uniform> plugin`, each at its own offset.
//! - **Textures.** [`Own::textures`] each hold one of the material's own slots (4 to 11,
//!   `geometry::bind::own_texture`). Code reads `<owner>_<name>` (a `texture_2d<f32>`) and `<owner>_<name>_sampler`.
//!   The sampler is the row's bits of that slot, as for a slot a resolver takes.
//!
//! In both names a `-` of the owner is a `_`, as in its slots' functions. An owner's place is its record's: the
//! composer gives none out, it refuses two that meet ([`declare`]).

use alloc::string::String;
use alloc::vec::Vec;
use core::fmt::Write;

use crate::fill::{function_owner, Contribution};
use crate::geometry::bind;
use crate::layout::is_identifier;

/// The type of a value: `slots.ts`' `UniformType`, in its order (the record's `TYPE` word is the index).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum ValueType {
    F32 = 0,
    I32 = 1,
    U32 = 2,
    Vec2f = 3,
    Vec3f = 4,
    Vec4f = 5,
    Vec2i = 6,
    Vec4i = 7,
    Vec4u = 8,
    Mat3x3f = 9,
    Mat4x4f = 10,
}

/// Every value type, by its number.
pub const VALUE_TYPES: [ValueType; 11] = [
    ValueType::F32,
    ValueType::I32,
    ValueType::U32,
    ValueType::Vec2f,
    ValueType::Vec3f,
    ValueType::Vec4f,
    ValueType::Vec2i,
    ValueType::Vec4i,
    ValueType::Vec4u,
    ValueType::Mat3x3f,
    ValueType::Mat4x4f,
];

impl ValueType {
    /// Its WGSL name, its alignment and its size in bytes (WGSL's `AlignOf` and `SizeOf`).
    pub const fn wgsl(self) -> (&'static str, u32, u32) {
        match self {
            ValueType::F32 => ("f32", 4, 4),
            ValueType::I32 => ("i32", 4, 4),
            ValueType::U32 => ("u32", 4, 4),
            ValueType::Vec2f => ("vec2f", 8, 8),
            ValueType::Vec3f => ("vec3f", 16, 12),
            ValueType::Vec4f => ("vec4f", 16, 16),
            ValueType::Vec2i => ("vec2i", 8, 8),
            ValueType::Vec4i => ("vec4i", 16, 16),
            ValueType::Vec4u => ("vec4u", 16, 16),
            ValueType::Mat3x3f => ("mat3x3f", 16, 48),
            ValueType::Mat4x4f => ("mat4x4f", 16, 64),
        }
    }
}

/// One value of an owner's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Field<'a> {
    pub name: &'a str,
    pub ty: ValueType,
}

/// One texture of an owner's: a `texture_2d<f32>` in the material's own slot `slot`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OwnTexture<'a> {
    pub name: &'a str,
    pub slot: u32,
}

/// An owner's values and textures.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Own<'a> {
    /// The byte of the material's block the values start at, a multiple of [`OFFSET_STEP`]; 0 with none.
    pub offset: u32,
    pub fields: &'a [Field<'a>],
    pub textures: &'a [OwnTexture<'a>],
}

/// What an owner's offset is a multiple of: WGSL's rule for a struct inside a uniform struct.
pub const OFFSET_STEP: u32 = 16;

impl Own<'static> {
    /// Nothing of its own.
    pub const NONE: Own<'static> = Own {
        offset: 0,
        fields: &[],
        textures: &[],
    };
}

impl Own<'_> {
    pub fn is_empty(&self) -> bool {
        self.fields.is_empty() && self.textures.is_empty()
    }

    /// The bytes its values take, a multiple of [`OFFSET_STEP`]; 0 with none.
    pub fn bytes(&self) -> u32 {
        layout(self.fields.iter().map(|field| field.ty), |_| {})
    }
}

/// Lays `types` out as the members of a struct in a uniform block (each at the next multiple of its alignment),
/// calling `each` with a member's offset; the bytes they take, up to the next multiple of [`OFFSET_STEP`].
pub fn layout(types: impl Iterator<Item = ValueType>, mut each: impl FnMut(u32)) -> u32 {
    let mut end = 0u32;
    for ty in types {
        let (_, align, size) = ty.wgsl();
        let at = end.next_multiple_of(align);
        each(at);
        end = at + size;
    }
    end.next_multiple_of(OFFSET_STEP)
}

/// Why the values and textures of a variant's owners are not declared.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OwnError {
    /// A field's or a texture's name that is no identifier, or that the owner has twice.
    BadName { owner: String, name: String },
    /// Values off a multiple of [`OFFSET_STEP`] or past the block's `bind::OWN_VALUES_BYTES_MOST` bytes.
    BadRange { owner: String, offset: u32, bytes: u32 },
    /// A texture in a slot a material does not have.
    BadSlot { owner: String, name: String, slot: u32 },
    /// Two owners with one name, bytes of the block that meet, or one texture slot: `what` says which.
    Meet {
        owner: String,
        other: String,
        what: &'static str,
    },
    /// Code of `owner`'s declares binding `binding` of group 1 itself, which the composer declares for `other`.
    Declared {
        owner: String,
        other: String,
        binding: u32,
    },
}

impl core::fmt::Display for OwnError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            OwnError::BadName { owner, name } => write!(
                f,
                "{owner}: `{name}` cannot name a value or a texture of its own (an identifier, once an owner)"
            ),
            OwnError::BadRange {
                owner,
                offset,
                bytes,
            } => write!(
                f,
                "{owner}: its {bytes} bytes of values at byte {offset} are no place in the material's block (a multiple of {OFFSET_STEP}, {} bytes)",
                bind::OWN_VALUES_BYTES_MOST
            ),
            OwnError::BadSlot { owner, name, slot } => write!(
                f,
                "{owner}: its texture `{name}` is in slot {slot}, which is none of a material's own ({} to {})",
                bind::OWN_TEXTURE_FIRST,
                bind::OWN_TEXTURE_FIRST + bind::OWN_TEXTURES as u32 - 1
            ),
            OwnError::Meet { owner, other, what } => {
                write!(f, "{owner} and {other} have the same {what} of the material")
            }
            OwnError::Declared {
                owner,
                other,
                binding,
            } => write!(
                f,
                "{owner} declares binding {binding} of group 1 in its own code, where {other}'s values or textures are declared (declare them with the registration)"
            ),
        }
    }
}

/// Checks one owner's values and textures alone (the names, the range, the slots).
pub fn check(owner: &str, own: &Own<'_>) -> Result<(), OwnError> {
    let names = own
        .fields
        .iter()
        .map(|field| field.name)
        .chain(own.textures.iter().map(|texture| texture.name));
    for (at, name) in names.clone().enumerate() {
        if !is_identifier(name) || names.clone().take(at).any(|before| before == name) {
            return Err(OwnError::BadName {
                owner: String::from(owner),
                name: String::from(name),
            });
        }
    }
    let bytes = own.bytes();
    if own.offset % OFFSET_STEP != 0
        || own
            .offset
            .checked_add(bytes)
            .is_none_or(|end| end > bind::OWN_VALUES_BYTES_MOST)
    {
        return Err(OwnError::BadRange {
            owner: String::from(owner),
            offset: own.offset,
            bytes,
        });
    }
    let slots = bind::OWN_TEXTURE_FIRST..bind::OWN_TEXTURE_FIRST + bind::OWN_TEXTURES as u32;
    for (at, texture) in own.textures.iter().enumerate() {
        if !slots.contains(&texture.slot) {
            return Err(OwnError::BadSlot {
                owner: String::from(owner),
                name: String::from(texture.name),
                slot: texture.slot,
            });
        }
        if own.textures[..at].iter().any(|before| before.slot == texture.slot) {
            return Err(OwnError::Meet {
                owner: String::from(owner),
                other: String::from(owner),
                what: "texture slot",
            });
        }
    }
    Ok(())
}

/// The declarations of `owners` (each with its owner's name), and nothing for none: the owners' structs, the one
/// block that holds them, their textures and samplers. `code` is every selected contribution.
pub(crate) fn declare(
    owners: &[(&str, Own<'_>)],
    code: &[Contribution<'_>],
) -> Result<String, OwnError> {
    let mut out = String::new();
    if owners.is_empty() {
        return Ok(out);
    }
    for (at, (owner, own)) in owners.iter().enumerate() {
        check(owner, own)?;
        for (other, before) in &owners[..at] {
            let meet = |what| OwnError::Meet {
                owner: String::from(*owner),
                other: String::from(*other),
                what,
            };
            if function_owner(owner).eq(function_owner(other)) {
                return Err(meet("name"));
            }
            let (bytes, others) = (own.bytes(), before.bytes());
            if bytes != 0
                && others != 0
                && own.offset < before.offset + others
                && before.offset < own.offset + bytes
            {
                return Err(meet("bytes"));
            }
            if own
                .textures
                .iter()
                .any(|texture| before.textures.iter().any(|taken| taken.slot == texture.slot))
            {
                return Err(meet("texture slot"));
            }
        }
    }
    for contribution in code {
        for binding in group_1_bindings(contribution.wgsl) {
            let held = owners.iter().find(|(_, own)| {
                (binding == bind::MATERIAL_VALUES && !own.fields.is_empty())
                    || own.textures.iter().any(|texture| {
                        binding == bind::own_texture(texture.slot)
                            || binding == bind::own_sampler(texture.slot)
                    })
            });
            if let Some((other, _)) = held {
                return Err(OwnError::Declared {
                    owner: String::from(contribution.owner),
                    other: String::from(*other),
                    binding,
                });
            }
        }
    }

    let mut valued: Vec<(String, &Own<'_>)> = owners
        .iter()
        .filter(|(_, own)| !own.fields.is_empty())
        .map(|(owner, own)| (function_owner(owner).collect(), own))
        .collect();
    valued.sort_by_key(|(_, own)| own.offset);
    for (owner, own) in &valued {
        let _ = writeln!(out, "struct plugin_{owner} {{");
        for field in own.fields {
            let _ = writeln!(out, "    {}: {},", field.name, field.ty.wgsl().0);
        }
        out.push_str("}\n");
    }
    if let Some((_, first)) = valued.first() {
        // a member's `@size` carries the next one to its own offset
        out.push_str("struct plugin_values {\n");
        if first.offset != 0 {
            let _ = writeln!(out, "    @size({}) before_: vec4f,", first.offset);
        }
        for (at, (owner, own)) in valued.iter().enumerate() {
            let end = valued
                .get(at + 1)
                .map_or(own.offset + own.bytes(), |next| next.1.offset);
            let _ = writeln!(
                out,
                "    @align(16) @size({}) {owner}: plugin_{owner},",
                end - own.offset
            );
        }
        let _ = writeln!(
            out,
            "}}\n@group({}) @binding({}) var<uniform> plugin: plugin_values;",
            bind::GROUP_MATERIAL,
            bind::MATERIAL_VALUES
        );
    }
    for (owner, own) in owners {
        let owner: String = function_owner(owner).collect();
        for texture in own.textures {
            let _ = writeln!(
                out,
                "@group({group}) @binding({}) var {owner}_{name}: texture_2d<f32>;\n@group({group}) @binding({}) var {owner}_{name}_sampler: sampler;",
                bind::own_texture(texture.slot),
                bind::own_sampler(texture.slot),
                group = bind::GROUP_MATERIAL,
                name = texture.name,
            );
        }
    }
    Ok(out)
}

/// The binding numbers `text` declares in group 1, comments skipped (`@group(1) @binding(n)`, in either order).
pub(crate) fn group_1_bindings(text: &str) -> impl Iterator<Item = u32> + '_ {
    text.lines().filter_map(|line| {
        let code = line.split("//").next().unwrap_or("");
        let number = |name: &str| -> Option<u32> {
            let rest = code.split(name).nth(1)?.trim_start().strip_prefix('(')?;
            rest.split(')').next()?.trim().trim_end_matches('u').parse().ok()
        };
        (number("@group") == Some(bind::GROUP_MATERIAL))
            .then(|| number("@binding"))
            .flatten()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_are_laid_out_by_wgsls_uniform_rules() {
        let mut at = Vec::new();
        let types = [
            ValueType::F32,
            ValueType::Vec3f,
            ValueType::F32,
            ValueType::Vec2f,
            ValueType::Mat3x3f,
            ValueType::U32,
        ];
        // the f32 after a vec3f takes the vector's last four bytes
        assert_eq!(layout(types.into_iter(), |offset| at.push(offset)), 112);
        assert_eq!(at, [0, 16, 28, 32, 48, 96]);
        assert_eq!(layout(core::iter::empty(), |_| {}), 0);
    }

    #[test]
    fn a_binding_a_text_declares_is_read_whatever_its_spacing() {
        let text = "@group(1) @binding(9) var<uniform> a: A;\n  @binding( 20 )@group(1) var b: texture_2d<f32>;\n// @group(1) @binding(21) var c: sampler;\n@group(2) @binding(9) var<storage> d: D;";
        assert_eq!(group_1_bindings(text).collect::<Vec<_>>(), [9, 20]);
    }
}
