//! Bind group layouts from one source of truth (`api-and-models.md` section 6.5, `architecture.md` "Bind groups and
//! limits"; task D2).
//!
//! A [`Layout`] is a table of [`BindingDecl`]s: group, binding, the WGSL variable's name, what it holds
//! ([`BindingType`], the same shape as `render-device`'s), which stages see it, and the feature that declares it
//! (`None`: every variant). From that one table come
//!
//! - the WGSL declarations ([`Layout::wgsl`]): one `@group(g) @binding(b) var...` line a binding, a conditional one
//!   inside `#ifdef <feature>` ... `#endif`, the variable's WGSL type derived from its [`BindingType`] (a buffer names
//!   its struct); the composer includes it as a module, so no template writes a binding line by hand;
//! - a variant's layout entries ([`Layout::entries`]), the bindings the variant declares, which the core's bind group
//!   layout is made of (`render_device::BindGroupLayoutEntry` field for field);
//! - the count of each kind of binding a stage sees ([`Layout::stage_counts`]), checked against the floor
//!   ([`Limits::FLOOR`], WebGPU's defaults): a variant over it is an error at build time, never a feature dropped at
//!   run time.
//!
//! The variable names and struct names a layout uses are a chunk's outputs and inputs (`crate::chunk`), so a template
//! that reads `material` gets the declaration with it.

use alloc::string::String;
use core::fmt::Write;

/// Stage bits of [`BindingDecl::visibility`]: WebGPU's `GPUShaderStage` values (`render_device::shader_stage`'s).
pub mod stage {
    pub const VERTEX: u32 = 1;
    pub const FRAGMENT: u32 = 2;
    pub const COMPUTE: u32 = 4;
}

/// How a sampler filters.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SamplerKind {
    Filtering,
    NonFiltering,
    Comparison,
}

/// What a texture's texels are read as.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SampleType {
    Float { filterable: bool },
    Depth,
    Uint,
    Sint,
}

/// A texture view's dimension.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Dimension {
    D2,
    D2Array,
    Cube,
    CubeArray,
    D3,
}

/// What one binding holds (`render_device::BindingType`'s shape; a buffer also names the WGSL struct it holds).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum BindingType {
    /// `var<uniform> name: <ty>`.
    Uniform { ty: &'static str, min_size: u64 },
    /// `var<storage, read> name: <ty>` (or `read_write`).
    Storage {
        ty: &'static str,
        read_only: bool,
        min_size: u64,
    },
    /// `sampler` or `sampler_comparison`.
    Sampler(SamplerKind),
    /// A sampled texture; its WGSL type follows from these.
    Texture {
        sample: SampleType,
        dimension: Dimension,
        multisampled: bool,
    },
}

/// One binding of a layout.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BindingDecl {
    pub group: u32,
    pub binding: u32,
    /// The WGSL variable's name.
    pub name: &'static str,
    pub ty: BindingType,
    /// Bits of [`stage`].
    pub visibility: u32,
    /// The feature that declares it; `None` for every variant.
    pub feature: Option<&'static str>,
}

/// One entry of a variant's bind group layout (`render_device::BindGroupLayoutEntry` field for field, with the
/// group it belongs to).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LayoutEntry {
    pub group: u32,
    pub binding: u32,
    pub visibility: u32,
    pub ty: BindingType,
}

/// Per-stage binding limits (WebGPU's names).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    pub max_bind_groups: u32,
    pub max_uniform_buffers_per_shader_stage: u32,
    pub max_storage_buffers_per_shader_stage: u32,
    pub max_sampled_textures_per_shader_stage: u32,
    pub max_samplers_per_shader_stage: u32,
}

impl Limits {
    /// WebGPU's defaults, the design's floor (`architecture.md`: 4 groups, 8 storage buffers, 16 sampled textures and
    /// 16 samplers a stage; 12 uniform buffers a stage).
    pub const FLOOR: Limits = Limits {
        max_bind_groups: 4,
        max_uniform_buffers_per_shader_stage: 12,
        max_storage_buffers_per_shader_stage: 8,
        max_sampled_textures_per_shader_stage: 16,
        max_samplers_per_shader_stage: 16,
    };
}

/// How many of each kind of binding one stage sees.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct StageCounts {
    pub uniform_buffers: u32,
    pub storage_buffers: u32,
    pub sampled_textures: u32,
    pub samplers: u32,
}

/// Why a layout, or a variant of it, is refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LayoutError {
    /// Two bindings with the same group and binding number.
    DuplicateBinding { group: u32, binding: u32 },
    /// Two bindings with the same variable name.
    DuplicateName(&'static str),
    /// A group past the floor's four.
    GroupTooHigh { name: &'static str, group: u32 },
    /// A binding no stage sees.
    NoStage(&'static str),
    /// A variable or struct name that is not a WGSL identifier, or a feature that is not a define name.
    BadName(&'static str),
    /// A variant whose `stage` sees more of `what` than `limit`.
    OverLimit {
        stage: u32,
        what: &'static str,
        count: u32,
        limit: u32,
    },
}

impl core::fmt::Display for LayoutError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match *self {
            LayoutError::DuplicateBinding { group, binding } => {
                write!(f, "@group({group}) @binding({binding}) is declared twice")
            }
            LayoutError::DuplicateName(name) => write!(f, "`{name}` is bound twice"),
            LayoutError::GroupTooHigh { name, group } => {
                write!(f, "`{name}` is in group {group}, past the floor's 4 groups")
            }
            LayoutError::NoStage(name) => write!(f, "`{name}` is visible to no stage"),
            LayoutError::BadName(name) => write!(f, "`{name}` is not a valid name"),
            LayoutError::OverLimit {
                stage,
                what,
                count,
                limit,
            } => write!(
                f,
                "stage {stage} sees {count} {what}, past the limit of {limit}"
            ),
        }
    }
}

/// A shader's bindings: the one table its declarations, layout entries and counts come from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Layout {
    bindings: &'static [BindingDecl],
}

impl Layout {
    /// The layout of `bindings`, checked: no group and binding twice, no name twice, groups under the floor's four,
    /// every binding seen by a stage, every name an identifier.
    pub fn new(bindings: &'static [BindingDecl]) -> Result<Self, LayoutError> {
        for (i, b) in bindings.iter().enumerate() {
            if !is_identifier(b.name) {
                return Err(LayoutError::BadName(b.name));
            }
            if let BindingType::Uniform { ty, .. } | BindingType::Storage { ty, .. } = b.ty {
                if !is_type_name(ty) {
                    return Err(LayoutError::BadName(ty));
                }
            }
            if let Some(feature) = b.feature {
                if !crate::key::is_define_name(feature) {
                    return Err(LayoutError::BadName(feature));
                }
            }
            if b.group >= Limits::FLOOR.max_bind_groups {
                return Err(LayoutError::GroupTooHigh {
                    name: b.name,
                    group: b.group,
                });
            }
            if b.visibility & (stage::VERTEX | stage::FRAGMENT | stage::COMPUTE) == 0 {
                return Err(LayoutError::NoStage(b.name));
            }
            for earlier in &bindings[..i] {
                if earlier.group == b.group && earlier.binding == b.binding {
                    return Err(LayoutError::DuplicateBinding {
                        group: b.group,
                        binding: b.binding,
                    });
                }
                if earlier.name == b.name {
                    return Err(LayoutError::DuplicateName(b.name));
                }
            }
        }
        Ok(Layout { bindings })
    }

    /// The table.
    pub const fn bindings(&self) -> &'static [BindingDecl] {
        self.bindings
    }

    /// The WGSL declarations: one line a binding in table order, a conditional one between `#ifdef <feature>` and
    /// `#endif`. Deterministic: the same table gives the same bytes.
    pub fn wgsl(&self) -> String {
        let mut out = String::new();
        out.push_str("// The bindings, written by the composer from the shader's layout table (render_shader::layout).\n");
        for b in self.bindings {
            if let Some(feature) = b.feature {
                let _ = writeln!(out, "#ifdef {feature}");
            }
            let _ = write!(out, "@group({}) @binding({}) var", b.group, b.binding);
            match b.ty {
                BindingType::Uniform { ty, .. } => {
                    let _ = write!(out, "<uniform> {}: {ty}", b.name);
                }
                BindingType::Storage { ty, read_only, .. } => {
                    let access = if read_only { "read" } else { "read_write" };
                    let _ = write!(out, "<storage, {access}> {}: {ty}", b.name);
                }
                BindingType::Sampler(kind) => {
                    let ty = if kind == SamplerKind::Comparison {
                        "sampler_comparison"
                    } else {
                        "sampler"
                    };
                    let _ = write!(out, " {}: {ty}", b.name);
                }
                BindingType::Texture {
                    sample,
                    dimension,
                    multisampled,
                } => {
                    let _ = write!(out, " {}: ", b.name);
                    texture_type(&mut out, sample, dimension, multisampled);
                }
            }
            out.push_str(";\n");
            if b.feature.is_some() {
                out.push_str("#endif\n");
            }
        }
        out
    }

    /// The entries a variant declares, in table order: every binding whose feature is on (`has(feature)`) or that has
    /// none.
    pub fn entries<'s, F: Fn(&str) -> bool + 's>(
        &'s self,
        has: F,
    ) -> impl Iterator<Item = LayoutEntry> + 's {
        self.bindings
            .iter()
            .filter(move |b| b.feature.is_none_or(&has))
            .map(|b| LayoutEntry {
                group: b.group,
                binding: b.binding,
                visibility: b.visibility,
                ty: b.ty,
            })
    }

    /// What stage `stage` (one bit of [`stage`]) sees of a variant.
    pub fn stage_counts<F: Fn(&str) -> bool>(&self, stage: u32, has: F) -> StageCounts {
        let mut counts = StageCounts::default();
        for entry in self.entries(has).filter(|e| e.visibility & stage != 0) {
            match entry.ty {
                BindingType::Uniform { .. } => counts.uniform_buffers += 1,
                BindingType::Storage { .. } => counts.storage_buffers += 1,
                BindingType::Texture { .. } => counts.sampled_textures += 1,
                BindingType::Sampler(_) => counts.samplers += 1,
            }
        }
        counts
    }

    /// Checks a variant against `limits`, stage by stage: the first count over its limit.
    pub fn check_limits<F: Fn(&str) -> bool>(
        &self,
        limits: &Limits,
        has: F,
    ) -> Result<(), LayoutError> {
        for s in [stage::VERTEX, stage::FRAGMENT, stage::COMPUTE] {
            let c = self.stage_counts(s, &has);
            for (what, count, limit) in [
                (
                    "uniform buffers",
                    c.uniform_buffers,
                    limits.max_uniform_buffers_per_shader_stage,
                ),
                (
                    "storage buffers",
                    c.storage_buffers,
                    limits.max_storage_buffers_per_shader_stage,
                ),
                (
                    "sampled textures",
                    c.sampled_textures,
                    limits.max_sampled_textures_per_shader_stage,
                ),
                ("samplers", c.samplers, limits.max_samplers_per_shader_stage),
            ] {
                if count > limit {
                    return Err(LayoutError::OverLimit {
                        stage: s,
                        what,
                        count,
                        limit,
                    });
                }
            }
        }
        Ok(())
    }

    /// The struct names the buffers hold (what the declarations need from a chunk), in table order, each once.
    pub fn struct_names(&self) -> impl Iterator<Item = &'static str> + '_ {
        self.bindings.iter().enumerate().filter_map(|(i, b)| {
            let ty = match b.ty {
                BindingType::Uniform { ty, .. } | BindingType::Storage { ty, .. } => ty,
                _ => return None,
            };
            let name = struct_of(ty);
            let first = !self.bindings[..i].iter().any(|e| match e.ty {
                BindingType::Uniform { ty, .. } | BindingType::Storage { ty, .. } => {
                    struct_of(ty) == name
                }
                _ => false,
            });
            (first && is_identifier(name) && !is_builtin_type(name)).then_some(name)
        })
    }
}

/// The struct a buffer type names: `array<Light>` → `Light`, `View` → `View`.
fn struct_of(ty: &str) -> &str {
    let inner = ty
        .strip_prefix("array<")
        .and_then(|t| t.strip_suffix('>'))
        .unwrap_or(ty);
    inner.split(',').next().unwrap_or(inner).trim()
}

fn is_builtin_type(name: &str) -> bool {
    matches!(
        name,
        "f32"
            | "u32"
            | "i32"
            | "f16"
            | "bool"
            | "vec2f"
            | "vec3f"
            | "vec4f"
            | "vec4u"
            | "vec4i"
            | "mat4x4f"
    )
}

fn texture_type(out: &mut String, sample: SampleType, dimension: Dimension, multisampled: bool) {
    let dim = match dimension {
        Dimension::D2 => "2d",
        Dimension::D2Array => "2d_array",
        Dimension::Cube => "cube",
        Dimension::CubeArray => "cube_array",
        Dimension::D3 => "3d",
    };
    match sample {
        SampleType::Depth => {
            let ms = if multisampled { "multisampled_" } else { "" };
            let _ = write!(out, "texture_depth_{ms}{dim}");
        }
        _ => {
            let scalar = match sample {
                SampleType::Uint => "u32",
                SampleType::Sint => "i32",
                _ => "f32",
            };
            let ms = if multisampled { "multisampled_" } else { "" };
            let _ = write!(out, "texture_{ms}{dim}<{scalar}>");
        }
    }
}

/// A WGSL identifier as the composer writes them: a letter, then letters, digits and `_`, not starting `__`.
pub(crate) fn is_identifier(name: &str) -> bool {
    let mut bytes = name.bytes();
    bytes
        .next()
        .is_some_and(|b| b.is_ascii_alphabetic() || b == b'_')
        && !name.starts_with("__")
        && name != "_"
        && bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

/// A buffer's type: an identifier, or `array<Identifier>`.
fn is_type_name(ty: &str) -> bool {
    let inner = struct_of(ty);
    is_identifier(inner)
        && (ty == inner || (ty.starts_with("array<") && ty.len() == inner.len() + "array<>".len()))
}
