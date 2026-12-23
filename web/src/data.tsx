// One poll of what the connections add up to feeds every audit page, so the
// numbers on Overview, Devices and Sites always agree.
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePoll, type Known, type NodeInfo, type Summed } from "./api";
import { toBundles, type Bundle } from "./flows";

export const ranges = [
  { value: "3600", label: "1h", text: "last hour" },
  { value: "86400", label: "24h", text: "last 24 hours" },
  { value: "604800", label: "7d", text: "last 7 days" },
];

type Audit = {
  node: NodeInfo;
  flows: Bundle[];
  offline: Known[]; // devices without a connection in flows, most recent first
  active: Set<string>; // devices with a connection in the last 15 minutes
  ready: boolean;
  error: boolean;
  oldest?: number; // set when there were too many to send the older ones
  from: number;
  to: number;
  range: string; // what is shown
  wanted: string; // what was chosen, until it is there
  setRange: (range: string) => void;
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
  const [chosen, setRange] = useState("86400");
  // Another instance may keep less than the range last chosen.
  const wanted = Number(chosen) > node.RetentionDays * 86400 ? "86400" : chosen;
  // A week is a lot to add up, and changes little from one moment to the next.
  const { data: fresh, error } = usePoll<Summed>(
    `${node.ID}/summary?seconds=${wanted}`,
    node.Connections !== "record" ? 3000 : wanted === "604800" ? 30_000 : 10_000,
    node.Connections === "off",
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
    const to = Date.now();
    const from = to - Number(range) * 1000;
    const flows = data ? toBundles(data) : [];
    return {
      from,
      to,
      flows,
      active: new Set(
        flows
          .filter((f) => !f.Ended || f.Ended >= to - 15 * 60_000)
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
  const value = {
    offline,
    node,
    range,
    wanted,
    setRange,
    ...seen,
    ready: !!data,
    error: !!error,
  };
  return (
    <Context.Provider value={value}>
      <UpdateProvider flows={data && seen.flows} range={range}>{children}</UpdateProvider>
    </Context.Provider>
  );
}
