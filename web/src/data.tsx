// One poll of the connection list feeds every audit page, so the numbers on
// Overview, Devices and Sites always agree.
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePoll, type Connection, type Known, type NodeInfo } from "./api";
import { splitAddress, toFlow, type Flow } from "./flows";

export const rowLimit = 5000;
export const ranges = [
  { value: "3600", label: "1h", text: "last hour" },
  { value: "86400", label: "24h", text: "last 24 hours" },
  { value: "604800", label: "7d", text: "last 7 days" },
];

type Audit = {
  node: NodeInfo;
  flows: Flow[];
  offline: Known[]; // devices without a connection in flows, most recent first
  active: Set<string>; // devices with a connection in the last 15 minutes
  ready: boolean;
  error: boolean;
  oldest?: number; // set when older closed connections did not fit
  from: number;
  to: number;
  range: string;
  setRange: (range: string) => void;
};
const Context = createContext<Audit | null>(null);
export const useAudit = () => useContext(Context)!;

// How often each device opened, used or closed a connection between two polls.
// Kept apart from the rest, so an update repaints only the dots.
const Updates = createContext(new Map<string, number>());
export const useUpdates = (device: string) => useContext(Updates).get(device) ?? 0;
function UpdateProvider({ data, children }: { data?: Connection[]; children: ReactNode }) {
  const before = useRef<Map<string, string>>(undefined);
  const [updates, set] = useState(new Map<string, number>());
  useEffect(() => {
    const old = before.current;
    before.current = data && new Map(data.map((c) => [c.ID, `${c.Up} ${c.Down} ${c.Ended}`]));
    if (!old || !data) return;
    const changed = new Set<string>();
    for (const c of data)
      if (old.get(c.ID) !== before.current!.get(c.ID)) changed.add(splitAddress(c.Source)[0]);
    if (changed.size)
      set((was) => {
        const next = new Map(was);
        for (const d of changed) next.set(d, (next.get(d) ?? 0) + 1);
        return next;
      });
  }, [data]);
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
  const [wanted, setRange] = useState("86400");
  // Another instance may keep less than the range last chosen.
  const range = Number(wanted) > node.RetentionDays * 86400 ? "86400" : wanted;
  const { data, error } = usePoll<Connection[]>(
    `${node.ID}/connections?state=all&limit=${rowLimit}`,
    node.Connections === "record" ? 10_000 : 3000,
    node.Connections === "off",
  );
  const { data: known } = usePoll<Known[]>(
    node.ID + "/devices",
    60_000,
    node.Connections !== "record",
  );
  const seen = useMemo(() => {
    const to = Date.now();
    const from = to - Number(range) * 1000;
    const all = (data ?? []).map(toFlow);
    const flows = all.filter((f) => !f.Ended || f.Ended >= from);
    // Open connections come first, whatever their age, then the closed ones.
    const end = all[all.length - 1];
    const last = end?.Ended ? end.Started : to;
    return {
      from,
      to,
      flows,
      active: new Set(
        flows
          .filter((f) => !f.Ended || f.Ended >= to - 15 * 60_000)
          .map((f) => f.device),
      ),
      oldest: all.length >= rowLimit && last > from ? last : undefined,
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
    setRange,
    ...seen,
    ready: !!data,
    error: !!error,
  };
  return (
    <Context.Provider value={value}>
      <UpdateProvider data={data}>{children}</UpdateProvider>
    </Context.Provider>
  );
}
