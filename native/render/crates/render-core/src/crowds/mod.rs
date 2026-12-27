//! Crowds in the core frame (task D8c′ of CM3; ADR 0786 is the TypeScript renderer's): what the four crowd kinds
//! (`passes/kinds/crowd_shadow_cull.rs`, `crowds.rs`, `crowd_animated.rs`, `crowd_cards.rs`) share.
//!
//! - [`layout`]: the GPU records, in words, and the host's bake.
//! - [`plan`]: the frame from the scene's rows: views, bins, agents, the poses the agents show; and the crowds'
//!   boxes for the shadow plan.
//! - [`twin`]: the kernels and the vertex pull as plain functions over those words.
//! - [`kernels`]: the WGSL, put together.
//!
//! # A frame
//!
//! 1. **The frame's records** are written, with two poses an agent (now, and the frame before's, for velocity). The
//!    core keeps the pose an agent showed, so a far agent's every second frame shows last frame's pose again
//!    (Babylon's `crowdPaletteDue`), and no GPU buffer is read across frames.
//! 2. **The palettes**: a thread a joint, both poses of every agent that draws skinned.
//! 3. **The cull**, a dispatch a view inside one pass (R112): the shadow maps' before the shadow passes, the
//!    cameras' before the geometry pass. Each bin has a range of the draw list as long as the agents that may reach
//!    it, which the plan counts from their tiers, so an agent takes its slot as it passes: no count, prefix sum or
//!    scatter, and no overflow. The range costs a word an agent a view.
//! 4. **The draws**: one indirect draw a bin a view (an archetype's LOD slot), from a first vertex of its own
//!    (R126), its vertices pulled from the bake and the palettes. A part of more than [`layout::CROWD_STEP`] corners
//!    is several instances an agent. Pulling reuses no vertex between triangles, as the clusters' draws do not.
//!
//! No view tests occlusion, as the clusters' do not yet.

pub mod kernels;
pub mod layout;
pub mod plan;
pub mod twin;
