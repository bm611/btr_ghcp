import {
  BoxRenderable,
  type CliRenderer,
  type KeyEvent,
  MarkdownRenderable,
  ScrollBoxRenderable,
  TextRenderable,
  TextareaRenderable,
  bg,
  bold,
  createCliRenderer,
  fg,
} from "@opentui/core";
import { Look } from "../tui/look";
import { loadSettings } from "../tui/settings";
import { glowBullets, glowHooks } from "../ui/glow";
import { blend, clearChildren, sectionTitle, styled } from "../ui/text";
import { BotRunner } from "./runner";
import { BIG_H, BIG_W, MINI_W, bigAvatar, miniAvatar } from "./sprite";
import { type Bot, type BotMessage, botsDir, loadBots, preview, saveBot, shortTime, sortBots } from "./store";

export type BotsOptions = {
  /** A renderer to draw into instead of the terminal (tests). */
  renderer?: CliRenderer;
};

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
/** A grid cell: the avatar and two columns of room. */
const CELL_W = BIG_W + 2;

/**
 * `btr bots`: a sidebar of bots on the left, the open bot's conversation on the right.
 * Each bot is its own agent session with its own instructions (see store.ts and runner.ts).
 */
export async function runBots(opts: BotsOptions = {}) {
  const settings = await loadSettings();
  const renderer = opts.renderer ?? (await createCliRenderer({ exitOnCtrlC: false, screenMode: "alternate-screen" }));
  const look = await Look.create(renderer, settings);
  const th = () => look.th;
  const surface = () => look.surface();

  let bots = sortBots(await loadBots());
  /** The sidebar's cursor, as an index into `bots`. */
  let cursor = 0;
  let open: Bot = bots[0]!;
  let focus: "side" | "composer" = "composer";
  const activity = new Map<string, string>();
  let frame = 0;
  let lastCtrlC = 0;
  let flashText = "";
  let flashTimer: ReturnType<typeof setTimeout> | undefined;

  // ---- layout -------------------------------------------------------------------------

  const text = (extra: Record<string, unknown> = {}) => new TextRenderable(renderer, { content: "", flexShrink: 0, ...extra });

  const root = new BoxRenderable(renderer, { flexDirection: "row", width: "100%", height: "100%", backgroundColor: settings.background ? th().bg : "transparent" });
  renderer.root.add(root);

  const side = new BoxRenderable(renderer, { flexDirection: "column", flexShrink: 0, width: 40, border: ["right"], paddingLeft: 2, paddingRight: 1, paddingTop: 1 });
  const sideHead = new BoxRenderable(renderer, { flexDirection: "row", flexShrink: 0, marginBottom: 1 });
  const sideTitle = text({ flexGrow: 1 });
  const sideUnread = text();
  sideHead.add(sideTitle);
  sideHead.add(sideUnread);
  const grid = new BoxRenderable(renderer, { flexDirection: "column", flexShrink: 0, gap: 1 });
  const listScroll = new ScrollBoxRenderable(renderer, {
    flexGrow: 1,
    flexShrink: 1,
    marginTop: 1,
    verticalScrollbarOptions: { visible: false },
    contentOptions: { flexDirection: "column" },
  });
  const list = new BoxRenderable(renderer, { flexDirection: "column", flexShrink: 0 });
  listScroll.add(list);
  const sideFoot = text({ wrapMode: "none", truncate: true, paddingBottom: 1 });
  for (const n of [sideHead, grid, listScroll, sideFoot]) side.add(n);
  root.add(side);

  const main = new BoxRenderable(renderer, { flexDirection: "column", flexGrow: 1, flexShrink: 1, paddingX: 2, paddingTop: 1 });
  root.add(main);
  const header = new BoxRenderable(renderer, { flexDirection: "row", flexShrink: 0, paddingX: 1 });
  const headerAvatar = text({ width: BIG_W, height: BIG_H, wrapMode: "none" });
  const headerInfo = new BoxRenderable(renderer, { flexDirection: "column", flexGrow: 1, marginLeft: 3, justifyContent: "center" });
  const headerName = text();
  const headerAbout = text({ wrapMode: "word" });
  const headerStatus = text({ marginTop: 1, wrapMode: "none", truncate: true });
  for (const n of [headerName, headerAbout, headerStatus]) headerInfo.add(n);
  header.add(headerAvatar);
  header.add(headerInfo);
  const rule = text({ marginTop: 1, wrapMode: "none" });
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
  const working = text({ paddingX: 1, wrapMode: "none", truncate: true, visible: false });
  const jump = text({ alignSelf: "center", wrapMode: "none", visible: false });
  jump.onMouseDown = () => scroll.scrollTo(Infinity);
  const composer = new BoxRenderable(renderer, {
    flexDirection: "row",
    flexShrink: 0,
    border: true,
    borderStyle: "rounded",
    paddingX: 1,
    bottomTitle: " enter send · ^j new line ",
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
  const flash = text({ paddingX: 1, wrapMode: "none", truncate: true, paddingBottom: 1 });
  for (const n of [header, rule, scroll, working, jump, composer, flash]) main.add(n);

  // ---- the sidebar --------------------------------------------------------------------

  const innerSideWidth = () => Math.max(10, (side.width || 40) - 3 - 1);

  function sizeSide() {
    const w = renderer.width;
    side.width = Math.max(30, Math.min(58, Math.floor(w * 0.34)));
  }

  function drawSide() {
    const t = th();
    const width = innerSideWidth();
    const unread = bots.reduce((n, b) => n + b.unread, 0);
    sideTitle.content = styled(bold(fg(t.fg)("btr bots")));
    sideUnread.content = styled(fg(unread ? t.fgSubtle : t.fgDim)(unread ? `${unread} unread` : "all read"));

    clearChildren(grid);
    const starred = bots.filter((b) => b.starred);
    const cols = Math.max(1, Math.floor((width + 2) / CELL_W));
    for (let i = 0; i < starred.length; i += cols) {
      const row = new BoxRenderable(renderer, { flexDirection: "row", flexShrink: 0 });
      for (const b of starred.slice(i, i + cols)) row.add(gridCell(b));
      grid.add(row);
    }
    grid.visible = starred.length > 0;

    clearChildren(list);
    let group = "";
    bots.forEach((b, i) => {
      if (b.group !== group) {
        group = b.group;
        list.add(text({ content: styled(...sectionTitle(t, group.toUpperCase(), width)), marginTop: list.getChildren().length ? 1 : 0, wrapMode: "none" }));
      }
      list.add(listRow(b, i, width));
    });

    const hint = (k: string, d: string) => [fg(t.fgSubtle)(k), fg(t.fgDim)(` ${d}`)];
    const sep = fg(t.fgGutter)(" · ");
    sideFoot.content =
      focus === "side"
        ? styled(...hint("↑↓", "pick"), sep, ...hint("enter", "open"), sep, ...hint("s", "star"), sep, ...hint("tab", "chat"))
        : styled(...hint("esc", "bots"), sep, ...hint("^x", "stop"), sep, ...hint("^c", "quit"));
  }

  function gridCell(b: Bot) {
    const t = th();
    const i = bots.indexOf(b);
    const cell = new BoxRenderable(renderer, { flexDirection: "column", flexShrink: 0, width: CELL_W, alignItems: "flex-start" });
    cell.add(text({ content: bigAvatar(b.id, b.color), width: BIG_W, height: BIG_H, wrapMode: "none" }));
    const isOpen = b === open;
    const name = truncate((b.unread ? "• " : "") + b.name, BIG_W);
    const picked = focus === "side" && i === cursor;
    const label = picked ? bg(blend(surface(), t.info, 0.45))(fg(t.fg)(name)) : isOpen ? bold(fg(t.fg)(name)) : fg(t.fgMuted)(name);
    cell.add(text({ content: styled(label), wrapMode: "none" }));
    cell.onMouseDown = () => openBot(b);
    return cell;
  }

  function listRow(b: Bot, i: number, width: number) {
    const t = th();
    const isOpen = b === open;
    const picked = focus === "side" && i === cursor;
    const row = new BoxRenderable(renderer, {
      flexDirection: "row",
      flexShrink: 0,
      backgroundColor: picked ? blend(surface(), t.info, 0.25) : isOpen ? blend(surface(), t.fg, 0.08) : "transparent",
    });
    row.add(text({ content: miniAvatar(b.color), width: MINI_W, height: 2, wrapMode: "none" }));
    const last = b.messages.at(-1);
    const time = last ? shortTime(last.ts) : "";
    const room = Math.max(4, width - MINI_W - 1);
    const badge = b.unread ? ` ●` : "";
    const nameRoom = Math.max(1, room - time.length - badge.length - 1);
    const name = truncate(b.name, nameRoom);
    const pad = " ".repeat(Math.max(1, room - name.length - time.length - badge.length));
    const busy = activity.has(b.id);
    const line2 = busy ? `${SPINNER[frame % SPINNER.length]} ${activity.get(b.id) || "writing"}…` : last ? preview(last.role === "user" ? `You: ${last.text}` : last.text) : "No messages yet";
    const col = new BoxRenderable(renderer, { flexDirection: "column", flexGrow: 1, marginLeft: 1 });
    col.add(
      text({
        content: styled(
          isOpen || b.unread ? bold(fg(t.fg)(name)) : fg(t.fgSubtle)(name),
          fg(t.fgDim)(pad + time),
          fg(t.info)(badge),
        ),
        wrapMode: "none",
      }),
    );
    col.add(text({ content: styled(fg(busy ? t.info : b.unread ? t.fgSubtle : t.fgDim)(truncate(line2, room))), wrapMode: "none" }));
    row.add(col);
    row.onMouseDown = () => openBot(b);
    return row;
  }

  // ---- the chat pane ------------------------------------------------------------------

  /** The streaming reply's markdown node, while the open bot is answering. */
  let replyNode: MarkdownRenderable | null = null;

  function drawHeader() {
    const t = th();
    headerAvatar.content = bigAvatar(open.id, open.color);
    headerName.content = styled(bold(fg(open.color)(open.name)), fg(t.fgDim)(`  ${open.group}`));
    headerAbout.content = styled(fg(t.fgMuted)(open.about));
    const busy = activity.get(open.id);
    headerStatus.content =
      busy !== undefined
        ? styled(fg(t.info)(`${SPINNER[frame % SPINNER.length]} ${busy || "writing"}…`))
        : styled(fg(t.fgDim)(`${open.messages.length} messages · tools ${open.allowTools ? "allowed" : "declined"}`));
    rule.content = styled(fg(t.separator)("─".repeat(Math.max(1, (main.width || 80) - 4))));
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
      return { box: text({ content: styled(fg(t.warning)(m.text)), wrapMode: "word" }), md: null };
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
    if (!open.messages.length) messages.add(text({ content: styled(fg(th().fgDim)(`Say hello to ${open.name}.`)) }));
    scroll.scrollTo(Infinity);
  }

  function append(m: BotMessage, streaming = false) {
    if (!open.messages.length || messages.getChildren().length === 0) return drawMessages();
    if (open.messages.length === 1) clearChildren(messages);
    const { box, md } = messageNode(m, streaming);
    messages.add(box);
    if (streaming) replyNode = md;
    scroll.scrollTo(Infinity);
  }

  function drawComposer() {
    const t = th();
    const on = focus === "composer";
    composer.borderColor = on ? t.info : t.separator;
    composer.bottomTitle = activity.has(open.id) ? " ^x stop · enter send · ^j new line " : " enter send · ^j new line ";
    input.placeholder = `Message ${open.name}`;
    input.placeholderColor = t.fgDim;
    input.textColor = t.fg;
    side.borderColor = t.separator;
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
    flash.content = flashText ? styled(fg(t.fgMuted)(flashText)) : "";
    flash.visible = !!flashText;
  }

  function drawAll() {
    sizeSide();
    drawSide();
    drawHeader();
    drawComposer();
    drawTicker();
  }

  function say(message: string, ms = 2000) {
    flashText = message;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      flashText = "";
      drawTicker();
    }, ms);
    drawTicker();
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
  }

  function setFocus(f: typeof focus) {
    focus = f;
    if (f === "composer") input.focus();
    else input.blur();
    drawAll();
  }

  const runner = new BotRunner({
    onChunk(b, chunk) {
      let last = b.messages.at(-1);
      if (!last || last.role !== "bot" || !activity.has(b.id) || !replying.has(b.id)) {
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
      activity.set(b.id, what);
      if (b === open) drawHeader();
      drawTicker();
    },
    onDone(b, error) {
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
      bots = sortBots(bots);
      cursor = bots.indexOf(open);
      drawAll();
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
    bots = sortBots(bots);
    cursor = bots.indexOf(open);
    void runner.send(open, value);
    drawAll();
  }
  input.onSubmit = () => send();

  function quit() {
    runner.stopAll();
    clearInterval(ticker);
    renderer.destroy();
    if (!opts.renderer) process.exit(0);
  }

  // ---- keys ---------------------------------------------------------------------------

  function onKey(key: KeyEvent) {
    if (key.ctrl && key.name === "c") {
      key.preventDefault();
      if (input.plainText && focus === "composer") return input.setText("");
      if (Date.now() - lastCtrlC < 1500) return quit();
      lastCtrlC = Date.now();
      return say("Press ctrl+c again to quit", 1500);
    }
    if (key.ctrl && key.name === "x") {
      key.preventDefault();
      if (runner.busy.has(open.id)) {
        runner.cancel(open);
        say(`Stopped ${open.name}`);
      }
      return;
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

    // The sidebar has the keys.
    key.preventDefault();
    const move = (d: number) => {
      cursor = (cursor + d + bots.length) % bots.length;
      openBot(bots[cursor]!, false);
    };
    if (key.name === "up" || key.name === "k") return move(-1);
    if (key.name === "down" || key.name === "j") return move(1);
    if (key.name === "return" || key.name === "right" || key.name === "l") return openBot(bots[cursor]!);
    if (key.name === "escape") return setFocus("composer");
    if (key.name === "s") {
      const b = bots[cursor]!;
      b.starred = !b.starred;
      void saveBot(b);
      return drawSide();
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
  say(`Bots live in ${botsDir()}: edit a file there to change one`, 4000);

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
