// Where a debug link connection comes from, read from the address its transport names for the far end (ADR 0376,
// 0403): the host without its port, and whether it is this machine ("Connections from the same machine need no code").
// One reading for every side: both listening sides (`host.ts`'s build listener, `client.ts`'s tool listener) decide
// the accept rule with it, and the tools' views (the editor's builds menu, Play's slot) label and admit builds by it.
// Pure.

/** A transport's remote address without its port ("192.168.1.20:51234" → "192.168.1.20", "[::1]:5" → "::1"). */
export function remoteHost(remote: string): string {
  const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(remote);
  if (bracket) return bracket[1]!;
  // A server names a peer `address:port` (an IPv6 address unbracketed): the port is the last part.
  const port = /^(.+):\d+$/.exec(remote);
  return port && !port[1]!.endsWith(":") ? port[1]! : remote;
}

/**
 * Whether a connection whose transport names its far end `remote` comes from this machine: a loopback address
 * (`127.x`, `::1`, `localhost`, an IPv4-mapped `::ffff:127.x`), an in-process loopback link (`loopback-…`), or one of
 * `ownAddresses` (the machine's interface addresses, where the caller knows them).
 */
export function sameMachineRemote(remote: string, ownAddresses: readonly string[] = []): boolean {
  if (remote.startsWith("loopback-")) return true;
  const host = remoteHost(remote).toLowerCase().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, "");
  if (host === "localhost" || host === "::1" || /^127\.\d+\.\d+\.\d+$/.test(host)) return true;
  return ownAddresses.some((a) => a.toLowerCase() === host);
}
