//! The pass kinds and phases of a camera's frame (task D1; design row D1, "36 pass kinds"; `architecture.md` §10,
//! "ADR 0779's order is a table of phases in `rc-graph`"): what a pass declares itself as ([`super::PassBuilder::kind`],
//! [`super::PassBuilder::phase`]) so the graph orders it, and what a pipeline key's pass byte names
//! (`api-and-models.md` §3.4: `pass: u8`, "PassKind, 36 values, `render/passPlan.ts`").

/// A place in the frame's order (ADR 0779 §2 and §4's queue table, `architecture.md` §10). Passes run phase by phase;
/// within a phase, the kinds in their [`PassKind::ALL`] order, then the passes that name only a phase, each group in
/// the order declared, unless a pass says it runs `after` another.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(u8)]
pub enum Phase {
    /// Shadow maps: cascades, local spot maps and point faces.
    Shadows,
    /// The camera's clear, the geometry pass (depth, normals, reflectivity, albedo, velocity) and the DBuffer.
    Geometry,
    /// What the opaque materials read and is made from the geometry pass: many lights, GI, planar views, ambient
    /// occlusion, contact shadows, 2D lights, the volumetric inputs.
    ScreenEffects,
    /// The opaque colour pass (and hair's prepass before it).
    Opaque,
    /// Decals over the opaque image.
    Decals,
    /// What finishes the opaque image: subsurface, SSGI, SSR, the volumetric apply.
    Finishing,
    /// The copy of the finished opaque image (and its mips) the transmissive queue reads.
    SceneColourCopy,
    /// The transmissive queue.
    Transmissive,
    /// The transparent queue, and its low-resolution part.
    Transparent,
    /// TAA, the temporal upscaler and what they need first (the reactive mask, the flares' occlusion).
    Upscale,
    /// Post: exposure through the finish (the tone map) and FXAA.
    Post,
    /// Overlays drawn over the finished picture.
    Overlay,
    /// The game's UI.
    Ui,
}

impl Phase {
    /// Every phase, in the frame's order.
    pub const ALL: [Phase; 13] = [
        Phase::Shadows,
        Phase::Geometry,
        Phase::ScreenEffects,
        Phase::Opaque,
        Phase::Decals,
        Phase::Finishing,
        Phase::SceneColourCopy,
        Phase::Transmissive,
        Phase::Transparent,
        Phase::Upscale,
        Phase::Post,
        Phase::Overlay,
        Phase::Ui,
    ];
}

/// One kind of pass in a camera's part of the frame: the 36 of `src/engine/render/passPlan.ts` (`PassKind`), in the
/// order that file's `planCamera` pushes them, which is the order they run in, but for one: [`PassKind::Ao`] runs before
/// the opaque pass, whose indirect light it darkens, where Babylon's darkens the finished picture (ruling R163). The
/// discriminant is the pipeline key's pass byte.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[repr(u8)]
pub enum PassKind {
    Clear,
    Geometry,
    Dbuffer,
    DecalResolve,
    ManyLights,
    Gi,
    GiReflections,
    Planar,
    Ao,
    ContactShadows,
    Lights2d,
    Volumetric,
    HairPrepass,
    Render,
    Decals,
    DecalEmissive,
    Subsurface,
    Ssgi,
    Ssr,
    VolumetricApply,
    SceneColor,
    Lowres,
    LensFlareOcclusion,
    Reactive,
    Upscale,
    Taa,
    Exposure,
    Dof,
    MotionBlur,
    Panini,
    LensFlare,
    Bloom,
    Sslf,
    Ca,
    Finish,
    Fxaa,
}

impl PassKind {
    /// Every kind, in the order they run.
    pub const ALL: [PassKind; 36] = [
        PassKind::Clear,
        PassKind::Geometry,
        PassKind::Dbuffer,
        PassKind::DecalResolve,
        PassKind::ManyLights,
        PassKind::Gi,
        PassKind::GiReflections,
        PassKind::Planar,
        PassKind::Ao,
        PassKind::ContactShadows,
        PassKind::Lights2d,
        PassKind::Volumetric,
        PassKind::HairPrepass,
        PassKind::Render,
        PassKind::Decals,
        PassKind::DecalEmissive,
        PassKind::Subsurface,
        PassKind::Ssgi,
        PassKind::Ssr,
        PassKind::VolumetricApply,
        PassKind::SceneColor,
        PassKind::Lowres,
        PassKind::LensFlareOcclusion,
        PassKind::Reactive,
        PassKind::Upscale,
        PassKind::Taa,
        PassKind::Exposure,
        PassKind::Dof,
        PassKind::MotionBlur,
        PassKind::Panini,
        PassKind::LensFlare,
        PassKind::Bloom,
        PassKind::Sslf,
        PassKind::Ca,
        PassKind::Finish,
        PassKind::Fxaa,
    ];

    /// The pipeline key's pass byte, and the kind's place in [`Self::ALL`].
    pub const fn index(self) -> u8 {
        self as u8
    }

    /// The kind of pass byte `index`, if there is one.
    pub const fn from_index(index: u8) -> Option<PassKind> {
        if (index as usize) < PassKind::ALL.len() {
            Some(PassKind::ALL[index as usize])
        } else {
            None
        }
    }

    /// Its name in `passPlan.ts` (`"motionBlur"`), the name the editor and Babylon's frame know it by.
    pub const fn name(self) -> &'static str {
        match self {
            PassKind::Clear => "clear",
            PassKind::Geometry => "geometry",
            PassKind::Dbuffer => "dbuffer",
            PassKind::DecalResolve => "decalResolve",
            PassKind::ManyLights => "manyLights",
            PassKind::Gi => "gi",
            PassKind::GiReflections => "giReflections",
            PassKind::Planar => "planar",
            PassKind::ContactShadows => "contactShadows",
            PassKind::Lights2d => "lights2d",
            PassKind::Volumetric => "volumetric",
            PassKind::HairPrepass => "hairPrepass",
            PassKind::Render => "render",
            PassKind::Decals => "decals",
            PassKind::DecalEmissive => "decalEmissive",
            PassKind::Subsurface => "subsurface",
            PassKind::Ssgi => "ssgi",
            PassKind::Ssr => "ssr",
            PassKind::VolumetricApply => "volumetricApply",
            PassKind::SceneColor => "sceneColor",
            PassKind::Lowres => "lowres",
            PassKind::LensFlareOcclusion => "lensFlareOcclusion",
            PassKind::Reactive => "reactive",
            PassKind::Upscale => "upscale",
            PassKind::Taa => "taa",
            PassKind::Exposure => "exposure",
            PassKind::Ao => "ao",
            PassKind::Dof => "dof",
            PassKind::MotionBlur => "motionBlur",
            PassKind::Panini => "panini",
            PassKind::LensFlare => "lensFlare",
            PassKind::Bloom => "bloom",
            PassKind::Sslf => "sslf",
            PassKind::Ca => "ca",
            PassKind::Finish => "finish",
            PassKind::Fxaa => "fxaa",
        }
    }

    /// The kind named `name` in `passPlan.ts`.
    pub fn from_name(name: &str) -> Option<PassKind> {
        PassKind::ALL.iter().copied().find(|kind| kind.name() == name)
    }

    /// The phase it runs in. Monotonic over [`Self::ALL`].
    pub const fn phase(self) -> Phase {
        match self {
            PassKind::Clear | PassKind::Geometry | PassKind::Dbuffer | PassKind::DecalResolve => {
                Phase::Geometry
            }
            PassKind::ManyLights
            | PassKind::Gi
            | PassKind::GiReflections
            | PassKind::Planar
            | PassKind::Ao
            | PassKind::ContactShadows
            | PassKind::Lights2d
            | PassKind::Volumetric => Phase::ScreenEffects,
            PassKind::HairPrepass | PassKind::Render => Phase::Opaque,
            PassKind::Decals | PassKind::DecalEmissive => Phase::Decals,
            PassKind::Subsurface | PassKind::Ssgi | PassKind::Ssr | PassKind::VolumetricApply => {
                Phase::Finishing
            }
            PassKind::SceneColor => Phase::SceneColourCopy,
            PassKind::Lowres => Phase::Transparent,
            PassKind::LensFlareOcclusion
            | PassKind::Reactive
            | PassKind::Upscale
            | PassKind::Taa => Phase::Upscale,
            PassKind::Exposure
            | PassKind::Dof
            | PassKind::MotionBlur
            | PassKind::Panini
            | PassKind::LensFlare
            | PassKind::Bloom
            | PassKind::Sslf
            | PassKind::Ca
            | PassKind::Finish
            | PassKind::Fxaa => Phase::Post,
        }
    }
}

/// What a pass does with the device (`api-and-models.md` §2.2 `PassSpec.kind`): what accesses it may make
/// ([`super::PassBuilder::work`]; raster unless a pass says otherwise).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum PassWork {
    /// A render pass that draws meshes: colour and depth attachments, sampled reads.
    #[default]
    Raster,
    /// A render pass that draws one full-screen triangle: colour (and depth) attachments, sampled reads.
    Fullscreen,
    /// A compute pass: sampled and storage reads and writes; no attachment.
    Compute,
    /// Copies between textures: copy sources and destinations only.
    Copy,
}
