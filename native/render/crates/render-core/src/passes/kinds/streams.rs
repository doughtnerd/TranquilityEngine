//! **The vertex streams of a draw, frozen** (CM3's seam S0e; `layouts.md` section 12's note): which vertex buffer
//! slot and which `@location`s each stream of a draw has, in one table, for every pass that draws records and every
//! kind's chunk. Nothing else in `passes/` numbers a slot or a location of a stream.
//!
//! # The table
//!
//! | Stream | Slot | `@location` | Format | Bytes a vertex |
//! |---|---|---|---|---|
//! | the interleaved vertices (`mesh_vertex_layout`) | 0 | 0 position, 1 normal, 2 UV, 3 colour | `f32` | 12 to 48 |
//! | `mesh_streams::TANGENT` | after slot 0, in this order, one slot each stream the key names | 4 | `f32`×4 | 16 |
//! | `mesh_streams::UV2` | | 5 | `f32`×2 | 8 |
//! | `mesh_streams::COLOR` | | 3 (the colour's: a mesh has it in its layout or in this stream, never both) | `f32`×4 | 16 |
//! | (kept for a mesh stream a later revision adds) | | 6, 7 | | |
//! | the kind's own stream ([`super::Kind::stream_layout`]) | the last: after the mesh's | 8 to 15 | the kind's | the kind's |
//!
//! **Locations are fixed, slots are in a fixed order without holes.** A stream's `@location` never depends on what
//! else the draw reads, so a chunk is written once ([`location`]). A slot does: slot 0 is the interleaved vertices,
//! then one slot for each of the mesh's vertex-buffer streams the key's mask names, in bit order ([`slot_of`]), then
//! the kind's own stream ([`own_slot`]). A slot is therefore a function of the key's `streams` alone, which both the
//! pipeline's description ([`layouts`]) and the draw ([`bind`]) read, and no pipeline has an empty slot: the
//! device's pipeline description has none (`render_device::RenderPipelineDesc::vertex_buffers` is a dense list), and
//! WebGPU wants a buffer set at every slot a pipeline lists.
//!
//! **Which streams are vertex buffers.** [`VERTEX_BUFFERS`]: `TANGENT`, `UV2` and `COLOR`, which a vertex stage
//! reads. **Which are storage reads.** [`STORAGE_READS`]: `JOINTS`, `JOINTS_8` and `MORPHS` are never a vertex buffer
//! of a draw: the skin kernel (task D14, ruling R93) reads them as storage in its own compute pass, once a skinned
//! mesh instance a frame, and every pass draws its output as the skin kind's own stream. A draw's `streams` may
//! still name them: they are in the pipeline's key (a kind may lay its own stream out by them), and bind nothing.
//!
//! **The limits** (WebGPU's defaults: 8 vertex buffers, 16 vertex attributes, so locations 0 to 15). The worst draw
//! is a mesh with all three streams drawn by a kind with a stream of its own: [`BUFFERS_MOST`] = 5 buffers (slot 0,
//! three, one), and 4 + 2 + 4 = 10 attributes (the layout's four, the tangent and the second UV set, the kind's four
//! at most, [`super::StreamLayout`]; the colour stream takes the layout's colour location). A kind's chunk may
//! declare eight locations at most (8 to 15).
//!
//! **Where a mesh's streams come from.** A record of a mesh of the mesh table reads them from the mesh's committed
//! geometry (`passes/geometry.rs`: [`At`] a stream, a buffer and a byte offset in it, so an arena of many meshes a
//! buffer serves as well as a buffer a mesh); a mesh that lacks a stream its record names is left out, as a mesh not
//! committed yet is. A record of buffers of the kind's own names no mesh stream: what it reads beside its vertices
//! is its kind's own stream.

use render_abi::tables::mesh_streams;
use render_device::{
    buffer_usage, BufferId, IndexFormat, PassCommand, VertexAttribute, VertexBufferLayout,
    VertexFormat, VertexStep,
};

use super::StreamLayout;
use crate::graph::BufferDecl;

/// The `@location`s of the streams ([the table](self)): the built-in ones (`render_shader::geometry::location`: 0
/// to 3), the mesh's streams', and the band a kind's own vertex inputs are declared in.
pub mod location {
    /// `mesh_streams::TANGENT`: `vec4f`, xyz the tangent and w its handedness.
    pub const TANGENT: u32 = 4;
    /// `mesh_streams::UV2`: `vec2f`, the lightmap's UV set.
    pub const UV2: u32 = 5;
    /// `mesh_streams::COLOR`: `vec4f`, linear rgba, at the layout's colour location
    /// (`render_shader::geometry::location::COLOUR`): a mesh has its colours in one or the other.
    pub const COLOR: u32 = render_shader::geometry::location::COLOUR;
    /// The last location of the mesh's band: 6 and 7 are kept for a stream a later revision adds.
    pub const MESH_MOST: u32 = 7;
    /// The first and last locations a kind's `VertexInputs` chunk may declare.
    pub const KIND_FIRST: u32 = 8;
    pub const KIND_MOST: u32 = 15;
}

/// One stream of `mesh_streams` that a draw reads as a vertex buffer.
#[derive(Clone, Copy, Debug)]
pub struct MeshStream {
    /// Its `mesh_streams` bit.
    pub bit: u16,
    /// The label of a buffer that holds one mesh's.
    pub label: &'static str,
    /// Its one attribute: the location, at byte 0 of each vertex.
    pub attribute: VertexAttribute,
    /// Bytes a vertex (`render_abi::tables::mesh_stream_bytes`).
    pub stride: u32,
}

/// How many of `mesh_streams` are vertex buffers.
pub const MESH_STREAMS: usize = 3;

/// The mesh's vertex-buffer streams, in slot order (their bit order).
pub const MESH: [MeshStream; MESH_STREAMS] = [
    MeshStream {
        bit: mesh_streams::TANGENT,
        label: "cascades/casters/tangents",
        attribute: VertexAttribute {
            location: location::TANGENT,
            offset: 0,
            format: VertexFormat::Float32x4,
        },
        stride: 16,
    },
    MeshStream {
        bit: mesh_streams::UV2,
        label: "cascades/casters/uv2",
        attribute: VertexAttribute {
            location: location::UV2,
            offset: 0,
            format: VertexFormat::Float32x2,
        },
        stride: 8,
    },
    MeshStream {
        bit: mesh_streams::COLOR,
        label: "cascades/casters/colours",
        attribute: VertexAttribute {
            location: location::COLOR,
            offset: 0,
            format: VertexFormat::Float32x4,
        },
        stride: 16,
    },
];

/// The `mesh_streams` bits a draw binds as vertex buffers.
pub const VERTEX_BUFFERS: u16 = mesh_streams::TANGENT | mesh_streams::UV2 | mesh_streams::COLOR;
/// The `mesh_streams` bits no draw binds: a compute kernel reads them as storage (the module's notes).
pub const STORAGE_READS: u16 = mesh_streams::JOINTS | mesh_streams::JOINTS_8 | mesh_streams::MORPHS;

/// The vertex buffers a draw has at most: slot 0, the mesh's streams, the kind's own.
pub const BUFFERS_MOST: usize = 1 + MESH_STREAMS + 1;

/// The slot of the mesh stream at index `stream` of [`MESH`] in a draw whose key's mask is `mask`; `None` when the
/// mask does not name it.
pub const fn slot_of(mask: u16, stream: usize) -> Option<u32> {
    if stream >= MESH_STREAMS || mask & MESH[stream].bit == 0 {
        return None;
    }
    let mut slot = 1;
    let mut before = 0;
    while before < stream {
        if mask & MESH[before].bit != 0 {
            slot += 1;
        }
        before += 1;
    }
    Some(slot)
}

/// The slot of the kind's own stream in a draw whose key's mask is `mask`: after the mesh's.
pub const fn own_slot(mask: u16) -> u32 {
    1 + (mask & VERTEX_BUFFERS).count_ones()
}

/// The vertex buffers of a pipeline whose key's mask is `mask`: `first` (slot 0, the interleaved vertices), then
/// the mesh's streams the mask names, then the kind's own stream `own` when it has one (a stride that is not 0).
/// A kind whose slot 0 is constant ([`StreamLayout::slot_0_constant`]) steps through it by 0 bytes.
/// Returns the list and how many of it are the pipeline's.
pub fn layouts<'a>(
    mask: u16,
    first: VertexBufferLayout<'a>,
    own: &'a StreamLayout,
) -> ([VertexBufferLayout<'a>; BUFFERS_MOST], usize) {
    let mut out = [first; BUFFERS_MOST];
    if own.slot_0_constant {
        out[0].stride = 0;
    }
    let mut count = 1;
    for stream in &MESH {
        if mask & stream.bit != 0 {
            out[count] = VertexBufferLayout {
                stride: stream.stride,
                step: VertexStep::Vertex,
                attributes: core::slice::from_ref(&stream.attribute),
            };
            count += 1;
        }
    }
    if own.stride != 0 {
        out[count] = VertexBufferLayout {
            stride: own.stride,
            step: VertexStep::Vertex,
            attributes: own.attributes(),
        };
        count += 1;
    }
    (out, count)
}

/// The buffer of a constant slot 0 ([`StreamLayout::slot_0_constant`]), kept between frames: one vertex of zeros of
/// the widest layout (nothing writes it, and a buffer is made zeroed). Its bytes do not follow what is drawn: at a
/// vertex a corner a bin they would pass a device's `maxBufferSize` (18 KB a bin of 384 corners).
pub fn one_vertex() -> BufferDecl {
    BufferDecl::new(48)
        .usage(buffer_usage::VERTEX)
        .persistent()
}

/// Where a stream is: a buffer and the byte its first vertex (or index) is at. The null buffer: no stream.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct At {
    pub buffer: BufferId,
    pub offset: u64,
}

impl At {
    /// No stream.
    pub const NONE: At = At {
        buffer: BufferId::NULL,
        offset: 0,
    };

    /// The whole of `buffer`.
    pub const fn whole(buffer: BufferId) -> At {
        At { buffer, offset: 0 }
    }

    #[inline]
    pub fn is_none(&self) -> bool {
        self.buffer.is_null()
    }
}

/// The buffers one record draws from, found on the device: what [`bind`] sets.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Sources {
    /// Slot 0: the interleaved vertices.
    pub vertex: At,
    /// The index buffer; none: not indexed.
    pub index: At,
    /// The mesh's streams, by index of [`MESH`]: read for the bits the record's mask names.
    pub mesh: [At; MESH_STREAMS],
    /// The kind's own stream; none: the kind reads no buffer of its own.
    pub own: At,
}

impl Sources {
    /// The commands [`bind`] adds at most for these sources beyond slot 0 and the index buffer: one a mesh stream
    /// of `mask`, and one for the kind's own stream.
    pub fn more_commands(&self, mask: u16) -> usize {
        (mask & VERTEX_BUFFERS).count_ones() as usize + usize::from(!self.own.is_none())
    }
}

/// The buffers a device pass has set: [`bind`] sets only what differs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bound {
    slots: [At; BUFFERS_MOST],
    index: At,
    index_u32: bool,
}

impl Bound {
    /// A device pass that has set no buffer.
    pub const fn new() -> Self {
        Bound {
            slots: [At::NONE; BUFFERS_MOST],
            index: At::NONE,
            index_u32: false,
        }
    }

    fn set(&mut self, commands: &mut alloc::vec::Vec<PassCommand>, slot: u32, at: At) {
        let Some(held) = self.slots.get_mut(slot as usize) else {
            return;
        };
        if *held != at {
            commands.push(PassCommand::SetVertexBuffer {
                slot,
                buffer: at.buffer,
                offset: at.offset,
                size: 0,
            });
            *held = at;
        }
    }
}

impl Default for Bound {
    fn default() -> Self {
        Self::new()
    }
}

/// Adds to `commands` what a draw of `sources` with the stream mask `mask` and 32-bit indices or not (`index_u32`)
/// must set that `bound` does not hold: slot 0, the index buffer **and its format** (each on its own: two draws may
/// share their vertices and differ in their indices), each mesh stream the mask names at its slot, and the kind's
/// own stream at its.
pub fn bind(
    commands: &mut alloc::vec::Vec<PassCommand>,
    bound: &mut Bound,
    sources: &Sources,
    mask: u16,
    index_u32: bool,
) {
    bound.set(commands, 0, sources.vertex);
    if !sources.index.is_none() && (bound.index != sources.index || bound.index_u32 != index_u32)
    {
        commands.push(PassCommand::SetIndexBuffer {
            buffer: sources.index.buffer,
            format: if index_u32 {
                IndexFormat::Uint32
            } else {
                IndexFormat::Uint16
            },
            offset: sources.index.offset,
            size: 0,
        });
        bound.index = sources.index;
        bound.index_u32 = index_u32;
    }
    let mut slot = 1;
    for (stream, at) in MESH.iter().zip(sources.mesh) {
        if mask & stream.bit != 0 {
            bound.set(commands, slot, at);
            slot += 1;
        }
    }
    if !sources.own.is_none() {
        bound.set(commands, slot, sources.own);
    }
}

#[cfg(test)]
mod tests {
    use alloc::vec::Vec;

    use render_abi::tables::mesh_streams::{COLOR, JOINTS, MORPHS, TANGENT, UV2};
    use render_device::{BufferId, IndexFormat, PassCommand, VertexFormat, VertexStep};

    use super::super::StreamLayout;
    use super::{
        bind, layouts, location, own_slot, slot_of, At, Bound, Sources, BUFFERS_MOST, MESH,
        STORAGE_READS, VERTEX_BUFFERS,
    };

    fn buffer(id: u32) -> BufferId {
        BufferId(id)
    }

    #[test]
    fn every_stream_has_one_location_and_no_two_share_one_but_the_two_colours() {
        let built_in = [0u32, 1, 2, 3];
        let mut seen = Vec::new();
        for stream in &MESH {
            assert!(stream.attribute.location <= location::MESH_MOST);
            assert_eq!(
                stream.stride,
                render_abi::tables::mesh_stream_bytes(stream.bit, false)
            );
            assert_eq!(stream.attribute.offset, 0);
            if stream.bit == COLOR {
                assert_eq!(stream.attribute.location, 3, "the layout's colour location");
                assert_eq!(stream.attribute.format, VertexFormat::Float32x4);
                continue;
            }
            assert!(!built_in.contains(&stream.attribute.location));
            assert!(!seen.contains(&stream.attribute.location));
            seen.push(stream.attribute.location);
        }
        // the kinds' band is above the mesh's, and inside WebGPU's 16 attributes
        assert!(location::KIND_FIRST > location::MESH_MOST);
        assert!(location::KIND_MOST < 16);
        // every bit of `mesh_streams` is a vertex buffer or a storage read, never both
        assert_eq!(VERTEX_BUFFERS & STORAGE_READS, 0);
        assert_eq!(VERTEX_BUFFERS | STORAGE_READS, (1 << 6) - 1);
        // the worst draw fits WebGPU's 8 vertex buffers
        assert!(BUFFERS_MOST <= 8);
    }

    #[test]
    fn a_slot_follows_the_mask_alone() {
        // each stream alone is slot 1, and the kind's own stream is after it
        for at in 0..MESH.len() {
            assert_eq!(slot_of(MESH[at].bit, at), Some(1));
            assert_eq!(own_slot(MESH[at].bit), 2);
        }
        assert_eq!(slot_of(TANGENT | COLOR, 0), Some(1));
        assert_eq!(slot_of(TANGENT | COLOR, 1), None, "not named");
        assert_eq!(slot_of(TANGENT | COLOR, 2), Some(2));
        assert_eq!(own_slot(TANGENT | COLOR), 3);
        assert_eq!(own_slot(VERTEX_BUFFERS), 4);
        // a storage read takes no slot
        assert_eq!(own_slot(JOINTS | MORPHS), 1);
        assert_eq!(own_slot(0), 1);
    }

    #[test]
    fn a_pipelines_buffers_are_slot_0_the_masks_streams_and_the_kinds_own() {
        let attributes = [MESH[0].attribute];
        let first = render_device::VertexBufferLayout {
            stride: 32,
            step: VertexStep::Vertex,
            attributes: &attributes,
        };
        let mut own = StreamLayout::NONE;
        let (list, count) = layouts(0, first, &own);
        assert_eq!((count, list[0].stride), (1, 32));
        let (list, count) = layouts(UV2 | JOINTS, first, &own);
        assert_eq!(count, 2);
        assert_eq!((list[1].stride, list[1].attributes[0].location), (8, 5));
        own.stride = 48;
        own.count = 1;
        own.attributes[0].location = location::KIND_FIRST;
        let (list, count) = layouts(VERTEX_BUFFERS, first, &own);
        assert_eq!(count, BUFFERS_MOST);
        let strides: Vec<u32> = list.iter().map(|buffer| buffer.stride).collect();
        assert_eq!(strides, [32, 16, 8, 16, 48]);
        assert_eq!(list[4].attributes[0].location, 8);
        // a constant slot 0 steps by nothing, reads what it read, and moves no other slot
        own.slot_0_constant = true;
        let (list, count) = layouts(VERTEX_BUFFERS, first, &own);
        let strides: Vec<u32> = list[..count].iter().map(|buffer| buffer.stride).collect();
        assert_eq!(strides, [0, 16, 8, 16, 48]);
        assert_eq!(list[0].attributes.len(), attributes.len());
    }

    #[test]
    fn two_draws_that_share_their_vertices_set_each_its_own_index_buffer_and_format() {
        let mut commands = Vec::new();
        let mut bound = Bound::new();
        let mut sources = Sources {
            vertex: At::whole(buffer(1)),
            index: At::whole(buffer(2)),
            ..Sources::default()
        };
        bind(&mut commands, &mut bound, &sources, 0, false);
        assert_eq!(commands.len(), 2);
        // the same again: nothing
        bind(&mut commands, &mut bound, &sources, 0, false);
        assert_eq!(commands.len(), 2);
        // another index buffer over the same vertices
        sources.index = At::whole(buffer(3));
        bind(&mut commands, &mut bound, &sources, 0, false);
        assert_eq!(commands.len(), 3);
        assert!(matches!(
            commands[2],
            PassCommand::SetIndexBuffer { buffer: b, format: IndexFormat::Uint16, .. } if b == buffer(3)
        ));
        // the same buffers with the other format
        bind(&mut commands, &mut bound, &sources, 0, true);
        assert_eq!(commands.len(), 4);
        assert!(matches!(
            commands[3],
            PassCommand::SetIndexBuffer { buffer: b, format: IndexFormat::Uint32, .. } if b == buffer(3)
        ));
        // the same index buffer from another byte (an arena of many meshes)
        sources.index.offset = 96;
        bind(&mut commands, &mut bound, &sources, 0, true);
        assert!(matches!(
            commands[4],
            PassCommand::SetIndexBuffer { offset: 96, .. }
        ));
        // a draw that is not indexed sets none, and the indexed one after it finds its own still set
        let plain = Sources {
            index: At::NONE,
            ..sources
        };
        bind(&mut commands, &mut bound, &plain, 0, false);
        bind(&mut commands, &mut bound, &sources, 0, true);
        assert_eq!(commands.len(), 5);
    }

    #[test]
    fn a_draw_sets_exactly_the_streams_its_mask_names_each_at_its_slot() {
        let mut commands = Vec::new();
        let mut bound = Bound::new();
        let sources = Sources {
            vertex: At::whole(buffer(1)),
            index: At::NONE,
            mesh: [
                At {
                    buffer: buffer(1),
                    offset: 640,
                },
                At {
                    buffer: buffer(1),
                    offset: 960,
                },
                At::whole(buffer(4)),
            ],
            own: At::whole(buffer(9)),
        };
        let set = |commands: &[PassCommand]| -> Vec<(u32, BufferId, u64)> {
            commands
                .iter()
                .filter_map(|command| match *command {
                    PassCommand::SetVertexBuffer {
                        slot,
                        buffer,
                        offset,
                        ..
                    } => Some((slot, buffer, offset)),
                    _ => None,
                })
                .collect()
        };
        // the second UV set and the colours, not the tangents: slots 1 and 2, the kind's own at 3
        bind(&mut commands, &mut bound, &sources, UV2 | COLOR | JOINTS, false);
        assert_eq!(
            set(&commands),
            [
                (0, buffer(1), 0),
                (1, buffer(1), 960),
                (2, buffer(4), 0),
                (3, buffer(9), 0)
            ]
        );
        assert_eq!(sources.more_commands(UV2 | COLOR | JOINTS), 3);
        // then all three: the tangents take slot 1 and the others move up
        commands.clear();
        bind(&mut commands, &mut bound, &sources, VERTEX_BUFFERS, false);
        assert_eq!(
            set(&commands),
            [
                (1, buffer(1), 640),
                (2, buffer(1), 960),
                (3, buffer(4), 0),
                (4, buffer(9), 0)
            ]
        );
        // then none of the mesh's: the kind's own at slot 1, and nothing of the mesh's streams
        commands.clear();
        bind(&mut commands, &mut bound, &sources, 0, false);
        assert_eq!(set(&commands), [(1, buffer(9), 0)]);
        assert_eq!(sources.more_commands(0), 1);
        let _ = TANGENT;
    }
}
