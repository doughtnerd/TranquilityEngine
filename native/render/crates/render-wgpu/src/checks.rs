//! What the backend settles before wgpu sees a call: the names WebGPU gives texture formats, and the ranges and
//! sizes that wgpu's web backend does not refuse but panics on (a slice past a buffer's end) or lets the browser throw
//! on (`writeBuffer` with a length that is not a multiple of 4, `writeTexture` with too few bytes). A panic ends the
//! module instance, so these are refused here, with [`render_device::DeviceError::BadDescriptor`]. What a bind group is
//! held to is every backend's (`render_device::groups`, tested there).
//!
//! No wgpu in this file, so it builds and is tested on the host.

use render_device::{
    texture_usage, AstcBlock, ColorLoad, CopyTarget, DepthLoad, DeviceError, PassCommand, PipelineId,
    PresentMode, RenderPassDesc, SamplerDesc, SurfaceDesc, TextureDimension, TextureFormat,
    TextureWrite,
};

/// Whether a canvas can be configured as `desc` asks, on a device whose largest texture side is `max_side`: the
/// refusal the interface gives otherwise. wgpu's web backend panics on a present mode a browser has not; the browser
/// throws on a format a canvas can't have (WebGPU's "supported context formats": `bgra8unorm`, `rgba8unorm`,
/// `rgba16float`), and a canvas of no size, or one larger than a texture may be, has no texture to draw into.
pub(crate) fn web_surface(desc: &SurfaceDesc, max_side: u32) -> Result<(), DeviceError> {
    if desc.width == 0 || desc.height == 0 || desc.width > max_side || desc.height > max_side {
        return Err(DeviceError::BadDescriptor);
    }
    match desc.format {
        TextureFormat::Bgra8Unorm | TextureFormat::Rgba8Unorm | TextureFormat::Rgba16Float => {}
        _ => return Err(DeviceError::BadDescriptor),
    }
    match desc.present_mode {
        PresentMode::Fifo => Ok(()),
        PresentMode::Mailbox | PresentMode::Immediate => Err(DeviceError::Unsupported),
    }
}

/// The format WebGPU calls `name` (a `GPUTexture`'s `format`), or `None` for one the core has no name for.
pub(crate) fn format_named(name: &str) -> Option<TextureFormat> {
    Some(match name {
        "r8unorm" => TextureFormat::R8Unorm,
        "rgba8unorm" => TextureFormat::Rgba8Unorm,
        "rgba8unorm-srgb" => TextureFormat::Rgba8UnormSrgb,
        "bgra8unorm" => TextureFormat::Bgra8Unorm,
        "bgra8unorm-srgb" => TextureFormat::Bgra8UnormSrgb,
        "rgba16float" => TextureFormat::Rgba16Float,
        "r32float" => TextureFormat::R32Float,
        "r16float" => TextureFormat::R16Float,
        "rg16float" => TextureFormat::Rg16Float,
        "depth16unorm" => TextureFormat::Depth16Unorm,
        "depth24plus" => TextureFormat::Depth24Plus,
        "depth24plus-stencil8" => TextureFormat::Depth24PlusStencil8,
        "depth32float" => TextureFormat::Depth32Float,
        "rg11b10ufloat" => TextureFormat::Rg11b10Ufloat,
        "rgb9e5ufloat" => TextureFormat::Rgb9e5Ufloat,
        "r32uint" => TextureFormat::R32Uint,
        "rg32uint" => TextureFormat::Rg32Uint,
        "rgba16uint" => TextureFormat::Rgba16Uint,
        "rgba32uint" => TextureFormat::Rgba32Uint,
        "bc1-rgba-unorm" => TextureFormat::Bc1RgbaUnorm,
        "bc1-rgba-unorm-srgb" => TextureFormat::Bc1RgbaUnormSrgb,
        "bc2-rgba-unorm" => TextureFormat::Bc2RgbaUnorm,
        "bc2-rgba-unorm-srgb" => TextureFormat::Bc2RgbaUnormSrgb,
        "bc3-rgba-unorm" => TextureFormat::Bc3RgbaUnorm,
        "bc3-rgba-unorm-srgb" => TextureFormat::Bc3RgbaUnormSrgb,
        "bc4-r-unorm" => TextureFormat::Bc4RUnorm,
        "bc4-r-snorm" => TextureFormat::Bc4RSnorm,
        "bc5-rg-unorm" => TextureFormat::Bc5RgUnorm,
        "bc5-rg-snorm" => TextureFormat::Bc5RgSnorm,
        "bc6h-rgb-ufloat" => TextureFormat::Bc6hRgbUfloat,
        "bc6h-rgb-float" => TextureFormat::Bc6hRgbFloat,
        "bc7-rgba-unorm" => TextureFormat::Bc7RgbaUnorm,
        "bc7-rgba-unorm-srgb" => TextureFormat::Bc7RgbaUnormSrgb,
        "etc2-rgb8unorm" => TextureFormat::Etc2Rgb8Unorm,
        "etc2-rgb8unorm-srgb" => TextureFormat::Etc2Rgb8UnormSrgb,
        "etc2-rgb8a1unorm" => TextureFormat::Etc2Rgb8A1Unorm,
        "etc2-rgb8a1unorm-srgb" => TextureFormat::Etc2Rgb8A1UnormSrgb,
        "etc2-rgba8unorm" => TextureFormat::Etc2Rgba8Unorm,
        "etc2-rgba8unorm-srgb" => TextureFormat::Etc2Rgba8UnormSrgb,
        "eac-r11unorm" => TextureFormat::EacR11Unorm,
        "eac-r11snorm" => TextureFormat::EacR11Snorm,
        "eac-rg11unorm" => TextureFormat::EacRg11Unorm,
        "eac-rg11snorm" => TextureFormat::EacRg11Snorm,
        _ => return astc_named(name),
    })
}

/// The ASTC format WebGPU calls `name`: `astc-<width>x<height>-unorm`, or that with `-srgb`.
fn astc_named(name: &str) -> Option<TextureFormat> {
    let (sides, channel) = name.strip_prefix("astc-")?.split_once('-')?;
    let srgb = match channel {
        "unorm" => false,
        "unorm-srgb" => true,
        _ => return None,
    };
    let block = AstcBlock::ALL.into_iter().find(|block| {
        let [width, height] = block.size();
        sides == format!("{width}x{height}")
    })?;
    Some(TextureFormat::Astc { block, srgb })
}

/// Whether the format has a stencil part, which a pass that attaches it must say what to do with.
pub(crate) fn has_stencil(format: TextureFormat) -> bool {
    format == TextureFormat::Depth24PlusStencil8
}

/// The part of a buffer of `whole` bytes that a binding names with `offset` and `size`, where a `size` of 0 is "to the
/// buffer's end": the offset and the real size, or `None` when it is not inside the buffer.
pub(crate) fn buffer_range(whole: u64, offset: u64, size: u64) -> Option<(u64, u64)> {
    if offset > whole {
        return None;
    }
    if size == 0 {
        return Some((offset, whole - offset));
    }
    let end = offset.checked_add(size)?;
    (end <= whole).then_some((offset, size))
}

/// The part of a pass's dynamic offsets that a bind group takes: `count` of them from `first`, of the `len` the
/// pass was given; `None` when they are not all there. wgpu's web backend slices them, and a slice past the end
/// panics.
pub(crate) fn dynamic_offsets(
    first: u32,
    count: u32,
    len: usize,
) -> Option<core::ops::Range<usize>> {
    let first = first as usize;
    let end = first.checked_add(count as usize)?;
    (end <= len).then_some(first..end)
}

/// Whether a dispatch of `groups` workgroups (x, y, z) is one the device runs: none past `most`, the device's
/// `maxComputeWorkgroupsPerDimension`. The browser refuses a larger one when the pass ends, which loses the
/// encoder's every pass and says so only as an uncaptured error.
pub(crate) fn dispatch_fits(groups: [u32; 3], most: u32) -> bool {
    groups.iter().all(|&count| count <= most)
}

/// Whether `len` bytes can be written into a buffer of `whole` bytes at `offset`. WebGPU wants both the offset and
/// the length to be multiples of 4.
pub(crate) fn buffer_write_fits(whole: u64, offset: u64, len: usize) -> bool {
    let len = len as u64;
    offset.is_multiple_of(4)
        && len.is_multiple_of(4)
        && offset.checked_add(len).is_some_and(|end| end <= whole)
}

/// Whether `len` bytes hold what `write` says they do of a texture of `format`: WebGPU's "validating linear texture
/// data". An empty write needs no bytes. A stride that is given (not 0) is checked even where one row or one image
/// needs none. A compressed format's rows are of blocks; one that is written from no bytes at all (`depth24plus`,
/// `depth32float`) has none that hold it.
pub(crate) fn texture_write_fits(format: TextureFormat, write: &TextureWrite, len: usize) -> bool {
    let Some(bytes) = format.block_bytes() else {
        return false;
    };
    let [block_width, block_height] = format.block();
    let [width, height, depth] = write.size;
    let (width, height, depth) = (
        u64::from(width.div_ceil(block_width)),
        u64::from(height.div_ceil(block_height)),
        u64::from(depth),
    );
    if width == 0 || height == 0 || depth == 0 {
        return true;
    }
    let row = width * u64::from(bytes);
    let bytes_per_row = u64::from(write.bytes_per_row);
    let rows_per_image = u64::from(write.rows_per_image);
    if (bytes_per_row != 0 && bytes_per_row < row)
        || (rows_per_image != 0 && rows_per_image < height)
    {
        return false;
    }
    if height > 1 && bytes_per_row < row {
        return false;
    }
    if depth > 1 && (rows_per_image < height || bytes_per_row < row) {
        return false;
    }
    // Three factors below 2^32 each: the product can pass u64.
    let needed = u128::from(bytes_per_row) * u128::from(rows_per_image) * u128::from(depth - 1)
        + u128::from(bytes_per_row) * u128::from(height - 1)
        + u128::from(row);
    needed <= len as u128
}

/// Whether `write` names a part of `of` that can be written: a texture of one sample made with `COPY_DST`, a level it
/// has, a box inside that level (an array's layers, a volume's slices), of whole blocks for a compressed format, and the
/// whole of the level's sides for a depth format.
pub(crate) fn texture_region_fits(of: &CopyTarget, write: &TextureWrite) -> bool {
    if of.usage & texture_usage::COPY_DST == 0 || of.samples > 1 || write.mip >= of.mips.max(1) {
        return false;
    }
    let level = |side: u32| side.checked_shr(write.mip).unwrap_or(0).max(1);
    // a level of a compressed texture is kept in whole blocks, and written in them
    let [block_width, block_height] = of.format.block();
    let blocks = |at: [u32; 3]| {
        at[0].is_multiple_of(block_width) && at[1].is_multiple_of(block_height)
    };
    let sides = [
        level(of.width).next_multiple_of(block_width),
        level(of.height).next_multiple_of(block_height),
        match of.dimension {
            TextureDimension::D2 => of.layers.max(1),
            TextureDimension::D3 => level(of.layers),
        },
    ];
    let whole = of.format != TextureFormat::Depth16Unorm || write.size[..2] == sides[..2];
    whole
        && blocks(write.origin)
        && blocks(write.size)
        && (0..3).all(|at| {
            let end = write.origin[at].checked_add(write.size[at]);
            end.is_some_and(|end| end <= sides[at])
        })
}

/// Whether every clear and viewport of a pass is of finite numbers. On another, the browser throws a `TypeError` as the
/// call is made (Web IDL's `double` and `float` have no NaN and no infinity), and an exception ends the module instance.
pub(crate) fn pass_numbers_finite(desc: &RenderPassDesc<'_>, commands: &[PassCommand]) -> bool {
    let colors = desc.color.iter().all(|target| match target.load {
        ColorLoad::Clear(to) => to.iter().all(|channel| channel.is_finite()),
        ColorLoad::Load => true,
    });
    let depth = match desc.depth.map(|target| target.load) {
        Some(DepthLoad::Clear(to)) => to.is_finite(),
        _ => true,
    };
    colors
        && depth
        && commands.iter().all(|command| match *command {
            PassCommand::SetViewport {
                x,
                y,
                width,
                height,
                min_depth,
                max_depth,
            } => [x, y, width, height, min_depth, max_depth]
                .iter()
                .all(|number| number.is_finite()),
            _ => true,
        })
}

/// Whether a sampler's two LOD clamps are finite numbers. They are Web IDL `float`s, as a viewport's: on a NaN or an
/// infinity `createSampler` throws a `TypeError` as it is called, and wgpu's web backend makes that call with nothing
/// around it, so the exception would leave through the module and end its instance (task FX13).
pub(crate) fn sampler_numbers_finite(desc: &SamplerDesc<'_>) -> bool {
    desc.lod_min.is_finite() && desc.lod_max.is_finite()
}

/// The largest whole number a JavaScript number holds exactly (`Number.MAX_SAFE_INTEGER`).
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

/// The rule a buffer of `size` bytes with `usage` breaks on a device whose `maxBufferSize` is `most`, in the null
/// device's words (its `buffer_create` holds the same two), or `None`. The browser would answer a buffer all the same,
/// say so in its log alone, and drop every submit that uses it: a mesh of such a buffer would count as sent and never
/// be drawn (task FX25, Q15).
///
/// Nor is a size past 2^53 - 1 ever said to it, whatever the limit: `GPUBufferDescriptor.size` is an `[EnforceRange]
/// unsigned long long` given as a JavaScript number, and `createBuffer` throws a `TypeError` above that as it is
/// called, which wgpu's web backend unwraps into a panic (task FX13).
///
/// **What stays the browser's:** a buffer within the limit that there is no memory for, an uncaptured error that comes
/// after the call has answered.
pub(crate) fn buffer_refusal(size: u64, usage: u32, most: u64) -> Option<&'static str> {
    if size == 0 || size > most.min(MAX_SAFE_INTEGER) {
        Some("a buffer has a size, within maxBufferSize")
    } else if usage == 0 {
        Some("a buffer has a usage")
    } else {
        None
    }
}

/// Whether a pass draws indices with a pipeline `strip` says draws strips. WebGPU refuses it of a pipeline made with
/// no `stripIndexFormat`, which is every one here: the browser would drop the whole pass's encoder at its finish.
pub(crate) fn draws_an_indexed_strip(
    commands: &[PassCommand],
    strip: impl Fn(PipelineId) -> bool,
) -> bool {
    let mut set = false;
    commands.iter().any(|command| match *command {
        PassCommand::SetPipeline(pipeline) => {
            set = strip(pipeline);
            false
        }
        PassCommand::DrawIndexed { .. } | PassCommand::DrawIndexedIndirect { .. } => set,
        _ => false,
    })
}

#[cfg(test)]
mod tests {
    use render_device::{
        AddressMode, ColorAttachment, DepthAttachment, FilterMode, TextureViewId,
    };

    use super::*;

    #[test]
    fn every_format_the_interface_names_has_its_webgpu_name() {
        let named = [
            ("r8unorm", TextureFormat::R8Unorm),
            ("rgba8unorm", TextureFormat::Rgba8Unorm),
            ("rgba8unorm-srgb", TextureFormat::Rgba8UnormSrgb),
            ("bgra8unorm", TextureFormat::Bgra8Unorm),
            ("bgra8unorm-srgb", TextureFormat::Bgra8UnormSrgb),
            ("rgba16float", TextureFormat::Rgba16Float),
            ("r32float", TextureFormat::R32Float),
            ("r16float", TextureFormat::R16Float),
            ("rg16float", TextureFormat::Rg16Float),
            ("depth16unorm", TextureFormat::Depth16Unorm),
            ("depth24plus", TextureFormat::Depth24Plus),
            ("depth24plus-stencil8", TextureFormat::Depth24PlusStencil8),
            ("depth32float", TextureFormat::Depth32Float),
            ("rg11b10ufloat", TextureFormat::Rg11b10Ufloat),
            ("rgb9e5ufloat", TextureFormat::Rgb9e5Ufloat),
            ("r32uint", TextureFormat::R32Uint),
            ("rg32uint", TextureFormat::Rg32Uint),
            ("rgba16uint", TextureFormat::Rgba16Uint),
            ("rgba32uint", TextureFormat::Rgba32Uint),
            ("bc1-rgba-unorm", TextureFormat::Bc1RgbaUnorm),
            ("bc1-rgba-unorm-srgb", TextureFormat::Bc1RgbaUnormSrgb),
            ("bc2-rgba-unorm", TextureFormat::Bc2RgbaUnorm),
            ("bc2-rgba-unorm-srgb", TextureFormat::Bc2RgbaUnormSrgb),
            ("bc3-rgba-unorm", TextureFormat::Bc3RgbaUnorm),
            ("bc3-rgba-unorm-srgb", TextureFormat::Bc3RgbaUnormSrgb),
            ("bc4-r-unorm", TextureFormat::Bc4RUnorm),
            ("bc4-r-snorm", TextureFormat::Bc4RSnorm),
            ("bc5-rg-unorm", TextureFormat::Bc5RgUnorm),
            ("bc5-rg-snorm", TextureFormat::Bc5RgSnorm),
            ("bc6h-rgb-ufloat", TextureFormat::Bc6hRgbUfloat),
            ("bc6h-rgb-float", TextureFormat::Bc6hRgbFloat),
            ("bc7-rgba-unorm", TextureFormat::Bc7RgbaUnorm),
            ("bc7-rgba-unorm-srgb", TextureFormat::Bc7RgbaUnormSrgb),
            ("etc2-rgb8unorm", TextureFormat::Etc2Rgb8Unorm),
            ("etc2-rgb8unorm-srgb", TextureFormat::Etc2Rgb8UnormSrgb),
            ("etc2-rgb8a1unorm", TextureFormat::Etc2Rgb8A1Unorm),
            ("etc2-rgb8a1unorm-srgb", TextureFormat::Etc2Rgb8A1UnormSrgb),
            ("etc2-rgba8unorm", TextureFormat::Etc2Rgba8Unorm),
            ("etc2-rgba8unorm-srgb", TextureFormat::Etc2Rgba8UnormSrgb),
            ("eac-r11unorm", TextureFormat::EacR11Unorm),
            ("eac-r11snorm", TextureFormat::EacR11Snorm),
            ("eac-rg11unorm", TextureFormat::EacRg11Unorm),
            ("eac-rg11snorm", TextureFormat::EacRg11Snorm),
        ];
        for (name, format) in named {
            assert_eq!(format_named(name), Some(format), "{name}");
        }
        for (name, block, srgb) in [
            ("astc-4x4-unorm", AstcBlock::B4x4, false),
            ("astc-6x5-unorm-srgb", AstcBlock::B6x5, true),
            ("astc-12x10-unorm", AstcBlock::B12x10, false),
            ("astc-12x12-unorm-srgb", AstcBlock::B12x12, true),
        ] {
            let format = TextureFormat::Astc { block, srgb };
            assert_eq!(format_named(name), Some(format), "{name}");
        }
    }

    #[test]
    fn a_format_the_core_has_no_name_for_is_none() {
        for name in [
            "",
            "rgba32float",
            "RGBA8UNORM",
            "rgba8unorm ",
            "bc7-rgba",
            "astc-4x6-unorm",
            "astc-4x4-float",
            "stencil8",
        ] {
            assert_eq!(format_named(name), None, "{name:?}");
        }
    }

    fn surface(width: u32, height: u32, format: TextureFormat, mode: PresentMode) -> SurfaceDesc {
        SurfaceDesc {
            width,
            height,
            format,
            present_mode: mode,
        }
    }

    #[test]
    fn a_canvas_takes_the_three_context_formats_at_a_size_a_texture_can_have() {
        for format in [
            TextureFormat::Bgra8Unorm,
            TextureFormat::Rgba8Unorm,
            TextureFormat::Rgba16Float,
        ] {
            let desc = surface(3440, 1440, format, PresentMode::Fifo);
            assert_eq!(web_surface(&desc, 8192), Ok(()), "{format:?}");
        }
        let largest = surface(8192, 1, TextureFormat::Bgra8Unorm, PresentMode::Fifo);
        assert_eq!(web_surface(&largest, 8192), Ok(()));
    }

    #[test]
    fn a_canvas_of_no_size_or_past_the_largest_texture_or_of_another_format_is_a_bad_descriptor() {
        let bad = DeviceError::BadDescriptor;
        let fifo = PresentMode::Fifo;
        let bgra = TextureFormat::Bgra8Unorm;
        assert_eq!(web_surface(&surface(0, 720, bgra, fifo), 8192), Err(bad));
        assert_eq!(web_surface(&surface(1280, 0, bgra, fifo), 8192), Err(bad));
        assert_eq!(web_surface(&surface(8193, 720, bgra, fifo), 8192), Err(bad));
        assert_eq!(
            web_surface(&surface(1280, 8193, bgra, fifo), 8192),
            Err(bad)
        );
        for format in [
            TextureFormat::Bgra8UnormSrgb,
            TextureFormat::Rgba8UnormSrgb,
            TextureFormat::Depth32Float,
            TextureFormat::R8Unorm,
        ] {
            let desc = surface(1280, 720, format, fifo);
            assert_eq!(web_surface(&desc, 8192), Err(bad), "{format:?}");
        }
    }

    #[test]
    fn a_browser_presents_with_the_page_so_any_mode_but_fifo_is_unsupported() {
        for mode in [PresentMode::Mailbox, PresentMode::Immediate] {
            let desc = surface(1280, 720, TextureFormat::Bgra8Unorm, mode);
            assert_eq!(
                web_surface(&desc, 8192),
                Err(DeviceError::Unsupported),
                "{mode:?}"
            );
            // what is wrong with the descriptor itself is said first
            let empty = surface(0, 0, TextureFormat::Bgra8Unorm, mode);
            assert_eq!(web_surface(&empty, 8192), Err(DeviceError::BadDescriptor));
        }
    }

    #[test]
    fn only_the_stencil_format_has_a_stencil_part() {
        assert!(has_stencil(TextureFormat::Depth24PlusStencil8));
        assert!(!has_stencil(TextureFormat::Depth24Plus));
        assert!(!has_stencil(TextureFormat::Depth32Float));
        assert!(!has_stencil(TextureFormat::Rgba8Unorm));
    }

    #[test]
    fn a_depth_format_whose_texels_webgpu_takes_no_bytes_for_can_not_be_written() {
        for format in [
            TextureFormat::Depth24Plus,
            TextureFormat::Depth24PlusStencil8,
            TextureFormat::Depth32Float,
        ] {
            assert!(
                !texture_write_fits(format, &write([1, 1, 1], 16, 1), 16),
                "{format:?}"
            );
        }
    }

    #[test]
    fn a_size_of_zero_is_the_rest_of_the_buffer() {
        assert_eq!(buffer_range(100, 0, 0), Some((0, 100)));
        assert_eq!(buffer_range(100, 40, 0), Some((40, 60)));
        assert_eq!(buffer_range(100, 100, 0), Some((100, 0)));
        assert_eq!(buffer_range(0, 0, 0), Some((0, 0)));
    }

    #[test]
    fn a_range_must_be_inside_the_buffer() {
        assert_eq!(buffer_range(100, 40, 60), Some((40, 60)));
        assert_eq!(buffer_range(100, 40, 61), None);
        assert_eq!(buffer_range(100, 101, 0), None);
        assert_eq!(buffer_range(100, 101, 1), None);
        assert_eq!(buffer_range(u64::MAX, 2, u64::MAX), None); // offset + size overflows
    }

    #[test]
    fn a_buffer_write_is_whole_words_inside_the_buffer() {
        assert!(buffer_write_fits(64, 0, 64));
        assert!(buffer_write_fits(64, 60, 4));
        assert!(buffer_write_fits(64, 64, 0));
        assert!(!buffer_write_fits(64, 60, 8)); // past the end
        assert!(!buffer_write_fits(64, 0, 6)); // not a multiple of 4: the browser would throw
        assert!(!buffer_write_fits(64, 2, 4));
        assert!(!buffer_write_fits(64, u64::MAX - 3, 4));
    }

    /// Of 4 bytes a texel.
    const RGBA: TextureFormat = TextureFormat::Rgba8Unorm;

    fn write(size: [u32; 3], bytes_per_row: u32, rows_per_image: u32) -> TextureWrite {
        TextureWrite {
            mip: 0,
            origin: [0; 3],
            size,
            bytes_per_row,
            rows_per_image,
        }
    }

    #[test]
    fn a_texture_write_needs_every_row_but_only_the_texels_of_the_last() {
        // 3 x 2 texels of 4 bytes, rows 16 bytes apart: one whole row, then 12 bytes
        assert!(texture_write_fits(RGBA, &write([3, 2, 1], 16, 2), 28));
        assert!(!texture_write_fits(RGBA, &write([3, 2, 1], 16, 2), 27));
        // two layers: one whole image of 2 rows, one whole row, then 12 bytes
        assert!(texture_write_fits(RGBA, &write([3, 2, 2], 16, 2), 60));
        assert!(!texture_write_fits(RGBA, &write([3, 2, 2], 16, 2), 59));
        // one row needs no stride
        assert!(texture_write_fits(RGBA, &write([3, 1, 1], 0, 0), 12));
        assert!(!texture_write_fits(RGBA, &write([3, 1, 1], 0, 0), 11));
    }

    #[test]
    fn a_stride_shorter_than_a_row_or_an_image_shorter_than_its_rows_is_refused() {
        assert!(!texture_write_fits(RGBA, &write([3, 2, 1], 8, 2), 1024));
        assert!(!texture_write_fits(RGBA, &write([3, 2, 2], 16, 1), 1024));
        assert!(!texture_write_fits(RGBA, &write([3, 1, 2], 8, 1), 1024));
    }

    #[test]
    fn a_stride_that_is_given_is_checked_even_for_one_row_or_one_image() {
        assert!(!texture_write_fits(RGBA, &write([3, 1, 1], 8, 0), 1024));
        assert!(!texture_write_fits(RGBA, &write([3, 2, 1], 16, 1), 1024));
        assert!(texture_write_fits(RGBA, &write([3, 1, 1], 12, 1), 12));
        assert!(texture_write_fits(RGBA, &write([3, 2, 1], 16, 0), 28));
    }

    #[test]
    fn an_empty_write_needs_no_bytes() {
        assert!(texture_write_fits(RGBA, &write([0, 2, 1], 0, 0), 0));
        assert!(texture_write_fits(RGBA, &write([3, 0, 1], 0, 0), 0));
        assert!(texture_write_fits(RGBA, &write([3, 2, 0], 0, 0), 0));
    }

    /// A texture of 16 × 8 with 3 levels, and 4 layers or slices.
    fn target(dimension: TextureDimension) -> CopyTarget {
        CopyTarget {
            format: TextureFormat::Rgba8Unorm,
            width: 16,
            height: 8,
            layers: 4,
            mips: 3,
            samples: 1,
            usage: texture_usage::COPY_DST | texture_usage::TEXTURE_BINDING,
            dimension,
        }
    }

    fn part(mip: u32, origin: [u32; 3], size: [u32; 3]) -> TextureWrite {
        TextureWrite {
            mip,
            origin,
            ..write(size, 0, 0)
        }
    }

    #[test]
    fn a_write_is_inside_a_level_its_texture_has() {
        let array = target(TextureDimension::D2);
        assert!(texture_region_fits(&array, &part(0, [0; 3], [16, 8, 4])));
        assert!(texture_region_fits(&array, &part(2, [2, 1, 3], [2, 1, 1])));
        // a volume's slices halve with its levels, an array's layers do not
        let volume = target(TextureDimension::D3);
        assert!(texture_region_fits(&array, &part(1, [0; 3], [8, 4, 4])));
        assert!(texture_region_fits(&volume, &part(1, [0; 3], [8, 4, 2])));
        assert!(!texture_region_fits(&volume, &part(1, [0; 3], [8, 4, 4])));

        assert!(
            !texture_region_fits(&array, &part(3, [0; 3], [1, 1, 1])),
            "a level it has not"
        );
        assert!(
            !texture_region_fits(&array, &part(1, [0; 3], [16, 8, 1])),
            "level 0's size"
        );
        assert!(!texture_region_fits(
            &array,
            &part(0, [1, 0, 0], [16, 8, 1])
        ));
        assert!(!texture_region_fits(
            &array,
            &part(0, [0, 0, 4], [16, 8, 1])
        ));
        assert!(!texture_region_fits(
            &array,
            &part(0, [u32::MAX, 0, 0], [2, 1, 1])
        ));
    }

    #[test]
    fn a_compressed_level_is_written_in_whole_blocks_and_rows_of_them() {
        let bc7 = TextureFormat::Bc7RgbaUnorm;
        let texture = CopyTarget {
            format: bc7,
            ..target(TextureDimension::D2)
        };
        let of = |mip, origin, size| texture_region_fits(&texture, &part(mip, origin, size));
        assert!(of(0, [4, 4, 0], [12, 4, 1]));
        // the level of 4 x 2 texels is one block
        assert!(of(2, [0; 3], [4, 4, 1]));
        assert!(!of(2, [0; 3], [4, 2, 1]));
        assert!(!of(2, [0; 3], [8, 4, 1]));
        assert!(!of(0, [2, 0, 0], [4, 4, 1]));
        // 4 x 2 blocks of 16 bytes
        assert!(texture_write_fits(bc7, &write([16, 8, 1], 64, 2), 128));
        assert!(!texture_write_fits(bc7, &write([16, 8, 1], 64, 2), 127));
        assert!(!texture_write_fits(bc7, &write([16, 8, 1], 32, 2), 128));
    }

    #[test]
    fn a_write_needs_copy_dst_one_sample_and_a_depths_whole_level() {
        let array = target(TextureDimension::D2);
        let all = part(0, [0; 3], [16, 8, 1]);
        let sampled = CopyTarget {
            usage: texture_usage::TEXTURE_BINDING,
            ..array
        };
        assert!(!texture_region_fits(&sampled, &all));
        assert!(!texture_region_fits(
            &CopyTarget {
                samples: 4,
                ..array
            },
            &all
        ));
        let depth = CopyTarget {
            format: TextureFormat::Depth16Unorm,
            ..array
        };
        assert!(texture_region_fits(&depth, &all));
        assert!(!texture_region_fits(&depth, &part(0, [0; 3], [8, 8, 1])));
    }

    #[test]
    fn a_sampler_s_lod_clamps_are_finite_numbers() {
        let ok = |lod_min: f32, lod_max: f32| {
            sampler_numbers_finite(&SamplerDesc {
                label: "sampler",
                address: [AddressMode::Repeat; 3],
                mag: FilterMode::Linear,
                min: FilterMode::Linear,
                mip: FilterMode::Linear,
                compare: None,
                lod_min,
                lod_max,
                anisotropy: 1,
            })
        };
        assert!(ok(0.0, 32.0));
        assert!(ok(0.0, 0.0));
        // what the browser's validation refuses without a throw is not this check's to refuse
        assert!(ok(-1.0, 4.0));
        assert!(ok(2.0, 1.0));
        assert!(!ok(f32::NAN, 32.0));
        assert!(!ok(0.0, f32::NAN));
        assert!(!ok(0.0, f32::INFINITY));
        assert!(!ok(f32::NEG_INFINITY, 32.0));
    }

    #[test]
    fn a_buffer_is_within_the_device_s_limit_and_a_number_the_browser_takes() {
        const MOST: u64 = 268_435_456; // WebGPU's default maxBufferSize
        let size = Some("a buffer has a size, within maxBufferSize");
        assert_eq!(buffer_refusal(1, 8, MOST), None);
        assert_eq!(buffer_refusal(MOST, 8, MOST), None);
        assert_eq!(buffer_refusal(MOST + 1, 8, MOST), size);
        assert_eq!(buffer_refusal(0, 8, MOST), size);
        assert_eq!(buffer_refusal(4, 0, MOST), Some("a buffer has a usage"));
        assert_eq!(buffer_refusal((1 << 53) - 1, 8, u64::MAX), None);
        assert_eq!(buffer_refusal(1 << 53, 8, u64::MAX), size);
    }

    #[test]
    fn a_pass_s_clears_and_viewports_are_finite_numbers() {
        let ok = |red: f64, depth: f32, x: f32| {
            let color = [ColorAttachment {
                view: TextureViewId(1),
                load: ColorLoad::Clear([red, 0.0, 0.0, 1.0]),
                store: true,
            }];
            let desc = RenderPassDesc {
                label: "pass",
                color: &color,
                depth: Some(DepthAttachment {
                    view: TextureViewId(2),
                    load: DepthLoad::Clear(depth),
                    store: true,
                }),
                timestamp: None,
            };
            let viewport = PassCommand::SetViewport {
                x,
                y: 0.0,
                width: 8.0,
                height: 8.0,
                min_depth: 0.0,
                max_depth: 1.0,
            };
            pass_numbers_finite(&desc, &[viewport])
        };
        assert!(ok(-3.0, 1.0, 0.5));
        assert!(!ok(f64::NAN, 1.0, 0.5));
        assert!(!ok(0.0, f32::NAN, 0.5));
        assert!(!ok(0.0, 1.0, f32::INFINITY));
    }

    #[test]
    fn an_indexed_draw_of_a_strip_is_found_and_a_strip_s_plain_draw_is_not() {
        let set = |id| PassCommand::SetPipeline(PipelineId(id));
        let indexed = PassCommand::DrawIndexed {
            first_index: 0,
            index_count: 4,
            base_vertex: 0,
            first_instance: 0,
            instance_count: 1,
        };
        let plain = PassCommand::Draw {
            first_vertex: 0,
            vertex_count: 4,
            first_instance: 0,
            instance_count: 1,
        };
        let found = |commands: &[PassCommand]| draws_an_indexed_strip(commands, |id| id.0 == 1);
        assert!(!found(&[set(1), plain, set(2), indexed]));
        assert!(found(&[set(2), indexed, set(1), indexed]));
    }

    #[test]
    fn a_bind_groups_dynamic_offsets_are_inside_the_pass_s_or_refused() {
        assert_eq!(dynamic_offsets(0, 0, 0), Some(0..0));
        assert_eq!(dynamic_offsets(1, 2, 3), Some(1..3));
        assert_eq!(dynamic_offsets(3, 0, 3), Some(3..3));
        assert_eq!(dynamic_offsets(2, 2, 3), None);
        assert_eq!(dynamic_offsets(4, 0, 3), None);
        assert_eq!(dynamic_offsets(u32::MAX, u32::MAX, 16), None);
    }

    #[test]
    fn a_dispatch_past_the_device_s_workgroups_a_dimension_does_not_fit() {
        // WebGPU's default limit.
        let most = 65_535;
        assert!(dispatch_fits([0, 0, 0], most));
        assert!(dispatch_fits([most, 1, 1], most));
        assert!(dispatch_fits([most, most, most], most));
        assert!(!dispatch_fits([most + 1, 1, 1], most));
        assert!(!dispatch_fits([1, most + 1, 1], most));
        assert!(!dispatch_fits([1, 1, u32::MAX], most));
    }

    #[test]
    fn the_largest_write_does_not_overflow() {
        let all = u32::MAX;
        assert!(!texture_write_fits(
            TextureFormat::R8Unorm,
            &write([all, all, all], all, all),
            usize::MAX
        ));
    }
}
