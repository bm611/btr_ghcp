import {
  BoxRenderable,
  type CliRenderer,
  type KeyEvent,
  MarkdownRenderable,
  ScrollBoxRenderable,
  TextRenderable,
  TextareaRenderable,
  type TextChunk,
  bg,
  bold,
  createCliRenderer,
  fg,
} from "@opentui/core";
import { homedir } from "node:os";
import { errorText } from "../core/format";
import { Look } from "../tui/look";
import { loadSettings } from "../tui/settings";
import { glowBullets, glowHooks } from "../ui/glow";
import { Menus } from "../ui/menu";
import { blend, clearChildren, sectionTitle, styled } from "../ui/text";
import { type Knowledge, describeKnowledge, loadKnowledge } from "./knowledge";
import { BotRunner } from "./runner";
import { MINI_W, miniAvatar } from "./sprite";
import { type Bot, type BotMessage, knowledgeDir, loadBots, preview, saveBot, sectionOf, shortTime, sortBots } from "./store";

export type BotsOptions = {
  /** A renderer to draw into instead of the terminal (tests). */
  renderer?: CliRenderer;
};

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** A path with the home folder written as ~. */
const tilde = (p: string) => (p.startsWith(homedir()) ? "~" + p.slice(homedir().length) : p);

/**
 * `btr bots`: a list of domain bots on the left, the open bot's conversation on the right.
 * Each bot is its own agent session with its own instructions, knowledge files and model
 * (see store.ts, knowledge.ts and runner.ts).
 *
 * Switching is meant to be quick from anywhere: alt+1…9 opens a bot by its number,
 * ctrl+k searches them, and the list takes the arrows after esc.
 */
export async function runBots(opts: BotsOptions = {}) {
  const settings = await loadSettings();
  const renderer = opts.renderer ?? (await createCliRenderer({ exitOnCtrlC: false, screenMode: "alternate-screen" }));
  const look = await Look.create(renderer, settings);
  const th = () => look.th;
  const surface = () => look.surface();

  let bots = sortBots(await loadBots());
  /** The list's cursor, as an index into `bots`. */
  let cursor = 0;
  let open: Bot = bots[0]!;
  let focus: "side" | "composer" = "composer";
  const activity = new Map<string, string>();
  /** Knowledge as found on disk, for the status line; the runner has what a session was given. */
  const onDisk = new Map<string, Knowledge>();
  let frame = 0;
  /** Set on quit: replies and file reads that finish later draw nothing. */
  let closed = false;
  let lastCtrlC = 0;
  let flashText = "";
  let flashTone: "dim" | "error" = "dim";
  let flashTimer: ReturnType<typeof setTimeout> | undefined;

  // ---- layout -------------------------------------------------------------------------

  const text = (extra: Record<string, unknown> = {}) => new TextRenderable(renderer, { content: "", flexShrink: 0, ...extra });
  const line = (extra: Record<string, unknown> = {}) => text({ wrapMode: "none", truncate: true, ...extra });

  const root = new BoxRenderable(renderer, { flexDirection: "row", width: "100%", height: "100%", backgroundColor: settings.background ? th().bg : "transparent" });
  renderer.root.add(root);

  const side = new BoxRenderable(renderer, { flexDirection: "column", flexShrink: 0, width: 36, border: ["right"], paddingLeft: 1, paddingRight: 1, paddingTop: 1 });
  const sideHead = new BoxRenderable(renderer, { flexDirection: "row", flexShrink: 0, paddingLeft: 1 });
  const sideTitle = text({ flexGrow: 1 });
  const sideUnread = text();
  sideHead.add(sideTitle);
  sideHead.add(sideUnread);
  const search = line({ marginTop: 1, paddingLeft: 1 });
  search.onMouseDown = () => void openSwitcher();
  const listScroll = new ScrollBoxRenderable(renderer, {
    flexGrow: 1,
    flexShrink: 1,
    marginTop: 1,
    verticalScrollbarOptions: { visible: false },
    contentOptions: { flexDirection: "column" },
  });
  const list = new BoxRenderable(renderer, { flexDirection: "column", flexShrink: 0 });
  listScroll.add(list);
  const sideFoot = text({ paddingLeft: 1, paddingBottom: 1, wrapMode: "word" });
  for (const n of [sideHead, search, listScroll, sideFoot]) side.add(n);
  root.add(side);

  const main = new BoxRenderable(renderer, { flexDirection: "column", flexGrow: 1, flexShrink: 1, paddingX: 2, paddingTop: 1 });
  root.add(main);
  const header = new BoxRenderable(renderer, { flexDirection: "row", flexShrink: 0, paddingLeft: 1 });
  const headerAvatar = text({ width: MINI_W, height: 2, wrapMode: "none" });
  const headerInfo = new BoxRenderable(renderer, { flexDirection: "column", flexGrow: 1, flexShrink: 1, marginLeft: 2 });
  const headerName = line();
  const headerAbout = line();
  headerInfo.add(headerName);
  headerInfo.add(headerAbout);
  const headerModel = line({ marginLeft: 2 });
  headerModel.onMouseDown = () => void pickModel();
  header.add(headerAvatar);
  header.add(headerInfo);
  header.add(headerModel);
  const rule = line({ marginTop: 1 });
  const scroll = new ScrollBoxRenderable(renderer, {
    flexGrow: 1,
    flexShrink: 1,
    stickyScroll: true,
    stickyStart: "bottom",
    verticalScrollbarOptions: { visible: false },
    paddingX: 1,
    contentOptions: { flexDirection: "column" },
  });
  const messages = new BoxRenderable(renderer, { flexDirection: "column", flexShrink: 0, gap: 1, paddingTop: 1, paddingBottom: 1 });
  scroll.add(messages);
  const working = line({ paddingX: 1, visible: false });
  const jump = line({ alignSelf: "center", visible: false });
  jump.onMouseDown = () => scroll.scrollTo(Infinity);
  const composer = new BoxRenderable(renderer, {
    flexDirection: "row",
    flexShrink: 0,
    border: true,
    borderStyle: "rounded",
    paddingX: 1,
    bottomTitleAlignment: "right",
  });
  const input = new TextareaRenderable(renderer, {
    flexGrow: 1,
    height: 1,
    minHeight: 1,
    maxHeight: 8,
    backgroundColor: "transparent",
    focusedBackgroundColor: "transparent",
    wrapMode: "word",
    keyBindings: [
      { name: "return", action: "submit" },
      { name: "kpenter", action: "submit" },
      { name: "linefeed", action: "newline" },
      { name: "return", shift: true, action: "newline" },
      { name: "return", meta: true, action: "newline" },
    ],
  });
  composer.add(input);
  // The open bot's model, knowledge, session and tools, or a passing message.
  const status = line({ paddingX: 1, paddingBottom: 1 });
  for (const n of [header, rule, scroll, working, jump, composer, status]) main.add(n);

  const menus = new Menus(
    renderer,
    () => ({ ...th(), bg: surface() }),
    (shown) => {
      if (shown) input.blur();
      else if (focus === "composer") input.focus();
    },
    () => settings.background,
  );

  // ---- the bot list -------------------------------------------------------------------

  const innerSideWidth = () => Math.max(10, (side.width || 36) - 3);
  const hint = (k: string, d: string): TextChunk[] => [fg(th().fgSubtle)(k), fg(th().fgDim)(` ${d}`)];
  const sep = () => fg(th().fgGutter)("  ");

  function sizeSide() {
    side.width = Math.max(28, Math.min(46, Math.floor(renderer.width * 0.28)));
  }

  function drawSide() {
    const t = th();
    const width = innerSideWidth();
    const unread = bots.reduce((n, b) => n + b.unread, 0);
    sideTitle.content = styled(bold(fg(t.fg)("Bots")), fg(t.fgDim)(`  ${bots.length}`));
    sideUnread.content = unread ? styled(fg(t.info)(`${unread} unread`)) : "";
    search.content = styled(fg(t.fgDim)("⌕ "), fg(t.fgMuted)("Jump to a bot"), fg(t.fgDim)(" ".repeat(Math.max(1, width - 21))), fg(t.fgSubtle)("^k"));

    clearChildren(list);
    let section = "";
    bots.forEach((b, i) => {
      if (sectionOf(b) !== section) {
        section = sectionOf(b);
        list.add(line({ content: styled(...sectionTitle(t, section.toUpperCase(), width - 1)), marginTop: i ? 1 : 0, paddingLeft: 1 }));
      }
      list.add(listRow(b, i, width));
    });

    sideFoot.content =
      focus === "side"
        ? styled(...hint("↑↓", "move"), sep(), ...hint("enter", "open"), sep(), ...hint("p", "pin"), sep(), ...hint("tab", "chat"))
        : styled(...hint("alt+1-9", "open"), sep(), ...hint("esc", "list"), sep(), ...hint("^c", "quit"));
  }

  function listRow(b: Bot, i: number, width: number) {
    const t = th();
    const isOpen = b === open;
    const picked = focus === "side" && i === cursor;
    const row = new BoxRenderable(renderer, {
      flexDirection: "row",
      flexShrink: 0,
      backgroundColor: picked ? blend(surface(), t.info, 0.25) : isOpen ? blend(surface(), t.fg, 0.07) : "transparent",
    });
    // The open bot gets a bar in its color; the first nine get their alt+number.
    const bar = isOpen ? fg(b.color)("▌") : " ";
    const num = i < 9 ? fg(isOpen ? t.fgSubtle : t.fgDim)(String(i + 1)) : " ";
    row.add(line({ content: styled(bar, num, "\n", " "), width: 2, height: 2, wrapMode: "none" }));
    row.add(text({ content: miniAvatar(b.color), width: MINI_W, height: 2, wrapMode: "none", marginLeft: 1 }));
    const last = b.messages.at(-1);
    const time = last ? shortTime(last.ts) : "";
    const room = Math.max(4, width - MINI_W - 4);
    const badge = b.unread ? " ●" : "";
    const name = truncate(b.name, Math.max(1, room - time.length - badge.length - 1));
    const pad = " ".repeat(Math.max(1, room - name.length - time.length - badge.length));
    const busy = activity.has(b.id);
    const sub = busy ? `${SPINNER[frame % SPINNER.length]} ${activity.get(b.id) || "writing"}…` : last ? preview(last.role === "user" ? `You: ${last.text}` : last.text) : b.about;
    const col = new BoxRenderable(renderer, { flexDirection: "column", flexGrow: 1, flexShrink: 1, marginLeft: 1 });
    col.add(line({ content: styled(isOpen || b.unread ? bold(fg(t.fg)(name)) : fg(t.fgSubtle)(name), fg(t.fgDim)(pad + time), fg(t.info)(badge)) }));
    col.add(line({ content: styled(fg(busy ? t.info : b.unread ? t.fgSubtle : t.fgDim)(truncate(sub, room))) }));
    row.add(col);
    row.onMouseDown = () => openBot(b);
    return row;
  }

  // ---- the chat pane ------------------------------------------------------------------

  /** The streaming reply's markdown node, while the open bot is answering. */
  let replyNode: MarkdownRenderable | null = null;

  function drawHeader() {
    const t = th();
    headerAvatar.content = miniAvatar(open.color);
    headerName.content = styled(bold(fg(t.fg)(open.name)), fg(t.fgDim)(`  ${open.group}`));
    const busy = activity.get(open.id);
    headerAbout.content =
      busy !== undefined ? styled(fg(t.info)(`${SPINNER[frame % SPINNER.length]} ${busy || "writing"}…`)) : styled(fg(t.fgMuted)(open.about));
    headerModel.content = styled(fg(t.fgDim)("model "), bold(fg(t.fg)(runner.modelLabel(open))), fg(t.fgDim)("  ^l"));
    rule.content = styled(fg(t.separator)("─".repeat(Math.max(1, renderer.width - (side.width || 36) - 4))));
  }

  function markdown(content: string, streaming: boolean) {
    const g = look.glow;
    const md = new MarkdownRenderable(renderer, {
      content,
      syntaxStyle: look.glowSyntax,
      streaming,
      conceal: true,
      fg: g.text,
      flexShrink: 1,
      tableOptions: { borderColor: g.rule, widthMode: "content", cellPaddingX: 1, borderStyle: "single" },
      ...glowHooks(renderer, g),
    });
    bulletsLater(md);
    return md;
  }

  function bulletsLater(md: MarkdownRenderable) {
    glowBullets(md);
    scroll.afterLayout(() => {
      if (!md.isDestroyed) glowBullets(md);
    });
  }

  function messageNode(m: BotMessage, streaming = false) {
    const t = th();
    if (m.role === "user") {
      const box = new BoxRenderable(renderer, { flexDirection: "column", flexShrink: 0, alignItems: "flex-end" });
      box.add(text({ content: styled(fg(t.fgDim)(shortTime(m.ts) + "  "), bold(fg(t.fg)("You"))) }));
      const hl = blend(surface(), t.info, 0.4);
      box.add(text({ content: styled(bg(hl)(fg(t.fg)(` ${m.text} `))), maxWidth: "80%", wrapMode: "word" }));
      return { box, md: null };
    }
    if (m.role === "notice") {
      return { box: text({ content: styled(fg(t.fgDim)(m.text)), wrapMode: "word", alignSelf: "center" }), md: null };
    }
    const box = new BoxRenderable(renderer, { flexDirection: "column", flexShrink: 0 });
    box.add(text({ content: styled(bold(fg(open.color)(open.name)), fg(t.fgDim)("  " + shortTime(m.ts))) }));
    const md = markdown(m.text, streaming);
    box.add(md);
    return { box, md };
  }

  function drawMessages() {
    clearChildren(messages);
    replyNode = null;
    const busy = activity.has(open.id);
    open.messages.forEach((m, i) => {
      const streaming = busy && i === open.messages.length - 1 && m.role === "bot";
      const { box, md } = messageNode(m, streaming);
      messages.add(box);
      if (streaming) replyNode = md;
    });
    if (!open.messages.length) messages.add(text({ content: styled(fg(th().fgDim)(`Ask ${open.name} anything about its domain.`)) }));
    scroll.scrollTo(Infinity);
  }

  function append(m: BotMessage, streaming = false) {
    if (open.messages.length <= 1) return drawMessages();
    const { box, md } = messageNode(m, streaming);
    messages.add(box);
    if (streaming) replyNode = md;
    scroll.scrollTo(Infinity);
  }

  function drawComposer() {
    const t = th();
    composer.borderColor = focus === "composer" ? open.color : t.separator;
    composer.bottomTitle = activity.has(open.id) ? " ^x stop · enter send · ^j new line " : " enter send · ^j new line ";
    input.placeholder = `Message ${open.name}`;
    input.placeholderColor = t.fgDim;
    input.textColor = t.fg;
    side.borderColor = t.separator;
  }

  /** The status line: what shapes the open bot's answers, or a passing message. */
  function drawStatus() {
    const t = th();
    if (flashText) {
      status.content = styled(fg(flashTone === "error" ? t.error : t.fgMuted)(flashText));
      return;
    }
    const given = runner.knowledge.get(open.id);
    const k = given ?? onDisk.get(open.id);
    const session = !open.sessionId ? "new" : runner.running(open) ? "live" : "saved";
    const label = (s: string) => fg(t.fgDim)(s + " ");
    const value = (s: string) => fg(t.fgSubtle)(s);
    status.content = styled(
      label("knowledge"),
      ...(k && !k.files.length
        ? [value("none"), fg(t.fgDim)(` add files to ${tilde(knowledgeDir(open.id))}`)]
        : [value(k ? describeKnowledge(k) : "…"), fg(t.fgDim)(given ? " in session" : "")]),
      sep(),
      label("session"),
      value(session),
      fg(t.fgDim)(" ^n new"),
      sep(),
      label("tools"),
      value(open.allowTools ? "allowed" : "declined"),
      sep(),
      ...hint("^k", "bots"),
    );
  }

  function drawTicker() {
    const t = th();
    const busy = activity.get(open.id);
    working.visible = busy !== undefined && !replyNode;
    if (working.visible) working.content = styled(fg(t.info)(`${SPINNER[frame % SPINNER.length]} ${open.name} is ${busy || "thinking"}…`));
    const vp = scroll.viewport?.height || scroll.height;
    const below = scroll.scrollHeight - vp - scroll.scrollTop;
    jump.visible = below > 1;
    if (jump.visible) jump.content = styled(fg(t.fgDim)(`↓ ${Math.round(below)} more lines · ctrl+end to jump down`));
  }

  function drawAll() {
    sizeSide();
    drawSide();
    drawHeader();
    drawComposer();
    drawStatus();
    drawTicker();
  }

  function say(message: string, ms = 2500, tone: "dim" | "error" = "dim") {
    flashText = message;
    flashTone = tone;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      flashText = "";
      if (!closed) drawStatus();
    }, ms);
    drawStatus();
  }

  // ---- actions ------------------------------------------------------------------------

  function openBot(b: Bot, focusComposer = true) {
    const changed = b !== open;
    open = b;
    cursor = bots.indexOf(b);
    if (b.unread) {
      b.unread = 0;
      void saveBot(b);
    }
    if (focusComposer) setFocus("composer");
    if (changed) drawMessages();
    drawAll();
    // Count its knowledge files again: they may have changed since.
    void loadKnowledge(b).then((k) => {
      onDisk.set(b.id, k);
      if (b === open && !closed) drawStatus();
    });
  }

  function setFocus(f: typeof focus) {
    focus = f;
    if (f === "composer") input.focus();
    else input.blur();
    drawAll();
  }

  async function openSwitcher() {
    const value = await menus.open({
      title: "Jump to a bot",
      options: bots.map((b, i) => ({
        label: b.name,
        value: b.id,
        hint: `${b.unread ? "● " : ""}${b.group}${i < 9 ? `  alt+${i + 1}` : ""}`,
      })),
      initial: bots.indexOf(open),
      filterable: true,
      placeholder: "Type a bot or team",
    });
    const b = value && bots.find((x) => x.id === value);
    if (b) openBot(b);
  }

  async function pickModel() {
    const bot = open;
    let models = runner.models(bot);
    if (!models) {
      say(`Starting ${bot.name}'s agent to list its models…`, 10_000);
      try {
        await runner.ensure(bot);
      } catch (err) {
        return say(`Could not start the agent: ${errorText(err)}`, 5000, "error");
      }
      models = runner.models(bot);
      say("", 1);
    }
    if (!models) return say("This agent does not offer a choice of model", 3000, "error");
    const value = await menus.open({
      title: `Model for ${bot.name}`,
      options: models.list.map((c) => ({ label: c.name, value: c.value, hint: c.value === models.current ? "✓" : undefined })),
      initial: models.list.findIndex((c) => c.value === models.current),
      filterable: true,
      placeholder: "Choose a model",
    });
    if (!value) return;
    try {
      await runner.setModel(bot, value);
      void saveBot(bot);
      say(`${bot.name} now uses ${runner.modelLabel(bot)}`);
    } catch (err) {
      say(`Could not switch models: ${errorText(err)}`, 5000, "error");
    }
  }

  async function newSession() {
    const bot = open;
    if (runner.busy.has(bot.id)) return say(`${bot.name} is still answering: ^x to stop it first`);
    try {
      await runner.newSession(bot);
    } catch (err) {
      return say(`Could not start a new session: ${errorText(err)}`, 5000, "error");
    }
    const n: BotMessage = { role: "notice", text: "── new session: instructions and knowledge are read again with the next message ──", ts: Date.now() };
    bot.messages.push(n);
    if (bot === open) append(n);
    void saveBot(bot);
    drawAll();
  }

  const runner = new BotRunner({
    onChunk(b, chunk) {
      if (closed) return;
      let last = b.messages.at(-1);
      if (!replying.has(b.id) || !last || last.role !== "bot") {
        last = { role: "bot", text: "", ts: Date.now() };
        b.messages.push(last);
        replying.add(b.id);
        if (b === open) append(last, true);
      }
      last.text += chunk;
      if (b === open && replyNode) {
        replyNode.content = last.text;
        bulletsLater(replyNode);
      }
      drawSide();
      drawTicker();
    },
    onActivity(b, what) {
      if (closed) return;
      activity.set(b.id, what);
      if (b === open) drawHeader();
      drawTicker();
    },
    onDone(b, error) {
      if (closed) return;
      activity.delete(b.id);
      replying.delete(b.id);
      if (error) {
        const n: BotMessage = { role: "notice", text: `⚠ ${error}`, ts: Date.now() };
        b.messages.push(n);
        if (b === open) append(n);
      }
      if (b === open && replyNode) {
        replyNode.streaming = false;
        bulletsLater(replyNode);
        replyNode = null;
      }
      if (b !== open) b.unread++;
      void saveBot(b);
      drawAll();
    },
    onInfo(b) {
      if (b === open && !closed) {
        drawHeader();
        drawStatus();
      }
    },
  });
  /** Bots whose reply to the current message has started. */
  const replying = new Set<string>();

  function send() {
    const value = input.plainText.trim();
    if (!value) return;
    if (runner.busy.has(open.id)) return say(`${open.name} is still answering: ^x to stop it`);
    input.setText("");
    const m: BotMessage = { role: "user", text: value, ts: Date.now() };
    open.messages.push(m);
    append(m);
    void saveBot(open);
    void runner.send(open, value);
    drawAll();
  }
  input.onSubmit = () => send();

  function quit() {
    closed = true;
    runner.stopAll();
    clearInterval(ticker);
    clearTimeout(flashTimer);
    renderer.destroy();
    if (!opts.renderer) process.exit(0);
  }

  // ---- keys ---------------------------------------------------------------------------

  function onKey(key: KeyEvent) {
    if (menus.active) {
      key.preventDefault();
      return menus.handleKey(key);
    }
    if (key.ctrl && key.name === "c") {
      key.preventDefault();
      if (input.plainText && focus === "composer") return input.setText("");
      if (Date.now() - lastCtrlC < 1500) return quit();
      lastCtrlC = Date.now();
      return say("Press ctrl+c again to quit", 1500);
    }
    // alt+1…9 opens a bot from anywhere.
    if (key.meta && /^[1-9]$/.test(key.name)) {
      key.preventDefault();
      const b = bots[Number(key.name) - 1];
      if (b) openBot(b, focus === "composer");
      return;
    }
    const bound: Record<string, () => unknown> = {
      k: openSwitcher,
      l: pickModel,
      n: newSession,
      x: () => {
        if (!runner.busy.has(open.id)) return;
        runner.cancel(open);
        say(`Stopped ${open.name}`);
      },
    };
    if (key.ctrl && bound[key.name]) {
      key.preventDefault();
      return void bound[key.name]!();
    }
    if (key.name === "tab") {
      key.preventDefault();
      return setFocus(focus === "side" ? "composer" : "side");
    }
    if (key.name === "pageup" || key.name === "pagedown") {
      key.preventDefault();
      scroll.scrollBy(key.name === "pageup" ? -0.5 : 0.5, "viewport");
      return drawTicker();
    }
    if (key.name === "end" && (key.ctrl || focus === "side")) {
      key.preventDefault();
      scroll.scrollTo(Infinity);
      return drawTicker();
    }

    if (focus === "composer") {
      if (key.name === "escape") {
        key.preventDefault();
        cursor = bots.indexOf(open);
        setFocus("side");
      }
      return;
    }

    // The list has the keys.
    key.preventDefault();
    const move = (d: number) => {
      cursor = (cursor + d + bots.length) % bots.length;
      openBot(bots[cursor]!, false);
    };
    if (key.name === "up" || key.name === "k") return move(-1);
    if (key.name === "down" || key.name === "j") return move(1);
    if (/^[1-9]$/.test(key.name) && bots[Number(key.name) - 1]) return openBot(bots[Number(key.name) - 1]!);
    if (key.name === "return" || key.name === "right" || key.name === "l") return openBot(bots[cursor]!);
    if (key.name === "escape") return setFocus("composer");
    if (key.name === "p" || key.name === "s") {
      const b = bots[cursor]!;
      b.starred = !b.starred;
      void saveBot(b);
      bots = sortBots(bots);
      cursor = bots.indexOf(b);
      say(b.starred ? `Pinned ${b.name}` : `Unpinned ${b.name}`);
      return drawAll();
    }
  }
  renderer.keyInput.on("keypress", onKey);
  renderer.on("resize", () => drawAll());

  const ticker = setInterval(() => {
    frame++;
    if (activity.size) {
      drawSide();
      drawHeader();
    }
    drawTicker();
  }, 120);

  openBot(open);
  drawMessages();
  drawAll();
  say(`Add files to ${tilde(knowledgeDir(open.id))} to teach ${open.name} your team's docs`, 5000);

  return {
    renderer,
    runner,
    get bots() {
      return bots;
    },
    get open() {
      return open;
    },
    get focus() {
      return focus;
    },
    input,
    quit,
  };
}

function truncate(s: string, n: number) {
  return s.length <= n ? s : s.slice(0, Math.max(0, n - 1)) + "…";
}
