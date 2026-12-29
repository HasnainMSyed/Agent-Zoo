// The Files pane: the session's folder as a tree, and the picked file in an editor (CodeMirror).
// Files the agent changes update on screen; your unsaved edits are never overwritten without asking.
// Wide panes show the tree and the file side by side; narrow ones show one at a time.

import { useCallback, useEffect, useRef, useState } from "react";
import type React from "react";
import { EditorState, Compartment } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, foldGutter, indentOnInput, syntaxHighlighting, LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { classHighlighter } from "@lezer/highlight";
import { PaneFrame } from "./ShellPane";

type Content = Awaited<ReturnType<typeof window.agents.files.read>>;
type ImportRes = Awaited<ReturnType<typeof window.agents.files.import>>;
interface Entry { name: string; dir: boolean }
/** Per session: open folders, their listings, the open file, and the folder last clicked. */
interface View { open: string[]; dirs: Record<string, Entry[]>; file: string | null; dir: string; showTree: boolean }
interface Creating { seq: number; sessionId: string; dir: string; isDir: boolean; value: string; error: string; busy: boolean }
const FRESH: View = { open: [""], dirs: {}, file: null, dir: "", showTree: true };

const DIMMED = new Set([".git", "node_modules", "dist", "out", "build", ".next", "target", "__pycache__", ".venv", "venv"]);
const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
const ancestors = (rel: string) => {
  const parts = rel ? rel.split("/") : [];
  return ["", ...parts.map((_, i) => parts.slice(0, i + 1).join("/"))];
};
const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes("Files");
const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const cleanError = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

/** The editor: CodeMirror with line numbers, search, folding and the file's language. */
function CodeEditor({ path, text, onChange, onSave }: { path: string; text: string; onChange: (t: string) => void; onSave: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const lang = useRef(new Compartment());
  const handlers = useRef({ onChange, onSave });
  handlers.current = { onChange, onSave };

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: text,
        extensions: [
          lineNumbers(), highlightActiveLineGutter(), foldGutter(), drawSelection(), highlightActiveLine(), history(),
          indentOnInput(), bracketMatching(), search(), highlightSelectionMatches(), syntaxHighlighting(classHighlighter),
          keymap.of([{ key: "Mod-s", preventDefault: true, run: () => { handlers.current.onSave(); return true; } }, ...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
          lang.current.of([]),
          EditorView.updateListener.of((u) => { if (u.docChanged) handlers.current.onChange(u.state.doc.toString()); }),
          EditorView.lineWrapping,
        ],
      }),
    });
    view.current = v;
    return () => { v.destroy(); view.current = null; };
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

  // A newer copy from disk replaces the text (the pane only sends one when there are no unsaved edits).
  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== text) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
  }, [text]);

  // The language loads on demand, from the file name.
  useEffect(() => {
    const desc = LanguageDescription.matchFilename(languages, path.split(/[\\/]/).pop() ?? path);
    if (!desc) return;
    let live = true;
    desc.load().then((support) => { if (live) view.current?.dispatch({ effects: lang.current.reconfigure(support) }); }).catch(() => {});
    return () => { live = false; };
  }, [path]);

  return <div className="code-editor" ref={host} />;
}

export function FilesPane({ visible, sessionId, folder, refreshKey, width, setWidth, onHide }: {
  visible: boolean; sessionId: string | null; folder: string; refreshKey: unknown;
  width: number; setWidth: (w: number) => void; onHide: () => void;
}) {
  const [views, setViews] = useState<Record<string, View>>({});
  const v: View = (sessionId && views[sessionId]) || FRESH;
  const setView = useCallback((patch: (cur: View) => Partial<View>) => {
    if (!sessionId) return;
    setViews((prev) => { const cur = prev[sessionId] ?? FRESH; return { ...prev, [sessionId]: { ...cur, ...patch(cur) } }; });
  }, [sessionId]);
  const [error, setError] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [creating, setCreating] = useState<Creating | null>(null);
  const [dropDir, setDropDir] = useState<string | null>(null);
  const menuWrap = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const addBtn = useRef<HTMLButtonElement>(null);
  const createInput = useRef<HTMLInputElement>(null);
  const createSeq = useRef(0);
  // The open file: what's on disk (content), what's in the editor (text), and whether the disk copy moved on.
  const [doc, setDoc] = useState<{ key: string; content: Content; text: string; dirty: boolean; changedOnDisk: boolean } | null>(null);
  const docKey = sessionId && v.file ? `${sessionId}:${v.file}` : null;

  const loadDir = useCallback(async (rel: string, sid = sessionId) => {
    if (!sid) return;
    try {
      const list = await window.agents.files.list(sid, rel);
      setViews((prev) => { const cur = prev[sid] ?? FRESH; return { ...prev, [sid]: { ...cur, dirs: { ...cur.dirs, [rel]: list } } }; });
    } catch (err) { setError(cleanError(err)); }
  }, [sessionId]);

  useEffect(() => { setMenuOpen(false); setDropDir(null); setCreating(null); }, [sessionId, visible]);

  // Close the "+" menu on Escape or a click outside, and focus its first item when it opens.
  useEffect(() => {
    if (!menuOpen) return;
    menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const onDown = (e: MouseEvent) => { if (!menuWrap.current?.contains(e.target as Node)) setMenuOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setMenuOpen(false); addBtn.current?.focus(); } };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [menuOpen]);

  useEffect(() => {
    if (!creating) return;
    createInput.current?.focus();
    createInput.current?.scrollIntoView({ block: "nearest" });
  }, [creating?.seq]);

  // Open folders load when shown, again after the agent finishes a turn (refreshKey), and on Refresh.
  const refreshAll = useCallback(() => { setError(""); v.open.forEach((d) => loadDir(d)); }, [v.open, loadDir]);
  useEffect(() => { if (visible && sessionId) refreshAll(); }, [visible, sessionId, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const openFile = useCallback(async (rel: string) => {
    if (!sessionId) return;
    setView(() => ({ file: rel, showTree: false }));
    try {
      const content = await window.agents.files.read(sessionId, rel);
      setDoc({ key: `${sessionId}:${rel}`, content, text: content.kind === "text" ? content.text : "", dirty: false, changedOnDisk: false });
    } catch (err) { setError(cleanError(err)); }
  }, [sessionId, setView]);

  // Switching sessions shows that session's file again.
  useEffect(() => { if (!docKey) setDoc(null); else if (doc?.key !== docKey && v.file) openFile(v.file); }, [docKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // While showing, look for changes on disk every couple of seconds (agents edit files as they work).
  useEffect(() => {
    if (!visible || !sessionId || !v.file || !doc || doc.key !== docKey || doc.changedOnDisk) return;
    const file = v.file;
    const t = setInterval(async () => {
      const st = await window.agents.files.stat(sessionId, file).catch(() => null);
      if (!st || Math.abs(st.mtime - doc.content.mtime) <= 1) return;
      if (doc.dirty) setDoc((d) => (d && d.key === docKey ? { ...d, changedOnDisk: true } : d));
      else openFile(file);
    }, 2000);
    return () => clearInterval(t);
  }, [visible, sessionId, v.file, doc, docKey, openFile]);

  const save = useCallback(async (force = false) => {
    if (!sessionId || !v.file || !doc || doc.content.kind !== "text") return;
    try {
      const { mtime } = await window.agents.files.write(sessionId, v.file, doc.text, force ? undefined : doc.content.mtime);
      setDoc((d) => (d && d.content.kind === "text" ? { ...d, dirty: false, changedOnDisk: false, content: { ...d.content, mtime, text: d.text, size: new Blob([d.text]).size } } : d));
    } catch (err) {
      const msg = cleanError(err);
      if (/CHANGED_ON_DISK/.test(msg)) setDoc((d) => (d ? { ...d, changedOnDisk: true } : d));
      else setError(msg);
    }
  }, [sessionId, v.file, doc]);

  const toggleDir = (rel: string) => {
    if (v.open.includes(rel)) setView((cur) => ({ dir: rel, open: cur.open.filter((d) => d !== rel && !d.startsWith(rel + "/")) }));
    else { setView((cur) => ({ dir: rel, open: [...cur.open, rel] })); loadDir(rel); }
  };

  const revealDir = useCallback(async (rel: string, sid = sessionId) => {
    if (!sid) return;
    const chain = ancestors(rel);
    setViews((prev) => {
      const cur = prev[sid] ?? FRESH;
      const open = new Set(cur.open);
      chain.forEach((d) => open.add(d));
      return { ...prev, [sid]: { ...cur, open: [...open], dir: rel, showTree: true } };
    });
    for (const d of chain) await loadDir(d, sid);
  }, [sessionId, loadDir]);

  const startCreate = (isDir: boolean) => {
    if (!sessionId) return;
    const dir = v.dir;
    setMenuOpen(false);
    setError("");
    void revealDir(dir, sessionId);
    setCreating({ seq: ++createSeq.current, sessionId, dir, isDir, value: "", error: "", busy: false });
  };

  const submitCreate = async () => {
    if (!creating || creating.busy) return;
    if (!creating.value.trim()) { setCreating(null); return; }
    const { sessionId: sid, dir, isDir, value } = creating;
    setCreating((c) => (c ? { ...c, busy: true, error: "" } : c));
    try {
      const res = await window.agents.files.create(sid, dir, value, isDir);
      setCreating(null);
      await loadDir(dir, sid);
      if (!res.dir && sid === sessionId) void openFile(res.rel);
    } catch (err) {
      setCreating((c) => (c ? { ...c, busy: false, error: cleanError(err) } : c));
      createInput.current?.focus();
    }
  };

  const finishImport = useCallback(async (sid: string, targetDir: string, res: ImportRes | null) => {
    if (!res) return;
    if (res.added.length) await revealDir(targetDir, sid);
    if (res.failed.length) {
      const msg = res.failed.length === 1
        ? `Couldn't add ${res.failed[0]!.name}: ${res.failed[0]!.reason}`
        : `Couldn't add ${res.failed.length} items: ${res.failed.map((f) => `${f.name} (${f.reason})`).join(", ")}`;
      setError(msg);
    }
  }, [revealDir]);

  const pickFromComputer = async (kind: "files" | "folder") => {
    if (!sessionId) return;
    const sid = sessionId, dir = v.dir;
    setMenuOpen(false);
    setCreating(null);
    setError("");
    try { await finishImport(sid, dir, await window.agents.files.pick(sid, dir, kind)); }
    catch (err) { setError(cleanError(err)); }
  };

  const onMenuKey = (e: React.KeyboardEvent) => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    if (!items.length) return;
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length]?.focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
    else if (e.key === "Home") { e.preventDefault(); items[0]?.focus(); }
    else if (e.key === "End") { e.preventDefault(); items[items.length - 1]?.focus(); }
  };

  const onTreeDragOver = (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    const target = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-drop-dir]")?.dataset.dropDir ?? "";
    if (dropDir !== target) setDropDir(target);
  };

  const onTreeDragLeave = (e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropDir(null);
  };

  const onTreeDrop = async (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const target = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-drop-dir]")?.dataset.dropDir ?? "";
    setDropDir(null);
    if (!sessionId) return;
    const paths = Array.from(e.dataTransfer.files).map((f) => window.agents.files.pathFor(f)).filter(Boolean);
    if (!paths.length) return;
    const sid = sessionId;
    setError("");
    try { await finishImport(sid, target, await window.agents.files.import(sid, target, paths)); }
    catch (err) { setError(cleanError(err)); }
  };

  const renderCreate = (depth: number) => {
    if (!creating || creating.sessionId !== sessionId) return null;
    const label = creating.isDir ? "New folder name" : "New file name";
    return (
      <div className="ft-create" style={{ paddingLeft: 10 + depth * 14 }}>
        <div className="ft-create-row">
          <span className="ft-icon" aria-hidden="true">{creating.isDir ? "›" : ""}</span>
          <input ref={createInput} className={`ft-input ${creating.error ? "bad" : ""}`}
            value={creating.value} readOnly={creating.busy} placeholder={label} aria-label={label}
            aria-invalid={Boolean(creating.error)} aria-describedby={creating.error ? "ft-create-err" : undefined}
            onChange={(e) => setCreating((c) => (c ? { ...c, value: e.target.value, error: "" } : c))}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); void submitCreate(); }
              else if (e.key === "Escape") { e.preventDefault(); setCreating(null); }
            }}
            onBlur={() => setCreating((c) => (c && !c.busy && !c.value.trim() ? null : c))} />
        </div>
        {creating.error && <div id="ft-create-err" className="ft-create-err" role="alert">{creating.error}</div>}
      </div>
    );
  };

  const renderDir = (rel: string, depth: number): React.ReactNode => {
    const list = v.dirs[rel];
    const pad = { paddingLeft: 10 + depth * 14 };
    const creatingHere = Boolean(creating && creating.sessionId === sessionId && creating.dir === rel);
    if (!list) return <>{creatingHere && renderCreate(depth)}<div className="ft-row muted" style={pad}>Loading…</div></>;
    if (!list.length && !creatingHere) return <div className="ft-row muted" style={pad}>Empty</div>;
    return (
      <>
        {creatingHere && renderCreate(depth)}
        {list.map((e) => {
          const path = join(rel, e.name);
          const open = e.dir && v.open.includes(path);
          return (
            <div key={path} role="none">
              <button role="treeitem"
                className={`ft-row ${e.dir ? "dir" : "file"} ${path === v.file ? "on" : ""} ${e.dir && v.dir === path ? "target" : ""} ${e.dir && dropDir === path ? "drop-on" : ""} ${DIMMED.has(e.name) || e.name.startsWith(".") ? "dim" : ""}`}
                style={pad} title={path} aria-expanded={e.dir ? open : undefined}
                data-drop-dir={e.dir ? path : undefined}
                onClick={() => (e.dir ? toggleDir(path) : openFile(path))}>
                <span className={`ft-icon ${open ? "open" : ""}`} aria-hidden="true">{e.dir ? "›" : ""}</span>
                <span className="ft-name">{e.name}</span>
              </button>
              {open && renderDir(path, depth + 1)}
            </div>
          );
        })}
      </>
    );
  };

  const current = doc && doc.key === docKey ? doc : null;
  const name = v.file?.split(/[\\/]/).pop();
  const rootName = folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;
  const where = v.dir || rootName;
  return (
    <PaneFrame hidden={!visible} label="Files" width={width} setWidth={setWidth} head={<>
      <strong>Files</strong>
      <span className="pane-spacer" />
      {current?.dirty && <button className="btn-small primary" onClick={() => save()} title="Save (Ctrl+S)">Save</button>}
      {sessionId && (
        <div className="files-add" ref={menuWrap}>
          <button ref={addBtn} className="icon-btn" onClick={() => setMenuOpen((o) => !o)}
            aria-label="Add files or folders" aria-haspopup="menu" aria-expanded={menuOpen} title="Add files or folders">+</button>
          {menuOpen && (
            <div className="files-menu" ref={menuRef} role="menu" aria-label="Add files or folders" onKeyDown={onMenuKey}>
              <div className="files-menu-where" title={where}>in {where}</div>
              <button role="menuitem" onClick={() => startCreate(false)}>New file</button>
              <button role="menuitem" onClick={() => startCreate(true)}>New folder</button>
              <div className="files-menu-sep" role="separator" />
              <button role="menuitem" onClick={() => void pickFromComputer("files")}>Add files from this computer…</button>
              <button role="menuitem" onClick={() => void pickFromComputer("folder")}>Add a folder from this computer…</button>
            </div>
          )}
        </div>
      )}
      <button className="icon-btn" onClick={refreshAll} aria-label="Refresh" title="Refresh">↻</button>
      <button className="icon-btn" onClick={onHide} aria-label="Hide files" title="Hide files">×</button>
    </>}>
      {!sessionId ? <p className="muted small pad">Open a session to see its files.</p> : (
        <div className={`files-split ${v.file ? "has-file" : ""} ${v.showTree ? "tree-on" : ""}`}>
          <div className={`file-tree ${dropDir === "" ? "drop-root" : ""}`} role="tree" aria-label={`Files in ${folder}`}
            onDragOver={onTreeDragOver} onDragLeave={onTreeDragLeave} onDrop={(e) => void onTreeDrop(e)}>
            <button className={`ft-root ${v.dir === "" ? "target" : ""} ${dropDir === "" ? "drop-on" : ""}`}
              title={folder} data-drop-dir="" onClick={() => setView(() => ({ dir: "" }))}>{rootName}</button>
            {renderDir("", 0)}
          </div>
          {v.file && (
            <div className="file-view">
              <div className="file-bar">
                <button className="icon-btn tree-toggle" onClick={() => setView((cur) => ({ showTree: !cur.showTree }))} aria-label="Show the file list" title="Show the file list">☰</button>
                <span className="file-path" title={v.file}>{v.file}{current?.dirty ? " •" : ""}</span>
                {current && <span className="muted tiny">{fmtSize(current.content.size)}</span>}
                <button className="icon-btn" onClick={() => window.agents.files.reveal(sessionId, v.file!)} aria-label="Show in the file manager" title="Show in the file manager">⤴</button>
                <button className="icon-btn" onClick={() => { setView(() => ({ file: null, showTree: true })); setDoc(null); }} aria-label="Close the file" title="Close the file">×</button>
              </div>
              {current?.changedOnDisk && (
                <div className="file-banner" role="alert">
                  <span>This file changed on disk while you were editing it.</span>
                  <button className="btn-small" onClick={() => openFile(v.file!)}>Load theirs</button>
                  <button className="btn-small" onClick={() => save(true)}>Keep mine</button>
                </div>
              )}
              {!current ? <p className="muted small pad">Opening…</p>
                : current.content.kind === "text" ? (
                  <CodeEditor path={v.file} text={current.dirty ? current.text : current.content.text}
                    onChange={(t) => setDoc((d) => (d && d.key === docKey && d.content.kind === "text" ? { ...d, text: t, dirty: t !== d.content.text } : d))}
                    onSave={() => save()} />
                ) : current.content.kind === "image" ? (
                  <div className="file-image"><img src={current.content.dataUrl} alt={name} /></div>
                ) : <p className="muted small pad">{current.content.kind === "binary" ? "This file isn't text, so it can't be shown here." : "This file is too big to open here."}</p>}
            </div>
          )}
        </div>
      )}
      {error && <div className="file-banner error" role="alert"><span>{error}</span><button className="icon-btn" onClick={() => setError("")} aria-label="Dismiss">×</button></div>}
    </PaneFrame>
  );
}
