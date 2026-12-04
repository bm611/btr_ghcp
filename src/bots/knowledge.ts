import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, join, relative } from "node:path";
import { type Bot, knowledgeDir } from "./store";

/** File types read as knowledge. */
const TEXT = new Set([".md", ".markdown", ".txt", ".csv", ".tsv", ".sql", ".json", ".yaml", ".yml", ".toml", ".py", ".rst"]);
/** Most read from one file, and from all of a bot's files together. */
export const FILE_LIMIT = 64 * 1024;
export const TOTAL_LIMIT = 256 * 1024;
const DEPTH = 4;

export type KnowledgeFile = {
  /** As shown to the bot and the user: relative to the folder it came from. */
  name: string;
  path: string;
  text: string;
  bytes: number;
  truncated: boolean;
};

export type Knowledge = {
  files: KnowledgeFile[];
  bytes: number;
  /** Files left out because the total was reached. */
  skipped: string[];
};

const expand = (p: string) => (p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);

async function walk(dir: string, depth: number, out: string[]) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith(".") || e.name === "node_modules") continue;
    const p = join(dir, e.name);
    if (e.isDirectory() && depth > 0) await walk(p, depth - 1, out);
    else if (e.isFile() && TEXT.has(extname(e.name).toLowerCase())) out.push(p);
  }
}

/** Everything a bot knows: its knowledge folder (less the README there), then its extra paths. */
export async function loadKnowledge(bot: Bot): Promise<Knowledge> {
  const own = knowledgeDir(bot.id);
  const found: { path: string; base: string }[] = [];
  for (const root of [own, ...bot.knowledge.map(expand)]) {
    const info = await stat(root).catch(() => null);
    if (!info) continue;
    if (info.isFile()) found.push({ path: root, base: join(root, "..") });
    else {
      const paths: string[] = [];
      await walk(root, DEPTH, paths);
      for (const p of paths) if (!(root === own && basename(p) === "README.md" && join(own, "README.md") === p)) found.push({ path: p, base: root === own ? root : join(root, "..") });
    }
  }
  const k: Knowledge = { files: [], bytes: 0, skipped: [] };
  const seen = new Set<string>();
  for (const { path, base } of found) {
    if (seen.has(path)) continue;
    seen.add(path);
    const name = relative(base, path) || basename(path);
    if (k.bytes >= TOTAL_LIMIT) {
      k.skipped.push(name);
      continue;
    }
    const file = Bun.file(path);
    const room = Math.min(FILE_LIMIT, TOTAL_LIMIT - k.bytes);
    const text = await file
      .slice(0, room)
      .text()
      .catch(() => null);
    if (text === null) continue;
    const bytes = Buffer.byteLength(text);
    k.files.push({ name, path, text, bytes, truncated: file.size > room });
    k.bytes += bytes;
  }
  return k;
}

/** The knowledge as the bot reads it, in the first prompt of a session. */
export function knowledgeBlock(k: Knowledge): string {
  if (!k.files.length) return "";
  const docs = k.files.map((f) => `<document name="${f.name}"${f.truncated ? ' truncated="true"' : ""}>\n${f.text.trim()}\n</document>`);
  if (k.skipped.length) docs.push(`<note>Left out for size: ${k.skipped.join(", ")}</note>`);
  return `<knowledge>\n${docs.join("\n")}\n</knowledge>`;
}

/** "5 files · 42 KB" */
export function describeKnowledge(k: Knowledge | undefined): string {
  if (!k) return "";
  if (!k.files.length) return "no knowledge files";
  const kb = Math.max(1, Math.round(k.bytes / 1024));
  return `${k.files.length} file${k.files.length === 1 ? "" : "s"} · ${kb} KB${k.skipped.length ? ` · ${k.skipped.length} left out` : ""}`;
}
