// The Sequence view's drawing parts through their own interfaces (UI pass W-7, L1): a clip's curve keys under its
// trim and length edges leave the press to the edge, and a parameter-driven lane draws its curve over the parameter's
// range (its min and max named at the ends), and a lane's header reads its value now as the runtime plays it.
import type { VNode } from "preact";
import { describe, expect, it } from "vitest";
import type { ParameterDef } from "../../../../engine/audio/parameters";
import type { Automation } from "../../../../engine/audio/playlist/types";
import { parameterLaneRange } from "./automationEdits";
import { AutomationLaneRow, type AutomationLaneRowProps } from "./AutomationLaneRow";
import { CurveOverlay, type CurveOverlayProps } from "./CurveOverlay";
import { fixtureSequence } from "./sequenceFixture";

const SPEC = { min: -60, max: 6, scale: "linear" as const, bool: false };

/** The key circles the overlay draws, as their class names. */
function keyClasses(props: CurveOverlayProps): string[] {
  const svg = CurveOverlay(props) as VNode<{ children: unknown[] }>;
  const keys = (svg.props.children[1] ?? []) as VNode<{ class: string }>[];
  return keys.map((k) => k.props.class);
}

describe("curve overlay on a clip", () => {
  const base: CurveOverlayProps = { curve: [[0, -12], [1.5, 0], [3, -24]], spec: SPEC, width: 300, height: 60, toX: (x) => x * 100, fromX: (px) => px / 100, interactive: true };

  it("leaves keys at the clip's edges to the trim and length handles", () => {
    expect(keyClasses({ ...base, edgeGuard: 6 })).toEqual(["sq-key at-edge", "sq-key", "sq-key at-edge"]);
  });

  it("lets every key take the press where no edge handles sit (a track's lane)", () => {
    expect(keyClasses(base)).toEqual(["sq-key", "sq-key", "sq-key"]);
  });
});

describe("parameter-driven lanes", () => {
  const parameters: ParameterDef[] = [{ name: "rpm", min: 0, max: 8000, default: 0, seekSpeed: 0 }, { name: "gear", labels: ["1", "2", "3"], default: "1" }];

  it("draws over the parameter's range, a labelled one over its labels", () => {
    expect(parameterLaneRange({ parameter: "rpm" }, [[1000, 0], [6000, 1]], parameters)).toEqual({ name: "rpm", min: 0, max: 8000 });
    expect(parameterLaneRange({ parameter: "gear" }, [[0, 0]], parameters)).toEqual({ name: "gear", min: 0, max: 2 });
  });

  it("falls back to the keys for a parameter that isn't defined, and is none for a time lane", () => {
    expect(parameterLaneRange({ parameter: "speed" }, [[0, 0], [200, 1]], parameters)).toEqual({ name: "speed", min: 0, max: 200 });
    expect(parameterLaneRange("clipTime", [[0, 0]], parameters)).toBeNull();
  });
});

describe("an automation lane's header", () => {
  const parameters: ParameterDef[] = [{ name: "gear", labels: ["low", "mid", "high"], default: "mid" }, { name: "speed", min: 0, max: 100, default: 50, seekSpeed: 0 }];
  const lane = (patch: Partial<Automation> = {}): Automation => ({ id: "v", target: "volume", input: { parameter: "gear" }, curve: [[0, -12], [1, -6], [2, 0]], bypass: false, ...patch });
  const nothing = () => {};

  /** The value the header shows, found in the drawn tree. */
  function valueShown(a: Automation, values: Record<string, number> = {}): string {
    const props: AutomationLaneRowProps = {
      track: { ...fixtureSequence().tracks[0]!, automation: [a] }, automation: a, height: 40, width: 200, toX: (t) => t * 10, fromX: (px) => px / 10,
      inputs: { playhead: 0, values, parameters }, length: 6, writable: true, selected: [],
      onEditCurve: nothing, onDelete: nothing, onDrivenBy: nothing, onAddPoint: nothing, onPointPress: nothing, onPointDoubleClick: nothing, onPointMenu: nothing,
    };
    const find = (n: unknown): string | null => {
      if (!n || typeof n !== "object") return null;
      const v = n as VNode<{ class?: string; children?: unknown }>;
      if (v.props?.class === "sq-auto-value") return String(v.props.children);
      const kids = v.props?.children;
      for (const k of Array.isArray(kids) ? kids : [kids]) {
        const hit = find(k);
        if (hit !== null) return hit;
      }
      return null;
    };
    return find(AutomationLaneRow(props))!;
  }

  it("reads a labelled parameter's lane at its default label without a test value, at the test value with one", () => {
    expect(valueShown(lane())).toBe("-6.0 dB");
    expect(valueShown(lane(), { gear: 2 })).toBe("0.0 dB");
  });

  it("applies a second parameter the lane follows, at that one's test value (ADR 0362 §5)", () => {
    const by = { input: "speed", mode: "scale" as const, curve: [[0, 0], [100, 1]] as [number, number][] };
    expect(valueShown(lane(), { gear: 0 })).toBe("-12.0 dB");
    expect(valueShown(lane({ by }), { gear: 0, speed: 50 })).toBe("-6.0 dB");
  });
});
