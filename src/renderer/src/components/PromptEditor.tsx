// Writing a prompt like a document: the same prompt box expanded in place with live Markdown
// styling. Enter only makes a new line; nothing is sent until you press the Send button.
// The line you're on shows its Markdown signs, the others hide them.

import { useEffect, useRef, type ReactNode } from "react";
import { Compartment, EditorSelection, EditorState, Prec, type Range } from "@codemirror/state";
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
      if (view.state.readOnly) return;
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
  if (view.state.readOnly) return true;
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
  if (view.state.readOnly) return true;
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

const CollapseIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
);

export function PromptEditor({ text, onChange, onClose, onSelectionChange, readOnly = false, cursor, actions }: {
  text: string;
  onChange: (t: string) => void;
  onClose: () => void;
  onSelectionChange?: (start: number, end: number) => void;
  readOnly?: boolean;
  /** Target cursor offset from live dictation or commit; scrolls into view when set. */
  cursor?: number | null;
  actions: ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const readOnlyComp = useRef(new Compartment());
  const syncing = useRef(false);
  const change = useRef(onChange);
  const selChange = useRef(onSelectionChange);
  const prevReadOnly = useRef(readOnly);
  change.current = onChange;
  selChange.current = onSelectionChange;

  useEffect(() => {
    const initialAnchor = typeof cursor === "number" ? Math.max(0, Math.min(text.length, cursor)) : text.length;
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: text,
        selection: { anchor: initialAnchor },
        extensions: [
          history(), drawSelection(), search(), EditorView.lineWrapping, indentUnit.of("  "),
          placeholder("Write your prompt. Enter starts a new line; nothing is sent until you press Send."),
          readOnlyComp.current.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
          markdown({ base: markdownLanguage, codeLanguages: languages }), syntaxHighlighting(classHighlighter), preview,
          Prec.highest(keymap.of([{ key: "Enter", run: leaveQuote }, { key: "Mod-b", run: wrap("**") }, { key: "Mod-i", run: wrap("*") }, { key: "Mod-Enter", run: () => true }])), // Ctrl+Enter sends in other apps: here it does nothing
          keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
          EditorView.contentAttributes.of({ "aria-label": "Prompt document", spellcheck: "true" }),
          EditorView.updateListener.of((u) => {
            if (syncing.current) return;
            if (u.docChanged) change.current(u.state.doc.toString());
            if (u.selectionSet || u.docChanged) {
              const { from, to } = u.state.selection.main;
              selChange.current?.(from, to);
            }
          }),
        ],
      }),
    });
    view.current = v;
    if (!readOnly) v.focus();
    return () => { v.destroy(); view.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep CodeMirror in sync with live voice typing, Esc restore, or external draft updates.
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const cur = v.state.doc.toString();
    const targetAnchor = typeof cursor === "number" ? Math.max(0, Math.min(text.length, cursor)) : null;
    if (cur !== text) {
      syncing.current = true;
      const anchor = targetAnchor ?? Math.min(v.state.selection.main.head, text.length);
      v.dispatch({
        changes: { from: 0, to: cur.length, insert: text },
        selection: { anchor },
        scrollIntoView: targetAnchor !== null,
      });
      syncing.current = false;
    } else if (targetAnchor !== null && v.state.selection.main.head !== targetAnchor) {
      syncing.current = true;
      v.dispatch({ selection: { anchor: targetAnchor }, scrollIntoView: true });
      syncing.current = false;
    }
  }, [text, cursor]);

  // Toggle read-only while dictating, and return focus when Stop finishes.
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    v.dispatch({ effects: readOnlyComp.current.reconfigure([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]) });
    if (prevReadOnly.current && !readOnly) v.focus();
    prevReadOnly.current = readOnly;
  }, [readOnly]);

  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return (
    <section className="prompt-editor" aria-label="Prompt document">
      <div className="pe-bar">
        <div className="pe-tools" role="toolbar" aria-label="Formatting">{TOOLS.map(([sign, label, run]) => (
          <button key={label} title={label} aria-label={label} disabled={readOnly} onMouseDown={(e) => e.preventDefault()} onClick={() => { if (view.current) { run(view.current); view.current.focus(); } }}>{sign}</button>))}</div>
        <span className="pane-spacer" />
        <span className="muted tiny" aria-live="off">{words} {words === 1 ? "word" : "words"}</span>
        <button className="btn-small pe-collapse" onClick={onClose} title="Return to the small message box; your text stays" aria-label="Return to small message box">
          <CollapseIcon />Small box
        </button>
      </div>
      <div className="pe-page" ref={host} />
      <div className="pe-foot">
        <span className="pe-hint">Enter for a new line · nothing is sent until you press Send</span>
        <div className="pe-actions">{actions}</div>
      </div>
    </section>
  );
}
