import { useContext, useState } from "react";
import { Check, LoaderCircle, Pause, Play, RefreshCw } from "lucide-react";
import { AdminAccess, control, usePoll, type Group, type NodeInfo } from "./api";
import {
  Command,
  Empty,
  Latency,
  SearchBox,
  Segmented,
} from "./components/controls";
import { GroupTag } from "./components/marks";
import { Button } from "./components/ui/button";
import { count } from "./format";
import { placeOf } from "./region";
import { link } from "./route";

// A tile switches its group to that outbound, when the group allows it.
function Tile({
  node,
  group,
  item,
}: {
  node: NodeInfo;
  group: Group;
  item: NonNullable<Group["items"]>[number];
}) {
  const admin = useContext(AdminAccess);
  const [state, set] = useState("");
  const selected = item.tag === group.selected;
  const about = [item.tag, placeOf(item.tag), item.type].filter(Boolean).join(" · ");
  const body = (
    <>
      <span className="line">
        <span className="name">{item.tag}</span>
        {selected && <Check size={15} className="check" role="img" aria-label="Active" />}
      </span>
      <span className="line sub">
        <span className="type">{item.type}</span>
        {state === "Working" ? (
          <LoaderCircle size={14} className="animate-spin" aria-label="Switching" />
        ) : (
          state || <Latency ms={item.urlTestDelay} />
        )}
      </span>
    </>
  );
  if (!admin || !group.selectable || selected)
    return (
      <div className={selected ? "tile selected" : "tile"} title={about}>
        {body}
      </div>
    );
  return (
    <button
      className="tile"
      title={`Switch ${group.tag} to ${about}`}
      disabled={!node.Online || !!state}
      onClick={async () => {
        set("Working");
        try {
          await control(node.ID, {
            Action: "select",
            Group: group.tag,
            Outbound: item.tag,
          });
          set("Done");
        } catch {
          set("Failed");
        }
        setTimeout(() => set(""), 1800);
      }}
    >
      {body}
    </button>
  );
}

export function Outbounds({ node }: { node: NodeInfo }) {
  const { data, error } = usePoll<Group[] | null>(node.ID + "/groups");
  const [q, search] = useState("");
  const [sort, order] = useState("default");
  return (
    <>
      <header className="page-head">
        <h1>Outbounds</h1>
      </header>
      <div className="toolbar">
        <SearchBox label="Find an outbound" query={q} change={search} />
        <Segmented
          label="Order"
          options={[
            { value: "default", label: "Default" },
            { value: "latency", label: "Fastest first" },
          ]}
          value={sort}
          onChange={order}
        />
      </div>
      {data?.map((g) => {
        const items = (g.items ?? []).filter((i) =>
          (i.tag + " " + i.type + " " + (placeOf(i.tag) ?? ""))
            .toLowerCase()
            .includes(q.trim().toLowerCase()),
        );
        if (sort === "latency")
          items.sort(
            (a, b) =>
              (a.urlTestDelay || Infinity) - (b.urlTestDelay || Infinity),
          );
        return (
          <section key={g.tag} className="group-card">
            <div className="section-head">
              <h2>
                <a href={link("Connections", { params: { group: g.tag } })} title={"Connections through " + g.tag}>
                  <GroupTag name={g.tag} />
                </a>
              </h2>
              <span className="sub">
                {g.type} · {count(items.length, "outbound")}
              </span>
              <Command node={node} body={{ Action: "test", Group: g.tag }}>
                <RefreshCw size={13} />
                <span>
                  Test<span className="max-sm:hidden"> latency</span>
                </span>
              </Command>
            </div>
            <div className="tiles">
              {items.map((item) => (
                <Tile key={item.tag} node={node} group={g} item={item} />
              ))}
            </div>
            {!items.length && <Empty>No matching outbounds</Empty>}
          </section>
        );
      })}
      {!data?.length && (
        <Empty>
          {error
            ? "Unable to load groups"
            : data === undefined
              ? "Loading…"
              : "No outbound groups available"}
        </Empty>
      )}
    </>
  );
}

type Message = { Level: string; Text: string };
const levels = ["ERROR", "WARN", "INFO", "DEBUG"];
export function Logs({ node }: { node: NodeInfo }) {
  const [q, search] = useState("");
  const [level, only] = useState("");
  const [paused, pause] = useState(false);
  const { data, error } = usePoll<Message[]>(node.ID + "/logs", 2000, paused);
  const lines = data
    ?.map((m) => ({ ...m, Text: m.Text.replace(/\x1b\[[0-9;]*m/g, "") }))
    .filter(
      (m) =>
        (!level || m.Level === level) &&
        m.Text.toLowerCase().includes(q.trim().toLowerCase()),
    )
    .reverse();
  return (
    <>
      <header className="page-head">
        <h1>Logs</h1>
        <Button
          variant="outline"
          onClick={() => pause(!paused)}
          disabled={data === undefined}
        >
          {paused ? <Play size={13} /> : <Pause size={13} />}
          {paused ? "Resume" : "Pause"}
        </Button>
      </header>
      <div className="toolbar">
        <SearchBox label="Filter messages" query={q} change={search} />
        <Segmented
          label="Level"
          value={level}
          options={[
            { value: "", label: "All" },
            ...levels.map((l) => ({
              value: l,
              label: l[0] + l.slice(1).toLowerCase(),
            })),
          ]}
          onChange={only}
        />
      </div>
      <div className="log">
        {lines?.map((m, i) => (
          <div key={i} data-level={m.Level}>
            <span>{m.Level}</span>
            <code>{m.Text}</code>
          </div>
        ))}
      </div>
      {!lines?.length && (
        <Empty>
          {error
            ? "Couldn’t load logs. Retrying…"
            : data
              ? "No messages match"
              : "Loading logs…"}
        </Empty>
      )}
    </>
  );
}
