//! Two kinds of one key kind (CM3 wave 1's review; `passes/kinds/data.rs`, "Two kinds of one key kind"): a kind's
//! data layout goes by its key kind, so when two kinds of one key kind state different data the first's would win and
//! the second's records would be left out with nothing said. The table fails the frame instead, naming the first kind
//! and `data_layout`, every frame, as it refuses a layout past the limit. Two kinds of one key kind that state the
//! same data draw as before.

mod gbuffer_host;
#[macro_use]
mod kinds_host;

use kinds_host::Scene;
use render_core::graph::{GraphError, GraphErrorKind};
use render_core::passes::kinds::{And, BuiltIn, DataLayout, Kind, Kinds};
use render_core::Status;

/// A kind of key kind 52 that states `layout` and draws nothing.
struct Stating<const N: u8> {
    layout: DataLayout,
}

impl<const N: u8> Kind for Stating<N> {
    const NAME: &'static str = match N {
        0 => "statingFirst",
        _ => "statingSecond",
    };
    const KEY: u8 = 52;

    fn data_layout(&self) -> DataLayout {
        self.layout
    }
}

type Two = render_core::kinds![Stating<0>; render_core::kinds![Stating<1>; BuiltIn]];

fn two(first: DataLayout, second: DataLayout) -> Two {
    And(
        Stating { layout: first },
        And(Stating { layout: second }, BuiltIn::default()),
    )
}

#[test]
fn two_kinds_of_one_key_kind_that_state_different_data_fail_the_frame_naming_the_first() {
    let refused = GraphError {
        kind: GraphErrorKind::UsedTwice,
        pass: "statingFirst",
        resource: "data_layout",
    };
    for (first, second) in [
        (DataLayout::buffers(1), DataLayout::buffers(2)),
        (DataLayout::NONE, DataLayout::buffers(1)),
        (DataLayout::buffers(2), DataLayout::buffers(2).with_fragment(0)),
    ] {
        let mut scene = Scene::new();
        let mut kinds = two(first, second);
        assert!(kinds.reserve(&scene.host.capacities));
        for frame in 0..2 {
            if frame > 0 {
                scene.begin(); // the scene's first frame is begun when it is made
            }
            scene.host.plan();
            assert_eq!(scene.execute(&mut kinds), Status::BadArgument, "{first:?} {second:?}");
            assert_eq!(scene.host.core.graph.error(), Some(refused), "{first:?} {second:?}");
        }
    }

    // the same statement twice: no refusal
    for layout in [DataLayout::NONE, DataLayout::buffers(2).with_fragment(1)] {
        let mut scene = Scene::new();
        let mut kinds = two(layout, layout);
        assert!(kinds.reserve(&scene.host.capacities));
        scene.host.plan();
        assert_eq!(scene.execute(&mut kinds), Status::Ok, "{layout:?}");
        assert_eq!(scene.host.core.graph.error(), None, "{layout:?}");
    }
}
