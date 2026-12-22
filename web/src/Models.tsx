import { useEffect, useRef, useState, type FormEvent } from "react";
import { Bot, ChevronDown, Plus, Trash2 } from "lucide-react";
import { request } from "./api";
import { ask } from "./components/confirm";
import { ErrorText } from "./components/ErrorText";
import { Button } from "./components/ui/button";
import { Card } from "./components/ui/card";
import { Input } from "./components/ui/input";
import { NativeSelect } from "./components/ui/native-select";
import { nameOf, presets, serviceOf, type Model, type ModelList } from "./presets";

const slugs = (text: string) => text.split(/[,\s]+/).filter(Boolean);

export function ModelForm({
  value: v,
  list,
  done,
  cancel,
}: {
  value?: Model;
  list: ModelList;
  done: (list: ModelList) => void;
  cancel?: () => void;
}) {
  const [preset, setPreset] = useState(v?.preset ?? "anthropic");
  const p = presets[preset] ?? presets.custom;
  const [model, setModel] = useState(v?.model ?? p.models[0] ?? "");
  const [base, setBase] = useState(v?.base_url ?? p.base_url);
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  // The saved key stays with the address it was given for.
  const plain = (url: string) => url.trim().replace(/\/+$/, "");
  const kept = !!v?.has_key && p.kind === v.kind && plain(base) === plain(v.base_url);
  const openRouter = p.kind === "openai" && base.includes("openrouter.ai");
  const local = /^http:/i.test(base.trim());

  function choose(id: string) {
    // Back to the provider it was saved with: its saved setup again.
    const saved = v?.preset === id ? v : undefined;
    setPreset(id);
    setModel(saved?.model ?? presets[id].models[0] ?? "");
    setBase(saved?.base_url ?? presets[id].base_url);
  }
  async function run(path: string, method: string, body: object = {}) {
    wait(true);
    fail("");
    try {
      done(await request<ModelList>(path, method, body));
    } catch (e) {
      fail((e as Error).message);
      wait(false);
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    run(v ? "models/" + v.id : "models", v ? "PUT" : "POST", {
      preset,
      kind: p.kind,
      model,
      base_url: base,
      name: text("name"),
      // Left out: keep the saved key.
      api_key: text("key") || (kept ? undefined : ""),
      routing: openRouter
        ? { sort: text("sort"), order: slugs(text("order")), ignore: slugs(text("ignore")) }
        : undefined,
    });
  }
  return (
    <form onSubmit={submit} className="fields">
      <fieldset className="providers">
        <legend>Provider</legend>
        {Object.entries(presets).map(([id, { label }]) => (
          <label key={id}>
            <input
              type="radio"
              name="preset"
              value={id}
              checked={preset === id}
              onChange={() => choose(id)}
            />
            {label}
          </label>
        ))}
      </fieldset>
      {p.note && <small>{p.note}</small>}
      {local && !list.private && (
        <p className="notice">
          Plain HTTP and private addresses need an admin account and
          ROUTA_ALLOW_PRIVATE_MODELS=1 on the server.
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <label>
          Model
          <Input
            required
            name="model"
            maxLength={180}
            autoComplete="off"
            list={p.models.length ? "models-" + preset : undefined}
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder={openRouter ? "vendor/model" : "Model ID"}
          />
          <datalist id={"models-" + preset}>
            {p.models.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </label>
        <label>
          API key
          <Input
            type="password"
            autoComplete="new-password"
            name="key"
            required={!kept && !p.keyOptional}
            placeholder={
              kept
                ? "Leave empty to keep the saved key"
                : p.keyOptional
                  ? "Optional"
                  : "Paste your key"
            }
          />
        </label>
        <label>
          Base URL
          <Input
            type="url"
            name="base"
            required={preset === "custom"}
            value={base}
            onChange={(e) => setBase(e.target.value)}
            placeholder={
              p.kind === "anthropic"
                ? "https://api.anthropic.com"
                : p.base_url || "https://…/v1"
            }
          />
        </label>
        <label>
          Name
          <Input
            name="name"
            maxLength={60}
            autoComplete="off"
            defaultValue={v?.name}
            placeholder={model.trim() ? nameOf({ name: "", preset, model: model.trim() }) : "Optional"}
          />
        </label>
        {openRouter && (
          <>
            <label>
              Provider routing
              <NativeSelect name="sort" defaultValue={v?.routing?.sort ?? ""}>
                <option value="">Balanced</option>
                <option value="price">Lowest price</option>
                <option value="throughput">Fastest output</option>
                <option value="latency">Quickest to start</option>
              </NativeSelect>
            </label>
            <label>
              Try first
              <Input
                name="order"
                autoComplete="off"
                defaultValue={v?.routing?.order?.join(", ")}
                placeholder="deepinfra, novita"
              />
            </label>
            <label>
              Never use
              <Input
                name="ignore"
                autoComplete="off"
                defaultValue={v?.routing?.ignore?.join(", ")}
                placeholder="Optional"
              />
            </label>
          </>
        )}
      </div>
      <small>
        The key is stored encrypted on this server. Your questions and the
        monitoring data they need are sent to this provider.
      </small>
      <ErrorText error={error} />
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy}>Save model</Button>
        {cancel && (
          <Button variant="outline" type="button" disabled={busy} onClick={cancel}>
            Cancel
          </Button>
        )}
        {v && list.default !== v.id && (
          <Button
            variant="outline"
            type="button"
            disabled={busy}
            onClick={() => run(`models/${v.id}/default`, "POST")}
          >
            Make default
          </Button>
        )}
        {v && (
          <Button
            variant="outline"
            type="button"
            disabled={busy}
            className="ml-auto text-red hover:text-red"
            onClick={async () => {
              if (
                await ask({
                  title: `Remove ${nameOf(v)}?`,
                  body:
                    (v.has_key ? "Its API key is deleted too. " : "") +
                    (list.default === v.id && list.models.length > 1
                      ? "The first model left becomes the default."
                      : ""),
                  action: "Remove model",
                })
              )
                run("models/" + v.id, "DELETE");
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

// Opens in place, under its own row, like an instance.
function ModelRow({
  value: v,
  list,
  set,
}: {
  value: Model;
  list: ModelList;
  set: (list: ModelList) => void;
}) {
  const [open, toggle] = useState(false);
  const row = useRef<HTMLButtonElement>(null);
  const close = () => {
    toggle(false);
    row.current?.focus();
  };
  return (
    <div className="instance">
      <button
        ref={row}
        className="item-row"
        aria-expanded={open}
        onClick={() => toggle(!open)}
      >
        <span className="min-w-0 flex-1">
          <b className="block truncate font-medium">{nameOf(v)}</b>
          <small className="block truncate">
            {[v.name && `${serviceOf(v)}: ${v.model}`, v.has_key ? "Key saved" : "No key"]
              .filter(Boolean)
              .join(" · ")}
          </small>
        </span>
        {list.default === v.id && <span className="default-tag">Default</span>}
        <ChevronDown size={16} className="text-ink-2" aria-hidden />
      </button>
      {open && (
        <ModelForm
          value={v}
          list={list}
          cancel={close}
          done={(next) => {
            set(next);
            close();
          }}
        />
      )}
    </div>
  );
}

export function Models({ demo }: { demo: boolean }) {
  const [list, set] = useState<ModelList>();
  const [adding, add] = useState(false);
  const [error, fail] = useState("");
  useEffect(() => {
    if (!demo)
      request<ModelList>("models")
        .then(set)
        .catch((e) => fail(e.message));
  }, [demo]);
  return (
    <Card className="block-card">
      <div className="between">
        <h2 className="section-title">
          <Bot size={17} />
          AI models
        </h2>
        {list && !adding && (
          <Button
            variant="outline"
            disabled={list.models.length >= 20}
            onClick={() => add(true)}
          >
            <Plus />
            Add model
          </Button>
        )}
      </div>
      <p>
        {demo
          ? "The demo answers with an offline model. Run Routa without demo mode to add your own."
          : "Used by the agent, only for your account. Pick another one at any time while chatting."}
      </p>
      <ErrorText error={error} />
      {adding && list && (
        <div className="instance">
          <h3>New model</h3>
          <ModelForm
            list={list}
            cancel={() => add(false)}
            done={(next) => {
              set(next);
              add(false);
            }}
          />
        </div>
      )}
      {list?.models.map((m) => (
        <ModelRow key={m.id} value={m} list={list} set={set} />
      ))}
    </Card>
  );
}
