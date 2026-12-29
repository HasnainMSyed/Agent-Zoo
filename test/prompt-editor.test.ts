// The prompt as a document: which Markdown signs are hidden, and that the line being edited keeps them.
import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { decorate } from "../src/renderer/src/components/PromptEditor";

/** The text as it shows: hidden parts dropped. */
function shown(doc: string, cursor: number, focused = true) {
  const state = EditorState.create({ doc, selection: { anchor: cursor }, extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(state, doc.length, 5000);
  let out = "", at = 0;
  decorate(state, undefined, focused).between(0, doc.length, (from, to, d) => { if (to > from && !d.spec.class) { out += doc.slice(at, from); at = to; } });
  return out + doc.slice(at);
}

describe("prompt editor", () => {
  const doc = "# Plan\n\nMake it **bold** and `quick`, see [docs](https://x.test).\n\n> note\n";
  it("hides the signs on lines you aren't on", () => expect(shown(doc, doc.length)).toBe("Plan\n\nMake it bold and quick, see docs.\n\nnote\n"));
  it("keeps them on the line you're on", () => expect(shown(doc, 3)).toMatch(/^# Plan\n\nMake it bold/));
  it("hides them everywhere while you're elsewhere", () => expect(shown(doc, 3, false)).toMatch(/^Plan\n/));
  it("leaves code blocks alone", () => { const c = "```js\nconst a = `**b**`;\n```\n"; expect(shown(c + "\n", c.length + 1)).toBe(c + "\n"); });
});
