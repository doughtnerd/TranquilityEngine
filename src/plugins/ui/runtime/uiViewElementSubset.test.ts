import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Assets, Engine, GameObject, Input } from "../../../engine/index";
import { UISlider, UIText, UIToggle } from "../../../engine/ui/components";
import { UIView } from "./UIView";
import * as SubsetModule from "./testComponents/ElementSubset.svelte";

// ADR 0423's Element subset on renderer nodes, as Svelte's conformance fixtures use it (the conformance triage):
// `click()` runs HTML's activation (a checkbox toggles before the click's listeners, back if one prevents it, then
// `input` and `change`; a submit button submits its form), namespaces, reflected attributes, `stepUp`/`stepDown`,
// `getElementsByTagName`/`getElementsByClassName`, and an <input> keeping its value when its type changes.

const DT = 1 / 60;
let engine: Engine;

beforeEach(async () => {
  Input.reset();
  engine = await Engine.create({ headless: true, assets: Assets.fromObject({ "ui/subset.svelte": SubsetModule }) });
});

afterEach(() => {
  engine.dispose();
  Input.reset();
});

/** The DOM-like members the tests use on renderer nodes. */
interface Node {
  querySelector(s: string): Node;
  getElementsByTagName(t: string): Node[];
  getElementsByClassName(c: string): Node[];
  getAttribute(n: string): string | null;
  setAttribute(n: string, v: string): void;
  click(): void;
  stepUp(n?: number): void;
  stepDown(n?: number): void;
  readonly namespaceURI: string;
  readonly id: string;
  checked: boolean;
  value: string;
  hidden: boolean;
  translate: boolean;
  draggable: boolean;
  tabIndex: number;
  readonly type: string;
}

async function view(props: Record<string, unknown> = {}): Promise<{ v: UIView; root: Node; log: string[] }> {
  const log: string[] = [];
  let root!: Node;
  const v = GameObject.create("UI").addBehavior(UIView, { component: "asset:ui/subset.svelte", props: { log: (s: string) => log.push(s), onnode: (n: Node) => (root = n), ...props } });
  await v.ready;
  engine.step(DT);
  return { v, root, log };
}

describe("UIView: the Element subset as Svelte's fixtures use it", () => {
  it("click() on a checkbox toggles it before its click listeners, then sends input and change (the binding following change)", async () => {
    const { v, root, log } = await view();
    root.querySelector("#agree").click();
    expect(log).toEqual(["click true", "input false", "change true"]); // bind:checked follows `change`, as in the DOM
    expect(v.query("#agree")!.as(UIToggle).checked).toBe(true);
    engine.step(DT);
    expect(v.query("#state")!.as(UIText).text).toBe("true");
  });

  it("click() on a checkbox whose click listener prevents it puts it back, and sends nothing more", async () => {
    const { v, root, log } = await view({ prevent: true });
    root.querySelector("#agree").click();
    expect(log).toEqual(["click true"]);
    expect(root.querySelector("#agree").checked).toBe(false);
    expect(v.query("#agree")!.as(UIToggle).checked).toBe(false);
  });

  it("click() on a submit button submits its form; a type=button button doesn't", async () => {
    const { root, log } = await view();
    root.querySelector("#plain").click();
    expect(log).toEqual([]);
    root.querySelector("#send").click();
    expect(log).toEqual(["submit"]);
  });

  it("answers querySelector, matches and closest with the cascade's selectors: structural, :not(), siblings, any tag", async () => {
    const { root } = await view();
    type Queried = Node & { matches(s: string): boolean; closest(s: string): Queried | null; querySelectorAll(s: string): Queried[] };
    const q = root as Queried;
    expect(q.querySelector("form > button:last-child").id).toBe("plain");
    expect(q.querySelector("button:first-of-type").id).toBe("send");
    expect(q.querySelector("input:not([type=checkbox])").id).toBe("amount");
    expect(q.querySelector("#send + button").id).toBe("plain");
    expect(q.querySelector("p ~ button").id).toBe("kind");
    expect(q.querySelector("mrow").id).toBe("row"); // a tag no UI element has
    expect(q.querySelectorAll("form :nth-child(2n+1)").map((n) => n.id)).toEqual(["agree", "plain"]);
    const agree = q.querySelector("#agree") as Queried;
    expect(agree.matches("form :first-child")).toBe(true);
    expect(agree.matches("form > :last-child")).toBe(false);
    expect((q.querySelector("circle") as Queried).closest("svg")!.id).toBe("icon");
  });

  it("gives elements their namespace: SVG inside <svg>, HTML again inside <foreignObject>, MathML inside <math>", async () => {
    const { root } = await view();
    expect(root.namespaceURI).toBe("http://www.w3.org/1999/xhtml");
    expect(root.querySelector("#icon").namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(root.querySelector("circle").namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(root.querySelector("foreignObject").namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(root.querySelector("foreignObject span").namespaceURI).toBe("http://www.w3.org/1999/xhtml");
    expect(root.querySelector("#row").namespaceURI).toBe("http://www.w3.org/1998/Math/MathML");
  });

  it("reflects hidden, translate (written as yes/no from a boolean), draggable, tabIndex and type", async () => {
    const { root } = await view();
    const flags = root.querySelector("#flags");
    expect([flags.hidden, flags.translate, flags.draggable, flags.tabIndex]).toEqual([true, false, true, 3]);
    expect(flags.getAttribute("translate")).toBe("no");
    flags.hidden = false;
    flags.translate = true;
    expect([flags.getAttribute("hidden"), flags.getAttribute("translate")]).toEqual([null, "yes"]);
    expect([root.querySelector("#plainspan").tabIndex, root.querySelector("#send").tabIndex]).toEqual([-1, 0]);
    expect([root.querySelector("#send").type, root.querySelector("#plain").type, root.querySelector("#agree").type]).toEqual(["submit", "button", "checkbox"]);
  });

  it("steps a range or number field by its step within min and max, and refuses to step a text field", async () => {
    const { v, root } = await view();
    const amount = root.querySelector("#amount");
    expect(() => amount.stepUp()).toThrow(/InvalidStateError/);
    root.querySelector("#kind").click(); // text -> range: the value is kept
    engine.step(DT);
    expect(v.query("#amount")!.as(UISlider).value).toBe(7);
    amount.stepUp(); // 7 is off the step: up to the next step from min
    expect(amount.value).toBe("8");
    amount.stepUp(5);
    expect(amount.value).toBe("10");
    amount.stepDown(2);
    expect(amount.value).toBe("6");
    // A step written in exponent form keeps its precision (ADR 0476): "1e-7" has seven decimals, not none.
    amount.setAttribute("step", "0.0000001");
    engine.step(DT);
    amount.value = "0.0000003";
    amount.stepUp();
    expect(Number(amount.value)).toBe(4e-7);
  });

  it("writes a boolean as HTML's boolean attribute only where the element has one, else as the word", async () => {
    const { root } = await view();
    const span = root.querySelector("#plainspan");
    expect([span.getAttribute("data-open"), span.getAttribute("aria-hidden")]).toEqual(["true", "false"]);
    expect(root.querySelector("#ro").getAttribute("readonly")).toBe("false");
    expect(root.querySelector("#flags").getAttribute("hidden")).toBe("");
  });

  it("gives a DOM Event a script dispatches its target and currentTarget", async () => {
    const { root } = await view();
    const flags = root.querySelector("#flags") as Node & { addEventListener(t: string, f: (e: Event) => void): void; dispatchEvent(e: Event): boolean };
    const seen: unknown[] = [];
    flags.addEventListener("ping", (e) => seen.push((e.target as unknown) === flags, (e.currentTarget as unknown) === flags));
    flags.dispatchEvent(new Event("ping"));
    expect(seen).toEqual([true, true]);
  });

  it("iterates a select over its options, lists its chosen ones, and keeps srcObject as a property", async () => {
    const { root } = await view();
    const pick = root.querySelector("#pick") as Node & Iterable<Node> & { selectedOptions: Node[] };
    const [a, b] = pick;
    expect([a.value, b.value, pick.selectedOptions.map((o) => o.value)]).toEqual(["a", "b", ["b"]]);
    const stream = {};
    const flags = root.querySelector("#flags") as Node & { setAttribute(n: string, v: unknown): void; srcObject: unknown };
    flags.setAttribute("srcObject", stream);
    expect([flags.srcObject === stream, flags.getAttribute("srcObject")]).toEqual([true, null]);
  });

  it("finds elements by tag and by class", async () => {
    const { root } = await view();
    expect(root.getElementsByTagName("button").map((b) => b.id)).toEqual(["send", "plain", "kind"]);
    expect(root.getElementsByClassName("shape").length).toBe(2);
  });
});
