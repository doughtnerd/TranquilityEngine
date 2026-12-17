// The crowd's sidewalk lanes (ADR 0786 §4.3, §4.10): the `myco.crowdlanes@1` asset generate.mjs writes for the night
// city. No random draws: the lanes follow the blocks, so the rest of the city's files stay as they were.
//
// - Each block's sidewalk is a loop of four edges through its corners, down the middle of the sidewalk (the walkers'
//   two loops, 2.2 m and 2.8 m in from the curb, either side of it), as wide as the sidewalk less its curb and wall.
// - At every street between two blocks, two crossings join the facing corners, flagged CROSSING (agents wait at a
//   closed one).
// - `agentsPerMetre` is set so that density 1 asks for the sample's 250 walkers over every lane metre: the stations'
//   1,000, 2,500 and 5,000 agents are densities 4, 10 and 20.

/** `LANE_FLAGS.CROSSING` (src/plugins/crowds/runtime/types.ts). */
export const CROSSING = 1;
export const CROWD_LANES_FORMAT = "myco.crowdlanes@1";

const r3 = (v) => +v.toFixed(3);

/**
 * The lanes of a `blocks` × `blocks` grid of `block`-metre blocks at `pitch` metres, each with a `sidewalk`-metre
 * sidewalk `curb` metres high; `agents` at density 1. Corner c of block (i, j) is node (i · blocks + j) · 4 + c, c going
 * round the block from its south-west corner (0 SW, 1 SE, 2 NE, 3 NW; x east, z north).
 */
export function sidewalkLanes({ blocks, block, pitch, sidewalk, curb, agents = 250 }) {
  const half = block / 2 - sidewalk / 2;
  const width = r3(sidewalk - 1);
  const nodes = [], edges = [];
  const at = (i, j, c) => (i * blocks + j) * 4 + c;
  for (let i = 0; i < blocks; i++)
    for (let j = 0; j < blocks; j++) {
      const x = (i - (blocks - 1) / 2) * pitch, z = (j - (blocks - 1) / 2) * pitch;
      nodes.push([r3(x - half), r3(curb), r3(z - half)], [r3(x + half), r3(curb), r3(z - half)], [r3(x + half), r3(curb), r3(z + half)], [r3(x - half), r3(curb), r3(z + half)]);
    }
  for (let i = 0; i < blocks; i++)
    for (let j = 0; j < blocks; j++) {
      for (let c = 0; c < 4; c++) edges.push([at(i, j, c), at(i, j, (c + 1) % 4), width]);
      // East across the street (SE to the next block's SW, NE to its NW), and north (NW to SW, NE to SE).
      if (i + 1 < blocks) edges.push([at(i, j, 1), at(i + 1, j, 0), width, CROSSING], [at(i, j, 2), at(i + 1, j, 3), width, CROSSING]);
      if (j + 1 < blocks) edges.push([at(i, j, 3), at(i, j + 1, 0), width, CROSSING], [at(i, j, 2), at(i, j + 1, 1), width, CROSSING]);
    }
  const length = edges.reduce((sum, [a, b]) => sum + Math.hypot(nodes[a][0] - nodes[b][0], nodes[a][2] - nodes[b][2]), 0);
  return { format: CROWD_LANES_FORMAT, nodes, edges, agentsPerMetre: +(agents / length).toFixed(6) };
}

/** The asset as JSON with a node or an edge per line (the file holds hundreds of each). */
export function lanesText(asset) {
  const rows = (list) => list.map((v) => `    ${JSON.stringify(v)}`).join(",\n");
  return `{\n  "format": ${JSON.stringify(asset.format)},\n  "agentsPerMetre": ${asset.agentsPerMetre},\n  "nodes": [\n${rows(asset.nodes)}\n  ],\n  "edges": [\n${rows(asset.edges)}\n  ]\n}\n`;
}
