//! The modules' texts. They are about 400 KB, and a kind that names one constant would link all of a module's into
//! every game's download, so the browser's module (wasm without `linked-kernel-texts`) holds a short **marker** in a
//! text's place: the file is beside the wasm (`myco_render.<module>.wgsl`, copied by `native/render/build.mjs`), the
//! host fetches it when [`wanted`] first says so and hands it over once ([`give`]). `cargo test` and the null-device
//! build link the texts from the source.
//!
//! **Until a text is there** a spec of it asks for no pipeline ([`there`]), so the runner leaves its passes out as it
//! does while a pipeline compiles. A key asked for without a text would fail for good.
//!
//! The state is the module instance's, not a core's: a core made again, and a device that replaced a lost one, find
//! the texts already there.

use alloc::boxed::Box;
use alloc::string::String;
use core::sync::atomic::{AtomicPtr, AtomicU32, Ordering};

/// A module of the generated kernels; its number is its bit in [`wanted`] and the argument of [`give`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Module {
    Vsm,
    Field,
    Lights,
    Gi,
}

const MODULES: [Module; 4] = [Module::Vsm, Module::Field, Module::Lights, Module::Gi];

impl Module {
    /// What stands in a text's place. A NUL, which no WGSL holds.
    pub const fn marker(self) -> &'static str {
        match self {
            Module::Vsm => "\0kernels:vsm",
            Module::Field => "\0kernels:field",
            Module::Lights => "\0kernels:lights",
            Module::Gi => "\0kernels:gi",
        }
    }

    /// The length and hash of the text the kernels' ranges were made of: a file of another build is refused, not cut.
    fn stamp(self) -> (usize, u32) {
        match self {
            Module::Vsm => const { stamp(include_str!("vsm.wgsl")) },
            Module::Field => const { stamp(include_str!("field.wgsl")) },
            Module::Lights => const { stamp(include_str!("lights.wgsl")) },
            Module::Gi => const { stamp(include_str!("gi.wgsl")) },
        }
    }
}

/// FNV-1a, made when the crate is compiled: the text itself is not linked for it.
#[allow(long_running_const_eval)]
const fn stamp(text: &str) -> (usize, u32) {
    let bytes = text.as_bytes();
    let mut hash = 0x811c_9dc5_u32;
    let mut at = 0;
    while at < bytes.len() {
        hash = (hash ^ bytes[at] as u32).wrapping_mul(0x0100_0193);
        at += 1;
    }
    (bytes.len(), hash)
}

static GIVEN: [AtomicPtr<String>; 4] = [const { AtomicPtr::new(core::ptr::null_mut()) }; 4];
static WANTED: AtomicU32 = AtomicU32::new(0);
static REFUSED: AtomicU32 = AtomicU32::new(0);

fn given(module: Module) -> Option<&'static str> {
    let at = GIVEN[module as usize].load(Ordering::Acquire);
    // SAFETY: only `give` stores here, a pointer it leaked and never frees or writes again.
    unsafe { at.as_ref() }.map(String::as_str)
}

/// The text `module` stands for: itself when it is a text, the module's given one when it is a marker; `None` while
/// that is not there.
pub fn read(module: &str) -> Option<&str> {
    match MODULES.iter().find(|of| of.marker() == module) {
        Some(&of) => given(of),
        None => Some(module),
    }
}

/// Whether [`read`] would answer. A marker whose text is not there is wanted from now on.
pub fn there(module: &str) -> bool {
    let Some(&of) = MODULES.iter().find(|of| of.marker() == module) else {
        return true;
    };
    let there = given(of).is_some();
    if !there {
        WANTED.fetch_or(1 << of as u32, Ordering::Relaxed);
    }
    there
}

/// The modules a pass has asked for that have neither a text nor a refusal, a bit each.
pub fn wanted() -> u32 {
    let mut done = REFUSED.load(Ordering::Relaxed);
    for of in MODULES {
        done |= u32::from(given(of).is_some()) << of as u32;
    }
    WANTED.load(Ordering::Relaxed) & !done
}

/// Takes the file of module `module` (its bit's number), or with `None` that it did not load. False when no text is
/// taken: no such module, no file, no memory, or not the text this build's ranges were made of. A module refused is
/// off: it is not wanted again.
pub fn give(module: u32, file: Option<&[u8]>) -> bool {
    let Some(&of) = MODULES.get(module as usize) else {
        return false;
    };
    if given(of).is_some() {
        return true;
    }
    let text = file.and_then(|bytes| {
        let text = core::str::from_utf8(bytes).ok()?;
        let mut own = String::new();
        own.try_reserve_exact(text.len()).ok()?;
        // A checkout or an editor on Windows may have ended the lines its own way; no text here holds a CR.
        text.split('\r').for_each(|part| own.push_str(part));
        (stamp(&own) == of.stamp()).then_some(own)
    });
    match text {
        Some(text) => {
            GIVEN[of as usize].store(Box::into_raw(Box::new(text)), Ordering::Release);
            true
        }
        None => {
            REFUSED.fetch_or(1 << of as u32, Ordering::Relaxed);
            false
        }
    }
}

macro_rules! text {
    ($name:ident, $module:ident, $file:literal) => {
        #[cfg(any(feature = "kernel-texts-beside", all(target_arch = "wasm32", not(feature = "linked-kernel-texts"))))]
        pub(super) const $name: &str = Module::$module.marker();
        #[cfg(not(any(feature = "kernel-texts-beside", all(target_arch = "wasm32", not(feature = "linked-kernel-texts")))))]
        pub(super) const $name: &str = include_str!($file);
    };
}

text!(VSM, Vsm, "vsm.wgsl");
text!(FIELD, Field, "field.wgsl");
text!(LIGHTS, Lights, "lights.wgsl");
text!(GI, Gi, "gi.wgsl");
