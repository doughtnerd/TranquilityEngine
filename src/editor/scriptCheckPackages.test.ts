// ADR 0125, 0611: the npm packages' declarations the Code panel's TypeScript service is given, fetched again after a
// failed read rather than never. Monaco, the package reader and the loaded scripts' imports are stood in for.
import { describe, expect, it, vi } from "vitest";
import type { EditorProject } from "./projects";

const setPackageTypes = vi.fn();
vi.mock("./code/codeState", () => ({ loadedMonaco: null, loadMonaco: async () => ({ setPackageTypes }) }));
vi.mock("./scriptLoader", () => ({ loadedPackageSpecifiers: () => ["left-pad"] }));
const packageTypes = vi.fn();
vi.mock("../projectCode/packages", async (actual) => ({ ...(await actual<object>()), packageTypes: (...args: unknown[]) => packageTypes(...args) }));

const { refreshPackageTypes } = await import("./scriptCheck");

/** The project folder's npm lock (node_modules/.package-lock.json), which an npm install rewrites. */
let lock = `{"packages":{}}`;
const project = { name: "p", root: "/p", fileSystem: { readText: async (path: string) => (path === "/p/node_modules/.package-lock.json" ? lock : "") } } as unknown as EditorProject;

describe("the npm packages' types for the TypeScript service", () => {
  it("are read again after a failed read, and not again once read", async () => {
    packageTypes.mockRejectedValueOnce(new Error("offline"));
    await expect(refreshPackageTypes(project)).rejects.toThrow("offline");
    expect(setPackageTypes).not.toHaveBeenCalled();

    const files = new Map([["/node_modules/left-pad/index.d.ts", "export {};"]]);
    packageTypes.mockResolvedValueOnce({ files, untyped: [] });
    await refreshPackageTypes(project);
    expect(setPackageTypes).toHaveBeenCalledWith(files, []);

    await refreshPackageTypes(project);
    expect(packageTypes).toHaveBeenCalledTimes(2);
  });

  it("are read again after an npm install, though the imports are the same (a package that was untyped is typed now)", async () => {
    packageTypes.mockResolvedValue({ files: new Map(), untyped: ["left-pad"] });
    lock = `{"packages":{"node_modules/other":{}}}`;
    await refreshPackageTypes(project);
    const before = packageTypes.mock.calls.length;
    await refreshPackageTypes(project);
    expect(packageTypes).toHaveBeenCalledTimes(before);

    lock = `{"packages":{"node_modules/left-pad":{"version":"1.3.0"}}}`;
    const files = new Map([["node_modules/left-pad/index.d.ts", "export default function leftPad(s: string, n: number): string;"]]);
    packageTypes.mockResolvedValueOnce({ files, untyped: [] });
    await refreshPackageTypes(project);
    expect(packageTypes).toHaveBeenCalledTimes(before + 1);
    expect(setPackageTypes).toHaveBeenLastCalledWith(files, []);
  });
});
