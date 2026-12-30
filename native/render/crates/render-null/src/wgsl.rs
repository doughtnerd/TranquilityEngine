//! What a shader module's entry points take and give, and the rules a pipeline is held to between its stages, its
//! layouts, its vertex buffers and its targets ("validating GPUProgrammableStage", "validating shader binding",
//! "validating inter-stage interfaces" and what follows from them).
//!
//! naga reads and validates the text when its module is made, as a browser compiles it. A binding counts as used where
//! naga's analysis finds a use of it from the entry point: one an entry point's code names and does nothing with (`_ =
//! name;`) is not seen, which is laxer than WebGPU. A text with no entry point at all (a test that is not about its
//! shader gives a comment) is taken as right.

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use naga::valid::{Capabilities, FunctionInfo, ValidationFlags, Validator};
use naga::{
    AddressSpace, Binding, BuiltIn, GlobalVariable, Handle, ImageClass, ImageDimension,
    Interpolation, Sampling, ScalarKind, ShaderStage, StorageAccess, StorageFormat, Type,
    TypeInner,
};
use render_device::format::FormatKind;
use render_device::{
    shader_stage, BindGroupLayoutEntry, BindingType, BlendFactor, ComputePipelineDesc,
    RenderPipelineDesc, SamplerBinding, TextureFormat, TextureSampleType, TextureViewDimension,
    Topology, VertexFormat,
};

use crate::bind::SharedLayout;
use crate::rules::{limits, must, Rule};

/// The fragment stage's built-in inputs that take the place of a variable between the stages.
const fn counted(built_in: BuiltIn) -> bool {
    matches!(
        built_in,
        BuiltIn::FrontFacing
            | BuiltIn::SampleIndex
            | BuiltIn::SampleMask
            | BuiltIn::PrimitiveIndex
            | BuiltIn::SubgroupInvocationId
            | BuiltIn::SubgroupSize
    )
}

/// Why a pipeline is refused: the rule it broke, and at what (a stage's binding, a location; empty where the rule says
/// it all).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Fault {
    pub(crate) rule: Rule,
    pub(crate) at: String,
}

impl From<Rule> for Fault {
    fn from(rule: Rule) -> Self {
        Fault {
            rule,
            at: String::new(),
        }
    }
}

type Held<T = ()> = Result<T, Fault>;

/// `Ok` when `holds`, else `rule`, broken at what `at` says.
fn must_at(holds: bool, rule: Rule, at: impl FnOnce() -> String) -> Held {
    if holds {
        Ok(())
    } else {
        Err(Fault { rule, at: at() })
    }
}

/// A variable that crosses one side of an entry point.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Varying {
    location: u32,
    scalar: ScalarKind,
    /// The bytes of one component.
    width: u8,
    components: u8,
    interpolation: Interpolation,
    sampling: Sampling,
}

/// What crosses one side of an entry point.
#[derive(Debug, Default)]
struct Crossing {
    variables: Vec<Varying>,
    /// The built-in values that take a variable's place ([`counted`]).
    counted: u32,
    depth: bool,
}

impl Crossing {
    /// Adds what `ty`, attributed with `binding`, crosses.
    fn add(&mut self, module: &naga::Module, ty: Handle<Type>, binding: Option<&Binding>) {
        let inner = &module.types[ty].inner;
        if let TypeInner::Struct { members, .. } = inner {
            for member in members {
                self.add(module, member.ty, member.binding.as_ref());
            }
            return;
        }
        match binding {
            Some(&Binding::BuiltIn(built_in)) => {
                self.counted += u32::from(counted(built_in));
                self.depth |= built_in == BuiltIn::FragDepth;
            }
            Some(&Binding::Location {
                location,
                interpolation,
                sampling,
                ..
            }) => {
                let (scalar, components) = match *inner {
                    TypeInner::Scalar(scalar) => (scalar, 1),
                    TypeInner::Vector { size, scalar } => (scalar, size as u8),
                    _ => return,
                };
                // what a text leaves out is WGSL's default, so that it equals the same said in full
                let interpolation = interpolation.unwrap_or(match scalar.kind {
                    ScalarKind::Float => Interpolation::Perspective,
                    _ => Interpolation::Flat,
                });
                let sampling = sampling.unwrap_or(match interpolation {
                    Interpolation::Flat => Sampling::First,
                    _ => Sampling::Center,
                });
                self.variables.push(Varying {
                    location,
                    scalar: scalar.kind,
                    width: scalar.width,
                    components,
                    interpolation,
                    sampling,
                });
            }
            None => {}
        }
    }

    fn at(&self, location: u32) -> Option<&Varying> {
        self.variables
            .iter()
            .find(|variable| variable.location == location)
    }

    fn count(&self) -> u32 {
        self.variables.len() as u32
    }

    /// Whether every location is below the most variables there may be.
    fn low(&self) -> bool {
        self.variables
            .iter()
            .all(|variable| variable.location < limits::MAX_INTER_STAGE_SHADER_VARIABLES)
    }
}

/// What a shader's variable asks of the layout's binding it is bound through.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Asks {
    /// With the least bytes it may be bound with.
    Uniform(u64),
    Storage {
        read_only: bool,
        least: u64,
    },
    Sampler {
        comparison: bool,
    },
    Texture {
        dimension: TextureViewDimension,
        multisampled: bool,
        class: Class,
    },
    StorageTexture {
        /// `None` for a format the device interface has no name for.
        format: Option<TextureFormat>,
        dimension: TextureViewDimension,
        /// Whether it is written and never read, which every storage texture of the interface is.
        written: bool,
    },
    /// What no layout of the device interface can hold (a 1D texture or an external one).
    Else,
}

/// What a texture gives when it is read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Class {
    Float,
    Sint,
    Uint,
    Depth,
}

/// A bound variable an entry point uses.
#[derive(Clone, Debug)]
struct Used {
    group: u32,
    binding: u32,
    name: String,
    asks: Asks,
}

impl Used {
    fn of(module: &naga::Module, variable: &GlobalVariable) -> Option<Self> {
        let at = variable.binding?;
        let inner = &module.types[variable.ty].inner;
        // a runtime-sized array counts as one of its elements ("minimum buffer binding size")
        let least = || u64::from(inner.size(module.to_ctx()));
        let asks = match variable.space {
            AddressSpace::Uniform => Asks::Uniform(least()),
            AddressSpace::Storage { access } => Asks::Storage {
                read_only: access == StorageAccess::LOAD,
                least: least(),
            },
            _ => match *inner {
                TypeInner::Sampler { comparison } => Asks::Sampler { comparison },
                TypeInner::Image {
                    dim,
                    arrayed,
                    class,
                } => texture(dim, arrayed, class),
                _ => Asks::Else,
            },
        };
        Some(Used {
            group: at.group,
            binding: at.binding,
            name: variable.name.clone().unwrap_or_default(),
            asks,
        })
    }

    /// Where it is, for a fault.
    fn says(&self, stage: &str) -> String {
        format!(
            "the {stage} stage's `{}`, group {} binding {}",
            self.name, self.group, self.binding
        )
    }

    /// The entry it is bound through.
    fn entry<'a>(&self, layouts: &'a [SharedLayout]) -> Option<&'a BindGroupLayoutEntry> {
        let entries = &layouts.get(self.group as usize)?.entries;
        entries
            .binary_search_by_key(&self.binding, |entry| entry.binding)
            .ok()
            .map(|at| &entries[at])
    }

    /// "Validating shader binding", of its entry's type.
    fn fits(&self, ty: &BindingType) -> Result<(), Rule> {
        match (self.asks, *ty) {
            (Asks::Uniform(least), BindingType::UniformBuffer { min_size, .. }) => {
                must(min_size == 0 || min_size >= least, Rule::BindingMinSize)
            }
            (
                Asks::Storage { read_only, least },
                BindingType::StorageBuffer {
                    read_only: only,
                    min_size,
                    ..
                },
            ) => {
                must(read_only == only, Rule::BindingAccess)?;
                must(min_size == 0 || min_size >= least, Rule::BindingMinSize)
            }
            (Asks::Sampler { comparison }, BindingType::Sampler(kind)) => must(
                comparison == (kind == SamplerBinding::Comparison),
                Rule::BindingSampler,
            ),
            (
                Asks::Texture {
                    dimension,
                    multisampled,
                    class,
                },
                BindingType::Texture {
                    sample,
                    dimension: shown,
                    multisampled: many,
                },
            ) => {
                must(
                    dimension == shown && multisampled == many,
                    Rule::BindingDimension,
                )?;
                let holds = match sample {
                    TextureSampleType::Float { .. } => class == Class::Float,
                    TextureSampleType::Sint => class == Class::Sint,
                    TextureSampleType::Uint => class == Class::Uint,
                    // a depth texture may be read as one of floats
                    TextureSampleType::Depth => matches!(class, Class::Float | Class::Depth),
                };
                must(holds, Rule::BindingSampleType)
            }
            (
                Asks::StorageTexture {
                    format,
                    dimension,
                    written,
                },
                BindingType::StorageTexture {
                    format: held,
                    dimension: shown,
                },
            ) => {
                must(written, Rule::BindingAccess)?;
                must(format == Some(held), Rule::BindingStorageFormat)?;
                must(dimension == shown, Rule::BindingDimension)
            }
            _ => Err(Rule::BindingKind),
        }
    }
}

fn texture(dim: ImageDimension, arrayed: bool, class: ImageClass) -> Asks {
    let dimension = match (dim, arrayed) {
        (ImageDimension::D2, false) => TextureViewDimension::D2,
        (ImageDimension::D2, true) => TextureViewDimension::D2Array,
        (ImageDimension::Cube, false) => TextureViewDimension::Cube,
        (ImageDimension::Cube, true) => TextureViewDimension::CubeArray,
        (ImageDimension::D3, false) => TextureViewDimension::D3,
        _ => return Asks::Else,
    };
    let (class, multisampled) = match class {
        ImageClass::Depth { multi } => (Class::Depth, multi),
        ImageClass::Sampled { kind, multi } => {
            let class = match kind {
                ScalarKind::Sint => Class::Sint,
                ScalarKind::Uint => Class::Uint,
                _ => Class::Float,
            };
            (class, multi)
        }
        ImageClass::Storage { format, access } => {
            return Asks::StorageTexture {
                format: stored(format),
                dimension,
                written: access == StorageAccess::STORE,
            }
        }
        ImageClass::External => return Asks::Else,
    };
    Asks::Texture {
        dimension,
        multisampled,
        class,
    }
}

/// The interface's name for a storage texture's format.
fn stored(format: StorageFormat) -> Option<TextureFormat> {
    Some(match format {
        StorageFormat::Rgba8Unorm => TextureFormat::Rgba8Unorm,
        StorageFormat::R8Unorm => TextureFormat::R8Unorm,
        StorageFormat::Rgba16Float => TextureFormat::Rgba16Float,
        StorageFormat::R32Float => TextureFormat::R32Float,
        StorageFormat::R32Uint => TextureFormat::R32Uint,
        StorageFormat::Rg32Uint => TextureFormat::Rg32Uint,
        StorageFormat::Rgba16Uint => TextureFormat::Rgba16Uint,
        StorageFormat::Rgba32Uint => TextureFormat::Rgba32Uint,
        _ => return None,
    })
}

/// The least bytes a buffer binding is drawn or dispatched with, where its layout states none (a minimum of 0).
#[derive(Clone, Copy, Debug)]
pub(crate) struct Least {
    pub(crate) group: usize,
    /// Where the binding is in its layout's entries.
    pub(crate) entry: usize,
    pub(crate) bytes: u64,
}

/// One entry point.
#[derive(Debug)]
struct Entry {
    name: String,
    stage: ShaderStage,
    input: Crossing,
    output: Crossing,
    used: Vec<Used>,
    /// The textures it samples with a sampler that is no comparison, by their places in [`Self::used`].
    sampled: Vec<(usize, usize)>,
}

const fn stage_name(stage: ShaderStage) -> &'static str {
    match stage {
        ShaderStage::Vertex => "vertex",
        ShaderStage::Fragment => "fragment",
        _ => "compute",
    }
}

impl Entry {
    fn of(module: &naga::Module, entry: &naga::EntryPoint, info: &FunctionInfo) -> Self {
        let (mut input, mut output) = (Crossing::default(), Crossing::default());
        for argument in &entry.function.arguments {
            input.add(module, argument.ty, argument.binding.as_ref());
        }
        if let Some(result) = &entry.function.result {
            output.add(module, result.ty, result.binding.as_ref());
        }
        let mut handles = Vec::new();
        let mut used = Vec::new();
        for (handle, variable) in module.global_variables.iter() {
            if info[handle].is_empty() {
                continue;
            }
            if let Some(bound) = Used::of(module, variable) {
                handles.push(handle);
                used.push(bound);
            }
        }
        let place = |handle| handles.iter().position(|&held| held == handle);
        let mut sampled: Vec<_> = info
            .sampling_set
            .iter()
            .filter_map(|key| Some((place(key.image)?, place(key.sampler)?)))
            .filter(|&(_, sampler)| used[sampler].asks == Asks::Sampler { comparison: false })
            .collect();
        // the set has no order of its own: the first fault named is the same each time
        sampled.sort_unstable();
        Entry {
            name: entry.name.clone(),
            stage: entry.stage,
            input,
            output,
            used,
            sampled,
        }
    }

    /// "Validating GPUProgrammableStage": every binding it uses is in `layouts`, seen from its stage and of the type
    /// it declares, and a filtering sampler samples filterable floats alone. Where a layout leaves a buffer's least
    /// size to the draws, `least` is given it.
    fn bindings_check(&self, layouts: &[SharedLayout], least: &mut Vec<Least>) -> Held {
        let (stage, bit) = (
            stage_name(self.stage),
            match self.stage {
                ShaderStage::Vertex => shader_stage::VERTEX,
                ShaderStage::Fragment => shader_stage::FRAGMENT,
                _ => shader_stage::COMPUTE,
            },
        );
        for used in &self.used {
            let entry = used.entry(layouts).ok_or_else(|| Fault {
                rule: Rule::BindingMissing,
                at: used.says(stage),
            })?;
            must_at(entry.visibility & bit != 0, Rule::BindingVisibility, || {
                used.says(stage)
            })?;
            used.fits(&entry.ty).map_err(|rule| Fault {
                rule,
                at: match (rule, used.asks) {
                    (
                        Rule::BindingMinSize,
                        Asks::Uniform(bytes) | Asks::Storage { least: bytes, .. },
                    ) => {
                        format!("{} ({bytes} bytes)", used.says(stage))
                    }
                    _ => used.says(stage),
                },
            })?;
            let (
                Asks::Uniform(bytes) | Asks::Storage { least: bytes, .. },
                BindingType::UniformBuffer { min_size: 0, .. }
                | BindingType::StorageBuffer { min_size: 0, .. },
            ) = (used.asks, entry.ty)
            else {
                continue;
            };
            let group = used.group as usize;
            let entry = layouts[group]
                .entries
                .iter()
                .position(|held| held.binding == used.binding)
                .unwrap_or(0);
            least.push(Least {
                group,
                entry,
                bytes,
            });
        }
        for &(image, sampler) in &self.sampled {
            let (image, sampler) = (&self.used[image], &self.used[sampler]);
            let filters = sampler
                .entry(layouts)
                .is_some_and(|entry| entry.ty == BindingType::Sampler(SamplerBinding::Filtering));
            let filterable = image.entry(layouts).is_some_and(|entry| {
                matches!(
                    entry.ty,
                    BindingType::Texture {
                        sample: TextureSampleType::Float { filterable: true },
                        ..
                    }
                )
            });
            must_at(!filters || filterable, Rule::FilteredTexture, || {
                format!("{}, with `{}`", image.says(stage), sampler.name)
            })?;
        }
        Ok(())
    }
}

/// A shader module: its entry points, or what naga says of a text it cannot read or finds invalid.
#[derive(Debug)]
pub(crate) struct Module(Result<Vec<Entry>, Fault>);

impl Module {
    pub(crate) fn of(text: &str) -> Self {
        Module(read(text))
    }

    /// The entry point `name` of `stage`; `None` where the module has none at all.
    fn entry(&self, name: &str, stage: ShaderStage) -> Held<Option<&Entry>> {
        let entries = self.0.as_ref().map_err(Fault::clone)?;
        let found = entries
            .iter()
            .find(|entry| entry.name == name && entry.stage == stage);
        must_at(
            found.is_some() || entries.is_empty(),
            Rule::EntryPoint,
            || format!("`{name}` of the {} stage", stage_name(stage)),
        )?;
        Ok(found)
    }

    /// Whether the pipeline `desc` asks for goes with its stage and `layouts`, and what its dispatches are held to.
    pub(crate) fn compute_check(
        &self,
        desc: &ComputePipelineDesc<'_>,
        layouts: &[SharedLayout],
    ) -> Held<Vec<Least>> {
        let mut least = Vec::new();
        if let Some(entry) = self.entry(desc.entry, ShaderStage::Compute)? {
            entry.bindings_check(layouts, &mut least)?;
        }
        Ok(least)
    }

    /// Whether the pipeline `desc` asks for goes with its stages and `layouts`, and what its draws are held to.
    pub(crate) fn render_check(
        &self,
        desc: &RenderPipelineDesc<'_>,
        layouts: &[SharedLayout],
    ) -> Held<Vec<Least>> {
        let mut least = Vec::new();
        let Some(vertex) = self.entry(desc.vertex_entry, ShaderStage::Vertex)? else {
            return Ok(least);
        };
        vertex.bindings_check(layouts, &mut least)?;
        vertex_inputs(&vertex.input, desc)?;
        let most = limits::MAX_INTER_STAGE_SHADER_VARIABLES;
        let points = u32::from(desc.topology == Topology::PointList);
        must(
            vertex.output.low() && vertex.output.count() + points <= most,
            Rule::InterStageVariables,
        )?;
        let Some(name) = desc.fragment_entry else {
            return Ok(least);
        };
        let Some(fragment) = self.entry(name, ShaderStage::Fragment)? else {
            return Ok(least);
        };
        fragment.bindings_check(layouts, &mut least)?;
        must(
            fragment.input.low() && fragment.input.count() + fragment.input.counted <= most,
            Rule::InterStageVariables,
        )?;
        for read in &fragment.input.variables {
            must_at(
                vertex.output.at(read.location) == Some(read),
                Rule::InterStageMatch,
                || format!("location {}", read.location),
            )?;
        }
        must(
            !fragment.output.depth || desc.depth.is_some(),
            Rule::FragmentDepth,
        )?;
        fragment_outputs(&fragment.output, desc)?;
        Ok(least)
    }
}

/// What "validating GPUVertexState" asks of the attributes: one at each location the stage reads, of its type.
fn vertex_inputs(input: &Crossing, desc: &RenderPipelineDesc<'_>) -> Held {
    for read in &input.variables {
        let at = || format!("location {}", read.location);
        let fed = desc
            .vertex_buffers
            .iter()
            .flat_map(|buffer| buffer.attributes)
            .find(|attribute| attribute.location == read.location)
            .ok_or_else(|| Fault {
                rule: Rule::VertexInputs,
                at: at(),
            })?;
        let gives = match fed.format {
            VertexFormat::Uint32 | VertexFormat::Uint16x2 | VertexFormat::Uint16x4 => {
                ScalarKind::Uint
            }
            VertexFormat::Float32
            | VertexFormat::Float32x2
            | VertexFormat::Float32x3
            | VertexFormat::Float32x4
            | VertexFormat::Unorm8x4
            | VertexFormat::Snorm16x4 => ScalarKind::Float,
        };
        must_at(read.scalar == gives, Rule::VertexInputType, at)?;
    }
    Ok(())
}

/// What "validating GPUFragmentState" asks of the colours the stage gives.
fn fragment_outputs(output: &Crossing, desc: &RenderPipelineDesc<'_>) -> Held {
    for (at, target) in (0u32..).zip(desc.color_targets) {
        let says = || format!("target {at}");
        let Some(given) = output.at(at) else {
            must_at(target.write_mask == 0, Rule::FragmentOutputs, says)?;
            continue;
        };
        let holds = match target.format.kind() {
            FormatKind::Uint => ScalarKind::Uint,
            FormatKind::Float | FormatKind::Depth => ScalarKind::Float,
        };
        must_at(
            given.scalar == holds && u32::from(given.components) >= target.format.components(),
            Rule::FragmentOutputType,
            says,
        )?;
        let alpha = target.blend.is_some_and(|blend| {
            [blend.color_src, blend.color_dst].iter().any(|factor| {
                matches!(
                    factor,
                    BlendFactor::SrcAlpha | BlendFactor::OneMinusSrcAlpha
                )
            })
        });
        must_at(!alpha || given.components == 4, Rule::BlendAlpha, says)?;
    }
    Ok(())
}

/// What a shader may use beyond the least naga validates: what WebGPU has on every device with
/// `core-features-and-limits`. The optional features (`shader-f16`, `subgroups`, `primitive-index`, `clip-distances`,
/// `dual-source-blending`) and what no browser has are left out: the host turns on whatever its GPU has, but
/// [`render_device::Caps`] says none of them, so a shader that uses one works on some GPUs and fails on the others. A
/// feature the core comes to use is a cap first, and is added here where the cap says so.
const CAPABILITIES: Capabilities = Capabilities::CUBE_ARRAY_TEXTURES
    .union(Capabilities::MULTISAMPLED_SHADING)
    .union(Capabilities::LINEAR_INTERPOLATION);

fn read(text: &str) -> Held<Vec<Entry>> {
    if text.trim().is_empty() {
        return Err(Rule::ShaderText.into());
    }
    let invalid = |at| Fault {
        rule: Rule::ShaderCompiles,
        at,
    };
    let module = naga::front::wgsl::parse_str(text)
        .map_err(|error| invalid(error.emit_to_string(text).trim_end().to_string()))?;
    let info = Validator::new(ValidationFlags::all(), CAPABILITIES)
        .validate(&module)
        .map_err(|error| invalid(error.emit_to_string(text).trim_end().to_string()))?;
    Ok(module
        .entry_points
        .iter()
        .enumerate()
        .map(|(at, entry)| Entry::of(&module, entry, info.get_entry_point(at)))
        .collect())
}
