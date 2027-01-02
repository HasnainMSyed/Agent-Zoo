// Syntax highlighting for fenced code blocks using the already-installed CodeMirror / Lezer packages.
// Languages load on demand (same lazy chunks as FilesPane.tsx) and emit the existing .tok-* classes.

import { LanguageDescription, type Language } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { classHighlighter, highlightTree } from "@lezer/highlight";

export interface HighlightToken {
  text: string;
  cls?: string;
}

const LANG_ALIASES: Record<string, string> = {
  py: "python",
  python3: "python",
  rs: "rust",
  ts: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  shellsession: "shell",
  yml: "yaml",
  md: "markdown",
  tex: "stex",
  latex: "stex",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  h: "c",
  cs: "csharp",
  "c#": "csharp",
  rb: "ruby",
  kt: "kotlin",
  kts: "kotlin",
  hs: "haskell",
  jl: "julia",
  ml: "ocaml",
  pl: "perl",
  ps1: "powershell",
  pwsh: "powershell",
  matlab: "octave",
  dockerfile: "dockerfile",
  docker: "dockerfile",
  plaintext: "",
  text: "",
  txt: "",
};

const loaded = new Map<string, Language | null>();
const pending = new Map<string, Promise<Language | null>>();

function normalizeLang(raw?: string): string {
  if (!raw) return "";
  const clean = raw.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(LANG_ALIASES, clean) ? LANG_ALIASES[clean]! : clean;
}

function findDescription(lang: string): LanguageDescription | null {
  if (!lang) return null;
  return (
    LanguageDescription.matchLanguageName(languages, lang, true) ??
    LanguageDescription.matchFilename(languages, `file.${lang}`) ??
    null
  );
}

/** Synchronously returns a previously loaded language parser, or null if not loaded yet (or unknown). */
export function getLoadedLanguage(rawLang?: string): Language | null {
  const key = normalizeLang(rawLang);
  if (!key) return null;
  return loaded.get(key) ?? null;
}

/** Loads a CodeMirror/Lezer language parser on demand and caches it by normalized fence name. */
export function loadLanguage(rawLang?: string): Promise<Language | null> {
  const key = normalizeLang(rawLang);
  if (!key) return Promise.resolve(null);
  if (loaded.has(key)) return Promise.resolve(loaded.get(key)!);
  const inflight = pending.get(key);
  if (inflight) return inflight;

  const desc = findDescription(key);
  if (!desc) {
    loaded.set(key, null);
    return Promise.resolve(null);
  }

  const job = desc.load().then(
    (support) => {
      loaded.set(key, support.language);
      pending.delete(key);
      return support.language;
    },
    () => {
      loaded.set(key, null);
      pending.delete(key);
      return null;
    },
  );
  pending.set(key, job);
  return job;
}

/** Tokenizes `code` into plain and `.tok-*` styled spans using Lezer's `classHighlighter`. */
export function highlightCode(code: string, language: Language): HighlightToken[] {
  const tree = language.parser.parse(code);
  const tokens: HighlightToken[] = [];
  let pos = 0;

  highlightTree(tree, classHighlighter, (from, to, classes) => {
    if (from > pos) tokens.push({ text: code.slice(pos, from) });
    if (to > from) tokens.push({ text: code.slice(from, to), cls: classes });
    pos = to;
  });

  if (pos < code.length) tokens.push({ text: code.slice(pos) });
  return tokens;
}
