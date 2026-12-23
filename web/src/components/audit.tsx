import type { HTMLAttributes, ReactNode } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { ranges, useAudit } from "../data";
import { amount, type Bundle, type Summary } from "../flows";
import { clock, count, duration } from "../format";
import { useNames, useStored } from "../hooks";
import { link } from "../route";
import { Empty, Segmented } from "./controls";

type Span = { from: number; to: number };
// How many connections opened in each slice of a time span.
function sliced(flows: Bundle[], { from, to }: Span, slices: number) {
  const all = new Array<number>(slices).fill(0);
  for (const f of flows) {
    const at = Math.max(0, (f.Started - from) / (to - from || 1));
    all[Math.min(slices - 1, Math.floor(at * slices))] += f.N ?? 1;
  }
  return all;
}
const laneSlices = 80;
// The most that any of these rows has in one slice of the chosen range.
export const lanePeak = (rows: Summary[], span: Span) =>
  rows.reduce((most, r) => Math.max(most, ...sliced(r.flows, span, laneSlices)), 0);

// A table row at a distance. Rows share the time axis. Heights are relative
// within a row, unless "most" gives them one scale.
export function Lane({
  flows,
  span,
  slices = laneSlices,
  most,
}: {
  flows: Bundle[];
  span?: Span; // the chosen range when left out
  slices?: number;
  most?: number;
}) {
  const audit = useAudit();
  const { from, to } = span ?? audit;
  const all = sliced(flows, { from, to }, slices);
  const peak = Math.max(...all);
  // On one scale, twice the height is twice as many. On a row's own, square
  // roots keep a single connection visible beside a burst.
  const height = (n: number) =>
    Math.max(2.5, 22 * (most ? n / Math.max(most, peak) : Math.sqrt(n / peak)));
  const bars = all.map((n, i) =>
    n ? `M${i * 10} 24V${24 - height(n)}h7V24Z` : "",
  );
  return (
    <svg
      className="lane-plot"
      viewBox={`0 0 ${slices * 10} 24`}
      preserveAspectRatio="none"
      role="img"
      aria-label={`${count(amount(flows), "connection")}, at most ${peak} in ${duration((to - from) / slices)}`}
    >
      <path d={bars.join("")} />
    </svg>
  );
}

export function RangeAxis() {
  const { range } = useAudit();
  const label = ranges.find((r) => r.value === range)?.label;
  return (
    <span className="strip-axis">
      <span>{label} ago</span>
      <span>Now</span>
    </span>
  );
}

export function RangePicker() {
  const { wanted, setRange, node } = useAudit();
  return (
    <Segmented
      label="Time range"
      value={wanted}
      options={ranges.filter((r) => Number(r.value) <= node.RetentionDays * 86400)}
      onChange={setRange}
    />
  );
}

// Says what the page is based on whenever that is less than it looks like.
export function Coverage() {
  const { node, oldest, error, ready } = useAudit();
  if (error && ready)
    return <p className="notice">Couldn’t refresh connections. Retrying…</p>;
  if (node.Connections === "live")
    return (
      <p className="notice">
        This instance only keeps connections while they are open, so patterns
        over time can’t be checked. An administrator can set Connections to
        Record in <a href={link("Settings")}>Settings</a>.
      </p>
    );
  if (oldest)
    return (
      <p className="notice">
        There are too many connections to add up all of this range. These
        numbers go back to {clock(oldest)}; older ones are in{" "}
        <a href={link("Connections")}>Connections</a> when you pick a date.
      </p>
    );
  return null;
}

export function NoConnections() {
  const { node, ready, error } = useAudit();
  return (
    <Empty>
      {node.Connections === "off" ? (
        <>
          Connection collection is off for this instance. An administrator can
          turn it on in <a href={link("Settings")}>Settings</a>.
        </>
      ) : error && !ready ? (
        "Couldn’t load connections. Retrying…"
      ) : !ready ? (
        "Loading connections…"
      ) : (
        "No connections in this time range"
      )}
    </Empty>
  );
}

// Devices are known by address until someone names them.
export function DeviceName({ ip, both }: { ip: string; both?: boolean }) {
  const names = useNames();
  const name = names[ip];
  if (!name) return <span className="addr">{ip || "Unknown"}</span>;
  return (
    <span title={ip}>
      {name}
      {both && <span className="addr sub"> {ip}</span>}
    </span>
  );
}

// The path as sing-box chose it: group, then the outbound it resolved to.
export function RoutePath({ path }: { path: string[] }) {
  if (!path.length) return <span className="sub">Unknown</span>;
  return (
    <span className="route-path">
      {path.slice(0, -1).map((p) => (
        <span key={p} className="sub">
          {p} →{" "}
        </span>
      ))}
      {path[path.length - 1]}
    </span>
  );
}

export type Sort<K extends string> = { by: K; down: boolean };
// Each list keeps the order last chosen for it, in this browser.
export function useSort<K extends string>(
  columns: Record<K, unknown>,
  by: NoInfer<K>,
  list: string,
) {
  const [kept, keep] = useStored("routa.sort." + list, "");
  const [id, way] = kept.split(" ");
  const sort: Sort<K> = Object.keys(columns).includes(id)
    ? { by: id as K, down: way !== "up" }
    : { by, down: true };
  const toggle = (next: K, down = true) => {
    if (sort.by === next) down = !sort.down;
    keep(next + (down ? " down" : " up"));
  };
  return [sort, toggle] as const;
}
export function SortHead<K extends string>({
  id,
  sort,
  toggle,
  text,
  className,
  column,
  edge,
  grip,
  children,
}: {
  id: K;
  sort: Sort<K>;
  toggle: (id: K, down?: boolean) => void;
  text?: boolean; // names start from A, numbers from the largest
  className?: string;
  column?: string; // with "edge", from useColumns
  edge?: ReactNode;
  grip?: HTMLAttributes<HTMLElement>;
  children: ReactNode;
}) {
  const on = sort.by === id;
  const Icon = sort.down ? ArrowDown : ArrowUp;
  return (
    <th
      className={className}
      data-column={column}
      {...grip}
      aria-sort={on ? (sort.down ? "descending" : "ascending") : undefined}
    >
      <button onClick={() => toggle(id, !text)}>
        {children}
        {on && <Icon size={12} aria-hidden />}
      </button>
      {edge}
    </th>
  );
}

export const lasted = (f: Pick<Bundle, "Started" | "Ended">, now = Date.now()) =>
  duration((f.Ended || now) - f.Started);
