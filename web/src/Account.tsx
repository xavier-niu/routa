import { Card } from "./components/ui/card";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { ask } from "./components/confirm";
import { ErrorText } from "./components/ErrorText";
import { Checkbox } from "./components/ui/checkbox";
import { NativeSelect } from "./components/ui/native-select";
import { useState, useEffect, useRef, type ReactNode, type FormEvent } from "react";
import {
  Check,
  ChevronDown,
  Database,
  KeyRound,
  LogOut,
  Plus,
  Server,
  ShieldCheck,
  SunMoon,
  Trash2,
  Users,
} from "lucide-react";
import {
  AdminAccess,
  request,
  usePoll,
  type Session,
  type User,
  type Fleet,
} from "./api";
import { Segmented } from "./components/controls";
import { useCopy } from "./clipboard";
import { loadDevices } from "./hooks";
import { Models } from "./Models";
import { bytes, count } from "./format";
import { getTheme, setTheme } from "./theme";
export function Auth({
  children,
  brand,
}: {
  children: (s: Session) => ReactNode;
  brand: ReactNode;
}) {
  const [session, set] = useState<Session>();
  const [mode, change] = useState("login");
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [pending, notice] = useState(false);
  const refresh = () =>
    request<Session>("session")
      .then((s) => {
        if (s.user.ID) loadDevices(s.devices);
        set(s);
        if (s.setup) change("register");
      })
      .catch((e) => fail(e.message));
  useEffect(() => {
    refresh();
    const out = () => {
      set((s) => (s ? { ...s, user: { ...s.user, ID: 0 } } : s));
      change("login");
      fail("");
      location.hash = "";
    };
    window.addEventListener("signed-out", out);
    return () => window.removeEventListener("signed-out", out);
  }, []);
  if (session?.user.ID)
    return (
      <AdminAccess.Provider value={session.user.Role === "admin"}>
        {children(session)}
      </AdminAccess.Provider>
    );
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    wait(true);
    fail("");
    notice(false);
    try {
      const u = await request<User>(
        mode,
        "POST",
        Object.fromEntries(new FormData(e.currentTarget)),
      );
      if (u.Role === "pending") {
        notice(true);
        change("login");
      } else {
        change("login");
        await refresh();
      }
    } catch (e) {
      fail(String((e as Error).message));
    } finally {
      wait(false);
    }
  }
  return (
    <div className="auth-page">
      <div className="card auth-card">
        {brand}
        {!session ? (
          <>
            {error ? (
              <>
                <ErrorText error={error} />
                <Button variant="outline" onClick={refresh}>
                  Retry
                </Button>
              </>
            ) : (
              <p>Loading…</p>
            )}
          </>
        ) : (
          <>
            <h1>
              {session.setup
                ? "Create administrator"
                : mode === "login"
                  ? "Sign in"
                  : "Create account"}
            </h1>
            <p className="my-2 text-ink-2">
              {session.setup
                ? "Use the one-time code in your server log. Then add your first sing-box instance."
                : mode === "register"
                  ? "An administrator will review your registration."
                  : session.demo
                    ? "This shared demo account can control any real sing-box instance you add."
                    : "Sign in to manage your sing-box instances."}
            </p>
            {pending && (
              <p className="notice">
                Registration submitted. Wait for administrator approval before
                signing in.
              </p>
            )}
            <form key={mode} className="fields mt-5" onSubmit={submit}>
              <label>
                Email
                <Input
                  name="Email"
                  type="email"
                  autoComplete="username"
                  defaultValue={
                    session.demo && mode === "login" ? "demo@admin.com" : ""
                  }
                  required
                />
              </label>
              <label>
                Password
                <Input
                  name="Password"
                  type="password"
                  minLength={mode === "register" ? 10 : 1}
                  defaultValue={session.demo && mode === "login" ? "admin" : ""}
                  required
                  autoComplete={
                    mode === "login" ? "current-password" : "new-password"
                  }
                />
              </label>
              {session.setup && (
                <label>
                  Setup code
                  <Input name="Code" type="password" required />
                </label>
              )}
              {mode === "register" && (
                <small>Use at least 10 characters.</small>
              )}
              <ErrorText error={error} />
              <Button disabled={busy} className=" justify-center">
                {busy
                  ? "Please wait…"
                  : mode === "login"
                    ? "Sign in"
                    : session.setup
                      ? "Create administrator"
                      : "Register"}
              </Button>
            </form>
            {!session.setup && (
              <button
                className="mt-4 w-full py-2 text-blue"
                onClick={() => {
                  change(mode === "login" ? "register" : "login");
                  fail("");
                  notice(false);
                }}
              >
                {mode === "login"
                  ? "Create an account"
                  : "Already registered? Sign in"}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
export function Logout({
  user,
  title = user.Email,
}: {
  user: User;
  title?: string;
}) {
  return (
    <button
      className="sign-out"
      title={title}
      aria-label="Sign out"
      onClick={async () => {
        try {
          await request("logout", "POST");
          window.dispatchEvent(new Event("signed-out"));
        } catch {
          ask({
            title: "Couldn’t sign out",
            body: "You are still signed in. Check your connection and try again.",
            action: "Close",
            tone: "default",
          });
        }
      }}
    >
      <LogOut size={16} className="shrink-0" />
      <span className="min-w-0 leading-tight">
        <span className="block whitespace-nowrap">Sign out</span>
        <span className="sub block truncate">
          {user.Email}
        </span>
      </span>
    </button>
  );
}
type Config = {
  id: string;
  name: string;
  address: string;
  tls: boolean;
  secret: string;
  connections: string;
  traffic: string;
  retention_days: number;
};
const endpoint = (v: Config) => (v.tls ? "https://" : "http://") + v.address;
const periods = [1, 7, 30, 180, 360];

// A new instance has no value yet; "days" is what the server would give it.
function InstanceForm({
  value: v,
  days,
  done,
  cancel,
}: {
  value?: Config;
  days: number;
  done: () => void;
  cancel: () => void;
}) {
  const [address, type] = useState(v ? endpoint(v) : "");
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const kept = v?.retention_days ?? days;
  const send = async (method: string, body?: object) => {
    wait(true);
    fail("");
    try {
      await request(v ? "manage/" + v.id : "manage", method, body);
      done();
    } catch (e) {
      fail((e as Error).message);
      wait(false);
    }
  };
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const keep = Number(form.get("retention_days"));
    if (
      v &&
      keep < kept &&
      !(await ask({
        title: `Keep only ${count(keep, "day")} of data?`,
        body: `Anything recorded for ${v.name} more than ${count(keep, "day")} ago is deleted now and can’t be restored.`,
        action: "Save and delete older data",
      }))
    )
      return;
    send(v ? "PUT" : "POST", {
      ...Object.fromEntries(form),
      tls: form.has("tls"),
      retention_days: keep,
    });
  }
  return (
    <form onSubmit={submit} className="fields">
      <label>
        Name
        <Input
          name="name"
          required
          autoFocus={!v}
          defaultValue={v?.name}
          maxLength={120}
          placeholder="Required"
        />
      </label>
      <label>
        gRPC endpoint
        <Input
          name="address"
          required
          value={address}
          onChange={(e) => type(e.target.value)}
          placeholder="https://us.example.com"
        />
      </label>
      <label>
        API secret
        <Input
          name="secret"
          type="password"
          autoComplete="new-password"
          required={!v}
          placeholder={v ? "Leave empty to keep existing secret" : ""}
        />
      </label>
      {!address.includes("://") && (
        <label className="check">
          <Checkbox name="tls" defaultChecked={v?.tls ?? true} />
          Use TLS for host:port
        </label>
      )}
      <small>
        HTTPS uses port 443 and verifies the certificate. HTTP uses port 9090.
        Specify a port to override either default. Use HTTP only inside a
        trusted tunnel. Re-enter the secret when changing endpoints.
      </small>
      <div className="options">
        <label>
          <span>
            Traffic
            <small>Live only keeps the last minute</small>
          </span>
          <NativeSelect className="w-36 shrink-0" name="traffic" defaultValue={v?.traffic ?? "record"}>
            <option value="record">Record</option>
            <option value="live">Live only</option>
          </NativeSelect>
        </label>
        <label>
          <span>
            Connections
            <small>Record to spot patterns over time</small>
          </span>
          <NativeSelect className="w-36 shrink-0" name="connections" defaultValue={v?.connections ?? "live"}>
            <option value="record">Record</option>
            <option value="live">Live only</option>
            <option value="off">Off</option>
          </NativeSelect>
        </label>
        <label>
          <span>
            Keep data for
            <small>Older records are deleted</small>
          </span>
          <NativeSelect className="w-36 shrink-0" name="retention_days" defaultValue={kept}>
            {/* config.json can set other lengths. */}
            {[...new Set([...periods, kept])]
              .sort((a, b) => a - b)
              .map((d) => (
                <option key={d} value={d}>
                  {count(d, "day")}
                </option>
              ))}
          </NativeSelect>
        </label>
      </div>
      <ErrorText error={error} />
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy}>Save instance</Button>
        <Button variant="outline" type="button" disabled={busy} onClick={cancel}>
          Cancel
        </Button>
        {v && (
          <Button
            variant="outline"
            type="button"
            disabled={busy}
            className="ml-auto text-red hover:text-red"
            onClick={async () => {
              if (
                await ask({
                  title: `Remove ${v.name}?`,
                  body: `Routa stops collecting from it and no longer shows its history. Anything older than ${count(days, "day")} is deleted within the hour, and the rest as it reaches that age.`,
                  action: "Remove instance",
                })
              )
                send("DELETE");
            }}
          >
            <Trash2 />
            Remove
          </Button>
        )}
      </div>
    </form>
  );
}

// Opens in place, under its own row.
function InstanceRow({
  value: v,
  days,
  online,
  refresh,
}: {
  value: Config;
  days: number;
  online?: boolean;
  refresh: () => Promise<void>;
}) {
  const [open, toggle] = useState(false);
  const row = useRef<HTMLButtonElement>(null);
  const close = () => {
    toggle(false);
    row.current?.focus();
  };
  const recorded = v.traffic === "record" || v.connections === "record";
  return (
    <div className="instance">
      <button
        ref={row}
        className="item-row"
        aria-expanded={open}
        onClick={() => toggle(!open)}
      >
        <i className={online ? "dot" : "dot idle"} />
        <span className="min-w-0 flex-1">
          <b className="block truncate font-medium">{v.name}</b>
          <small className="block truncate">
            {endpoint(v)} ·{" "}
            {v.connections === "record"
              ? "Recording connections"
              : v.connections === "off"
                ? "Connections off"
                : "Live connections"}
            {recorded && ` · Kept for ${count(v.retention_days, "day")}`}
          </small>
        </span>
        <ChevronDown size={16} className="text-ink-2" aria-hidden />
      </button>
      {open && (
        <InstanceForm
          value={v}
          days={days}
          cancel={close}
          done={async () => {
            await refresh();
            close();
          }}
        />
      )}
    </div>
  );
}

export function Instances({
  onboarding = false,
  days,
  fleet,
}: {
  onboarding?: boolean;
  days: number;
  fleet?: Fleet;
}) {
  const [list, set] = useState<Config[]>();
  const [saved, markSaved] = useState(false);
  const [adding, add] = useState(false);
  const [error, fail] = useState("");
  const refresh = () =>
    request<Config[]>("manage")
      .then((v) => {
        set(v);
        fail("");
      })
      .catch((e) => fail(e.message));
  useEffect(() => {
    if (!onboarding) refresh();
  }, [onboarding]);
  if (onboarding && saved)
    return <p role="status">Instance saved. Connecting to sing-box…</p>;
  const button = (
    <Button
      variant={onboarding ? "default" : "outline"}
      className={onboarding ? "mt-4" : undefined}
      onClick={() => add(true)}
    >
      <Plus />
      Add instance
    </Button>
  );
  const form = adding && (
    <InstanceForm
      days={days}
      cancel={() => add(false)}
      done={async () => {
        if (onboarding) return markSaved(true);
        await refresh();
        add(false);
      }}
    />
  );
  if (onboarding)
    return (
      <Card className="block-card">
        <h1 className="section-title">
          <Server size={18} />
          Connect your first sing-box instance
        </h1>
        <p>
          Enable the native gRPC API on your sing-box server. Add its address,
          port and API secret to start monitoring live traffic.
        </p>
        {form || button}
      </Card>
    );
  return (
    <Card className="block-card">
      <div className="between">
        <h2 className="section-title">
          <Server size={16} />
          Instances
        </h2>
        {!adding && button}
      </div>
      <ErrorText error={error} />
      {form && (
        <div className="instance">
          <h3>New instance</h3>
          {form}
        </div>
      )}
      {list?.length === 0 && !adding && (
        <p className="py-5 text-ink-2">Add an instance to start monitoring.</p>
      )}
      {list?.map((v) => (
        <InstanceRow
          key={v.id}
          value={v}
          days={days}
          online={fleet?.instances.find((n) => n.ID === v.id)?.Online}
          refresh={refresh}
        />
      ))}
    </Card>
  );
}
function Storage() {
  const { data, error } = usePoll<{ Bytes: number; Free: number }>("storage", 10_000);
  return (
    <Card className="block-card">
      <h2 className="section-title">
        <Database size={16} />
        Data
      </h2>
      <dl className="storage">
        <dt>Database size</dt>
        <dd>{data ? bytes(data.Bytes) : error ? "Unavailable" : "…"}</dd>
      </dl>
      <p>
        All instances, accounts and settings.
        {/* Worth explaining only once it is a visible share of the file. */}
        {data && data.Free > data.Bytes / 20 &&
          ` ${bytes(data.Free)} of this was freed by deleted data and is reused before the file grows.`}
      </p>
    </Card>
  );
}
function People({ user }: { user: User }) {
  const [users, set] = useState<User[]>([]);
  const [error, fail] = useState("");
  const refresh = () =>
    request<User[]>("users")
      .then(set)
      .catch((e) => fail(e.message));
  useEffect(() => {
    refresh();
  }, []);
  return (
    <Card className="block-card">
      <div className="between">
        <h2 className="section-title">
          <Users size={16} />
          Accounts
        </h2>
        <Button variant="outline" onClick={refresh}>
          Refresh
        </Button>
      </div>
      <p className="mt-1 text-xs text-ink-2">
        Viewers can read all instances. Admins can also change routes, instances
        and accounts.
      </p>
      <ErrorText error={error} />
      {users.map((v) => (
        <div key={v.ID} className="item-row">
          <div className="min-w-0 flex-1 break-all">
            {v.Email}
            <small className="block capitalize">{v.Role}</small>
          </div>
          {v.ID === user.ID ? (
            <span className="text-ink-2">You</span>
          ) : (
            <NativeSelect
              aria-label={"Role for " + v.Email}
              className="w-32 shrink-0"
              value={v.Role}
              onChange={async (e) => {
                const Role = e.target.value;
                if (
                  !(await ask({
                    title: `Set ${v.Email} to ${Role}?`,
                    body: "This signs them out and revokes their MCP tokens.",
                    action: "Change role",
                    tone: "default",
                  }))
                )
                  return;
                try {
                  await request("users", "POST", { ID: v.ID, Role });
                  refresh();
                } catch (e) {
                  fail((e as Error).message);
                }
              }}
            >
              {v.Role === "pending" && (
                <option disabled value="pending">
                  Pending
                </option>
              )}
              <option value="viewer">Viewer</option>
              <option value="admin">Admin</option>
              <option value="disabled">Disabled</option>
            </NativeSelect>
          )}
        </div>
      ))}
    </Card>
  );
}
function Appearance() {
  const [theme, choose] = useState(getTheme);
  return (
    <Card className="block-card appearance flex flex-row flex-wrap items-center justify-between gap-3">
      <h2 className="section-title">
        <SunMoon size={17} />
        Appearance
      </h2>
      <Segmented
        label="Appearance"
        value={theme}
        options={[
          { value: "system", label: "System" },
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" },
        ]}
        onChange={(t) => {
          setTheme(t);
          choose(t);
        }}
      />
    </Card>
  );
}
export function SettingsPage({
  session,
  fleet,
}: {
  session: Session;
  fleet?: Fleet;
}) {
  const admin = session.user.Role === "admin";
  return (
    <div className="settings">
      <Appearance />
      {admin && fleet && (
        <>
          <Instances fleet={fleet} days={fleet.days} />
          <Storage />
          <People user={session.user} />
        </>
      )}
      <Models demo={session.demo} />
      <MCP admin={admin} />
    </div>
  );
}

type Token = { ID: number; Created: number; Label: string; Write: boolean };
export function MCP({ admin }: { admin: boolean }) {
  const [tokens, set] = useState<Token[]>([]);
  const [secret, reveal] = useState("");
  const [error, fail] = useState("");
  const { state, copy } = useCopy();
  const refresh = () =>
    request<Token[]>("tokens")
      .then(set)
      .catch((e) => fail(e.message));
  useEffect(() => {
    refresh();
  }, []);
  const endpoint = location.origin + "/mcp";
  const create = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const values = new FormData(form);
    try {
      const res = await request<{ token: string }>("tokens", "POST", {
        Label: values.get("label"),
        Write: values.has("write"),
      });
      reveal(res.token);
      form.reset();
      refresh();
      fail("");
    } catch (e) {
      fail((e as Error).message);
    }
  };
  return (
    <>
      <Card className="block-card">
        <h2 className="section-title">
          <ShieldCheck size={17} />
          Connect an MCP client
        </h2>
        <p>
          Use Streamable HTTP with a bearer token. Read access includes all
          instances, traffic, connections, outbounds and recent logs.
        </p>
        <code className="snippet">{endpoint}</code>
        <details className="mt-3">
          <summary className="text-blue">Client configuration</summary>
          <pre className="snippet">
            {JSON.stringify(
              {
                mcpServers: {
                  routa: {
                    type: "http",
                    url: endpoint,
                    headers: { Authorization: "Bearer YOUR_TOKEN" },
                  },
                },
              },
              null,
              2,
            )}
          </pre>
          <p>For Codex, set ROUTA_TOKEN in the client environment.</p>
          <code className="snippet">
            codex mcp add routa --url {endpoint} --bearer-token-env-var
            ROUTA_TOKEN
          </code>
        </details>
      </Card>
      <Card className="block-card">
        <h2 className="section-title">
          <KeyRound size={16} />
          Access tokens
        </h2>
        <form className="fields" onSubmit={create}>
          <label>
            Token name
            <Input name="label" maxLength={80} placeholder="Laptop" required />
          </label>
          {admin && (
            <label className="check">
              <Checkbox name="write" />
              Allow switching outbounds, latency tests and closing connections
            </label>
          )}
          <Button className=" justify-self-start">
            <Plus size={15} />
            Create token
          </Button>
        </form>
        <ErrorText error={error} />
        {secret && (
          <div className="notice mt-4">
            <b>Save this token now. It is shown only once.</b>
            <code className="snippet">{secret}</code>
            <div className="mt-2 flex gap-2">
              <Button
                variant="outline"
               
                onClick={() => copy(secret)}
              >
                {state === "copied" && <Check size={12} />}
                {state === "copied"
                  ? "Copied"
                  : state === "failed"
                    ? "Select the token to copy it"
                    : "Copy"}
              </Button>
              <Button variant="ghost" onClick={() => reveal("")}>
                Dismiss
              </Button>
            </div>
          </div>
        )}
        {tokens.map((t) => (
          <div key={t.ID} className="item-row">
            <span className="min-w-0 flex-1 break-all">
              {t.Label}
              <small className="block">
                {t.Write ? "Control" : "Read only"} ·{" "}
                {new Date(t.Created * 1000).toLocaleDateString()}
              </small>
            </span>
            <Button
              variant="outline"
              className=" text-red"
              onClick={async () => {
                if (
                  await ask({
                    title: `Revoke ${t.Label}?`,
                    body: "Clients using this token lose access immediately.",
                    action: "Revoke token",
                  })
                )
                  try {
                    await request("tokens/" + t.ID, "DELETE");
                    reveal("");
                    refresh();
                  } catch (e) {
                    fail((e as Error).message);
                  }
              }}
            >
              Revoke
            </Button>
          </div>
        ))}
      </Card>
    </>
  );
}
