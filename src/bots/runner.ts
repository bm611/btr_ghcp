import type * as acp from "@agentclientprotocol/sdk";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type Agent, startAgent } from "../agent/connection";
import { errorText } from "../core/format";
import { botsDir, type Bot } from "./store";

export type RunnerEvents = {
  /** Text of the reply as it streams in. */
  onChunk: (bot: Bot, text: string) => void;
  /** What the agent is doing, such as a tool's title; "" when it is writing. */
  onActivity: (bot: Bot, what: string) => void;
  /** The turn ended; `error` is set when it failed. */
  onDone: (bot: Bot, error?: string) => void;
};

/** How many earlier messages a fresh session is given to pick up the thread. */
const CARRY_OVER = 12;

/**
 * One agent process per bot, started on the bot's first message, so bots can answer at the
 * same time. A bot's agent session is reloaded on the next run when the agent supports it;
 * otherwise a new session gets the bot's instructions and its latest messages.
 */
export class BotRunner {
  private agents = new Map<string, Agent>();
  private starting = new Map<string, Promise<{ agent: Agent; fresh: boolean }>>();
  /** Bots whose session is replaying history: those updates are not new replies. */
  private replaying = new Set<string>();
  readonly busy = new Set<string>();
  /** Bots that wrote some text, then used a tool: their next text starts a new paragraph. */
  private paused = new Map<string, boolean>();

  constructor(private events: RunnerEvents) {}

  private async start(bot: Bot): Promise<{ agent: Agent; fresh: boolean }> {
    const cwd = join(botsDir(), "workspaces", bot.id);
    await mkdir(cwd, { recursive: true });
    const agent = await startAgent(cwd, {
      onUpdate: (u) => this.onUpdate(bot, u),
      onPermission: async (req) => decide(bot, req),
    });
    let fresh = true;
    if (bot.sessionId && agent.capabilities.loadSession) {
      this.replaying.add(bot.id);
      try {
        await agent.loadSession(bot.sessionId);
        fresh = false;
      } catch {
        // The session is gone: start over below.
      } finally {
        this.replaying.delete(bot.id);
      }
    }
    if (fresh) await agent.newSession();
    bot.sessionId = agent.sessionId;
    this.agents.set(bot.id, agent);
    agent.exited.then(() => {
      this.agents.delete(bot.id);
      this.starting.delete(bot.id);
    });
    return { agent, fresh };
  }

  private onUpdate(bot: Bot, u: acp.SessionUpdate) {
    if (this.replaying.has(bot.id) || !this.busy.has(bot.id)) return;
    if (u.sessionUpdate === "agent_message_chunk" && u.content.type === "text") {
      this.events.onActivity(bot, "");
      const gap = this.paused.get(bot.id) ? "\n\n" : "";
      this.paused.set(bot.id, false);
      this.events.onChunk(bot, gap + u.content.text);
      return;
    }
    if (this.paused.has(bot.id)) this.paused.set(bot.id, true);
    if (u.sessionUpdate === "agent_thought_chunk") this.events.onActivity(bot, "thinking");
    else if (u.sessionUpdate === "tool_call" && u.title) this.events.onActivity(bot, u.title);
  }

  /** Sends `text` to the bot and resolves when the reply is done. */
  async send(bot: Bot, text: string) {
    if (this.busy.has(bot.id)) return;
    this.busy.add(bot.id);
    this.paused.delete(bot.id);
    this.events.onActivity(bot, "starting");
    try {
      let started = this.starting.get(bot.id);
      if (!started) {
        started = this.start(bot);
        this.starting.set(bot.id, started);
        started.catch(() => this.starting.delete(bot.id));
      }
      const { agent, fresh } = await started;
      let prompt = text;
      if (fresh) {
        // Only the first turn of a session carries the instructions and the history.
        this.starting.set(bot.id, Promise.resolve({ agent, fresh: false }));
        prompt = firstPrompt(bot, text);
      }
      this.events.onActivity(bot, "thinking");
      const res = await agent.prompt([{ type: "text", text: prompt }]);
      this.events.onDone(bot, res.stopReason === "refusal" ? "The agent declined to answer." : undefined);
    } catch (err) {
      this.events.onDone(bot, errorText(err));
    } finally {
      this.busy.delete(bot.id);
    }
  }

  cancel(bot: Bot) {
    if (this.busy.has(bot.id)) void this.agents.get(bot.id)?.cancel();
  }

  stopAll() {
    for (const a of this.agents.values()) a.stop();
    this.agents.clear();
  }
}

/** The bot's instructions, its latest messages, then the new one. */
export function firstPrompt(bot: Bot, text: string): string {
  const parts: string[] = [];
  if (bot.instructions.trim()) parts.push(`<instructions>\n${bot.instructions.trim()}\n</instructions>`);
  // The new message is already the last one in the list.
  const earlier = bot.messages.filter((m) => m.role !== "notice").slice(0, -1).slice(-CARRY_OVER);
  if (earlier.length > 1) {
    const lines = earlier.map((m) => `${m.role === "user" ? "User" : bot.name}: ${m.text}`);
    parts.push(`<earlier_conversation>\n${lines.join("\n\n")}\n</earlier_conversation>`);
  }
  if (!parts.length) return text;
  parts.push(text);
  return parts.join("\n\n");
}

/** Approves once when the bot allows tools, declines otherwise. */
function decide(bot: Bot, req: acp.RequestPermissionRequest): acp.RequestPermissionOutcome {
  const want = bot.allowTools ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
  const option = req.options.find((o) => want.includes(o.kind));
  return option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" };
}
