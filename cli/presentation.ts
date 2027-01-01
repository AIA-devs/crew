import type { Parsed } from "./commands.ts";

type Body = Record<string, unknown>;
type Stdin = (label: string) => Promise<string>;

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Supply a JSON object.");
  }
}

export async function presentationInput(command: "draw" | "demo", parsed: Parsed, stdin: Stdin): Promise<Body> {
  const values = [...parsed.positional];
  const body: Body = {};
  const actions = ["clear", "erase", "focus", "close", "title"];
  const seen = parsed.flags;
  for (const [key, value] of seen) {
    if (key === "new") {
      body.new = true;
      if (values[0] && !/^(?:-$|\s*<|use$)/.test(values[0])) body.title = values.shift();
    } else if (key === "clear" || key === "close") body.op = key;
    else if (typeof value !== "string" || !value) throw new Error(`Supply a value for --${key}.`);
    else if (key === "erase") Object.assign(body, { op: key, ids: value.split(/[,\s]+/) });
    else if (key === "focus") Object.assign(body, { op: key, id: value === "off" ? null : value });
    else body[key === "on" ? "presentationId" : key] = value;
  }
  const [first, second, third] = values;
  if (command === "demo") {
    const count = first === "fill" ? 3 : ["click", "start", "scroll"].includes(first) ? 2 : 1;
    if (count !== values.length || !["list", "start", "click", "fill", "scroll", "back", "forward", "reload", "inspect", "pause", "resume", "stop"].includes(first)) throw new Error("See crew --help for demo commands.");
    return { ...body, op: first, target: second, value: third };
  }
  if (seen.has("title") && !body.new) body.op = "title";
  if (body.op) {
    if (values.length || body.as || body.new || actions.filter((key) => seen.has(key)).length > 1) throw new Error("Choose one drawing operation.");
    return body;
  }
  if (first === "use" && second && values.length <= 3) return { ...body, op: "use", key: second, params: third ? json(third === "-" ? await stdin("parameters") : third) : {} };
  if (first === "list" && !seen.size) return { op: "list", query: values.slice(1).join(" ") };
  if (first === "pull" && !seen.size && values.length === 2) return { op: "pull", server: second };
  if (first === "save" && !seen.size && values.length === 2) return { op: "save", definition: json(second === "-" ? await stdin("definition") : second) };
  if (values.length !== 1) throw new Error("Supply a single quoted SVG fragment, or - for stdin.");
  return { ...body, op: "add", svg: first === "-" ? await stdin("SVG") : first };
}
