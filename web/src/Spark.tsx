import {
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { usePoll, type Chart, type NodeInfo } from "./api";
import { bytes, speed } from "./format";
import { useMedia } from "./hooks";

const series = [
  { by: "up", name: "TX", rate: "uplink", total: "Up" },
  { by: "down", name: "RX", rate: "downlink", total: "Down" },
] as const;
// Seconds per point for each range, on a wide screen and on a phone.
const steps: Record<string, [number, number]> = {
  "60": [1, 1],
  "3600": [30, 60],
  "86400": [600, 1800],
  "604800": [3600, 7200],
};

// The axis tops out on a round number of the unit people read.
function ceiling(peak: number) {
  let unit = 1;
  while (peak / unit >= 1000) unit *= 1024;
  const step = [1, 2, 3, 4, 6, 8, 10, 14, 20, 30, 40, 60, 80, 100, 140, 200, 300, 400, 600, 800, 1024].find(
    (s) => s * unit >= peak,
  );
  return Math.max(4, (step ?? 1024) * unit);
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
function hours(chart: Chart) {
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

export function TrafficChart({
  node,
  seconds,
}: {
  node: NodeInfo;
  seconds: string;
}) {
  const phone = useMedia("(max-width: 639px)");
  const { data: fresh, error } = usePoll<Chart>(
    `${node.ID}/history?seconds=${seconds}&step=${steps[seconds]?.[phone ? 1 : 0] ?? 0}`,
    seconds === "60" ? 1000 : Number(seconds) < 86400 ? 5000 : 30000,
  );
  // The last range stays, dimmed, until the next one is there.
  const kept = useRef<{ range: string; data: Chart }>(undefined);
  if (fresh) kept.current = { range: seconds, data: fresh };
  const { data, range = "" } = kept.current ?? {};
  const [cursor, point] = useState<number | null>(null);
  const [only, focus] = useState<"up" | "down">();
  const points = data?.Points ?? [];
  const shown = series.filter((s) => !only || s.by === only);
  const most = Math.max(0, ...points.flatMap((p) => shown.map((s) => p[s.by])));
  // The scale stays until something no longer fits or all of it is far too
  // small, or a live chart would change with every burst.
  const scale = useRef({ of: "", max: 0 });
  const of = range + only;
  const old = scale.current;
  if (old.of !== of || most > old.max || most * 5 < old.max)
    scale.current = { of, max: ceiling(most) };
  const { max } = scale.current;
  if (error && !fresh)
    return <p className="notice">Couldn’t load traffic history. Retrying…</p>;
  const live = node.Online && node.Status?.trafficAvailable;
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
  const runs = (by: "up" | "down") => {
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
    <figure className={fresh || !data ? "plot" : "plot busy"}>
      <figcaption>
        {series.map((s) => (
          <button
            key={s.by}
            type="button"
            className={"series " + s.by}
            aria-pressed={only === s.by}
            title={only === s.by ? "Show TX and RX" : `Show only ${s.name}`}
            onClick={() => focus(only === s.by ? undefined : s.by)}
          >
            <span className="rate">
              <span className="name">{s.name}</span>
              <span className="sub">{live && speed(node.Status?.[s.rate] ?? 0)}</span>
            </span>
            <Total text={data ? bytes(data[s.total]) : "—"} />
          </button>
        ))}
      </figcaption>
      <div
        className="plot-area"
        tabIndex={data ? 0 : undefined}
        role="img"
        aria-label={
          at?.samples
            ? `${when(cursor!)}: TX ${speed(at.up)}, RX ${speed(at.down)}`
            : "Sent (TX) and received (RX) rates. Use the arrow keys to read values."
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
                <linearGradient id={"fade-" + by} x2="0" y2="1">
                  <stop />
                  <stop offset="1" stopOpacity=".1" />
                </linearGradient>
                {runs(by).map((r) => (
                  <g key={r.from}>
                    <path className="area" fill={`url(#fade-${by})`} d={`${r.d}V100H${r.from}Z`} />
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
                      <em>{speed(at[s.by])}</em>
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
