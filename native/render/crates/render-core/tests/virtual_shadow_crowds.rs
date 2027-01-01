//! The crowds among the virtual shadow maps' casters (CM4, task D8b3a; `passes/virtual_shadows/crowds.rs`), on the null
//! device through the engine's own table: their rows' place, the kernel that writes them, the movers' list, the boxes
//! and a tier's draw; and that the kernel's rules and constants are the crowds' own.

mod crowds_frame_host;
mod crowds_host;
mod gbuffer_host;
mod kinds_host;

use std::collections::HashMap;

use crowds_frame_host::{agent, Agent, World};
use render_abi::tables::{crowd_agent_flags, crowd_archetype_flags, frame_flags, tier_flags};
use render_abi::{VirtualShadows as Record, WireRecord};
use render_core::kernels::vsm::layout::{bin, caster_flags, dirty, dirty_kind};
use render_core::passes::kinds::{BuiltIn, VirtualShadows};
use render_core::Status;
use render_device::BufferId;
use render_null::{DrawLog, MadeKind};

const BIN: usize = bin::WORDS as usize;
const BOX: usize = dirty::WORDS as usize;
const MOVING: &str = "virtualShadows/raster/moving";
const PAGES: &str = "virtualShadows/compute/pages";
const FRAMES: usize = 40;
const FED: [&str; 5] = ["casters", "bins", "dirty", "mover_ids", "crowd"];
/// The kernel's parameters: the first row, the rows, the bins.
const BASE: usize = 3;
const ROWS: usize = 4;
const BINS: usize = 8;
const DRAWN: u32 = caster_flags::LIVE | caster_flags::CASTS | caster_flags::MOVER;

struct Stand {
    world: Box<World>,
    kinds: Box<BuiltIn>,
    buffers: HashMap<&'static str, BufferId>,
    held: HashMap<&'static str, Vec<u32>>,
}

struct Frame {
    log: DrawLog,
    sent: Vec<(&'static str, usize, Vec<u32>)>,
}

impl Frame {
    fn dispatches(&self) -> usize {
        let passes: Vec<_> = self.log.computes.iter().filter(|pass| pass.label == PAGES).collect();
        assert_eq!(passes.len(), 1, "one pass for the pages' work");
        passes[0].dispatches.len()
    }

    fn sent(&self, name: &str) -> usize {
        self.sent.iter().filter(|(sent, _, _)| *sent == name).count()
    }

    fn boxes(&self) -> Vec<[f32; 6]> {
        let words = self.sent.iter().filter(|(name, _, _)| *name == "dirty").flat_map(|(_, _, words)| words.chunks_exact(BOX));
        let movers = words.filter(|words| words[dirty::KIND as usize] == dirty_kind::MOVER);
        movers.map(|words| [0, 1, 2, 4, 5, 6].map(|at| f32::from_bits(words[at]))).collect()
    }
}

impl Stand {
    fn new(agents: Vec<Agent>) -> Stand {
        let mut kinds = Box::new(BuiltIn::default());
        let world = Box::new(World::new(&mut *kinds, agents));
        let mut stand = Stand { world, kinds, buffers: HashMap::new(), held: HashMap::new() };
        let host = &mut stand.world.scene.host;
        host.settings.flags |= frame_flags::LIGHTS | frame_flags::CASTER_FEED;
        host.settings.tier_flags |= tier_flags::VIRTUAL_SHADOWS;
        let record = Record {
            static_pages: 1024,
            static_pool_width: 4096,
            static_pool_height: 4096,
            composite_pages: 512,
            composite_pool_width: 2048,
            composite_pool_height: 4096,
            pages_per_frame: 256,
            mark_stride: 2,
            slots: 16,
            first_level: 2,
            last_level: 15,
            pairs: 262144,
            ..Record::default()
        };
        host.records = record.encode().to_vec();
        for _ in 0..FRAMES {
            stand.frame();
        }
        stand
    }

    /// The frame begun, planned and drawn, then another begun.
    fn frame(&mut self) -> Frame {
        let world = &mut *self.world;
        world.scene.device.inner.take_log();
        world.scene.device.take_writes();
        self.kinds.0.give(world.given.iter().copied());
        world.scene.host.plan();
        let status = world.scene.execute(&mut VirtualShadows::paged(&mut *self.kinds));
        assert_eq!(status, Status::Ok, "{:?}", world.scene.host.core.graph.error());
        assert_eq!(world.scene.device.inner.refusals(), [], "the device refused nothing");
        let log = world.scene.device.inner.take_log();
        for made in log.made_of(MadeKind::Buffer) {
            for name in FED {
                if made.label.ends_with(&format!("/vsm.{name}")) {
                    self.buffers.insert(name, BufferId(made.id));
                    self.held.insert(name, Vec::new());
                }
            }
        }
        let mut sent = Vec::new();
        for (id, at, bytes) in world.scene.device.take_writes() {
            let Some(name) = FED.into_iter().find(|name| self.buffers.get(name) == Some(&id)) else { continue };
            let words: Vec<u32> = bytes.as_chunks::<4>().0.iter().map(|word| u32::from_le_bytes(*word)).collect();
            let (first, held) = (at as usize / 4, self.held.get_mut(name).unwrap());
            held.resize(held.len().max(first + words.len()), 0);
            held[first..first + words.len()].copy_from_slice(&words);
            sent.push((name, first, words));
        }
        world.begin();
        Frame { log, sent }
    }
}

fn around([x, y, z]: [f32; 3]) -> [f32; 6] {
    // (0.4 m wide and 1.8 m tall: as wide as it is tall, for a limb reaches past the capsule)
    [x - 0.9, y, z - 0.9, x + 0.9, y + 1.8, z + 0.9]
}

#[test]
fn an_agent_is_a_moving_row_the_kernel_writes() {
    let (here, there) = ([1.0, 0.0, 0.5], [-3.0, 0.0, 2.0]);
    let mut stand = Stand::new(vec![agent(here, 1), agent(there, 4)]);
    let capacities = &stand.world.scene.host.capacities;
    let base = capacities.casters;
    let frame = stand.frame();
    let words = stand.held["crowd"].clone();
    assert_eq!(words[BASE..=ROWS], [base, 2], "after the casters stage's rows");
    assert_eq!(stand.held["mover_ids"][..2], [base, base + 1], "both are movers");
    let mut boxes = frame.boxes();
    boxes.sort_by(|a, b| a[0].total_cmp(&b[0]));
    assert_eq!(boxes, [around(there), around(here)], "the pages under each are composed again");
    let without = Stand::new(Vec::new()).frame();
    assert_eq!(frame.dispatches(), without.dispatches() + 2, "one for all the agents' rows, one for the boxes");
    let sent: Vec<_> = frame.sent.iter().map(|(name, _, _)| *name).collect();
    assert_eq!(sent, ["dirty"], "a crowd that stands under a camera that stands sends its boxes alone");
}

#[test]
fn a_bin_is_a_draw_of_whole_agents() {
    // the near tier has two slots, the far, the animated and the card tiers one each
    let mut stand = Stand::new((1..=4).map(|tier| agent([tier as f32, 0.0, 0.0], tier)).collect());
    let log = stand.frame().log;
    let words = &stand.held["crowd"][BINS..];
    let bins: Vec<_> = words.chunks_exact(2).map(|bin| (bin[0] as usize, bin[1])).collect();
    assert_eq!(bins.len(), 5);
    let moving = log.passes.iter().find(|pass| pass.label == MOVING).expect("the pages are composed");
    for (slot, &(at, flags)) in bins.iter().enumerate() {
        assert_eq!(flags, DRAWN, "slot {slot}");
        let own = &stand.held["bins"][at * BIN..];
        let corners = crowds_host::CORNERS[slot];
        assert_eq!([bin::INDEX_COUNT, bin::FIRST_INDEX].map(|word| own[word as usize]), [corners, 0], "slot {slot}");
        let args = at as u64 * 20;
        let draws = moving.draws[1..].iter().filter(|draw| draw.indirect.is_some_and(|(_, from)| from == args));
        let draws: Vec<_> = draws.collect();
        assert_eq!(draws.len(), 1, "slot {slot}");
        assert_eq!(draws[0].index_format, None);
        let text = stand.world.scene.device.module_text(draws[0].pipeline);
        assert!(text.contains("page_begin") && text.contains("crowd_light"), "slot {slot}: a page's vertices");
        // the skinned levels, the baked vertices, the card
        let own = ["array<vec4f>;\n\nfn crowd_local(", "fn crowd_texel(", "fn crowd_card("].map(|own| text.contains(own));
        assert_eq!(own, [slot <= 2, slot == 3, slot == 4], "slot {slot}: its own chunks");
    }
}

#[test]
fn a_crowd_that_casts_nothing_composes_no_page() {
    let mut mute = agent([1.0, 0.0, 0.5], 2);
    mute.flags = 0;
    let mut hidden = agent([1.0, 0.0, 0.5], 2);
    hidden.flags |= crowd_agent_flags::HIDDEN;
    let mut stand = Stand::new(vec![mute, hidden]);
    assert!(stand.frame().sent.is_empty());
    // and once it does, it does
    stand.world.agents = vec![agent([1.0, 0.0, 0.5], 2)];
    stand.frame();
    let frame = stand.frame();
    assert_eq!(frame.boxes(), [around([1.0, 0.0, 0.5])]);
    (0..FRAMES).for_each(|_| drop(stand.frame()));
    // where it walked, no row is sent: the kernel writes it
    stand.world.agents[0].at = [2.0, 0.0, 0.5];
    stand.frame();
    let frame = stand.frame();
    assert_eq!(frame.boxes(), [around([2.0, 0.0, 0.5])]);
    assert_eq!((frame.sent("casters"), frame.sent("mover_ids"), frame.sent("crowd")), (0, 0, 0));
    // of an archetype that casts nothing
    stand.world.archetype(crowd_archetype_flags::LIVE);
    stand.frame();
    assert!(stand.frame().boxes().is_empty());
}

#[test]
fn more_agents_than_boxes_are_joined_by_where_they_stand() {
    // sixteen by sixteen over 150 m: a cell of the grid holds one at most; the boxes hold every agent
    let at = |k: usize| [(k % 16) as f32 * 10.0 - 75.0, 0.0, (k / 16) as f32 * 10.0 - 75.0];
    let mut stand = Stand::new((0..256).map(|k| agent(at(k), 3)).collect());
    let boxes = stand.frame().boxes();
    assert_eq!(boxes.len(), 256);
    // a crowd in a crowd's space: many a cell, no box wider than a cell and an agent
    let near = |k: usize| [(k % 16) as f32 * 0.2, 0.0, (k / 16) as f32 * 0.2];
    stand.world.agents = (0..256).map(|k| agent(near(k), 3)).chain([agent([300.0, 0.0, 300.0], 3)]).take(256).collect();
    stand.world.agents[255] = agent([320.0, 0.0, 320.0], 3);
    stand.frame();
    let boxes = stand.frame().boxes();
    assert_eq!(boxes.len(), 2, "those together, and the one apart");
    for k in 0..256 {
        let own = around(stand.world.agents[k].at);
        let holds = |b: &[f32; 6]| (0..3).all(|axis| b[axis] <= own[axis] && b[axis + 3] >= own[axis + 3]);
        assert!(boxes.iter().any(holds), "agent {k}");
    }
}

/// The kernel states the cull's rules again, for it has other bindings.
#[test]
fn the_kernel_picks_a_slot_as_the_crowds_cull_does() {
    let (own, cull) = (
        include_str!("../../../shaders/virtual_shadows/crowds.wgsl"),
        include_str!("../../../shaders/kinds/crowd_cull.wgsl"),
    );
    let slot = |text: &'static str| {
        let from = text.find("fn crowd_slot(").expect("the rule");
        &text[from..from + text[from..].find("\n}\n").expect("its end")]
    };
    assert_eq!(slot(own), slot(cull));
    let number = |name: &str| {
        let line = own.lines().find(|line| line.starts_with(&format!("const {name}:"))).expect(name);
        line.split(" = ").nth(1).unwrap().trim_end_matches("u;").parse::<usize>().unwrap()
    };
    assert_eq!([number("CROWD_BASE"), number("CROWD_ROWS"), number("CROWD_BINS")], [BASE, ROWS, BINS]);
    // the agent's place and its bin share a word
    let bits = number("CROWD_BIN_BITS");
    assert!(render_core::crowds::plan::AGENTS_MOST as usize <= 1 << bits);
    assert!(render_core::crowds::plan::ARCHETYPES_MOST * 5 <= 1 << (32 - bits));
    assert!(include_str!("../../../shaders/kinds/crowd_pull.wgsl").contains("(instance >> 16u)"));
    assert_eq!(bits, 16);
}
