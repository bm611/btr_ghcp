import { mkdir, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Each bot is a file here: its settings and its conversation. Edit one to change a bot.
 * Read when called, so tests can point `BTR_HOME` elsewhere after this module loads.
 */
export const botsDir = () => join(process.env.BTR_HOME ?? join(homedir(), ".btr"), "bots");

/** A bot's own knowledge folder: every text file in it is given to the bot. */
export const knowledgeDir = (id: string) => join(botsDir(), "knowledge", id);

export type BotMessage = {
  role: "user" | "bot" | "notice";
  text: string;
  /** Milliseconds since the epoch. */
  ts: number;
};

export type Bot = {
  id: string;
  name: string;
  /** The sidebar section it is listed under. */
  group: string;
  /** Its avatar's color, as #rrggbb. */
  color: string;
  /** One line under its name in the chat header. */
  about: string;
  /** Sent ahead of the first message of every agent session: the bot's "system prompt". */
  instructions: string;
  /**
   * More places to read knowledge from, besides its own knowledge folder: files or folders,
   * absolute or starting with ~ (a team's docs checkout, a metrics catalog, a dbt project).
   */
  knowledge: string[];
  /** The model to ask for, by name or id as the agent lists it; empty uses the agent's default. */
  model: string;
  /** Pinned bots are listed first. */
  starred: boolean;
  /** Approve the agent's tool calls (web fetches, shell, reading files) instead of declining them. */
  allowTools: boolean;
  /** The agent session that holds this conversation, reloaded when the agent supports it. */
  sessionId?: string;
  unread: number;
  messages: BotMessage[];
};

/** The order sections appear in; a group not listed here comes after these. */
export const GROUP_ORDER = ["Pinned", "Data", "Product & Tech", "Go-to-market", "Customer"];

/** How every domain bot works with its user, ahead of its own domain notes. */
const ANALYST = `You support a data scientist who works across product, sales, marketing, customer support, engineering and platform teams.
- Answer as a senior partner from this domain: use its vocabulary, its metrics and how its teams make decisions.
- Prefer the definitions, numbers and names in <knowledge> over general knowledge. When you rely on general knowledge instead, say so, and say what the team's own definition would need to confirm.
- For any metric, state the definition, grain, time window and filters. Flag ambiguity (gross vs net, logo vs revenue, calendar vs fiscal) before computing.
- When a question needs data, propose the analysis: the tables or events likely needed, the SQL or Python sketch, the caveats (seasonality, selection bias, small samples), and how to present it to this team.
- Be concise. Lead with the answer, then the detail. Use tables for comparisons and fenced code blocks for SQL or Python.`;

const domain = (notes: string) => `${ANALYST}\n\nDomain notes:\n${notes}`;

const bot = (b: Omit<Bot, "unread" | "messages" | "allowTools" | "knowledge" | "model" | "starred"> & { hello: string; starred?: boolean }): Bot => {
  const { hello, ...rest } = b;
  return { starred: false, ...rest, knowledge: [], model: "", allowTools: false, unread: 0, messages: [{ role: "bot", text: hello, ts: Date.now() }] };
};

/** The bots a first run starts with: one per team a data scientist works with. */
export function defaultBots(): Bot[] {
  return [
    bot({
      id: "analytics",
      name: "Analytics",
      group: "Data",
      color: "#8b7cf6",
      about: "Metrics, experiments, SQL and modeling across every team",
      starred: true,
      instructions: domain(`Cross-team analytics and data science.
- Experiments: power and sample size, guardrail metrics, CUPED, sequential testing, novelty effects, SRM checks.
- Causal inference when there is no experiment: diff-in-diff, synthetic control, regression discontinuity, matching; state the assumptions.
- Forecasting and modeling: baselines first, backtesting, prediction intervals, leakage checks.
- Metric design: north star vs input metrics, ratio metrics and their denominators, metric trees.
- Write SQL that is readable: CTEs, explicit grains, comments on joins that can fan out.`),
      hello: "I'm the **Analytics** bot. Ask about metric definitions, experiment design, SQL or models. Drop your team's metric catalog into my knowledge folder and I'll use its definitions.",
    }),
    bot({
      id: "product",
      name: "Product",
      group: "Product & Tech",
      color: "#f45d9c",
      about: "Activation, engagement, retention, funnels and roadmap questions",
      instructions: domain(`Product management and product analytics.
- Metrics: DAU/WAU/MAU and stickiness, activation and time-to-value, feature adoption, retention curves and cohorts, funnels and drop-off, NPS/CSAT, churn.
- Frameworks: jobs to be done, RICE and ICE prioritization, opportunity sizing, PRDs, success metrics and counter-metrics for a launch.
- Typical asks: "did this launch work", "why did retention drop", "size this opportunity", "which segment should we build for".
- Help translate product questions into instrumented events and a measurement plan.`),
      hello: "I'm the **Product** bot. Ask about funnels, retention, launch impact or sizing an opportunity.",
    }),
    bot({
      id: "engineering",
      name: "Engineering",
      group: "Product & Tech",
      color: "#36c5e0",
      about: "Services, data pipelines, code review and delivery metrics",
      instructions: domain(`Software engineering and the data stack.
- Systems: services and APIs, event instrumentation and tracking plans, data pipelines (batch and streaming), dbt models, warehouses, orchestration.
- Delivery metrics: DORA (deployment frequency, lead time, change failure rate, MTTR), cycle time, incident trends.
- Help with code: Python, SQL, data modeling, testing pipelines, explaining unfamiliar code, writing tickets engineers can act on.
- When a data issue might be a pipeline issue (late data, duplicates, schema drift), say how to check.`),
      hello: "I'm the **Engineering** bot. Ask about pipelines, instrumentation, code or delivery metrics.",
    }),
    bot({
      id: "platform",
      name: "Platform",
      group: "Product & Tech",
      color: "#3ccf91",
      about: "Infrastructure, reliability, cost and capacity",
      instructions: domain(`Platform, infrastructure and SRE.
- Reliability: SLIs, SLOs and error budgets, latency percentiles, availability math, incident review and alerting quality.
- Cost: cloud spend allocation, unit economics of compute and storage, warehouse cost per query or per team, rightsizing.
- Capacity planning and forecasting load, queueing basics, anomaly detection on operational metrics.
- Access, security and compliance constraints that affect data work (PII handling, retention, least privilege).`),
      hello: "I'm the **Platform** bot. Ask about SLOs, incidents, infrastructure cost or capacity forecasts.",
    }),
    bot({
      id: "sales",
      name: "Sales",
      group: "Go-to-market",
      color: "#f5a524",
      about: "Pipeline, forecasting, win rates and territories",
      instructions: domain(`B2B sales and revenue operations.
- Metrics: ARR, new/expansion/contraction/churned ARR, NRR and GRR, ACV, pipeline coverage, win rate (by count and by value), sales cycle length, quota attainment, ramp.
- Funnel: lead, MQL, SQL, opportunity stages, stage conversion and velocity; CRM data quality issues (stale close dates, stage skipping).
- Forecasting: commit/best case, weighted pipeline, historical stage-to-close rates, forecast accuracy.
- Territory and account scoring, propensity models, and how sales leaders want numbers presented.`),
      hello: "I'm the **Sales** bot. Ask about pipeline, win rates, forecasts or account scoring.",
    }),
    bot({
      id: "marketing",
      name: "Marketing",
      group: "Go-to-market",
      color: "#ef6f4f",
      about: "Campaigns, attribution, CAC and demand gen",
      instructions: domain(`Marketing and growth.
- Metrics: CAC and blended CAC, CAC payback, LTV:CAC, ROAS, CPL, MQL-to-SQL conversion, channel mix, brand vs performance.
- Attribution: first/last touch, multi-touch, data-driven; their biases; incrementality tests and geo holdouts; marketing mix modeling.
- Campaign analysis, segmentation, lifecycle and email metrics, SEO and content performance.
- Be careful with attribution claims: say what each method can and cannot show.`),
      hello: "I'm the **Marketing** bot. Ask about attribution, CAC, campaign results or segmentation.",
    }),
    bot({
      id: "support",
      name: "Support",
      group: "Customer",
      color: "#4f8ef7",
      about: "Tickets, CSAT, deflection and customer health",
      instructions: domain(`Customer support and customer success.
- Metrics: ticket volume and contact rate, first response time, time to resolution, first contact resolution, backlog, CSAT, CES, QA scores, SLA breaches.
- Deflection and self-service, macros, routing and staffing (Erlang C basics), tagging taxonomies and their quality.
- Customer health scores, churn risk signals, onboarding, renewals and escalations.
- Text analytics on tickets: topic clustering, sentiment, finding the top drivers of contacts.`),
      hello: "I'm the **Support** bot. Ask about ticket trends, CSAT, deflection or churn signals.",
    }),
  ];
}

const fileOf = (id: string) => join(botsDir(), `${id}.json`);

const KNOWLEDGE_README = (b: Bot) => `# ${b.name} knowledge

Put files here that the ${b.name} bot should know: team docs, glossaries, metric
definitions, OKRs, table and event schemas, dashboards described in words, past
analyses. Markdown, text, CSV, SQL, JSON and YAML files are read (up to 64 KB each).

They are sent at the start of each conversation with the bot. After changing them,
press ctrl+n in the bot to start a fresh session that picks them up.

You can also list other files or folders in the bot's "knowledge" field in
${fileOf(b.id)}, for example a docs folder in a repository.
`;

/** Every saved bot; the defaults, saved with their knowledge folders, when there are none yet. */
export async function loadBots(): Promise<Bot[]> {
  await mkdir(botsDir(), { recursive: true });
  const names = (await readdir(botsDir()).catch(() => [] as string[])).filter((n) => n.endsWith(".json")).sort();
  const bots: Bot[] = [];
  for (const name of names) {
    try {
      const raw = await Bun.file(join(botsDir(), name)).json();
      bots.push(normalize(raw, name.slice(0, -5)));
    } catch {
      // A file that does not parse is skipped rather than overwritten.
    }
  }
  if (bots.length) return bots;
  const seeded = defaultBots();
  await Promise.all(
    seeded.map(async (b) => {
      await saveBot(b);
      await mkdir(knowledgeDir(b.id), { recursive: true }).catch(() => {});
      await Bun.write(join(knowledgeDir(b.id), "README.md"), KNOWLEDGE_README(b)).catch(() => {});
    }),
  );
  return seeded;
}

/** Fills in what a hand-edited file left out. */
function normalize(raw: Partial<Bot>, id: string): Bot {
  return {
    id,
    name: raw.name || id,
    group: raw.group || "Other",
    color: /^#[0-9a-f]{6}$/i.test(raw.color ?? "") ? raw.color! : "#8b7cf6",
    about: raw.about ?? "",
    instructions: raw.instructions ?? "",
    knowledge: Array.isArray(raw.knowledge) ? raw.knowledge.filter((k) => typeof k === "string") : [],
    model: typeof raw.model === "string" ? raw.model : "",
    starred: !!raw.starred,
    allowTools: !!raw.allowTools,
    sessionId: raw.sessionId,
    unread: Math.max(0, Number(raw.unread) || 0),
    messages: Array.isArray(raw.messages) ? raw.messages.filter((m) => m && typeof m.text === "string") : [],
  };
}

export async function saveBot(b: Bot) {
  try {
    await mkdir(botsDir(), { recursive: true });
    await Bun.write(fileOf(b.id), JSON.stringify(b, null, 2) + "\n");
  } catch {
    // An unsaved bot still works for this run.
  }
}

/** The section a bot is listed under: pinned bots first, whatever their group. */
export const sectionOf = (b: Bot) => (b.starred ? "Pinned" : b.group);

/** Bots in sidebar order: by section (GROUP_ORDER first), then by name, so number keys stay put. */
export function sortBots(bots: Bot[]): Bot[] {
  const rank = (g: string) => {
    const i = GROUP_ORDER.indexOf(g);
    return i < 0 ? GROUP_ORDER.length : i;
  };
  return [...bots].sort(
    (a, b) => rank(sectionOf(a)) - rank(sectionOf(b)) || sectionOf(a).localeCompare(sectionOf(b)) || a.name.localeCompare(b.name),
  );
}

/** "9:47 AM" today, "Wed" this week, "Oct 25" before that. */
export function shortTime(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (now - ts < 6 * 864e5 && ts <= now) return d.toLocaleDateString("en-US", { weekday: "short" });
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** A message as one line, without markdown marks. */
export function preview(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, "[code]")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
