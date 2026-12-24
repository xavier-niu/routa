import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  Bot,
  ChevronsUpDown,
  Earth,
  Menu,
  MonitorSmartphone,
  PanelLeftClose,
  PanelLeftOpen,
  Radio,
  ScrollText,
  Settings,
  ShieldCheck,
  Split,
} from "lucide-react";
import { Auth, Instances, Logout, SettingsPage } from "./Account";
import { Activity } from "./Activity";
import { Agent } from "./Agent";
import { usePoll, type Fleet, type NodeInfo, type Session } from "./api";
import { Choose } from "./components/Choose";
import { ConfirmHost } from "./components/confirm";
import { Logo } from "./components/Logo";
import { Connections } from "./Connections";
import { AuditProvider } from "./data";
import { Overview } from "./Home";
import { useMedia, useStored } from "./hooks";
import { Logs, Outbounds } from "./Monitor";
import { useScrollMemory } from "./reading";
import { link, parse, useHash, type Page, type Place } from "./route";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "./components/ui/tooltip";
import "./style.css";
import { applyTheme, getTheme } from "./theme";

// What happened, then how the network is set up, then Routa itself.
const nav = [
  [
    { name: "Overview", icon: ShieldCheck },
    { name: "Connections", icon: Radio },
    { name: "Devices", icon: MonitorSmartphone },
    { name: "Sites", icon: Earth },
  ],
  [
    { name: "Outbounds", icon: Split },
    { name: "Logs", icon: ScrollText },
  ],
  [
    { name: "Agent", icon: Bot },
    { name: "Settings", icon: Settings },
  ],
] as const;

function Brand({ demo }: { demo?: boolean }) {
  return (
    <div className="brand">
      <Logo />
      <span>Routa</span>
      {demo && <small>Demo</small>}
    </div>
  );
}

// Names what is only an icon in the collapsed sidebar. Focus shows it for the
// keyboard alone, not when a click or a closing menu leaves focus behind.
function Hint({ text, children }: { text: string | false; children: ReactNode }) {
  return (
    <Tooltip disableHoverableContent>
      <TooltipTrigger
        asChild
        onFocus={(e) => {
          if (!e.target.matches(":focus-visible")) e.preventDefault();
        }}
      >
        <div>{children}</div>
      </TooltipTrigger>
      {text && <TooltipContent side="right">{text}</TooltipContent>}
    </Tooltip>
  );
}

function App({ session }: { session: Session }) {
  const admin = session.user.Role === "admin";
  const { data, error } = usePoll<Fleet>("instances", 1000);
  const [id, choose] = useStored("routa.instance", "");
  const selected =
    data?.instances.find((n) => n.ID === id) ?? data?.instances[0];
  const node = selected && error ? { ...selected, Online: false } : selected;
  const hash = useHash();
  const place = parse(hash);
  const { page } = place;
  const [menu, open] = useState(false);
  // On small screens the sidebar is a menu, which is always whole.
  const small = useMedia("(max-width: 960px)");
  const [sidebar, setSidebar] = useStored("routa.sidebar", "");
  const collapsed = !small && sidebar === "collapsed";
  const Toggle = collapsed ? PanelLeftOpen : PanelLeftClose;
  const where = page + "/" + (place.key ?? "");
  useScrollMemory(where, node?.ID);
  useEffect(() => open(false), [hash]);
  useEffect(() => {
    document.title = (place.key || page) + " · Routa";
  }, [where, node?.ID]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: KeyboardEvent) =>
      e.key === "Escape" && !e.defaultPrevented && open(false);
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [menu]);

  const item = ({ name, icon: Icon }: { name: Page; icon: typeof Radio }) => (
    <Hint key={name} text={collapsed && name}>
      <a href={link(name)} aria-current={page === name ? "page" : undefined}>
        <Icon size={17} strokeWidth={1.8} aria-hidden />
        <span>{name}</span>
      </a>
    </Hint>
  );
  const shell = (
    <div className="shell">
      <header className="topbar">
        <button
          aria-label={menu ? "Close menu" : "Open menu"}
          aria-expanded={menu}
          aria-controls="menu"
          onClick={() => open(!menu)}
        >
          <Menu size={20} strokeWidth={1.8} aria-hidden />
        </button>
        <Brand demo={data?.demo} />
      </header>
      <aside
        className={"rail" + (menu ? " open" : "") + (collapsed ? " collapsed" : "")}
      >
        <Brand demo={data?.demo} />
        {node && (
          <Hint
            text={
              collapsed && node.Name + (node.Online ? "" : " · Disconnected")
            }
          >
            <Choose
              value={node.ID}
              onChange={choose}
              options={(data?.instances ?? []).map((n) => ({
                value: n.ID,
                text: n.Name,
                label: (
                  <>
                    <i className={n.Online ? "dot" : "dot idle"} />
                    <span className="truncate">{n.Name}</span>
                    {!n.Online && <span className="sub">Disconnected</span>}
                  </>
                ),
              }))}
            >
              <button className="picker" aria-label={"Instance: " + node.Name}>
                <i
                  className={node.Online ? "dot" : "dot idle"}
                  title={
                    collapsed ? undefined : node.Online ? "Connected" : "Disconnected"
                  }
                />
                <span className="truncate">{node.Name}</span>
                <ChevronsUpDown size={14} aria-hidden />
              </button>
            </Choose>
          </Hint>
        )}
        <nav id="menu" aria-label="Pages">
          {nav.map((group, i) => (
            <div key={i}>{group.map(item)}</div>
          ))}
        </nav>
        <div className="rail-foot">
          {!small && (
            <Hint text={collapsed && "Expand sidebar"}>
              <button
                aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                aria-expanded={!collapsed}
                onClick={() => setSidebar(collapsed ? "" : "collapsed")}
              >
                <Toggle size={17} strokeWidth={1.8} aria-hidden />
                <span>Collapse</span>
              </button>
            </Hint>
          )}
          <Hint text={collapsed && "Sign out " + session.user.Email}>
            <Logout user={session.user} title={collapsed ? "" : undefined} />
          </Hint>
        </div>
      </aside>
      {menu && (
        <button
          className="scrim"
          aria-label="Close menu"
          onClick={() => open(false)}
        />
      )}
      <main>
        <div key={where} className="workspace">
          {error && (
            <p role="alert" className="notice">
              Lost the connection to Routa. Retrying…
            </p>
          )}
          {page === "Settings" ? (
            <>
              <header className="page-head">
                <h1>Settings</h1>
              </header>
              <SettingsPage session={session} fleet={data} />
            </>
          ) : data && !node ? (
            <div className="settings">
              {admin ? (
                <Instances onboarding days={data.days} />
              ) : (
                <section className="card block-card">
                  <h1 className="section-title">No instances yet</h1>
                  <p>Ask an administrator to connect a sing-box instance.</p>
                </section>
              )}
            </div>
          ) : !node || !data ? (
            <p className="empty">Connecting to Routa…</p>
          ) : (
            <>
              <Problems node={node} />
              <View
                key={node.ID}
                node={node}
                place={place}
                demo={session.demo}
              />
            </>
          )}
        </div>
      </main>
    </div>
  );
  return node && data ? (
    <AuditProvider node={node}>
      {shell}
    </AuditProvider>
  ) : (
    shell
  );
}

function Problems({ node }: { node: NodeInfo }) {
  const errors = Object.entries(node.Errors);
  if (errors.some(([, reason]) => reason === "ConnectionRefused"))
    return (
      <p className="notice" role="status">
        The sing-box gRPC endpoint refused the connection. Check the API listen
        address and port. Routa will retry automatically.
      </p>
    );
  return errors.map(([key, reason]) => (
    <p key={key} className="notice" role="status">
      {key} · {reason} · Retrying…
    </p>
  ));
}

function View({
  node,
  place,
  demo,
}: {
  node: NodeInfo;
  place: Place;
  demo: boolean;
}) {
  switch (place.page) {
    case "Connections":
      return <Connections node={node} place={place} />;
    case "Devices":
    case "Sites":
      return <Activity kind={place.page} place={place} />;
    case "Outbounds":
      return <Outbounds node={node} />;
    case "Logs":
      return <Logs node={node} />;
    case "Agent":
      return <Agent node={node} demo={demo} />;
    default:
      return <Overview />;
  }
}
applyTheme(getTheme());
createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <Auth brand={<Brand />}>{(s) => <App session={s} />}</Auth>
    <ConfirmHost />
  </TooltipProvider>,
);
