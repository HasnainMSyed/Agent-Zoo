import { createContext, memo, useContext, useEffect, useMemo, useState, type ComponentPropsWithoutRef } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { isRemoteHttpUrl, mediaKindForRef } from "@shared/media";
import { matchProviderLink } from "@shared/provider-links";
import { requestBrowserUrl } from "../browser-nav";
import { ZooContext } from "../together/ui";
import { getLoadedLanguage, highlightCode, loadLanguage } from "./code-highlight";
import { getLoadedKatex, loadKatex, renderKatexCached } from "./math-katex";
import { preprocessMath, type MathSegment } from "./math-parser";
import { extractLocalMediaPaths } from "./media-paths";
import { LocalMediaCard, MediaAttachments, RemoteMediaCard, RemoteMediaLink } from "./MediaView";
import "./rich-text.css";

/** Threshold above which streaming code blocks wait until the stream finishes before highlighting. */
const STREAM_HIGHLIGHT_MAX = 1500;

interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

/** Rehype plugin that turns math placeholders back into `<zoo-math>` nodes without touching `<code>` or `<pre>`. */
function rehypeRestoreMath(segments: MathSegment[], nonce: string) {
  const escaped = nonce.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tokenRe = new RegExp(`${escaped}:(\\d+)\uE001`, "g");

  return () => (tree: HastNode) => {
    const walk = (node: HastNode) => {
      if (!node.children || node.children.length === 0) return;
      if (node.type === "element" && (node.tagName === "code" || node.tagName === "pre")) return;

      const nextChildren: HastNode[] = [];
      let changed = false;

      for (const child of node.children) {
        if (child.type === "text" && child.value && child.value.includes(nonce)) {
          tokenRe.lastIndex = 0;
          let last = 0;
          let m: RegExpExecArray | null;
          while ((m = tokenRe.exec(child.value)) !== null) {
            if (m.index > last) nextChildren.push({ type: "text", value: child.value.slice(last, m.index) });
            nextChildren.push({
              type: "element",
              tagName: "zoo-math",
              properties: { "data-idx": m[1]! },
              children: [],
            });
            last = m.index + m[0].length;
            changed = true;
          }
          if (last < child.value.length) nextChildren.push({ type: "text", value: child.value.slice(last) });
        } else {
          walk(child);
          // Unwrap <p> elements that contain only display/pending math so block layout is clean and valid HTML.
          if (child.type === "element" && child.tagName === "p" && child.children && child.children.length > 0) {
            const hasBlockMath = child.children.some((c) => {
              if (c.type !== "element" || c.tagName !== "zoo-math") return false;
              const seg = segments[Number(c.properties?.["data-idx"])];
              return seg?.kind === "display" || seg?.kind === "pending";
            });
            const onlyBlockOrSpace = hasBlockMath && child.children.every((c) => {
              if (c.type === "text") return !c.value || c.value.trim() === "";
              if (c.type === "element" && c.tagName === "zoo-math") {
                const seg = segments[Number(c.properties?.["data-idx"])];
                return seg?.kind === "display" || seg?.kind === "pending";
              }
              return false;
            });
            if (onlyBlockOrSpace) {
              nextChildren.push({
                type: "element",
                tagName: "div",
                properties: { className: ["math-block-group"] },
                children: child.children.filter((c) => c.type === "element"),
              });
              changed = true;
              continue;
            }
          }
          nextChildren.push(child);
        }
      }

      if (changed) node.children = nextChildren;
    };

    walk(tree);
  };
}

function CopyLatexButton({ source }: { source: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(source);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard refused */ }
  };
  return (
    <button
      type="button"
      className={`math-copy ${copied ? "copied" : ""}`}
      onClick={copy}
      aria-label={copied ? "LaTeX copied" : "Copy LaTeX"}
      title="Copy LaTeX source"
    >
      {copied ? "Copied" : "Copy LaTeX"}
    </button>
  );
}

const MathView = memo(function MathView({
  seg,
  katex,
}: {
  seg: MathSegment;
  katex: ReturnType<typeof getLoadedKatex>;
}) {
  if (seg.kind === "pending") {
    return (
      <span className="math-pending" aria-label="Formula loading">
        <code>{seg.source || seg.raw}</code>
      </span>
    );
  }

  if (!katex) {
    return (
      <code className={seg.kind === "display" ? "math-fallback math-fallback-block" : "math-fallback"}>
        {seg.source}
      </code>
    );
  }

  const rendered = renderKatexCached(katex, seg.source, seg.kind === "display");
  if (!rendered.ok) {
    return (
      <code className={seg.kind === "display" ? "math-fallback math-fallback-block" : "math-fallback"}>
        {seg.raw}
      </code>
    );
  }

  if (seg.kind === "display") {
    return (
      <span className="math-display-wrap">
        <span className="math-display-scroll" dangerouslySetInnerHTML={{ __html: rendered.html }} />
        <CopyLatexButton source={seg.source} />
      </span>
    );
  }

  return <span className="math-inline" dangerouslySetInnerHTML={{ __html: rendered.html }} />;
});

const CodeBlock = memo(function CodeBlock({
  code,
  lang,
  streaming,
}: {
  code: string;
  lang?: string;
  streaming?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const skipHighlight = Boolean(streaming && code.length > STREAM_HIGHLIGHT_MAX);
  const [language, setLanguage] = useState(() => (skipHighlight ? null : getLoadedLanguage(lang)));

  useEffect(() => {
    if (!lang || skipHighlight) {
      setLanguage(null);
      return;
    }
    const sync = getLoadedLanguage(lang);
    if (sync) {
      setLanguage(sync);
      return;
    }
    let alive = true;
    loadLanguage(lang).then((loadedLang) => {
      if (alive) setLanguage(loadedLang);
    });
    return () => { alive = false; };
  }, [lang, skipHighlight]);

  const tokens = useMemo(() => {
    if (!language || skipHighlight) return null;
    try {
      return highlightCode(code, language);
    } catch {
      return null;
    }
  }, [code, language, skipHighlight]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard refused */ }
  };

  return (
    <div className="codeblock">
      <div className="codeblock-bar">
        <span>{lang || "text"}</span>
        <button type="button" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
      </div>
      <pre>
        <code>
          {tokens
            ? tokens.map((t, i) => (t.cls ? <span key={i} className={t.cls}>{t.text}</span> : t.text))
            : code}
        </code>
      </pre>
    </div>
  );
});

/** Extracts plain text from a HAST node for checking whether a link is bare (text === href). */
function hastText(node: HastNode): string {
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(hastText).join("");
}

function sameUrlText(text: string, href: string): boolean {
  const t = text.trim(), h = href.trim();
  if (t === h) return true;
  try {
    return new URL(t).toString() === new URL(h).toString();
  } catch {
    return false;
  }
}

function bareProviderUrl(line: HastNode[]): string | null {
  const meaningful = line.filter((n) => !(n.type === "text" && (!n.value || !n.value.trim())));
  if (meaningful.length !== 1) return null;
  const a = meaningful[0]!;
  if (a.type !== "element" || a.tagName !== "a") return null;
  const href = a.properties?.href;
  if (typeof href !== "string") return null;
  if (!sameUrlText(hastText(a), href)) return null;
  return matchProviderLink(href)?.url ?? null;
}

/**
 * Rehype plugin that turns bare provider links standing on their own line into `<zoo-provider-link>`
 * cards while leaving inline links, labelled links, and code blocks untouched.
 */
export function rehypeProviderLinks() {
  return (tree: HastNode) => {
    const walk = (node: HastNode) => {
      if (!node.children || node.children.length === 0) return;
      if (node.type === "element" && (node.tagName === "code" || node.tagName === "pre")) return;

      const nextChildren: HastNode[] = [];
      let changed = false;

      for (const child of node.children) {
        if (child.type === "element" && child.tagName === "p" && child.children && child.children.length > 0) {
          const lines: HastNode[][] = [[]];
          for (const c of child.children) {
            if (c.type === "element" && c.tagName === "br") {
              lines.push([]);
            } else if (c.type === "text" && c.value && c.value.includes("\n")) {
              const parts = c.value.split("\n");
              parts.forEach((part, idx) => {
                if (idx > 0) lines.push([]);
                if (part) lines[lines.length - 1]!.push({ type: "text", value: part });
              });
            } else {
              lines[lines.length - 1]!.push(c);
            }
          }

          const cards = lines.map(bareProviderUrl);
          if (cards.some(Boolean)) {
            changed = true;
            let buf: HastNode[] = [];
            const flushBuf = () => {
              const hasContent = buf.some((n) => n.type !== "text" || Boolean(n.value?.trim()));
              if (hasContent) nextChildren.push({ type: "element", tagName: "p", properties: child.properties, children: buf });
              buf = [];
            };
            lines.forEach((line, i) => {
              const url = cards[i];
              if (url) {
                flushBuf();
                nextChildren.push({ type: "element", tagName: "zoo-provider-link", properties: { "data-url": url }, children: [] });
              } else {
                if (buf.length > 0) buf.push({ type: "text", value: "\n" });
                buf.push(...line);
              }
            });
            flushBuf();
            continue;
          }
        }
        walk(child);
        nextChildren.push(child);
      }

      if (changed) node.children = nextChildren;
    };

    walk(tree);
  };
}

function ProviderLinkCard({ url }: { url: string }) {
  const zoo = useContext(ZooContext);
  const link = matchProviderLink(url);
  if (!link) return null;
  const canOpenPane = Boolean(zoo?.active);

  return (
    <div className="provider-link-card" title={link.url}>
      <div className="provider-link-info">
        <span className="provider-link-kind">{link.kind}</span>
        <span className="provider-link-host">{link.host}</span>
      </div>
      <div className="provider-link-actions">
        {canOpenPane && (
          <button
            type="button"
            className="rich-btn"
            onClick={() => {
              if (requestBrowserUrl(link.url)) zoo?.openPane("browser");
            }}
          >
            Open in the browser pane
          </button>
        )}
        <button
          type="button"
          className="rich-btn rich-btn-quiet"
          onClick={() => window.open(link.url, "_blank", "noopener,noreferrer")}
        >
          Open outside
        </button>
      </div>
    </div>
  );
}

type MarkdownComponents = Components & {
  "zoo-math"?: (props: ComponentPropsWithoutRef<"span"> & { "data-idx"?: string }) => React.ReactNode;
  "zoo-provider-link"?: (props: ComponentPropsWithoutRef<"div"> & { "data-url"?: string }) => React.ReactNode;
};

interface Rich { sessionId?: string; streaming?: boolean; segments: MathSegment[]; katex: ReturnType<typeof getLoadedKatex> }
const RichContext = createContext<Rich>({ segments: [], katex: null });

/** Made once: with new ones for every streamed word, React would rebuild each picture and code block each time. */
const COMPONENTS: MarkdownComponents = {
  pre: ({ children }) => <>{children}</>,
  code: function Code({ className, children }) {
    const { streaming } = useContext(RichContext);
    const code = String(children ?? "");
    const lang = /language-([^\s]+)/.exec(className ?? "")?.[1];
    if (!lang && !code.includes("\n")) return <code className="inline">{code}</code>;
    return <CodeBlock code={code.replace(/\n$/, "")} lang={lang} streaming={streaming} />;
  },
  img: function Img({ src, alt }) {
    const { sessionId } = useContext(RichContext);
    if (!src) return null;
    if (isRemoteHttpUrl(src)) {
      return <RemoteMediaCard url={src} alt={alt} kind="image" />;
    }
    if (/^(?:data|javascript|vbscript|blob):/i.test(src.trim())) {
      return <span className="rich-media-note">{alt ? `Image: ${alt}` : "Image preview unavailable"}</span>;
    }
    if (!sessionId) {
      return <span className="rich-media-note">{alt || src}</span>;
    }
    return <LocalMediaCard sessionId={sessionId} refPath={src} alt={alt} explicit />;
  },
  a: function Link({ href, children }) {
    const { sessionId } = useContext(RichContext);
    if (!href) return <span>{children}</span>;
    const trimmed = href.trim();
    const mediaKind = mediaKindForRef(trimmed);
    if (isRemoteHttpUrl(trimmed)) {
      if (mediaKind === "image" || mediaKind === "audio" || mediaKind === "video") {
        return <RemoteMediaLink url={trimmed} kind={mediaKind}>{children}</RemoteMediaLink>;
      }
      return <a href={trimmed} target="_blank" rel="noreferrer">{children}</a>;
    }
    if (trimmed.startsWith("mailto:") || trimmed.startsWith("#")) {
      return <a href={trimmed} target="_blank" rel="noreferrer">{children}</a>;
    }
    if (/^(?:javascript|vbscript|data):/i.test(trimmed)) {
      return <span>{children}</span>;
    }
    if (mediaKind && sessionId) {
      return <LocalMediaCard sessionId={sessionId} refPath={trimmed} label={children} explicit />;
    }
    return <span className="rich-local-link" title={trimmed}>{children}</span>;
  },
  "zoo-math": function MathNode(props) {
    const { segments, katex } = useContext(RichContext);
    const seg = segments[Number(props["data-idx"])];
    if (!seg) return null;
    return <MathView seg={seg} katex={katex} />;
  },
  "zoo-provider-link": function ProviderLinkNode(props) {
    const url = props["data-url"];
    if (!url) return null;
    return <ProviderLinkCard url={url} />;
  },
};

const REMARK_PLUGINS = [remarkGfm];
const LINK_ONLY_PLUGINS = [rehypeProviderLinks];

export const Markdown = memo(function Markdown({
  text,
  streaming,
  sessionId,
}: {
  text: string;
  streaming?: boolean;
  sessionId?: string;
}) {
  const zoo = useContext(ZooContext);
  const activeSessionId = sessionId ?? (zoo?.active && !zoo.active.info.cloud ? zoo.active.info.id : undefined);

  const math = useMemo(() => preprocessMath(text, { streaming }), [text, streaming]);
  const [katex, setKatex] = useState(() => (math.hasMath ? getLoadedKatex() : null));

  // Lazy-load KaTeX + fonts only when a message actually contains maths.
  useEffect(() => {
    if (!math.hasMath) return;
    const sync = getLoadedKatex();
    if (sync) {
      if (katex !== sync) setKatex(sync);
      return;
    }
    let alive = true;
    loadKatex().then((mod) => {
      if (alive) setKatex(mod);
    }).catch(() => {});
    return () => { alive = false; };
  }, [math.hasMath, katex]);

  const rehypePlugins = useMemo(
    () => (math.hasMath ? [rehypeRestoreMath(math.segments, math.nonce), rehypeProviderLinks] : LINK_ONLY_PLUGINS),
    [math.hasMath, math.segments, math.nonce],
  );

  const barePaths = useMemo(
    () => (activeSessionId && !streaming ? extractLocalMediaPaths(math.markdown) : []),
    [activeSessionId, streaming, math.markdown],
  );

  const rich = useMemo(() => ({ sessionId: activeSessionId, streaming, segments: math.segments, katex }), [activeSessionId, streaming, math.segments, katex]);

  return (
    <RichContext value={rich}><div className="md">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={rehypePlugins} components={COMPONENTS}>
        {math.markdown}
      </ReactMarkdown>
      {activeSessionId && barePaths.length > 0 && (
        <MediaAttachments sessionId={activeSessionId} paths={barePaths} />
      )}
    </div></RichContext>
  );
});
