//! The frame's pass kinds and phases (task D1; design row D1, "every pass kind declared"; `architecture.md` §10, "a
//! table of phases in `rc-graph`... a pass declares its phase and, within it, `after` another pass by name; otherwise
//! declaration order"): through the builder calls a pass makes (`.kind`, `.phase`, `.after`) and the order the graph
//! runs them in (`GraphState::order`).

mod graph_host;

use graph_host::Host;
use render_core::graph::{GraphErrorKind, GraphState, PassKind, Phase, TextureDecl};
use render_core::Status;
use render_device::{ColorLoad, TextureFormat};
use render_null::NullDevice;

/// The oracle: `PassKind` in `src/engine/render/passPlan.ts` (lines 34 to 71), in the order `planCamera` pushes them
/// (lines 433 to 472): what the core's kinds and their order must be, but for `ao`, which that plan has after
/// `exposure`: the core works it out before the opaque pass (ruling R163; CM4, task D11c).
const PASS_PLAN_ORDER: [&str; 36] = [
    "clear",
    "geometry",
    "dbuffer",
    "decalResolve",
    "manyLights",
    "gi",
    "giReflections",
    "planar",
    "ao",
    "contactShadows",
    "lights2d",
    "volumetric",
    "hairPrepass",
    "render",
    "decals",
    "decalEmissive",
    "subsurface",
    "ssgi",
    "ssr",
    "volumetricApply",
    "sceneColor",
    "lowres",
    "lensFlareOcclusion",
    "reactive",
    "upscale",
    "taa",
    "exposure",
    "dof",
    "motionBlur",
    "panini",
    "lensFlare",
    "bloom",
    "sslf",
    "ca",
    "finish",
    "fxaa",
];

/// The pass names the frame below declares, one a kind (a pass name is `&'static str`).
fn pass_name(kind: PassKind) -> &'static str {
    kind.name()
}

#[test]
fn every_one_of_the_36_pass_kinds_is_declared_with_its_name_byte_and_phase_in_the_plans_order() {
    assert_eq!(PassKind::ALL.len(), 36);
    let names: Vec<_> = PassKind::ALL.iter().map(|kind| kind.name()).collect();
    assert_eq!(names, PASS_PLAN_ORDER);
    for (at, kind) in PassKind::ALL.iter().enumerate() {
        assert_eq!(usize::from(kind.index()), at);
        assert_eq!(PassKind::from_index(kind.index()), Some(*kind));
        assert_eq!(PassKind::from_name(kind.name()), Some(*kind));
    }
    assert_eq!(PassKind::from_index(36), None);
    assert_eq!(PassKind::from_name("present"), None);
    // the phases keep the plan's order, and are the design's table's
    for pair in PassKind::ALL.windows(2) {
        assert!(pair[0].phase() <= pair[1].phase(), "{:?} after {:?}", pair[0], pair[1]);
    }
    assert_eq!(Phase::ALL.len(), 13);
    assert!(Phase::ALL.windows(2).all(|pair| pair[0] < pair[1]));
    assert_eq!(PassKind::Geometry.phase(), Phase::Geometry);
    assert_eq!(PassKind::Render.phase(), Phase::Opaque);
    assert_eq!(PassKind::SceneColor.phase(), Phase::SceneColourCopy);
    assert_eq!(PassKind::Taa.phase(), Phase::Upscale);
    assert_eq!(PassKind::Finish.phase(), Phase::Post);
}

#[test]
fn passes_declared_as_kinds_run_in_the_kinds_order_whatever_order_they_were_declared_in() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    let ids = host.frame(&mut device, |graph| {
        PassKind::ALL
            .iter()
            .rev()
            .map(|&kind| (kind, graph.add_pass(pass_name(kind)).kind(kind).id()))
            .collect::<Vec<_>>()
    });
    let order: Vec<_> = host.graph.order().map(|(_, name)| name).collect();
    assert_eq!(order, PASS_PLAN_ORDER);
    for (kind, id) in ids {
        assert_eq!(host.graph.targets(id).unwrap().kind, Some(kind));
    }
}

#[test]
fn a_pass_naming_neither_runs_after_the_one_declared_before_it_and_one_naming_a_phase_after_its_kinds() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    host.frame(&mut device, |graph| {
        graph.add_pass("first");
        graph.add_pass("tonemap").kind(PassKind::Finish);
        graph.add_pass("after tonemap");
        graph.add_pass("my post effect").phase(Phase::Post);
        graph.add_pass("bloom").kind(PassKind::Bloom);
        graph.add_pass("colour").kind(PassKind::Render);
        graph.add_pass("after colour");
        graph.add_pass("shadow").phase(Phase::Shadows);
        graph.add_pass("ui").phase(Phase::Ui);
        graph.add_pass("present");
    });
    let order: Vec<_> = host.graph.order().map(|(_, name)| name).collect();
    assert_eq!(
        order,
        [
            "first",
            "shadow",
            "colour",
            "after colour",
            "bloom",
            "tonemap",
            "after tonemap",
            "my post effect",
            "ui",
            "present"
        ]
    );
}

#[test]
fn passes_that_name_nothing_keep_declaration_order() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    host.frame(&mut device, |graph| {
        for name in ["d", "c", "b", "a"] {
            graph.add_pass(name);
        }
    });
    let order: Vec<_> = host.graph.order().map(|(_, name)| name).collect();
    assert_eq!(order, ["d", "c", "b", "a"]);
}

#[test]
fn after_moves_a_pass_behind_the_one_it_names_within_its_phase() {
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    host.frame(&mut device, |graph| {
        graph.add_pass("outline").phase(Phase::Post).after("vignette");
        graph.add_pass("grain").phase(Phase::Post);
        graph.add_pass("vignette").phase(Phase::Post);
        graph.add_pass("fog").phase(Phase::Post).after("not this frame");
    });
    let order: Vec<_> = host.graph.order().map(|(_, name)| name).collect();
    assert_eq!(order, ["grain", "vignette", "outline", "fog"]);

    // a chain of `after`s
    host.frame(&mut device, |graph| {
        graph.add_pass("c").after("b");
        graph.add_pass("b").after("a");
        graph.add_pass("a");
    });
    let order: Vec<_> = host.graph.order().map(|(_, name)| name).collect();
    assert_eq!(order, ["a", "b", "c"]);
}

#[test]
fn after_a_later_phase_or_a_cycle_is_a_status() {
    type Setup = fn(&mut GraphState);
    let cases: [(&str, Setup); 2] = [
        ("after a pass of a later phase", |graph| {
            graph.add_pass("colour").kind(PassKind::Render).after("tonemap");
            graph.add_pass("tonemap").kind(PassKind::Finish);
        }),
        ("a cycle", |graph| {
            graph.add_pass("a").after("b");
            graph.add_pass("b").after("a");
        }),
    ];
    for (case, setup) in cases {
        let mut host = Host::new(64, 64);
        let mut device = NullDevice::new();
        let (status, ()) = host.compile(&mut device, setup);
        assert_eq!(status, Status::BadArgument, "{case}");
        assert_eq!(host.graph.error().unwrap().kind, GraphErrorKind::BadOrder, "{case}");
        assert_eq!(host.graph.order().count(), 0, "{case}");
    }
}

#[test]
fn reads_are_checked_in_the_order_passes_run_not_the_order_they_were_declared() {
    let declare = |kinds: bool| {
        move |graph: &mut GraphState| {
            let mut tonemap = graph.add_pass("tonemap");
            tonemap
                .create("finish", TextureDecl::surface(TextureFormat::Rgba8Unorm))
                .sample("scene")
                .colour("finish", ColorLoad::Clear([0.0; 4]), true);
            if kinds {
                tonemap.kind(PassKind::Finish);
            }
            let mut colour = graph.add_pass("colour");
            colour
                .create("scene", TextureDecl::surface(TextureFormat::Rgba16Float))
                .colour("scene", ColorLoad::Clear([0.0; 4]), true);
            if kinds {
                colour.kind(PassKind::Render);
            }
            // named a phase: a pass naming nothing would run where the colour pass, declared before it, does
            graph.add_pass("present").phase(Phase::Ui).sample("finish");
        }
    };
    let mut host = Host::new(64, 64);
    let mut device = NullDevice::new();
    // as kinds, the colour pass runs first, so the tone map's read follows its write
    let (status, ()) = host.compile(&mut device, declare(true));
    assert_eq!(status, Status::Ok, "{:?}", host.graph.error());
    let order: Vec<_> = host.graph.order().map(|(_, name)| name).collect();
    assert_eq!(order, ["colour", "tonemap", "present"]);
    host.execute(&mut device);
    // in declaration order it would not; and the scene is created after its first use
    let (status, ()) = host.compile(&mut device, declare(false));
    assert_eq!(status, Status::BadArgument);
    assert_eq!(
        host.graph.error().unwrap().kind,
        GraphErrorKind::CreatedAfterUse
    );
}
