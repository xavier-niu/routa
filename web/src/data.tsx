// One poll of what the connections add up to feeds every audit page, so the
// numbers on Overview, Devices and Sites always agree.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePoll, type Known, type NodeInfo, type Summed } from "./api";
import { toBundles, type Bundle } from "./flows";
import { isPast, parseRange, queryOf } from "./range";

type Audit = {
  node: NodeInfo;
  flows: Bundle[];
  offline: Known[]; // devices without a connection in flows, most recent first
  lastSeen: Map<string, number>; // each device, also after the chosen range
  active: Set<string>; // devices with a connection in the last 15 minutes
  ready: boolean;
  error: boolean;
  oldest?: number; // set when there were too many to send the older ones
  from: number;
  to: number;
  range: string; // what is shown
  wanted: string; // what was chosen, until it is there
  setRange: (range: string) => void;
  before?: string; // the range that was zoomed into
  goBack: () => void;
};
const Context = createContext<Audit | null>(null);
export const useAudit = () => useContext(Context)!;

// How often each device opened, used or closed a connection between two polls.
// Kept apart from the rest, so an update repaints only the dots.
const Updates = createContext(new Map<string, number>());
export const useUpdates = (device: string) => useContext(Updates).get(device) ?? 0;
function UpdateProvider({ flows, range, children }: { flows?: Bundle[]; range: string; children: ReactNode }) {
  const before = useRef<{ range: string; of: Map<string, string> }>(undefined);
  const [updates, set] = useState(new Map<string, number>());
  useEffect(() => {
    if (!flows) return;
    const of = new Map<string, string>();
    for (const f of flows) {
      const id = [f.device, f.site, f.Rule, f.Outbound, f.path, f.Started, f.Ended].join("\n");
      of.set(id, `${f.N} ${f.Up} ${f.Down}`);
    }
    const old = before.current;
    before.current = { range, of };
    // Another range has other rows, though nothing happened.
    if (old?.range !== range) return;
    const changed = new Set<string>();
    for (const [id, now] of of)
      if (old.of.get(id) !== now) changed.add(id.slice(0, id.indexOf("\n")));
    if (changed.size)
      set((was) => {
        const next = new Map(was);
        for (const d of changed) next.set(d, (next.get(d) ?? 0) + 1);
        return next;
      });
  }, [flows, range]);
  return <Updates.Provider value={updates}>{children}</Updates.Provider>;
}

export function AuditProvider({
  node,
  children,
}: {
  node: NodeInfo;
  children: ReactNode;
}) {
  // Not remembered between visits: a day is the range to start from.
  const [ranges, setRanges] = useState(["86400"]);
  const chosen = ranges[ranges.length - 1];
  const setRange = useCallback(
    // From one to a part of it and further in, each can be left again.
    (range: string) => setRanges((old) => (parseRange(range).to ? [...old, range] : [range])),
    [],
  );
  const goBack = useCallback(
    () => setRanges((old) => (old.length > 1 ? old.slice(0, -1) : old)),
    [],
  );
  // Another instance may keep less than the range last chosen.
  const { seconds: length, to: fixed } = parseRange(chosen);
  const wanted = !fixed && length > node.RetentionDays * 86400 ? "86400" : chosen;
  // A week is a lot to add up, and changes little from one moment to the next.
  const { data: fresh, error } = usePoll<Summed>(
    `${node.ID}/summary?${queryOf(wanted)}`,
    node.Connections !== "record"
      ? 3000
      : isPast(wanted)
        ? 3600_000
        : length <= 86400
          ? 10_000
          : length <= 604800
            ? 30_000
            : 300_000,
    node.Connections === "off",
    60_000,
  );
  // The last range stays until the next one is there.
  const last = useRef<{ node: string; range: string; data: Summed }>(undefined);
  if (fresh) last.current = { node: node.ID, range: wanted, data: fresh };
  const shown = last.current?.node === node.ID ? last.current : undefined;
  const data = shown?.data;
  const range = shown?.range ?? wanted;
  const { data: known } = usePoll<Known[]>(
    node.ID + "/devices",
    60_000,
    node.Connections !== "record",
  );
  const seen = useMemo(() => {
    const now = Date.now();
    const span = parseRange(range);
    const to = Math.min(span.to ?? now, now);
    const from = span.from ?? now - span.seconds * 1000;
    const flows = data ? toBundles(data) : [];
    return {
      from,
      to,
      flows,
      active: new Set(
        flows
          .filter((f) => !f.Ended || f.Ended >= now - 15 * 60_000)
          .map((f) => f.device),
      ),
      oldest: data?.Oldest,
    };
  }, [data, range]);
  // Not before the connections are there: until then every device seems offline.
  const offline = useMemo(() => {
    if (!data || !known) return [];
    const here = new Set(seen.flows.map((f) => f.device));
    return known.filter((d) => !here.has(d.Address));
  }, [data, known, seen]);
  // Also those that are active now while the page shows an earlier time.
  const active = useMemo(() => {
    const since = Date.now() - 15 * 60_000;
    return new Set([...seen.active, ...(known ?? []).filter((d) => d.Last >= since).map((d) => d.Address)]);
  }, [seen, known]);
  const lastSeen = useMemo(() => new Map((known ?? []).map((d) => [d.Address, d.Last])), [known]);
  const value = {
    offline,
    lastSeen,
    node,
    range,
    wanted,
    setRange,
    before: ranges[ranges.length - 2],
    goBack,
    ...seen,
    active,
    ready: !!data,
    error: !!error,
  };
  return (
    <Context.Provider value={value}>
      <UpdateProvider flows={data && seen.flows} range={range}>{children}</UpdateProvider>
    </Context.Provider>
  );
}
