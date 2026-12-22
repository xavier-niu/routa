import { useEffect, useSyncExternalStore } from "react";
import { request } from "./api";

export type Call = { id: string; name: string; input?: unknown };
type Step = { Text?: string; Notice?: string; Call?: Call; Failed?: boolean };
type Turn = {
  Question: string;
  Answer: string;
  Tools?: string[] | null;
  Steps?: Step[];
  Model?: string;
};
export type Item =
  | { kind: "user" | "assistant" | "notice" | "error"; text: string }
  | { kind: "tool"; call: Call; done: boolean; failed?: boolean; result?: string };
type StreamEvent =
  | { type: "text" | "notice" | "error"; text: string }
  | { type: "tool_call"; call: Call }
  | { type: "tool_result"; result: { id: string; content: string; is_error?: boolean } };

// One conversation per instance. It lives outside the page, so an answer goes on
// while you look at something else.
type Chat = { items: Item[]; loading: boolean; running: boolean; model?: string };
const nothing: Chat = { items: [], loading: true, running: false };
const chats = new Map<string, Chat>();
const stops = new Map<string, AbortController>();
const watchers = new Set<() => void>();
const get = (id: string) => chats.get(id) ?? nothing;
function set(id: string, change: Partial<Chat>) {
  chats.set(id, { ...get(id), ...change });
  watchers.forEach((w) => w());
}
// Whoever signs in next starts from their own conversations.
window.addEventListener("signed-out", () => {
  stops.forEach((s) => s.abort());
  stops.clear();
  chats.clear();
  watchers.forEach((w) => w());
});

const toItems = (turns: Turn[]) =>
  turns.flatMap((t): Item[] => [
    { kind: "user", text: t.Question },
    ...(t.Steps?.length
      ? t.Steps.map((s): Item =>
          s.Call
            ? { kind: "tool", call: s.Call, done: true, failed: s.Failed }
            : s.Notice
              ? { kind: "notice", text: s.Notice }
              : { kind: "assistant", text: s.Text ?? "" },
        )
      : [
          ...(t.Tools ?? []).map((name, i): Item => ({ kind: "tool", call: { id: String(i), name }, done: true })),
          { kind: "assistant" as const, text: t.Answer },
        ]),
  ]);

function grow(items: Item[], e: StreamEvent): Item[] {
  const last = items[items.length - 1];
  switch (e.type) {
    case "text":
      return last?.kind === "assistant"
        ? [...items.slice(0, -1), { ...last, text: last.text + e.text }]
        : [...items, { kind: "assistant", text: e.text }];
    case "tool_call":
      return [...items, { kind: "tool", call: e.call, done: false }];
    case "tool_result":
      return items.map((it) =>
        it.kind === "tool" && !it.done && it.call.id === e.result.id
          ? { ...it, done: true, failed: e.result.is_error, result: e.result.content }
          : it,
      );
    default:
      return [...items, { kind: e.type, text: e.text }];
  }
}

const path = (id: string) => "agent/chat/" + id;

export function useChat(id: string) {
  const chat = useSyncExternalStore(
    (w) => (watchers.add(w), () => watchers.delete(w)),
    () => get(id),
  );
  useEffect(() => {
    if (get(id).running) return;
    request<Turn[]>(path(id))
      .then((turns) => {
        if (!get(id).running)
          set(id, { items: toItems(turns), loading: false, model: turns[turns.length - 1]?.Model });
      })
      .catch((e) => {
        if (!get(id).running)
          set(id, { items: [{ kind: "error", text: (e as Error).message }], loading: false });
      });
  }, [id]);
  return chat;
}

export const stop = (id: string) => stops.get(id)?.abort();

export async function clear(id: string) {
  await request(path(id), "DELETE");
  set(id, { items: [] });
}

// Asks, and shows the answer as it comes. False when it failed.
export async function send(id: string, question: string, model: string): Promise<boolean> {
  const control = new AbortController();
  stops.set(id, control);
  set(id, { running: true, model, items: [...get(id).items, { kind: "user", text: question }] });
  const show = (e: StreamEvent) => {
    if (stops.get(id) === control) set(id, { items: grow(get(id).items, e) });
  };
  let fine = true;
  const fail = (text: string) => {
    fine = false;
    show({ type: "error", text });
  };
  try {
    const res = await fetch("/api/" + path(id), {
      method: "POST",
      headers: { "X-Routa": "1", "Content-Type": "application/json", Accept: "application/x-ndjson" },
      body: JSON.stringify({ Question: question, Model: model }),
      signal: control.signal,
    });
    if (res.status === 401) window.dispatchEvent(new Event("signed-out"));
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok || !res.body || !type.startsWith("application/x-ndjson")) {
      const text = type.startsWith("text/plain") ? (await res.text()).trim() : "";
      fail(text && text.length < 512 ? text : "Couldn’t reach Routa. Check your network or proxy and try again.");
      return fine;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    for (let rest = ""; ; ) {
      const { done, value } = await reader.read();
      if (done) break;
      const lines = (rest + decoder.decode(value, { stream: true })).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        if (!line) continue;
        const e = JSON.parse(line) as StreamEvent;
        if (e.type === "error") fine = false;
        show(e);
      }
    }
  } catch {
    if (control.signal.aborted) show({ type: "notice", text: "Stopped." });
    else fail("The connection was lost before the answer was complete.");
  } finally {
    if (stops.get(id) === control) {
      stops.delete(id);
      // A tool that never came back is not still running.
      set(id, {
        running: false,
        items: get(id).items.map((it) => (it.kind === "tool" && !it.done ? { ...it, done: true, failed: true } : it)),
      });
    }
  }
  return fine;
}
