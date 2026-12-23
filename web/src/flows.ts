// A flow is one recorded connection with the parts an audit asks about pulled
// out: which device, which site, which port, and the path it took.
import type { Connection, Known } from "./api";

export type Flow = Connection & {
  device: string;
  site: string; // domain, or the destination address when there is none
  ip: string; // empty when sing-box only saw a domain
  port: string;
  path: string[]; // group first, final outbound last
};

export function splitAddress(address: string): [string, string] {
  const v6 = address.match(/^\[(.+)\](?::(\d+))?$/);
  if (v6) return [v6[1], v6[2] ?? ""];
  const parts = address.split(":");
  return parts.length === 2 ? [parts[0], parts[1]] : [address, ""];
}

const isIP = (host: string) => /^[\d.]+$/.test(host) || host.includes(":");

export function toFlow(c: Connection): Flow {
  const [host, port] = splitAddress(c.Destination);
  const domain = c.Domain.toLowerCase().replace(/\.$/, "");
  const chain = [...(c.Chain ?? [])].reverse();
  return {
    ...c,
    device: splitAddress(c.Source)[0],
    site: domain || host,
    ip: isIP(host) ? host : "",
    port,
    path: chain.length ? chain : c.Outbound ? [c.Outbound] : [],
  };
}

export type Dimension = "device" | "site" | "group" | "rule" | "route";
export const valueOf = (f: Flow, by: Dimension) =>
  by === "group"
    ? (f.path[0] ?? "")
    : by === "rule"
      ? f.Rule
      : by === "route"
        ? f.Outbound
        : f[by];

export type Summary = {
  name: string;
  flows: Flow[];
  active: number;
  up: number;
  down: number;
  last: number;
  seen: number; // last active, or Infinity while a connection is open
  groups: string[]; // policy groups, busiest first
  peers: number; // distinct devices, or distinct sites when grouping devices
};
export function groupBy(flows: Flow[], by: Dimension): Summary[] {
  const groups = new Map<string, Flow[]>();
  for (const f of flows) {
    const key = valueOf(f, by);
    const group = groups.get(key);
    if (group) group.push(f);
    else groups.set(key, [f]);
  }
  return [...groups].map(([name, list]) => ({
    name,
    flows: list,
    active: list.filter((f) => !f.Ended).length,
    up: total(list, "Up"),
    down: total(list, "Down"),
    last: Math.max(...list.map((f) => f.Started)),
    seen: Math.max(...list.map((f) => f.Ended || Infinity)),
    groups: ranked(list.map((f) => valueOf(f, "group"))),
    peers: new Set(list.map((f) => (by === "device" ? f.site : f.device))).size,
  }));
}
// A device that is known, but has no connection among those on the page.
export const quiet = (d: Known): Summary => ({
  name: d.Address,
  flows: [],
  active: 0,
  up: 0,
  down: 0,
  last: d.Last,
  seen: d.Last,
  groups: [],
  peers: 0,
});
function ranked(names: string[]) {
  const seen = new Map<string, number>();
  for (const n of names) if (n) seen.set(n, (seen.get(n) ?? 0) + 1);
  return [...seen].sort((a, b) => b[1] - a[1]).map(([n]) => n);
}
export const total = (flows: Flow[], key: "Up" | "Down") =>
  flows.reduce((sum, f) => sum + f[key], 0);
