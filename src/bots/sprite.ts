import { StyledText, type TextChunk, bg, fg } from "@opentui/core";
import { blend } from "../ui/text";

/**
 * Pixel avatars drawn with half blocks: each cell shows two pixels, the top one as the
 * ▀'s color and the bottom one as the cell's background, so a 12×12 sprite takes 12×6 cells.
 *
 * Pixels: "." clear, "X" body, "H" highlight, "S" shade, "E" eyes, "M" mouth.
 */
const BODY = [
  "...XXXXXX...",
  "..XHHXXXXX..",
  ".XHHXXXXXXS.",
  ".XHXXXXXXXS.",
  ".XXEEXXEEXS.",
  ".XXEEXXEEXS.",
  ".XXXXXXXXXS.",
  ".XXXMMMMXXS.",
  "..XXXXXXXS..",
  "...XXXXXS...",
  "..SS....SS..",
  "..SS....SS..",
];

/** Rows that replace the body's to vary it, chosen by the bot's id. */
const EARS = ["..XX....XX..", "..XHXXXXXX.."];
const ANTENNA = [".....SS.....", "...XXSSXX..."];
const DOT_EYES = [".XXXXXXXXXS.", ".XXEXXXXEXS."];
const MOUTHS = [".XXXMMMMXXS.", ".XXXXMMXXXS.", ".XXMXXXXMXS."];

/** The small avatar in the conversation list: 6 cells by 2 rows. */
const MINI = [".XXXX.", "XEXXEX", "XXMMXX", ".S..S."];

function hash(s: string) {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

/** The 12×12 sprite for a bot: the same id always gets the same face. */
export function spriteFor(id: string): string[] {
  const h = hash(id);
  const rows = [...BODY];
  const top = h % 3;
  if (top === 1) [rows[0], rows[1]] = [EARS[0]!, EARS[1]!];
  if (top === 2) [rows[0], rows[1]] = [ANTENNA[0]!, ANTENNA[1]!];
  if ((h >>> 3) % 2) [rows[4], rows[5]] = [DOT_EYES[0]!, DOT_EYES[1]!];
  rows[7] = MOUTHS[(h >>> 5) % MOUTHS.length]!;
  return rows;
}

function colors(base: string): Record<string, string> {
  return {
    X: base,
    H: blend(base, "#ffffff", 0.55),
    S: blend(base, "#000000", 0.35),
    E: blend(base, "#000000", 0.85),
    M: blend(base, "#000000", 0.6),
  };
}

/** Draws pixel rows (an even number of them) as styled text, one line per two rows. */
export function drawPixels(rows: string[], base: string, opts: { dim?: boolean } = {}): StyledText {
  const pal = colors(opts.dim ? blend(base, "#555555", 0.55) : base);
  const chunks: (TextChunk | string)[] = [];
  for (let y = 0; y < rows.length; y += 2) {
    if (y) chunks.push("\n");
    const a = rows[y]!;
    const b = rows[y + 1] ?? "";
    for (let x = 0; x < a.length; x++) {
      const top = pal[a[x]!];
      const bottom = pal[b[x] ?? "."];
      if (top && bottom) chunks.push(fg(top)(bg(bottom)("▀")));
      else if (top) chunks.push(fg(top)("▀"));
      else if (bottom) chunks.push(fg(bottom)("▄"));
      else chunks.push(" ");
    }
  }
  return new StyledText(chunks.map((c) => (typeof c === "string" ? { __isChunk: true, text: c } : c)));
}

export const bigAvatar = (id: string, color: string, dim = false) => drawPixels(spriteFor(id), color, { dim });
export const miniAvatar = (color: string) => drawPixels(MINI, color);

/** Cells a big avatar takes. */
export const BIG_W = 12;
export const BIG_H = 6;
export const MINI_W = 6;
