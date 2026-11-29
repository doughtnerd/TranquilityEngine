// A group's frame on a graph canvas (ADR 0228, 0526): the box around its member nodes with a margin and room for its
// title bar above them. Shared by the Shader Graph and the Particle Graph, which draw groups the same way.

/** A member node's box in graph units. */
export interface GroupMember {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The margin around a group's members, and the height of its title bar. */
const GROUP_PAD = 16;
const GROUP_HEAD = 28;

/** The frame around `members`, or null for a group with none on the canvas. */
export function groupFrame(members: readonly GroupMember[]): { x: number; y: number; w: number; h: number } | null {
  if (members.length === 0) return null;
  const x0 = Math.min(...members.map((n) => n.x)) - GROUP_PAD, y0 = Math.min(...members.map((n) => n.y)) - GROUP_PAD - GROUP_HEAD;
  const x1 = Math.max(...members.map((n) => n.x + n.width)) + GROUP_PAD, y1 = Math.max(...members.map((n) => n.y + n.height)) + GROUP_PAD;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
