// The credits screen's list (ui/Credits.svelte): every third-party source of LICENSES.md, written by tools/credits.mjs
// from its third-party table (as CREDITS.md is). Don't edit by hand: run the tool again after prepare-assets.mjs.

/** A third-party source: what it is, who made it, its licence and where it's from; `attribution` when the licence asks for it. */
export interface Credit {
  readonly title: string;
  readonly author: string;
  readonly licence: string;
  readonly source: string;
  readonly attribution: boolean;
}

export const CREDITS: readonly Credit[] = [
  { title: "Coastal Cliff 01 (Poly Haven)", author: "Rob Tuytel, Rico Cilliers", licence: "CC0 1.0", source: "https://polyhaven.com/a/coastal_cliff_01", attribution: false },
  { title: "Coastal Cliff 02 (Poly Haven)", author: "Rob Tuytel", licence: "CC0 1.0", source: "https://polyhaven.com/a/coastal_cliff_02", attribution: false },
  { title: "Coast Rocks 01 (Poly Haven)", author: "Rob Tuytel, Rico Cilliers", licence: "CC0 1.0", source: "https://polyhaven.com/a/coast_rocks_01", attribution: false },
  { title: "Coast Rocks 02 (Poly Haven)", author: "Rob Tuytel, Rico Cilliers", licence: "CC0 1.0", source: "https://polyhaven.com/a/coast_rocks_02", attribution: false },
  { title: "Coast Land Rocks 02 (Poly Haven)", author: "Rob Tuytel, Rico Cilliers", licence: "CC0 1.0", source: "https://polyhaven.com/a/coast_land_rocks_02", attribution: false },
  { title: "Sand Rocks Small 01 (Poly Haven)", author: "Rob Tuytel, Rico Cilliers", licence: "CC0 1.0", source: "https://polyhaven.com/a/sand_rocks_small_01", attribution: false },
  { title: "Island Tree 01 (Poly Haven)", author: "Rob Tuytel, Rico Cilliers", licence: "CC0 1.0", source: "https://polyhaven.com/a/island_tree_01", attribution: false },
  { title: "Grass Medium 01 (Poly Haven)", author: "Rob Tuytel, Rico Cilliers", licence: "CC0 1.0", source: "https://polyhaven.com/a/grass_medium_01", attribution: false },
  { title: "Flower Gazania (Poly Haven)", author: "James Ray Cock, Jenelle van Heerden", licence: "CC0 1.0", source: "https://polyhaven.com/a/flower_gazania", attribution: false },
  { title: "Fern 02 (Poly Haven)", author: "Rob Tuytel, Rico Cilliers", licence: "CC0 1.0", source: "https://polyhaven.com/a/fern_02", attribution: false },
  { title: "Shrub 03 (Poly Haven)", author: "Rico Cilliers", licence: "CC0 1.0", source: "https://polyhaven.com/a/shrub_03", attribution: false },
  { title: "Shrub Sorrel 01 (Poly Haven)", author: "Rico Cilliers", licence: "CC0 1.0", source: "https://polyhaven.com/a/shrub_sorrel_01", attribution: false },
  { title: "Dutch Ship Medium (Poly Haven)", author: "James Ray Cock, Rico Cilliers, Nicolò Zubbini", licence: "CC0 1.0", source: "https://polyhaven.com/a/dutch_ship_medium", attribution: false },
  { title: "Ship Pinnace (Poly Haven)", author: "James Ray Cock, Rico Cilliers, Nicolò Zubbini, Yann Kervran", licence: "CC0 1.0", source: "https://polyhaven.com/a/ship_pinnace", attribution: false },
  { title: "Modular Wooden Pier (Poly Haven)", author: "Rico Cilliers", licence: "CC0 1.0", source: "https://polyhaven.com/a/modular_wooden_pier", attribution: false },
  { title: "Barrel_01 (Poly Haven)", author: "Jorge Camacho", licence: "CC0 1.0", source: "https://polyhaven.com/a/Barrel_01", attribution: false },
  { title: "Wooden Barrels 01 (Poly Haven)", author: "James Ray Cock", licence: "CC0 1.0", source: "https://polyhaven.com/a/wooden_barrels_01", attribution: false },
  { title: "Wooden Crate 01 (Poly Haven)", author: "James Ray Cock", licence: "CC0 1.0", source: "https://polyhaven.com/a/wooden_crate_01", attribution: false },
  { title: "Lantern 01 (Poly Haven)", author: "Rajil Jose Macatangay", licence: "CC0 1.0", source: "https://polyhaven.com/a/Lantern_01", attribution: false },
  { title: "Street Lamp 01 (Poly Haven)", author: "Josh Dean", licence: "CC0 1.0", source: "https://polyhaven.com/a/street_lamp_01", attribution: false },
  { title: "Ocean Buoy (Poly Haven)", author: "Mateusz Sadek", licence: "CC0 1.0", source: "https://polyhaven.com/a/ocean_buoy", attribution: false },
  { title: "Lateral Sea Marker (Poly Haven)", author: "James Ray Cock, Kuutti Siitonen", licence: "CC0 1.0", source: "https://polyhaven.com/a/lateral_sea_marker", attribution: false },
  { title: "Lifebuoy (Poly Haven)", author: "Hank Kaamura", licence: "CC0 1.0", source: "https://polyhaven.com/a/lifebuoy", attribution: false },
  { title: "Fishermans Hat (Poly Haven)", author: "PierreB3D", licence: "CC0 1.0", source: "https://polyhaven.com/a/fishermans_hat", attribution: false },
  { title: "Wicker Basket 01 (Poly Haven)", author: "Kuutti Siitonen", licence: "CC0 1.0", source: "https://polyhaven.com/a/wicker_basket_01", attribution: false },
  { title: "Food Apple 01 (Poly Haven)", author: "Oliver Harries", licence: "CC0 1.0", source: "https://polyhaven.com/a/food_apple_01", attribution: false },
  { title: "Lemon (Poly Haven)", author: "Kuutti Siitonen", licence: "CC0 1.0", source: "https://polyhaven.com/a/lemon", attribution: false },
  { title: "Marble Bust 01 (Poly Haven)", author: "Rico Cilliers", licence: "CC0 1.0", source: "https://polyhaven.com/a/marble_bust_01", attribution: false },
  { title: "Ground054 (ambientCG)", author: "ambientCG (Lennart Demes)", licence: "CC0 1.0", source: "https://ambientcg.com/view?id=Ground054", attribution: false },
  { title: "Grass004 (ambientCG)", author: "ambientCG (Lennart Demes)", licence: "CC0 1.0", source: "https://ambientcg.com/view?id=Grass004", attribution: false },
  { title: "Rock064 (ambientCG)", author: "ambientCG (Lennart Demes)", licence: "CC0 1.0", source: "https://ambientcg.com/view?id=Rock064", attribution: false },
  { title: "Ground037 (ambientCG)", author: "ambientCG (Lennart Demes)", licence: "CC0 1.0", source: "https://ambientcg.com/view?id=Ground037", attribution: false },
  { title: "Rigged Figure (Khronos glTF Sample Assets)", author: "Cesium (© 2017 Cesium)", licence: "CC BY 4.0", source: "https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/RiggedFigure", attribution: true },
  { title: "Plaster001 (ambientCG)", author: "ambientCG (Lennart Demes)", licence: "CC0 1.0", source: "https://ambientcg.com/view?id=Plaster001", attribution: false },
  { title: "PaintedPlaster017 (ambientCG)", author: "ambientCG (Lennart Demes)", licence: "CC0 1.0", source: "https://ambientcg.com/view?id=PaintedPlaster017", attribution: false },
  { title: "Bricks105 (ambientCG)", author: "ambientCG (Lennart Demes)", licence: "CC0 1.0", source: "https://ambientcg.com/view?id=Bricks105", attribution: false },
  { title: "RoofingTiles013A (ambientCG)", author: "ambientCG (Lennart Demes)", licence: "CC0 1.0", source: "https://ambientcg.com/view?id=RoofingTiles013A", attribution: false },
  { title: "Wood098 (ambientCG)", author: "ambientCG (Lennart Demes)", licence: "CC0 1.0", source: "https://ambientcg.com/view?id=Wood098", attribution: false },
  { title: "PavingStones151 (ambientCG)", author: "ambientCG (Lennart Demes)", licence: "CC0 1.0", source: "https://ambientcg.com/view?id=PavingStones151", attribution: false },
  { title: "Planks037A (ambientCG)", author: "ambientCG (Lennart Demes)", licence: "CC0 1.0", source: "https://ambientcg.com/view?id=Planks037A", attribution: false },
  { title: "Fabric085 (ambientCG)", author: "ambientCG (Lennart Demes)", licence: "CC0 1.0", source: "https://ambientcg.com/view?id=Fabric085", attribution: false },
  { title: "Metal049A (ambientCG)", author: "ambientCG (Lennart Demes)", licence: "CC0 1.0", source: "https://ambientcg.com/view?id=Metal049A", attribution: false },
  { title: "Leaking012A (ambientCG)", author: "ambientCG (Lennart Demes)", licence: "CC0 1.0", source: "https://ambientcg.com/view?id=Leaking012A", attribution: false },
  { title: "MakeHuman base mesh hm08 and macro targets (MakeHuman)", author: "MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier), originally Manuel Bastioni", licence: "CC0 1.0", source: "https://github.com/makehumancommunity/makehuman/tree/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data", attribution: false },
  { title: "MakeHuman system assets (eyes, eyebrows, eyelashes, hair, skin) (MakeHuman)", author: "MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier)", licence: "CC0 1.0", source: "http://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html", attribution: false },
];
