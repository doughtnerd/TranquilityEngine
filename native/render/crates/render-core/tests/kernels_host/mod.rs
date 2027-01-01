//! Chains of the engine's own generated kernels (`render_core::kernels`) for the tests that run them: every resource
//! their bindings name, from the tables of the module that makes it.

#![allow(dead_code)]

use super::chain_host::{Chained, RANGE};
use super::kinds_host::Scene;
use render_core::graph::names;
use render_core::graph::spec::{
    Bind, Binding, ChainSpec, Create, Dispatch, Given, GivenTexture, Link, Made, PassSpec, Source,
    Start, Step, GIVEN_MOST, GIVEN_TEXTURES_MOST,
};
use render_core::graph::TextureDecl;
use render_core::kernels::{field, gi, lights, vsm, Kernel, Tier};
use render_device::{
    buffer_usage, texture_usage, BufferDesc, Caps, Device, TextureDesc, TextureDimension,
    TextureFormat, TextureSampleType, TextureViewDesc, TextureViewDimension,
};
use render_null::DEFAULT_CAPS;

/// The camera every size is of: small, for the null device only checks them.
pub const CAMERA: [u32; 2] = [256, 128];

/// A desktop GPU's: what the four modules need beyond WebGPU's floor.
pub const DESKTOP: Caps = Caps {
    max_storage_buffers: 16,
    texture_formats_tier1: true,
    ..DEFAULT_CAPS
};

fn leak<T>(items: Vec<T>) -> &'static [T] {
    Box::leak(items.into_boxed_slice())
}

/// The module's tier that makes `name`, and whether each camera has its own.
fn made(name: &str, quality: &str) -> Option<(Create, bool, Option<Start<'static>>)> {
    let tiers = [vsm::TIERS, field::TIERS, lights::TIERS, gi::TIERS];
    tiers.into_iter().find_map(|tiers| {
        let tier = Tier::of(tiers, quality)?;
        if let Some(buffer) = tier.buffer(name) {
            return Some((buffer.create(CAMERA), buffer.of_view, buffer.start()));
        }
        let texture = tier.texture(name)?;
        Some((texture.create(CAMERA), texture.of_view, None))
    })
}

/// A target of the geometry pass, which here nothing writes: the test's own texture of its format, under its own name.
fn target(name: &'static str) -> (&'static str, Create) {
    let of = |(known, _): &&(&str, TextureFormat)| *known == name;
    let (_, format) = names::FORMATS
        .iter()
        .find(of)
        .unwrap_or_else(|| panic!("nothing makes {name}"));
    let own: &'static str = Box::leak(format!("kernels.{name}").into_boxed_str());
    let decl = TextureDecl::fixed(*format, CAMERA[0], CAMERA[1]).persistent();
    (
        own,
        Create {
            name: own,
            made: Made::Texture(decl),
        },
    )
}

/// How a kernel no buffer sizes is dispatched here: one group.
pub fn dispatch(kernel: &Kernel) -> Dispatch {
    match kernel.sized_by {
        Some(_) => kernel.sized(),
        None => Dispatch::Fixed([1, 1, 1]),
    }
}

/// `kernels` as a chain over `links` and the graph views `views`, with everything it binds made by the tables of
/// `quality` (the geometry pass's targets by the test) and what it is given made on the scene's device.
pub fn chained(
    scene: &mut Scene,
    kernels: &[Kernel],
    quality: &str,
    uploads: &'static [&'static str],
    links: Vec<Link<'static>>,
    views: &[u16],
) -> Chained {
    let (mut creates, mut of_view, mut starts) =
        (Vec::<Create>::new(), Vec::<Create>::new(), Vec::new());
    let mut given: Vec<Option<Bind>> = vec![None; GIVEN_TEXTURES_MOST];
    let mut specs: Vec<PassSpec<'static>> = Vec::new();
    for (at, kernel) in kernels.iter().enumerate() {
        let steps = leak(vec![Step {
            entry: kernel.entry,
            dispatch: dispatch(kernel),
        }]);
        let mut bindings: Vec<Binding> = kernel.bindings.to_vec();
        for binding in &mut bindings {
            let name = match binding.source {
                Source::Graph(name)
                | Source::GraphOfView(name)
                | Source::GraphOfViewElse(name, _)
                | Source::Before(name) => name,
                Source::Given(slot) => {
                    if !matches!(binding.bind, Bind::Sampler { .. }) {
                        given[usize::from(slot)] = Some(binding.bind);
                    }
                    continue;
                }
            };
            let (create, per_view, start) = made(name, quality).unwrap_or_else(|| {
                let (own, create) = target(name);
                binding.source = Source::GraphOfView(own);
                (create, true, None)
            });
            let list = if per_view { &mut of_view } else { &mut creates };
            if !list.iter().any(|known| known.name == create.name) {
                list.push(create);
                starts.extend(start.filter(|_| !uploads.contains(&create.name)));
            }
        }
        // what sizes it is made by its module too
        if let Some((name, _)) = kernel.sized_by {
            let (create, _, _) = made(name, quality).expect("its sizes");
            if !creates.iter().any(|known| known.name == name) {
                creates.push(create);
            }
        }
        specs.push(PassSpec {
            bindings: leak(bindings),
            ..kernel.spec(RANGE, 1 + at as u32, steps)
        });
    }
    let chain = ChainSpec {
        creates: leak(creates),
        creates_of_view: leak(of_view),
        uploads,
        starts: leak(starts),
        kernels: leak(specs),
        ..ChainSpec::new("kernels", "kernels/chain/all")
    };
    Chained {
        given: (0..GIVEN_MOST).map(|_| buffer(scene)).collect(),
        textures: given.iter().map(|bind| texture(scene, *bind)).collect(),
        ..Chained::new(chain, leak(links), views)
    }
}

fn buffer(scene: &mut Scene) -> Given {
    let desc = BufferDesc {
        label: "kernels/buffer/given",
        size: 65536,
        usage: buffer_usage::STORAGE,
    };
    Given {
        buffer: scene.device.buffer_create(&desc).unwrap(),
        generation: 1,
        size: 65536,
    }
}

/// A texture as `bind` wants to see one.
fn texture(scene: &mut Scene, bind: Option<Bind>) -> GivenTexture {
    let Some(Bind::Texture { sample, dimension }) = bind else {
        return GivenTexture::default();
    };
    assert!(matches!(sample, TextureSampleType::Float { .. }));
    let volume = dimension == TextureViewDimension::D3;
    let cube = dimension == TextureViewDimension::Cube;
    let texture = scene.device.texture_create(&TextureDesc {
        label: "kernels/texture/given",
        width: 4,
        height: 4,
        depth_or_layers: if volume {
            4
        } else if cube {
            6
        } else {
            1
        },
        mip_levels: 1,
        samples: 1,
        dimension: if volume {
            TextureDimension::D3
        } else {
            TextureDimension::D2
        },
        format: TextureFormat::Rgba8Unorm,
        usage: texture_usage::TEXTURE_BINDING,
    });
    let desc = TextureViewDesc::cubes("kernels/view/given", 0, 1);
    let desc = TextureViewDesc {
        dimension,
        layer_count: if cube { 6 } else { 1 },
        ..desc
    };
    let view = scene
        .device
        .texture_view_create(texture.unwrap(), &desc)
        .unwrap();
    GivenTexture {
        view,
        generation: 1,
    }
}

/// The virtual maps' longest chain, marking to finish: the frame's kernels, then for each of two cameras its marks and
/// its pages' work, in the order the engine runs them.
pub fn marking_to_finish(scene: &mut Scene) -> Chained {
    let frame: &'static [u8] = vsm::ORDER[0];
    let of_view: &'static [u8] = leak([vsm::ORDER[1], vsm::ORDER[2]].concat());
    let links = vec![
        Link {
            kernels: frame,
            repeat: 0,
        },
        Link {
            kernels: of_view,
            repeat: 1,
        },
        Link {
            kernels: of_view,
            repeat: 2,
        },
    ];
    let last = usize::from(*of_view.iter().max().unwrap());
    let mut chained = chained(
        scene,
        &vsm::KERNELS[..=last],
        "high",
        &["vsm.params"],
        links,
        &[1, 2],
    );
    chained.params = (
        "vsm.params",
        vec![0; vsm::layout::params::SLOT_BYTES as usize * 3],
    );
    chained
}
