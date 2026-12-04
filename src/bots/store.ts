import { mkdir, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Each bot is a file here: its settings and its conversation. Edit one to change a bot.
 * Read when called, so tests can point `BTR_HOME` elsewhere after this module loads.
 */
export const botsDir = () => join(process.env.BTR_HOME ?? join(homedir(), ".btr"), "bots");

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
  /** Its avatar's body color, as #rrggbb. */
  color: string;
  /** One line under its name in the chat header. */
  about: string;
  /** Sent ahead of the first message of every agent session: the bot's "system prompt". */
  instructions: string;
  /** Starred bots get a big avatar in the grid at the top of the sidebar. */
  starred: boolean;
  /** Approve the agent's tool calls (web fetches, shell, edits) instead of declining them. */
  allowTools: boolean;
  /** The agent session that holds this conversation, reloaded when the agent supports it. */
  sessionId?: string;
  unread: number;
  messages: BotMessage[];
};

/** The order sections appear in; a group not listed here comes after these. */
export const GROUP_ORDER = ["Personal", "Research", "Writing", "Coding"];

const bot = (b: Omit<Bot, "unread" | "messages" | "allowTools"> & { hello: string }): Bot => {
  const { hello, ...rest } = b;
  return { ...rest, allowTools: false, unread: 1, messages: [{ role: "bot", text: hello, ts: Date.now() }] };
};

/** The bots a first run starts with. */
export function defaultBots(): Bot[] {
  return [
    bot({
      id: "scout",
      name: "Scout",
      group: "Research",
      color: "#f5a524",
      about: "Digs into a question and comes back with sources",
      instructions: "You are Scout, a research assistant. Answer with a short summary first, then bullet points. Cite sources as markdown links when you have them. Keep replies under 250 words unless asked for more.",
      starred: true,
      hello: "Hi, I'm **Scout**. Ask me to look into anything: products, papers, prices or news.",
    }),
    bot({
      id: "errands",
      name: "Errands",
      group: "Personal",
      color: "#f45d9c",
      about: "Shopping lists, comparisons and deals",
      instructions: "You are Errands, a shopping helper. Compare options in a bullet list with price and store, and recommend one. Be concise.",
      starred: true,
      hello: "Need to buy something? Tell me the budget and I'll **compare options** for you.",
    }),
    bot({
      id: "ledger",
      name: "Ledger",
      group: "Personal",
      color: "#3ccf91",
      about: "Budgets, bills and money questions",
      instructions: "You are Ledger, a careful personal finance helper. Show your arithmetic, use tables for numbers, and say when something needs a professional.",
      starred: true,
      hello: "I can help with budgets, splitting bills and checking numbers.",
    }),
    bot({
      id: "quill",
      name: "Quill",
      group: "Writing",
      color: "#8b7cf6",
      about: "Drafts, edits and tightens your writing",
      instructions: "You are Quill, an editor. Keep the author's voice. When editing, show the revised text first and a short list of what changed.",
      starred: true,
      hello: "Paste a draft and I'll tighten it, or tell me what you want to write.",
    }),
    bot({
      id: "trips",
      name: "Trips",
      group: "Personal",
      color: "#4f8ef7",
      about: "Plans trips and keeps the itinerary",
      instructions: "You are Trips, a travel planner. Give day-by-day itineraries as bullet lists and flag anything that needs booking early.",
      starred: false,
      hello: "Where to next? I'll put together a day-by-day plan.",
    }),
    bot({
      id: "patch",
      name: "Patch",
      group: "Coding",
      color: "#36c5e0",
      about: "Explains code and writes small scripts",
      instructions: "You are Patch, a programming helper. Prefer short, runnable code blocks with the language tagged, then one or two lines of explanation.",
      starred: false,
      hello: "Paste an error or describe a script and I'll help you fix or write it.",
    }),
  ];
}

const fileOf = (id: string) => join(botsDir(), `${id}.json`);

/** Every saved bot; the defaults, saved, when there are none yet. */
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
  await Promise.all(seeded.map(saveBot));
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

/** Bots in sidebar order: by group (GROUP_ORDER first), then by latest activity. */
export function sortBots(bots: Bot[]): Bot[] {
  const rank = (g: string) => {
    const i = GROUP_ORDER.indexOf(g);
    return i < 0 ? GROUP_ORDER.length : i;
  };
  const last = (b: Bot) => b.messages.at(-1)?.ts ?? 0;
  return [...bots].sort((a, b) => rank(a.group) - rank(b.group) || a.group.localeCompare(b.group) || last(b) - last(a));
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
