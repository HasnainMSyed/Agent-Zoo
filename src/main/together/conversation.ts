// Conversation features: queue persistence + "Send now", mid-conversation agent switch (handoff), and side chat.

import { randomUUID } from "node:crypto";
import type { AgentEvent, AgentId, ToolKind } from "@shared/events";
import { envelope, parseEnvelopes, type Envelope, type QueueItem } from "@shared/together";
import type { HandoffLink, SavedQueueItem, SideChatState } from "@shared/conversation";
import { picturesNote } from "@shared/images";
import type { ZooCore } from "./core";

const AGENTS: readonly AgentId[] = ["claude", "codex", "grok", "gemini"];
const AGENT_NAME: Record<AgentId, string> = { claude: "Claude Code", codex: "Codex", grok: "Grok", gemini: "Gemini" };
const DEFAULT_MAX_HANDOFF_CHARS = 60_000; // ~15,000 tokens (under 16,000 tokens even for dense code)

export interface TranscriptEdit { file: string; added: number; removed: number }
export interface TranscriptCommand { cmd: string; ok?: boolean; output: string }
export interface TranscriptTurn {
  user?: string;
  assistant: string;
  edits: TranscriptEdit[];
  commands: TranscriptCommand[];
  questions: string[];
}
export interface TranscriptState {
  turns: TranscriptTurn[];
  plan: { text: string; status: "pending" | "active" | "done" }[];
  pendingQuestions: Map<string, string>;
  activeTools: Map<string, { tool: ToolKind; title: string; input: Record<string, unknown>; turnIdx: number }>;
  hadTurn: boolean;
}

export function createTranscriptState(): TranscriptState {
  return { turns: [], plan: [], pendingQuestions: new Map(), activeTools: new Map(), hadTurn: false };
}

function cleanUserText(text: string): string {
  const all = parseEnvelopes(text);
  if (!all.length) return text.trim();
  return all.map(cleanEnvelope).join("\n\n");
}
function cleanEnvelope(env: Envelope): string {
  if (env.kind === "handoff") return `[Previous handoff from ${env.attrs.from || env.attrs.fromAgent || "another agent"}]\n${env.body.slice(0, 1200)}`;
  const who = env.attrs.from ? `From ${env.attrs.from}` : env.kind;
  return `[${who}] ${env.body.trim()}`;
}

function ensureTurn(state: TranscriptState): TranscriptTurn {
  if (!state.turns.length) state.turns.push({ assistant: "", edits: [], commands: [], questions: [] });
  return state.turns[state.turns.length - 1]!;
}

/** Feeds a single AgentEvent into the per-session transcript tracker. */
export function recordTranscriptEvent(state: TranscriptState, e: AgentEvent) {
  if (e.kind === "history") {
    state.turns = [];
    state.plan = [];
    state.pendingQuestions.clear();
    state.activeTools.clear();
    state.hadTurn = e.events.some((ev) => ev.kind === "user.message");
    for (const ev of e.events) recordTranscriptEvent(state, ev);
    return;
  }
  switch (e.kind) {
    case "user.message":
      state.hadTurn = true;
      state.turns.push({ user: [e.images && `[${picturesNote(e.images.length)}, not included here]`, cleanUserText(e.text)].filter(Boolean).join(" "), assistant: "", edits: [], commands: [], questions: [] });
      break;
    case "message.delta":
      if (!e.parentToolId) ensureTurn(state).assistant += e.text;
      break;
    case "message.done":
      if (!e.parentToolId && e.text) {
        const turn = ensureTurn(state);
        // Replace streaming text if it matches prefix, otherwise append as a new paragraph.
        if (!turn.assistant || e.text.startsWith(turn.assistant.slice(0, 40))) turn.assistant = e.text;
        else turn.assistant = `${turn.assistant}\n\n${e.text}`;
      }
      break;
    case "tool.started":
      if (!e.parentToolId) {
        ensureTurn(state);
        state.activeTools.set(e.id, { tool: e.tool, title: e.title, input: e.input, turnIdx: state.turns.length - 1 });
      }
      break;
    case "tool.finished": {
      const started = state.activeTools.get(e.id);
      if (!started) break;
      state.activeTools.delete(e.id);
      const turn = state.turns[started.turnIdx] ?? ensureTurn(state);
      if (started.tool === "edit" || e.result.kind === "edit") {
        const file = e.result.kind === "edit"
          ? e.result.filePath
          : String(started.input.file_path ?? started.input.path ?? started.title ?? "");
        let added = 0, removed = 0;
        if (e.result.kind === "edit") {
          for (const h of e.result.hunks) {
            for (const line of h.lines) {
              if (line.startsWith("+")) added++;
              else if (line.startsWith("-")) removed++;
            }
          }
        }
        if (file) turn.edits.push({ file, added, removed });
      } else if (started.tool === "shell" || e.result.kind === "shell") {
        const cmd = String(started.input.command ?? started.input.cmd ?? started.title ?? "").trim();
        const raw = e.result.kind === "shell"
          ? [e.result.stdout, e.result.stderr].filter(Boolean).join("\n")
          : e.result.kind === "text" ? e.result.text : "";
        if (cmd) turn.commands.push({ cmd: cmd.slice(0, 240), ok: e.ok, output: raw.trim().slice(0, 500) });
      }
      break;
    }
    case "plan.updated":
      state.plan = e.items.map((p) => ({ ...p }));
      break;
    case "permission.request":
      if (e.question) {
        const q = (e.reason || e.title || "").trim();
        if (q) {
          state.pendingQuestions.set(e.id, q);
          ensureTurn(state).questions.push(q);
        }
      }
      break;
    case "permission.resolved":
      state.pendingQuestions.delete(e.id);
      break;
    case "turn.done":
      state.activeTools.clear();
      break;
  }
}

function trimMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max < 80) return text.slice(0, max - 3) + "...";
  const head = Math.floor(max * 0.65);
  const tail = max - head - 28;
  return `${text.slice(0, head)}\n[... ${text.length - head - tail} chars trimmed ...]\n${text.slice(text.length - tail)}`;
}

function formatTurnFull(turn: TranscriptTurn, idx: number, maxTurnChars: number): { text: string; trimmed: boolean } {
  const parts: string[] = [`### Turn ${idx + 1}`];
  if (turn.user) parts.push(`User:\n${turn.user}`);
  if (turn.edits.length) parts.push(`Files changed: ${[...new Set(turn.edits.map((e) => e.file))].join(", ")}`);
  if (turn.commands.length) {
    parts.push(`Commands:\n${turn.commands.map((c) => `- \`${c.cmd}\` (${c.ok === false ? "failed" : "ok"})${c.output ? `: ${c.output.replace(/\s+/g, " ").slice(0, 180)}` : ""}`).join("\n")}`);
  }
  if (turn.assistant) parts.push(`Assistant:\n${turn.assistant}`);
  const joined = parts.join("\n\n");
  if (joined.length <= maxTurnChars) return { text: joined, trimmed: false };
  return { text: trimMiddle(joined, maxTurnChars), trimmed: true };
}

function formatTurnShort(turn: TranscriptTurn, idx: number): string {
  const bits: string[] = [`- Turn ${idx + 1}:`];
  if (turn.user) bits.push(`User asked: ${turn.user.replace(/\s+/g, " ").slice(0, 220)}${turn.user.length > 220 ? "..." : ""}`);
  if (turn.assistant) bits.push(`Answer: ${turn.assistant.replace(/\s+/g, " ").slice(0, 260)}${turn.assistant.length > 260 ? "..." : ""}`);
  if (turn.edits.length) bits.push(`Edited: ${[...new Set(turn.edits.map((e) => e.file))].join(", ")}`);
  if (turn.commands.length) bits.push(`Ran: ${turn.commands.map((c) => `${c.cmd.slice(0, 60)} (${c.ok === false ? "failed" : "ok"})`).join("; ")}`);
  return bits.join(" ");
}

function extractOpenQuestions(state: TranscriptState): string[] {
  const out = [...state.pendingQuestions.values()];
  const last = state.turns[state.turns.length - 1];
  if (last?.assistant) {
    const lines = last.assistant.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.endsWith("?") && l.length > 8 && l.length < 240);
    for (const q of lines.slice(-3)) if (!out.includes(q)) out.push(q);
  }
  return out.slice(0, 6);
}

export interface HandoffBuildResult {
  body: string;
  omitted?: string;
  estimatedTokens: number;
}

/** Builds a bounded (~16k token max) conversation handoff: newest in full, older shortened, with a clear omission note. */
export function buildHandoff(state: TranscriptState, opts: {
  fromAgent: AgentId;
  fromHandle?: string;
  fromTitle?: string;
  cwd: string;
  maxChars?: number;
  sideChat?: boolean;
}): HandoffBuildResult {
  const maxChars = Math.max(1200, opts.maxChars ?? DEFAULT_MAX_HANDOFF_CHARS);
  const fromName = AGENT_NAME[opts.fromAgent] ?? opts.fromAgent;
  const headerLines = opts.sideChat
    ? [
        `This is a read-only side question about an ongoing ${fromName} conversation in ${opts.cwd}.`,
        `Do not edit files or run commands that modify files. Answer the user's side question based on this context.`,
      ]
    : [
        `Continuing a conversation from ${fromName}${opts.fromHandle ? ` (@${opts.fromHandle})` : ""} in ${opts.cwd}.`,
        opts.fromTitle ? `Original topic: ${opts.fromTitle}` : "",
        `The original session stays untouched. Pick up where it left off.`,
      ].filter(Boolean);

  // Aggregate files changed across all turns.
  const fileMap = new Map<string, { added: number; removed: number; edits: number }>();
  for (const t of state.turns) {
    for (const ed of t.edits) {
      const cur = fileMap.get(ed.file) ?? { added: 0, removed: 0, edits: 0 };
      cur.added += ed.added;
      cur.removed += ed.removed;
      cur.edits++;
      fileMap.set(ed.file, cur);
    }
  }
  const allCommands = state.turns.flatMap((t) => t.commands);
  const openQuestions = extractOpenQuestions(state);

  const metaSections: string[] = [];
  if (state.plan.length) {
    metaSections.push("## Current plan\n" + state.plan.map((p) => `- [${p.status}] ${p.text}`).join("\n"));
  }
  if (fileMap.size) {
    const entries = [...fileMap.entries()].slice(0, 60);
    const lines = entries.map(([file, st]) => `- ${file}${st.added || st.removed ? ` (+${st.added}/-${st.removed})` : ""}`);
    if (fileMap.size > 60) lines.push(`- ... and ${fileMap.size - 60} more files`);
    metaSections.push("## Files changed\n" + lines.join("\n"));
  }
  if (allCommands.length) {
    const recentCmds = allCommands.slice(-20);
    const omittedCmds = allCommands.length - recentCmds.length;
    const lines = recentCmds.map((c, i) => {
      const showOut = i >= recentCmds.length - 5 && c.output;
      const status = c.ok === false ? "failed" : "ok";
      return `- \`${c.cmd}\` -> ${status}${showOut ? ` (${c.output.replace(/\s+/g, " ").slice(0, 140)})` : ""}`;
    });
    if (omittedCmds > 0) lines.unshift(`- (${omittedCmds} earlier commands not listed here)`);
    metaSections.push("## Commands run\n" + lines.join("\n"));
  }
  if (openQuestions.length) {
    metaSections.push("## Open questions\n" + openQuestions.map((q) => `- ${q}`).join("\n"));
  }

  const headerText = headerLines.join("\n");
  const metaText = trimMiddle(metaSections.join("\n\n"), Math.floor(maxChars * 0.3));
  const reserveForOmittedNote = 260;
  let remaining = Math.max(400, maxChars - headerText.length - metaText.length - reserveForOmittedNote - 40);

  // Fill from newest turn backwards: newest in full, then older shortened, then omit earliest.
  const fullKept: string[] = [];
  const shortKept: string[] = [];
  let shortenedCount = 0;
  let droppedCount = 0;
  let trimmedLong = 0;
  let stillFull = true;

  for (let i = state.turns.length - 1; i >= 0; i--) {
    const turn = state.turns[i]!;
    if (stillFull) {
      const cap = i === state.turns.length - 1 ? remaining : Math.min(remaining, Math.floor(maxChars * 0.45));
      const full = formatTurnFull(turn, i, Math.max(300, cap));
      if (full.text.length + 2 <= remaining || fullKept.length === 0) {
        const piece = full.text.length > remaining ? trimMiddle(full.text, remaining) : full.text;
        fullKept.unshift(piece);
        remaining -= piece.length + 2;
        if (full.trimmed || piece.length < full.text.length) trimmedLong++;
        if (remaining < 350) stillFull = false;
        continue;
      }
      stillFull = false;
    }
    const short = formatTurnShort(turn, i);
    if (short.length + 1 <= remaining) {
      shortKept.unshift(short);
      remaining -= short.length + 1;
      shortenedCount++;
    } else {
      droppedCount++;
    }
  }

  const omittedParts: string[] = [];
  if (droppedCount > 0) omittedParts.push(`${droppedCount} earliest ${droppedCount === 1 ? "turn was" : "turns were"} left out`);
  if (shortenedCount > 0) omittedParts.push(`${shortenedCount} older ${shortenedCount === 1 ? "turn was" : "turns were"} shortened`);
  if (trimmedLong > 0) omittedParts.push(`long output in ${trimmedLong} ${trimmedLong === 1 ? "turn" : "turns"} was trimmed`);
  if (allCommands.length > 20) omittedParts.push(`${allCommands.length - 20} earlier commands were omitted`);
  const omitted = omittedParts.length ? `Note on what was left out: ${omittedParts.join("; ")} to stay under the handoff size limit.` : undefined;

  const sections: string[] = [headerText];
  if (omitted) sections.push(omitted);
  if (metaText) sections.push(metaText);
  if (shortKept.length) sections.push("## Earlier conversation (shortened)\n" + shortKept.join("\n"));
  if (fullKept.length) sections.push("## Recent conversation\n" + fullKept.join("\n\n"));
  else if (!state.turns.length) sections.push("## Conversation\nNo messages yet.");

  let body = sections.join("\n\n");
  if (body.length > maxChars) body = trimMiddle(body, maxChars);
  return { body, omitted, estimatedTokens: Math.ceil(body.length / 4) };
}

interface SavedQueueStore {
  active: Record<string, SavedQueueItem[]>;
  offered: Record<string, SavedQueueItem[]>;
}

const SIDE_MODE: Record<AgentId, { mode: SideChatState["mode"]; permissionMode?: string; warning?: string }> = {
  claude: { mode: "plan", permissionMode: "plan" },
  codex: { mode: "read-only", permissionMode: "read-only" },
  gemini: { mode: "plan", permissionMode: "plan" },
  grok: { mode: "unrestricted", warning: "Grok doesn't have a built-in read-only mode, so avoid approving file edits here." },
};

export function addConversation(core: ZooCore) {
  core.defaults({ keepQueuedMessages: true });

  const transcripts = new Map<string, TranscriptState>();
  const sessionKeys = new Map<string, string>(); // sessionId -> person.key
  const sideChats = new Map<string, SideChatState>(); // mainSessionId -> SideChatState
  const sideToMain = new Map<string, string>(); // sideSessionId -> mainSessionId
  const sideHandoffPending = new Map<string, { mainSessionId: string; attrs: Record<string, string | undefined>; body: string }>();

  const savedStore = core.store<SavedQueueStore>("saved-queue", { active: {}, offered: {} });
  const linksStore = core.store<HandoffLink[]>("handoff-links", []);

  // Any queued user messages that were still active when the app last closed become offered on restart.
  let migrated = false;
  for (const [key, items] of Object.entries(savedStore.value.active)) {
    if (!items.length) continue;
    const prev = savedStore.value.offered[key] ?? [];
    const seen = new Set(prev.map((x) => x.id));
    savedStore.value.offered[key] = [...prev, ...items.filter((x) => !seen.has(x.id))];
    migrated = true;
  }
  if (Object.keys(savedStore.value.active).length) {
    savedStore.value.active = {};
    migrated = true;
  }
  if (migrated) savedStore.save();

  const emitSaved = () => core.tell("conv:saved-queue", savedStore.value.offered);
  const emitLinks = () => core.tell("conv:links", linksStore.value);
  const emitSides = () => core.tell("conv:side-chats", [...sideChats.values()]);

  /** Pictures aren't kept on disk, so a message kept for later says what is missing. */
  const words = (q: QueueItem) => (q.images ? `${q.text}\n\n[${picturesNote(q.images.length)} went with this message and must be pasted again.]`.trim() : q.text);
  const syncLiveQueue = () => {
    if (core.settings.value.keepQueuedMessages === false) return;
    const byKey: Record<string, SavedQueueItem[]> = {};
    for (const item of core.queued()) {
      if (item.source !== "user" || !core.isOpen(item.sessionId)) continue;
      const key = core.me(item.sessionId)?.key ?? sessionKeys.get(item.sessionId);
      if (!key) continue;
      (byKey[key] ??= []).push({ id: item.id, text: words(item), createdAt: item.createdAt });
    }
    // Only update keys belonging to currently open sessions so closed sessions aren't wiped.
    let changed = false;
    for (const [sid, key] of sessionKeys) {
      if (!core.isOpen(sid)) continue;
      const next = byKey[key] ?? [];
      const prev = savedStore.value.active[key] ?? [];
      if (JSON.stringify(prev) !== JSON.stringify(next)) {
        if (next.length) savedStore.value.active[key] = next;
        else delete savedStore.value.active[key];
        changed = true;
      }
    }
    if (changed) savedStore.save();
  };

  const backfillKey = (sessionId: string, key: string) => {
    if (sessionKeys.get(sessionId) === key) return;
    sessionKeys.set(sessionId, key);
    syncLiveQueue();
    let linkChanged = false;
    for (const l of linksStore.value) {
      if (l.from.sessionId === sessionId && !l.from.key) { l.from.key = key; linkChanged = true; }
      if (l.to.sessionId === sessionId && !l.to.key) { l.to.key = key; linkChanged = true; }
    }
    if (linkChanged) { linksStore.save(); emitLinks(); }
  };

  core.on("opened", (id) => {
    transcripts.set(id, createTranscriptState());
    const key = core.me(id)?.key;
    if (key) backfillKey(id, key);
    if (key && savedStore.value.offered[key]?.length) emitSaved();
  });

  core.on("event", (id, e) => {
    let tr = transcripts.get(id);
    if (!tr) { tr = createTranscriptState(); transcripts.set(id, tr); }
    recordTranscriptEvent(tr, e);
    const key = core.me(id)?.key;
    if (key) backfillKey(id, key);
  });

  core.on("queue", () => syncLiveQueue());
  // Switched off: what's saved would be offered again later, even though it was sent long ago.
  const applyKeep = () => {
    if (core.settings.value.keepQueuedMessages !== false) { syncLiveQueue(); return; }
    if (Object.keys(savedStore.value.active).length) { savedStore.value.active = {}; savedStore.save(); }
  };
  core.on("settings", applyKeep);

  core.on("closed", (id) => {
    // Preserve any user-queued messages remaining on this session for next time it opens.
    const key = sessionKeys.get(id);
    if (key && core.settings.value.keepQueuedMessages !== false) {
      const remaining = core.queued(id).filter((q) => q.source === "user");
      const fallback = savedStore.value.active[key] ?? [];
      const toKeep = remaining.length
        ? remaining.map((q) => ({ id: q.id, text: words(q), createdAt: q.createdAt }))
        : fallback;
      delete savedStore.value.active[key];
      if (toKeep.length) {
        const prev = savedStore.value.offered[key] ?? [];
        const seen = new Set(prev.map((x) => x.id));
        savedStore.value.offered[key] = [...prev, ...toKeep.filter((x) => !seen.has(x.id))];
        savedStore.save();
        emitSaved();
      }
    }
    sessionKeys.delete(id);
    transcripts.delete(id);

    // If a main session closes, close its temporary side chat too.
    const side = sideChats.get(id);
    if (side) {
      sideChats.delete(id);
      sideToMain.delete(side.sideSessionId);
      sideHandoffPending.delete(side.sideSessionId);
      if (core.isOpen(side.sideSessionId)) core.close(side.sideSessionId);
      emitSides();
    }
    // If a side chat itself closes, drop it from the map.
    const mainId = sideToMain.get(id);
    if (mainId) {
      sideToMain.delete(id);
      sideHandoffPending.delete(id);
      if (sideChats.get(mainId)?.sideSessionId === id) {
        sideChats.delete(mainId);
        emitSides();
      }
    }
  });

  // ---- Queue calls ----

  core.handle("conv:send-now", async ({ sessionId, id }) => {
    const item = core.queued(sessionId).find((q) => q.id === id);
    if (!item) return;
    await core.onCall("zoo:queue-edit", { id, to: 0 });
    const st = core.state(sessionId);
    if (st?.running) core.makeWay(sessionId, id);
    else core.pump();
  });

  core.handle("conv:saved-queue", ({ sessionId }) => {
    if (!sessionId) return Object.values(savedStore.value.offered).flat();
    const key = core.me(sessionId)?.key ?? sessionKeys.get(sessionId);
    return key ? [...(savedStore.value.offered[key] ?? [])] : [];
  });

  core.handle("conv:restore-queue", ({ sessionId, ids }) => {
    const key = core.me(sessionId)?.key ?? sessionKeys.get(sessionId);
    if (!key) return;
    const offered = savedStore.value.offered[key];
    if (!offered?.length) return;
    const pick = ids ? new Set(ids) : null;
    const toRestore = offered.filter((x) => !pick || pick.has(x.id));
    const left = offered.filter((x) => pick && !pick.has(x.id));
    if (left.length) savedStore.value.offered[key] = left;
    else delete savedStore.value.offered[key];
    savedStore.save();
    for (const item of toRestore) core.enqueue(sessionId, item.text, "user");
    emitSaved();
  });

  core.handle("conv:dismiss-queue", ({ sessionId, ids }) => {
    const key = core.me(sessionId)?.key ?? sessionKeys.get(sessionId);
    if (!key) return;
    const offered = savedStore.value.offered[key];
    if (!offered?.length) return;
    if (!ids) delete savedStore.value.offered[key];
    else {
      const drop = new Set(ids);
      const left = offered.filter((x) => !drop.has(x.id));
      if (left.length) savedStore.value.offered[key] = left;
      else delete savedStore.value.offered[key];
    }
    savedStore.save();
    emitSaved();
  });

  // ---- Switch agent mid-conversation ----

  const waitUntilStopped = (sessionId: string, timeoutMs = 6000) => new Promise<void>((resolve) => {
    if (!core.state(sessionId)?.running) { resolve(); return; }
    const start = Date.now();
    const poll = setInterval(() => {
      if (!core.state(sessionId)?.running || Date.now() - start > timeoutMs) { clearInterval(poll); resolve(); }
    }, 50);
  });

  core.handle("conv:switch", async ({ sessionId, agent, stopFirst }) => {
    if (!AGENTS.includes(agent)) throw new Error("Choose Claude Code, Codex, Grok or Gemini.");
    const me = core.me(sessionId);
    const st = core.state(sessionId);
    if (!me || !st) throw new Error("That session isn't open.");
    if (st.running) {
      if (!stopFirst) throw new Error("Wait for the current turn to finish, or stop it first.");
      core.stop(sessionId);
      await waitUntilStopped(sessionId);
    }
    const tr = transcripts.get(sessionId) ?? createTranscriptState();
    const handoff = buildHandoff(tr, { fromAgent: me.agent, fromHandle: me.handle, fromTitle: me.title, cwd: me.cwd });
    // Never carry over permissions: permissionMode is intentionally omitted so the new session uses its normal mode.
    const opened = core.open({
      agent,
      cwd: me.cwd,
      project: me.project,
      title: me.title ? `${me.title} (${AGENT_NAME[agent]})` : undefined,
      focus: true,
    });
    const toPerson = core.me(opened.id);
    const link: HandoffLink = {
      id: randomUUID(),
      createdAt: Date.now(),
      from: { key: me.key, sessionId, agent: me.agent, handle: me.handle, title: me.title, cwd: me.cwd },
      to: { key: toPerson?.key, sessionId: opened.id, agent, handle: toPerson?.handle, title: opened.title, cwd: me.cwd },
      omitted: handoff.omitted,
    };
    linksStore.value = [link, ...linksStore.value].slice(0, 200);
    linksStore.save();
    emitLinks();

    const env = envelope("handoff", {
      from: me.handle,
      fromAgent: me.agent,
      fromKey: me.key,
      fromSessionId: sessionId,
      fromTitle: me.title,
      linkId: link.id,
      omitted: handoff.omitted,
    }, handoff.body);
    core.enqueue(opened.id, env, "user");
    return { sessionId: opened.id, link };
  });

  core.handle("conv:links", ({ sessionId }) => {
    if (!sessionId) return linksStore.value;
    const key = core.me(sessionId)?.key ?? sessionKeys.get(sessionId);
    return linksStore.value.filter((l) =>
      l.from.sessionId === sessionId || l.to.sessionId === sessionId
      || (key && (l.from.key === key || l.to.key === key)),
    );
  });

  core.handle("conv:open-linked", ({ key, sessionId }) => {
    if (sessionId && core.isOpen(sessionId)) return { sessionId };
    if (key) {
      const p = core.byKey(key);
      if (p) return { sessionId: core.wake(p) };
    }
    throw new Error("That linked conversation could not be reopened.");
  });

  // ---- Side chat ----

  core.handle("conv:side-open", ({ sessionId }) => {
    const existing = sideChats.get(sessionId);
    if (existing && core.isOpen(existing.sideSessionId)) return existing;
    const me = core.me(sessionId);
    const st = core.state(sessionId);
    if (!me || !st) throw new Error("That session isn't open.");
    const tr = transcripts.get(sessionId) ?? createTranscriptState();
    const spec = SIDE_MODE[me.agent];
    const canFork = me.agent !== "grok" && Boolean(st.nativeId) && tr.hadTurn;
    const useHandoff = !canFork && tr.turns.length > 0;
    const opened = core.open({
      agent: me.agent,
      cwd: me.cwd,
      project: me.project,
      resumeId: canFork ? st.nativeId : undefined,
      fork: canFork || undefined,
      permissionMode: spec.permissionMode,
      title: `Side chat: ${me.title}`,
      parent: sessionId,
      sideChat: true,
      focus: false,
    });
    if (useHandoff) {
      const handoff = buildHandoff(tr, { fromAgent: me.agent, fromHandle: me.handle, fromTitle: me.title, cwd: me.cwd, sideChat: true });
      sideHandoffPending.set(opened.id, {
        mainSessionId: sessionId,
        attrs: { from: me.handle, fromAgent: me.agent, fromTitle: me.title, sideChat: "true", omitted: handoff.omitted },
        body: handoff.body,
      });
    }
    const side: SideChatState = {
      mainSessionId: sessionId,
      sideSessionId: opened.id,
      agent: me.agent,
      mode: spec.mode,
      method: canFork ? "fork" : useHandoff ? "handoff" : "fresh",
      warning: spec.warning,
    };
    sideChats.set(sessionId, side);
    sideToMain.set(opened.id, sessionId);
    emitSides();
    return side;
  });

  core.handle("conv:side-send", ({ mainSessionId, text }) => {
    const clean = text.trim();
    if (!clean) return;
    const side = sideChats.get(mainSessionId);
    if (!side || !core.isOpen(side.sideSessionId)) throw new Error("That side chat isn't open.");
    const pending = sideHandoffPending.get(side.sideSessionId);
    if (pending) {
      sideHandoffPending.delete(side.sideSessionId);
      const env = envelope("handoff", pending.attrs, `${pending.body}\n\n## Side question\n${clean}`);
      core.enqueue(side.sideSessionId, env, "user");
    } else {
      core.enqueue(side.sideSessionId, clean, "user");
    }
  });

  core.handle("conv:side-close", ({ mainSessionId }) => {
    const side = sideChats.get(mainSessionId);
    if (!side) return;
    sideChats.delete(mainSessionId);
    sideToMain.delete(side.sideSessionId);
    sideHandoffPending.delete(side.sideSessionId);
    if (core.isOpen(side.sideSessionId)) core.close(side.sideSessionId);
    emitSides();
  });

  core.handle("conv:side-keep", ({ mainSessionId }) => {
    const side = sideChats.get(mainSessionId);
    if (!side || !core.isOpen(side.sideSessionId)) throw new Error("That side chat isn't open.");
    sideChats.delete(mainSessionId);
    sideToMain.delete(side.sideSessionId);
    const pending = sideHandoffPending.get(side.sideSessionId);
    if (pending) {
      sideHandoffPending.delete(side.sideSessionId);
      core.enqueue(side.sideSessionId, envelope("handoff", pending.attrs, pending.body), "user");
    }
    const st = core.state(side.sideSessionId);
    if (st) st.info.sideChat = false;
    core.tell("conv:side-kept", { sessionId: side.sideSessionId });
    emitSides();
    return { sessionId: side.sideSessionId };
  });

  core.handle("conv:side-state", ({ mainSessionId }) => {
    const all = [...sideChats.values()];
    return mainSessionId ? all.filter((s) => s.mainSessionId === mainSessionId) : all;
  });
}
