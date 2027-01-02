// Extracts LaTeX math from Markdown before CommonMark / remark-gfm parses it, so:
// - \( ... \) and \[ ... \] are not stripped by Markdown backslash escaping
// - _ and * inside math are never turned into emphasis
// - | inside math does not split GFM table cells
// - prices ($5 and $10), shell variables ($HOME, $PATH, ${HOME}), and code stay plain text
// - unclosed display formulas while streaming render quietly instead of flickering or showing errors

export interface MathSegment {
  kind: "inline" | "display" | "pending";
  /** Clean LaTeX source (without outer $, $$, \(, \), \[, \]; kept intact for bare \begin{...}). */
  source: string;
  /** Original raw text including delimiters (for quiet fallback or pending display). */
  raw: string;
}

export interface MathPreprocessResult {
  markdown: string;
  segments: MathSegment[];
  nonce: string;
  hasMath: boolean;
}

/** Standard KaTeX display math environments supported bare (without $$/\[...\]). */
export const MATH_ENVIRONMENTS: ReadonlySet<string> = new Set([
  "align", "align*", "alignat", "alignat*", "aligned", "alignedat",
  "array", "darray", "subarray",
  "Bmatrix", "bmatrix", "matrix", "pmatrix", "smallmatrix", "Vmatrix", "vmatrix",
  "cases", "dcases", "rcases", "drcases",
  "CD",
  "equation", "equation*",
  "gather", "gather*", "gathered",
  "split",
]);

const ENV_BEGIN_RE = /^\\begin\{([A-Za-z]+\*?)\}/;
const SUFFIX_RE = /^(?:th|st|nd|rd|s)(?![A-Za-z0-9_])/;
const LIST_LINE_RE = /^\s*(?:[-*+]|\d+[.)])\s/;

const isSpace = (ch: string | undefined) => ch === " " || ch === "\t" || ch === "\r" || ch === "\n";
const isDigit = (ch: string | undefined) => ch !== undefined && ch >= "0" && ch <= "9";
const isAsciiWord = (ch: string | undefined) =>
  ch !== undefined && ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9") || ch === "_");

/** Counts consecutive backslashes immediately before index `idx`. */
function backslashesBefore(s: string, idx: number): number {
  let n = 0;
  for (let j = idx - 1; j >= 0 && s[j] === "\\"; j--) n++;
  return n;
}

/** Returns the blockquote prefix (e.g. `> ` or `> > `) at the start of the line containing `pos`, if any. */
function lineBlockquotePrefix(s: string, pos: number): string {
  const lineStart = s.lastIndexOf("\n", pos - 1) + 1;
  const before = s.slice(lineStart, pos);
  const m = /^([ \t]*(?:>[ \t]?)+)/.exec(before);
  return m ? m[1]! : "";
}

/** Strips matching blockquote prefixes (`> `) from subsequent lines of a multi-line display formula. */
function stripBlockquote(tex: string, quotePrefix: string): string {
  if (!quotePrefix) return tex;
  const depth = (quotePrefix.match(/>/g) ?? []).length;
  if (!depth) return tex;
  const re = new RegExp(`^[ \\t]*(?:>[ \\t]?){1,${depth}}`);
  return tex.split("\n").map((line, i) => (i === 0 ? line : line.replace(re, ""))).join("\n");
}

/** Checks if `s` at line start `pos` opens a fenced code block (``` or ~~~). */
function matchFenceStart(s: string, pos: number): { char: string; len: number; lineEnd: number } | null {
  let i = pos;
  // Allow blockquote markers and up to 3 spaces before the fence.
  while (i < s.length) {
    let spaces = 0;
    while (i < s.length && s[i] === " " && spaces < 3) { i++; spaces++; }
    if (s[i] === ">") {
      i++;
      if (s[i] === " ") i++;
      continue;
    }
    break;
  }
  const ch = s[i];
  if (ch !== "`" && ch !== "~") return null;
  let len = 0;
  while (i + len < s.length && s[i + len] === ch) len++;
  if (len < 3) return null;
  const nl = s.indexOf("\n", i + len);
  const lineEnd = nl === -1 ? s.length : nl + 1;
  // CommonMark: backtick fence info string cannot contain backticks.
  if (ch === "`" && s.slice(i + len, lineEnd).includes("`")) return null;
  return { char: ch, len, lineEnd };
}

/** Checks if a line starting at `pos` closes a fenced code block of `fenceChar` with at least `fenceLen`. */
function isFenceClose(s: string, pos: number, fenceChar: string, fenceLen: number): number {
  let i = pos;
  while (i < s.length) {
    let spaces = 0;
    while (i < s.length && s[i] === " " && spaces < 3) { i++; spaces++; }
    if (s[i] === ">") {
      i++;
      if (s[i] === " ") i++;
      continue;
    }
    break;
  }
  let len = 0;
  while (i + len < s.length && s[i + len] === fenceChar) len++;
  if (len < fenceLen) return -1;
  let j = i + len;
  while (j < s.length && (s[j] === " " || s[j] === "\t" || s[j] === "\r")) j++;
  if (j < s.length && s[j] !== "\n") return -1;
  return j < s.length ? j + 1 : j;
}

/** Scans past a matching Markdown link/image destination `(...)` starting at the `(`. Returns end index or -1. */
function scanLinkDest(s: string, openParen: number): number {
  let depth = 0;
  for (let i = openParen; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\n") return -1;
    if (ch === "\\" && i + 1 < s.length) { i++; continue; }
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/** Finds matching `\end{env}` starting from `from`, handling nested `\begin{env}...\end{env}`. */
function findMatchingEnvEnd(s: string, from: number, envName: string): number {
  const openTag = `\\begin{${envName}}`;
  const closeTag = `\\end{${envName}}`;
  let depth = 1;
  let i = from;
  while (i < s.length) {
    const nextOpen = s.indexOf(openTag, i);
    const nextClose = s.indexOf(closeTag, i);
    if (nextClose === -1) return -1;
    if (nextOpen !== -1 && nextOpen < nextClose) {
      if (backslashesBefore(s, nextOpen) % 2 === 0) depth++;
      i = nextOpen + openTag.length;
    } else {
      if (backslashesBefore(s, nextClose) % 2 === 0) {
        depth--;
        if (depth === 0) return nextClose + closeTag.length;
      }
      i = nextClose + closeTag.length;
    }
  }
  return -1;
}

/** Checks if a `$` at `closeIdx` is a valid closing delimiter for inline `$...$`. */
function isValidInlineDollarClose(s: string, openIdx: number, closeIdx: number): boolean {
  if (closeIdx <= openIdx + 1) return false;
  if (isSpace(s[closeIdx - 1])) return false;
  const after = s[closeIdx + 1];
  if (after === "$" || isDigit(after) || after === "{") return false;
  if (isAsciiWord(after)) {
    // Allow natural English suffixes like `$n$th`, `$k$th`, `$x$s`, `$1$st`, `$2$nd`, `$3$rd`,
    // while rejecting shell variable chains like `$HOME/$PATH` or `$A:$B`.
    if (!SUFFIX_RE.test(s.slice(closeIdx + 1))) return false;
  }
  return true;
}

/**
 * Replaces LaTeX math segments with unique placeholders that survive CommonMark + remark-gfm.
 * Returns the original text unchanged (and `hasMath: false`) when no math is present.
 */
export function preprocessMath(input: string, opts?: { streaming?: boolean }): MathPreprocessResult {
  if (!input || (!input.includes("$") && !input.includes("\\"))) {
    return { markdown: input, segments: [], nonce: "", hasMath: false };
  }

  const streaming = Boolean(opts?.streaming);
  let nonce = "\uE000ZM";
  while (input.includes(nonce)) nonce += "x";

  const segments: MathSegment[] = [];
  const placeholder = (seg: MathSegment): string => {
    const idx = segments.length;
    segments.push(seg);
    return `${nonce}:${idx}\uE001`;
  };

  let out = "";
  let i = 0;
  let atLineStart = true;
  let prevLineBlank = true;
  let prevNonBlankWasList = false;
  let inIndentedCode = false;

  const advanceLineState = (chunk: string) => {
    const lastNl = chunk.lastIndexOf("\n");
    if (lastNl === -1) {
      if (chunk.length > 0) atLineStart = false;
      return;
    }
    atLineStart = lastNl === chunk.length - 1;
    // Update blank/list tracking based on the last complete line in chunk.
    const beforeLastNl = chunk.slice(0, lastNl);
    const prevNl = beforeLastNl.lastIndexOf("\n");
    const lastLine = beforeLastNl.slice(prevNl + 1);
    if (lastLine.trim() === "") {
      prevLineBlank = true;
      inIndentedCode = false;
    } else {
      prevLineBlank = false;
      prevNonBlankWasList = LIST_LINE_RE.test(lastLine);
    }
  };

  while (i < input.length) {
    // 1. Line-start constructs: fenced code blocks and 4-space indented code blocks.
    if (atLineStart) {
      const fence = matchFenceStart(input, i);
      if (fence) {
        let j = fence.lineEnd;
        while (j < input.length) {
          const closed = isFenceClose(input, j, fence.char, fence.len);
          if (closed !== -1) { j = closed; break; }
          const nl = input.indexOf("\n", j);
          j = nl === -1 ? input.length : nl + 1;
        }
        const block = input.slice(i, j);
        out += block;
        i = j;
        atLineStart = true;
        prevLineBlank = false;
        prevNonBlankWasList = false;
        inIndentedCode = false;
        continue;
      }

      // Check for indented code block (4+ leading spaces or tab after a blank line, outside lists).
      const nl = input.indexOf("\n", i);
      const lineEnd = nl === -1 ? input.length : nl + 1;
      const line = input.slice(i, lineEnd);
      const isBlank = line.trim() === "";
      if (isBlank) {
        out += line;
        i = lineEnd;
        atLineStart = true;
        prevLineBlank = true;
        continue;
      }
      const indented = line.startsWith("    ") || line.startsWith("\t");
      if (indented && (inIndentedCode || (prevLineBlank && !prevNonBlankWasList))) {
        inIndentedCode = true;
        out += line;
        i = lineEnd;
        atLineStart = true;
        prevLineBlank = false;
        continue;
      }
      inIndentedCode = false;
      prevLineBlank = false;
      prevNonBlankWasList = LIST_LINE_RE.test(line);
      atLineStart = false;
    }

    const ch = input[i]!;

    if (ch === "\n") {
      out += ch;
      i++;
      atLineStart = true;
      continue;
    }

    // 2. Inline code spans: exact backtick run length.
    if (ch === "`") {
      let ticks = 0;
      while (i + ticks < input.length && input[i + ticks] === "`") ticks++;
      let j = i + ticks;
      let found = -1;
      while (j < input.length) {
        if (input[j] === "`") {
          let run = 0;
          while (j + run < input.length && input[j + run] === "`") run++;
          if (run === ticks) { found = j + run; break; }
          j += run;
        } else {
          j++;
        }
      }
      if (found !== -1) {
        const span = input.slice(i, found);
        out += span;
        advanceLineState(span);
        i = found;
        continue;
      }
      // Unclosed backticks: emit literally so they don't eat the rest of the message.
      out += input.slice(i, i + ticks);
      i += ticks;
      continue;
    }

    // 3. Markdown link/image destination `](...)` — don't parse `$` inside URLs.
    if (ch === "]" && input[i + 1] === "(" && backslashesBefore(input, i) % 2 === 0) {
      const end = scanLinkDest(input, i + 1);
      if (end !== -1) {
        out += input.slice(i, end);
        i = end;
        continue;
      }
    }

    // 4. Autolinks `<https://...>` / `<http://...>` — don't parse `$` inside URLs.
    if (ch === "<" && (input.startsWith("<http://", i) || input.startsWith("<https://", i))) {
      const close = input.indexOf(">", i + 1);
      const nl = input.indexOf("\n", i + 1);
      if (close !== -1 && (nl === -1 || close < nl)) {
        out += input.slice(i, close + 1);
        i = close + 1;
        continue;
      }
    }

    // 5. Backslash constructs: \\, \$, \[, \(, \begin{env}.
    if (ch === "\\") {
      const next = input[i + 1];

      // Escaped backslash or escaped dollar: emit verbatim so `\\(` or `\$` is not math.
      if (next === "\\" || next === "$") {
        out += input.slice(i, i + 2);
        i += 2;
        continue;
      }

      // Display math: \[ ... \]
      if (next === "[") {
        const quote = lineBlockquotePrefix(input, i);
        let j = i + 2;
        let closePos = -1;
        while (j < input.length) {
          if (input[j] === "\\" && input[j + 1] === "]" && backslashesBefore(input, j) % 2 === 0) {
            closePos = j;
            break;
          }
          j++;
        }
        if (closePos !== -1) {
          const raw = input.slice(i, closePos + 2);
          const inner = stripBlockquote(input.slice(i + 2, closePos), quote).trim();
          if (inner) {
            out += placeholder({ kind: "display", source: inner, raw });
          } else {
            out += raw;
          }
          advanceLineState(raw);
          i = closePos + 2;
          continue;
        }
        if (streaming) {
          const raw = input.slice(i);
          const inner = stripBlockquote(input.slice(i + 2), quote).trim();
          out += placeholder({ kind: "pending", source: inner, raw });
          i = input.length;
          break;
        }
        out += "\\[";
        i += 2;
        continue;
      }

      // Inline math: \( ... \)
      if (next === "(") {
        let j = i + 2;
        let closePos = -1;
        while (j < input.length) {
          if (input[j] === "\n") {
            // Stop at blank line (paragraph break).
            let k = j + 1;
            while (k < input.length && (input[k] === " " || input[k] === "\t" || input[k] === "\r")) k++;
            if (input[k] === "\n") break;
          }
          if (input[j] === "\\" && input[j + 1] === ")" && backslashesBefore(input, j) % 2 === 0) {
            closePos = j;
            break;
          }
          j++;
        }
        if (closePos !== -1) {
          const raw = input.slice(i, closePos + 2);
          const inner = input.slice(i + 2, closePos).trim();
          if (inner) {
            out += placeholder({ kind: "inline", source: inner, raw });
          } else {
            out += raw;
          }
          advanceLineState(raw);
          i = closePos + 2;
          continue;
        }
        if (streaming) {
          const raw = input.slice(i);
          out += placeholder({ kind: "pending", source: input.slice(i + 2).trim(), raw });
          i = input.length;
          break;
        }
        out += "\\(";
        i += 2;
        continue;
      }

      // Bare LaTeX display environments: \begin{align}...\end{align}, etc.
      if (input.startsWith("\\begin{", i)) {
        const m = ENV_BEGIN_RE.exec(input.slice(i));
        const envName = m?.[1];
        if (envName && MATH_ENVIRONMENTS.has(envName)) {
          const quote = lineBlockquotePrefix(input, i);
          const endPos = findMatchingEnvEnd(input, i + m![0].length, envName);
          if (endPos !== -1) {
            const raw = input.slice(i, endPos);
            const cleaned = stripBlockquote(raw, quote).trim();
            out += placeholder({ kind: "display", source: cleaned, raw });
            advanceLineState(raw);
            i = endPos;
            continue;
          }
          if (streaming) {
            const raw = input.slice(i);
            const cleaned = stripBlockquote(raw, quote).trim();
            out += placeholder({ kind: "pending", source: cleaned, raw });
            i = input.length;
            break;
          }
        }
      }

      out += ch;
      i++;
      continue;
    }

    // 6. Display math `$$ ... $$`
    if (ch === "$" && input[i + 1] === "$") {
      // Three or more consecutive `$` (e.g. `$$$`) — don't misparse as empty display math.
      if (input[i + 2] === "$") {
        let run = 0;
        while (i + run < input.length && input[i + run] === "$") run++;
        out += input.slice(i, i + run);
        i += run;
        continue;
      }
      const quote = lineBlockquotePrefix(input, i);
      let j = i + 2;
      let closePos = -1;
      while (j < input.length) {
        // A code block in between means these were two separate "$$", such as the shell's process number.
        if (input[j] === "\n" && matchFenceStart(input, j + 1)) break;
        if (input[j] === "$" && input[j + 1] === "$" && backslashesBefore(input, j) % 2 === 0) {
          closePos = j;
          break;
        }
        j++;
      }
      if (closePos !== -1) {
        const raw = input.slice(i, closePos + 2);
        const inner = stripBlockquote(input.slice(i + 2, closePos), quote).trim();
        if (inner) {
          out += placeholder({ kind: "display", source: inner, raw });
        } else {
          out += raw;
        }
        advanceLineState(raw);
        i = closePos + 2;
        continue;
      }
      if (streaming) {
        const raw = input.slice(i);
        const inner = stripBlockquote(input.slice(i + 2), quote).trim();
        out += placeholder({ kind: "pending", source: inner, raw });
        i = input.length;
        break;
      }
      out += "$$";
      i += 2;
      continue;
    }

    // 7. Inline math `$ ... $`
    if (ch === "$") {
      const prev = i > 0 ? input[i - 1] : undefined;
      const next = input[i + 1];
      // Must not be preceded by ASCII word char or followed by whitespace/EOF/$.
      if (next && !isSpace(next) && next !== "$" && !isAsciiWord(prev)) {
        let j = i + 1;
        let closePos = -1;
        while (j < input.length) {
          const c = input[j]!;
          if (c === "\\" && j + 1 < input.length) {
            j += 2;
            continue;
          }
          if (c === "\n") {
            let k = j + 1;
            while (k < input.length && (input[k] === " " || input[k] === "\t" || input[k] === "\r")) k++;
            if (input[k] === "\n") break; // blank line ends paragraph
            if (matchFenceStart(input, j + 1)) break;
            j++;
            continue;
          }
          if (c === "$") {
            // Stop at the first unescaped `$`: either it validly closes this inline math,
            // or this opening `$` is literal (e.g. price `$5` before `$10` or `$x$`).
            if (isValidInlineDollarClose(input, i, j)) closePos = j;
            break;
          }
          j++;
        }
        if (closePos !== -1) {
          const raw = input.slice(i, closePos + 1);
          const inner = input.slice(i + 1, closePos);
          out += placeholder({ kind: "inline", source: inner, raw });
          advanceLineState(raw);
          i = closePos + 1;
          continue;
        }
      }
      out += ch;
      i++;
      continue;
    }

    out += ch;
    i++;
  }

  return {
    markdown: segments.length ? out : input,
    segments,
    nonce,
    hasMath: segments.length > 0,
  };
}
