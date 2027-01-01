//! The generated kernels' texts (CM4, task KT), which the browser's module loads instead of linking
//! (`render_core::kernels::texts`). Neither call needs a core: the texts are the instance's. `CoreHost` is their
//! caller (`src/engine/render/core/kernelTexts.ts`). The host writes a file into a block of this group's own:
//! `buffer_stage`'s is the host buffers' alone, which keep its address.

use std::cell::RefCell;

use render_core::kernels::texts;

use crate::{address, bytes};

thread_local! {
    static STAGE: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

/// `kernel_texts_wanted() -> u32` (A0): the modules whose text a pass has asked for and that have none yet and no
/// refusal: bit 0 the virtual shadow maps, 1 the distance field, 2 many lights, 3 global illumination.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn kernel_texts_wanted() -> u32 {
    texts::wanted()
}

/// `kernel_text_stage(len) -> u32` (A1): the address of `len` bytes for the next [`kernel_text`], which gives the
/// block back. 0 when there is no memory.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn kernel_text_stage(len: u32) -> u32 {
    STAGE.with_borrow_mut(|stage| {
        stage.clear();
        if stage.try_reserve_exact(len as usize).is_err() {
            return 0;
        }
        stage.resize(len as usize, 0);
        address(stage.as_mut_ptr())
    })
}

/// `kernel_text(module, ptr, len) -> u32` (A1): takes the file of module `module` (its bit's number) from `len` bytes
/// at `ptr`, which are copied; `len` 0 says the file did not load. Returns 1 when the text is there, else 0 and the
/// module is off: no file, no memory, or not the file this build was made with.
#[cfg_attr(target_arch = "wasm32", no_mangle)]
pub extern "C" fn kernel_text(module: u32, ptr: u32, len: u32) -> u32 {
    // SAFETY: the boundary's contract (see `bytes`).
    let file = (len != 0).then(|| unsafe { bytes(ptr, len) });
    let taken = texts::give(module, file);
    STAGE.take();
    u32::from(taken)
}
