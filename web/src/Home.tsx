import { Coverage, NoConnections, RangePicker } from "./components/audit";
import { GroupShare, Paths, Rhythm } from "./components/charts";
import { useAudit } from "./data";
import { bytes, count } from "./format";
import { TrafficChart } from "./Spark";

export function Overview() {
  const { node, flows, range } = useAudit();
  const seconds = node.Traffic === "record" ? range : "60";
  const off = node.Connections === "off";
  return (
    <>
      <header className="page-head">
        <div>
          <h1>{node.Name}</h1>
          <p className="sub">
            <span className={node.Online ? "status" : "status off"}>
              {node.Online ? "Connected" : "Disconnected"}
            </span>
            {node.Version && " sing-box " + node.Version}
            {node.Online &&
              " · " + count(node.Status?.connectionsIn ?? 0, "open connection")}
            {node.Online && ` · ${bytes(node.Status?.memory ?? 0)} memory`}
          </p>
        </div>
        <RangePicker />
      </header>
      <section className="panel">
        <header className="section-head">
          <h2>Traffic</h2>
        </header>
        <TrafficChart node={node} seconds={seconds} />
      </section>
      {/* Below the first card: it may appear late, and must not push that down. */}
      <Coverage />
      {off && <NoConnections />}
      {flows.length > 0 && (
        <>
          <Paths />
          <div className="pair">
            <Rhythm />
            <section className="panel">
              <header className="section-head">
                <h2>Policy groups</h2>
              </header>
              <GroupShare />
            </section>
          </div>
        </>
      )}
    </>
  );
}
