import { useState, type PointerEvent, type KeyboardEvent } from "react";
import { date, usePoll, type Chart, type NodeInfo } from "./api";
import { bytes, speed } from "./format";

const series = [
  { by: "down", name: "RX", rate: "downlink", total: "Down" },
  { by: "up", name: "TX", rate: "uplink", total: "Up" },
] as const;

// The axis tops out on a round number of the unit people read.
function ceiling(peak: number) {
  let unit = 1;
  while (peak / unit >= 1000) unit *= 1024;
  const step = [1, 2, 4, 10, 20, 40, 100, 200, 400, 1024].find(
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

export function TrafficChart({
  node,
  seconds,
}: {
  node: NodeInfo;
  seconds: string;
}) {
  const { data, error } = usePoll<Chart>(
    node.ID + "/history?seconds=" + seconds,
    seconds === "60" ? 1000 : Number(seconds) < 86400 ? 5000 : 30000,
  );
  const [cursor, point] = useState<number | null>(null);
  if (error && !data)
    return <p className="notice">Couldn’t load traffic history. Retrying…</p>;
  const live = node.Online && node.Status?.trafficAvailable;
  const points = data?.Points ?? [];
  const max = ceiling(Math.max(0, ...points.flatMap((p) => [p.up, p.down])));
  const last = points.length - 1;
  const at = cursor === null ? undefined : points[cursor];
  const when = (i: number) =>
    date(((data?.Start ?? 0) + (data?.Width ?? 1) * i) * 1000);
  // Unsampled time leaves a gap, so each series is one or more runs.
  const runs = (by: "up" | "down") => {
    const found: { from: number; to: number; y: number[] }[] = [];
    points.forEach((p, i) => {
      if (!p.samples) return;
      const y = 100 * (1 - p[by] / max);
      const run = found[found.length - 1];
      if (run?.to === i - 1) {
        run.y.push(y);
        run.to = i;
      } else found.push({ from: i, to: i, y: [y] });
    });
    return found.map((r) => ({ ...r, d: curve(r.from, r.y) }));
  };
  const inspect = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const i = Math.round((last * (e.clientX - box.left)) / box.width);
    point(Math.max(0, Math.min(last, i)));
  };
  const step = (e: KeyboardEvent) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!move) return;
    e.preventDefault();
    point(Math.max(0, Math.min(last, (cursor ?? last) + move)));
  };
  const sampled = points.some((p) => p.samples);
  return (
    <figure className="plot">
      <figcaption>
        {[...series].reverse().map((s) => (
          <div key={s.by} className={"series " + s.by}>
            <h3>{s.name}</h3>
            <strong>{data ? bytes(data[s.total]) : "—"}</strong>
            <span className="sub">
              {at
                ? at.samples
                  ? speed(at[s.by])
                  : "—"
                : live
                  ? speed(node.Status?.[s.rate] ?? 0) + " now"
                  : ""}
            </span>
          </div>
        ))}
        {at && (
          <span className="sub at">
            {!at.samples && "No samples at "}
            {when(cursor!)}
          </span>
        )}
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
        onKeyDown={step}
        onBlur={() => point(null)}
      >
        {[1, 0.5, 0].map((f) => (
          <span key={f} className="grid-line" style={{ top: 100 - f * 100 + "%" }}>
            <span>{tick(max * f)}</span>
          </span>
        ))}
        {sampled && (
          <svg viewBox={`0 0 ${last || 1} 100`} preserveAspectRatio="none" aria-hidden>
            {series.map(({ by }) => (
              <g key={by} className={"series " + by}>
                <linearGradient id={"wash-" + by} x2="0" y2="1">
                  <stop stopOpacity=".26" />
                  <stop offset="1" stopOpacity="0" />
                </linearGradient>
                {runs(by).map((r) => (
                  <g key={r.from}>
                    <path fill={`url(#wash-${by})`} d={`${r.d}V100H${r.from}Z`} />
                    <path
                      className="trace"
                      d={r.from === r.to ? r.d + "h.01" : r.d}
                      vectorEffect="non-scaling-stroke"
                    />
                  </g>
                ))}
              </g>
            ))}
          </svg>
        )}
        {data && !sampled && <span className="no-samples">No samples yet</span>}
        {at && cursor !== null && (
          <>
            <i className="cursor" style={{ left: (100 * cursor) / last + "%" }} />
            {at.samples > 0 &&
              series.map(({ by }) => (
                <i
                  key={by}
                  className={"cursor-dot series " + by}
                  style={{
                    left: (100 * cursor) / last + "%",
                    top: 100 * (1 - at[by] / max) + "%",
                  }}
                />
              ))}
          </>
        )}
      </div>
      <div className="plot-axis">
        <span>{data && when(0)}</span>
        <span>Now</span>
      </div>
    </figure>
  );
}
