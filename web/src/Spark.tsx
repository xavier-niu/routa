import {
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { usePoll, type Chart, type NodeInfo, type Openings } from "./api";
import { bytes, speed } from "./format";
import { useMedia } from "./hooks";

// Seconds per point for each range, in the page and in the larger view.
const steps: Record<string, [number, number]> = {
  "60": [1, 1],
  "3600": [60, 15],
  "86400": [1200, 300],
  "604800": [7200, 1800],
};
const every = (seconds: string) =>
  seconds === "60" ? 1000 : Number(seconds) < 86400 ? 5000 : 30000;

// The axis tops out on a round number of the unit people read.
function ceiling(peak: number, base: number) {
  let unit = 1;
  while (peak / unit >= 1000) unit *= base;
  const step = [1, 2, 3, 4, 6, 8, 10, 14, 20, 30, 40, 60, 80, 100, 140, 200, 300, 400, 600, 800, base].find(
    (s) => s * unit >= peak,
  );
  return Math.max(4, (step ?? base) * unit);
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
function hours(chart: { Start: number; Width: number; Points: unknown[] }) {
  const from = chart.Start * 1000;
  const span = chart.Width * chart.Points.length * 1000;
  const at = new Date(from);
  const [text, next] =
    span > 2 * 86400_000
      ? [day, () => at.setDate(at.getDate() + 1)]
      : span > 7200_000
        ? [clock, () => at.setHours(at.getHours() + 4)]
        : [clock, () => at.setMinutes(at.getMinutes() + 10)];
  if (text === day) at.setHours(0, 0, 0, 0);
  else if (span > 7200_000) at.setHours(at.getHours() - (at.getHours() % 4), 0, 0, 0);
  else at.setMinutes(at.getMinutes() - (at.getMinutes() % 10), 0, 0);
  const found: { left: number; text: string }[] = [];
  for (; at.getTime() < from + span; next()) {
    const left = (100 * (at.getTime() - from)) / span;
    if (left > 6 && left < 92) found.push({ left, text: text(at) });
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

// Follows a poll. The last range stays, dimmed, until the next one is there.
function useSeries<T>(node: NodeInfo, what: string, seconds: string, big: boolean) {
  const phone = useMedia("(max-width: 639px)");
  const step = steps[seconds]?.[big && !phone ? 1 : 0] ?? 0;
  const { data: fresh, error } = usePoll<T>(
    `${node.ID}/${what}?seconds=${seconds}&step=${step}`,
    every(seconds),
  );
  const kept = useRef<{ range: string; data: T }>(undefined);
  if (fresh) kept.current = { range: seconds, data: fresh };
  return { ...kept.current, busy: !fresh && !!kept.current, failed: !!error && !fresh };
}

export function TrafficChart({ node, seconds, big = false }: { node: NodeInfo; seconds: string; big?: boolean }) {
  const { data, range, busy, failed } = useSeries<Chart>(node, "history", seconds, big);
  if (failed)
    return <p className="notice">Couldn’t load traffic history. Retrying…</p>;
  const live = node.Online && node.Status?.trafficAvailable;
  return (
    <Plot
      label="Sent (TX) and received (RX) rates."
      data={data}
      range={range}
      busy={busy}
      big={big}
      base={1024}
      format={speed}
      tick={tick}
      lines={[
        { by: "up", name: "TX", total: data ? bytes(data.Up) : "—", now: live ? speed(node.Status?.uplink ?? 0) : "" },
        { by: "down", name: "RX", total: data ? bytes(data.Down) : "—", now: live ? speed(node.Status?.downlink ?? 0) : "" },
      ]}
    />
  );
}

export function ConnectionsChart({ node, seconds, big = false }: { node: NodeInfo; seconds: string; big?: boolean }) {
  const { data, range, busy, failed } = useSeries<Openings>(node, "openings", seconds, big);
  const series = useMemo(
    () =>
      data && {
        ...data,
        // Per minute, so that both sizes show the same scale. The first and the
        // last step can be short; too little of one says nothing yet.
        Points: data.Points.map((n, i) => {
          const at = data.Start + i * data.Width;
          const covered =
            Math.min(data.End + 1, at + data.Width) - Math.max(data.End + 1 - Number(range), at);
          return { opened: (n * 60) / covered, samples: covered * 2 < data.Width ? 0 : 1 };
        }),
      },
    [data, range],
  );
  if (failed)
    return <p className="notice">Couldn’t load connection history. Retrying…</p>;
  const whole = (n: number) => n.toLocaleString();
  return (
    <Plot
      label="Connections opened over time."
      data={series}
      range={range}
      busy={busy}
      big={big}
      base={1000}
      format={(_, i) => whole(data?.Points[i] ?? 0)}
      tick={(n) => whole(n) + "/min"}
      lines={[
        {
          by: "opened",
          name: "Opened",
          total: data ? whole(data.Total) : "—",
          now: node.Online ? whole(node.Status?.connectionsIn ?? 0) + " open" : "",
        },
      ]}
    />
  );
}

function Plot({
  label,
  data,
  range = "",
  busy,
  big,
  base,
  format,
  tick,
  lines,
}: {
  label: string;
  data?: Series;
  range?: string;
  busy: boolean;
  big: boolean;
  base: number; // of the units on the axis
  format: (n: number, at: number) => string; // for the time pointed at
  tick: (n: number) => string;
  lines: Line[];
}) {
  const [cursor, point] = useState<number | null>(null);
  const fade = useId();
  const [only, focus] = useState<string>();
  const points = data?.Points ?? [];
  const shown = lines.filter((s) => !only || s.by === only);
  const most = Math.max(0, ...points.flatMap((p) => shown.map((s) => p[s.by])));
  // The scale stays until something no longer fits or all of it is far too
  // small, or a live chart would change with every burst.
  const scale = useRef({ of: "", max: 0 });
  const of = `${range} ${only} ${data?.Width}`;
  const old = scale.current;
  if (old.of !== of || most > old.max || most * 5 < old.max)
    scale.current = { of, max: ceiling(most, base) };
  const { max } = scale.current;
  const last = points.length - 1;
  const at = cursor === null ? undefined : points[cursor];
  const when = (i: number) => {
    const [a, b] = [i, i + 1].map(
      (n) => new Date(((data?.Start ?? 0) + (data?.Width ?? 1) * n) * 1000),
    );
    return (data?.Width ?? 0) < 60
      ? clock(a) + ":" + two(a.getSeconds())
      : (range === "3600" ? "" : day(a) + ", ") + clock(a) + "–" + clock(b);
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
    point(Math.max(0, Math.min(last, i)));
  };
  const step = (e: KeyboardEvent) => {
    if (e.key === "Escape") return point(null);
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
        tabIndex={data ? 0 : undefined}
        role="img"
        aria-label={
          at?.samples
            ? `${when(cursor!)}: ${shown.map((s) => `${s.name} ${format(at[s.by], cursor!)}`).join(", ")}`
            : label + " Use the arrow keys to read values."
        }
        onPointerDown={inspect}
        onPointerMove={inspect}
        onPointerLeave={() => point(null)}
        onPointerCancel={() => point(null)}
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
        {data && !sampled && <span className="no-samples">No samples yet</span>}
        {at && cursor !== null && (
          <div className="scrub" style={{ "--x": (100 * (cursor + 0.5)) / points.length + "%" } as CSSProperties}>
            <i className="cursor" />
            {at.samples > 0 &&
              shown.map(({ by }) => (
                <i key={by} className={"cursor-dot series " + by} style={{ top: 100 * (1 - at[by] / max) + "%" }} />
              ))}
            <div className={cursor > last / 2 ? "at before" : "at"} aria-hidden>
              <b>{when(cursor)}</b>
              {at.samples > 0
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
          hours(data).map((t) => (
            <span key={t.text} className={t.left > 78 ? "mark-at late" : "mark-at"} style={{ left: t.left + "%" }}>{t.text}</span>
          ))}
        <span>Now</span>
      </div>
    </figure>
  );
}
