import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AppWindow,
  ArrowUp,
  Check,
  ChevronDown,
  Copy,
  ListFilter,
  Pause,
  Play,
  Server,
  Split,
  X,
} from "lucide-react";
import { date, usePoll, type Connection, type NodeInfo } from "./api";
import { DeviceName, Lane, lasted, SortHead, useSort } from "./components/audit";
import { useCopy } from "./clipboard";
import { useColumns } from "./columns";
import { Choose } from "./components/Choose";
import { Command, Empty, SearchBox, Segmented } from "./components/controls";
import { DeviceMark, GroupTag, Route, RuleName, RuleText, SiteMark } from "./components/marks";
import { Button } from "./components/ui/button";
import { ErrorText } from "./components/ErrorText";
import { Input } from "./components/ui/input";
import { useAudit } from "./data";
import { matches, periodName, periods, request, sizeName, sizes } from "./filters";
import { splitAddress, toFlow, total, valueOf, type Flow } from "./flows";
import { bytes, clock, count, speed, stretch, time } from "./format";
import { useDebounced, useNames } from "./hooks";
import { usePlaced, useReading } from "./reading";
import { brief, target } from "./rule";
import { link, type Place } from "./route";

const rowLimit = 5000;
// In the order of the filters. Those of "exact" are compared with each row too.
const exact = ["site", "device", "rule", "group", "route", "port", "network"] as const;
type Exact = (typeof exact)[number];
const facets = ["date", ...exact, "size"] as const;
type Facet = (typeof facets)[number];
const facetName = {
  date: "Date",
  device: "Device",
  site: "Site",
  group: "Policy group",
  rule: "Rule",
  route: "Outbound",
  port: "Port",
  network: "Protocol",
  size: "Size",
};
const facetOf = (f: Flow, by: Exact) =>
  by === "port" ? f.port : by === "network" ? f.Network : valueOf(f, by);

const columns = {
  started: (f: Flow) => f.Started,
  device: (f: Flow) => f.device,
  site: (f: Flow) => f.site,
  rule: (f: Flow) => brief(f.Rule).name.toLowerCase(),
  route: (f: Flow) => f.Outbound,
  up: (f: Flow) => f.Up,
  down: (f: Flow) => f.Down,
  speed: () => 0, // known apart from the list
  time: (f: Flow) => (f.Ended || Date.now()) - f.Started,
};
type Column = keyof typeof columns;
type Capture = { at: number; rows: Connection[] };
// In the usual order of the table. The site gets what is left.
const headings: Record<Column, { name: string; text?: boolean; className?: string }> = {
  site: { name: "Site", text: true },
  device: { name: "Device", text: true },
  rule: { name: "Rule", text: true, className: "opt-1" },
  route: { name: "Route", text: true, className: "opt-1" },
  up: { name: "TX", className: "num" },
  down: { name: "RX", className: "num" },
  speed: { name: "Speed", className: "num opt-2" },
  time: { name: "Lasted", className: "num opt-2" },
  started: { name: "Opened", className: "num" },
};
const widths: Record<Column, number> = {
  site: 250,
  device: 126,
  rule: 150,
  route: 156,
  up: 78,
  down: 78,
  speed: 86,
  time: 84,
  started: 142,
};

export function Connections({
  node,
  place,
}: {
  node: NodeInfo;
  place: Place;
}) {
  const recorded = node.Connections === "record";
  // A link that arrives with filters is about connections of any age.
  const [state, setState] = usePlaced(
    "state",
    recorded && facets.some((f) => place.params.has(f)) ? "all" : "active",
  );
  const [query, search] = usePlaced("query", "");
  const [limit, more] = usePlaced("limit", 100);
  const [chosenSort, toggle] = useSort(columns, "started", "connections");
  // Closed ones have no speed.
  const closed = state === "closed";
  const sort = closed && chosenSort.by === "speed" ? ({ by: "started", down: true } as const) : chosenSort;
  const [open, inspect] = useState("");
  const names = useNames();
  const chosen = facets
    .filter((f) => place.params.has(f))
    .map((f) => [f, place.params.get(f)!] as const);
  const set = (facet: Facet, value?: string) =>
    link("Connections", {
      params: { ...Object.fromEntries(chosen), [facet]: value },
    });

  const text = useDebounced(query.trim(), 250);
  const asked = request(place.params);
  // Paused, the page keeps what it has, so that connections that come and go can
  // be found in it. Only the page: the server goes on recording.
  const [paused, setPaused] = useState<Capture>();
  const { data: fresh, error } = usePoll<Connection[]>(
    `${node.ID}/connections?state=${state}&limit=${rowLimit}&q=${encodeURIComponent(text)}${asked && "&" + asked}`,
    state === "active" ? 2000 : 8000,
    node.Connections === "off" || !!paused,
  );
  // Bytes per second of those that are not idle. Paused, they stay too.
  const { data: rates, error: still } = usePoll<Record<string, [up: number, down: number]>>(
    node.ID + "/speeds",
    2000,
    node.Connections === "off" || !!paused || closed,
  );
  const speedOf = (f: Flow) => (still || f.Ended ? undefined : rates?.[f.ID]);
  const data = paused?.rows ?? fresh;
  const now = paused?.at;
  const all = (data ?? [])
    .filter(
      (c) =>
        !paused ||
        ((state === "all" || (state === "active") === !c.Ended) &&
          matches(c, place.params, text, paused.at)),
    )
    .map(toFlow);
  const pause = async () => {
    // As shown, with those that closed while someone was reading.
    const seen = new Set(shown.map((f) => f.ID));
    const rows = [...shown, ...(fresh ?? []).filter((c) => !seen.has(c.ID))];
    const taken: Capture = { at: Date.now(), rows };
    setPaused(taken);
    if (!recorded || (state === "all" && !asked && !text)) return;
    // The rest too, for when the filters change.
    try {
      const r = await fetch(`/api/${node.ID}/connections?state=all&limit=${rowLimit}`);
      if (!r.ok) return;
      const have = new Set(taken.rows.map((c) => c.ID));
      const rest = ((await r.json()) as Connection[]).filter(
        (c) => !have.has(c.ID) && c.Started <= taken.at,
      );
      // Unless it was resumed meanwhile.
      setPaused((c) => (c === taken ? { ...taken, rows: [...taken.rows, ...rest] } : c));
    } catch {
      // What was on the page is still there.
    }
  };
  const rows = all.filter((f) =>
    exact.every((by) => !place.params.has(by) || facetOf(f, by) === place.params.get(by)),
  );
  const value =
    sort.by === "speed"
      ? (f: Flow) => (speedOf(f) ?? [0, 0]).reduce((sum, n) => sum + n)
      : columns[sort.by];
  rows.sort((a, b) => {
    const x = value(a),
      y = value(b);
    return (x < y ? -1 : x > y ? 1 : 0) * (sort.down ? -1 : 1);
  });
  const filters = place.params.toString();
  const { offline } = useAudit();
  const [custom, customize] = useState(false);
  const choices = (by: Facet) => {
    if (by === "date")
      return [
        ...periods.filter((p) => p.seconds <= node.RetentionDays * 86400).map((p) => p.value),
        "custom",
      ];
    if (by === "size") return sizes.map((s) => s.value);
    const found = new Set(all.map((f) => facetOf(f, by)));
    // Also the devices that have been offline for a while.
    if (by === "device" && !chosen.length && !text) offline.forEach((d) => found.add(d.Address));
    const label = (v: string) => (by === "rule" ? brief(v).name : (by === "device" && names[v]) || v);
    return [...found].sort((a, b) => label(a).localeCompare(label(b), undefined, { numeric: true }));
  };
  // Rows stay put while someone reads them or has one open. New connections
  // wait behind a button instead of pushing the list down.
  const table = useRef<HTMLDivElement>(null);
  const reading = useReading(table);
  const [every, handles] = useColumns(table, "connections", widths);
  const order = every.filter((id) => id !== "speed" || !closed);
  const list = [state, filters, text, sort.by, sort.down].join();
  const [, redraw] = useState(0);
  const kept = useRef<{ list: string; rows: Flow[] }>(undefined);
  let shown = rows;
  let waiting = 0;
  if (!paused && (reading || open) && kept.current?.list === list && kept.current.rows.length) {
    const current = new Map(rows.map((f) => [f.ID, f]));
    shown = kept.current.rows.map(
      (f) =>
        current.get(f.ID) ??
        // It left the "Open" list because it closed.
        (data && state === "active" && !f.Ended ? { ...f, Ended: Date.now() } : f),
    );
    const old = new Set(shown.map((f) => f.ID));
    waiting = rows.filter((f) => !old.has(f.ID)).length;
  }
  kept.current = { list, rows: shown };
  const picked = shown.find((f) => f.ID === open);
  useEffect(() => {
    if (open && data && !picked) inspect("");
  }, [open, data, picked]);
  const scope = [filters, text, state].join();
  const before = useRef(scope);
  useEffect(() => {
    if (before.current !== scope) more(100);
    before.current = scope;
  }, [scope, more]);
  const refresh = () => {
    kept.current = undefined;
    redraw((n) => n + 1);
    inspect("");
    window.scrollTo(0, 0);
    table.current?.scrollTo(0, 0);
  };

  if (node.Connections === "off")
    return (
      <>
        <header className="page-head">
          <h1>Connections</h1>
        </header>
        <Empty>
          Connection collection is off for this instance. An administrator can
          turn it on in <a href={link("Settings")}>Settings</a>.
        </Empty>
      </>
    );
  const head = { sort, toggle };
  const num = (id: Column) => (sort.by === id ? "num by" : "num");
  // In order of time, a heading per hour gives the eye a place to hold on to.
  // Hours with only a few connections each are put together by day.
  const byTime = sort.by === "started";
  const hours = new Set(shown.map((f) => Math.floor(f.Started / 3600_000))).size;
  const hourly = shown.length >= hours * 8;
  const sections: { at?: ReturnType<typeof stretch>; rows: Flow[]; first: number }[] = [];
  shown.forEach((f, i) => {
    const last = sections[sections.length - 1];
    if (last && (!last.at || (f.Started >= last.at.from && f.Started < last.at.to)))
      last.rows.push(f);
    else
      sections.push({
        at: byTime ? stretch(f.Started, hourly) : undefined,
        rows: [f],
        first: i,
      });
  });
  // An hour or a day: its name, and what its connections add up to.
  const summary = (id: Column, d: (typeof sections)[number], at: ReturnType<typeof stretch>) => {
    switch (id) {
      case "site":
        return (
          <th key={id} scope="rowgroup" className="site">
            <div>
              <span>
                {at.name} <span className="sub">{at.day}</span>
              </span>
              <Lane flows={d.rows} span={at} slices={hourly ? 60 : 48} />
            </div>
          </th>
        );
      case "device":
        return <td key={id} className="who">{count(d.rows.length, "connection")}</td>;
      case "up":
        return <td key={id} className="num up">{bytes(total(d.rows, "Up"))}</td>;
      case "down":
        return <td key={id} className="num down">{bytes(total(d.rows, "Down"))}</td>;
      case "started":
        return <td key={id} className="when" />;
      default:
        return <td key={id} className={id === "time" || id === "speed" ? "opt-2" : "opt-1"} />;
    }
  };
  const cell = (id: Column, f: Flow) => {
    switch (id) {
      case "site":
        return (
          <td key={id} className="site">
            <div>
              <SiteMark site={f.site} open={!f.Ended} />
              <button
                className="cover"
                aria-expanded={f.ID === open}
                onClick={() => inspect(f.ID === open ? "" : f.ID)}
              >
                {f.site || "Unknown"}
              </button>
              <span className="addr sub">
                {f.port && ":" + f.port} {f.Network.toUpperCase()}
              </span>
            </div>
          </td>
        );
      case "device":
        return <td key={id} className="who"><DeviceName ip={f.device} /></td>;
      case "rule":
        return <td key={id} className="opt-1"><RuleName rule={f.Rule} /></td>;
      case "route":
        return <td key={id} className="opt-1"><Route path={f.path} /></td>;
      case "up":
        return <td key={id} className={num(id) + (f.Up ? " up" : " up none")}>{bytes(f.Up)}</td>;
      case "down":
        return <td key={id} className={num(id) + (f.Down ? " down" : " down none")}>{bytes(f.Down)}</td>;
      case "speed": {
        const now = speedOf(f);
        return (
          <td key={id} className={num(id) + " speed opt-2" + (now ? "" : " none")}>
            {now ? (
              <>
                <span className="up">{speed(now[0])}</span>
                <span className="down">{speed(now[1])}</span>
              </>
            ) : (
              "–"
            )}
          </td>
        );
      }
      case "time":
        return <td key={id} className={num(id) + " opt-2"}>{lasted(f, now)}</td>;
      case "started":
        return (
          <td key={id} className={num(id) + " when"}>
            {byTime ? time(f.Started) : clock(f.Started)}
          </td>
        );
    }
  };
  return (
    <div className={picked ? "with-inspector" : undefined}>
      <div className="min-w-0">
        <header className="page-head">
          <div>
            <h1>Connections</h1>
            <p className="sub">
              {data
                ? `${count(rows.length, "connection")} · TX ${bytes(total(rows, "Up"))} · RX ${bytes(total(rows, "Down"))}`
                : "Loading…"}
              {paused
                ? ` · Paused at ${time(paused.at)}`
                : recorded
                  ? ` · Kept for ${count(node.RetentionDays, "day")}`
                  : " · Open only"}
            </p>
          </div>
          <div className="page-tools">
            <Button
              variant={paused ? "default" : "outline"}
              className="pause"
              title={paused ? "Show new connections again" : "Hold the list still. Routa keeps recording."}
              disabled={!data}
              onClick={() => (paused ? setPaused(undefined) : pause())}
            >
              {paused ? <Play /> : <Pause />}
              {paused ? "Resume" : "Pause"}
            </Button>
            {recorded && (
              <Segmented
                label="State"
                value={state}
                options={[
                  { value: "active", label: "Open" },
                  { value: "closed", label: "Closed" },
                  { value: "all", label: "All" },
                ]}
                onChange={setState}
              />
            )}
          </div>
        </header>
        <div className="toolbar">
          <SearchBox
            label="Search site, IP, outbound or rule"
            query={query}
            change={search}
          />
        </div>
        <div className="chips filters">
          {facets.map((by) => {
            const v = place.params.get(by);
            if (v !== null)
              return (
                <a key={by} href={set(by)} aria-label={`Remove filter ${facetName[by]} ${v}`}>
                  <span className="sub">{facetName[by]}</span>
                  <FilterValue by={by} value={v} />
                  <X size={13} aria-hidden />
                </a>
              );
            // Sites are found by searching. Without a history there are no dates.
            if (by === "site" || (by === "date" && !recorded)) return null;
            return (
              <Pick
                key={by}
                label={facetName[by]}
                options={choices(by)}
                name={(v) => (by === "device" && names[v]) || (by === "rule" ? brief(v).name : v) || "Unknown"}
                show={(v, others) => (
                  <>
                    <FilterValue by={by} value={v} />
                    {/* Two rules that look for the same differ in where they lead. */}
                    {by === "rule" &&
                      others.some((o) => o !== v && brief(o).name === brief(v).name) &&
                      target(v) && <span className="sub"> → {target(v)}</span>}
                  </>
                )}
                choose={(v) => {
                  if (v === "custom") return customize(true);
                  customize(false);
                  // Few of the open connections are from another day.
                  if (by === "date" && state === "active") setState("all");
                  location.hash = set(by, v);
                }}
              />
            );
          })}
          {chosen.length > 1 && <a className="clear" href={link("Connections")}>Clear all</a>}
        </div>
        {custom && !place.params.has("date") && (
          <DateRange
            cancel={() => customize(false)}
            choose={(v) => {
              customize(false);
              if (state === "active") setState("all");
              location.hash = set("date", v);
            }}
          />
        )}
        {paused && data!.length >= rowLimit && (
          <p className="notice">
            Filters look through the {data!.length.toLocaleString()} connections captured at{" "}
            {time(paused.at)}. Resume to reach older ones.
          </p>
        )}
        {!paused && data && data.length >= rowLimit && (
          <p className="notice">
            Showing {rowLimit.toLocaleString()} matches
            {state === "all" ? ": open ones first, then the newest closed" : ", newest first"}.
            Pick a date or search to reach older connections.
          </p>
        )}
        {error && data && (
          <p className="notice">Couldn’t refresh connections. Retrying…</p>
        )}
        <div className={waiting > 0 ? "table-wrap has-waiting" : "table-wrap"} ref={table}>
          {waiting > 0 && (
            <div className="waiting">
              <Button size="sm" onClick={refresh} aria-label={`Show ${count(waiting, "new connection")}`}>
                <ArrowUp />
                {waiting.toLocaleString()} new
              </Button>
            </div>
          )}
          <table className="grid-table connections">
            <thead>
              <tr>
                {order.map((id) => {
                  const { name, ...rest } = headings[id];
                  return (
                    <SortHead key={id} id={id} {...rest} {...handles(id, name)} {...head}>
                      {name}
                    </SortHead>
                  );
                })}
              </tr>
            </thead>
            {sections.filter((d) => d.first < limit).map((d) => (
              <tbody key={d.at?.from ?? "all"}>
                {d.at && (
                  <tr className="time-row">{order.map((id) => summary(id, d, d.at!))}</tr>
                )}
                {d.rows.slice(0, limit - d.first).map((f) => (
                  <tr key={f.ID} className={f.ID === open ? "picked" : undefined}>
                    {order.map((id) => cell(id, f))}
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
        {!shown.length && (
          <Empty>
            {error && !data
              ? "Couldn’t load connections. Retrying…"
              : !data
                ? "Loading connections…"
                : (state === "active" ? "No open connections" : "No connections") +
                  (chosen.length || text ? " match these filters" : "")}
          </Empty>
        )}
        {data && !shown.length && recorded && state !== "all" && (
          <div className="-mt-6 grid justify-items-center">
            <Button variant="outline" onClick={() => setState("all")}>
              {chosen.length || text ? "Search all connections" : "Show all connections"}
            </Button>
          </div>
        )}
        {shown.length > limit && (
          <Button variant="outline" className="mt-4" onClick={() => more(limit + 200)}>
            Show more of {shown.length.toLocaleString()}
          </Button>
        )}
      </div>
      {picked && (
        <Inspector
          key={picked.ID}
          flow={picked}
          rate={picked.Ended ? undefined : (speedOf(picked) ?? [0, 0])}
          node={node}
          now={now}
          close={() => inspect("")}
          any={() => recorded && setState("all")}
        />
      )}
    </div>
  );
}

function FilterValue({ by, value: v }: { by: Facet; value: string }) {
  if (by === "device") return <DeviceName ip={v} />;
  if (by === "rule") return <RuleName rule={v} />;
  if (by === "group") return v ? <GroupTag name={v} /> : "Unknown";
  if (by === "date") return v === "custom" ? "Custom range…" : periodName(v);
  if (by === "size") return sizeName(v);
  if (by === "network") return v.toUpperCase();
  return v || "Unknown";
}

function Pick({
  label,
  options,
  name,
  show,
  choose,
}: {
  label: string;
  options: string[];
  name: (v: string) => string; // to find it by typing
  show: (v: string, all: string[]) => ReactNode;
  choose: (v: string) => void;
}) {
  return (
    <Choose
      options={options.map((o) => ({
        value: o,
        text: name(o),
        label: <span className="truncate">{show(o, options)}</span>,
      }))}
      onChange={choose}
    >
      <Button
        variant="outline"
        aria-label={"Filter by " + label.toLowerCase()}
        disabled={!options.length}
      >
        {label}
        <ChevronDown className="text-ink-2" />
      </Button>
    </Choose>
  );
}

function DateRange({ choose, cancel }: { choose: (v: string) => void; cancel: () => void }) {
  const [error, fail] = useState("");
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return (
    <form
      className="date-range"
      onKeyDown={(e) => e.key === "Escape" && cancel()}
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const [from, to] = [String(form.get("from")), String(form.get("to"))];
        if (!from && !to) return fail("Enter a start or an end");
        if (from && to && to < from) return fail("The end is before the start");
        choose(from + "~" + to);
      }}
    >
      <label>
        From
        <Input type="datetime-local" name="from" defaultValue={today + "T00:00"} autoFocus />
      </label>
      <label>
        To
        <Input type="datetime-local" name="to" />
      </label>
      <Button>Apply</Button>
      <Button type="button" variant="outline" onClick={cancel}>
        Cancel
      </Button>
      <ErrorText error={error} />
    </form>
  );
}

// Reads top to bottom the way the request travelled.
// A connection as plain text, to paste into a ticket or a chat.
function describe(f: Flow, device?: string, now?: number) {
  // Local time with its offset, so it reads the same anywhere.
  const exact = (n: number) => `${bytes(n)} (${n.toLocaleString()} bytes)`;
  const at = (ms: number) => {
    const offset = -new Date(ms).getTimezoneOffset();
    const local = new Date(ms + offset * 60_000).toISOString();
    const zone = new Date(Math.abs(offset) * 60_000).toISOString().slice(11, 16);
    return `${local.slice(0, 10)} ${local.slice(11, 19)} ${offset < 0 ? "-" : "+"}${zone}`;
  };
  const rows = {
    Site: f.site || "Unknown",
    Destination: `${f.Destination} ${f.Network.toUpperCase()}`,
    Device: device ? `${device} (${f.device})` : f.device,
    Source: f.Source,
    App: f.App,
    Rule: f.Rule || "final",
    Route: f.path.join(" → ") || "Unknown",
    TX: exact(f.Up),
    RX: exact(f.Down),
    Opened: at(f.Started),
    Closed: f.Ended ? at(f.Ended) : now ? `Open at ${at(now)}` : "Still open",
    Lasted: lasted(f, now),
    ID: f.ID,
  };
  return Object.entries(rows)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

function Inspector({
  flow: f,
  rate,
  node,
  now,
  close,
  any,
}: {
  flow: Flow;
  rate?: [up: number, down: number]; // while it is open
  node: NodeInfo;
  now?: number; // when the list was paused
  close: () => void;
  any: () => void; // include closed connections in the list
}) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    panel.current?.focus({ preventScroll: true });
    // An open menu or dialog takes Escape first.
    const key = (e: KeyboardEvent) =>
      e.key === "Escape" && !e.defaultPrevented && close();
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      before?.focus?.({ preventScroll: true });
    };
    // Focus moves once per opened connection, not on every refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const names = useNames();
  const { state, copy } = useCopy();
  const only = (by: Facet, v: string) => link("Connections", { params: { [by]: v } });
  return (
    <aside className="inspector" ref={panel} tabIndex={-1} aria-label="Connection details">
      <header>
        <SiteMark site={f.site} open={!f.Ended} />
        <h2>
          <a href={link("Sites", { key: f.site })}>{f.site || "Unknown site"}</a>
        </h2>
        <Button
          variant="ghost"
          size={state === "failed" ? "default" : "icon"}
          title="Copy these details as text"
          onClick={() => copy(describe(f, names[f.device], now))}
        >
          {state === "copied" ? <Check className="text-good" /> : <Copy />}
          <span aria-live="polite" className={state === "failed" ? undefined : "sr-only"}>
            {state === "copied" ? "Copied" : state === "failed" ? "Couldn’t copy" : "Copy"}
          </span>
        </Button>
        <Button variant="ghost" size="icon" aria-label="Close details" onClick={close}>
          <X />
        </Button>
      </header>
      <div className="volume">
        <dl>
          <div>
            <dt><i className="up">↑</i> TX {rate && <span>{speed(rate[0])}</span>}</dt>
            <dd>
              {bytes(f.Up)}
              <small>{f.Up.toLocaleString()} bytes</small>
            </dd>
          </div>
          <div>
            <dt><i className="down">↓</i> RX {rate && <span>{speed(rate[1])}</span>}</dt>
            <dd>
              {bytes(f.Down)}
              <small>{f.Down.toLocaleString()} bytes</small>
            </dd>
          </div>
        </dl>
        <span className="split" aria-hidden>
          <i className="up" style={{ flexGrow: f.Up, minWidth: f.Up ? 2 : 0 }} />
          <i className="down" style={{ flexGrow: f.Down, minWidth: f.Down ? 2 : 0 }} />
        </span>
      </div>
      <ol className="hops">
        <li>
          <DeviceMark ip={f.device} />
          <span>Device</span>
          <a href={link("Devices", { key: f.device })}><DeviceName ip={f.device} both /></a>
          <small>Source port {splitAddress(f.Source)[1] || "unknown"}</small>
        </li>
        {f.App && (
          <li>
            <i className="mark"><AppWindow size={14} aria-hidden /></i>
            <span>App</span>
            <b>{f.App}</b>
          </li>
        )}
        <li>
          <i className="mark"><ListFilter size={14} aria-hidden /></i>
          <span>Rule</span>
          <RuleText rule={f.Rule} />
        </li>
        <li>
          <i className="mark"><Split size={14} aria-hidden /></i>
          <span>Route</span>
          <a className="path" href={only("route", f.Outbound)}>
            <Route path={f.path} all />
          </a>
        </li>
        <li>
          <i className="mark"><Server size={14} aria-hidden /></i>
          <span>Destination</span>
          <code>{f.Destination}</code> <span className="sub">{f.Network.toUpperCase()}</span>
        </li>
      </ol>
      <div className={f.Ended ? "lifespan" : "lifespan open"}>
        <p>
          <small>Opened</small>
          {date(f.Started)}
        </p>
        <span className="for">{lasted(f, now)}</span>
        <p>
          <small>{f.Ended ? "Closed" : now ? "Paused" : "Now"}</small>
          {f.Ended ? date(f.Ended) : now ? "Was open" : "Still open"}
        </p>
      </div>
      <div className="inspector-actions">
        <Button variant="outline" className="px-2" asChild>
          <a
            href={link("Connections", { params: { device: f.device, site: f.site } })}
            title="All connections from this device to this site"
            onClick={any}
          >
            Show similar
          </a>
        </Button>
        {!f.Ended && (
          <Command
            className="px-2 text-red hover:text-red"
            node={node}
            body={{ Action: "close", ID: f.ID }}
            confirm={{
              title: "Close this connection?",
              body: `This ends the connection to ${f.site}. The app may open a new one.`,
              action: "Close connection",
            }}
          >
            Close connection
          </Command>
        )}
      </div>
    </aside>
  );
}
