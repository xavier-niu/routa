import { ZoomIn } from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { usePoll, type Chart, type NodeInfo, type Openings } from "./api";
import { Button } from "./components/ui/button";
import { useAudit } from "./data";
import { bytes, duration, speed } from "./format";
import { useMedia } from "./hooks";
import { between, isPast, parseRange, queryOf, spanName } from "./range";

// Seconds per point: round times, and as many points as the chart has room for.
const widths = [1, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 1800, 3600, 7200, 10800, 21600, 28800, 86400];
const widthOf = (seconds: number, points: number) =>
  widths.find((w) => seconds / w <= points) ?? 86400;
const every = (range: string) => {
  const { seconds } = parseRange(range);
  if (range === "60") return 1000;
  if (isPast(range)) return 3600_000;
  return seconds < 86400 ? 5000 : seconds <= 604800 ? 30_000 : 300_000;
};

// The axis tops out on a round number of the unit people read, and so is half.
export function ceiling(peak: number, least: number) {
  if (peak <= least) return least;
  const unit = 10 ** Math.floor(Math.log10(peak));
  return ([1, 1.4, 2, 3, 4, 6, 8].find((s) => s * unit >= peak) ?? 10) * unit;
}
// A smooth line through every point that never overshoots them (a monotone
// cubic), so a peak on the chart is a peak that was measured.
function curve(from: number, y: number[]) {
  const rise = y.slice(1).map((v, i) => v - y[i]);
  const slope = y.map((_, i) => {
    const a = rise[i - 1] ?? rise[i],
      b = rise[i] ?? a;
    return a * b > 0 ? (2 * a * b) / (a + b) : 0;
  });
  return y
    .slice(1)
    .reduce(
      (d, v, i) =>
        d +
        `C${from + i + 1 / 3} ${y[i] + slope[i] / 3} ${from + i + 2 / 3} ${v - slope[i + 1] / 3} ${from + i + 1} ${v}`,
      `M${from} ${y[0]}`,
    );
}
const tick = (n: number) => speed(n).replace(/\.0+ |(\.\d*[1-9])0+ /, "$1 ");

const two = (n: number) => String(n).padStart(2, "0");
const clock = (d: Date) => two(d.getHours()) + ":" + two(d.getMinutes());
const day = (d: Date) =>
  d.toLocaleString(undefined, { month: "short", day: "numeric" });

// Round times along the bottom, clear of "Now" at the end.
const minute = 60_000;
const intervals = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360, 720].map((m) => m * minute);
function hours(chart: { Start: number; Width: number; Points: unknown[] }, now: boolean) {
  const from = chart.Start * 1000;
  const span = chart.Width * chart.Points.length * 1000;
  const step = intervals.find((s) => span / s <= 7.2);
  const at = new Date(from);
  at.setHours(0, 0, 0, 0);
  if (step) at.setTime(at.getTime() + Math.floor((from - at.getTime()) / step) * step);
  const days = Math.ceil(span / (7.5 * 86400_000));
  const found: { left: number; text: string }[] = [];
  while (at.getTime() < from + span) {
    const left = (100 * (at.getTime() - from)) / span;
    // Over more than a day, midnight says which day begins.
    const date = !step || (span > 36 * 60 * minute && !at.getHours() && !at.getMinutes());
    if (left > 6 && left < (now ? 87 : 96)) found.push({ left, text: date ? day(at) : clock(at) });
    if (step && step < 120 * minute) at.setTime(at.getTime() + step);
    else if (step) at.setHours(at.getHours() + step / (60 * minute));
    else at.setDate(at.getDate() + days);
  }
  return found;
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
type Series = {
  Start: number;
  Width: number;
  Points: ({ samples: number } & Record<string, number>)[];
};

type Chosen = { node: NodeInfo; range: string; device?: string; big?: boolean };

// Follows a poll. The last range stays, dimmed, until the next one is there.
// "least" is the shortest time that is recorded, in seconds.
function useSeries<T>(what: string, { node, range: wanted, device = "", big }: Chosen, least = 1) {
  const phone = useMedia("(max-width: 639px)");
  const step = Math.max(least, widthOf(parseRange(wanted).seconds, big && !phone ? 340 : 90));
  const { data: fresh, error } = usePoll<T>(
    `${node.ID}/${what}?${queryOf(wanted)}&step=${step}${device && "&device=" + encodeURIComponent(device)}`,
    every(wanted),
    false,
    60_000,
  );
  const kept = useRef<{ range: string; device: string; data: T }>(undefined);
  if (fresh) kept.current = { range: wanted, device, data: fresh };
  return { ...kept.current, busy: !fresh && !!kept.current, failed: !!error && !fresh };
}

// Devices are recorded in slots of this many seconds.
const usageSlot = 30;
export function TrafficChart(chosen: Chosen) {
  const { node, range: wanted, device, big = false } = chosen;
  const { data, range, device: shown, busy, failed } = useSeries<Chart>("history", chosen, device ? usageSlot : 1);
  const past = isPast(wanted);
  const { data: speeds } = usePoll<Record<string, [up: number, down: number]>>(node.ID + "/speeds/devices", 2000, !device || past);
  if (failed)
    return <p className="notice">Couldn’t load traffic history. Retrying…</p>;
  const live = node.Online && node.Status?.trafficAvailable && !past;
  // Those that are idle are not among the speeds.
  const now = device
    ? speeds && (speeds[device] ?? [0, 0])
    : [node.Status?.uplink ?? 0, node.Status?.downlink ?? 0];
  return (
    <Plot
      label="Sent (TX) and received (RX) rates."
      data={data}
      of={shown}
      range={range}
      busy={busy}
      big={big}
      unit={1e6 / 8}
      least={0.04}
      format={speed}
      tick={tick}
      lines={[
        { by: "up", name: "TX", total: data ? bytes(data.Up) : "—", now: live && now ? speed(now[0]) : "" },
        { by: "down", name: "RX", total: data ? bytes(data.Down) : "—", now: live && now ? speed(now[1]) : "" },
      ]}
    />
  );
}

export function ConnectionsChart(chosen: Chosen) {
  const { node, range: wanted, device, big = false } = chosen;
  const { flows } = useAudit();
  const { data, range, device: shown, busy, failed } = useSeries<Openings>("openings", chosen);
  const open = device
    ? flows.reduce((sum, f) => sum + (f.device === device && !f.Ended ? (f.N ?? 1) : 0), 0)
    : (node.Status?.connectionsIn ?? 0);
  const series = useMemo(
    () =>
      data && {
        ...data,
        // Per minute, so that both sizes show the same scale. The first and the
        // last step can be short; too little of one says nothing yet.
        Points: data.Points.map((n, i) => {
          const at = data.Start + i * data.Width;
          const covered =
            Math.min(data.End + 1, at + data.Width) - Math.max(data.From, at);
          return { opened: (n * 60) / covered, samples: covered * 2 < data.Width ? 0 : 1 };
        }),
      },
    [data],
  );
  if (failed)
    return <p className="notice">Couldn’t load connection history. Retrying…</p>;
  const whole = (n: number) => n.toLocaleString();
  return (
    <Plot
      label="Connections opened over time."
      data={series}
      of={shown}
      range={range}
      busy={busy}
      big={big}
      unit={1}
      least={4}
      format={(_, i) => whole(data?.Points[i] ?? 0)}
      tick={(n) => whole(n) + "/min"}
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
  of: subject = "",
  range = "",
  busy,
  big,
  unit,
  least,
  format,
  tick,
  lines,
}: {
  label: string;
  data?: Series;
  of?: string; // the device, for a scale of its own
  range?: string;
  busy: boolean;
  big: boolean;
  unit: number; // on the axis, in what the points count
  least: number; // the axis goes up to, in that unit
  format: (n: number, at: number) => string; // for the time pointed at
  tick: (n: number) => string;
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
  const asking = !!part?.ask;
  useEffect(() => {
    if (!asking) return;
    const away = (e: Event) => plot.current?.contains(e.target as Node) || select(undefined);
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [asking]);
  const fade = useId();
  const [only, focus] = useState<string>();
  const points = data?.Points ?? [];
  const shown = lines.filter((s) => !only || s.by === only);
  const most = Math.max(0, ...points.flatMap((p) => shown.map((s) => p[s.by])));
  // The scale stays until something no longer fits or all of it is far too
  // small, or a live chart would change with every burst.
  const scale = useRef({ of: "", max: 0 });
  const of = `${subject} ${range} ${only} ${data?.Width}`;
  const old = scale.current;
  if (old.of !== of || most > old.max || most * 5 < old.max)
    scale.current = { of, max: unit * ceiling(most / unit, least) };
  const { max } = scale.current;
  const last = points.length - 1;
  const at = cursor === null ? undefined : points[cursor];
  const { seconds, to: fixed } = parseRange(range);
  const start = (data?.Start ?? 0) * 1000;
  const recent = seconds <= 6 * 3600 && new Date(start).toDateString() === new Date().toDateString();
  const zoomable = range !== "60" && !!data;
  const zoom = ({ from, to }: { from: number; to: number }) => {
    select(undefined);
    point(null);
    // At least a minute, and nothing that is still to come.
    const end = Math.min(Math.max(to, from + 60), Math.ceil(Date.now() / 1000));
    setRange(between(Math.min(from, end - 60) * 1000, end * 1000));
  };
  const when = (i: number) => {
    const [a, b] = [i, i + 1].map(
      (n) => new Date(((data?.Start ?? 0) + (data?.Width ?? 1) * n) * 1000),
    );
    return (data?.Width ?? 0) < 60
      ? clock(a) + ":" + two(a.getSeconds())
      : (recent ? "" : day(a) + ", ") + clock(a) + "–" + clock(b);
  };
  // Unsampled time leaves a gap, so each series is one or more runs.
  const runs = (by: string) => {
    const found: { from: number; y: number[] }[] = [];
    points.forEach((p, i) => {
      if (!p.samples) return;
      const y = 100 * (1 - p[by] / max);
      const run = found[found.length - 1];
      if (run && run.from + run.y.length === i) run.y.push(y);
      else found.push({ from: i, y: [y] });
    });
    // One sample alone is as wide as its time.
    return found.map(({ from, y }) =>
      y.length > 1
        ? { from: from + 0.5, d: curve(from + 0.5, y) }
        : { from: from + 0.1, d: `M${from + 0.1} ${y[0]}h.8` },
    );
  };
  const inspect = (e: PointerEvent<HTMLDivElement>) => {
    if (last < 1) return;
    const box = e.currentTarget.getBoundingClientRect();
    const i = Math.floor((points.length * (e.clientX - box.left)) / box.width);
    const here = Math.max(0, Math.min(last, i));
    point(here);
    return here;
  };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    const here = inspect(e);
    const mouse = e.pointerType === "mouse";
    if (here === undefined || !zoomable || e.button || !data) return;
    dismissed.current = !!part;
    press.current = { x: e.clientX, at: data.Start + here * data.Width, mouse };
    select(undefined);
    // So that it goes on beside the chart, and ends there too.
    if (mouse) e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const here = inspect(e);
    const p = press.current;
    if (here === undefined || !p || !data || (!part && Math.abs(e.clientX - p.x) <= 8)) return;
    const now = data.Start + here * data.Width;
    select({ from: Math.min(p.at, now), to: Math.max(p.at, now) + data.Width });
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
  const step = (e: KeyboardEvent) => {
    if (e.key === "Escape") return cancel();
    const to = {
      ArrowLeft: (cursor ?? last + 1) - 1,
      ArrowRight: (cursor ?? last) + 1,
      Home: 0,
      End: last,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    point(Math.max(0, Math.min(last, to)));
  };
  const percent = (time: number) =>
    data ? Math.max(0, Math.min(100, (100 * (time - data.Start)) / (data.Width * points.length))) : 0;
  const selecting = part && press.current?.mouse;
  const sampled = points.some((p) => p.samples);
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
          at?.samples
            ? `${when(cursor!)}: ${shown.map((s) => `${s.name} ${format(at[s.by], cursor!)}`).join(", ")}`
            : label + " Use the arrow keys to read values."
        }
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerLeave={() => point(null)}
        onPointerCancel={cancel}
        // A tap beside the part puts it away and does nothing else.
        onClick={(e) => dismissed.current && e.stopPropagation()}
        onKeyDown={step}
        onBlur={() => point(null)}
      >
        {[1, 0.5, 0].map((f) => (
          <span key={f} className="grid-line" style={{ top: 100 - f * 100 + "%" }}>
            <span>{f ? tick(max * f) : "0"}</span>
          </span>
        ))}
        {sampled && (
          <svg viewBox={`0 0 ${points.length} 100`} preserveAspectRatio="none" aria-hidden>
            {[...shown].reverse().map(({ by }) => (
              <g key={by} className={"series " + by}>
                <linearGradient id={fade + by} x2="0" y2="1">
                  <stop />
                  <stop offset="1" stopOpacity=".1" />
                </linearGradient>
                {runs(by).map((r) => (
                  <g key={r.from}>
                    <path className="area" fill={`url(#${fade + by})`} d={`${r.d}V100H${r.from}Z`} />
                    <path className="trace" d={r.d} vectorEffect="non-scaling-stroke" />
                  </g>
                ))}
              </g>
            ))}
          </svg>
        )}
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
          <div className="scrub" style={{ "--x": (100 * (cursor + 0.5)) / points.length + "%" } as CSSProperties}>
            <i className="cursor" />
            {at.samples > 0 &&
              shown.map(({ by }) => (
                <i key={by} className={"cursor-dot series " + by} style={{ top: 100 * (1 - at[by] / max) + "%" }} />
              ))}
            <div className={cursor > last / 2 ? "at before" : "at"} aria-hidden>
              <b>{selecting ? spanName(part.from * 1000, part.to * 1000) : when(cursor)}</b>
              {selecting
                ? duration((part.to - part.from) * 1000)
                : at.samples > 0
                ? shown.map((s) => (
                    <span key={s.by} className={"series " + s.by}>
                      {s.name}
                      <em>{format(at[s.by], cursor)}</em>
                    </span>
                  ))
                : "No samples"}
            </div>
          </div>
        )}
      </div>
      <div className="plot-axis">
        {range === "60" && <span>1 min ago</span>}
        {data &&
          range !== "60" &&
          hours(data, !fixed).map((t) => (
            <span key={t.left} className={!fixed && t.left > 78 ? "mark-at late" : "mark-at"} style={{ left: t.left + "%" }}>{t.text}</span>
          ))}
        <span>{!fixed && "Now"}</span>
      </div>
    </figure>
  );
}
