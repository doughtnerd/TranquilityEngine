#![allow(clippy::all)]
#[path = "../../common/scene.rs"]
mod scene;
#[path = "../../common/core.rs"]
mod core;
#[cfg(target_arch = "wasm32")]
#[path = "../../common/web.rs"]
mod web;
