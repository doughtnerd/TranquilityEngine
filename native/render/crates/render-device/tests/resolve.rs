//! The rules of a resolve every backend checks before it records (task D1b): `resolve_check`, `sample_count_valid`
//! and `TextureFormat::resolves`, against WebGPU's core (a multisampled attachment of 4 samples, of a format that
//! resolves, into a single-sampled texture of its format and size).

use render_device::{resolve_check, sample_count_valid, DeviceError, ResolveShape, TextureFormat};

const FROM: ResolveShape = ResolveShape {
    format: TextureFormat::Rgba16Float,
    samples: 4,
    size: [640, 360],
};
const INTO: ResolveShape = ResolveShape { samples: 1, ..FROM };

#[test]
fn a_multisampled_attachment_resolves_into_a_single_sampled_texture_of_its_format_and_size() {
    assert_eq!(resolve_check(&FROM, &INTO), Ok(()));
    let refused = [
        ("into a multisampled texture", FROM, FROM),
        ("from a single-sampled attachment", INTO, INTO),
        (
            "into another format",
            FROM,
            ResolveShape {
                format: TextureFormat::Rgba8Unorm,
                ..INTO
            },
        ),
        (
            "into another size",
            FROM,
            ResolveShape {
                size: [320, 180],
                ..INTO
            },
        ),
        ("of 2 samples", ResolveShape { samples: 2, ..FROM }, INTO),
        (
            "of R32Float",
            ResolveShape {
                format: TextureFormat::R32Float,
                ..FROM
            },
            ResolveShape {
                format: TextureFormat::R32Float,
                ..INTO
            },
        ),
        (
            "of a depth format",
            ResolveShape {
                format: TextureFormat::Depth32Float,
                ..FROM
            },
            ResolveShape {
                format: TextureFormat::Depth32Float,
                ..INTO
            },
        ),
    ];
    for (case, from, into) in refused {
        assert_eq!(
            resolve_check(&from, &into),
            Err(DeviceError::BadDescriptor),
            "{case}"
        );
    }
}

#[test]
fn webgpu_gives_a_texture_one_sample_or_four() {
    let valid: Vec<u32> = (0..=16).filter(|&n| sample_count_valid(n)).collect();
    assert_eq!(valid, [1, 4]);
    assert!(TextureFormat::Rgba8Unorm.resolves() && TextureFormat::Bgra8Unorm.resolves());
    assert!(!TextureFormat::R32Float.resolves() && !TextureFormat::Depth24Plus.resolves());
}
