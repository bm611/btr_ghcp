import type * as acp from "@agentclientprotocol/sdk";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { choices, currentName, findChoice, selectOption } from "../agent/config-options";
import { type Agent, startAgent } from "../agent/connection";
import { routedModel } from "../agent/copilot";
import { errorText } from "../core/format";
import { type Knowledge, knowledgeBlock, loadKnowledge } from "./knowledge";
import { type Bot, botsDir } from "./store";

export type RunnerEvents = {
  /** Text of the reply as it streams in. */
  onChunk: (bot: Bot, text: string) => void;
  /** What the agent is doing, such as a tool's title; "" when it is writing. */
  onActivity: (bot: Bot, what: string) => void;
  /** The turn ended; `error` is set when it failed. */
  onDone: (bot: Bot, error?: string) => void;
  /** The bot's model, session or knowledge changed. */
  onInfo: (bot: Bot) => void;
};

/** How many earlier messages a fresh session is given to pick up the thread. */
const CARRY_OVER = 12;

/**
 * One agent process per bot, started on the bot's first message (or when its model is
 * picked), so bots can answer at the same time. A bot's agent session is reloaded on the
 * next run when the agent supports it; a new session's first prompt carries the bot's
 * instructions, its knowledge files and its latest messages.
 */
export class BotRunner {
  private agents = new Map<string, Agent>();
  private starting = new Map<string, Promise<Agent>>();
  /** Bots whose session has not had its first prompt, which carries the context. */
  private fresh = new Set<string>();
  /** Bots whose session is replaying history: those updates are not new replies. */
  private replaying = new Set<string>();
  readonly busy = new Set<string>();
  /** Bots that wrote some text, then used a tool: their next text starts a new paragraph. */
  private paused = new Map<string, boolean>();
  /** What Copilot's "auto" routed each bot's latest turn to. */
  private routed = new Map<string, string>();
  /** The knowledge each bot's current session was given. */
  readonly knowledge = new Map<string, Knowledge>();

  constructor(private events: RunnerEvents) {}

  /** The bot's agent, started with its session (reloaded or new) and its model applied. */
  ensure(bot: Bot): Promise<Agent> {
    let started = this.starting.get(bot.id);
    if (!started) {
      started = this.start(bot);
      this.starting.set(bot.id, started);
      started.catch(() => this.starting.delete(bot.id));
    }
    return started;
  }

  private async start(bot: Bot): Promise<Agent> {
    const cwd = join(botsDir(), "workspaces", bot.id);
    await mkdir(cwd, { recursive: true });
    const agent = await startAgent(cwd, {
      onUpdate: (u) => this.onUpdate(bot, agent, u),
      onPermission: async (req) => decide(bot, req),
    });
    let loaded = false;
    if (bot.sessionId && agent.capabilities.loadSession) {
      this.replaying.add(bot.id);
      try {
        await agent.loadSession(bot.sessionId);
        loaded = true;
      } catch {
        // The session is gone: start over below.
      } finally {
        this.replaying.delete(bot.id);
      }
    }
    if (!loaded) {
      await agent.newSession();
      this.fresh.add(bot.id);
    }
    bot.sessionId = agent.sessionId;
    this.agents.set(bot.id, agent);
    agent.exited.then(() => {
      this.agents.delete(bot.id);
      this.starting.delete(bot.id);
      this.events.onInfo(bot);
    });
    await this.applyModel(bot, agent);
    this.events.onInfo(bot);
    return agent;
  }

  private onUpdate(bot: Bot, agent: Agent, u: acp.SessionUpdate) {
    if (u.sessionUpdate === "config_option_update") {
      agent.configOptions = u.configOptions;
      return this.events.onInfo(bot);
    }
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
      const agent = await this.ensure(bot);
      let prompt = text;
      if (this.fresh.has(bot.id)) {
        this.events.onActivity(bot, "reading its knowledge");
        const k = await loadKnowledge(bot);
        this.knowledge.set(bot.id, k);
        prompt = firstPrompt(bot, text, knowledgeBlock(k));
        this.fresh.delete(bot.id);
      }
      this.events.onActivity(bot, "thinking");
      const res = await agent.prompt([{ type: "text", text: prompt }]);
      this.events.onDone(bot, res.stopReason === "refusal" ? "The agent declined to answer." : undefined);
      void this.refreshRouted(bot);
    } catch (err) {
      this.events.onDone(bot, errorText(err));
    } finally {
      this.busy.delete(bot.id);
    }
  }

  /** Starts the bot over in a new agent session, which rereads its instructions and knowledge. */
  async newSession(bot: Bot) {
    const agent = this.agents.get(bot.id);
    this.routed.delete(bot.id);
    this.knowledge.delete(bot.id);
    if (!agent) {
      bot.sessionId = undefined;
      this.starting.delete(bot.id);
      return this.events.onInfo(bot);
    }
    await agent.newSession();
    bot.sessionId = agent.sessionId;
    this.fresh.add(bot.id);
    await this.applyModel(bot, agent);
    this.events.onInfo(bot);
  }

  /** The models the bot's agent offers, and the one in use; null before the agent starts. */
  models(bot: Bot) {
    const agent = this.agents.get(bot.id);
    const o = agent && selectOption(agent.configOptions, "model");
    return o ? { list: choices(o), current: String(o.currentValue) } : null;
  }

  /** Switches the bot's model and remembers it for later sessions. */
  async setModel(bot: Bot, value: string) {
    const agent = await this.ensure(bot);
    const o = selectOption(agent.configOptions, "model");
    if (!o) throw new Error("this agent has no model option");
    if (o.currentValue !== value) await agent.setConfigOption(o.id, value);
    bot.model = choices(o).find((c) => c.value === value)?.name ?? value;
    this.routed.delete(bot.id);
    this.events.onInfo(bot);
  }

  private async applyModel(bot: Bot, agent: Agent) {
    const o = selectOption(agent.configOptions, "model");
    const match = bot.model && o ? findChoice(o, bot.model) : undefined;
    if (o && match && o.currentValue !== match.value) await agent.setConfigOption(o.id, match.value).catch(() => {});
  }

  /**
   * The model as shown: "Sonnet 5", or "Auto → Sonnet 5" once Copilot has routed a turn.
   * Before the agent starts it is the bot's saved choice, or "agent default".
   */
  modelLabel(bot: Bot): string {
    const agent = this.agents.get(bot.id);
    const name = agent ? currentName(agent.configOptions, "model") : "";
    if (!name) return bot.model || "agent default";
    const routed = this.routed.get(bot.id);
    return routed && selectOption(agent!.configOptions, "model")?.currentValue === "auto" ? `${name} → ${routed}` : name;
  }

  private async refreshRouted(bot: Bot) {
    const agent = this.agents.get(bot.id);
    if (!agent || selectOption(agent.configOptions, "model")?.currentValue !== "auto") return;
    const found = await routedModel(agent.sessionId);
    if (found && found !== this.routed.get(bot.id)) {
      this.routed.set(bot.id, found);
      this.events.onInfo(bot);
    }
  }

  running(bot: Bot) {
    return this.agents.has(bot.id);
  }

  cancel(bot: Bot) {
    if (this.busy.has(bot.id)) void this.agents.get(bot.id)?.cancel();
  }

  stopAll() {
    for (const a of this.agents.values()) a.stop();
    this.agents.clear();
  }
}

/** The bot's instructions, its knowledge, its latest messages, then the new one. */
export function firstPrompt(bot: Bot, text: string, knowledge = ""): string {
  const parts: string[] = [];
  if (bot.instructions.trim()) parts.push(`<instructions>\n${bot.instructions.trim()}\n</instructions>`);
  if (knowledge) parts.push(knowledge);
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
