//! Which light from everywhere a surface takes in a World with global illumination (CM4, task D8c3): the lit fragment run
//! whole (`colour.wgsl`, on `kernel_eval`) with every source there is, each a light of its own strength, so that the
//! number that comes out says which one it took, and that it took no second one beside it. And what the pass lays into the
//! layers the fragment reads (`lighting/global_illumination.wgsl`).

mod kernel_eval;

use kernel_eval::{word, Evaluator, Read};
use render_shader::colour::LIBRARY;
use render_shader::geometry::{lit, GeometryVariant, MaterialValues, ViewValues, MATERIAL_BYTES, VIEW_RECORD_BYTES};
use render_shader::lighting::{bind, flag, table, LightingRow, SHADOWS_BYTES};
use render_shader::{compose, Define, COLOUR_SOURCE};

/// What each source gives: the light from everywhere in red, the mirrored light in green.
const SKY: f32 = 1.0;
const VOLUME: f32 = 2.0;
const LIGHTMAP: f32 = 4.0;
const GATHERED: f32 = 8.0;
const TRACED: f32 = 16.0;
const MIRROR: f32 = 32.0;
/// The layers of `screen_light`: the occlusion, the two that global illumination lays, a mirror's picture.
const OCCLUSION_LAYER: u32 = 0;
const DIFFUSE_LAYER: u32 = 2;
const SPECULAR_LAYER: u32 = 3;
const MIRROR_LAYER: u32 = 5;
/// The binding of group 1 the lightmap's light is at.
const ATLAS: u32 = 22;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Surface {
    Opaque,
    Blended,
    /// With a lightmap.
    Mapped,
}

/// What the World has of it.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Gi {
    Off,
    /// The World's probes alone: the tier has no more, or the view is none it gathers.
    Probes,
    /// The layers are there and the pixel was not gathered.
    Cleared,
    Gathered,
}

#[derive(Clone, Copy, Debug)]
struct Case {
    gi: Gi,
    /// A volume of probes is about the surface.
    volume: bool,
    /// The share of the mirror's picture over the pixel, where there is one.
    mirror: Option<f32>,
    occlusion: f32,
    sun: bool,
}

const PLAIN: Case = Case { gi: Gi::Off, volume: false, mirror: None, occlusion: 1.0, sun: false };

fn words(bytes: &[u8]) -> Vec<u32> {
    bytes.chunks(4).map(|word| u32::from_le_bytes(word.try_into().unwrap())).collect()
}

fn text(surface: Surface) -> String {
    use GeometryVariant as V;
    let variant = V::new(if surface == Surface::Mapped { V::NORMAL | V::UV2 | V::LIGHTMAP } else { V::NORMAL }).defines();
    let blended = [Define::on("BLENDED")];
    let defines = [&variant[..], if surface == Surface::Blended { &blended } else { &[] }].concat();
    compose("colour", COLOUR_SOURCE, &defines, &LIBRARY[..]).unwrap().into_text()
}

fn row(case: &Case) -> LightingRow {
    let mut row = LightingRow::NONE;
    row.counts = [flag::SPECULAR | flag::ENVIRONMENT, 0, 0, 1];
    row.environment.harmonics[0] = [SKY, 0.0, 0.0, 0.0];
    row.environment.turn = [1.0, 0.0, 1.0, 8.0];
    if case.gi != Gi::Off {
        row.counts[0] |= flag::GLOBAL_ILLUMINATION;
    }
    if matches!(case.gi, Gi::Cleared | Gi::Gathered) {
        [row.screen_indirect[2], row.screen_indirect[3]] = [DIFFUSE_LAYER as i32, SPECULAR_LAYER as i32];
    }
    if case.volume {
        row.counts[0] |= flag::PROBE_VOLUMES;
        row.captures[2] = 1;
    }
    if case.occlusion < 1.0 {
        row.screen_shadow[0] = OCCLUSION_LAYER as i32;
    }
    if case.mirror.is_some() {
        row.screen_other[0] = MIRROR_LAYER as i32;
    }
    if case.sun {
        row.counts[1] = 1;
        // (its light in blue, which nothing else has)
        row.suns[0].direction = [0.0, -1.0, 0.0, row.suns[0].direction[3]];
        row.suns[0].radiance = [0.0, 0.0, 3.0, 0.0];
        row.suns[0].which = [3, 0, u32::MAX, 0];
    }
    row
}

fn material() -> Vec<u32> {
    let values = MaterialValues {
        base_colour: [0.5, 0.5, 0.5, 1.0],
        emissive: [0.0; 3],
        metal: 0.0,
        roughness: 0.25,
        normal_scale: 1.0,
        alpha_cutoff: 0.5,
        reactive: 0.0,
        dielectric_f0: MaterialValues::DIELECTRIC_F0,
        uv_transform: [1.0, 1.0, 0.0, 0.0],
        uv_turn: [0.0, 0.0],
    };
    let mut out = [0.0; MATERIAL_BYTES / 4];
    values.write(&mut out);
    out.map(f32::to_bits).to_vec()
}

/// The fragment's parameter `name`: a floor seen from straight above, at pixel (7, 5).
fn varying(name: &str) -> Vec<u32> {
    let floats: &[f32] = match name {
        "position" => &[7.5, 5.5, 0.25, 1.0],
        "world_position" => &[0.0, 0.0, 0.0],
        "view_z" => &[5.0],
        "normal" => &[0.0, 1.0, 0.0],
        "uv2" | "lightmap" => &[0.25, 0.75],
        "front" => return vec![1],
        "flags" => return vec![0],
        "lit" => return vec![1, lit::RECEIVES_SHADOWS | lit::LIGHTMAP],
        other => panic!("{other}: a varying this file has no value for"),
    };
    floats.iter().map(|v| v.to_bits()).collect()
}

fn shaded(surface: Surface, case: Case) -> [f32; 3] {
    let mut module = Evaluator::new(&text(surface));
    module.texture_sizes(|_, _| [16, 12]);
    module.textures(move |read: &Read| {
        let texel = match (read.group, read.binding) {
            (3, bind::LUTS) => {
                assert_eq!(read.level, Some((table::BRDF as f32).to_bits()));
                // (all that is mirrored is mirrored at the surface's F0)
                [0.0, 1.0, 1.0, 1.0]
            }
            (3, bind::SKY_CUBE) => [0.0, SKY, 0.0, 1.0],
            // (the three channels stand side by side: the first is red's)
            (3, bind::IRRADIANCE_VOLUME) => [if f32::from_bits(read.at[0]) < 0.3 { VOLUME } else { 0.0 }, 0.0, 0.0, 0.0],
            (1, ATLAS) => [1.0, 0.0, 0.0, 1.0 / LIGHTMAP],
            (3, bind::SCREEN_LIGHT) => {
                assert_eq!(read.at, [7, 5], "at the pixel");
                let gathered = case.gi == Gi::Gathered;
                match read.layer {
                    Some(OCCLUSION_LAYER) => [case.occlusion, 0.0, 0.0, 0.0],
                    Some(DIFFUSE_LAYER) if gathered => [GATHERED, 0.0, 0.0, 1.0],
                    Some(SPECULAR_LAYER) if gathered => [0.0, TRACED, 0.0, 1.0],
                    Some(DIFFUSE_LAYER | SPECULAR_LAYER) => [0.0; 4],
                    Some(MIRROR_LAYER) => {
                        let share = case.mirror.unwrap();
                        [0.0, MIRROR * share, 0.0, share]
                    }
                    layer => panic!("layer {layer:?}"),
                }
            }
            other => panic!("nothing reads {other:?}"),
        };
        texel.map(f32::to_bits)
    });
    let mut view = [0.0; VIEW_RECORD_BYTES / 4];
    ViewValues { eye: [0.0, 5.0, 0.0], eye_w: -1.0, ..ViewValues::default() }.write(&mut view);
    for (name, mut value) in [("view", view.map(f32::to_bits).to_vec()), ("material", material())] {
        value.truncate(module.words_of(name).expect("a block of the template"));
        module.bind(name, value);
    }
    module.bind("lighting", words(row(&case).bytes()));
    module.bind("shadows", vec![0; SHADOWS_BYTES / 4]);
    // the volume, 8 m a side round the surface: its corner and its blend; its size and its bias; its probes and its
    // intensity; its slice and one over the texture's size
    let volume = [[-4.0, -4.0, -4.0, 1.0], [8.0, 8.0, 8.0, 0.1], [2.0, 2.0, 2.0, 1.0], [0.0, 1.0 / 6.0, 0.5, 0.5]];
    let mut captures = volume.concat().iter().map(|v: &f32| v.to_bits()).collect::<Vec<_>>();
    captures[12] = 0;
    module.bind("captures", captures);
    let arguments: Vec<u32> = module.parameters("colour").iter().flat_map(|(name, _)| varying(name)).collect();
    let colour: Vec<f32> = module.call("colour", &arguments).into_iter().map(|v| f32::from_bits(word(v))).collect();
    [colour[0], colour[1], colour[2]]
}

/// What the surface took of the light from everywhere and of the mirrored light, in the sources' own numbers.
fn took(surface: Surface, case: Case) -> [f32; 2] {
    let one = shaded(Surface::Opaque, PLAIN);
    let got = shaded(surface, case);
    assert!(one[0] > 0.1 && one[1] > 0.01, "{one:?}");
    [got[0] / one[0], got[1] / one[1]]
}

fn expect(surface: Surface, case: Case, wanted: [f32; 2]) {
    let got = took(surface, case);
    let near = got.iter().zip(wanted).all(|(got, wanted)| (got - wanted).abs() < 1e-3 * wanted);
    assert!(near, "{surface:?} {case:?}: {got:?}, not {wanted:?}");
}

/// The same where the sky is what is mirrored: as bright as the light about the surface says, which the probes know better
/// than a cube does (`volume_correction`).
fn expect_sky(surface: Surface, case: Case, wanted: f32) {
    let [irradiance, mirrored] = took(surface, case);
    let brightest = if case.volume { VOLUME / SKY } else { 1.0 + 1e-5 };
    let corrected = case.volume == (mirrored > 1.01 * SKY);
    assert!((irradiance - wanted).abs() < 1e-3 * wanted, "{surface:?} {case:?}: {irradiance}, not {wanted}");
    assert!(corrected && (SKY * 0.999..=SKY * brightest).contains(&mirrored), "{surface:?} {case:?}: {mirrored}");
}

#[test]
fn an_opaque_surface_takes_what_was_gathered_in_the_place_of_every_other_light_from_everywhere() {
    for volume in [false, true] {
        for surface in [Surface::Opaque, Surface::Mapped] {
            expect(surface, Case { gi: Gi::Gathered, volume, ..PLAIN }, [GATHERED, TRACED]);
        }
    }
}

#[test]
fn what_was_not_gathered_takes_the_probes_of_the_world() {
    for surface in [Surface::Opaque, Surface::Blended, Surface::Mapped] {
        expect_sky(surface, Case { gi: Gi::Probes, volume: true, ..PLAIN }, VOLUME);
        // and past the last of them the sky
        expect_sky(surface, Case { gi: Gi::Probes, ..PLAIN }, SKY);
        // (a pixel of a view that is gathered, for a frame in which its picture is not made)
        let [irradiance, mirrored] = took(surface, Case { gi: Gi::Cleared, volume: true, ..PLAIN });
        assert!((irradiance - VOLUME).abs() < 1e-3 && (SKY * 0.999..=VOLUME).contains(&mirrored), "{irradiance}, {mirrored}");
    }
    // a blended surface never what was gathered at its pixel: that is of the surface behind it
    expect_sky(Surface::Blended, Case { gi: Gi::Gathered, volume: true, ..PLAIN }, VOLUME);
}

#[test]
fn a_lightmapped_surface_is_not_lit_twice() {
    for volume in [false, true] {
        expect_sky(Surface::Mapped, Case { volume, ..PLAIN }, LIGHTMAP);
    }
    // its lights shine in a World with global illumination: the map, which holds them too, is left whatever was gathered
    for (gi, light) in [(Gi::Probes, VOLUME), (Gi::Cleared, VOLUME), (Gi::Gathered, GATHERED)] {
        assert_eq!(took(Surface::Mapped, Case { gi, volume: true, ..PLAIN })[0].round(), light, "{gi:?}");
    }
}

#[test]
fn a_planar_mirror_is_over_the_traced_light_and_not_beside_it() {
    let case = Case { gi: Gi::Gathered, volume: true, ..PLAIN };
    expect(Surface::Opaque, Case { mirror: Some(1.0), ..case }, [GATHERED, MIRROR]);
    expect(Surface::Opaque, Case { mirror: Some(0.25), ..case }, [GATHERED, 0.25 * MIRROR + 0.75 * TRACED]);
}

#[test]
fn the_screens_occlusion_darkens_what_was_gathered_and_no_light_of_the_sun() {
    let case = Case { gi: Gi::Gathered, volume: true, sun: true, ..PLAIN };
    let [open, shut] = [1.0, 0.25].map(|occlusion| shaded(Surface::Opaque, Case { occlusion, ..case }));
    assert!(shut[0] < 0.6 * open[0] && shut[0] >= 0.25 * open[0], "{open:?}, {shut:?}");
    assert!(shut[1] < open[1], "{open:?}, {shut:?}");
    // (the sun's highlight is blue as its diffuse light is)
    assert!(open[2] > 0.1 && open[2] == shut[2], "{open:?}, {shut:?}");
}

/// The pass takes a view's pictures from their own corner, and says of each pixel whether it has a surface.
#[test]
fn the_layers_hold_a_views_light_at_its_pixels_and_say_where_there_is_none() {
    let mut module = Evaluator::new(include_str!("../../../shaders/lighting/global_illumination.wgsl"));
    const FAR: f32 = 100.0;
    for (depth, held) in [(5.0, true), (99.0, true), (0.0, false), (FAR, false), (2.0 * FAR, false)] {
        module.bind("view", vec![320, 180, 320, 180, FAR.to_bits(), 0, 0, 0]);
        module.textures(move |read| {
            let (at, texel) = match read.binding {
                1 => ([20, 10], [0.5, 0.25, 0.125, 7.0]),
                2 => ([20, 10], [3.0, 2.0, 1.0, 7.0]),
                3 => ([340, 190], [depth, 0.0, 0.0, 0.0]),
                other => panic!("{other}"),
            };
            assert_eq!(read.at, at, "binding {}", read.binding);
            texel.map(f32::to_bits)
        });
        let place = [340.5f32, 190.5, 0.0, 1.0].map(f32::to_bits);
        let got: Vec<f32> = module.call("fragment_layers", &place).into_iter().map(|v| f32::from_bits(word(v))).collect();
        let wanted = if held { [0.5, 0.25, 0.125, 1.0, 3.0, 2.0, 1.0, 1.0] } else { [0.0; 8] };
        assert_eq!(got, wanted, "{depth} m away");
    }
}

/// A World of every kind at once: whatever draws a surface, the lit fragment it comes to is the one above. What a kind
/// gives of its own (its vertex, its varyings, its surface) stands before the light, and the gathered light is read
/// behind it by the same two functions, once each.
#[test]
fn every_kind_of_surface_takes_it_through_the_same_functions() {
    use render_shader::kind::{Hook, Hooks};
    macro_rules! chunks {
        ($($name:literal),+) => { concat!($(include_str!(concat!("../../../shaders/kinds/", $name, ".wgsl"))),+) };
    }
    const INDEX: &str = "    @builtin(vertex_index) kind_vertex_index: u32,\n";
    let pulled = |text| Hooks::NONE.with(Hook::VertexInputs, INDEX).with(Hook::Vertex, text);
    let kinds = [
        ("a plain mesh, a batch, a static block", Hooks::NONE),
        ("a skin", pulled(chunks!("skin_scene"))),
        ("a cluster", pulled(chunks!("clusters_pull", "clusters_scene"))),
        ("a crowd", pulled(chunks!("crowd_records", "crowd_palette", "crowd_pull", "crowd_scene"))),
        ("a terrain", Hooks::NONE.with(Hook::Vertex, chunks!("terrain_records", "terrain_scene")).with(Hook::Varyings, chunks!("terrain_varyings")).with(Hook::Surface, chunks!("terrain_surface"))),
        ("a terrain's detail", Hooks::NONE.with(Hook::Vertex, chunks!("terrain_detail_records", "terrain_detail_scene")).with(Hook::Varyings, chunks!("terrain_detail_varyings")).with(Hook::Surface, chunks!("terrain_detail_surface"))),
        ("an impostor", Hooks::NONE.with(Hook::Vertex, chunks!("impostor_maths", "impostor_scene")).with(Hook::Varyings, chunks!("impostor_varyings")).with(Hook::Coverage, chunks!("impostor_coverage")).with(Hook::Surface, chunks!("impostor_surface"))),
    ];
    // from the line the light begins at, the fragment of a plain mesh
    let lit = |name: &str, hooks: &Hooks| {
        let variant = GeometryVariant::new(GeometryVariant::NORMAL | GeometryVariant::UV);
        let text = render_shader::colour::compose_with(variant, hooks).unwrap_or_else(|e| panic!("{name}: {e}")).into_text();
        for call in [" screen_irradiance(p, irradiance)", " screen_radiance(p, radiance)"] {
            assert_eq!(text.matches(call).count(), 1, "{name}:{call}");
        }
        let code = text.lines().map(|line| line.split("//").next().unwrap().trim()).filter(|line| !line.is_empty());
        let code: Vec<&str> = code.skip_while(|line| !line.starts_with("let brdf = ")).collect();
        assert!(!code.is_empty(), "{name}: no light begins");
        code.join("\n")
    };
    let plain = lit(kinds[0].0, &kinds[0].1);
    for (name, hooks) in &kinds[1..] {
        assert!(lit(name, hooks) == plain, "{name} is lit by a text of its own");
    }
}
