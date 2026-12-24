#![allow(clippy::all)]
#[path = "../../common/scene.rs"]
pub mod scene;
#[path = "../../common/core.rs"]
pub mod core;
#[cfg(target_arch = "wasm32")]
#[path = "../../common/web.rs"]
mod web;
