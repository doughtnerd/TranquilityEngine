//! The render core's boundary layout (ADR 0827; `docs/design/0827-render-core/api-and-models.md` section 4.1, with the
//! proof's tables and records in `proof-layouts.md` as amended by rulings R34 and R38 to R45): every table and record
//! the TypeScript side and the core share, declared once with `myco-wire` (`wire_columns!` for the row tables and the
//! lists, `wire_record!` for the records), and the version hash both sides compare at start (section 4.3).
//!
//! - [`tables`] holds the declarations and [`FAMILY`], the list the generator and [`ABI_VERSION`] read;
//! - [`status`] holds the export status codes;
//! - [`exports`] lists the module's exports with each one's allocation class, from which the generated `MAY_GROW` is
//!   written;
//! - the binary `render-abi-gen` writes `src/engine/render/core/abi.generated.ts` from [`FAMILY`] (`--check` reports a
//!   file that differs); `npm run build:render` runs it.
//!
//! The most stable crate of the workspace: it depends on nothing but `myco-wire` (architecture.md section 1), and is
//! `no_std` (the generator binary and its tests use `std`).

#![no_std]

pub mod exports;
pub mod status;
pub mod tables;

pub use status::Status;
pub use tables::{
    drawable_flags, frame_flags, packet_flags, plan_flags, AmbientOcclusion, AssetReady, Batch,
    Capacities, CascadeView, Caster, CloudValues, ClusterModel, ClusterPage, CookieRect,
    CoreConfig, Counters, CrowdAgent, CrowdArchetype, Decal, DeviceLost, DeviceRestored,
    Diagnostics, DownGrid, DrawLogEntry, Drawable, Error, FieldInstance, FogVolume, FrameDone,
    FrameSettings, GlobalIllumination, IesProfile, Instance, Light, Lightmap, LodGroup, Material,
    Mesh, MeshField, MorphWeight, Moved, Occluder, OccluderGeometry, OverlayRange, OverlayVertex,
    PacketHeader, PacketSection, Pass, PassRange, PassTime, PipelineDone, PlanSummary, Probe,
    QueryRay, QueryRect, RayHit, Readback, RingHeader, SkinInstance, SkyValues, StaticBlock,
    Submesh, Terrain, TerrainDetail, TerrainPatch, View, ViewInputs, ViewParams, ViewRequest,
    VirtualShadows, CONSTS, FAMILY,
};

/// The record trait (`decode`, `encode_into`) and its error, for the crates that read and write the records.
pub use myco_wire::{WireError, WireRecord};

/// The render family's id: the high byte of its records' opcodes (`myco-wire`'s rule: unique, never reused; the
/// animation and tween families hold 1 to 10).
pub const RENDER: u8 = 32;

/// The render family's version, written in every record's header.
pub const RENDER_VERSION: u16 = 1;

/// What `abi_version()` returns and the generated TypeScript compares before any other call (section 4.3): the
/// FNV-1a hash of every descriptor of [`FAMILY`], so a layout change cannot keep the old number.
pub const ABI_VERSION: u32 = FAMILY.version_hash();
