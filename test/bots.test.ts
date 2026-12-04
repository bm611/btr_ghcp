/**
 * Drives `btr bots` against the scripted agent in test/fixtures/fake-agent.ts, in a
 * headless renderer.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestRenderer } from "@opentui/core/testing";
import type { Bot } from "../src/bots/store";

// Settings and bots are found under BTR_HOME when the modules load, so they load after it is set.
const load = async () => ({ ...(await import("../src/bots/runner")), ...(await import("../src/bots/sprite")), ...(await import("../src/bots/store")), ...(await import("../src/bots/knowledge")) });

const TIMEOUT = 20_000;
let setup: Awaited<ReturnType<typeof createTestRenderer>>;
let app: Awaited<ReturnType<typeof import("../src/bots/ui").runBots>>;
let home = "";

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "btr-home-"));
  process.env.BTR_HOME = home;
  process.env.BTR_AGENT = `bun ${join(import.meta.dir, "fixtures/fake-agent.ts")}`;
  setup = await createTestRenderer({ width: 140, height: 44, exitOnCtrlC: false });
  setup.renderer.setTerminalTitle = () => {};
  const { runBots } = await import("../src/bots/ui");
  app = await runBots({ renderer: setup.renderer });
});

afterAll(() => app?.quit());

async function screenUntil(pred: (screen: string) => boolean, ms = 4_000) {
  const end = Date.now() + ms;
  let screen = "";
  while (Date.now() < end) {
    await setup.renderOnce();
    screen = setup.captureCharFrame();
    if (pred(screen)) return screen;
    await Bun.sleep(25);
  }
  throw new Error(`the screen never matched:\n${screen}`);
}

test("opens on the first bot, with team bots grouped, the model shown and the defaults saved", async () => {
  const screen = await screenUntil((s) => s.includes("Jump to a bot") && s.includes("Message Analytics"));
  for (const section of ["PINNED", "PRODUCT & TECH", "GO-TO-MARKET", "CUSTOMER"]) expect(screen).toContain(section);
  for (const name of ["Product", "Engineering", "Platform", "Sales", "Marketing", "Support"]) expect(screen).toContain(name);
  expect(screen).toContain("model agent default");
  expect(screen).toContain("enter send");
  expect(await Bun.file(join(home, "bots", "sales.json")).exists()).toBe(true);
  expect(await Bun.file(join(home, "bots", "knowledge", "sales", "README.md")).exists()).toBe(true);
});

test(
  "sends a message, streams the reply and saves it",
  async () => {
    const bot = app.open;
    await setup.mockInput.typeText("say something quick");
    setup.mockInput.pressEnter();
    const screen = await screenUntil((s) => s.includes("That was the quick one") && !app.runner.busy.size);
    expect(screen).toContain("say something quick");
    expect(screen).toContain("You");
    const saved = await Bun.file(join(home, "bots", `${bot.id}.json`)).json();
    expect(saved.messages.at(-1).text).toContain("quick one");
    expect(saved.sessionId).toBeTruthy();
    // Once the agent runs, the header names its model.
    await screenUntil((s) => s.includes("model Auto"));
  },
  TIMEOUT,
);

test(
  "ctrl+l picks the open bot's model and saves it",
  async () => {
    const bot = app.open;
    setup.mockInput.pressKey("l", { ctrl: true });
    await screenUntil((s) => s.includes(`Model for ${bot.name}`));
    await setup.mockInput.typeText("sonnet");
    setup.mockInput.pressEnter();
    await screenUntil((s) => s.includes("model Sonnet 5"));
    expect(bot.model).toBe("Sonnet 5");
  },
  TIMEOUT,
);

test("ctrl+k jumps to a bot by name, alt+number by position", async () => {
  setup.mockInput.pressKey("k", { ctrl: true });
  await screenUntil((s) => s.includes("Type a bot or team"));
  await setup.mockInput.typeText("support");
  setup.mockInput.pressEnter();
  await screenUntil((s) => s.includes("Message Support"));
  expect(app.open.id).toBe("support");
  setup.mockInput.pressKey("1", { meta: true });
  await screenUntil(() => app.open === app.bots[0]);
});

test(
  "a new session reads the bot's knowledge files",
  async () => {
    const { knowledgeDir } = await load();
    const bot = app.open;
    await Bun.write(join(knowledgeDir(bot.id), "metrics.md"), "# Metrics\nNRR = (start ARR + expansion - contraction - churn) / start ARR\n");
    setup.mockInput.pressKey("n", { ctrl: true });
    await screenUntil((s) => s.includes("new session"));
    await setup.mockInput.typeText("quick question about NRR");
    setup.mockInput.pressEnter();
    const screen = await screenUntil((s) => s.includes("1 file") && s.includes("in session") && !app.runner.busy.size);
    expect(app.runner.knowledge.get(bot.id)?.files.map((f) => f.name)).toEqual(["metrics.md"]);
    expect(screen).toContain("knowledge 1 file");
  },
  TIMEOUT,
);

test("esc moves to the sidebar, arrows pick another bot, enter opens it", async () => {
  const first = app.open;
  setup.mockInput.pressEscape();
  await screenUntil(() => app.focus === "side");
  setup.mockInput.pressArrow("down");
  await screenUntil(() => app.open !== first);
  setup.mockInput.pressEnter();
  const screen = await screenUntil(() => app.focus === "composer");
  expect(screen).toContain(`Message ${app.open.name}`);
  expect(app.open.unread).toBe(0);
});

test("sprites are 12×12 and stable per id", async () => {
  const { spriteFor } = await load();
  const a = spriteFor("scout");
  expect(a).toHaveLength(12);
  for (const row of a) expect(row).toHaveLength(12);
  expect(spriteFor("scout")).toEqual(a);
});

test("helpers: times, previews, sort order, knowledge and the first prompt", async () => {
  const { shortTime, preview, sortBots, firstPrompt, knowledgeBlock, describeKnowledge } = await load();
  const now = new Date("2026-12-04T15:00:00").getTime();
  expect(shortTime(new Date("2026-12-04T09:47:00").getTime(), now)).toBe("9:47 AM");
  expect(shortTime(new Date("2026-12-02T09:00:00").getTime(), now)).toBe("Wed");
  expect(shortTime(new Date("2026-10-25T09:00:00").getTime(), now)).toBe("Oct 25");
  expect(preview("**Bold** and [a link](http://x)\n\n- item")).toBe("Bold and a link - item");

  const mk = (id: string, group: string, ts: number): Bot => ({
    id, name: id, group, color: "#ffffff", about: "", instructions: "", knowledge: [], model: "", starred: false, allowTools: false, unread: 0,
    messages: [{ role: "bot", text: "hi", ts }],
  });
  const pinned = mk("z", "Customer", 1);
  pinned.starred = true;
  expect(sortBots([mk("a", "Other", 3), mk("s", "Go-to-market", 1), mk("p", "Product & Tech", 1), mk("e", "Product & Tech", 2), pinned]).map((b) => b.id)).toEqual(["z", "e", "p", "s", "a"]);

  const b = mk("x", "Personal", 1);
  b.instructions = "Be brief.";
  b.messages.push({ role: "user", text: "hello", ts: 2 });
  expect(firstPrompt(b, "hello")).toBe("<instructions>\nBe brief.\n</instructions>\n\nhello");
  const k = { files: [{ name: "glossary.md", path: "/x/glossary.md", text: "ARR: annual recurring revenue", bytes: 2048, truncated: false }], bytes: 2048, skipped: [] };
  expect(describeKnowledge(k)).toBe("1 file · 2 KB");
  expect(firstPrompt(b, "hello", knowledgeBlock(k))).toContain('<document name="glossary.md">\nARR: annual recurring revenue\n</document>');
});
