//! A surface through the interface the core uses (`render_device::Device`; proof task P8): made on a target,
//! configured, a frame's view acquired, drawn into and presented by `frame_end`. The rules a frame's code leans on
//! hold here as on a GPU backend: no frame before a configure, one view a frame, a view that is dead once its frame
//! is presented or given up, and a resize that is a configure.

use render_device::{
    ColorAttachment, ColorLoad, Device, DeviceError, PresentMode, RenderPassDesc, SurfaceDesc,
    SurfaceId, TextureFormat, TextureViewId,
};
use render_null::{NullDevice, PresentRecord};

fn desc(width: u32, height: u32) -> SurfaceDesc {
    SurfaceDesc {
        width,
        height,
        format: TextureFormat::Bgra8Unorm,
        present_mode: PresentMode::Fifo,
    }
}

/// A device with one configured surface.
fn configured(width: u32, height: u32) -> (NullDevice, SurfaceId) {
    let mut device = NullDevice::new();
    let surface = device.surface_create(&()).unwrap();
    device
        .surface_configure(surface, &desc(width, height))
        .unwrap();
    (device, surface)
}

/// Records and submits one pass that clears `view`.
fn clear(device: &mut NullDevice, view: TextureViewId) -> Result<(), DeviceError> {
    let encoder = device.encoder_begin("frame")?;
    let pass = RenderPassDesc {
        label: "frame/clear",
        color: &[ColorAttachment {
            view,
            load: ColorLoad::Clear([0.0, 0.0, 0.0, 1.0]),
            store: true,
        }],
        depth: None,
        timestamp: None,
    };
    let recorded = device.render_pass(encoder, &pass, &[], &[]);
    device.submit(encoder)?;
    recorded
}

#[test]
fn a_frame_drawn_into_the_surface_is_presented_by_frame_end() {
    let (mut device, surface) = configured(3440, 1440);
    let view = device.surface_acquire(surface).unwrap();
    assert!(!view.is_null());
    clear(&mut device, view).unwrap();
    // nothing is presented until the frame ends
    assert!(device.log().presents.is_empty());
    device.frame_end().unwrap();

    let log = device.take_log();
    assert_eq!(log.frames, 1);
    assert_eq!(
        log.presents,
        [PresentRecord {
            surface,
            view,
            desc: desc(3440, 1440)
        }]
    );
    assert_eq!(log.passes.len(), 1);
    assert_eq!(log.passes[0].color, [view]);
    assert!(log.passes[0].submitted);
}

#[test]
fn a_surface_has_no_frame_until_it_is_configured() {
    let mut device = NullDevice::new();
    let surface = device.surface_create(&()).unwrap();
    assert!(!surface.is_null());
    assert_eq!(device.surface_acquire(surface), Err(DeviceError::BadHandle));
    device.surface_configure(surface, &desc(64, 64)).unwrap();
    assert!(device.surface_acquire(surface).is_ok());
}

#[test]
fn asking_again_in_a_frame_gives_the_same_view_and_the_next_frame_another() {
    let (mut device, surface) = configured(64, 64);
    let first = device.surface_acquire(surface).unwrap();
    assert_eq!(device.surface_acquire(surface), Ok(first));
    device.frame_end().unwrap();
    let second = device.surface_acquire(surface).unwrap();
    assert_ne!(first, second);
    device.frame_end().unwrap();
    let presented: Vec<TextureViewId> = device.log().presents.iter().map(|p| p.view).collect();
    assert_eq!(presented, [first, second]);
}

#[test]
fn a_frame_that_acquired_nothing_presents_nothing() {
    let (mut device, _surface) = configured(64, 64);
    device.frame_end().unwrap();
    device.frame_end().unwrap();
    assert_eq!(device.log().frames, 2);
    assert!(device.log().presents.is_empty());
}

#[test]
fn a_view_is_dead_once_its_frame_was_presented() {
    let (mut device, surface) = configured(64, 64);
    let old = device.surface_acquire(surface).unwrap();
    device.frame_end().unwrap();
    // the frame is over: a pass that still names its view is refused and records nothing
    assert_eq!(clear(&mut device, old), Err(DeviceError::BadHandle));
    assert!(device.log().passes.is_empty());
    // this frame's view is fine
    let new = device.surface_acquire(surface).unwrap();
    assert_eq!(clear(&mut device, new), Ok(()));
}

#[test]
fn a_resize_is_a_configure_and_gives_up_the_frame_under_way() {
    let (mut device, surface) = configured(1280, 720);
    let before = device.surface_acquire(surface).unwrap();
    device
        .surface_configure(surface, &desc(1920, 1080))
        .unwrap();
    // the view of the frame that was under way is dead, and that frame is never presented
    assert_eq!(clear(&mut device, before), Err(DeviceError::BadHandle));
    let after = device.surface_acquire(surface).unwrap();
    assert_ne!(before, after);
    clear(&mut device, after).unwrap();
    device.frame_end().unwrap();
    assert_eq!(
        device.log().presents,
        [PresentRecord {
            surface,
            view: after,
            desc: desc(1920, 1080)
        }]
    );
}

#[test]
fn a_configure_of_no_size_is_refused_and_leaves_the_surface_as_it_was() {
    let (mut device, surface) = configured(1280, 720);
    let view = device.surface_acquire(surface).unwrap();
    for bad in [desc(0, 720), desc(1280, 0)] {
        assert_eq!(
            device.surface_configure(surface, &bad),
            Err(DeviceError::BadDescriptor)
        );
    }
    // the frame under way is still this frame's
    assert_eq!(device.surface_acquire(surface), Ok(view));
    device.frame_end().unwrap();
    assert_eq!(device.log().presents[0].desc, desc(1280, 720));
}

#[test]
fn each_surface_presents_its_own_frame() {
    let mut device = NullDevice::new();
    let game = device.surface_create(&()).unwrap();
    let preview = device.surface_create(&()).unwrap();
    assert_ne!(game, preview);
    device.surface_configure(game, &desc(1920, 1080)).unwrap();
    device.surface_configure(preview, &desc(256, 256)).unwrap();

    // only the preview draws this frame
    let view = device.surface_acquire(preview).unwrap();
    clear(&mut device, view).unwrap();
    device.frame_end().unwrap();
    let presented: Vec<SurfaceId> = device
        .take_log()
        .presents
        .iter()
        .map(|p| p.surface)
        .collect();
    assert_eq!(presented, [preview]);

    // both draw the next
    let a = device.surface_acquire(game).unwrap();
    let b = device.surface_acquire(preview).unwrap();
    assert_ne!(a, b);
    device.frame_end().unwrap();
    let presented: Vec<SurfaceId> = device
        .take_log()
        .presents
        .iter()
        .map(|p| p.surface)
        .collect();
    assert_eq!(presented, [game, preview]);
}

#[test]
fn a_destroyed_surface_is_gone_with_the_frame_it_had_under_way() {
    let (mut device, surface) = configured(64, 64);
    let view = device.surface_acquire(surface).unwrap();
    device.surface_destroy(surface);
    assert_eq!(clear(&mut device, view), Err(DeviceError::BadHandle));
    device.frame_end().unwrap();
    assert!(device.log().presents.is_empty());
    assert_eq!(device.surface_acquire(surface), Err(DeviceError::BadHandle));
    assert_eq!(
        device.surface_configure(surface, &desc(64, 64)),
        Err(DeviceError::BadHandle)
    );
    assert_eq!(device.surface_format(surface), Err(DeviceError::BadHandle));
    // destroying it again, or the null id, does nothing
    device.surface_destroy(surface);
    device.surface_destroy(SurfaceId::NULL);
}

#[test]
fn a_surface_says_the_format_to_configure_it_with() {
    let mut device = NullDevice::new();
    let surface = device.surface_create(&()).unwrap();
    let format = device.surface_format(surface).unwrap();
    let wanted = SurfaceDesc {
        width: 64,
        height: 64,
        format,
        present_mode: PresentMode::Fifo,
    };
    assert_eq!(device.surface_configure(surface, &wanted), Ok(()));
    assert_eq!(
        device.surface_format(SurfaceId::NULL),
        Err(DeviceError::BadHandle)
    );
}
