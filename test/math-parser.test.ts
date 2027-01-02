import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import katex from "katex";
import { preprocessMath } from "../src/renderer/src/components/math-parser";
import { clearKatexCache, loadKatex, renderKatexCached } from "../src/renderer/src/components/math-katex";
import { highlightCode, loadLanguage } from "../src/renderer/src/components/code-highlight";
import { Markdown } from "../src/renderer/src/components/Markdown";

describe("preprocessMath delimiter handling", () => {
  it("doesn't join two $$ across a code block", () => {
    const text = "The $$ variable:\n\n```sh\necho hi\n```\n\nand $$ again";
    expect(preprocessMath(text).hasMath).toBe(false);
  });

  it("parses inline $...$, \\(...\\), display $$...$$, \\[...\\], and bare environments", () => {
    const res = preprocessMath([
      "Inline $x^2 + y^2$ and \\(\\alpha + \\beta\\).",
      "",
      "$$\\int_0^1 x\\,dx = \\frac{1}{2}$$",
      "",
      "\\[e^{i\\pi} + 1 = 0\\]",
      "",
      "\\begin{align}",
      "a &= b + c \\\\",
      "d &= \\begin{cases} 1 & x > 0 \\\\ 0 & x \\le 0 \\end{cases}",
      "\\end{align}",
      "",
      "\\begin{pmatrix} 1 & 0 \\\\ 0 & 1 \\end{pmatrix}",
    ].join("\n"));

    expect(res.hasMath).toBe(true);
    expect(res.segments.map((s) => [s.kind, s.source])).toEqual([
      ["inline", "x^2 + y^2"],
      ["inline", "\\alpha + \\beta"],
      ["display", "\\int_0^1 x\\,dx = \\frac{1}{2}"],
      ["display", "e^{i\\pi} + 1 = 0"],
      ["display", "\\begin{align}\na &= b + c \\\\\nd &= \\begin{cases} 1 & x > 0 \\\\ 0 & x \\le 0 \\end{cases}\n\\end{align}"],
      ["display", "\\begin{pmatrix} 1 & 0 \\\\ 0 & 1 \\end{pmatrix}"],
    ]);
  });

  it("supports bare equation, gather, cases, matrix and starred variants", () => {
    for (const env of ["equation", "equation*", "gather", "gather*", "align*", "cases", "bmatrix", "vmatrix"]) {
      const text = `\\begin{${env}} a = b \\end{${env}}`;
      const res = preprocessMath(text);
      expect(res.segments).toHaveLength(1);
      expect(res.segments[0]).toMatchObject({ kind: "display", source: text });
    }
  });

  it("keeps prices as plain text, including alongside real math on the same line", () => {
    for (const text of [
      "It costs $5 and $10.",
      "Prices range from $5.50 to $12.99.",
      "Budget: $5-$10 per item.",
      "Options are ($5, $10) or ($5/$10).",
      "Revenue grew from $5,000-$10,000.",
      "Just $5.",
    ]) {
      const res = preprocessMath(text);
      expect(res.hasMath, `expected no math in: ${text}`).toBe(false);
      expect(res.markdown).toBe(text);
    }

    const mixed = preprocessMath("It costs $5 and $10 when $x = 2$.");
    expect(mixed.segments).toHaveLength(1);
    expect(mixed.segments[0]!.source).toBe("x = 2");
    expect(mixed.markdown).toContain("$5 and $10");
  });

  it("keeps shell variables as plain text", () => {
    for (const text of [
      "Check $HOME and $PATH.",
      "Path is $HOME/$PATH or $FOO:$BAR.",
      "Expanded ${HOME}/${PATH} and ${USER}.",
      "Use $1 and $2 in scripts.",
    ]) {
      const res = preprocessMath(text);
      expect(res.hasMath, `expected no math in: ${text}`).toBe(false);
      expect(res.markdown).toBe(text);
    }

    const mixed = preprocessMath("In $HOME we solve $x^2 = 4$ for $n$th root.");
    expect(mixed.segments.map((s) => s.source)).toEqual(["x^2 = 4", "n"]);
  });

  it("never parses math inside fenced code blocks, indented code blocks, or inline code", () => {
    const md = [
      "Inline `$x + y$` and ``$$a + b$$`` and `\\(z\\)`.",
      "",
      "```latex",
      "$$\\int_0^1 x\\,dx$$",
      "\\begin{align} a &= b \\end{align}",
      "```",
      "",
      "~~~tex",
      "$y = mx + b$",
      "~~~",
      "",
      "    $indented = 1$",
      "",
      "Real math: $z = 1$.",
    ].join("\n");

    const res = preprocessMath(md);
    expect(res.segments.map((s) => s.source)).toEqual(["z = 1"]);
    expect(res.markdown).toContain("`$x + y$`");
    expect(res.markdown).toContain("$$\\int_0^1 x\\,dx$$");
    expect(res.markdown).toContain("    $indented = 1$");
  });

  it("respects escaped delimiters and escaped $ inside math", () => {
    expect(preprocessMath("Escaped \\$5 and \\$10 and \\\\(not math\\\\) and \\\\[not math\\\\].").hasMath).toBe(false);
    const inside = preprocessMath("Currency in math: $\\$5 + x = y$.");
    expect(inside.segments).toHaveLength(1);
    expect(inside.segments[0]!.source).toBe("\\$5 + x = y");
  });

  it("does not touch $ inside Markdown link destinations", () => {
    const res = preprocessMath("See [docs](https://example.com/$a/$b) and $x + 1$.");
    expect(res.segments.map((s) => s.source)).toEqual(["x + 1"]);
    expect(res.markdown).toContain("(https://example.com/$a/$b)");
  });

  it("handles streaming unclosed display math quietly without eating finished messages", () => {
    const halfDollar = "Result:\n\n$$\\sum_{n=1}^\\infty";
    const s1 = preprocessMath(halfDollar, { streaming: true });
    expect(s1.segments).toHaveLength(1);
    expect(s1.segments[0]!.kind).toBe("pending");
    expect(s1.segments[0]!.source).toBe("\\sum_{n=1}^\\infty");

    const s1Done = preprocessMath(halfDollar, { streaming: false });
    expect(s1Done.hasMath).toBe(false);

    const halfEnv = "Proof:\n\\begin{align}\nx &= 1";
    const s2 = preprocessMath(halfEnv, { streaming: true });
    expect(s2.segments).toHaveLength(1);
    expect(s2.segments[0]!.kind).toBe("pending");

    const halfBracket = "Formula: \\[a + b";
    const s3 = preprocessMath(halfBracket, { streaming: true });
    expect(s3.segments).toHaveLength(1);
    expect(s3.segments[0]!.kind).toBe("pending");
  });

  it("strips blockquote prefixes inside multi-line display formulas", () => {
    const md = "> Theorem:\n> $$\n> a^2 + b^2 = c^2\n> $$";
    const res = preprocessMath(md);
    expect(res.segments).toHaveLength(1);
    expect(res.segments[0]!.source).toBe("a^2 + b^2 = c^2");
  });
});

describe("KaTeX security, accessibility, and Markdown integration", () => {
  beforeAll(async () => {
    await loadKatex();
    await loadLanguage("python");
  });

  it("keeps MathML output, disables trust, enforces macro/size limits, and falls back quietly on invalid TeX", () => {
    clearKatexCache();
    const ok = renderKatexCached(katex, "x^2 + 1", false);
    expect(ok.ok).toBe(true);
    expect(ok.html).toContain("katex-mathml");
    expect(ok.html).toContain("<math");
    expect(ok.html).toContain('encoding="application/x-tex"');

    // trust: false prevents \href links and \htmlClass attributes from being emitted
    const hrefRes = renderKatexCached(katex, "\\href{javascript:alert(1)}{click}", false);
    expect(hrefRes.html).not.toContain("<a ");
    expect(hrefRes.html).not.toContain("href=");
    const clsRes = renderKatexCached(katex, "\\htmlClass{bad}{x}", false);
    expect(clsRes.html).not.toContain('class="bad"');

    // maxExpand stops macro bombs
    expect(renderKatexCached(katex, "\\def\\a{\\a\\a}\\a", false).ok).toBe(false);

    // maxSize clamps giant \rule DoS to 20em in rendered HTML/CSS (source stays in MathML annotation)
    const ruleRes = renderKatexCached(katex, "\\rule{999em}{999em}", false);
    const renderedLayer = ruleRes.html.split("katex-html")[1] ?? "";
    expect(renderedLayer).not.toContain("999em");
    expect(renderedLayer).toContain("20em");

    // Invalid LaTeX returns ok: false (quiet fallback, no red katex-error)
    expect(renderKatexCached(katex, "\\frac{1}{", false).ok).toBe(false);
  });

  it("protects underscores, asterisks, and table pipes inside math when rendering Markdown", () => {
    const html = renderToStaticMarkup(React.createElement(Markdown, {
      text: [
        "Inline $a_i + b_j$ and $x * y * z$.",
        "",
        "| Expr | Norm |",
        "| --- | --- |",
        "| $|x|$ | $P(A \\mid B)$ |",
        "",
        "Broken: $\\frac{1}{$",
      ].join("\n"),
    }));

    expect(html).not.toContain("<em>");
    expect(html).toContain("katex-mathml");
    // Exactly 2 <td> cells in the table row (| inside $|x|$ did not split the cell)
    expect(html.match(/<td/g)).toHaveLength(2);
    // Quiet fallback for broken formula (no red katex-error)
    expect(html).toContain("math-fallback");
    expect(html).not.toContain("katex-error");
  });

  it("never renders raw HTML or auto-loads remote images, and highlights code with Lezer .tok-* classes", async () => {
    const lang = await loadLanguage("python");
    expect(lang).not.toBeNull();
    const tokens = highlightCode("def f(x):\n    return x + 1", lang!);
    expect(tokens.some((t) => t.cls?.includes("tok-keyword") && t.text === "def")).toBe(true);

    const html = renderToStaticMarkup(React.createElement(Markdown, {
      text: [
        '<img src="https://evil.example/pixel.png" onerror="alert(1)">',
        "",
        "![Diagram](https://cdn.example.org/fig.png)",
        "",
        "```python",
        "def square(x):",
        "    return x * x",
        "```",
      ].join("\n"),
    }));

    // Raw HTML is escaped, never rendered as an <img> tag
    expect(html).not.toContain("<img ");
    // Remote image renders a consent card with the host name and a Load button
    expect(html).toContain("cdn.example.org");
    expect(html).toContain("Load");
    // Code block gets Lezer syntax tokens
    expect(html).toContain("tok-keyword");
  });

  it("uses only relative em font sizes in rich-text.css", () => {
    const css = readFileSync("src/renderer/src/components/rich-text.css", "utf8");
    const fontSizes = [...css.matchAll(/font-size\s*:\s*([^;]+);/g)].map((m) => m[1]!.trim());
    expect(fontSizes.length).toBeGreaterThan(0);
    for (const val of fontSizes) {
      expect(val, `font-size must be in em, got: ${val}`).toMatch(/^[.\d]+em$/);
    }
  });
});
