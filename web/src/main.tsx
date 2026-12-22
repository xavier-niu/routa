import { useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Check,
  Hexagon,
  Network,
  Radio,
  ScrollText,
  Moon,
  Sun,
  Search,
  Server,
  Timer,
  ChevronDown,
  ArrowUpRight,
  Layers,
} from "lucide-react";
import { Spark } from "./Spark";
import { bytes, speed } from "./format";
import { applyTheme, getTheme, setTheme } from "./theme";
import { useDebounced, useStored } from "./hooks";
import "./style.css";

type NodeInfo = {
  ID: string;
  Name: string;
  Version: string;
  Online: boolean;
  Traffic: string;
  Connections: string;
  Errors: Record<string, string>;
  Status?: {
    memory?: number;
    connectionsIn?: number;
    trafficAvailable?: boolean;
    downlink?: number;
    uplink?: number;
    uplinkTotal?: number;
    downlinkTotal?: number;
  };
};
type Fleet = { instances: NodeInfo[]; demo: boolean; days: number };
type Connection = {
  ID: string;
  Domain: string;
  Source: string;
  Destination: string;
  Network: string;
  Outbound: string;
  Rule: string;
  Started: number;
  Ended: number;
  Up: number;
  Down: number;
};
type Group = {
  tag: string;
  selectable: boolean;
  type: string;
  selected: string;
  items?: { tag: string; type: string; urlTestDelay?: number }[];
};
type Chart = {
  Points: { up: number; down: number; samples: number }[];
  Up: number;
  Down: number;
  Start: number;
  Width: number;
};
const pages = ["Overview", "Connections", "Outbounds", "Logs"];
const icons = [Activity, Network, Layers, ScrollText];
const windows = [
  ["1m", 60],
  ["15m", 900],
  ["1h", 3600],
  ["24h", 86400],
  ["7d", 604800],
] as const;
const date = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
function usePoll<T>(path: string, delay = 2000) {
  const [value, set] = useState<{ path: string; data?: T; error?: boolean }>({
    path,
  });
  useEffect(() => {
    let stopped = false,
      timer: number;
    const read = async () => {
      if (!document.hidden) {
        try {
          const r = await fetch("/api/" + path, {
            signal: AbortSignal.timeout(12000),
          });
          if (!r.ok) throw Error();
          const data = await r.json();
          if (!stopped) set({ path, data });
        } catch {
          if (!stopped) set({ path, error: true });
        }
      }
      if (!stopped) timer = window.setTimeout(read, delay);
    };
    read();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [path, delay]);
  return value.path === path ? value : { path };
}
async function control(id: string, body: Record<string, string>) {
  const r = await fetch("/api/" + id + "/control", {
    method: "POST",
    headers: { "X-Singboxd": "1", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw Error("Action failed");
}
function Action({
  node,
  body,
  label,
  icon,
  confirmText,
}: {
  node: NodeInfo;
  body: Record<string, string>;
  label: string;
  icon?: boolean;
  confirmText?: string;
}) {
  const [state, set] = useState("");
  return (
    <button
      className="action"
      disabled={!node.Online || !!state}
      onClick={async () => {
        if (confirmText && !window.confirm(confirmText)) return;
        set("Working…");
        try {
          await control(node.ID, body);
          set("Done");
        } catch {
          set("Failed");
        }
        setTimeout(() => set(""), 1800);
      }}
    >
      {icon && <Timer size={16} />}
      {state || label}
    </button>
  );
}
function Overview({
  node,
  go,
}: {
  node: NodeInfo;
  go: (page: string) => void;
}) {
  const [seconds, range] = useState(60);
  const { data, error } = usePoll<Chart>(
    node.ID + "/history?seconds=" + seconds,
    seconds === 60 ? 1000 : seconds < 86400 ? 5000 : 30000,
  );
  const [pointer, hover] = useState<number | null>(null);
  const st = node.Status;
  const ready = node.Online && st?.trafficAvailable;
  const selected = pointer === null ? null : data?.Points[pointer];
  return (
    <>
      <section className="panel traffic">
        <div className="between">
          <h2>Traffic</h2>
          <div className="segments">
            {windows
              .filter(([, s]) => node.Traffic === "record" || s === 60)
              .map(([label, s]) => (
                <button
                  key={s}
                  aria-pressed={seconds === s}
                  onClick={() => range(s)}
                >
                  {label}
                </button>
              ))}
          </div>
        </div>
        <div className="metrics">
          {[false, true].map((up) => (
            <div key={String(up)}>
              <div className={up ? "purple" : "teal"}>
                {up ? <ArrowUp /> : <ArrowDown />}
                {up ? "Upload" : "Download"}
              </div>
              <strong>
                {ready ? speed((up ? st.uplink : st.downlink) ?? 0) : "—"}
              </strong>
              <small>
                {data
                  ? bytes(up ? data.Up : data.Down) +
                    " in " +
                    windows.find(([, s]) => s === seconds)?.[0]
                  : " "}
              </small>
            </div>
          ))}
        </div>
        <div
          className="graph"
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            hover(
              Math.max(
                0,
                Math.min(59, Math.round(((e.clientX - r.left) / r.width) * 59)),
              ),
            );
          }}
          onPointerLeave={() => hover(null)}
          onPointerDown={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            hover(
              Math.max(
                0,
                Math.min(59, Math.round(((e.clientX - r.left) / r.width) * 59)),
              ),
            );
          }}
        >
          {data?.Points.some((p) => p.samples) ? (
            <Spark history={data.Points} height={148} />
          ) : (
            <small>
              {error ? "Unable to load history" : "Waiting for traffic samples"}
            </small>
          )}
          {pointer !== null && data && selected && (
            <>
              <i
                className="cursor"
                style={{ left: (pointer / 59) * 100 + "%" }}
              />
              <span className="tooltip">
                {date((data.Start + data.Width * pointer) * 1000)}
                <br />
                {selected.samples
                  ? "↓ " +
                    speed(Math.round(selected.down)) +
                    "   ↑ " +
                    speed(Math.round(selected.up))
                  : "No samples"}
              </span>
            </>
          )}
        </div>
        <div className="between axis">
          <small>{data && date(data.Start * 1000)}</small>
          <small>Now</small>
        </div>
      </section>
      <section className="stats">
        {[
          ["Connections", node.Online ? (st?.connectionsIn ?? 0) : "—"],
          ["Memory", node.Online ? bytes(st?.memory ?? 0) : "—"],
          ["Total down", ready ? bytes(st.downlinkTotal ?? 0) : "—"],
          ["Total up", ready ? bytes(st.uplinkTotal ?? 0) : "—"],
        ].map(([k, v]) => (
          <div className="panel" key={k}>
            <small>{k}</small>
            <b>{v}</b>
          </div>
        ))}
      </section>
      {node.Connections !== "off" && (
        <section className="panel">
          <div className="between">
            <h2>Live connections</h2>
            <button className="link" onClick={() => go("Connections")}>
              View all <ChevronRight size={15} />
            </button>
          </div>
          <Connections node={node} preview />
        </section>
      )}
    </>
  );
}
function Connections({
  node,
  preview = false,
}: {
  node: NodeInfo;
  preview?: boolean;
}) {
  const [state, filter] = useState("active");
  const [q, search] = useState("");
  const [offset, page] = useState(0);
  const text = useDebounced(q);
  const { data, error } = usePoll<Connection[]>(
    node.ID +
      "/connections?state=" +
      state +
      "&q=" +
      encodeURIComponent(text) +
      "&offset=" +
      offset,
  );
  return (
    <>
      {!preview && (
        <div className="filters">
          <label>
            <Search size={17} />
            <input
              type="search"
              placeholder="Search hosts"
              value={q}
              onChange={(e) => {
                search(e.target.value);
                page(0);
              }}
            />
          </label>
          {node.Connections === "record" ? (
            <div className="segments">
              {["active", "closed", "all"].map((s) => (
                <button
                  key={s}
                  aria-pressed={state === s}
                  onClick={() => {
                    filter(s);
                    page(0);
                  }}
                >
                  {s}
                </button>
              ))}
            </div>
          ) : (
            <small>Live only · History disabled</small>
          )}
        </div>
      )}
      {data?.slice(0, preview ? 5 : 50).map((c) => (
        <details key={c.ID}>
          <summary>
            <span className="host">
              <i className={c.Ended ? "dot idle" : "dot"} />
              <span>
                <b>{c.Domain || c.Destination}</b>
                <small>
                  {c.Network.toUpperCase()} · {c.Outbound || "—"}
                  {!preview && " · " + date(c.Started)}
                </small>
              </span>
            </span>
            <span className="amounts">
              <span>↓ {bytes(c.Down)}</span>
              <span>↑ {bytes(c.Up)}</span>
            </span>
            <ChevronDown size={15} />
          </summary>
          <div className="detail">
            {[
              ["Host", c.Domain || c.Destination],
              ["Outbound", c.Outbound || "—"],
              ["Source", c.Source],
              ["Destination", c.Destination],
              ["Rule", c.Rule || "—"],
              ["Started", date(c.Started)],
              ["Ended", c.Ended ? date(c.Ended) : "Active"],
            ].map(([k, v]) => (
              <div key={k}>
                <small>{k}</small>
                {v}
              </div>
            ))}
            {!c.Ended && (
              <Action
                node={node}
                label="Close connection"
                body={{ Action: "close", ID: c.ID }}
                confirmText={
                  "Close connection to " + (c.Domain || c.Destination) + "?"
                }
              />
            )}
          </div>
        </details>
      ))}
      {!data?.length && (
        <p className="empty">
          {error
            ? "Unable to read connections"
            : data
              ? "No matching connections"
              : "Loading…"}
        </p>
      )}
      {!preview && (offset > 0 || Number(data?.length) > 50) && (
        <div className="between">
          <button disabled={offset === 0} onClick={() => page(offset - 50)}>
            Previous
          </button>
          <small>Page {1 + offset / 50}</small>
          <button
            disabled={Number(data?.length) <= 50}
            onClick={() => page(offset + 50)}
          >
            Next
          </button>
        </div>
      )}
    </>
  );
}
function Groups({ node }: { node: NodeInfo }) {
  const { data, error } = usePoll<Group[] | null>(node.ID + "/groups");
  return (
    <>
      {data?.map((g) => (
        <section key={g.tag} className="panel">
          <div className="between">
            <div>
              <h2>{g.tag}</h2>
              <small>{g.type}</small>
            </div>
            <Action
              node={node}
              label="Test latency"
              icon
              body={{ Action: "test", Group: g.tag }}
            />
          </div>
          {g.items?.map((item) => (
            <div className="route" key={item.tag}>
              <span>
                <b>{item.tag}</b>
                <small>{item.type}</small>
              </span>
              <small>
                {item.urlTestDelay ? item.urlTestDelay + " ms" : "—"}
              </small>
              {g.selected === item.tag ? (
                <span className="teal">
                  <Check size={16} />
                  Active
                </span>
              ) : g.selectable ? (
                <Action
                  node={node}
                  label="Select"
                  body={{ Action: "select", Group: g.tag, Outbound: item.tag }}
                />
              ) : null}
            </div>
          ))}
        </section>
      ))}
      {!data?.length && (
        <p className="panel empty">
          {error ? "Unable to load groups" : "No outbound groups available"}
        </p>
      )}
    </>
  );
}
function Logs({ node }: { node: NodeInfo }) {
  const { data, error } = usePoll<{ Level: string; Text: string }[]>(
    node.ID + "/logs",
  );
  const [q, set] = useState("");
  const lines = data
    ?.filter((m) =>
      (m.Level + " " + m.Text).toLowerCase().includes(q.toLowerCase()),
    )
    .reverse();
  return (
    <section className="panel">
      <label>
        <Search size={17} />
        <input
          type="search"
          placeholder="Filter recent logs"
          value={q}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      {lines?.map((m, i) => (
        <div className="line" key={i}>
          <b>{m.Level}</b>
          {m.Text}
        </div>
      ))}
      {!lines?.length && (
        <p className="empty">
          {error ? "Unable to load logs" : "No matching messages"}
        </p>
      )}
    </section>
  );
}
function App() {
  const { data, error } = usePoll<Fleet>("instances", 1000);
  const [id, choose] = useStored("singboxd.instance", "");
  const [page, setPage] = useState("Overview");
  const [dark, toggle] = useState(
    getTheme() === "dark" ||
      (getTheme() === "system" &&
        matchMedia("(prefers-color-scheme: dark)").matches),
  );
  const go = (p: string) => {
    setPage(p);
    window.scrollTo(0, 0);
  };
  const node = data?.instances.find((n) => n.ID === id) ?? data?.instances[0];
  const theme = (
    <button
      className="theme"
      aria-label="Switch theme"
      onClick={() => {
        setTheme(dark ? "light" : "dark");
        toggle(!dark);
      }}
    >
      {dark ? <Sun /> : <Moon />}
    </button>
  );
  return (
    <>
      <aside>
        <div className="brand">
          <span>
            <Hexagon size={28} />
            <Activity size={15} />
          </span>
          singboxd{data?.demo && <em>Demo</em>}
          {theme}
        </div>
        <nav>
          {pages.map((p, i) => {
            const Icon = icons[i];
            return (
              <button
                key={p}
                aria-current={page === p ? "page" : undefined}
                onClick={() => go(p)}
              >
                <Icon />
                {p}
              </button>
            );
          })}
        </nav>
        <div className="fleet">
          <small>Instances</small>
          {data?.instances.map((n) => (
            <button
              key={n.ID}
              aria-pressed={n.ID === node?.ID}
              onClick={() => choose(n.ID)}
            >
              <i className={n.Online ? "dot" : "dot idle"} />
              {n.Name}
              {n.ID === node?.ID && <ArrowUpRight size={15} />}
            </button>
          ))}
        </div>
      </aside>
      <main>
        {!node || !data ? (
          <p className="panel empty">
            {error ? "Cannot reach singboxd. Retrying…" : "Connecting…"}
          </p>
        ) : (
          <>
            <header>
              <h1>{page}</h1>
              <div className="picker">
                <Server size={17} />
                <select
                  aria-label="Instance"
                  value={node.ID}
                  onChange={(e) => choose(e.target.value)}
                >
                  {data.instances.map((n) => (
                    <option key={n.ID} value={n.ID}>
                      {n.Name}
                      {n.Online ? "" : " (offline)"}
                    </option>
                  ))}
                </select>
                <ChevronDown size={16} />
              </div>
            </header>
            <div className="sub">
              <Radio size={16} />
              {node.Online ? "Online" : "Reconnecting"} · sing-box{" "}
              {node.Version || ""}
            </div>
            {Object.entries(node.Errors).map(([name, e]) => (
              <p className="warn" key={name}>
                {name} · {e} · Retrying
              </p>
            ))}
            <div key={node.ID}>
              {page === "Overview" ? (
                <Overview node={node} go={go} />
              ) : page === "Connections" ? (
                <section className="panel">
                  {node.Connections === "off" ? (
                    <p className="empty">
                      Connection collection is off for this instance.
                    </p>
                  ) : (
                    <Connections node={node} />
                  )}
                </section>
              ) : page === "Outbounds" ? (
                <Groups node={node} />
              ) : (
                <Logs node={node} />
              )}
            </div>
            <footer>
              Traffic ·{" "}
              {node.Traffic === "record" ? data.days + " days" : "Live only"}{" "}
              <span>
                Connections ·{" "}
                {node.Connections === "record"
                  ? data.days + " days"
                  : node.Connections === "off"
                    ? "Off"
                    : "Live only"}
              </span>
            </footer>
          </>
        )}
      </main>
    </>
  );
}
applyTheme(
  getTheme() === "system"
    ? matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light"
    : getTheme(),
);
createRoot(document.getElementById("root")!).render(<App />);
