// A flow is one recorded connection with the parts an audit asks about pulled
// out: which device, which site, which port, and the path it took.
import type { Connection, Known, Summed } from "./api";

export type Flow = Connection & {
  device: string;
  site: string; // domain, or the destination address when there is none
  ip: string; // empty when sing-box only saw a domain
  port: string;
  path: string[]; // group first, final outbound last
};

// What the pages that count connections need of one, or of several that took the
// same way at about the same time: "Started" and "Ended" are then of the last.
export type Bundle = Pick<
  Flow,
  "device" | "site" | "path" | "Rule" | "Outbound" | "Started" | "Ended" | "Up" | "Down"
> & { N?: number }; // one when left out

export const toBundles = (v: Summed): Bundle[] =>
  v.Rows.map(([device, site, path, rule, Started, Ended, N, Up, Down]) => ({
    device: v.Devices[device],
    site: v.Sites[site],
    path: v.Paths[path].slice(1),
    Outbound: v.Paths[path][0],
    Rule: v.Rules[rule],
    Started,
    Ended,
    N,
    Up,
    Down,
  }));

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
export const valueOf = (f: Bundle, by: Dimension) =>
  by === "group"
    ? (f.path[0] ?? "")
    : by === "rule"
      ? f.Rule
      : by === "route"
        ? f.Outbound
        : f[by];

export type Summary = {
  name: string;
  flows: Bundle[];
  count: number; // of connections
  active: number;
  up: number;
  down: number;
  last: number;
  seen: number; // last active, or Infinity while a connection is open
  groups: string[]; // policy groups, busiest first
  peers: number; // distinct devices, or distinct sites when grouping devices
};
// Pointing at a chart draws it again, so what the same list came to is kept.
const known = new WeakMap<Bundle[], Map<Dimension, Summary[]>>();
export function groupBy(flows: Bundle[], by: Dimension): Summary[] {
  const kept = known.get(flows) ?? new Map<Dimension, Summary[]>();
  known.set(flows, kept);
  if (!kept.has(by)) kept.set(by, summarize(flows, by));
  return [...kept.get(by)!]; // callers sort it
}
function summarize(flows: Bundle[], by: Dimension): Summary[] {
  const groups = new Map<string, Bundle[]>();
  for (const f of flows) {
    const key = valueOf(f, by);
    const group = groups.get(key);
    if (group) group.push(f);
    else groups.set(key, [f]);
  }
  return [...groups].map(([name, list]) => ({
    name,
    flows: list,
    count: amount(list),
    active: amount(list.filter((f) => !f.Ended)),
    up: total(list, "Up"),
    down: total(list, "Down"),
    last: list.reduce((last, f) => Math.max(last, f.Started), 0),
    seen: list.reduce((last, f) => Math.max(last, f.Ended || Infinity), 0),
    groups: ranked(list),
    peers: new Set(list.map((f) => (by === "device" ? f.site : f.device))).size,
  }));
}
// A device that is known, but has no connection among those on the page.
export const quiet = (d: Known): Summary => ({
  name: d.Address,
  flows: [],
  count: 0,
  active: 0,
  up: 0,
  down: 0,
  last: d.Last,
  seen: d.Last,
  groups: [],
  peers: 0,
});
function ranked(flows: Bundle[]) {
  const seen = new Map<string, number>();
  for (const f of flows) {
    const n = valueOf(f, "group");
    if (n) seen.set(n, (seen.get(n) ?? 0) + (f.N ?? 1));
  }
  return [...seen].sort((a, b) => b[1] - a[1]).map(([n]) => n);
}
export const amount = (flows: Bundle[]) =>
  flows.reduce((sum, f) => sum + (f.N ?? 1), 0);
export const total = (flows: Bundle[], key: "Up" | "Down") =>
  flows.reduce((sum, f) => sum + f[key], 0);
