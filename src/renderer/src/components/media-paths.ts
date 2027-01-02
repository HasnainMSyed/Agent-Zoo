// Extracts bare local media file paths (image, audio, video, PDF) from Markdown prose and inline code,
// skipping fenced code blocks, remote URLs, and paths already embedded via Markdown image/link syntax.

import { MEDIA_EXT } from "@shared/media";

const EXT_PATTERN = Object.keys(MEDIA_EXT)
  .map((ext) => ext.slice(1))
  .join("|");

// Matches local paths like `plots/fig1.png`, `./demo.mp4`, `/abs/path/paper.pdf`, `chart.svg`
// (not preceded by `://` or alphanumeric domain parts).
const BARE_PATH_RE = new RegExp(
  `(?<![A-Za-z0-9_@:])((?:\\.?\\.?\\/|\\/)?(?:[A-Za-z0-9_.-]+\\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*\\.(?:${EXT_PATTERN}))(?![A-Za-z0-9_/-])`,
  "gi",
);

const MD_REF_RE = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g;
const URL_RE = /\bhttps?:\/\/[^\s)>\]"'`]+/gi;
const FENCED_RE = /(?:^|\n)[ \t]*(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*(?:`{3,}|~{3,})[ \t]*(?=\n|$)|$)/g;

const MAX_BARE_PATHS = 12;

/**
 * Finds unique bare local media paths in Markdown text (outside fenced code blocks and remote URLs)
 * that are not already present as explicit Markdown images or links.
 */
export function extractLocalMediaPaths(markdown: string): string[] {
  if (!markdown || !markdown.includes(".")) return [];

  // Strip fenced code blocks first so code examples like `plt.savefig("plot.png")` are never treated as attachments.
  const withoutFences = markdown.replace(FENCED_RE, "\n");

  // Record paths already explicitly linked or embedded in Markdown so we don't duplicate them.
  const explicit = new Set<string>();
  for (const m of withoutFences.matchAll(MD_REF_RE)) {
    const target = m[1]?.replace(/^<|>$/g, "").trim();
    if (target) explicit.add(target);
  }

  // Strip explicit markdown links/images and remote http(s) URLs before scanning for bare paths.
  const stripped = withoutFences
    .replace(MD_REF_RE, " ")
    .replace(URL_RE, " ");

  const found: string[] = [];
  const seen = new Set<string>();

  for (const m of stripped.matchAll(BARE_PATH_RE)) {
    const candidate = m[1]?.trim();
    if (!candidate) continue;
    // Skip things that look like `example.com/a.png` (domain with dot before first slash).
    const firstSlash = candidate.indexOf("/");
    if (firstSlash > 0 && !candidate.startsWith("./") && !candidate.startsWith("../")) {
      const firstSeg = candidate.slice(0, firstSlash);
      if (/\.(com|org|net|io|dev|edu|gov|co|app|ai)$/i.test(firstSeg)) continue;
    }
    if (explicit.has(candidate) || seen.has(candidate)) continue;
    seen.add(candidate);
    found.push(candidate);
    if (found.length >= MAX_BARE_PATHS) break;
  }

  return found;
}
