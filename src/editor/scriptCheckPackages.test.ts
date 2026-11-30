// ADR 0125, 0611: the npm packages' declarations the Code panel's TypeScript service is given, fetched again after a
// failed read rather than never. Monaco, the package reader and the loaded scripts' imports are stood in for.
import { describe, expect, it, vi } from "vitest";
import type { EditorProject } from "./projects";

const setPackageTypes = vi.fn();
vi.mock("./code/codeState", () => ({ loadedMonaco: null, loadMonaco: async () => ({ setPackageTypes }) }));
vi.mock("./scriptLoader", () => ({ loadedPackageSpecifiers: () => ["left-pad"] }));
const packageTypes = vi.fn();
vi.mock("../projectCode/packages", () => ({ packageTypes: (...args: unknown[]) => packageTypes(...args) }));

const { refreshPackageTypes } = await import("./scriptCheck");

const project = { name: "p", root: "/p", fileSystem: { readText: async () => "" } } as unknown as EditorProject;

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
});
