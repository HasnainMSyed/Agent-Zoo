// The Files pane: the session's folder as a tree, and the picked file in an editor (CodeMirror).
// Files the agent changes update on screen; your unsaved edits are never overwritten without asking.
// Wide panes show the tree and the file side by side; narrow ones show one at a time.
// Like a file explorer: rename (F2 or right-click), drag to move, drop or paste files in from the computer.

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
interface Renaming { seq: number; sessionId: string; path: string; isDir: boolean; value: string; error: string; busy: boolean }
/** The right-click menu: the row it's for (null on empty space) and the folder new things go in. */
interface RowMenu { x: number; y: number; path: string | null; isDir: boolean; dir: string }
const DRAG_ENTRY = "application/x-zoo-entry";
interface Doc { key: string; content: Content; text: string; dirty: boolean; changedOnDisk: boolean }
const FRESH: View = { open: [""], dirs: {}, file: null, dir: "", showTree: true };

const DIMMED = new Set([".git", "node_modules", "dist", "out", "build", ".next", "target", "__pycache__", ".venv", "venv"]);
const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
const ancestors = (rel: string) => {
  const parts = rel ? rel.split("/") : [];
  return ["", ...parts.map((_, i) => parts.slice(0, i + 1).join("/"))];
};
const parentOf = (rel: string) => rel.slice(0, Math.max(0, rel.lastIndexOf("/")));
const baseOf = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1);
const isGit = (rel: string) => rel.split("/").some((p) => p.toLowerCase() === ".git");
/** Where a path ends up after `from` was renamed or moved to `to` (the same path when it wasn't affected). */
const moved = (p: string, from: string, to: string) => (p === from ? to : p.startsWith(from + "/") ? to + p.slice(from.length) : p);
const canMove = (from: string, isDir: boolean, dir: string) => dir !== parentOf(from) && !isGit(dir) && !(isDir && (dir === from || dir.startsWith(from + "/")));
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
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A newer copy from disk replaces the text (the pane only sends one when there are no unsaved edits).
  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== text) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
  }, [text]);

  // The language loads on demand, from the file name.
  useEffect(() => {
    const desc = LanguageDescription.matchFilename(languages, path.split(/[\\/]/).pop() ?? path);
    if (!desc) { view.current?.dispatch({ effects: lang.current.reconfigure([]) }); return; }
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
  const [renaming, setRenaming] = useState<Renaming | null>(null);
  const [rowMenu, setRowMenu] = useState<RowMenu | null>(null);
  const [dropKind, setDropKind] = useState<"move" | "copy">("copy");
  const [said, setSaid] = useState("");
  const tree = useRef<HTMLDivElement>(null);
  const rowMenuRef = useRef<HTMLDivElement>(null);
  const renameInput = useRef<HTMLInputElement>(null);
  const dragged = useRef<{ sessionId: string; path: string; isDir: boolean } | null>(null);
  const hover = useRef<{ path: string; timer: number } | null>(null);
  const focusRow = useRef<string | null>(null);
  const opening = useRef<string | null>(null);
  // Sessions in the same folder see the same files, so a rename or move reaches all of them.
  const folders = useRef<Record<string, string>>({});
  if (sessionId) folders.current[sessionId] = folder;
  const menuWrap = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const addBtn = useRef<HTMLButtonElement>(null);
  const createInput = useRef<HTMLInputElement>(null);
  const createSeq = useRef(0);
  // The open file: what's on disk (content), what's in the editor (text), and whether the disk copy moved on.
  const [doc, setDoc] = useState<Doc | null>(null);
  // Unsaved text of files that aren't on screen now. It waits here until you open them again.
  const [drafts, setDrafts] = useState<Record<string, Doc>>({});
  const draftsNow = useRef(drafts); draftsNow.current = drafts;
  const docNow = useRef(doc); docNow.current = doc;
  const show = (d: Doc) => { docNow.current = d; setDoc(d); };
  const putAway = () => { const d = docNow.current; if (d?.dirty) setDrafts((all) => ({ ...all, [d.key]: d })); };
  const docKey = sessionId && v.file ? `${sessionId}:${v.file}` : null;

  const loadDir = useCallback(async (rel: string, sid = sessionId) => {
    if (!sid) return;
    try {
      const list = await window.agents.files.list(sid, rel);
      setViews((prev) => { const cur = prev[sid] ?? FRESH; return { ...prev, [sid]: { ...cur, dirs: { ...cur.dirs, [rel]: list } } }; });
    } catch (err) { setError(cleanError(err)); }
  }, [sessionId]);

  const stopHover = () => { if (hover.current) window.clearTimeout(hover.current.timer); hover.current = null; };
  const endDrag = () => { stopHover(); setDropDir(null); };

  useEffect(() => { setMenuOpen(false); endDrag(); setCreating(null); setRenaming(null); setRowMenu(null); }, [sessionId, visible]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!renaming) return;
    const input = renameInput.current;
    if (!input) return;
    input.focus();
    const dot = renaming.isDir ? -1 : renaming.value.lastIndexOf(".");
    input.setSelectionRange(0, dot > 0 ? dot : renaming.value.length);
    input.scrollIntoView({ block: "nearest" });
  }, [renaming?.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  // Puts keyboard focus back on a row once it's on screen (after renaming or closing its menu).
  useEffect(() => {
    if (focusRow.current === null) return;
    const row = Array.from(tree.current?.querySelectorAll<HTMLElement>("[data-path]") ?? []).find((el) => el.dataset.path === focusRow.current);
    if (row) { focusRow.current = null; row.focus(); }
  });

  // The right-click menu: kept on screen, closed by Escape, a click elsewhere or scrolling.
  useEffect(() => {
    const el = rowMenuRef.current;
    if (!rowMenu || !el) return;
    el.showPopover();
    el.style.left = `${Math.max(8, Math.min(rowMenu.x, window.innerWidth - el.offsetWidth - 8))}px`;
    el.style.top = `${Math.max(8, Math.min(rowMenu.y, window.innerHeight - el.offsetHeight - 8))}px`;
    el.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const close = () => setRowMenu(null);
    const onDown = (e: Event) => { if (!el.contains(e.target as Node)) close(); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("scroll", onDown, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("scroll", onDown, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [rowMenu]);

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

  /** `fresh`: what's on disk, without the unsaved text. */
  const openFile = useCallback(async (rel: string, fresh = false) => {
    if (!sessionId) return;
    setView(() => ({ file: rel, showTree: false }));
    const key = `${sessionId}:${rel}`;
    if (docNow.current?.key !== key) putAway();
    opening.current = key;
    try {
      const content = await window.agents.files.read(sessionId, rel);
      if (opening.current !== key) return; // renamed, or another file was picked meanwhile
      // Opening can be asked for twice in a row: what the first one brought back stays.
      if (!fresh && docNow.current?.key === key && docNow.current.dirty) return;
      const draft = fresh ? undefined : draftsNow.current[key];
      setDrafts(({ [key]: _, ...rest }) => rest);
      if (draft && content.kind === "text" && draft.text !== content.text) show({ ...draft, changedOnDisk: Math.abs(content.mtime - draft.content.mtime) > 1 });
      else show({ key, content, text: content.kind === "text" ? content.text : "", dirty: false, changedOnDisk: false });
    } catch (err) { setError(cleanError(err)); }
  }, [sessionId, setView]);

  // Switching sessions shows that session's file again.
  useEffect(() => { if (!docKey) { putAway(); setDoc(null); } else if (doc?.key !== docKey && v.file) openFile(v.file); }, [docKey]); // eslint-disable-line react-hooks/exhaustive-deps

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

  /** After a rename or move: open folders, listings and the open file (with any unsaved text) follow it. */
  const follow = async (sid: string, from: string, to: string) => {
    const same = (id: string) => folders.current[id] === folders.current[sid];
    setViews((prev) => Object.fromEntries(Object.entries(prev).map(([id, cur]) => [id, !same(id) ? cur : {
      ...cur,
      open: cur.open.map((d) => moved(d, from, to)),
      dirs: Object.fromEntries(Object.entries(cur.dirs).map(([d, list]) => [moved(d, from, to), list])),
      file: cur.file === null ? null : moved(cur.file, from, to),
      dir: moved(cur.dir, from, to),
    }])));
    const newKey = (key: string) => {
      const cut = key.indexOf(":"), id = key.slice(0, cut);
      return same(id) ? `${id}:${moved(key.slice(cut + 1), from, to)}` : key;
    };
    if (opening.current) opening.current = newKey(opening.current);
    setDoc((d) => (d ? { ...d, key: newKey(d.key) } : d));
    setDrafts((all) => Object.fromEntries(Object.values(all).map((d) => { const key = newKey(d.key); return [key, { ...d, key }]; })));
    await Promise.all([...new Set([parentOf(from), parentOf(to)])].map((d) => loadDir(d, sid)));
  };

  const startRename = (path: string, isDir: boolean) => {
    if (!sessionId || isGit(path)) return;
    setRowMenu(null);
    setCreating(null);
    setError("");
    setRenaming({ seq: ++createSeq.current, sessionId, path, isDir, value: baseOf(path), error: "", busy: false });
  };

  const cancelRename = (refocus: boolean) => {
    if (refocus && renaming) focusRow.current = renaming.path;
    setRenaming(null);
  };

  const submitRename = async () => {
    if (!renaming || renaming.busy) return;
    const { sessionId: sid, path, value } = renaming;
    if (value === baseOf(path) || !value.trim()) { cancelRename(true); return; }
    setRenaming((r) => (r ? { ...r, busy: true, error: "" } : r));
    try {
      await window.agents.files.rename(sid, path, value);
      const to = join(parentOf(path), value);
      focusRow.current = to;
      setRenaming(null);
      setSaid(`Renamed ${baseOf(path)} to ${value}`);
      await follow(sid, path, to);
    } catch (err) {
      setRenaming((r) => (r ? { ...r, busy: false, error: cleanError(err) } : r));
      renameInput.current?.focus();
    }
  };

  const move = async (sid: string, path: string, dir: string) => {
    setError("");
    try {
      await window.agents.files.move(sid, path, dir);
      setSaid(`Moved ${baseOf(path)} into ${baseOf(dir) || rootName}`);
      await follow(sid, path, join(dir, baseOf(path)));
      if (dir) await revealDir(dir, sid);
    } catch (err) { setError(`Couldn't move ${baseOf(path)}: ${cleanError(err)}`); }
  };

  const startCreate = (isDir: boolean, dir = v.dir) => {
    if (!sessionId) return;
    setMenuOpen(false);
    setRowMenu(null);
    setRenaming(null);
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
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
    if (!items.length) return;
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length]?.focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
    else if (e.key === "Home") { e.preventDefault(); items[0]?.focus(); }
    else if (e.key === "End") { e.preventDefault(); items[items.length - 1]?.focus(); }
  };

  /** Files from the computer go into `target`, as copies. `run` returns null when there was nothing to add. */
  const addFrom = async (target: string, run: (sid: string) => Promise<ImportRes | null>) => {
    if (!sessionId) return;
    const sid = sessionId;
    setError("");
    try {
      const res = await run(sid);
      if (res?.added.length) setSaid(`Added ${res.added.length === 1 ? baseOf(res.added[0]!.rel) : `${res.added.length} items`} to ${baseOf(target) || rootName}`);
      await finishImport(sid, target, res);
    } catch (err) { setError(cleanError(err)); }
  };

  const addPaths = (files: FileList, target: string) => {
    const paths = Array.from(files).map((f) => window.agents.files.pathFor(f)).filter(Boolean);
    if (paths.length) void addFrom(target, (sid) => window.agents.files.import(sid, target, paths));
  };

  /** The folder a drop or paste on this element means: a folder row is itself, a file row is its folder. */
  const dirAt = (el: Element, fallback: string) =>
    el.closest<HTMLElement>("[data-drop-dir]")?.dataset.dropDir ?? (el.closest(".file-view") && v.file ? parentOf(v.file) : fallback);

  /** What a drag over the panel would do: move a row, copy files in, or nothing. */
  const dragPlan = (e: React.DragEvent): { kind: "move" | "copy"; dir: string } | null => {
    const el = e.target as Element;
    const own = dragged.current;
    if (own && own.sessionId === sessionId && e.dataTransfer.types.includes(DRAG_ENTRY)) {
      if (!tree.current?.contains(el)) return null;
      const dir = dirAt(el, "");
      return canMove(own.path, own.isDir, dir) ? { kind: "move", dir } : null;
    }
    return sessionId && hasFiles(e) ? { kind: "copy", dir: dirAt(el, "") } : null;
  };

  // Capture phase, so the editor doesn't take a dropped file and type its contents in.
  const onDragOver = (e: React.DragEvent) => {
    const ours = e.dataTransfer.types.includes(DRAG_ENTRY);
    if (!ours && !(sessionId && hasFiles(e))) return;
    e.preventDefault();
    e.stopPropagation();
    const plan = dragPlan(e);
    e.dataTransfer.dropEffect = plan?.kind ?? "none";
    setDropDir(plan?.dir ?? null);
    if (plan) setDropKind(plan.kind);
    // Resting on a closed folder opens it.
    const row = plan ? (e.target as Element).closest<HTMLElement>('[data-kind="dir"]') : null;
    const path = row?.getAttribute("aria-expanded") === "false" ? row.dataset.path! : null;
    if (hover.current?.path === path) return;
    stopHover();
    if (path) hover.current = { path, timer: window.setTimeout(() => {
      setView((cur) => ({ open: cur.open.includes(path) ? cur.open : [...cur.open, path] }));
      void loadDir(path);
    }, 700) };
  };

  const onDragLeave = (e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) endDrag();
  };

  const onDrop = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes(DRAG_ENTRY) && !(sessionId && hasFiles(e))) return;
    e.preventDefault();
    e.stopPropagation();
    const plan = dragPlan(e), own = dragged.current;
    dragged.current = null;
    endDrag();
    if (!plan || !sessionId) return;
    if (plan.kind === "move") void move(sessionId, own!.path, plan.dir);
    else addPaths(e.dataTransfer.files, plan.dir);
  };

  const onPaste = (e: React.ClipboardEvent) => {
    if ((e.target as Element).tagName === "INPUT") return;
    e.preventDefault();
    const target = dirAt(e.target as Element, v.dir);
    if (e.clipboardData.files.length) addPaths(e.clipboardData.files, target);
    else void addFrom(target, (sid) => window.agents.files.paste(sid, target));
  };

  const onTreeKey = (e: React.KeyboardEvent) => {
    if (e.key !== "F2") return;
    const row = (e.target as Element).closest<HTMLElement>("[data-path]");
    if (!row) return;
    e.preventDefault();
    startRename(row.dataset.path!, row.dataset.kind === "dir");
  };

  const onTreeMenu = (e: React.MouseEvent) => {
    const el = e.target as HTMLElement;
    if (el.tagName === "INPUT") return;
    e.preventDefault();
    const row = el.closest<HTMLElement>("[data-path]");
    // From the keyboard there's no pointer, so the menu opens by the row.
    const at = e.button === 2 ? { x: e.clientX, y: e.clientY } : (() => { const r = el.getBoundingClientRect(); return { x: r.left + 24, y: r.bottom }; })();
    const path = row?.dataset.path ?? null;
    setMenuOpen(false);
    setRowMenu({ ...at, path, isDir: row?.dataset.kind === "dir", dir: path === null ? "" : row?.dataset.kind === "dir" ? path : parentOf(path) });
  };

  const onRowMenuKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      focusRow.current = rowMenu?.path ?? null;
      setRowMenu(null);
    } else onMenuKey(e);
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

  const renderRename = (depth: number) => (
    <div className="ft-create ft-rename" style={{ paddingLeft: 10 + depth * 14 }}>
      <div className="ft-create-row">
        <span className="ft-icon" aria-hidden="true">{renaming!.isDir ? "›" : ""}</span>
        <input ref={renameInput} className={`ft-input ${renaming!.error ? "bad" : ""}`}
          value={renaming!.value} readOnly={renaming!.busy} spellCheck={false}
          aria-label={`New name for ${baseOf(renaming!.path)}`}
          aria-invalid={Boolean(renaming!.error)} aria-describedby={renaming!.error ? "ft-rename-err" : undefined}
          onChange={(e) => setRenaming((r) => (r ? { ...r, value: e.target.value, error: "" } : r))}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") { e.preventDefault(); void submitRename(); }
            else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancelRename(true); }
          }}
          onBlur={() => setRenaming((r) => (r && !r.busy && r.value === baseOf(r.path) ? null : r))} />
      </div>
      {renaming!.error && <div id="ft-rename-err" className="ft-create-err" role="alert">{renaming!.error}</div>}
    </div>
  );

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
          const edit = renaming?.sessionId === sessionId && renaming?.path === path;
          return (
            <div key={path} role="none" data-drop-dir={e.dir ? path : rel}>
              {edit ? renderRename(depth) : (
                <button role="treeitem"
                  className={`ft-row ${e.dir ? "dir" : "file"} ${path === v.file ? "on" : ""} ${e.dir && v.dir === path ? "target" : ""} ${e.dir && dropDir === path ? "drop-on" : ""} ${DIMMED.has(e.name) || e.name.startsWith(".") ? "dim" : ""}`}
                  style={pad} title={path} aria-expanded={e.dir ? open : undefined}
                  data-path={path} data-kind={e.dir ? "dir" : "file"}
                  aria-keyshortcuts={isGit(path) ? undefined : "F2"} draggable={!isGit(path)}
                  onDragStart={(ev) => {
                    dragged.current = { sessionId: sessionId!, path, isDir: e.dir };
                    ev.dataTransfer.setData(DRAG_ENTRY, path);
                    ev.dataTransfer.effectAllowed = "move";
                  }}
                  onDragEnd={() => { dragged.current = null; endDrag(); }}
                  // Clicking the open file again keeps what you've typed.
                  onClick={() => (e.dir ? toggleDir(path) : path === v.file && current?.dirty ? setView(() => ({ showTree: false })) : openFile(path))}>
                  <span className={`ft-icon ${open ? "open" : ""}`} aria-hidden="true">{e.dir ? "›" : ""}</span>
                  <span className="ft-name">{e.name}</span>{(path === v.file ? current?.dirty : drafts[`${sessionId}:${path}`]) && <span className="ft-unsaved" title="Not saved yet">•<span> not saved</span></span>}
                </button>
              )}
              {open && <div role="group" className={dropDir === path ? "drop-in" : undefined}>{renderDir(path, depth + 1)}</div>}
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
  const menuDir = rowMenu ? baseOf(rowMenu.dir) || rootName : "";
  return (
    <div style={{ display: "contents" }} onDragOverCapture={onDragOver} onDragLeave={onDragLeave} onDropCapture={onDrop}>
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
          <div ref={tree} className={`file-tree ${dropDir === "" ? "drop-root" : ""}`} role="tree" aria-label={`Files in ${folder}`} tabIndex={-1}
            data-drop-dir="" onKeyDown={onTreeKey} onContextMenu={onTreeMenu} onPaste={onPaste}
            onClick={(e) => { if (e.target === e.currentTarget) { e.currentTarget.focus(); setView(() => ({ dir: "" })); } }}>
            <button className={`ft-root ${v.dir === "" ? "target" : ""} ${dropDir === "" ? "drop-on" : ""}`}
              title={folder} data-drop-dir="" onClick={() => setView(() => ({ dir: "" }))}>{rootName}</button>
            {renderDir("", 0)}
          </div>
          {v.file && (
            <div className="file-view">
              <div className="file-bar">
                <button className="icon-btn tree-toggle" onClick={() => { focusRow.current = v.file; setView((cur) => ({ showTree: !cur.showTree })); }} aria-label="Show the file list" title="Show the file list">☰</button>
                <span className="file-path" title={v.file}>{v.file}{current?.dirty ? " •" : ""}</span>
                {current && <span className="muted tiny">{fmtSize(current.content.size)}</span>}
                <button className="icon-btn" onClick={() => window.agents.files.reveal(sessionId, v.file!)} aria-label="Show in the file manager" title="Show in the file manager">⤴</button>
                <button className="icon-btn" onClick={() => { putAway(); setView(() => ({ file: null, showTree: true })); setDoc(null); }} aria-label="Close the file" title="Close the file">×</button>
              </div>
              {current?.changedOnDisk && (
                <div className="file-banner" role="alert">
                  <span>This file changed on disk while you were editing it.</span>
                  <button className="btn-small" onClick={() => openFile(v.file!, true)}>Load theirs</button>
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
      {dropDir !== null && <div className="files-drop-hint" aria-hidden="true">{dropKind === "move" ? "Move" : "Copy"} into <strong>{baseOf(dropDir) || rootName}</strong></div>}
      <div className="files-said" role="status">{said}</div>
      {rowMenu && sessionId && (
        <div ref={rowMenuRef} popover="manual" className="files-menu new-here-menu" role="menu" aria-label={rowMenu.path ? `Actions for ${baseOf(rowMenu.path)}` : `Actions for ${rootName}`} onKeyDown={onRowMenuKey}>
          {rowMenu.path !== null && <>
            <button role="menuitem" disabled={isGit(rowMenu.path)} onClick={() => startRename(rowMenu.path!, rowMenu.isDir)}>Rename<kbd>F2</kbd></button>
            <div className="files-menu-sep" role="separator" />
          </>}
          <button role="menuitem" onClick={() => startCreate(false, rowMenu.dir)}>New file in {menuDir}</button>
          <button role="menuitem" onClick={() => startCreate(true, rowMenu.dir)}>New folder in {menuDir}</button>
          <div className="files-menu-sep" role="separator" />
          <button role="menuitem" onClick={() => { setRowMenu(null); void window.agents.files.reveal(sessionId, rowMenu.path ?? ""); }}>Show in the file manager</button>
        </div>
      )}
    </PaneFrame>
    </div>
  );
}
