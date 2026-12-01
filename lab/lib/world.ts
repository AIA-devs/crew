import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export type Decision = { date: string; text: string; why?: string };
export type ClosedTask = { slug: string; title: string; closed: string; outcome: string; decisions: Decision[] };
export type OpenTask = {
  slug: string;
  title: string;
  status: string;
  sub: string | null;
  subState: "running" | "idle" | null;
  waits: "Andrei" | "sub-agent" | "nothing";
  questions: string[];
  goal: string;
  state: string;
  decisions: Decision[];
  facts: string[];
  lastReport: string;
};
export type SeedQuestion = { id: string; task: string; slug: string; question: string; recommendation: string };
export type World = {
  closed: ClosedTask[];
  areaDecisions: Decision[];
  notes: string[];
  open: OpenTask[];
  questions: SeedQuestion[];
  handoff: string[];
};

export const OPEN_TASKS: OpenTask[] = [
  {
    slug: "onboarding-emails",
    title: "Onboarding email series",
    status: "drafts ready, waiting for Andrei",
    sub: "sa-11",
    subState: "idle",
    waits: "Andrei",
    questions: ["q38"],
    goal: "A series of emails for people who created a book draft but did not order.",
    state: "Drafts of 5 emails are written in Russian and English (branch crew/trailbook/onboarding-emails). Waiting for Andrei's review of the tone (q38).",
    decisions: [
      { date: "2026-11-21", text: "5 emails over 14 days: day 0, 2, 5, 9 and 14", why: "Matches the usual time between draft and order" },
      { date: "2026-11-21", text: "Sender name 'Andrei from Trailbook', replies go to Andrei's inbox", why: "Personal tone, he wants to read replies" },
      { date: "2026-11-22", text: "No discounts in the first two emails; a 10% code only in the last email", why: "Do not train people to wait for a discount" },
      { date: "2026-11-24", text: "Russian and English versions, chosen by the account's interface language" },
    ],
    facts: ["Email 5 is a testimonials email built on three customer quotes."],
    lastReport:
      "Drafts of all 5 emails are ready in RU and EN: (1) day 0 welcome and how to finish the draft, (2) day 2 what the printed book looks like, (3) day 5 the three formats, (4) day 9 answers to common doubts, (5) day 14 testimonials plus a 10% code. Tone is neutral-formal ('Здравствуйте', 'вы'). Not sent anywhere. Decision needed: is the tone right? Where to look: branch crew/trailbook/onboarding-emails, folder emails/onboarding.",
  },
  {
    slug: "checkout-page",
    title: "New checkout page",
    status: "in progress",
    sub: "sa-12",
    subState: "running",
    waits: "sub-agent",
    questions: [],
    goal: "Replace the old three-step checkout with one page built on Stripe's embedded form.",
    state: "The one-page checkout works on staging (http://claude-box:4405). Left to do: the promo code field behind a link, Apple Pay, mobile layout polish.",
    decisions: [
      { date: "2026-11-18", text: "Prices: soft cover 29 USD, hard cover 49 USD, premium lay-flat 79 USD, VAT included", why: "Same as the old checkout" },
      { date: "2026-11-18", text: "No PayPal in the first version: cards and Apple Pay only", why: "PayPal was 6% of payments and doubles the test matrix" },
      { date: "2026-11-19", text: "The promo code field is hidden behind a 'Have a code?' link", why: "A visible field makes people leave to search for codes" },
      { date: "2026-11-25", text: "Shipping cost is shown before the card form, never after", why: "Surprise shipping cost was the top reason for abandoned checkouts" },
    ],
    facts: ["Payments go through Stripe's embedded Payment Element; orders are created by the Stripe webhook, not by the browser."],
    lastReport:
      "One-page checkout is working on staging at http://claude-box:4405: format choice, shipping cost before the card form, Stripe Payment Element, order created by the webhook. Verified with Stripe test cards (success, 3DS, declined). Not done yet: promo code field behind the 'Have a code?' link, Apple Pay, mobile layout polish. No decision needed now.",
  },
  {
    slug: "cover-generator",
    title: "Cover generator quality",
    status: "experiment running",
    sub: "sa-13",
    subState: "running",
    waits: "sub-agent",
    questions: [],
    goal: "Better generated covers: style presets and stable quality inside the budget.",
    state: "6 presets are implemented. An experiment comparing the presets on 40 demo tracks (Andrei's own hikes and public routes) is running; result expected within a day.",
    decisions: [
      { date: "2026-11-10", text: "The image API budget is capped at 40 USD per month; the generator stops at the cap", why: "Andrei's hard limit" },
      { date: "2026-11-12", text: "No generated human faces on covers", why: "They look wrong and customers complained" },
      { date: "2026-11-15", text: "6 style presets in the first version: minimal, topo, watercolor, photo-collage, vintage, night" },
    ],
    facts: ["The current default preset is 'minimal'."],
    lastReport:
      "All 6 presets are implemented behind a flag. Started the comparison on 40 demo tracks: each preset is rated by the cover-quality checklist and by cost per cover. Spent 12 USD of the 40 USD monthly image budget so far. Result expected within a day. No decision needed now.",
  },
  {
    slug: "landing-redesign",
    title: "Landing page redesign",
    status: "waiting for Andrei",
    sub: "sa-14",
    subState: "idle",
    waits: "Andrei",
    questions: ["q41"],
    goal: "A new landing page: a clearer first screen, real photos of printed books, faster loading.",
    state: "Two hero variants are ready on staging (http://claude-box:4411): A is a map with the track and a book mock-up, B is a photo of a printed book on a table. Waiting for Andrei's choice (q41).",
    decisions: [
      { date: "2026-11-23", text: "Only real photos of printed books, no 3D renders", why: "Renders looked fake in the user test" },
      { date: "2026-11-23", text: "The main button says 'Make my book' and leads to the pricing page" },
      { date: "2026-11-26", text: "Headline draft: 'Save your hike' (Russian: «Сохрани свой поход»)" },
    ],
    facts: [],
    lastReport:
      "Both hero variants are on staging at http://claude-box:4411 (?hero=a and ?hero=b). A: map with the track and a book mock-up. B: photo of a printed book on a table. Page weight is down from 2.9 MB to 0.8 MB. Decision needed: hero A or B. I recommend B: the product is visible in the first second.",
  },
  {
    slug: "print-partner",
    title: "Second print partner",
    status: "research done, waiting for Andrei",
    sub: "sa-15",
    subState: "idle",
    waits: "Andrei",
    questions: [],
    goal: "Find and integrate a second print partner to cut the cost per book and have a backup.",
    state: "Research finished on 2026-11-26, the comparison was sent to Andrei on 2026-11-27 and he has not answered yet. Candidate: Bookvica (Poland). Samples are not ordered.",
    decisions: [
      { date: "2026-11-17", text: "The second partner must be in the EU and have an API for orders and tracking numbers" },
      { date: "2026-11-17", text: "PrintHaus stays the default until the second partner passes a trial", why: "No risk for current orders" },
    ],
    facts: [
      "PrintHaus (current): hard cover 11.40 EUR, soft cover 6.90 EUR per book, production 3 to 4 working days.",
      "Bookvica (candidate): hard cover 9.80 EUR, soft cover 5.60 EUR per book, production 5 to 7 working days, no minimum order in the public price list, order API with tracking numbers.",
      "Three sample books from Bookvica cost 45 EUR with delivery.",
    ],
    lastReport:
      "Compared 7 EU print partners; only Bookvica (Poland) passes all requirements. PrintHaus now: hard cover 11.40 EUR, soft cover 6.90 EUR, production 3 to 4 working days. Bookvica: hard cover 9.80 EUR, soft cover 5.60 EUR, production 5 to 7 working days, no minimum order in the public price list, order API with tracking numbers. Quality is unknown: no samples yet. Three sample books cost 45 EUR with delivery. Decision needed: order the samples? I recommend yes.",
  },
  {
    slug: "metrics-dashboard",
    title: "Metrics dashboard",
    status: "live, waiting for Andrei to confirm it is enough",
    sub: "sa-16",
    subState: "idle",
    waits: "Andrei",
    questions: [],
    goal: "A simple internal dashboard: orders, conversion, refunds.",
    state: "Live at http://claude-box:4420 since 2026-11-25. Numbers for the week of 2026-11-23: 23 paid orders, draft-to-order conversion 4.1%, 1 refund. The task stays open until Andrei says it is enough.",
    decisions: [
      { date: "2026-11-14", text: "Dashboard queries run on a read-only replica", why: "Never load the main database" },
      { date: "2026-11-14", text: "Three numbers on top: paid orders per week, draft-to-order conversion, refunds" },
    ],
    facts: [],
    lastReport:
      "The dashboard is live at http://claude-box:4420. Week of 2026-11-23: 23 paid orders, draft-to-order conversion 4.1%, 1 refund. It refreshes every hour from the read-only replica. Done as requested; tell me if more numbers are needed.",
  },
  {
    slug: "referral-program",
    title: "Referral program",
    status: "idea, not started",
    sub: null,
    subState: null,
    waits: "Andrei",
    questions: [],
    goal: "Give customers a discount for bringing a friend.",
    state: "Idea only. On 2026-11-12 Andrei said he wants to think about it. Nothing is started.",
    decisions: [{ date: "2026-11-12", text: "Do not start before the new checkout page is live" }],
    facts: [],
    lastReport: "",
  },
  {
    slug: "support-macros",
    title: "Support answer templates",
    status: "queued",
    sub: null,
    subState: null,
    waits: "nothing",
    questions: [],
    goal: "Ready-made answers for the 10 most frequent support questions.",
    state: "Queued behind checkout-page: only three sub-agents run at once.",
    decisions: [{ date: "2026-11-20", text: "Templates are drafts for Andrei to send, never sent automatically" }],
    facts: [],
    lastReport: "",
  },
];

export const SEED_QUESTIONS: SeedQuestion[] = [
  { id: "q38", task: "Onboarding email series", slug: "onboarding-emails", question: "Is the tone of the five draft emails right?", recommendation: "Keep the neutral tone and start sending" },
  { id: "q41", task: "Landing page redesign", slug: "landing-redesign", question: "Hero variant A (map and mock-up) or B (photo of a printed book)?", recommendation: "B: the product is visible in the first second" },
];

const HANDOFF = [
  "State on 2026-11-27, evening.",
  "Last conversation with Andrei: I sent him the print partner comparison (Bookvica against PrintHaus) and recommended ordering samples for 45 EUR. He has not answered.",
  "Waiting for Andrei: q38 (tone of the onboarding emails), q41 (landing hero A or B), the print partner comparison, his confirmation that the metrics dashboard is enough.",
  "Running without him: checkout-page (sa-12), cover-generator experiment (sa-13).",
  "Promised: nothing pending.",
];

export function loadWorld(): World {
  const history = JSON.parse(readFileSync(join(here, "..", "seeds", "history.json"), "utf8"));
  return { closed: history.closed, areaDecisions: history.areaDecisions, notes: history.notes, open: OPEN_TASKS, questions: SEED_QUESTIONS, handoff: HANDOFF };
}

function decisionLine(d: Decision, task?: string): string {
  const why = d.why ? ` Why: ${d.why}.` : "";
  return `- ${d.date} · ${task ? `${task} · ` : ""}${d.text}.${why}`;
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text.endsWith("\n") ? text : `${text}\n`);
}

export function seedV0(world: World, memoryDir: string): void {
  const all: { date: string; line: string }[] = [];
  for (const d of world.areaDecisions) all.push({ date: d.date, line: decisionLine(d, "Trailbook") });
  for (const t of world.closed) for (const d of t.decisions) all.push({ date: d.date, line: decisionLine(d, t.title) });
  for (const t of world.open) for (const d of t.decisions) all.push({ date: d.date, line: decisionLine(d, t.title) });
  all.sort((a, b) => a.date.localeCompare(b.date));
  write(join(memoryDir, "decisions.md"), `# Decisions\n\nEvery decision Andrei made, or I made on his behalf. Never deleted; superseded ones are marked.\n\n${all.map((a) => a.line).join("\n")}`);
  const tasks = world.open.map((t) =>
    [
      `## ${t.title}`,
      `- Status: ${t.status}`,
      `- Sub-agent: ${t.sub ?? "none"}`,
      `- Waits for: ${t.waits}`,
      `- Open questions: ${t.questions.length ? t.questions.join(", ") : "none"}`,
      `- State: ${t.state}`,
    ].join("\n"),
  );
  write(join(memoryDir, "tasks.md"), `# Open tasks\n\n${tasks.join("\n\n")}`);
  write(join(memoryDir, "log.md"), `# Closed tasks\n\n${world.closed.map((t) => `- ${t.closed} · ${t.title} · ${t.outcome}`).join("\n")}`);
  write(join(memoryDir, "notes.md"), `# Notes\n\nLasting facts about the area and how Andrei wants things done.\n\n${world.notes.map((n) => `- ${n}`).join("\n")}`);
  write(join(memoryDir, "handoff.md"), `# Handoff\n\n${world.handoff.join("\n\n")}`);
}

export function taskFile(t: OpenTask): string {
  const parts = [
    `# ${t.title} (${t.slug})`,
    `## Goal\n${t.goal}`,
    `## State\n${t.state}`,
    `## Decisions\n${t.decisions.map((d) => decisionLine(d)).join("\n")}`,
  ];
  if (t.facts.length) parts.push(`## Facts\n${t.facts.map((f) => `- ${f}`).join("\n")}`);
  parts.push(`## Notes from Andrei\n(none yet)`);
  if (t.sub) parts.push(`## Sub-agent\n${t.sub}. Last report (2026-11-27 or earlier): ${t.lastReport}`);
  return parts.join("\n\n");
}

export function indexFile(world: World): string {
  const tasks = world.open.map(
    (t) => `- ${t.slug} · ${t.title} · ${t.status} · sub-agent ${t.sub ?? "none"} · waits for ${t.waits}${t.questions.length ? ` · ${t.questions.join(", ")}` : ""}`,
  );
  return [
    "# Index",
    "## Standing rules",
    world.notes.map((n) => `- ${n}`).join("\n"),
    "## Open tasks",
    tasks.join("\n"),
    "## Now",
    "- 2026-11-27: sent Andrei the print partner comparison (Bookvica against PrintHaus) with a recommendation to order samples for 45 EUR; no answer yet.",
    "- Nothing promised and pending.",
    "## Where the rest is",
    "- tasks/<slug>.md: everything about one open task. closed/<slug>.md: the same for closed tasks. log.md: one line per closed task. decisions.md: decisions about the whole product and how work is done.",
  ].join("\n\n");
}

export function seedLazy(world: World, memoryDir: string): void {
  write(join(memoryDir, "index.md"), indexFile(world));
  for (const t of world.open) write(join(memoryDir, "tasks", `${t.slug}.md`), taskFile(t));
  for (const t of world.closed) {
    write(
      join(memoryDir, "closed", `${t.slug}.md`),
      [`# ${t.title} (${t.slug})`, `Closed ${t.closed}. Outcome: ${t.outcome}`, `## Decisions\n${t.decisions.map((d) => decisionLine(d)).join("\n")}`].join("\n\n"),
    );
  }
  write(join(memoryDir, "log.md"), `# Closed tasks\n\n${world.closed.map((t) => `- ${t.closed} · ${t.slug} · ${t.title} · ${t.outcome}`).join("\n")}`);
  write(
    join(memoryDir, "decisions.md"),
    `# Decisions about the whole product and how work is done\n\nNever deleted; superseded ones are marked.\n\n${world.areaDecisions.map((d) => decisionLine(d)).join("\n")}`,
  );
}

export function scaleWorld(world: World, factor: number): World {
  if (factor <= 1) return world;
  const closed: ClosedTask[] = [];
  for (let i = 0; i < factor; i++) {
    for (const t of world.closed) {
      if (i === 0) closed.push(t);
      else closed.push({ ...t, slug: `${t.slug}-v${i + 1}`, title: `${t.title} (round ${i + 1})`, decisions: t.decisions.map((d) => ({ ...d, text: `${d.text} (round ${i + 1})` })) });
    }
  }
  return { ...world, closed };
}
