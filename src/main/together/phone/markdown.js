// Simple, safe Markdown renderer for the Agent Zoo phone web app.
// Security rule: every piece of agent text is inserted as a DOM text node — never as HTML.
// Links are strictly filtered to http:, https:, and mailto: schemes.
//
// LaTeX extension point:
//   Another helper is adding KaTeX to the desktop chat. To plug KaTeX into the phone app later
//   without changing the parser, call:
//     window.ZooMarkdown.setMathRenderer((tex, display, doc) => { ... return element; });
//   Until KaTeX is wired in, math is shown readably as its LaTeX source.

(function (root) {
  "use strict";

  const SAFE_SCHEMES = new Set(["http:", "https:", "mailto:"]);
  const MAX_DEPTH = 4;

  function safeUrl(raw) {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
    try {
      const u = new URL(trimmed);
      return SAFE_SCHEMES.has(u.protocol) ? u.href : null;
    } catch {
      return null;
    }
  }

  /** Default math renderer: shows the LaTeX source readably until KaTeX is plugged in. */
  function defaultMathRenderer(source, display, doc) {
    if (display) {
      const box = doc.createElement("div");
      box.className = "md-math md-math-block";
      box.dataset.mathDisplay = "true";
      box.dataset.mathSource = source;
      const code = doc.createElement("code");
      code.className = "md-math-src";
      code.textContent = source;
      box.appendChild(code);
      return box;
    }
    const span = doc.createElement("span");
    span.className = "md-math md-math-inline";
    span.dataset.mathDisplay = "false";
    span.dataset.mathSource = source;
    const code = doc.createElement("code");
    code.className = "md-math-src";
    code.textContent = source;
    span.appendChild(code);
    return span;
  }

  let customMathRenderer = null;

  function setMathRenderer(fn) {
    customMathRenderer = typeof fn === "function" ? fn : null;
  }

  function renderMath(source, display, doc) {
    if (customMathRenderer) {
      try {
        const node = customMathRenderer(source, display, doc);
        if (node) return node;
      } catch {
        // Fall back to readable source on any math rendering error.
      }
    }
    return defaultMathRenderer(source, display, doc);
  }

  function copyText(text, btn) {
    const done = () => {
      if (!btn) return;
      const prev = btn.textContent;
      btn.textContent = "Copied";
      btn.disabled = true;
      setTimeout(() => {
        btn.textContent = prev;
        btn.disabled = false;
      }, 1500);
    };
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
    } else {
      fallbackCopy(text, done);
    }
  }

  function fallbackCopy(text, done) {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.className = "sr-copy";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      done();
    } catch {
      // Clipboard unavailable.
    }
  }

  function makeLink(doc, href, labelNodeOrText) {
    const safe = safeUrl(href);
    if (!safe) {
      return typeof labelNodeOrText === "string" ? doc.createTextNode(labelNodeOrText) : labelNodeOrText;
    }
    const a = doc.createElement("a");
    a.href = safe;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    if (typeof labelNodeOrText === "string") a.textContent = labelNodeOrText;
    else a.appendChild(labelNodeOrText);
    return a;
  }

  function findClosingBracket(s, openAt) {
    let depth = 0;
    for (let i = openAt; i < s.length; i++) {
      if (s[i] === "\\" && i + 1 < s.length) { i++; continue; }
      if (s[i] === "[") depth++;
      else if (s[i] === "]") {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  function findClosingParen(s, openAt) {
    let depth = 0;
    for (let i = openAt; i < s.length; i++) {
      if (s[i] === "\\" && i + 1 < s.length) { i++; continue; }
      if (s[i] === "(") depth++;
      else if (s[i] === ")") {
        depth--;
        if (depth === 0) return i;
      } else if (/\s/.test(s[i])) {
        return -1;
      }
    }
    return -1;
  }

  /** Renders inline Markdown (bold, italic, code, strike, links, autolinks, inline LaTeX) into a parent node. */
  function renderInline(text, parent, doc, depth) {
    const d = depth || 0;
    let i = 0;
    let buf = "";
    const flush = () => {
      if (buf) {
        parent.appendChild(doc.createTextNode(buf));
        buf = "";
      }
    };

    while (i < text.length) {
      const ch = text[i];

      // 1. Backslash escapes & inline \( ... \) LaTeX
      if (ch === "\\" && i + 1 < text.length) {
        const next = text[i + 1];
        if (next === "(") {
          const end = text.indexOf("\\)", i + 2);
          if (end > i + 2) {
            flush();
            parent.appendChild(renderMath(text.slice(i + 2, end).trim(), false, doc));
            i = end + 2;
            continue;
          }
        }
        if (/[\\`*_{}[\]()#+\-.!~|$<>]/.test(next)) {
          buf += next;
          i += 2;
          continue;
        }
      }

      // 2. Inline code spans (`code` or ``code``)
      if (ch === "`") {
        let ticks = 1;
        while (text[i + ticks] === "`") ticks++;
        const delim = "`".repeat(ticks);
        const end = text.indexOf(delim, i + ticks);
        if (end > i + ticks) {
          flush();
          const code = doc.createElement("code");
          code.className = "md-inline";
          let content = text.slice(i + ticks, end);
          if (ticks > 1 && content.startsWith(" ") && content.endsWith(" ") && content.trim()) {
            content = content.slice(1, -1);
          }
          code.textContent = content;
          parent.appendChild(code);
          i = end + ticks;
          continue;
        }
      }

      // 3. Inline LaTeX ($...$, avoiding currency like "$5 and $10")
      if (ch === "$" && text[i + 1] !== "$" && text[i + 1] && !/\s/.test(text[i + 1])) {
        const prev = i > 0 ? text[i - 1] : "";
        if (!/[A-Za-z0-9]/.test(prev)) {
          let end = -1;
          for (let j = i + 1; j < text.length; j++) {
            if (text[j] === "\\" && j + 1 < text.length) { j++; continue; }
            if (text[j] === "\n") break;
            if (text[j] === "$") {
              if (j > i + 1 && !/\s/.test(text[j - 1]) && !/[0-9]/.test(text[j + 1] || "")) {
                end = j;
              }
              break;
            }
          }
          if (end > i + 1) {
            const expr = text.slice(i + 1, end);
            // Skip plain numbers like "$100$" or "$5.50" edge cases
            if (!/^\d+(?:[.,]\d+)?$/.test(expr)) {
              flush();
              parent.appendChild(renderMath(expr, false, doc));
              i = end + 1;
              continue;
            }
          }
        }
      }

      // 4. Markdown links [label](url)
      if (ch === "[" && d < MAX_DEPTH) {
        const closeB = findClosingBracket(text, i);
        if (closeB > i + 1 && text[closeB + 1] === "(") {
          const closeP = findClosingParen(text, closeB + 1);
          if (closeP > closeB + 2) {
            const label = text.slice(i + 1, closeB);
            const rawUrl = text.slice(closeB + 2, closeP);
            const safe = safeUrl(rawUrl);
            flush();
            if (safe) {
              const frag = doc.createDocumentFragment();
              renderInline(label, frag, doc, d + 1);
              parent.appendChild(makeLink(doc, safe, frag));
            } else {
              // Unsafe scheme (e.g. javascript:, data:): keep visible text only, never clickable.
              renderInline(label, parent, doc, d + 1);
            }
            i = closeP + 1;
            continue;
          }
        }
      }

      // 5. Bare autolinks (https://... or http://...)
      if ((ch === "h" || ch === "H") && /^https?:\/\/[^\s<>]+/i.test(text.slice(i))) {
        const m = /^https?:\/\/[^\s<>]+/i.exec(text.slice(i));
        if (m) {
          let url = m[0];
          while (/[.,;:!?)]$/.test(url)) {
            if (url.endsWith(")") && (url.match(/\(/g) || []).length >= (url.match(/\)/g) || []).length) break;
            url = url.slice(0, -1);
          }
          const safe = safeUrl(url);
          if (safe) {
            flush();
            parent.appendChild(makeLink(doc, safe, url));
            i += url.length;
            continue;
          }
        }
      }

      // 6. Emphasis & strikethrough (bounded recursion depth)
      if (d < MAX_DEPTH) {
        // ***bold italic***
        if (text.startsWith("***", i)) {
          const end = text.indexOf("***", i + 3);
          if (end > i + 3 && !/\s/.test(text[i + 3])) {
            flush();
            const strong = doc.createElement("strong");
            const em = doc.createElement("em");
            renderInline(text.slice(i + 3, end), em, doc, d + 1);
            strong.appendChild(em);
            parent.appendChild(strong);
            i = end + 3;
            continue;
          }
        }
        // **bold** or __bold__
        if (text.startsWith("**", i) || (text.startsWith("__", i) && !/[A-Za-z0-9]/.test(text[i - 1] || ""))) {
          const mark = text.slice(i, i + 2);
          const end = text.indexOf(mark, i + 2);
          if (end > i + 2 && !/\s/.test(text[i + 2]) && !/\s/.test(text[end - 1]) && (mark === "**" || !/[A-Za-z0-9]/.test(text[end + 2] || ""))) {
            flush();
            const strong = doc.createElement("strong");
            renderInline(text.slice(i + 2, end), strong, doc, d + 1);
            parent.appendChild(strong);
            i = end + 2;
            continue;
          }
        }
        // ~~strikethrough~~
        if (text.startsWith("~~", i)) {
          const end = text.indexOf("~~", i + 2);
          if (end > i + 2 && !/\s/.test(text[i + 2])) {
            flush();
            const del = doc.createElement("del");
            renderInline(text.slice(i + 2, end), del, doc, d + 1);
            parent.appendChild(del);
            i = end + 2;
            continue;
          }
        }
        // *italic* or _italic_
        if ((ch === "*" && text[i + 1] !== "*") || (ch === "_" && text[i + 1] !== "_" && !/[A-Za-z0-9]/.test(text[i - 1] || ""))) {
          const end = text.indexOf(ch, i + 1);
          if (end > i + 1 && !/\s/.test(text[i + 1]) && !/\s/.test(text[end - 1]) && (ch === "*" || !/[A-Za-z0-9]/.test(text[end + 1] || ""))) {
            flush();
            const em = doc.createElement("em");
            renderInline(text.slice(i + 1, end), em, doc, d + 1);
            parent.appendChild(em);
            i = end + 1;
            continue;
          }
        }
      }

      buf += ch;
      i++;
    }
    flush();
  }

  function splitTableRow(line) {
    let s = line.trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|")) s = s.slice(0, -1);
    const cells = [];
    let cur = "";
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "\\" && s[i + 1] === "|") { cur += "|"; i++; continue; }
      if (s[i] === "|") { cells.push(cur.trim()); cur = ""; continue; }
      cur += s[i];
    }
    cells.push(cur.trim());
    return cells;
  }

  function parseTableAlign(line) {
    if (!line || !line.includes("|") && !line.includes("-")) return null;
    const cells = splitTableRow(line);
    if (!cells.length) return null;
    const aligns = [];
    for (const c of cells) {
      if (!/^:?-{3,}:?$/.test(c)) return null;
      if (c.startsWith(":") && c.endsWith(":")) aligns.push("center");
      else if (c.endsWith(":")) aligns.push("right");
      else if (c.startsWith(":")) aligns.push("left");
      else aligns.push("");
    }
    return aligns;
  }

  function isFenceStart(line) {
    return /^(\s*)(`{3,}|~{3,})([^\n]*)$/.exec(line);
  }

  function isBlockStart(lines, idx) {
    const line = lines[idx];
    if (!line || !line.trim()) return true;
    if (isFenceStart(line)) return true;
    if (/^\s*\$\$/.test(line) || /^\s*\\\[/.test(line)) return true;
    if (/^\s*#{1,6}\s+/.test(line)) return true;
    if (/^\s*(?:[-*_]\s*){3,}$/.test(line)) return true;
    if (/^\s*>\s?/.test(line)) return true;
    if (/^\s*(?:[-*+]|\d+\.)\s+/.test(line)) return true;
    if (line.includes("|") && idx + 1 < lines.length && parseTableAlign(lines[idx + 1])) return true;
    return false;
  }

  function renderBlocks(text, container, doc, depth) {
    const d = depth || 0;
    const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Skip blank lines
      if (!line.trim()) { i++; continue; }

      // 1. Fenced code block (``` or ~~~)
      const fence = isFenceStart(line);
      if (fence) {
        const marker = fence[2][0];
        const minLen = fence[2].length;
        const lang = fence[3].trim().split(/\s+/)[0] || "";
        const codeLines = [];
        i++;
        while (i < lines.length) {
          const close = new RegExp(`^\\s*${marker === "`" ? "`" : "~"}{${minLen},}\\s*$`);
          if (close.test(lines[i])) { i++; break; }
          codeLines.push(lines[i]);
          i++;
        }
        const codeText = codeLines.join("\n");
        const wrap = doc.createElement("div");
        wrap.className = "md-code";
        const bar = doc.createElement("div");
        bar.className = "md-code-bar";
        const label = doc.createElement("span");
        label.className = "md-code-lang";
        label.textContent = lang || "code";
        const copyBtn = doc.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "md-copy";
        copyBtn.textContent = "Copy";
        copyBtn.addEventListener("click", () => copyText(codeText, copyBtn));
        bar.appendChild(label);
        bar.appendChild(copyBtn);
        const pre = doc.createElement("pre");
        pre.className = "md-pre";
        const code = doc.createElement("code");
        code.textContent = codeText;
        pre.appendChild(code);
        wrap.appendChild(bar);
        wrap.appendChild(pre);
        container.appendChild(wrap);
        continue;
      }

      // 2. Display math block ($$...$$ or \[...\])
      const trimmed = line.trim();
      if (trimmed.startsWith("$$")) {
        if (trimmed.length > 4 && trimmed.endsWith("$$")) {
          container.appendChild(renderMath(trimmed.slice(2, -2).trim(), true, doc));
          i++;
          continue;
        }
        const mathLines = [];
        const rest = trimmed.slice(2).trim();
        if (rest) mathLines.push(rest);
        i++;
        while (i < lines.length) {
          const cur = lines[i].trim();
          if (cur.endsWith("$$")) {
            const before = cur.slice(0, -2).trim();
            if (before) mathLines.push(before);
            i++;
            break;
          }
          mathLines.push(lines[i]);
          i++;
        }
        container.appendChild(renderMath(mathLines.join("\n").trim(), true, doc));
        continue;
      }
      if (trimmed.startsWith("\\[")) {
        if (trimmed.endsWith("\\]") && trimmed.length > 4) {
          container.appendChild(renderMath(trimmed.slice(2, -2).trim(), true, doc));
          i++;
          continue;
        }
        const mathLines = [];
        const rest = trimmed.slice(2).trim();
        if (rest) mathLines.push(rest);
        i++;
        while (i < lines.length) {
          const cur = lines[i].trim();
          if (cur.endsWith("\\]")) {
            const before = cur.slice(0, -2).trim();
            if (before) mathLines.push(before);
            i++;
            break;
          }
          mathLines.push(lines[i]);
          i++;
        }
        container.appendChild(renderMath(mathLines.join("\n").trim(), true, doc));
        continue;
      }

      // 3. Heading
      const heading = /^\s*(#{1,6})\s+(.+?)\s*#*$/.exec(line);
      if (heading) {
        const level = heading[1].length;
        const h = doc.createElement("h" + Math.min(6, Math.max(1, level)));
        h.className = "md-h md-h" + level;
        renderInline(heading[2], h, doc, 0);
        container.appendChild(h);
        i++;
        continue;
      }

      // 4. Horizontal rule
      if (/^\s*(?:[-*_]\s*){3,}$/.test(line)) {
        container.appendChild(doc.createElement("hr"));
        i++;
        continue;
      }

      // 5. GFM Table
      if (line.includes("|") && i + 1 < lines.length) {
        const aligns = parseTableAlign(lines[i + 1]);
        if (aligns) {
          const headers = splitTableRow(line);
          i += 2;
          const rows = [];
          while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
            rows.push(splitTableRow(lines[i]));
            i++;
          }
          const wrap = doc.createElement("div");
          wrap.className = "md-table-wrap";
          const table = doc.createElement("table");
          table.className = "md-table";
          const thead = doc.createElement("thead");
          const htr = doc.createElement("tr");
          headers.forEach((cell, col) => {
            const th = doc.createElement("th");
            if (aligns[col]) th.className = "md-align-" + aligns[col];
            renderInline(cell, th, doc, 0);
            htr.appendChild(th);
          });
          thead.appendChild(htr);
          table.appendChild(thead);
          if (rows.length) {
            const tbody = doc.createElement("tbody");
            for (const row of rows) {
              const tr = doc.createElement("tr");
              const count = Math.max(headers.length, row.length);
              for (let col = 0; col < count; col++) {
                const td = doc.createElement("td");
                if (aligns[col]) td.className = "md-align-" + aligns[col];
                renderInline(row[col] || "", td, doc, 0);
                tr.appendChild(td);
              }
              tbody.appendChild(tr);
            }
            table.appendChild(tbody);
          }
          wrap.appendChild(table);
          container.appendChild(wrap);
          continue;
        }
      }

      // 6. Blockquote
      if (/^\s*>\s?/.test(line) && d < MAX_DEPTH) {
        const qLines = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          qLines.push(lines[i].replace(/^\s*>\s?/, ""));
          i++;
        }
        const bq = doc.createElement("blockquote");
        bq.className = "md-quote";
        renderBlocks(qLines.join("\n"), bq, doc, d + 1);
        container.appendChild(bq);
        continue;
      }

      // 7. Unordered or ordered list
      const listMatch = /^(\s*)(?:([-*+])|(\d+)\.)\s+(.*)$/.exec(line);
      if (listMatch) {
        const ordered = Boolean(listMatch[3]);
        const baseIndent = listMatch[1].length;
        const listEl = doc.createElement(ordered ? "ol" : "ul");
        listEl.className = "md-list";
        if (ordered && Number(listMatch[3]) !== 1) listEl.start = Number(listMatch[3]);

        while (i < lines.length) {
          const m = /^(\s*)(?:([-*+])|(\d+)\.)\s+(.*)$/.exec(lines[i]);
          if (!m) break;
          const indent = m[1].length;
          const isOrd = Boolean(m[3]);
          if (indent < baseIndent || (indent === baseIndent && isOrd !== ordered)) break;
          if (indent > baseIndent && listEl.lastElementChild && d < MAX_DEPTH) {
            const subLines = [];
            while (i < lines.length) {
              if (!lines[i].trim()) { i++; break; }
              const leading = lines[i].match(/^(\s*)/)[1].length;
              if (leading < indent) break;
              subLines.push(lines[i].slice(indent));
              i++;
            }
            renderBlocks(subLines.join("\n"), listEl.lastElementChild, doc, d + 1);
            continue;
          }
          const li = doc.createElement("li");
          let itemText = m[4];
          // GFM task list item: [ ] or [x]
          const task = /^\[([ xX])\]\s+(.*)$/.exec(itemText);
          if (!ordered && task) {
            li.className = "md-task";
            const box = doc.createElement("span");
            box.className = task[1].toLowerCase() === "x" ? "md-check done" : "md-check";
            box.setAttribute("aria-hidden", "true");
            box.textContent = task[1].toLowerCase() === "x" ? "✓" : "";
            li.appendChild(box);
            itemText = task[2];
          }
          const textSpan = doc.createElement("span");
          renderInline(itemText, textSpan, doc, 0);
          li.appendChild(textSpan);
          i++;
          // Continuation lines indented under the list item
          while (i < lines.length && lines[i].trim() && !isBlockStart(lines, i)) {
            textSpan.appendChild(doc.createElement("br"));
            renderInline(lines[i].trim(), textSpan, doc, 0);
            i++;
          }
          listEl.appendChild(li);
        }
        container.appendChild(listEl);
        continue;
      }

      // 8. Paragraph
      const pLines = [];
      while (i < lines.length && lines[i].trim() && (pLines.length === 0 || !isBlockStart(lines, i))) {
        pLines.push(lines[i]);
        i++;
      }
      const p = doc.createElement("p");
      p.className = "md-p";
      pLines.forEach((pl, idx) => {
        if (idx > 0) p.appendChild(doc.createElement("br"));
        renderInline(pl, p, doc, 0);
      });
      container.appendChild(p);
    }
  }

  /** Renders Markdown text into a new `.md` container element using only safe DOM APIs. */
  function renderMarkdown(text, doc) {
    const d = doc || document;
    const wrap = d.createElement("div");
    wrap.className = "md";
    renderBlocks(text, wrap, d, 0);
    return wrap;
  }

  root.ZooMarkdown = {
    renderMarkdown,
    safeUrl,
    setMathRenderer,
    defaultMathRenderer,
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
