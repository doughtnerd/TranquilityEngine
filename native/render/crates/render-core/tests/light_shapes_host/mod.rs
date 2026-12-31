//! A core frame lit by lights with shapes (task D9b), on the null device: `gbuffer_host`'s cube before two views, the light
//! rows a test gives, and the frame records behind the frame's settings.

#![allow(dead_code)] // each test file uses some of it

use std::collections::HashMap;

use render_abi::tables::{cookie_projection, frame_flags, light_flags, light_kind, material_surface};
use render_abi::{CookieRect, Light, WireRecord};
use render_core::gpu::texture_format;
use render_core::Status;
use render_device::{BindGroupId, BindingResource, BufferId, Device, PassCommand};
use render_null::DrawLog;
use render_shader::lighting::{bind, LightingRow};

use crate::gbuffer_host::{self, at_x, common, Host, ViewRow, Watched};

const LIGHTS: u32 = 14;
pub const ON: u16 = light_flags::LIVE | light_flags::ENABLED;
/// Bytes from a view's row to the next.
const STRIDE: usize = 768;
/// The atlas's side.
pub const SIDE: u32 = 512;

#[derive(Clone, Copy)]
pub struct Lamp {
    pub kind: u8,
    pub shape: u8,
    pub flags: u16,
    pub at: [f32; 4],
    pub direction: [f32; 3],
    pub tangent: [f32; 3],
    pub angles: [f32; 2],
    pub size: [f32; 2],
    pub cookie: u32,
    pub tiling: [f32; 4],
    pub ies: u32,
}

pub const LAMP: Lamp = Lamp {
    kind: light_kind::SPOT,
    shape: 0,
    flags: ON,
    at: [0.0, 0.0, 10.0, 3.0],
    direction: [0.0, 0.0, 1.0],
    tangent: [1.0, 0.0, 0.0],
    angles: [1.0, 0.5],
    size: [0.0; 2],
    cookie: 0,
    tiling: [1.0, 1.0, 0.0, 0.0],
    ies: 0,
};

/// A cookie of row `row`, `side` texels a side, drawn from `image`.
pub fn rect(row: u32, image: u32, [x, y]: [u16; 2], side: u16) -> CookieRect {
    CookieRect {
        row,
        image,
        version: 1,
        x,
        y,
        width: side,
        height: side,
        mips: (side.ilog2() - 1) as u8,
        projection: cookie_projection::SPOT,
        ..CookieRect::default()
    }
}

pub struct World {
    pub host: Host,
    pub device: Watched,
    held: HashMap<BufferId, Vec<u8>>,
}

impl World {
    /// `lamps` from row 1 on, the frames settled.
    pub fn new(lamps: &[Lamp]) -> World {
        let mut host = Host::new();
        let mut device = Watched::new();
        host.present_on(&mut device);
        host.capacities.lights = 16;
        host.settings.flags = frame_flags::LIGHTS;
        host.settings.cookie_atlas_size = SIDE;
        host.views = [[0.0, 0.0, 0.5, 1.0], [0.5, 0.0, 0.5, 1.0]].map(ViewRow::camera).to_vec();
        host.begin();
        for (row, lamp) in (1..).zip(lamps) {
            let handle = render_core::scene::try_alloc(&mut host.core.scene, LIGHTS);
            assert_eq!(common::row(handle), row);
            put(&mut host, row, lamp);
        }
        let mesh = host.cube(&mut device);
        let material = host.material(material_surface::OPAQUE, 0);
        let batch = host.batch(mesh, material);
        host.drawable(batch, at_x(0.0));
        host.plan();
        host.execute(&mut device);
        let mut world = World { host, device, held: HashMap::new() };
        for _ in 0..8 {
            world.frame(|_| {});
        }
        world
    }

    /// What every frame from now on carries.
    pub fn carry(&mut self, records: &[&dyn Encoded]) {
        self.host.records.clear();
        for record in records {
            let length = self.host.records.len().next_multiple_of(8);
            self.host.records.resize(length, 0);
            self.host.records.extend(record.bytes());
        }
    }

    /// A frame in which `change` writes what it writes; what the device was asked for in it.
    pub fn frame(&mut self, change: impl FnOnce(&mut Host)) -> DrawLog {
        self.device.inner.take_log();
        self.host.begin();
        change(&mut self.host);
        self.host.plan();
        self.host.execute(&mut self.device);
        for (buffer, offset, bytes) in self.device.take_writes() {
            let held = self.held.entry(buffer).or_default();
            let end = offset as usize + bytes.len();
            held.resize(held.len().max(end), 0);
            held[offset as usize..end].copy_from_slice(&bytes);
        }
        self.device.inner.take_log()
    }

    /// An image of 16 by 16 texels in the texture table, whole when `whole`.
    pub fn image(&mut self, whole: bool) -> u32 {
        let gpu = &mut self.host.core.gpu.context;
        let image = gpu.texture_alloc(Some(&mut self.device), [16, 16, 1], texture_format::RGBA8_SRGB, 1);
        assert_ne!(image, 0);
        if whole {
            self.write(image);
        }
        image
    }

    pub fn write(&mut self, image: u32) {
        let gpu = &mut self.host.core.gpu.context;
        assert_eq!(gpu.texture_write(&mut self.device, image, 0, &[200; 16 * 16 * 4]), Status::Ok);
    }

    fn group(&self) -> BindGroupId {
        let pass = self.device.lit.last().expect("a colour pass");
        let group = pass.commands.iter().find_map(|command| match *command {
            PassCommand::SetBindGroup { index: 3, group, .. } => Some(group),
            _ => None,
        });
        group.unwrap()
    }

    /// What the last colour pass's lighting group has at `binding`.
    pub fn bound(&self, binding: u32) -> BindingResource {
        let entries = self.device.inner.bind_group(self.group()).unwrap();
        entries.iter().find(|entry| entry.binding == binding).unwrap().resource
    }

    /// The words the buffer at `binding` holds by the writes it had.
    pub fn words(&self, binding: u32) -> Vec<u32> {
        let BindingResource::Buffer { buffer, .. } = self.bound(binding) else {
            panic!("binding {binding} is no buffer")
        };
        let bytes = self.held.get(&buffer).map_or(&[][..], Vec::as_slice);
        bytes.as_chunks::<4>().0.iter().map(|word| u32::from_le_bytes(*word)).collect()
    }

    pub fn row(&self, view: usize) -> LightingRow {
        let bytes: Vec<u8> = self.words(bind::LIGHTING).iter().flat_map(|word| word.to_le_bytes()).collect();
        gbuffer_host::lighting_row(&bytes[view * STRIDE..])
    }

    /// The device is lost and another attached.
    pub fn lose(&mut self) {
        self.device = Watched::new();
        self.held.clear();
        render_core::frame::device_attached(&mut self.host.core, self.device.epoch());
        self.host.present_on(&mut self.device);
    }
}

/// A wire record's bytes, whatever its type.
pub trait Encoded {
    fn bytes(&self) -> Vec<u8>;
}

impl<T: WireRecord> Encoded for T {
    fn bytes(&self) -> Vec<u8> {
        self.encode().to_vec()
    }
}

pub fn put(host: &mut Host, row: usize, lamp: &Lamp) {
    let core = &mut host.core;
    let four = |[x, y, z]: [f32; 3]| [x, y, z, 0.0];
    // SAFETY: `cell` checks the row; each column is written with its own row type.
    unsafe {
        common::cell::<u16>(core, LIGHTS, Light::flags.index(), row).write(lamp.flags);
        common::cell::<u8>(core, LIGHTS, Light::kind.index(), row).write(lamp.kind);
        common::cell::<u8>(core, LIGHTS, Light::area_shape.index(), row).write(lamp.shape);
        common::cell::<u32>(core, LIGHTS, Light::layer_mask.index(), row).write(u32::MAX);
        common::cell::<[f32; 4]>(core, LIGHTS, Light::position_range.index(), row).write(lamp.at);
        common::cell::<[f32; 4]>(core, LIGHTS, Light::direction.index(), row).write(four(lamp.direction));
        common::cell::<[f32; 4]>(core, LIGHTS, Light::tangent.index(), row).write(four(lamp.tangent));
        common::cell::<[f32; 2]>(core, LIGHTS, Light::spot_angles.index(), row).write(lamp.angles);
        common::cell::<[f32; 2]>(core, LIGHTS, Light::area_size.index(), row).write(lamp.size);
        common::cell::<[f32; 4]>(core, LIGHTS, Light::color.index(), row).write([1.0; 4]);
        common::cell::<f32>(core, LIGHTS, Light::intensity.index(), row).write(2.0);
        common::cell::<u32>(core, LIGHTS, Light::cookie.index(), row).write(lamp.cookie);
        common::cell::<[f32; 4]>(core, LIGHTS, Light::cookie_tiling.index(), row).write(lamp.tiling);
        common::cell::<u32>(core, LIGHTS, Light::ies.index(), row).write(lamp.ies);
    }
}
