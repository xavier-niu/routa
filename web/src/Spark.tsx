import { ZoomIn } from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { usePoll, type Amounts, type NodeInfo, type Openings } from "./api";
import { useWidth } from "./components/chart";
import { Button } from "./components/ui/button";
import { useAudit } from "./data";
import { bytes, duration, speed } from "./format";
import { useMedia } from "./hooks";
import { between, isPast, parseRange, queryOf, spanName, stamp } from "./range";

const day = 86400;
const every = (range: string) => {
  const { seconds } = parseRange(range);
  if (range === "60") return 1000;
  if (isPast(range)) return 3600_000;
  return seconds < day ? 5000 : seconds <= 7 * day ? 30_000 : 300_000;
};

// Seconds in a bar: as many bars as there is room for, and whole days once
// there are enough of them.
const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, day];
const stepOf = (seconds: number, big: boolean, least: number) =>
  seconds > (big ? 8 : 4) * day
    ? day
    : (steps.find((s) => s >= least && seconds / s <= (big ? 96 : 31)) ?? day);

// Where one bar ends and the next begins, by the clock of this browser: a day
// can have 23 or 25 hours.
function cutsOf(from: number, to: number, step: number) {
  const t = new Date(from);
  if (step < 3600) {
    const hour = t.setMinutes(0, 0, 0);
    t.setTime(hour + Math.floor((from - hour) / step / 1000) * step * 1000);
  } else t.setHours(Math.floor(t.getHours() / (step / 3600)) * (step / 3600), 0, 0, 0);
  const cuts: number[] = [];
  for (;;) {
    if (step < 3600) t.setTime(t.getTime() + step * 1000);
    else t.setHours(t.getHours() + step / 3600);
    if (t.getTime() >= to) return cuts;
    if (t.getTime() > from) cuts.push(t.getTime() / 1000);
  }
}

// The axis tops out on a round number of the unit people read, and so is half.
type Scale = { max: number; tick: (part: number) => string };
function ceiling(peak: number, least: number) {
  if (peak <= least) return least;
  const unit = 10 ** Math.floor(Math.log10(peak));
  return ([1, 1.4, 2, 3, 4, 6, 8].find((s) => s * unit >= peak) ?? 10) * unit;
}
const units = ["B", "KB", "MB", "GB", "TB", "PB"];
function ofBytes(peak: number): Scale {
  // 1,000 KB is on the way to 1 MB, not to 1,400 KB.
  const k = Math.max(1, Math.min(units.length - 1, Math.floor(Math.log2(peak * 1.024) / 10)));
  const top = ceiling(peak / 1024 ** k, 1);
  return { max: top * 1024 ** k, tick: (part) => `${+(top * part).toFixed(2)} ${units[k]}` };
}
function ofCount(peak: number): Scale {
  const max = ceiling(peak, 4);
  return { max, tick: (part) => (max * part).toLocaleString() };
}

// Names of the times that fit below the bars.
function labelsOf(edges: number[], step: number, width: number) {
  const starts = edges.slice(0, -1).map((t) => new Date(t * 1000));
  const room = Math.max(3, Math.floor(width / 72));
  const date = (d: Date) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  if (step === day) {
    const each = Math.ceil(starts.length / room);
    return starts.map((d, i) => ((starts.length - 1 - i) % each ? "" : date(d)));
  }
  const all = starts.length * step;
  const minutes = [1, 2, 5, 10, 15, 20, 30, 60, 120, 180, 240, 360, 720, 1440];
  const apart = minutes.find((m) => (m * 60) % step === 0 && all / 60 / m <= room) ?? 1440;
  return starts.map((d) => {
    if (d.getSeconds() || (d.getHours() * 60 + d.getMinutes()) % apart) return "";
    // Over more than a day, midnight says which day begins.
    return all > 25 * 3600 && !d.getHours() && !d.getMinutes()
      ? date(d)
      : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
  });
}

// The time of one bar: "15:00 – 16:00", "Dec 23, 18:00 – 24:00" or "Dec 23".
function barName(from: number, to: number) {
  const [a, b] = [new Date(from * 1000), new Date(to * 1000)];
  const midnight = (d: Date) => !d.getHours() && !d.getMinutes() && !d.getSeconds();
  if (!midnight(b) || to - from > 25 * 3600) return spanName(+a, +b);
  if (midnight(a)) return a.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  return stamp(+a, a.getSeconds() > 0) + " – 24:00";
}

// The amount leads and its unit follows.
function Total({ text }: { text: string }) {
  const [amount, unit] = text.split(/\s/);
  return <strong>{amount}{unit && <small> {unit}</small>}</strong>;
}

type Line = {
  by: string;
  name: string;
  total: string;
  now?: string;
};
// How much of each there was between two of the edges.
type Series = { Edges: number[]; Bars: (Record<string, number> & { none?: number })[] };

type Chosen = { node: NodeInfo; range: string; device?: string; big?: boolean };

// Follows a poll. The last bars stay, dimmed, until those of another range or
// device are there. "least" is the shortest time that is recorded, in seconds.
function useBars<T>(what: string, { node, range: wanted, device = "", big = false }: Chosen, least = 1) {
  const phone = useMedia("(max-width: 639px)");
  const { seconds, from, to } = parseRange(wanted);
  const step = wanted === "60" ? (big && !phone ? 1 : 2) : stepOf(seconds, big && !phone, least);
  const now = Date.now();
  const parts = wanted === "60"
    ? "step=" + step
    : "cuts=" + cutsOf(from ?? now - seconds * 1000, Math.min(to ?? now, now), step);
  const { data: fresh, error } = usePoll<T>(
    `${node.ID}/${what}?${queryOf(wanted)}&${parts}${device && "&device=" + encodeURIComponent(device)}`,
    every(wanted),
    false,
    60_000,
  );
  const kept = useRef<{ range: string; device: string; step: number; data: T }>(undefined);
  if (fresh) kept.current = { range: wanted, device, step, data: fresh };
  const old = kept.current;
  return {
    ...old,
    busy: !fresh && !!old && (old.range !== wanted || old.device !== device),
    failed: !!error && !fresh,
  };
}

// Devices are recorded in slots of this many seconds.
const usageSlot = 30;
export function TrafficChart(chosen: Chosen) {
  const { node, range: wanted, device, big = false } = chosen;
  const { data, failed, ...rest } = useBars<Amounts>("amounts", chosen, device ? usageSlot : 1);
  const past = isPast(wanted);
  const { data: speeds } = usePoll<Record<string, [up: number, down: number]>>(node.ID + "/speeds/devices", 2000, !device || past);
  const series = useMemo(
    () => data && {
      Edges: data.Edges,
      Bars: data.Bars.map((b) => ({ up: b.Up, down: b.Down, none: +!(b.Samples || b.Up + b.Down) })),
    },
    [data],
  );
  if (failed)
    return <p className="notice">Couldn’t load traffic history. Retrying…</p>;
  const live = node.Online && node.Status?.trafficAvailable && !past;
  // Those that are idle are not among the speeds.
  const now = device
    ? speeds && (speeds[device] ?? [0, 0])
    : [node.Status?.uplink ?? 0, node.Status?.downlink ?? 0];
  const sum = (by: "up" | "down") =>
    series ? bytes(series.Bars.reduce((all, b) => all + b[by], 0)) : "—";
  return (
    <Plot
      {...rest}
      label="Sent (TX) and received (RX)."
      data={series}
      big={big}
      scaleOf={ofBytes}
      format={bytes}
      lines={[
        { by: "up", name: "TX", total: sum("up"), now: live && now ? speed(now[0]) : "" },
        { by: "down", name: "RX", total: sum("down"), now: live && now ? speed(now[1]) : "" },
      ]}
    />
  );
}

export function ConnectionsChart(chosen: Chosen) {
  const { node, range: wanted, device, big = false } = chosen;
  const { flows } = useAudit();
  const { data, failed, ...rest } = useBars<Openings>("openings", chosen);
  const open = device
    ? flows.reduce((sum, f) => sum + (f.device === device && !f.Ended ? (f.N ?? 1) : 0), 0)
    : (node.Status?.connectionsIn ?? 0);
  const series = useMemo(
    () => data && { Edges: data.Edges, Bars: data.Counts.map((opened) => ({ opened })) },
    [data],
  );
  if (failed)
    return <p className="notice">Couldn’t load connection history. Retrying…</p>;
  const whole = (n: number) => n.toLocaleString();
  return (
    <Plot
      {...rest}
      label="Connections opened."
      data={series}
      big={big}
      scaleOf={ofCount}
      format={whole}
      lines={[
        {
          by: "opened",
          name: "Opened",
          total: data ? whole(data.Total) : "—",
          now: node.Online && !isPast(wanted) ? whole(open) + " open" : "",
        },
      ]}
    />
  );
}

function Plot({
  label,
  data,
  device = "",
  range = "",
  step = 0,
  busy,
  big,
  scaleOf,
  format,
  lines,
}: {
  label: string;
  data?: Series;
  device?: string; // for a scale of its own
  range?: string;
  step?: number; // seconds in a bar
  busy: boolean;
  big: boolean;
  scaleOf: (peak: number) => Scale;
  format: (n: number) => string;
  lines: Line[];
}) {
  const { setRange } = useAudit();
  const [cursor, point] = useState<number | null>(null);
  // The part being dragged over, in seconds. A finger also reads values that
  // way, so it is asked first; a mouse zooms when it lets go.
  const [part, select] = useState<{ from: number; to: number; ask?: boolean }>();
  const press = useRef<{ x: number; at: number; mouse: boolean }>(undefined);
  const dismissed = useRef(false);
  const plot = useRef<HTMLDivElement>(null);
  const [measure, width] = useWidth<HTMLDivElement>();
  const asking = !!part?.ask;
  useEffect(() => {
    if (!asking) return;
    const away = (e: Event) => plot.current?.contains(e.target as Node) || select(undefined);
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [asking]);
  const [only, focus] = useState<string>();
  const bars = data?.Bars ?? [];
  const edges = data?.Edges ?? [];
  const barAt = (time: number) => Math.max(0, edges.filter((t) => t <= time).length - 1);
  const shown = lines.filter((s) => !only || s.by === only);
  const sum = (bar: Record<string, number>) => shown.reduce((all, s) => all + bar[s.by], 0);
  const most = Math.max(0, ...bars.map(sum));
  // The scale stays until something no longer fits or all of it is far too
  // small, or a live chart would change with every burst.
  const kept = useRef<Scale & { of: string }>(undefined);
  const of = `${device} ${range} ${step} ${only}`;
  if (kept.current?.of !== of || most > kept.current.max || most * 5 < kept.current.max)
    kept.current = { of, ...scaleOf(most) };
  const { max, tick } = kept.current;
  const last = bars.length - 1;
  const at = cursor === null ? undefined : bars[cursor];
  const { to: fixed } = parseRange(range);
  const zoomable = range !== "60" && !!data;
  const labels = useMemo(() => labelsOf(data?.Edges ?? [], step, width), [data, step, width]);
  const zoom = ({ from, to }: { from: number; to: number }) => {
    select(undefined);
    point(null);
    // At least a minute, and nothing that is still to come.
    const end = Math.min(Math.max(to, from + 60), Math.ceil(Date.now() / 1000));
    setRange(between(Math.min(from, end - 60) * 1000, end * 1000));
  };
  const inspect = (e: PointerEvent<HTMLDivElement>) => {
    if (last < 0) return;
    const box = e.currentTarget.getBoundingClientRect();
    const i = Math.floor((bars.length * (e.clientX - box.left)) / box.width);
    const here = Math.max(0, Math.min(last, i));
    point(here);
    return here;
  };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    const here = inspect(e);
    const mouse = e.pointerType === "mouse";
    if (here === undefined || !zoomable || e.button) return;
    dismissed.current = !!part;
    press.current = { x: e.clientX, at: edges[here], mouse };
    select(undefined);
    // So that it goes on beside the chart, and ends there too.
    if (mouse) e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const here = inspect(e);
    const p = press.current;
    if (here === undefined || !p || (!part && Math.abs(e.clientX - p.x) <= 8)) return;
    // Whole bars, the one it began on included.
    const began = barAt(p.at);
    select({ from: edges[Math.min(began, here)], to: edges[Math.max(began, here) + 1] });
  };
  const up = () => {
    const p = press.current;
    press.current = undefined;
    if (!part || !p) return;
    if (p.mouse) zoom(part);
    else select({ ...part, ask: true });
  };
  const cancel = () => {
    press.current = undefined;
    point(null);
    select(undefined);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape") return cancel();
    const to = {
      ArrowLeft: (cursor ?? last + 1) - 1,
      ArrowRight: (cursor ?? last) + 1,
      Home: 0,
      End: last,
    }[e.key];
    if (to === undefined || last < 0) return;
    e.preventDefault();
    point(Math.max(0, Math.min(last, to)));
  };
  // Every bar is as wide as the next, however short its time.
  const percent = (time: number) => {
    const i = Math.min(last, barAt(time));
    const [a, b] = [edges[i], edges[i + 1]];
    return (100 * (i + Math.max(0, Math.min(1, (time - a) / (b - a))))) / bars.length;
  };
  const selecting = part && press.current?.mouse;
  const sampled = bars.some((b) => !b.none);
  const when = (i: number) => barName(edges[i], edges[i + 1]);
  return (
    <figure className={`plot${busy ? " busy" : ""}${big ? " big" : ""}`}>
      <figcaption>
        {lines.map((s) => {
          const inside = (
            <>
              <span className="rate">
                <span className="name">{s.name}</span>
                <span className="sub">{s.now}</span>
              </span>
              <Total text={s.total} />
            </>
          );
          return big && lines.length > 1 ? (
            <button
              key={s.by}
              type="button"
              className={"key series " + s.by}
              aria-pressed={only === s.by}
              title={only === s.by ? "Show both" : `Show only ${s.name}`}
              onClick={() => focus(only === s.by ? undefined : s.by)}
            >
              {inside}
            </button>
          ) : (
            <div key={s.by} className={"key series " + s.by}>{inside}</div>
          );
        })}
      </figcaption>
      <div
        className="plot-area"
        ref={plot}
        tabIndex={data ? 0 : undefined}
        role="img"
        aria-label={
          at && !at.none
            ? `${when(cursor!)}: ${shown.map((s) => `${s.name} ${format(at[s.by])}`).join(", ")}`
            : label + " Use the arrow keys to read values."
        }
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerLeave={() => point(null)}
        onPointerCancel={cancel}
        // A tap beside the part puts it away and does nothing else.
        onClick={(e) => dismissed.current && e.stopPropagation()}
        onKeyDown={key}
        onBlur={() => point(null)}
      >
        {[1, 0.5, 0].map((f) => (
          <span key={f} className="grid-line" style={{ top: 100 - f * 100 + "%" }}>
            <span>{!f ? "0" : sampled && tick(f)}</span>
          </span>
        ))}
        {bars.map((b, i) => (
          <span key={edges[i]} className={i === cursor ? "slot on" : "slot"}>
            {sum(b) > 0 && (
              // Both directions are kept apart where they are thick enough.
              <span
                className={shown.some((s) => b[s.by] < max / 50) ? "bar" : "bar cut"}
                style={{ height: (100 * sum(b)) / max + "%" }}
              >
                {[...shown].reverse().map((s) => b[s.by] > 0 && (
                  <i key={s.by} className={"series " + s.by} style={{ flexGrow: b[s.by] }} />
                ))}
              </span>
            )}
          </span>
        ))}
        {data && !sampled && <span className="no-samples">{fixed ? "No samples" : "No samples yet"}</span>}
        {part && (
          <div
            className="part"
            style={{ left: percent(part.from) + "%", right: 100 - percent(part.to) + "%" }}
          />
        )}
        {part?.ask && (
          <Button
            size="sm"
            className="zoom"
            style={{ "--x": (percent(part.from) + percent(part.to)) / 2 + "%" } as CSSProperties}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => (e.stopPropagation(), zoom(part))}
          >
            <ZoomIn />
            {spanName(part.from * 1000, part.to * 1000)}
          </Button>
        )}
        {at && cursor !== null && (
          <div
            className={cursor > last / 2 ? "at before" : "at"}
            style={{ "--x": (100 * (cursor + 0.5)) / bars.length + "%", "--half": 50 / bars.length + "%" } as CSSProperties}
            aria-hidden
          >
            <b>{selecting ? spanName(part.from * 1000, part.to * 1000) : when(cursor)}</b>
            {selecting ? (
              duration((part.to - part.from) * 1000)
            ) : at.none ? (
              "No samples"
            ) : (
              <>
                {shown.map((s) => (
                  <span key={s.by} className={"series " + s.by}>
                    {s.name}
                    <em>{format(at[s.by])}</em>
                  </span>
                ))}
                {shown.length > 1 && <span>Total<em>{format(sum(at))}</em></span>}
              </>
            )}
          </div>
        )}
      </div>
      <div className="plot-axis" ref={measure} aria-hidden>
        {range === "60"
          ? <><span className="end">1 min ago</span><span className="end">Now</span></>
          : labels.map((text, i) => <span key={i}><span>{text}</span></span>)}
      </div>
    </figure>
  );
}
