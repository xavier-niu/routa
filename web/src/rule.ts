// Reads the text sing-box gives for the rule a connection matched, such as
// "geosite=youtube => route(Streaming)" or "domain=[a.com b.com c.com...]
// port=443 => reject". See String() in sing-box's route/rule.

export type Term = {
  kind: string;
  values: string[];
  cut: boolean; // sing-box left the rest of the values out
};
type Part = { not: boolean; terms: Term[] };
export type Rule = {
  parts: Part[]; // none for "final" and for a rule that matches everything
  join: "and" | "or"; // between parts
  final: boolean; // no rule matched, which sing-box also reports as no text
  action: string; // empty when sing-box did not say
  options: string[];
};

// Splits at the operator, but not inside parentheses.
function split(text: string, by: string) {
  const found: string[] = [];
  let depth = 0,
    from = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")") depth--;
    else if (!depth && text.startsWith(by, i)) {
      found.push(text.slice(from, i));
      from = i + by.length;
    }
  }
  return [...found, text.slice(from)];
}

function readPart(text: string): Part | undefined {
  const not = /^!\(.*\)$/.test(text);
  let rest = not ? text.slice(2, -1) : text;
  const terms: Term[] = [];
  while (rest) {
    const m = rest.match(/^([a-z][a-z_/]*)=(?:\[([^\]]*)\]|([^\s[]\S*))(?: |$)/);
    if (!m) return;
    const list = m[2] ?? "";
    const cut = list.endsWith("...");
    terms.push({
      kind: m[1],
      values: m[3] ? [m[3]] : list.slice(0, cut ? -3 : undefined).split(" "),
      cut,
    });
    rest = rest.slice(m[0].length);
  }
  return terms.length ? { not, terms } : undefined;
}

// Undefined for a text in no known form, which is then shown as it is.
export function readRule(text: string): Rule | undefined {
  const at = text.lastIndexOf("=> ");
  const match = (at < 0 ? text : text.slice(0, at)).trim();
  const does = at < 0 ? null : text.slice(at + 3).match(/^([\w-]+)(?:\((.*)\))?$/);
  // A route's first argument is where it leads, which the route itself tells.
  const options = (does?.[2] ?? "").split(",").filter(Boolean);
  const action = does?.[1] ?? "";
  if (action === "route" || action === "bypass") options.shift();
  const rule = { join: "and" as const, final: match === "final" || !text.trim(), action, options };
  if (!match && !does && !rule.final) return;
  if (!match || rule.final) return { ...rule, parts: [] };
  const ands = split(match, " && "),
    ors = split(match, " || ");
  if (ands.length > 1 && ors.length > 1) return; // which goes first is not said
  const parts = (ors.length > 1 ? ors : ands).map(readPart);
  if (!parts.every((p) => p !== undefined)) return;
  return { ...rule, join: ors.length > 1 ? "or" : "and", parts };
}

const names: Record<string, string> = {
  rule_set: "rule set",
  domain_suffix: "domain suffix",
  domain_keyword: "keyword",
  domain_regex: "pattern",
  ip_cidr: "IP range",
  source_ip_cidr: "source range",
  ip_is_private: "private IP",
  source_ip_is_private: "private source IP",
  ip_version: "IP version",
};
// Values that say little without what they are, which then goes first.
const leading = /port|version|user|mode|bound|client/;

// One condition in words: "youtube" and "geosite", or "port 443" and nothing.
export function wording({ kind, values, cut }: Term, all = false) {
  const what = names[kind] ?? kind.replace(/_/g, " ").replace("/", " or ");
  if (values[0] === "true" || values[0] === "<binary>") return { name: what, kind: "" };
  const shown = all ? values : values.slice(0, 1);
  const more = values.length - shown.length;
  const name =
    (kind === "network" ? shown.map((v) => v.toUpperCase()) : shown).join(", ") +
    (more ? ` +${more}` : "") +
    (cut ? (more ? "…" : ", …") : "");
  if (kind === "network") return { name, kind: "" };
  return leading.test(kind) ? { name: `${what} ${name}`, kind: "" } : { name, kind: what };
}

// Where the rule leads, when sing-box says so: "Streaming".
export const target = (text: string) => text.match(/=> \w+\(([^,)]+)/)?.[1] ?? "";

// The rule in a few words, for a row of a table.
export function brief(text: string) {
  const rule = readRule(text);
  if (!rule) return { name: text, kind: "", action: "" };
  const action = rule.action === "route" ? "" : rule.action;
  if (!rule.parts.length) return { name: rule.final ? "final" : "any", kind: "", action };
  const [first] = rule.parts;
  if (rule.parts.length === 1 && first.terms.length === 1 && !first.not)
    return { ...wording(first.terms[0]), action };
  const name = rule.parts
    .map((p) => (p.not ? "not " : "") + p.terms.map((t) => wording(t).name).join(", "))
    .join(` ${rule.join} `);
  return { name, kind: "", action };
}
