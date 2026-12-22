import { ArrowUp, Check, ChevronDown, ChevronRight, Sparkles, Square, Trash2, X } from "lucide-react";
import { cn } from "cn";
import { useEffect, useMemo, useRef, useState } from "react";
import { request, type NodeInfo } from "./api";
import { Choose } from "./components/Choose";
import { ask as confirm } from "./components/confirm";
import { ErrorText } from "./components/ErrorText";
import { Card } from "./components/ui/card";
import { Spinner } from "./components/ui/spinner";
import { renderMarkdown } from "./markdown";
import { ModelForm } from "./Models";
import { nameOf, serviceOf, type ModelList } from "./presets";
import { link } from "./route";
import { clear, send, stop, useChat, type Item } from "./turns";

const tools: Record<string, [running: string, done: string]> = {
  list_instances: ["checking the instance", "checked the instance"],
  get_traffic: ["reading the traffic", "read the traffic"],
  list_outbounds: ["checking the outbounds", "checked the outbounds"],
  list_connections: ["looking up connections", "looked up connections"],
  get_logs: ["reading the logs", "read the logs"],
};
const suggestions = [
  "How is this instance doing?",
  "Show outbound latency",
  "How much traffic passed in the last minute?",
  "Show active connections",
];

const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// Text let out at a steady pace rather than in the bursts it arrives in: a
// share of what is waiting each frame, so it never falls far behind. Text that
// was already complete shows whole.
function useSmoothText(text: string, live: boolean) {
  const [shown, show] = useState(live && !still() ? 0 : text.length);
  const at = useRef(shown);
  const smooth = useRef(live);
  if (live) smooth.current = true;
  useEffect(() => {
    if (!smooth.current || still()) {
      at.current = text.length;
      show(text.length);
      return;
    }
    let frame = 0;
    const tick = () => {
      const goal = text.length;
      if (at.current >= goal) return;
      let next = Math.min(goal, at.current + Math.max(1, Math.ceil((goal - at.current) / 10)));
      // Never between the halves of an emoji.
      const c = text.charCodeAt(next - 1);
      if (c >= 0xd800 && c <= 0xdbff && next < goal) next++;
      at.current = next;
      show(next);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [text, live]);
  return text.slice(0, shown);
}

// The cursor goes inside the last block, right after the last word.
function withCaret(html: string) {
  const caret = '<span class="stream-caret" aria-hidden="true"></span>';
  const m = html.match(/((?:<\/[a-z0-9]+>\s*)+)$/i);
  return m ? html.slice(0, m.index) + caret + m[1] : html + caret;
}

function Reply({ text, live }: { text: string; live: boolean }) {
  const shown = useSmoothText(text, live);
  const html = useMemo(() => {
    const h = renderMarkdown(shown);
    return live ? withCaret(h) : h;
  }, [shown, live]);
  return <div className="prose-chat" dangerouslySetInnerHTML={{ __html: html }} />;
}

// A tool call as a small pill. It opens to what went in and what came back.
function ToolLine({ item }: { item: Extract<Item, { kind: "tool" }> }) {
  const [open, toggle] = useState(false);
  const { call, done, failed, result } = item;
  const [now, then] = tools[call.name] ?? ["running " + call.name, "ran " + call.name];
  let pretty = result ?? "";
  try {
    pretty = JSON.stringify(JSON.parse(pretty), null, 2);
  } catch {
    // Not JSON: shown as it is.
  }
  return (
    <div className="msg-in min-w-0">
      <button
        type="button"
        className={cn("pill soft small", failed && "danger")}
        aria-expanded={open}
        onClick={() => toggle(!open)}
      >
        {!done ? <Spinner className="size-3.5" /> : failed ? <X className="badge-pop" /> : <Check className="badge-pop" />}
        <span className={cn("truncate", !done && "shimmer-text")}>
          {!done ? now : failed ? then + ": failed" : then}
        </span>
        <ChevronRight className={cn("text-ink-2 transition-transform", open && "rotate-90")} />
      </button>
      {open && (
        <div className="tool-detail">
          <p className="text-ink-2"><code>{call.name}</code> through MCP</p>
          <div>
            <h3>Sent</h3>
            <pre>{JSON.stringify(call.input ?? {}, null, 2)}</pre>
          </div>
          {done && (
            <div>
              <h3>Returned</h3>
              {result === undefined ? (
                <p className="text-ink-2">Not kept. Only shown while the answer is new.</p>
              ) : (
                <pre>{pretty}</pre>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Message({ item, live }: { item: Item; live: boolean }) {
  switch (item.kind) {
    case "user":
      return <div className="question msg-in">{item.text}</div>;
    case "assistant":
      return <Reply text={item.text} live={live} />;
    case "tool":
      return <ToolLine item={item} />;
    case "notice":
      return <p className="text-[13px] text-ink-2">{item.text}</p>;
    case "error":
      return <p role="alert" className="failure msg-in">{item.text}</p>;
  }
}

export function Agent({ node, demo }: { node: NodeInfo; demo: boolean }) {
  const { items, loading, running, model } = useChat(node.ID);
  const [list, setList] = useState<ModelList>();
  const [picked, pick] = useState<string>();
  const [message, type] = useState("");
  const [error, fail] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    request<ModelList>("models").then(setList, (e) => fail(e.message));
  }, []);
  // Stays with the answer as it grows, unless the reader scrolled up.
  useEffect(() => {
    const pane = scroller.current!;
    const stay = () => {
      if (follow.current) pane.scrollTop = pane.scrollHeight;
    };
    stay();
    const watch = new ResizeObserver(stay);
    watch.observe(content.current!);
    watch.observe(pane);
    return () => watch.disconnect();
  }, []);

  // A conversation goes on with the model last picked for it, else the default.
  const chosen = list?.models.find((m) => m.id === (picked ?? model));
  const current = chosen ?? list?.models.find((m) => m.id === list.default);
  async function ask(question: string) {
    question = question.trim();
    if (running || !current || !question) return;
    type("");
    follow.current = true;
    if (!(await send(node.ID, question, demo ? "" : (chosen?.id ?? "")))) type((now) => now || question);
    // On a touch screen this would bring the keyboard back over the answer.
    if (window.matchMedia("(pointer: fine)").matches) field.current?.focus();
  }
  const last = items[items.length - 1];
  const thinking = running && (!last || last.kind === "user" || (last.kind === "tool" && last.done));
  const empty = !loading && !items.length;
  return (
    <div className="agent">
      <header className="page-head">
        <h1>Agent</h1>
        {items.length > 0 && (
          <button
            type="button"
            className="pill"
            disabled={running}
            onClick={async () => {
              const sure = await confirm({
                title: "Delete this conversation?",
                body: `Your questions and answers about ${node.Name} are removed.`,
                action: "Delete",
              });
              if (sure) clear(node.ID).catch((e) => fail(e.message));
            }}
          >
            <Trash2 aria-hidden /> Clear conversation
          </button>
        )}
      </header>
      <div
        ref={scroller}
        className="talk"
        onScroll={({ currentTarget: e }) => {
          follow.current = e.scrollHeight - e.scrollTop - e.clientHeight < 60;
        }}
      >
        <div ref={content}>
          {loading && !error && (
            <div role="status" aria-label="Loading" className="loading-in grid gap-4">
              <span className="skeleton ml-auto h-10 w-2/5 rounded-[18px]" />
              <span className="skeleton h-3.5 w-4/5" />
              <span className="skeleton h-3.5 w-3/5" />
              <span className="skeleton h-7 w-44 rounded-full" />
            </div>
          )}
          {list && !current && (
            <div className="settings">
              <Card className="block-card">
                <h2 className="section-title">Add an AI model</h2>
                <p>The agent answers questions about your instances with your own model. It can only read.</p>
                <ModelForm list={list} done={setList} />
              </Card>
            </div>
          )}
          {empty && current && (
            <div className="welcome">
              <span><Sparkles size={20} aria-hidden /></span>
              <h2>Ask about {node.Name}</h2>
              <p className="sub">
                {demo
                  ? "The demo agent answers locally, using live data from this instance."
                  : "Your model can read this instance’s traffic, connections and logs."}{" "}
                It cannot change anything.
              </p>
            </div>
          )}
          {items.map((it, i) => (
            <Message key={i} item={it} live={running && i === items.length - 1} />
          ))}
          {thinking && (
            <p className="msg-in flex items-center gap-2 text-[13.5px]" role="status">
              <span className="stream-caret !ml-0" aria-hidden />
              <span className="shimmer-text">Working</span>
            </p>
          )}
          <ErrorText error={error} />
        </div>
      </div>
      {current && (
        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            ask(message);
          }}
        >
          {empty && (
            <div className="mb-3 flex flex-wrap gap-2">
              {suggestions.map((q) => (
                <button key={q} type="button" className="pill" onClick={() => ask(q)}>
                  {q}
                </button>
              ))}
            </div>
          )}
          <div className="box">
            <textarea
              ref={field}
              rows={1}
              maxLength={6000}
              aria-label="Message"
              placeholder={"Ask about " + node.Name + "…"}
              value={message}
              onChange={(e) => type(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  ask(message);
                }
              }}
            />
            <div className="flex items-center gap-1.5 px-1">
              {demo ? (
                <span className="px-1.5 text-[12.5px] text-ink-2">{nameOf(current)}</span>
              ) : (
                <Choose
                  value={current.id}
                  onChange={pick}
                  options={list!.models.map((m) => ({
                    value: m.id,
                    text: nameOf(m),
                    label: (
                      <span className="grid min-w-0">
                        <span className="truncate">{nameOf(m)}</span>
                        {(m.name || m.id === list!.default) && (
                          <small className="truncate text-xs text-ink-2">
                            {[m.name && `${serviceOf(m)}: ${m.model}`, m.id === list!.default && "Default"]
                              .filter(Boolean)
                              .join(" · ")}
                          </small>
                        )}
                      </span>
                    ),
                  }))}
                  more={{ text: "Manage models", href: link("Settings") }}
                >
                  <button
                    type="button"
                    className="pill soft small text-ink-2"
                    aria-label={"Model: " + nameOf(current)}
                    disabled={running}
                  >
                    <span className="truncate">{nameOf(current)}</span>
                    <ChevronDown aria-hidden />
                  </button>
                </Choose>
              )}
              <span className="flex-1" />
              {running ? (
                <button type="button" className="round" aria-label="Stop" title="Stop" onClick={() => stop(node.ID)}>
                  <Square size={12} fill="currentColor" />
                </button>
              ) : (
                <button className="round" aria-label="Send" title="Send" disabled={!message.trim()}>
                  <ArrowUp size={16} />
                </button>
              )}
            </div>
          </div>
        </form>
      )}
    </div>
  );
}
