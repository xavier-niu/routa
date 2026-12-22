// The AI models the agent can use, each with the user's own key.
export type Routing = { sort?: string; order?: string[]; ignore?: string[] };
export type Model = {
  id: string;
  preset: string;
  name: string;
  kind: string;
  base_url: string;
  model: string;
  routing?: Routing;
  has_key: boolean;
};
export type ModelList = { default: string; models: Model[]; private: boolean };

type Preset = {
  label: string;
  kind: "anthropic" | "openai";
  base_url: string;
  models: string[];
  note?: string;
  keyOptional?: boolean;
};
export const presets: Record<string, Preset> = {
  anthropic: {
    label: "Anthropic",
    kind: "anthropic",
    base_url: "",
    models: ["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5", "claude-fable-5-2"],
    note: "Get a key at platform.claude.com. Leave the base URL empty unless you use a gateway.",
  },
  openai: {
    label: "OpenAI",
    kind: "openai",
    base_url: "https://api.openai.com/v1",
    models: [],
    note: "Use a model that supports tool calling.",
  },
  deepseek: {
    label: "DeepSeek",
    kind: "openai",
    base_url: "https://api.deepseek.com/v1",
    models: ["deepseek-chat"],
  },
  openrouter: {
    label: "OpenRouter",
    kind: "openai",
    base_url: "https://openrouter.ai/api/v1",
    models: [],
    note: "Use a model that supports tools, written as vendor/model.",
  },
  qwen: {
    label: "Qwen",
    kind: "openai",
    base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    models: ["qwen-plus", "qwen-max", "qwen-turbo"],
  },
  moonshot: {
    label: "Moonshot",
    kind: "openai",
    base_url: "https://api.moonshot.cn/v1",
    models: [],
    note: "Kimi models. Accounts made outside China use https://api.moonshot.ai/v1.",
  },
  ollama: {
    label: "Ollama",
    kind: "openai",
    base_url: "http://localhost:11434/v1",
    models: [],
    keyOptional: true,
    note: "Runs on your own machine, no key needed. Use a model with tool support. If Routa runs in Docker, replace localhost with host.docker.internal.",
  },
  custom: {
    label: "Other",
    kind: "openai",
    base_url: "",
    models: [],
    keyOptional: true,
    note: "Any OpenAI-compatible API with tool calling.",
  },
};

export const serviceOf = (m: { preset: string }) =>
  presets[m.preset]?.label ?? "Other";
export const nameOf = (m: { name: string; preset: string; model: string }) =>
  m.name || `${serviceOf(m)}: ${m.model}`;
