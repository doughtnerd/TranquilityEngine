//! A seeded scene for the batching stage's tests, and the list rules written the slow way: one instance at a time
//! from what the scene wrote, with no table of the core read. The tests compare the core's lists with it.

use std::collections::BTreeMap;

use render_abi::tables::{batch_flags, drawable_flags};
use render_abi::Drawable;

use super::{
    capacities, common, row, translation, Host, Input, Range, Sequence, CLUSTERS, DRAWABLE, DRAWN,
    KIND_CASTERS, KIND_VIEW, NONE, NO_SLOT, SEEN_ONLY,
};

/// The levels of a seeded group.
pub const LEVELS: usize = 4;

/// What the scene wrote for one drawable.
#[derive(Clone, Copy, Debug)]
pub struct Spec {
    pub handle: u32,
    pub flags: u16,
    pub layers: u32,
    pub slot: u32,
    pub sort_id: u32,
    /// The batch row of each level, to draw and to cast.
    pub levels: [u32; 8],
    pub casters: [u32; 8],
}

/// What the scene wrote for one pass row.
#[derive(Clone, Copy, Debug)]
pub struct PassSpec {
    pub kind: u8,
    pub flags: u16,
    pub view: usize,
    pub layers: u32,
}

/// One instance the rules list: its `sort_id`, its drawable row, whether it is the outgoing copy, and its fade value.
pub type Instance = (u32, u32, bool, f32);

/// Every range of the last plan with its instances, checked against the rules written the slow way. Returns how
/// many instances were compared.
pub fn assert_model(seeded: &mut Seeded, what: &str) -> usize {
    let mut compared = 0;
    let ranges = seeded.host.ranges();
    for pass in 0..seeded.passes.len() {
        let model = seeded.model(pass);
        let listed: Vec<&Range> = ranges.iter().filter(|r| r.pass == pass as u16).collect();
        let batches: Vec<u32> = listed.iter().map(|r| r.batch).collect();
        let expected: Vec<u32> = model.keys().copied().collect();
        assert_eq!(batches, expected, "{what}: pass {pass}'s batches");
        for range in listed {
            let instances = &model[&range.batch];
            assert_eq!(
                range.count as usize,
                instances.len(),
                "{what}: pass {pass}, batch {}",
                range.batch
            );
            let flags = seeded.batch_flags[range.batch as usize];
            for (at, &(_, row, _, fade)) in instances.iter().enumerate() {
                let entry = range.first + at as u32;
                let place = format!("{what}: pass {pass}, batch {}, entry {at}", range.batch);
                assert_eq!(seeded.host.inst_row(entry), row, "{place}");
                let world: [f32; 16] = common::read(
                    &mut seeded.host.core,
                    DRAWABLE,
                    Drawable::world.index(),
                    row as usize,
                );
                let prev: [f32; 16] = common::read(
                    &mut seeded.host.core,
                    DRAWABLE,
                    Drawable::prev_world.index(),
                    row as usize,
                );
                assert_eq!(seeded.host.inst_world(entry), world, "{place}");
                assert_eq!(seeded.host.inst_prev(entry), prev, "{place}");
                if flags & batch_flags::FADE != 0 {
                    assert_eq!(seeded.host.inst_fade(entry), fade, "{place}");
                }
                if flags & batch_flags::LIGHTMAP != 0 {
                    let params: [f32; 16] = common::read(
                        &mut seeded.host.core,
                        DRAWABLE,
                        Drawable::params.index(),
                        row as usize,
                    );
                    assert_eq!(seeded.host.inst_st(entry), params[..4], "{place}");
                }
                compared += 1;
            }
        }
    }
    compared
}

/// A seeded scene: `rows` drawables over `groups` level-of-detail groups of four levels (each level a batch with
/// its fading twin; the last group's batches are lightmapped, and one group's last level is an impostor), each
/// drawable with its own visibility slot or none, drawn by `view_passes` view passes of as many views and one
/// casters pass of view 0. Some rows are not visible, cannot fade, do not cast, are clustered or are in another
/// layer; one view pass draws clusters, and one keeps what its view did not see.
pub struct Seeded {
    pub host: Host,
    pub specs: Vec<Spec>,
    pub passes: Vec<PassSpec>,
    /// Each view's inputs, by slot.
    pub inputs: Vec<Vec<Input>>,
    /// By batch row: the batch's flags and its fading twin's row.
    pub batch_flags: Vec<u16>,
    pub twins: Vec<u32>,
    sequence: Sequence,
}

impl Seeded {
    pub fn new(seed: u64, rows: u32, groups: u32, view_passes: usize) -> Seeded {
        let passes = (view_passes + 1) as u32;
        let batches = groups * LEVELS as u32 * 2;
        // room for every row twice in every pass (a crossfade lists two copies)
        Seeded::with_room(
            seed,
            rows,
            groups,
            view_passes,
            rows * 2 * passes,
            batches * passes,
        )
    }

    /// [`Seeded::new`] with room in the lists for `instances` instances in `ranges` ranges.
    pub fn with_room(
        seed: u64,
        rows: u32,
        groups: u32,
        view_passes: usize,
        instances: u32,
        ranges: u32,
    ) -> Seeded {
        let passes = view_passes + 1;
        let batches = groups * LEVELS as u32 * 2;
        let capacities = capacities(
            rows,
            batches,
            view_passes as u32,
            passes as u32,
            rows,
            instances,
            ranges,
        );
        let mut host = Host::new(capacities, view_passes as u16, passes as u16);
        let mut sequence = Sequence::new(seed);
        let mut flags_of = vec![0u16; batches as usize + 1];
        let mut twins = vec![0u32; batches as usize + 1];
        let groups: Vec<[u32; LEVELS]> = (0..groups)
            .map(|group| {
                let mut level = 0;
                [(); LEVELS].map(|_| {
                    let mut flags = batch_flags::CAST_SHADOW;
                    if group % 3 != 1 {
                        flags |= batch_flags::GPU_CULLED;
                    }
                    if group + 1 == groups {
                        flags |= batch_flags::LIGHTMAP;
                    }
                    if group == 0 && level == LEVELS - 1 {
                        flags |= batch_flags::IMPOSTOR;
                    }
                    level += 1;
                    let (batch, twin) = host.fading_batch(flags);
                    flags_of[row(batch) as usize] = super::THIN | flags;
                    flags_of[row(twin) as usize] = super::THIN | flags | batch_flags::FADE;
                    twins[row(batch) as usize] = row(twin);
                    row(batch)
                })
            })
            .collect();
        let mut specs = Vec::with_capacity(rows as usize);
        for at in 0..rows {
            let group = sequence.below(groups.len() as u32) as usize;
            let world = translation(
                sequence.next() * 100.0,
                sequence.next() * 100.0,
                sequence.next() * 100.0,
            );
            let mut flags = DRAWN | drawable_flags::FADE | drawable_flags::CAST_SHADOW;
            let kind = sequence.below(20);
            match kind {
                0 => flags &= !drawable_flags::VISIBLE,
                1 => flags &= !drawable_flags::FADE,
                2 | 3 => flags &= !drawable_flags::CAST_SHADOW,
                _ => {}
            }
            if group == 0 && kind >= 10 {
                flags |= drawable_flags::CLUSTERED;
            }
            let layers = 1 + sequence.below(3);
            let slot = if kind == 4 { NO_SLOT } else { at };
            let handle = host.drawable(flags, 0, world);
            // levels past the group's last draw the last, as a mesh with fewer levels than its group does; an
            // impostor casts as the level before it
            let mut levels = [0u32; 8];
            let mut casters = [0u32; 8];
            for level in 0..8 {
                let shown = groups[group][level.min(LEVELS - 1)];
                levels[level] = shown;
                casters[level] = if flags_of[shown as usize] & batch_flags::IMPOSTOR != 0 {
                    groups[group][LEVELS - 2]
                } else {
                    shown
                };
            }
            host.set_level_rows(handle, levels);
            host.set_caster_rows(handle, casters);
            host.set_layers(handle, layers);
            host.set_slot(handle, slot);
            let mut params = [0.0; 16];
            params[..4].copy_from_slice(&[0.5, 0.25, sequence.next(), sequence.next()]);
            host.set_params(handle, params);
            // most rows count up as they are made, as the mesh feed numbers them; one in sixteen counts down, and
            // pairs of those share a number, so ranges need their sort and its tie-break
            let sort_id = if at % 16 == 5 {
                (rows - at) / 32 + 1
            } else {
                at + 1
            };
            host.set_sort_id(handle, sort_id);
            specs.push(Spec {
                handle,
                flags,
                layers,
                slot,
                sort_id,
                levels,
                casters,
            });
        }
        let mut pass_specs = Vec::new();
        for pass in 0..view_passes {
            let mut flags = if pass == 1 { 0 } else { SEEN_ONLY };
            if pass == 0 {
                flags |= CLUSTERS;
            }
            let layers = if pass % 2 == 0 { 0xFFFF_FFFF } else { 1 };
            host.pass(pass, KIND_VIEW, flags, pass as u16, layers);
            pass_specs.push(PassSpec {
                kind: KIND_VIEW,
                flags,
                view: pass,
                layers,
            });
        }
        host.pass(view_passes, KIND_CASTERS, 0, 0, 0xFFFF_FFFF);
        pass_specs.push(PassSpec {
            kind: KIND_CASTERS,
            flags: 0,
            view: 0,
            layers: 0xFFFF_FFFF,
        });
        let mut seeded = Seeded {
            host,
            specs,
            passes: pass_specs,
            inputs: vec![vec![Input::at(0); rows as usize]; view_passes],
            batch_flags: flags_of,
            twins,
            sequence,
        };
        seeded.new_inputs(0.1);
        seeded
    }

    /// New inputs for every view: each slot seen or not, at a level or culled, and a share `fading` of them in a
    /// crossfade from another level or from a culled one.
    pub fn new_inputs(&mut self, fading: f32) {
        for view in 0..self.inputs.len() {
            for slot in 0..self.inputs[view].len() {
                let level = self.sequence.below(LEVELS as u32 + 1) as u8;
                let level = if level as usize == LEVELS {
                    NONE
                } else {
                    level
                };
                let mut input = Input::at(level);
                if self.sequence.next() < fading {
                    let from = self.sequence.below(LEVELS as u32 + 1) as u8;
                    input.fade_levels = if from as usize == LEVELS { NONE } else { from };
                    input.fade = -self.sequence.next().max(1e-6);
                }
                if self.sequence.next() < 0.2 {
                    input.hidden = 1;
                }
                input.caster_levels = if self.sequence.next() < 0.1 {
                    NONE
                } else {
                    self.sequence.below(LEVELS as u32) as u8
                };
                self.inputs[view][slot] = input;
                self.host.input(view, slot as u32, input);
            }
        }
    }

    /// Moves every `step`-th drawable, from the `offset`-th on. Returns how many moved.
    pub fn move_rows(&mut self, offset: usize, step: usize) -> usize {
        let mut moved = 0;
        for at in (offset..self.specs.len()).step_by(step) {
            let world = translation(
                self.sequence.next() * 100.0,
                self.sequence.next() * 100.0,
                self.sequence.next() * 100.0,
            );
            self.host.set_world(self.specs[at].handle, world);
            moved += 1;
        }
        moved
    }

    /// What pass row `pass` lists by the rules: each batch row's instances, in the range's order.
    pub fn model(&self, pass: usize) -> BTreeMap<u32, Vec<Instance>> {
        let spec = self.passes[pass];
        let mut lists: BTreeMap<u32, Vec<Instance>> = BTreeMap::new();
        let mut list = |batch: u32, of: &Spec, outgoing: bool, fade: f32| {
            if batch != 0 {
                lists
                    .entry(batch)
                    .or_default()
                    .push((of.sort_id, row(of.handle), outgoing, fade));
            }
        };
        let flags = |batch: u32| self.batch_flags[batch as usize];
        let twin = |batch: u32| self.twins[batch as usize];
        // a view past the frame's count has no block: its rows read as rows without a slot
        let block: &[Input] = if spec.view < self.host.views as usize {
            &self.inputs[spec.view]
        } else {
            &[]
        };
        for of in &self.specs {
            let input = match block.get(of.slot as usize) {
                Some(input) => *input,
                None => Input::at(0),
            };
            let (level, from, fade) = (input.levels, input.fade_levels, input.fade);
            let gone = (-fade).max(0.0);
            if of.flags & DRAWN != DRAWN {
                continue;
            }
            if spec.kind == KIND_CASTERS {
                if of.flags & drawable_flags::CAST_SHADOW == 0 || input.caster_levels == NONE {
                    continue;
                }
                let steady = of.casters[input.caster_levels as usize];
                if fade != 0.0
                    && level != NONE
                    && from != NONE
                    && of.flags & drawable_flags::FADE != 0
                {
                    let (into, out) = (of.casters[level as usize], of.casters[from as usize]);
                    if into != out && twin(into) != 0 && twin(out) != 0 {
                        list(twin(into), of, false, fade);
                        list(twin(out), of, true, gone);
                        continue;
                    }
                }
                list(steady, of, false, 0.0);
                continue;
            }
            if of.layers & spec.layers == 0 {
                continue;
            }
            let into = if level == NONE {
                0
            } else {
                of.levels[level as usize]
            };
            if input.hidden != 0 {
                // (a geometry pass lists no row its view did not see: ruling R147)
                if spec.kind == KIND_VIEW && spec.flags & SEEN_ONLY == 0 && flags(into) & batch_flags::GPU_CULLED != 0 {
                    list(into, of, false, 0.0);
                }
                continue;
            }
            let out = if fade == 0.0 || from == NONE {
                0
            } else {
                of.levels[from as usize]
            };
            if spec.flags & CLUSTERS != 0 && of.flags & drawable_flags::CLUSTERED != 0 {
                let shown = if level != NONE { into } else { out };
                if shown != 0 && flags(shown) & batch_flags::IMPOSTOR == 0 {
                    continue;
                }
            }
            if fade == 0.0 || into == out {
                list(into, of, false, 0.0);
            } else if of.flags & drawable_flags::FADE != 0
                && (into == 0 || twin(into) != 0)
                && (out == 0 || twin(out) != 0)
            {
                list(twin(into), of, false, fade);
                list(twin(out), of, true, gone);
            } else {
                list(if gone < 0.5 { out } else { into }, of, false, 0.0);
            }
        }
        for instances in lists.values_mut() {
            instances.sort_by_key(|&(sort_id, row, outgoing, _)| (sort_id, row, outgoing));
        }
        lists
    }
}
