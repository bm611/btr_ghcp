# btr

A terminal UI for GitHub Copilot and other [Agent Client Protocol](https://agentclientprotocol.com/) agents. btr runs an agent in the current directory and displays its session; the agent handles tools, MCP servers, skills, and compaction.

## Requirements

- Bun 1.3.14+
- The `copilot` CLI, or another ACP agent configured with `BTR_AGENT`

The default command is `copilot --acp --model auto`.

## Install and run

```sh
bun install
bun src/main.ts
```

```text
btr [options] [prompt]
btr bots

  -p, --print            Print a reply and exit (reads stdin when piped)
  -c, --continue         Continue the latest conversation in this directory
  -r, --resume [id]      Resume a conversation, or choose one
      --model <name>     Start with a model
      --mode <name>      Start in agent, plan, or autopilot mode
      --allow-all        With --print, approve every tool call
  -h, --help
  -v, --version
```

Set `BTR_AGENT="gemini --experimental-acp"` to use another agent. Agent stderr is written to `$TMPDIR/btr_ghcp-agent.log`; settings and prompt history are stored in `~/.btr` (override with `BTR_HOME`). Run `bun run demo` to explore the UI with a scripted agent.

## Interface

A new or cleared session opens on a dashboard: common actions with their shortcuts, the latest sessions for this directory, and the folder, git branch, model, and mode. Click a row to run it or resume that session. It gives way to the conversation as soon as you send something, and the sidebar stays hidden until then.

| Key | Action |
| --- | --- |
| `Enter` | Send a message, or queue it while the agent works |
| `Shift+Enter`, `Ctrl+J`, `Alt+Enter` | Insert a newline |
| `Ctrl+P` or `/` on an empty prompt | Open the command palette |
| `@` | Find and attach a file |
| `!` / `#` on an empty prompt | Run a shell command / add a note to instructions |
| `↑` / `↓`, `Ctrl+R` | Browse or search prompt history |
| `Ctrl+O`, `Alt+S` | Edit or stash the prompt |
| `Ctrl+V` | Paste an image (macOS); image files can also be dragged in |
| `Ctrl+F` | Search the transcript |
| `Esc` | Interrupt the current turn |
| `Ctrl+N`, `Ctrl+S` | Start a session / resume a session |
| `Ctrl+L`, `Shift+Tab` | Switch model / agent mode |
| `Ctrl+Y`, `Ctrl+D` | Toggle tool permissions / show details |
| `Ctrl+B`, `Ctrl+T` | Toggle sidebar / pin the to-do list |
| `PgUp` / `PgDn`, mouse wheel | Scroll; `Ctrl+End` jumps to the latest message |
| `?`, `Ctrl+G` | Show shortcuts |

During a turn, tool output and thinking stay compact; click an entry or press `Ctrl+D` to expand details. Finished turns fold into a summary with edited-file counts. Permission requests offer numbered choices, `a` to allow, `s` to allow for the session, and `d` to deny. The status line shows the model, permissions, mode, and context usage; the optional sidebar shows session details and changed files.

Use `Ctrl+P` to browse btr and agent commands. Common slash commands include `/new`, `/resume`, `/model`, `/mode`, `/permissions`, `/status`, `/copy`, `/export`, `/diff`, `/find`, `/wrap`, and `/theme`. Agent commands such as `/compact` and `/init` are passed through.

## Bots

`btr bots` opens a two-pane chat with one bot per team you work with: Analytics, Product, Engineering, Platform, Sales, Marketing and Support. Each bot is its own agent session with domain instructions, its own knowledge files and its own model. The left pane lists the bots by section (pinned first) with a number, the latest message and an unread mark; the right pane is the open bot's conversation, with its model in the header and its knowledge, session and tool settings under the composer.

| Key | Action |
| --- | --- |
| `Alt+1`…`Alt+9` | Open a bot by its number, from anywhere |
| `Ctrl+K` | Search the bots by name or team |
| `Ctrl+L` | Pick the open bot's model (saved with the bot) |
| `Ctrl+N` | Start the bot over in a new session, re-reading its instructions and knowledge |
| `Enter`, `Ctrl+J` | Send / insert a newline |
| `Esc`, `Tab` | Move between the composer and the bot list |
| `↑` / `↓`, `1`…`9`, `Enter`, `p` | In the list: move, open, pin or unpin |
| `Ctrl+X` | Stop the open bot's reply |
| `PgUp` / `PgDn`, `Ctrl+End` | Scroll, jump to the latest message |

**Teaching a bot your domain.** Drop text files (Markdown, CSV, SQL, JSON, YAML, text) into `~/.btr/bots/knowledge/<bot>/`: glossaries, metric definitions, table and event schemas, OKRs, past analyses. To share a folder that already exists, such as a docs checkout or a dbt project, list it in the bot's `"knowledge"` field. A new session sends the files (up to 64 KB each, 256 KB in all) ahead of the first message; press `Ctrl+N` after changing them.

**Bot files.** Each bot is `~/.btr/bots/<id>.json`, with its messages. Edit `name`, `group`, `color`, `about`, `instructions`, `knowledge`, `model` or `starred`, or copy a file to add a bot. A bot's session is reloaded on the next run when the agent supports it. Tool calls are declined unless the bot has `"allowTools": true`. Each bot's agent runs in its own folder under `~/.btr/bots/workspaces`.

## Appearance

The default `fx` themes use a monochrome palette; `auto` selects dark or light based on the terminal. `charm` and `daylight` offer alternate colors. Replies use glow-inspired Markdown styling, configurable from the palette or with `/markdown`.

## Development

```sh
bun start
bun run demo
bun test
bun run typecheck
```

The code is organized into `core/` (shared logic), `agent/` (ACP connection), `ui/` (rendering), and `tui/` (application and interactions). Tests use a scripted agent in `test/fixtures/fake-agent.ts`.

To extend btr, add commands in `tui/commands.ts`, themes in `ui/theme.ts`, settings in `tui/settings.ts`, prompt modes in `tui/modes.ts`, or agent updates in `tui/conversation.ts`.
