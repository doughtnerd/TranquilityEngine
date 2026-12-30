//! The rules of WebGPU this device refuses a call by, each with its name ([`Rule`]) and what it says. The rules are the
//! specification's (W3C WebGPU, the validation steps of the call each is about); the limits are its default limits
//! for an adapter with `core-features-and-limits` ([`limits`]), which every device the core is attached to has at
//! least (the host asks for all its adapter has, `gpu/DeviceOwner.ts`): what passes here is made on any of them.
//!
//! The functions below are the rules that need a descriptor alone. Those that need the device's objects are in
//! `lib.rs`.

use render_device::groups::GroupRule;
use render_device::layouts::{layout_check as shared_layout_check, stages_check, LayoutRule};
use render_device::textures::{RegionRule, TextureRule, ViewRule};
use render_device::{
    sample_count_valid, shader_stage, texture_usage, BindGroupLayoutEntry, BindingType, Caps,
    DeviceError, FilterMode, RenderPipelineDesc, SamplerDesc, TextureDimension, TextureFormat,
    TextureSampleType, TextureViewDimension, TextureWrite, Topology, VertexBufferLayout,
    VertexFormat,
};

/// WebGPU's default limits, by the specification's names.
pub mod limits {
    pub const MAX_BUFFER_SIZE: u64 = 268_435_456;
    pub const MAX_TEXTURE_DIMENSION_3D: u32 = 2048;
    pub const MAX_BIND_GROUPS: usize = 4;
    pub const MAX_BINDINGS_PER_BIND_GROUP: u32 = 1000;
    pub const MAX_DYNAMIC_UNIFORM_BUFFERS_PER_PIPELINE_LAYOUT: u32 = 8;
    pub const MAX_DYNAMIC_STORAGE_BUFFERS_PER_PIPELINE_LAYOUT: u32 = 4;
    pub const MAX_SAMPLED_TEXTURES_PER_SHADER_STAGE: u32 = 16;
    pub const MAX_STORAGE_TEXTURES_PER_SHADER_STAGE: u32 = 4;
    pub const MAX_SAMPLERS_PER_SHADER_STAGE: u32 = 16;
    pub const MAX_STORAGE_BUFFERS_PER_SHADER_STAGE: u32 = 8;
    pub const MAX_UNIFORM_BUFFERS_PER_SHADER_STAGE: u32 = 12;
    pub const MAX_UNIFORM_BUFFER_BINDING_SIZE: u64 = 65_536;
    pub const MAX_STORAGE_BUFFER_BINDING_SIZE: u64 = 134_217_728;
    pub const MAX_VERTEX_BUFFERS: usize = 8;
    pub const MAX_VERTEX_ATTRIBUTES: usize = 16;
    pub const MAX_VERTEX_BUFFER_ARRAY_STRIDE: u32 = 2048;
    pub const MAX_INTER_STAGE_SHADER_VARIABLES: u32 = 16;
    pub const MAX_COLOR_ATTACHMENTS: usize = 8;
    pub const MAX_COLOR_ATTACHMENT_BYTES_PER_SAMPLE: u32 = 32;
}

macro_rules! rules {
    ($($name:ident => $error:ident, $says:literal;)*) => {
        /// Why a call was refused: the rule of WebGPU (or of the device interface) it broke.
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
        #[non_exhaustive]
        pub enum Rule {
            $(#[doc = $says] $name,)*
        }

        impl Rule {
            /// The rule in words: what must hold, and did not.
            pub const fn says(self) -> &'static str {
                match self {
                    $(Rule::$name => $says,)*
                }
            }

            /// The error the call that broke it returns.
            pub const fn error(self) -> DeviceError {
                match self {
                    $(Rule::$name => DeviceError::$error,)*
                }
            }
        }
    };
}

rules! {
    // Ids and order.
    DeadHandle => BadHandle, "an id names a live object this device made";
    ClosedEncoder => BadHandle, "commands are recorded into an encoder that is open";
    PipelineNotReady => BadHandle, "a pass sets a pipeline that is ready";
    DeadBindGroup => BadHandle, "a bind group set in a pass is alive, and so is every buffer and view it binds";
    NoPipeline => BadHandle, "a draw or dispatch has a pipeline set";
    NoIndexBuffer => BadHandle, "an indexed draw has an index buffer set";
    NoMemory => OutOfMemory, "there was memory for every buffer and texture a pass uses";
    ScopeOpen => BadDescriptor, "one memory scope is open at a time";
    SubmitDestroyed => BadHandle, "every buffer and texture a submitted pass's bind groups bind is not destroyed yet";

    // Buffers.
    BufferSize => BadDescriptor, "a buffer has a size, within maxBufferSize";
    BufferUsage => BadDescriptor, "a buffer has a usage";
    BufferWriteUsage => BadDescriptor, "a buffer that is written has the COPY_DST usage";
    BufferWriteAlignment => BadDescriptor, "a buffer write's offset and length are multiples of 4";
    BufferWriteRange => BadDescriptor, "a buffer write is inside its buffer";
    CopyBuffers => BadDescriptor, "a buffer copy is what BufferCopy::check takes";
    ReadbackRange => BadDescriptor, "a readback's range is what ReadbackDesc::check takes";

    // Vertex and index buffers, indirect arguments, dispatches.
    VertexBufferSlot => BadDescriptor, "a vertex buffer slot is below maxVertexBuffers";
    VertexBufferUsage => BadDescriptor, "a buffer set as a vertex buffer has the VERTEX usage";
    VertexBufferAlignment => BadDescriptor, "a vertex buffer's offset is a multiple of 4";
    VertexBufferRange => BadDescriptor, "a vertex buffer's range is inside its buffer";
    VertexBufferMissing => BadDescriptor, "a draw has a vertex buffer in each slot its pipeline reads";
    VertexBufferTooSmall => BadDescriptor, "a draw's vertices and instances are inside its vertex buffers' ranges";
    IndexBufferUsage => BadDescriptor, "a buffer set as an index buffer has the INDEX usage";
    IndexBufferAlignment => BadDescriptor, "an index buffer's offset is a multiple of its index's size";
    IndexBufferRange => BadDescriptor, "an index buffer's range is inside its buffer";
    IndexBufferTooSmall => BadDescriptor, "a draw's indices are inside its index buffer's range";
    StripIndexFormat => BadDescriptor, "an indexed draw's pipeline is no strip (the interface has no strip index format)";
    IndirectArguments => BadDescriptor, "an indirect call's arguments are what indirect_check takes";
    IndirectWritten => BadDescriptor, "an indirect dispatch's arguments are in no buffer the dispatch binds as read-write storage";
    DispatchSize => BadDescriptor, "a dispatch is within maxComputeWorkgroupsPerDimension";

    // Bind-group layouts and bind groups.
    LayoutBinding => BadDescriptor, "a bind-group layout's binding numbers are unique and below maxBindingsPerBindGroup";
    StorageVisibility => BadDescriptor, "a read-write storage buffer or a storage texture is not seen from the vertex stage";
    StorageTextureDimension => BadDescriptor, "a storage texture is bound as 2D, 2D array or 3D, not as a cube";
    StorageTextureFormat => BadDescriptor, "a storage texture has a format its device's shaders can write (r8unorm: with texture-formats-tier1)";
    MultisampledBinding => BadDescriptor, "a multisampled texture binding is 2D and not of a filterable float";
    GroupEntries => BadDescriptor, "a bind group has exactly the bindings of its layout";
    GroupResourceKind => BadDescriptor, "a bind group's resource is of the kind its layout's binding holds";
    GroupBufferUsage => BadDescriptor, "a bound buffer has the UNIFORM or STORAGE usage its binding asks for";
    GroupBufferRange => BadDescriptor, "a buffer binding is inside its buffer and not empty";
    GroupBufferAlignment => BadDescriptor, "a buffer binding's offset is a multiple of the device's least alignment (256 by default)";
    GroupBufferMinSize => BadDescriptor, "a buffer binding is no smaller than its layout's minimum size";
    GroupUniformSize => BadDescriptor, "a uniform buffer binding is within maxUniformBufferBindingSize";
    GroupStorageSize => BadDescriptor, "a storage buffer binding is a multiple of 4 within maxStorageBufferBindingSize";
    GroupTextureUsage => BadDescriptor, "a bound texture has the TEXTURE_BINDING usage";
    GroupViewDimension => BadDescriptor, "a bound view's dimension is its binding's";
    GroupAspect => BadDescriptor, "a bound view of a format of both depth and stencil shows one of the two";
    GroupSampleType => BadDescriptor, "a bound view's format gives its binding's sample type";
    GroupSamples => BadDescriptor, "a bound texture is multisampled exactly when its binding is";
    GroupStorageTextureUsage => BadDescriptor, "a texture bound as a storage texture has the STORAGE_BINDING usage";
    GroupStorageTextureFormat => BadDescriptor, "a texture bound as a storage texture has its binding's format";
    GroupStorageTextureLevels => BadDescriptor, "a view bound as a storage texture shows one mip level";
    GroupSampler => BadDescriptor, "a bound sampler is of its binding's kind: comparison, filtering or not";
    GroupSlot => BadDescriptor, "a bind group's index is below maxBindGroups";
    DynamicOffsets => BadDescriptor, "a bind group is set with one offset a dynamic binding, each a multiple of 256 and its range inside the buffer";
    GroupMissing => BadDescriptor, "a draw or dispatch has a bind group at each index its pipeline's layouts name";
    GroupLayout => BadDescriptor, "a bind group's layout has the same entries as its pipeline's at that index";

    // What one pass or dispatch does to one resource.
    StorageAndRead => BadDescriptor, "a buffer bound as read-write storage is not also read in the same render pass or dispatch";
    StorageAliased => BadDescriptor, "a stage's read-write storage binding overlaps no other binding of its buffer";
    StorageTextureAndRead => BadDescriptor, "a texture's layer and level bound as a storage texture is not also sampled in the same render pass or dispatch";
    StorageTextureAliased => BadDescriptor, "a stage writes a texture's layer and level through one storage binding, not two";
    AttachmentSampled => BadDescriptor, "a texture's layer and level is not both an attachment and bound in one pass";

    // Attachments.
    NoAttachment => BadDescriptor, "a render pass has an attachment";
    AttachmentUsage => BadDescriptor, "an attachment's texture has the RENDER_ATTACHMENT usage";
    AttachmentView => BadDescriptor, "an attachment's view shows one layer of one level of a 2D texture, every aspect of it";
    AttachmentFormat => BadDescriptor, "a colour attachment has a colour format and a depth attachment a depth format";
    AttachmentSize => BadDescriptor, "a pass's attachments have one size";
    AttachmentSamples => BadDescriptor, "a pass's attachments have one sample count";
    AttachmentTwice => BadDescriptor, "a pass's colour attachments and resolve targets are different layers and levels";
    ClearColor => BadDescriptor, "a colour attachment is cleared to finite numbers (the browser throws on others)";
    ClearDepth => BadDescriptor, "a depth attachment is cleared to a depth from 0 to 1";
    ResolveTarget => BadDescriptor, "a resolve is what resolve_check takes, one for each colour attachment at most";
    PipelineTargets => BadDescriptor, "a pipeline's targets have its pass's formats and samples";
    Viewport => BadDescriptor, "a viewport is no larger than the largest texture, and its depths run from 0 to 1 in order";
    Scissor => BadDescriptor, "a scissor rectangle is inside the pass's attachments";

    // Textures, views and samplers.
    TextureSize => BadDescriptor, "a texture has a width, a height and a depth or layers, within the device's limits";
    TextureLevels => BadDescriptor, "a texture has from one mip level to as many as its largest side has";
    TextureUsage => BadDescriptor, "a texture has a usage, which its format allows";
    TextureSamples => BadDescriptor, "a texture has 1 sample, or 4 with one level, one layer, RENDER_ATTACHMENT, no STORAGE_BINDING and a format that multisamples";
    TextureFormat => BadDescriptor, "a texture has a format its device has (a compressed one needs its texture-compression feature)";
    TextureBlocks => BadDescriptor, "a compressed texture is 2D, its sides multiples of its format's block";
    TextureDepthFormat3d => BadDescriptor, "a 3D texture has no depth format";
    ViewRange => BadDescriptor, "a view's levels and layers are inside its texture";
    ViewShape => BadDescriptor, "a view's dimension is one its texture and layers have (a cube: six layers, square)";
    ViewAspect => BadDescriptor, "a view's aspect is one its texture's format has";
    TextureWriteUsage => BadDescriptor, "a texture that is written has the COPY_DST usage and one sample";
    TextureWriteFormat => BadDescriptor, "a texture that is written has a format that takes bytes (not depth24plus, not depth32float)";
    TextureWriteRange => BadDescriptor, "a texture write is inside one level of its texture (the whole level, for a depth format)";
    TextureWriteBytes => BadDescriptor, "a texture write's strides hold its rows and its bytes hold its texels";
    TextureWriteBlocks => BadDescriptor, "a compressed texture is written in whole blocks";
    CopyTextures => BadDescriptor, "a texture copy is what TextureCopy::extent takes";
    RegionFormat => BadDescriptor, "a region is copied between two textures of one colour format (a depth texture is copied by whole levels)";
    RegionSamples => BadDescriptor, "a region is copied between textures of one sample";
    RegionUsage => BadDescriptor, "a region is copied from a texture with COPY_SRC to one with COPY_DST";
    RegionRange => BadDescriptor, "a copied region is not empty and inside one level of each texture";
    RegionBlocks => BadDescriptor, "a copied region's corners and size are multiples of its format's block";
    RegionOverlap => BadDescriptor, "a region is not copied into a layer and level it is copied from (a 3D texture's level is one, whatever the slices)";
    SamplerLod => BadDescriptor, "a sampler's lod clamp starts at 0 or above and ends no lower than it starts, at a finite number";
    SamplerAnisotropy => BadDescriptor, "a sampler's anisotropy is 1 or more, and above 1 its three filters are linear";
    SurfaceSize => BadDescriptor, "a surface has a size";

    // Pipelines and the limits a stage.
    StageUniformBuffers => BadDescriptor, "a stage sees at most maxUniformBuffersPerShaderStage uniform buffers";
    StageTextures => BadDescriptor, "a stage sees at most maxSampledTexturesPerShaderStage sampled textures";
    StageStorageTextures => BadDescriptor, "a stage sees at most maxStorageTexturesPerShaderStage storage textures";
    StageStorageBuffers => BadDescriptor, "a stage sees at most maxStorageBuffersPerShaderStage storage buffers";
    StageSamplers => BadDescriptor, "a stage sees at most maxSamplersPerShaderStage samplers";
    DynamicBuffers => BadDescriptor, "a pipeline's layouts hold at most 8 uniform and 4 read-write storage buffers of dynamic offsets";
    BindGroups => BadDescriptor, "a pipeline has at most maxBindGroups layouts";
    VertexBuffers => BadDescriptor, "a pipeline has at most maxVertexBuffers vertex buffers";
    VertexAttributes => BadDescriptor, "a pipeline has at most maxVertexAttributes attributes, each at its own location below it";
    VertexLayout => BadDescriptor, "a vertex buffer's stride is a multiple of 4 up to maxVertexBufferArrayStride, its attributes aligned inside it";
    ColorTargets => BadDescriptor, "a pass and a pipeline have at most maxColorAttachments colour targets";
    ColorTargetBytes => BadDescriptor, "a pass's and a pipeline's colour targets take at most maxColorAttachmentBytesPerSample bytes a sample";
    PipelineFormats => BadDescriptor, "a pipeline's colour targets have colour formats its device draws into and its depth target a depth format";
    PipelineSamples => BadDescriptor, "a pipeline has 1 or 4 samples, and above 1 its colour targets have formats that multisample";
    PipelineNoTarget => BadDescriptor, "a pipeline has a colour target or a depth target";
    BlendFormat => BadDescriptor, "a blended colour target has a blendable format";
    WriteMask => BadDescriptor, "a colour target's write mask is below 16";
    DepthBiasTopology => BadDescriptor, "a pipeline of lines or points has no depth bias";

    // Pipelines and their shaders (naga's reflection of the module, `wgsl.rs`).
    ShaderText => BadDescriptor, "the shader module has no text";
    ShaderCompiles => BadDescriptor, "a pipeline's shader module compiles";
    EntryPoint => BadDescriptor, "a pipeline's module has the entry points it names, each of its stage";
    BindingMissing => BadDescriptor, "a pipeline's layouts have each binding its stages use";
    BindingVisibility => BadDescriptor, "a layout's binding is visible to each stage that uses it";
    BindingKind => BadDescriptor, "a layout's binding is what its shader declares: a uniform buffer, a storage buffer, a texture, a storage texture or a sampler";
    BindingAccess => BadDescriptor, "a layout's storage buffer is read-only exactly where its shader declares it so, and its shader only writes a storage texture";
    BindingStorageFormat => BadDescriptor, "a layout's storage texture has the format its shader declares";
    BindingMinSize => BadDescriptor, "a layout's minimum buffer size, where it states one, is no smaller than its shader's variable";
    BindingSampler => BadDescriptor, "a layout's sampler is a comparison one exactly where its shader's is";
    BindingDimension => BadDescriptor, "a layout's texture has the view dimension its shader declares, and is multisampled exactly where its shader's is";
    BindingSampleType => BadDescriptor, "a layout's texture has the sample type its shader reads (a depth one may be read as floats)";
    FilteredTexture => BadDescriptor, "a texture sampled with a filtering sampler is a filterable float in its layout";
    DrawnBufferSize => BadDescriptor, "a draw's or dispatch's buffer binding is no smaller than its shader's variable, where the layout states no minimum";
    VertexInputs => BadDescriptor, "a pipeline's vertex buffers have an attribute at each location its vertex stage reads";
    VertexInputType => BadDescriptor, "a vertex attribute's format gives the kind of number its location is read as: floats or unsigned integers";
    InterStageVariables => BadDescriptor, "a pipeline's stages pass at most maxInterStageShaderVariables variables (a fragment's built-in inputs such as front_facing among them), each at a location below it";
    InterStageMatch => BadDescriptor, "a pipeline's vertex stage gives a variable at each location its fragment stage reads, of the same type and interpolation";
    FragmentOutputs => BadDescriptor, "a pipeline's fragment stage gives a colour for each target it writes";
    FragmentOutputType => BadDescriptor, "a pipeline's fragment stage gives the kind of number each of a target's components holds: floats or unsigned integers";
    BlendAlpha => BadDescriptor, "a target blended by its source's alpha is given four components";
    FragmentDepth => BadDescriptor, "a pipeline whose fragment stage gives a depth has a depth target";
}

/// The rules every backend holds a group to (`render_device::groups`), under this device's names.
impl From<GroupRule> for Rule {
    fn from(rule: GroupRule) -> Rule {
        match rule {
            GroupRule::Entries => Rule::GroupEntries,
            GroupRule::ResourceKind => Rule::GroupResourceKind,
            GroupRule::BufferUsage => Rule::GroupBufferUsage,
            GroupRule::BufferRange => Rule::GroupBufferRange,
            GroupRule::BufferAlignment => Rule::GroupBufferAlignment,
            GroupRule::BufferMinSize => Rule::GroupBufferMinSize,
            GroupRule::UniformSize => Rule::GroupUniformSize,
            GroupRule::StorageSize => Rule::GroupStorageSize,
            GroupRule::TextureUsage => Rule::GroupTextureUsage,
            GroupRule::ViewDimension => Rule::GroupViewDimension,
            GroupRule::Aspect => Rule::GroupAspect,
            GroupRule::SampleType => Rule::GroupSampleType,
            GroupRule::Samples => Rule::GroupSamples,
            GroupRule::StorageTextureUsage => Rule::GroupStorageTextureUsage,
            GroupRule::StorageTextureFormat => Rule::GroupStorageTextureFormat,
            GroupRule::StorageTextureLevels => Rule::GroupStorageTextureLevels,
            GroupRule::Sampler => Rule::GroupSampler,
        }
    }
}

/// The rules every backend holds a layout, and a pipeline's layouts together, to (`render_device::layouts`).
impl From<LayoutRule> for Rule {
    fn from(rule: LayoutRule) -> Rule {
        match rule {
            LayoutRule::StorageVisibility => Rule::StorageVisibility,
            LayoutRule::StorageTextureDimension => Rule::StorageTextureDimension,
            LayoutRule::StorageTextureFormat => Rule::StorageTextureFormat,
            LayoutRule::StageTextures => Rule::StageTextures,
            LayoutRule::StageStorageTextures => Rule::StageStorageTextures,
            LayoutRule::StageStorageBuffers => Rule::StageStorageBuffers,
        }
    }
}

/// The rules every backend holds a texture to (`render_device::textures`).
impl From<TextureRule> for Rule {
    fn from(rule: TextureRule) -> Rule {
        match rule {
            TextureRule::Format => Rule::TextureFormat,
            TextureRule::Size => Rule::TextureSize,
            TextureRule::Blocks => Rule::TextureBlocks,
            TextureRule::Levels => Rule::TextureLevels,
            TextureRule::Usage => Rule::TextureUsage,
            TextureRule::Depth3d => Rule::TextureDepthFormat3d,
            TextureRule::Samples => Rule::TextureSamples,
        }
    }
}

/// The rules every backend holds a view to.
impl From<ViewRule> for Rule {
    fn from(rule: ViewRule) -> Rule {
        match rule {
            ViewRule::Range => Rule::ViewRange,
            ViewRule::Shape => Rule::ViewShape,
            ViewRule::Aspect => Rule::ViewAspect,
        }
    }
}

/// The rules every backend holds a copy of a region to.
impl From<RegionRule> for Rule {
    fn from(rule: RegionRule) -> Rule {
        match rule {
            RegionRule::Format => Rule::RegionFormat,
            RegionRule::Samples => Rule::RegionSamples,
            RegionRule::Usage => Rule::RegionUsage,
            RegionRule::Range => Rule::RegionRange,
            RegionRule::Blocks => Rule::RegionBlocks,
            RegionRule::Overlap => Rule::RegionOverlap,
        }
    }
}

/// What a check answers: nothing, or the rule that was broken.
pub(crate) type Checked<T = ()> = Result<T, Rule>;

/// `Ok` when `holds`, else `rule`.
pub(crate) fn must(holds: bool, rule: Rule) -> Checked {
    if holds {
        Ok(())
    } else {
        Err(rule)
    }
}

/// Whether `bytes` at `offset` are inside `size` bytes.
pub(crate) fn inside(offset: u64, bytes: u64, size: u64) -> bool {
    offset.checked_add(bytes).is_some_and(|end| end <= size)
}

/// Whether colour targets of `formats` are within the bytes a sample may take ("calculating color attachment bytes
/// per sample").
pub(crate) fn color_bytes_check(formats: impl Iterator<Item = TextureFormat>) -> Checked {
    let mut total = 0u32;
    for (cost, alignment) in formats.filter_map(TextureFormat::target_cost) {
        total = total.next_multiple_of(alignment) + cost;
    }
    must(
        total <= limits::MAX_COLOR_ATTACHMENT_BYTES_PER_SAMPLE,
        Rule::ColorTargetBytes,
    )
}

/// The bytes a texture takes of a device's memory: every block of every level, layer and sample (a depth format whose
/// texel the specification leaves open counts 4 bytes).
pub(crate) fn texture_bytes(of: &crate::TextureRecord) -> u64 {
    let block = u64::from(of.format.block_bytes().unwrap_or(4)) * u64::from(of.samples);
    let [block_width, block_height] = of.format.block();
    let level = |mip: u32| {
        let side = |size: u32| (size >> mip).max(1);
        let depth = match of.dimension {
            TextureDimension::D2 => of.depth_or_layers,
            TextureDimension::D3 => side(of.depth_or_layers),
        };
        u64::from(side(of.width).div_ceil(block_width))
            * u64::from(side(of.height).div_ceil(block_height))
            * u64::from(depth)
    };
    (0..of.mip_levels).map(level).sum::<u64>() * block
}

/// "Validating texture buffer copy" of a texture write of `len` bytes into the texture `of` describes. A stride of 0 is
/// one not given, as the backend gives it.
pub(crate) fn texture_write_check(
    write: &TextureWrite,
    len: usize,
    of: &crate::TextureRecord,
) -> Checked {
    must(
        of.usage & texture_usage::COPY_DST != 0 && of.samples <= 1,
        Rule::TextureWriteUsage,
    )?;
    let bytes = of.format.block_bytes().ok_or(Rule::TextureWriteFormat)?;
    must(write.mip < of.mip_levels.max(1), Rule::TextureWriteRange)?;
    let level = |side: u32| (side >> write.mip).max(1);
    let depth = match of.dimension {
        TextureDimension::D2 => of.depth_or_layers.max(1),
        TextureDimension::D3 => level(of.depth_or_layers),
    };
    // a compressed level is kept in whole blocks, and written in them
    let [block_width, block_height] = of.format.block();
    let sides = [
        level(of.width).next_multiple_of(block_width),
        level(of.height).next_multiple_of(block_height),
        depth,
    ];
    let fits = (0..3).all(|at| {
        inside(
            u64::from(write.origin[at]),
            u64::from(write.size[at]),
            u64::from(sides[at]),
        )
    });
    let whole = !of.format.is_depth() || write.size[..2] == sides[..2];
    must(fits && whole, Rule::TextureWriteRange)?;
    let aligned =
        |at: [u32; 3]| at[0].is_multiple_of(block_width) && at[1].is_multiple_of(block_height);
    must(
        aligned(write.origin) && aligned(write.size),
        Rule::TextureWriteBlocks,
    )?;

    // the rows and the strides are of blocks
    let [width, height, layers] = write.size.map(u64::from);
    let (width, height) = (
        width / u64::from(block_width),
        height / u64::from(block_height),
    );
    let row = width * u64::from(bytes);
    let (stride, rows) = (
        u64::from(write.bytes_per_row),
        u64::from(write.rows_per_image),
    );
    let strides = (stride == 0 || stride >= row)
        && (rows == 0 || rows >= height)
        && (height <= 1 || stride != 0 || row == 0)
        && (layers <= 1 || (stride != 0 && rows != 0) || row * height == 0);
    let mut needed = 0u128;
    if layers > 0 {
        needed += u128::from(stride) * u128::from(rows) * u128::from(layers - 1);
        if height > 0 {
            needed += u128::from(stride) * u128::from(height - 1) + u128::from(row);
        }
    }
    must(strides && needed <= len as u128, Rule::TextureWriteBytes)
}

/// `createSampler`'s validation.
pub(crate) fn sampler_check(desc: &SamplerDesc<'_>) -> Checked {
    // A clamp that is no finite number is a browser's `TypeError`, thrown as `createSampler` is called (the real
    // backend refuses it before the call, task FX13): a NaN fails the comparisons, an infinite end is asked about.
    must(
        desc.lod_min >= 0.0 && desc.lod_max >= desc.lod_min && desc.lod_max.is_finite(),
        Rule::SamplerLod,
    )?;
    // the backend asks for 1 where the core says 0
    must(
        desc.anisotropy <= 1
            || [desc.mag, desc.min, desc.mip]
                .iter()
                .all(|&filter| filter == FilterMode::Linear),
        Rule::SamplerAnisotropy,
    )
}

/// `createBindGroupLayout`'s validation of `entries` sorted by binding, and the limits a stage, on a device that can do
/// what `caps` says.
pub(crate) fn layout_check(entries: &[BindGroupLayoutEntry], caps: &Caps) -> Checked {
    must(
        entries
            .windows(2)
            .all(|pair| pair[0].binding != pair[1].binding)
            && entries
                .iter()
                .all(|entry| entry.binding < limits::MAX_BINDINGS_PER_BIND_GROUP),
        Rule::LayoutBinding,
    )?;
    shared_layout_check(entries, caps)?;
    for entry in entries {
        if let BindingType::Texture {
            sample,
            dimension,
            multisampled: true,
        } = entry.ty
        {
            must(
                dimension == TextureViewDimension::D2
                    && sample != (TextureSampleType::Float { filterable: true }),
                Rule::MultisampledBinding,
            )?;
        }
    }
    slots_check(entries.iter())
}

/// Whether `entries` (a layout's, or all of a pipeline's layouts') are within the binding slot limits.
pub(crate) fn slots_check<'a>(
    entries: impl Iterator<Item = &'a BindGroupLayoutEntry> + Clone,
) -> Checked {
    let (mut dynamic_uniform, mut dynamic_storage) = (0, 0);
    for entry in entries.clone() {
        match entry.ty {
            BindingType::UniformBuffer {
                dynamic_offset: true,
                ..
            } => dynamic_uniform += 1,
            // the specification counts the read-write ones alone
            BindingType::StorageBuffer {
                dynamic_offset: true,
                read_only: false,
                ..
            } => dynamic_storage += 1,
            _ => {}
        }
    }
    must(
        dynamic_uniform <= limits::MAX_DYNAMIC_UNIFORM_BUFFERS_PER_PIPELINE_LAYOUT
            && dynamic_storage <= limits::MAX_DYNAMIC_STORAGE_BUFFERS_PER_PIPELINE_LAYOUT,
        Rule::DynamicBuffers,
    )?;
    for stage in [
        shader_stage::VERTEX,
        shader_stage::FRAGMENT,
        shader_stage::COMPUTE,
    ] {
        let (mut uniform, mut samplers) = (0, 0);
        for entry in entries
            .clone()
            .filter(|entry| entry.visibility & stage != 0)
        {
            match entry.ty {
                BindingType::UniformBuffer { .. } => uniform += 1,
                BindingType::Sampler(_) => samplers += 1,
                // the textures and the storage buffers are every backend's to count (`render_device::layouts`)
                _ => {}
            }
        }
        must(
            uniform <= limits::MAX_UNIFORM_BUFFERS_PER_SHADER_STAGE,
            Rule::StageUniformBuffers,
        )?;
        must(
            samplers <= limits::MAX_SAMPLERS_PER_SHADER_STAGE,
            Rule::StageSamplers,
        )?;
    }
    Ok(())
}

/// The limits over all of a pipeline's `count` layouts, whose bindings are `entries`.
pub(crate) fn layouts_check<'a>(
    count: usize,
    entries: impl Iterator<Item = &'a BindGroupLayoutEntry> + Clone,
    caps: &Caps,
) -> Checked {
    must(count <= limits::MAX_BIND_GROUPS, Rule::BindGroups)?;
    stages_check(entries.clone(), caps)?;
    slots_check(entries)
}

/// "Validating GPURenderPipelineDescriptor", but for what it asks of the shader and of the layouts, on a device that can
/// do what `caps` says.
pub(crate) fn pipeline_check(desc: &RenderPipelineDesc<'_>, caps: &Caps) -> Checked {
    vertex_check(desc.vertex_buffers)?;
    must(
        sample_count_valid(desc.samples.max(1)),
        Rule::PipelineSamples,
    )?;
    // the backend gives a pipeline of no fragment stage no colour targets
    let targets = match desc.fragment_entry {
        Some(_) => desc.color_targets,
        None => &[],
    };
    must(
        !targets.is_empty() || desc.depth.is_some(),
        Rule::PipelineNoTarget,
    )?;
    must(
        targets.len() <= limits::MAX_COLOR_ATTACHMENTS,
        Rule::ColorTargets,
    )?;
    for target in targets {
        must(
            !target.format.is_depth()
                && target.format.supported(caps)
                && target.format.usages(caps) & texture_usage::RENDER_ATTACHMENT != 0,
            Rule::PipelineFormats,
        )?;
        must(
            desc.samples <= 1 || target.format.multisamples(),
            Rule::PipelineSamples,
        )?;
        must(
            target.blend.is_none() || target.format.blends(),
            Rule::BlendFormat,
        )?;
        must(target.write_mask < 16, Rule::WriteMask)?;
    }
    color_bytes_check(targets.iter().map(|target| target.format))?;
    if let Some(depth) = desc.depth {
        must(depth.format.is_depth(), Rule::PipelineFormats)?;
        let triangles = matches!(
            desc.topology,
            Topology::TriangleList | Topology::TriangleStrip
        );
        must(
            triangles
                || (depth.bias == 0 && depth.bias_slope_scale == 0.0 && depth.bias_clamp == 0.0),
            Rule::DepthBiasTopology,
        )?;
    }
    Ok(())
}

/// The bytes of a vertex attribute.
pub(crate) const fn vertex_bytes(format: VertexFormat) -> u32 {
    match format {
        VertexFormat::Float32
        | VertexFormat::Uint32
        | VertexFormat::Uint16x2
        | VertexFormat::Unorm8x4 => 4,
        VertexFormat::Float32x2 | VertexFormat::Uint16x4 | VertexFormat::Snorm16x4 => 8,
        VertexFormat::Float32x3 => 12,
        VertexFormat::Float32x4 => 16,
    }
}

/// "Validating GPUVertexState", but for what it asks of the shader.
pub(crate) fn vertex_check(buffers: &[VertexBufferLayout<'_>]) -> Checked {
    must(
        buffers.len() <= limits::MAX_VERTEX_BUFFERS,
        Rule::VertexBuffers,
    )?;
    let (mut count, mut seen) = (0, 0u32);
    for buffer in buffers {
        must(
            buffer.stride <= limits::MAX_VERTEX_BUFFER_ARRAY_STRIDE
                && buffer.stride.is_multiple_of(4),
            Rule::VertexLayout,
        )?;
        let room = if buffer.stride == 0 {
            limits::MAX_VERTEX_BUFFER_ARRAY_STRIDE
        } else {
            buffer.stride
        };
        for attribute in buffer.attributes {
            // every format of the interface is 4 bytes or more, so an offset is a multiple of 4
            must(
                attribute.offset.is_multiple_of(4)
                    && attribute
                        .offset
                        .checked_add(vertex_bytes(attribute.format))
                        .is_some_and(|end| end <= room),
                Rule::VertexLayout,
            )?;
            count += 1;
            let bit = 1u32.checked_shl(attribute.location).unwrap_or(0);
            must(
                (attribute.location as usize) < limits::MAX_VERTEX_ATTRIBUTES && seen & bit == 0,
                Rule::VertexAttributes,
            )?;
            seen |= bit;
        }
    }
    must(
        count <= limits::MAX_VERTEX_ATTRIBUTES,
        Rule::VertexAttributes,
    )
}
