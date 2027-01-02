// Agent Zoo phone web app client.
// Security rule: all text from agents, sessions, and projects is inserted strictly as DOM text
// (textContent / createTextNode), never as HTML. Served under strict CSP with no inline scripts.

(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const make = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  };

  const AGENT_LABEL = { claude: "Claude", codex: "Codex", grok: "Grok", gemini: "Gemini" };
  const STATUS_LABEL = { idle: "Ready", running: "Working", waiting: "Needs answer", terminal: "Terminal", asleep: "Asleep" };
  const NEED_LABEL = {
    approval: "Approval",
    question: "Question",
    helper: "Helper request",
    letter: "Letter",
    browser: "Browser",
    crew: "Crew paused",
    automation: "Automation",
    held: "On hold",
    need: "Needs you",
  };

  const THEME_KEY = "zoo.phone.theme";
  const BACKOFF_MIN = 1000;
  const BACKOFF_MAX = 15000;
  const STALE_MS = 45000;

  // App state
  let openId = null;
  let lastState = null;
  let lastSession = null;
  let connState = "connecting"; // connecting | connected | reconnecting | disconnected | unpaired
  let stream = null;
  let reconnectTimer = null;
  let watchdogTimer = null;
  let backoffMs = BACKOFF_MIN;
  let lastBeat = 0;
  let paired = false;
  let refreshInFlight = false;
  let refreshQueued = false;
  let installPrompt = null;

  // Preserved UI state across live updates
  const expandedTools = new Set();
  const draftAnswers = new Map(); // askId -> { picked: string[], words: string }
  let hasUnreadBelow = false;
  let newAgent = "claude";

  // ---- Relative time formatting ----

  function timeAgo(ms) {
    if (!ms || typeof ms !== "number") return "";
    const diff = Math.max(0, Date.now() - ms);
    const sec = Math.floor(diff / 1000);
    if (sec < 45) return "Just now";
    const min = Math.floor(sec / 60);
    if (min < 60) return min + "m ago";
    const hr = Math.floor(min / 60);
    if (hr < 24) return hr + "h ago";
    const day = Math.floor(hr / 24);
    return day + "d ago";
  }

  /** "Resets Tue 3:00 PM, in 2 days", in this phone's own time. */
  function resetText(w) {
    if (!w.resetsAt) return w.usedPct ? "Reset time not known yet" : "Starts when you use it";
    const at = w.resetsAt * 1000, left = at - Date.now();
    if (left <= 0) return "Has reset";
    const d = new Date(at), opts = { hour: "numeric", minute: "2-digit" };
    if (d.toDateString() !== new Date().toDateString()) opts.weekday = "short";
    if (left > 6 * 86400000) { opts.month = "short"; opts.day = "numeric"; }
    const min = Math.max(1, Math.round(left / 60000)), h = Math.floor(min / 60), days = Math.floor(h / 24);
    const word = (n, w1) => n + " " + w1 + (n === 1 ? "" : "s");
    return "Resets " + d.toLocaleString(undefined, opts) + ", in " + (days ? word(days, "day") : h ? word(h, "hour") : word(min, "minute"));
  }

  // ---- Theme (auto / light / dark) ----

  function readTheme() {
    try {
      const v = localStorage.getItem(THEME_KEY);
      return v === "light" || v === "dark" ? v : "auto";
    } catch {
      return "auto";
    }
  }

  function applyTheme(mode) {
    const root = document.documentElement;
    if (mode === "auto") delete root.dataset.theme;
    else root.dataset.theme = mode;
    const btn = $("theme-btn");
    btn.textContent = mode === "dark" ? "☾" : mode === "light" ? "☀" : "◐";
    btn.title = "Theme: " + (mode === "auto" ? "System" : mode === "dark" ? "Dark" : "Light");
    btn.setAttribute("aria-label", btn.title);
    try { localStorage.setItem(THEME_KEY, mode); } catch { /* ignore */ }
  }

  function cycleTheme() {
    const cur = readTheme();
    const next = cur === "auto" ? "dark" : cur === "dark" ? "light" : "auto";
    applyTheme(next);
  }

  // ---- Connection state UI ----

  function setConn(next, detail) {
    connState = next;
    const pill = $("conn-pill");
    const label = $("conn-label");
    const banner = $("conn-banner");
    const bannerText = $("conn-banner-text");
    pill.dataset.state = next;

    if (next === "connected") {
      label.textContent = "Live";
      banner.hidden = true;
      return;
    }
    if (next === "connecting") {
      label.textContent = "Connecting";
      banner.hidden = true;
      return;
    }
    if (next === "reconnecting") {
      label.textContent = "Reconnecting";
      banner.className = "banner warn";
      bannerText.textContent = detail || "Reconnecting to Agent Zoo…";
      banner.hidden = false;
      return;
    }
    if (next === "unpaired") {
      label.textContent = "Not paired";
      banner.hidden = true;
      return;
    }
    label.textContent = "Offline";
    banner.className = "banner";
    bannerText.textContent = detail || (navigator.onLine === false ? "Phone is offline." : "Not connected to Agent Zoo.");
    banner.hidden = false;
  }

  const say = (text) => {
    const el = $("say");
    el.textContent = text || "";
    el.hidden = !text;
  };

  // ---- API helper ----

  async function api(path, body) {
    let res;
    try {
      res = await fetch("/api/" + path, body !== undefined
        ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
        : { cache: "no-store" });
    } catch {
      if (paired) setConn("disconnected");
      throw Object.assign(new Error("Can't reach Agent Zoo. Is your computer awake and on the same network?"), { network: true });
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      paired = false;
      stopStream();
      setConn("unpaired");
      showUnpaired(data.error);
      throw Object.assign(new Error(data.error || "This device isn't connected."), { status: 401 });
    }
    if (!res.ok) {
      throw Object.assign(new Error(data.error || "That didn't work."), { status: res.status });
    }
    return data;
  }

  function act(fn) {
    return async (...args) => {
      try {
        say();
        return await fn(...args);
      } catch (err) {
        if (err && err.status !== 401) say(err.message || "Something went wrong.");
        return undefined;
      }
    };
  }

  // ---- Unpaired view ----

  function showUnpaired(message) {
    openId = null;
    $("back").hidden = true;
    $("stop").hidden = true;
    $("new-btn").hidden = true;
    $("form").hidden = true;
    $("jump-btn").hidden = true;
    $("title").textContent = "Agent Zoo";
    $("subtitle").hidden = true;

    const card = make("div", "empty-card");
    card.append(
      make("h2", "", "Connect this phone"),
      make("p", "", message || "This device isn't connected yet. Open Agent Zoo on your computer, go to Settings → Together → Phone access, and scan the QR code."),
    );
    $("main").replaceChildren(card);
  }

  // ---- Home view ----

  function renderNeedCard(n) {
    const btn = make("button", "need-card level-" + n.level + (n.level === 0 ? " urgent" : ""));
    btn.type = "button";
    const top = make("div", "need-top");
    const kind = make("span", "need-kind", NEED_LABEL[n.kind] || "Needs you");
    const when = make("span", "need-time", timeAgo(n.at));
    top.append(kind, when);

    const title = make("div", "need-title", n.title);
    btn.append(top, title);
    if (n.detail) btn.append(make("div", "need-detail", n.detail));

    const foot = make("div", "need-foot" + (n.answerable || n.sessionId ? "" : " desktop-only"),
      n.answerable ? "Answer in chat ›" : n.sessionId ? "Open chat (review on computer) ›" : "Handle on your computer");
    btn.append(foot);

    btn.addEventListener("click", () => {
      if (n.sessionId) {
        goSession(n.sessionId, n.askId);
      } else {
        say("Handle this item in Agent Zoo on your computer.");
      }
    });
    return btn;
  }

  function renderSessionRow(s) {
    const row = make("button", "session-row " + s.agent);
    row.type = "button";
    const dot = make("span", "dot" + (s.status === "running" || s.status === "waiting" ? " active" : ""));
    dot.setAttribute("aria-hidden", "true");

    const body = make("span", "session-body");
    body.append(make("strong", "session-title", s.title || s.name));
    const parts = [s.name, timeAgo(s.updatedAt)];
    if (s.queued) parts.push(s.queued + " queued");
    body.append(make("span", "session-meta", parts.filter(Boolean).join(" · ")));

    const badge = make("span", "state-badge " + s.status, STATUS_LABEL[s.status] || s.status);
    row.append(dot, body, badge);
    row.addEventListener("click", () => goSession(s.id));
    return row;
  }

  function renderHome(state) {
    lastState = state;
    if (openId) return;

    $("back").hidden = true;
    $("stop").hidden = true;
    $("form").hidden = true;
    $("jump-btn").hidden = true;
    $("new-btn").hidden = !(state.projects && state.projects.length);
    $("title").textContent = "Agent Zoo";
    $("subtitle").hidden = true;

    const nodes = [];

    // 1. Needs you (ordered by urgency from server, matching src/shared/board.ts)
    if (state.needs && state.needs.length) {
      const head = make("div", "section-head");
      const st = make("h2", "section-title", "Needs you");
      st.append(make("span", "count-pill", String(state.needs.length)));
      head.append(st);
      const list = make("div", "needs-list");
      for (const n of state.needs) list.append(renderNeedCard(n));
      nodes.push(head, list);
    }

    // 2. Sessions grouped by project
    const sessions = state.sessions || [];
    if (sessions.length) {
      const groups = new Map();
      for (const s of sessions) {
        const key = s.projectId || s.folder || "default";
        let g = groups.get(key);
        if (!g) {
          g = {
            id: s.projectId,
            name: s.projectName || s.folder || "Project",
            hint: s.projectHint || "",
            waiting: false,
            latest: 0,
            sessions: [],
          };
          groups.set(key, g);
        }
        g.sessions.push(s);
        if (s.status === "waiting") g.waiting = true;
        if ((s.updatedAt || 0) > g.latest) g.latest = s.updatedAt || 0;
      }

      const orderedGroups = [...groups.values()].sort((a, b) =>
        Number(b.waiting) - Number(a.waiting) || b.latest - a.latest || a.name.localeCompare(b.name));

      const head = make("div", "section-head");
      head.append(make("h2", "section-title", "Projects"));
      nodes.push(head);

      for (const g of orderedGroups) {
        const wrap = make("section", "project-group");
        const pHead = make("div", "project-head");
        const nameEl = make("div", "project-name", g.name);
        if (g.hint) nameEl.append(make("span", "project-hint", g.hint));
        pHead.append(nameEl);

        if (g.id && state.projects && state.projects.some((p) => p.id === g.id)) {
          const addBtn = make("button", "project-add", "+ New");
          addBtn.type = "button";
          addBtn.setAttribute("aria-label", "New session in " + g.name);
          addBtn.addEventListener("click", () => openNewDialog(g.id));
          pHead.append(addBtn);
        }

        const card = make("div", "group-card");
        const sortedSessions = [...g.sessions].sort((a, b) =>
          (a.status === "waiting" ? 0 : a.status === "running" ? 1 : 2) - (b.status === "waiting" ? 0 : b.status === "running" ? 1 : 2)
          || (b.updatedAt || 0) - (a.updatedAt || 0));
        for (const s of sortedSessions) card.append(renderSessionRow(s));

        wrap.append(pHead, card);
        nodes.push(wrap);
      }
    } else {
      const card = make("div", "empty-card");
      card.append(
        make("h2", "", "No open sessions"),
        make("p", "", state.projects && state.projects.length
          ? "Start a new session in one of your known projects, or open one in Agent Zoo on your computer."
          : "Open a session in Agent Zoo on your computer and it will show up here."),
      );
      if (state.projects && state.projects.length) {
        const startBtn = make("button", "btn-main", "Start a session");
        startBtn.type = "button";
        startBtn.addEventListener("click", () => openNewDialog());
        card.append(startBtn);
      }
      nodes.push(card);
    }

    // 3. Plan usage, with when each limit starts again
    if (state.usage && state.usage.length) {
      const head = make("div", "section-head");
      head.append(make("h2", "section-title", "Plan usage"));
      const card = make("div", "group-card usage-card");
      for (const u of state.usage) {
        const row = make("div", "usage-agent");
        row.append(make("strong", "", AGENT_LABEL[u.agent] || u.agent));
        for (const w of u.windows) {
          const line = make("div", "usage-line");
          line.append(make("span", "", w.label + " " + w.usedPct + "%"), make("span", "usage-reset", resetText(w)));
          row.append(line);
        }
        card.append(row);
      }
      nodes.push(head, card);
    }
    if (state.projects && state.projects.length) {
      const note = make("button", "btn-secondary note-btn", "Write down a problem");
      note.type = "button";
      note.addEventListener("click", openNoteDialog);
      nodes.push(note);
    }

    const main = $("main");
    main.dataset.view = "home";
    main.dataset.id = "";
    main.replaceChildren(...nodes);
  }

  // ---- Chat view & smart DOM reconciliation ----

  function itemKey(item, index) {
    return item.id ? item.type + ":" + item.id : item.type + ":" + index;
  }

  function itemSignature(item) {
    if (item.type === "ask" && !item.decision) {
      // Keep unanswered approval cards stable while the user types or toggles choices.
      return JSON.stringify([item.id, item.title, item.open, item.options, item.detail]);
    }
    return JSON.stringify(item);
  }

  function renderToolItem(item) {
    const det = make("details", "chat-item tool-fold" + (item.running ? " running" : item.ok === false ? " fail" : ""));
    if (expandedTools.has(item.id)) det.open = true;
    det.addEventListener("toggle", () => {
      if (det.open) expandedTools.add(item.id);
      else expandedTools.delete(item.id);
    });

    const sum = make("summary");
    const glyph = make("span", "tool-glyph", item.running ? "●" : item.ok === false ? "✕" : "✓");
    glyph.setAttribute("aria-hidden", "true");
    sum.append(glyph, make("span", "tool-name", item.name || "Tool"), make("span", "tool-title", item.title || item.text || ""));
    if (item.detail) sum.append(make("span", "tool-chev", "›"));
    det.append(sum);

    if (item.detail) {
      det.append(make("pre", "tool-detail-pre", item.detail));
    } else {
      det.append(make("pre", "tool-detail-pre", item.title || item.text || "No details"));
    }
    return det;
  }

  function renderAskItem(item) {
    if (item.decision) {
      const done = make("div", "chat-item msg-notice" + (item.denied ? " denied" : ""),
        (item.denied ? "✕ " : "✓ ") + item.title + " — " + item.decision);
      return done;
    }

    const card = make("div", "chat-item ask");
    card.setAttribute("role", "alertdialog");
    card.setAttribute("aria-label", "Approve " + item.title);
    card.dataset.askId = item.id;

    const head = make("div", "ask-head");
    head.append(
      make("strong", "", item.name + (item.question ? " asks" : " wants to run")),
      make("span", "", item.title),
    );
    card.append(head);

    if (item.detail) {
      const prefix = item.tool === "shell" && !item.detail.startsWith("$ ") ? "$ " : "";
      card.append(make("pre", "ask-pre", prefix + item.detail));
    }
    if (item.reason) card.append(make("p", "ask-reason", item.reason));

    const sendDecision = async (decision, disableScope) => {
      const buttons = disableScope.querySelectorAll("button, input");
      buttons.forEach((b) => { b.disabled = true; });
      try {
        await api("decide", { id: openId, ask: item.id, decision });
        draftAnswers.delete(item.id);
      } finally {
        await refreshNow();
      }
    };

    if (item.open === "words" || item.open === "several") {
      const several = item.open === "several";
      const choices = (item.options || []).filter((o) => o.id !== "deny");
      const skip = (item.options || []).find((o) => o.id === "deny");
      const draft = draftAnswers.get(item.id) || { picked: [], words: "" };
      draftAnswers.set(item.id, draft);

      const form = make("form", "answers-form");
      const submitBtn = make("button", several ? "btn-main" : "btn-secondary", "Answer");
      submitBtn.type = "submit";

      const syncSubmit = () => {
        const all = [...draft.picked, draft.words.trim()].filter(Boolean);
        submitBtn.disabled = !all.length;
        submitBtn.textContent = several && all.length ? "Answer (" + all.length + ")" : "Answer";
      };

      for (const o of choices) {
        const opt = make("button", "answer-opt");
        opt.type = "button";
        if (several) {
          const isPicked = draft.picked.includes(o.label);
          opt.setAttribute("aria-pressed", String(isPicked));
          const check = make("span", "answer-check", isPicked ? "✓" : "");
          check.setAttribute("aria-hidden", "true");
          opt.append(check);
        }
        const copy = make("span", "answer-copy");
        copy.append(make("strong", "", o.label));
        if (o.about) copy.append(make("span", "", o.about));
        opt.append(copy);

        opt.addEventListener("click", act(async () => {
          if (several) {
            const idx = draft.picked.indexOf(o.label);
            if (idx >= 0) draft.picked.splice(idx, 1);
            else draft.picked.push(o.label);
            const on = draft.picked.includes(o.label);
            opt.setAttribute("aria-pressed", String(on));
            const chk = opt.querySelector(".answer-check");
            if (chk) chk.textContent = on ? "✓" : "";
            syncSubmit();
          } else {
            await sendDecision(o.id, form);
          }
        }));
        form.append(opt);
      }

      const ownRow = make("div", "answer-own");
      const input = make("input", "answer-input");
      input.type = "text";
      input.maxLength = 2000;
      input.value = draft.words;
      input.placeholder = several ? "Something else as well" : "Or answer in your own words";
      input.setAttribute("aria-label", "Your own answer");
      input.addEventListener("input", () => {
        draft.words = input.value;
        syncSubmit();
      });
      ownRow.append(input, submitBtn);

      if (skip) {
        const skipBtn = make("button", "btn-secondary", skip.label);
        skipBtn.type = "button";
        skipBtn.addEventListener("click", act(() => sendDecision("deny", form)));
        ownRow.append(skipBtn);
      }

      form.addEventListener("submit", act(async (e) => {
        e.preventDefault();
        const all = [...draft.picked, draft.words.trim()].filter(Boolean);
        if (!all.length) return;
        await sendDecision("choice:=" + all.join(", "), form);
      }));

      syncSubmit();
      form.append(ownRow);
      card.append(form);
    } else {
      const wrap = make("div", "ask-buttons");
      (item.options || []).forEach((o, idx) => {
        const cls = o.id === "deny" ? "btn-deny" : idx === 0 && !item.question ? "btn-main" : "";
        const btn = make("button", cls, o.label);
        btn.type = "button";
        btn.addEventListener("click", act(() => sendDecision(o.id, wrap)));
        wrap.append(btn);
      });
      card.append(wrap);
    }
    return card;
  }

  function renderChatItem(item) {
    switch (item.type) {
      case "user": return make("div", "chat-item msg-user", item.text);
      case "agent": {
        const el = make("div", "chat-item msg-agent" + (item.streaming ? " streaming" : ""));
        el.append(window.ZooMarkdown.renderMarkdown(item.text, document));
        return el;
      }
      case "letter": {
        const el = make("div", "chat-item msg-letter");
        el.append(make("div", "msg-letter-head", "Letter from " + item.from));
        el.append(window.ZooMarkdown.renderMarkdown(item.text, document));
        return el;
      }
      case "tool": return renderToolItem(item);
      case "ask": return renderAskItem(item);
      case "error": return make("div", "chat-item msg-error", item.text);
      case "notice": return make("div", "chat-item msg-notice", item.text);
      default: return make("div", "chat-item msg-notice", item.text || "");
    }
  }

  function isNearBottom(el) {
    return el.scrollHeight - el.scrollTop - el.clientHeight < 90;
  }

  function updateJumpButton() {
    const btn = $("jump-btn");
    const main = $("main");
    if (!openId) {
      btn.hidden = true;
      return;
    }
    const farUp = main.scrollHeight - main.scrollTop - main.clientHeight > 120;
    btn.hidden = !farUp;
    if (!farUp) hasUnreadBelow = false;
    btn.classList.toggle("fresh", hasUnreadBelow);
    btn.textContent = hasUnreadBelow ? "↓ New messages" : "↓ Latest";
  }

  function renderSession(s, focusAskId) {
    lastSession = s;
    if (openId !== s.id) return;

    const main = $("main");
    const switched = main.dataset.view !== "chat" || main.dataset.id !== s.id;
    const prevScrollTop = main.scrollTop;
    const prevScrollHeight = main.scrollHeight;
    const wasNearBottom = switched || isNearBottom(main);

    $("back").hidden = false;
    $("new-btn").hidden = true;
    $("form").hidden = false;
    $("stop").hidden = s.status !== "running" && s.status !== "waiting";

    $("title").textContent = s.title || s.name;
    const subParts = [s.name, STATUS_LABEL[s.status] || s.status];
    if (s.model) subParts.push(s.model);
    if (s.queued) subParts.push(s.queued + " waiting");
    $("subtitle").textContent = subParts.join(" · ");
    $("subtitle").hidden = false;

    const items = s.items || [];
    const desired = [];

    if (!items.length) {
      const empty = make("div", "empty-card");
      empty.append(make("h2", "", "Ready to go"), make("p", "", "Send a message below to start this conversation."));
      empty.dataset.key = "empty";
      empty.dataset.sig = "empty";
      desired.push(empty);
    } else {
      const existing = new Map();
      if (!switched) {
        for (const child of Array.from(main.children)) {
          if (child.dataset && child.dataset.key) existing.set(child.dataset.key, child);
        }
      }
      items.forEach((item, idx) => {
        const key = itemKey(item, idx);
        const sig = itemSignature(item);
        const prev = existing.get(key);
        if (prev && prev.dataset.sig === sig) {
          desired.push(prev);
        } else {
          const el = renderChatItem(item);
          el.dataset.key = key;
          el.dataset.sig = sig;
          desired.push(el);
        }
      });
    }

    if (s.status === "running") {
      const work = make("div", "working-row");
      const dot = make("span", "dot active " + s.agent);
      dot.setAttribute("aria-hidden", "true");
      work.append(dot, make("span", "", (AGENT_LABEL[s.agent] || s.name) + " is working…"));
      work.dataset.key = "working";
      work.dataset.sig = "working:" + s.agent;
      desired.push(work);
    }

    if (switched) {
      main.replaceChildren(...desired);
    } else {
      // Patch DOM in place so focus, text selection, and inputs stay untouched.
      const keep = new Set(desired);
      for (const child of Array.from(main.children)) {
        if (!keep.has(child)) child.remove();
      }
      desired.forEach((node, idx) => {
        const current = main.children[idx];
        if (current !== node) main.insertBefore(node, current || null);
      });
    }

    main.dataset.view = "chat";
    main.dataset.id = s.id;

    if (focusAskId) {
      const target = main.querySelector('[data-ask-id="' + CSS.escape(focusAskId) + '"]');
      if (target) target.scrollIntoView({ block: "center" });
      else main.scrollTop = main.scrollHeight;
    } else if (wasNearBottom) {
      main.scrollTop = main.scrollHeight;
      hasUnreadBelow = false;
    } else {
      main.scrollTop = prevScrollTop;
      if (main.scrollHeight > prevScrollHeight + 8) hasUnreadBelow = true;
    }
    updateJumpButton();
  }

  // ---- Navigation & refresh ----

  async function refreshNow(focusAskId) {
    if (refreshInFlight) {
      refreshQueued = true;
      return;
    }
    refreshInFlight = true;
    try {
      if (openId) {
        const id = openId;
        try {
          const s = await api("session?id=" + encodeURIComponent(id));
          if (openId === id) renderSession(s, focusAskId);
        } catch (err) {
          if (err && err.status === 404) {
            openId = null;
            if (location.hash) history.replaceState(null, "", "/");
            say("That session was closed.");
            const st = await api("state");
            renderHome(st);
          } else {
            throw err;
          }
        }
      } else {
        const st = await api("state");
        renderHome(st);
      }
    } finally {
      refreshInFlight = false;
      if (refreshQueued) {
        refreshQueued = false;
        refreshNow();
      }
    }
  }

  const refresh = act(() => refreshNow());

  function goHome() {
    openId = null;
    hasUnreadBelow = false;
    if (location.hash) location.hash = "";
    refresh();
  }

  function goSession(id, focusAskId) {
    openId = id;
    hasUnreadBelow = false;
    $("text").value = "";
    $("text").style.height = "auto";
    updateSendEnabled();
    location.hash = "s/" + encodeURIComponent(id);
    act(() => refreshNow(focusAskId))();
  }

  window.addEventListener("hashchange", () => {
    const m = /^#s\/(.+)$/.exec(location.hash);
    if (m) {
      const target = decodeURIComponent(m[1]);
      if (openId !== target) {
        openId = target;
        refresh();
      }
    } else if (openId) {
      openId = null;
      refresh();
    }
  });

  // ---- New session dialog ----

  async function loadModels(agent) {
    const sel = $("new-model");
    sel.replaceChildren(make("option", "", "Loading models…"));
    sel.disabled = true;
    try {
      const data = await api("models?agent=" + encodeURIComponent(agent));
      if (newAgent !== agent) return;
      const opts = [make("option", "", "Default model")];
      opts[0].value = "";
      for (const m of data.models || []) {
        const o = make("option", "", m.label || m.id);
        o.value = m.id;
        opts.push(o);
      }
      sel.replaceChildren(...opts);
    } catch {
      const def = make("option", "", "Default model");
      def.value = "";
      sel.replaceChildren(def);
    } finally {
      sel.disabled = false;
    }
  }

  function openNewDialog(preferredProjectId) {
    const projects = (lastState && lastState.projects) || [];
    if (!projects.length) {
      say("Open a project in Agent Zoo on your computer first.");
      return;
    }

    const projSel = $("new-project");
    projSel.replaceChildren(...projects.map((p) => {
      const o = make("option", "", p.hint ? p.name + " (" + p.hint + ")" : p.name);
      o.value = p.id;
      return o;
    }));
    if (preferredProjectId && projects.some((p) => p.id === preferredProjectId)) {
      projSel.value = preferredProjectId;
    }

    const agentsWrap = $("new-agents");
    const agents = (lastState && lastState.agents) || ["claude", "codex", "grok", "gemini"];
    agentsWrap.replaceChildren(...agents.map((a) => {
      const btn = make("button", "agent-opt " + a);
      btn.type = "button";
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-checked", String(a === newAgent));
      btn.dataset.agent = a;
      const dot = make("span", "dot");
      dot.setAttribute("aria-hidden", "true");
      btn.append(dot, make("span", "", AGENT_LABEL[a] || a));
      btn.addEventListener("click", () => {
        newAgent = a;
        for (const other of agentsWrap.querySelectorAll(".agent-opt")) {
          other.setAttribute("aria-checked", String(other.dataset.agent === a));
        }
        loadModels(a);
      });
      return btn;
    }));

    $("new-prompt").value = "";
    $("new-error").hidden = true;
    loadModels(newAgent);

    const dlg = $("new-dialog");
    if (typeof dlg.showModal === "function") dlg.showModal();
    else dlg.setAttribute("open", "");
  }

  function closeDialog(dlg) {
    if (typeof dlg.close === "function") dlg.close();
    else dlg.removeAttribute("open");
  }

  $("new-btn").addEventListener("click", () => openNewDialog());
  $("new-close").addEventListener("click", () => closeDialog($("new-dialog")));
  $("new-cancel").addEventListener("click", () => closeDialog($("new-dialog")));
  $("new-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = $("new-error");
    errEl.hidden = true;
    const submitBtn = $("new-submit");
    submitBtn.disabled = true;
    try {
      const body = {
        projectId: $("new-project").value,
        agent: newAgent,
      };
      const model = $("new-model").value;
      if (model) body.model = model;
      const prompt = $("new-prompt").value.trim();
      if (prompt) body.prompt = prompt;
      const created = await api("start", body);
      closeDialog($("new-dialog"));
      goSession(created.id);
    } catch (err) {
      errEl.textContent = (err && err.message) || "Couldn't start that session.";
      errEl.hidden = false;
    } finally {
      submitBtn.disabled = false;
    }
  });

  // ---- Write down a problem ----

  function openNoteDialog() {
    const sel = $("note-project"), was = sel.value;
    const projects = (lastState && lastState.projects) || [];
    sel.replaceChildren(...projects.map((p) => {
      const o = make("option", "", p.hint ? p.name + " (" + p.hint + ")" : p.name);
      o.value = p.id;
      return o;
    }));
    if (projects.some((p) => p.id === was)) sel.value = was;
    $("note-error").hidden = true;
    const dlg = $("note-dialog");
    if (typeof dlg.showModal === "function") dlg.showModal();
    else dlg.setAttribute("open", "");
  }
  $("note-close").addEventListener("click", () => closeDialog($("note-dialog")));
  $("note-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("note-submit").disabled = true;
    $("note-error").hidden = true;
    try {
      await api("problem", { projectId: $("note-project").value, text: $("note-text").value });
      $("note-text").value = "";
      closeDialog($("note-dialog"));
    } catch (err) {
      $("note-error").textContent = (err && err.message) || "Couldn't save that.";
      $("note-error").hidden = false;
    } finally {
      $("note-submit").disabled = false;
    }
  });

  // ---- Info & install dialog ----

  function openInfoDialog() {
    const connText = connState === "connected"
      ? "Connected live to Agent Zoo on " + location.host + "."
      : connState === "reconnecting"
        ? "Trying to reconnect to Agent Zoo on " + location.host + "."
        : "Not connected right now. Check that your computer is awake, Agent Zoo is open, and your phone is on the same network.";
    $("info-conn-detail").textContent = connText;

    const secure = window.isSecureContext;
    $("info-https-note").textContent = secure
      ? "This connection is in a secure context (" + location.protocol + "//). You can install Agent Zoo to your Home Screen, and the lightweight service worker is active."
      : "You're connected over plain HTTP on your local network. You can still add Agent Zoo to your Home Screen from your browser menu, but offline service workers and push notifications require HTTPS (for example via Tailscale Serve).";

    $("install-btn").hidden = !installPrompt;
    const dlg = $("info-dialog");
    if (typeof dlg.showModal === "function") dlg.showModal();
    else dlg.setAttribute("open", "");
  }

  $("conn-pill").addEventListener("click", openInfoDialog);
  $("info-close").addEventListener("click", () => closeDialog($("info-dialog")));
  $("info-done").addEventListener("click", () => closeDialog($("info-dialog")));
  $("info-retry").addEventListener("click", () => {
    closeDialog($("info-dialog"));
    reconnectNow();
  });
  $("install-btn").addEventListener("click", async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice.catch(() => {});
    installPrompt = null;
    $("install-btn").hidden = true;
  });

  // ---- Composer & controls ----

  function updateSendEnabled() {
    $("send-btn").disabled = !$("text").value.trim();
  }

  $("back").addEventListener("click", goHome);
  $("theme-btn").addEventListener("click", cycleTheme);
  $("retry-btn").addEventListener("click", () => reconnectNow());
  $("stop").addEventListener("click", act(async () => {
    if (!openId) return;
    await api("stop", { id: openId });
    await refreshNow();
  }));

  $("jump-btn").addEventListener("click", () => {
    const main = $("main");
    hasUnreadBelow = false;
    main.scrollTo({ top: main.scrollHeight, behavior: "smooth" });
    updateJumpButton();
  });

  $("main").addEventListener("scroll", () => {
    if (openId) updateJumpButton();
  }, { passive: true });

  $("text").addEventListener("input", () => {
    const ta = $("text");
    ta.style.height = "auto";
    ta.style.height = Math.min(ta.scrollHeight + 2, Math.round(window.innerHeight * 0.32)) + "px";
    updateSendEnabled();
  });

  $("form").addEventListener("submit", act(async (e) => {
    e.preventDefault();
    const ta = $("text");
    const text = ta.value.trim();
    const id = openId;
    if (!id || !text) return;
    $("send-btn").disabled = true;
    try {
      await api("send", { id, text });
      if (openId !== id) return;
      ta.value = "";
      ta.style.height = "auto";
      hasUnreadBelow = false;
      await refreshNow();
      $("main").scrollTop = $("main").scrollHeight;
    } finally {
      updateSendEnabled();
    }
  }));

  // Keep composer comfortable above virtual keyboards on iOS Safari.
  if (window.visualViewport) {
    const fitViewport = () => {
      document.documentElement.style.height = window.visualViewport.height + "px";
      if (openId && isNearBottom($("main"))) {
        $("main").scrollTop = $("main").scrollHeight;
      }
    };
    window.visualViewport.addEventListener("resize", fitViewport);
  }

  // ---- Auto-reconnect SSE stream & sleep recovery ----

  function stopStream() {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    clearInterval(watchdogTimer);
    watchdogTimer = null;
    if (stream) {
      stream.close();
      stream = null;
    }
  }

  function scheduleReconnect() {
    if (!paired || reconnectTimer) return;
    if (navigator.onLine === false) {
      setConn("disconnected", "Phone is offline. Will reconnect when back online.");
      return;
    }
    setConn("reconnecting");
    const jitter = Math.round(Math.random() * 400);
    const delay = backoffMs + jitter;
    backoffMs = Math.min(BACKOFF_MAX, backoffMs * 2);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectStream();
    }, delay);
  }

  function connectStream() {
    if (!paired) return;
    stopStream();
    if (navigator.onLine === false) {
      setConn("disconnected", "Phone is offline.");
      return;
    }

    lastBeat = Date.now();
    const es = new EventSource("/api/events");
    stream = es;

    es.addEventListener("open", () => {
      if (stream !== es) return;
      backoffMs = BACKOFF_MIN;
      lastBeat = Date.now();
      setConn("connected");
      refresh();
    });

    es.addEventListener("ping", () => {
      lastBeat = Date.now();
      if (connState !== "connected") setConn("connected");
    });

    es.addEventListener("message", (m) => {
      lastBeat = Date.now();
      try {
        const ids = JSON.parse(m.data);
        if (!openId || ids.includes(openId) || ids.includes("*")) refresh();
      } catch { /* ignore malformed frame */ }
    });

    es.addEventListener("error", () => {
      if (stream !== es) return;
      es.close();
      stream = null;
      scheduleReconnect();
    });

    watchdogTimer = setInterval(() => {
      if (!paired || document.hidden) return;
      if (Date.now() - lastBeat > STALE_MS) {
        reconnectNow();
      }
    }, 10000);
  }

  function reconnectNow() {
    if (!paired) return;
    backoffMs = BACKOFF_MIN;
    setConn("reconnecting", "Reconnecting to Agent Zoo…");
    connectStream();
    refresh();
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && paired) {
      if (!stream || stream.readyState !== EventSource.OPEN || Date.now() - lastBeat > 25000) {
        reconnectNow();
      } else {
        refresh();
      }
    }
  });

  window.addEventListener("online", () => { if (paired) reconnectNow(); });
  window.addEventListener("offline", () => {
    if (paired) {
      stopStream();
      setConn("disconnected", "Phone is offline. Will reconnect when back online.");
    }
  });
  window.addEventListener("pageshow", (e) => { if (e.persisted && paired) reconnectNow(); });

  // Refresh relative timestamps every minute on Home view.
  setInterval(() => {
    if (!document.hidden && !openId && lastState && connState === "connected") {
      renderHome(lastState);
    }
  }, 60000);

  // ---- PWA graceful degradation ----

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    installPrompt = e;
  });

  if (window.isSecureContext && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  // ---- Boot & pairing ----

  function deviceName() {
    const ua = navigator.userAgent || "";
    const ios = /iPhone|iPad/.exec(ua);
    if (ios) return ios[0];
    if (/Android/.test(ua)) return "Android phone";
    const os = /Windows|Macintosh|Linux/.exec(ua);
    return os ? os[0].replace("Macintosh", "Mac") + " computer" : "A device";
  }

  (async function boot() {
    applyTheme(readTheme());
    updateSendEnabled();
    setConn("connecting");

    const rawHash = location.hash.slice(1);
    let initialSession = null;
    const isSessionHash = rawHash.startsWith("s/");
    if (isSessionHash) {
      initialSession = decodeURIComponent(rawHash.slice(2));
    } else if (rawHash) {
      // Remove the one-time pairing code from the URL immediately.
      history.replaceState(null, "", "/");
    }

    try {
      if (!isSessionHash && rawHash.length > 5) {
        await api("pair", { code: rawHash, name: deviceName() });
      }
      paired = true;
      if (initialSession) openId = initialSession;
      await refreshNow();
      setConn("connected");
      connectStream();
    } catch (err) {
      if (err && err.status === 401) return;
      if (err && err.network) {
        setConn("disconnected", err.message);
        const card = make("div", "empty-card");
        card.append(make("h2", "", "Can't reach Agent Zoo"), make("p", "", err.message));
        const btn = make("button", "btn-main", "Try again");
        btn.type = "button";
        btn.addEventListener("click", () => location.reload());
        card.append(btn);
        $("main").replaceChildren(card);
      } else {
        setConn("unpaired");
        showUnpaired((err && err.message) || "That pairing link didn't work.");
      }
    }
  })();
})();
