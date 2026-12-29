// Writing a prompt like a document: the draft of the message box in a big Markdown editor that shows
// headings, lists, code and so on as you type. Enter only makes a new line; nothing is sent until you
// press the Send button. The line you're on shows its Markdown signs, the others hide them.

import { useEffect, useRef } from "react";
import { EditorSelection, EditorState, Prec, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, drawSelection, keymap, placeholder, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { indentUnit, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { search, searchKeymap } from "@codemirror/search";
import { classHighlighter } from "@lezer/highlight";

class Sign extends WidgetType {
  constructor(readonly text: string, readonly cls: string) { super(); }
  override eq(o: Sign) { return o.text === this.text && o.cls === this.cls; }
  toDOM() { const s = document.createElement("span"); s.className = this.cls; s.textContent = this.text; return s; }
}

class Tick extends WidgetType {
  constructor(readonly on: boolean) { super(); }
  override eq(o: Tick) { return o.on === this.on; }
  toDOM(view: EditorView) {
    const box = document.createElement("input");
    box.type = "checkbox"; box.checked = this.on; box.className = "pe-tick"; box.setAttribute("aria-label", "Done");
    box.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const at = view.posAtDOM(box);
      view.dispatch({ changes: { from: at + 1, to: at + 2, insert: this.on ? " " : "x" } });
    });
    return box;
  }
  override ignoreEvent() { return true; }
}

const INLINE: Record<string, string> = { StrongEmphasis: "pe-strong", Emphasis: "pe-em", Strikethrough: "pe-strike", InlineCode: "pe-code", Link: "pe-link", Autolink: "pe-link" };
const SIGNS = new Set(["EmphasisMark", "StrikethroughMark", "LinkMark"]);
const hide = Decoration.replace({});

/** What each part of the document looks like. Signs stay visible on the lines the cursor or selection touches. */
export function decorate(state: EditorState, ranges: readonly { from: number; to: number }[] = [{ from: 0, to: state.doc.length }], focused = true): DecorationSet {
  const out: Range<Decoration>[] = [], doc = state.doc;
  const active = (from: number, to: number) => focused && state.selection.ranges.some((r) => r.from <= doc.lineAt(to).to && r.to >= doc.lineAt(from).from);
  const lines = (from: number, to: number, cls: string) => {
    for (let n = doc.lineAt(from).number, end = doc.lineAt(to).number; n <= end; n++) out.push(Decoration.line({ class: cls }).range(doc.line(n).from));
  };
  const drop = (from: number, to: number) => { if (to > from) out.push(hide.range(from, to)); };
  for (const { from, to } of ranges) syntaxTree(state).iterate({ from, to, enter: (n) => {
    const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(n.name);
    if (heading) lines(n.from, n.to, `pe-h pe-h${heading[1]}`);
    else if (INLINE[n.name]) out.push(Decoration.mark({ class: INLINE[n.name] }).range(n.from, n.to));
    else if (n.name === "FencedCode" || n.name === "CodeBlock") lines(n.from, n.to, "pe-block");
    else if (n.name === "Table") lines(n.from, n.to, "pe-table");
    else if (n.name === "Blockquote") lines(n.from, n.to, "pe-quote");
    else if (active(n.from, n.to)) return;
    else if (n.name === "HeaderMark" && n.node.parent?.name.startsWith("ATX")) drop(n.from, Math.min(n.to + (n.from === n.node.parent.from ? 1 : 0), doc.lineAt(n.from).to));
    else if (n.name === "QuoteMark") drop(n.from, doc.sliceString(n.to, n.to + 1) === " " ? n.to + 1 : n.to);
    else if (SIGNS.has(n.name) || (n.name === "CodeMark" && n.node.parent?.name === "InlineCode")) drop(n.from, n.to);
    else if (n.name === "URL" && n.node.parent?.name === "Link" && n.node.prevSibling?.name === "LinkMark" && !doc.sliceString(n.from, n.to).includes("\n")) drop(n.from, n.to);
    else if (n.name === "ListMark" && n.node.parent?.parent?.name === "BulletList") out.push(Decoration.replace({ widget: new Sign(n.node.parent.getChild("Task") ? "" : "•", "pe-bullet") }).range(n.from, n.to));
    else if (n.name === "TaskMarker") out.push(Decoration.replace({ widget: new Tick(/x/i.test(doc.sliceString(n.from, n.to))) }).range(n.from, n.to));
    else if (n.name === "HorizontalRule") out.push(Decoration.replace({ widget: new Sign("", "pe-rule") }).range(n.from, n.to));
  } });
  return Decoration.set(out, true);
}

const preview = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = decorate(view.state, view.visibleRanges, view.hasFocus); }
  update(u: ViewUpdate) {
    if (u.docChanged || u.selectionSet || u.viewportChanged || u.focusChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) this.decorations = decorate(u.state, u.view.visibleRanges, u.view.hasFocus);
  }
}, { decorations: (v) => v.decorations });

/** Ctrl+B and friends: puts the sign on both sides of the selection, or takes it off again. */
const wrap = (sign: string) => (view: EditorView) => {
  const { state } = view, k = sign.length;
  view.dispatch(state.changeByRange((r) => {
    const on = state.sliceDoc(r.from - k, r.from) === sign && state.sliceDoc(r.to, r.to + k) === sign;
    return on
      ? { changes: [{ from: r.from - k, to: r.from }, { from: r.to, to: r.to + k }], range: EditorSelection.range(r.from - k, r.to - k) }
      : { changes: [{ from: r.from, insert: sign }, { from: r.to, insert: sign }], range: EditorSelection.range(r.from + k, r.to + k) };
  }));
  return true;
};
/** Puts the sign in front of every selected line, or takes it off. */
const prefix = (sign: string) => (view: EditorView) => {
  const { state } = view, sel = state.selection.main, changes = [];
  const from = state.doc.lineAt(sel.from).number, to = state.doc.lineAt(sel.to).number;
  const all = Array.from({ length: to - from + 1 }, (_, i) => state.doc.line(from + i));
  const on = all.every((l) => l.text.startsWith(sign));
  for (const l of all) changes.push(on ? { from: l.from, to: l.from + sign.length } : { from: l.from, insert: sign });
  view.dispatch({ changes });
  return true;
};
/** Enter on an empty quote line ends the quote. */
const leaveQuote = (view: EditorView) => {
  const { main } = view.state.selection, line = view.state.doc.lineAt(main.head);
  if (!main.empty || !/^\s*(>\s*)+$/.test(line.text)) return false;
  view.dispatch({ changes: { from: line.from, to: line.to }, selection: { anchor: line.from } });
  return true;
};
const TOOLS: [string, string, (v: EditorView) => boolean][] = [
  ["B", "Bold (Ctrl+B)", wrap("**")], ["I", "Italic (Ctrl+I)", wrap("*")], ["H", "Heading", prefix("## ")], ["•", "List", prefix("- ")], ["☐", "To-do", prefix("- [ ] ")], ["❝", "Quote", prefix("> ")], ["</>", "Code", wrap("`")],
];

export function PromptEditor({ text, onChange, onClose, onSend, sendLabel, canSend, status }: {
  text: string; onChange: (t: string) => void; onClose: () => void; onSend: () => void; sendLabel: string; canSend: boolean; status: string;
}) {
  const host = useRef<HTMLDivElement>(null), view = useRef<EditorView | null>(null);
  const change = useRef(onChange);
  change.current = onChange;
  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: text, selection: { anchor: text.length },
        extensions: [
          history(), drawSelection(), search(), EditorView.lineWrapping, indentUnit.of("  "), placeholder("Write your prompt. Enter starts a new line; nothing is sent until you press the button."),
          markdown({ base: markdownLanguage, codeLanguages: languages }), syntaxHighlighting(classHighlighter), preview,
          Prec.highest(keymap.of([{ key: "Enter", run: leaveQuote }, { key: "Mod-b", run: wrap("**") }, { key: "Mod-i", run: wrap("*") }, { key: "Mod-Enter", run: () => true }])), // Ctrl+Enter sends in other apps: here it does nothing
          keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
          EditorView.contentAttributes.of({ "aria-label": "Prompt", spellcheck: "true" }),
          EditorView.updateListener.of((u) => { if (u.docChanged) change.current(u.state.doc.toString()); }),
        ],
      }),
    });
    view.current = v;
    v.focus();
    return () => { v.destroy(); view.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return (
    <section className="prompt-editor" aria-label="Write your prompt as a document">
      <div className="pe-bar">
        <strong>Prompt.md</strong>
        <div className="pe-tools" role="toolbar" aria-label="Formatting">{TOOLS.map(([sign, label, run]) => (
          <button key={label} title={label} aria-label={label} onMouseDown={(e) => e.preventDefault()} onClick={() => { if (view.current) { run(view.current); view.current.focus(); } }}>{sign}</button>))}</div>
        <span className="pane-spacer" /><span className="muted tiny" role="status">{status}</span><span className="muted tiny">{words} {words === 1 ? "word" : "words"}</span>
        <button className="btn-small" onClick={onClose} title="Your text stays in the message box">Back to chat</button>
        <button className="btn-small primary" disabled={!canSend} onClick={onSend}>{sendLabel}</button>
      </div>
      <div className="pe-page" ref={host} />
    </section>
  );
}
