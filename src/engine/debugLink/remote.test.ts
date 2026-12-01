// Where a debug link connection comes from (`remote.ts`): the host without its port, and whether it is this machine.
import { describe, expect, it } from "vitest";
import { remoteHost, sameMachineRemote } from "./remote";

describe("a connection's remote", () => {
  it("drops the port the server adds", () => {
    expect(remoteHost("192.168.1.20:51234")).toBe("192.168.1.20");
    expect(remoteHost("::1:51234")).toBe("::1");
    expect(remoteHost("::ffff:127.0.0.1:5000")).toBe("::ffff:127.0.0.1");
    expect(remoteHost("[fe80::1]:5")).toBe("fe80::1");
    expect(remoteHost("::1")).toBe("::1");
  });

  it("is this machine for loopback addresses and in-process loopback links", () => {
    for (const local of ["127.0.0.1:4000", "::1:4000", "::ffff:127.0.0.1:4000", "localhost:1", "LOCALHOST:1", "[::1]:9", "loopback-3#1"]) expect(sameMachineRemote(local), local).toBe(true);
    for (const other of ["192.168.1.20:4000", "10.0.0.2:1", "fe80::1:4000", "::ffff:192.168.1.20:4000"]) expect(sameMachineRemote(other), other).toBe(false);
  });

  it("is this machine for one of the machine's own addresses, IPv4-mapped or not", () => {
    const own = ["192.168.1.20", "FE80::1"];
    for (const local of ["192.168.1.20:4000", "::ffff:192.168.1.20:4000", "[fe80::1]:5"]) expect(sameMachineRemote(local, own), local).toBe(true);
    expect(sameMachineRemote("192.168.1.21:4000", own)).toBe(false);
  });
});
