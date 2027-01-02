# Linking Agent Zoo to Provider Workspaces, Artifacts & Cloud Surfaces

**Research date:** 2027-01-02  
**Scope:** Research only (no application code changed). Covers official, documented ways Agent Zoo can connect a user's own signed-in accounts across **Claude (Anthropic)**, **OpenAI (Codex / ChatGPT)**, **xAI (Grok)**, and **Google (Antigravity / Gemini / NotebookLM / AI Studio / Drive)** via CLI tools, documented APIs, documented MCP servers/connectors, or plain links. No private web endpoints, scraping, cookie reuse, or consumer OAuth token extraction are recommended.

> **Workspace note:** This research was done in an isolated copy of the repository from the last commit. Any uncommitted changes in the main working tree are not reflected here, so exact file line counts and integration points in §6 should be re-checked against the working tree before implementation.

---

## Executive Summary

Across all four providers, **consumer web-app workspaces** (`claude.ai` Projects & web chat history, ChatGPT Projects & Canvas, `grok.com` Projects/Tasks, Gemini app Gems & Canvas, consumer NotebookLM) have **no official public API** and **no official CLI access**. Provider Terms of Service also prohibit extracting consumer cookies/OAuth tokens or scraping web backends.

What **is** officially reachable today falls into four clean patterns that fit Agent Zoo's architecture with little code:

1. **Plain links + built-in Browser pane (`persist:browser-pane`):** Agent Zoo already ships an isolated Chromium `<webview>` pane (`BrowserPane.tsx`) with `plainUserAgent` and pop-up sign-in support (`browser-pane.ts`, `InAppPage.tsx`). Turning provider links—especially live **Claude Code artifacts** (`claude.ai/code/artifacts`), **Codex Cloud tasks** (`chatgpt.com/codex/tasks/<id>`), and web workspaces—into clickable cards that open side-by-side in `BrowserPane` works across every provider with zero new auth code and zero ToS risk.
2. **Local CLI protocols & artifact files:** Antigravity (`agy`) already writes structured artifacts locally (`~/.gemini/antigravity-cli/brain/<id>/`) with `ArtifactMetadata` that our adapter currently discards. Codex (`codex app-server`) already exposes `app/list`, `plugin/list`, and `skills/list` alongside `mcpServerStatus/list`.
3. **Connectors via MCP:** Remote MCP connectors configured on `claude.ai/customize/connectors` already flow into `claude` sessions and our `/mcp` panel; Codex exposes apps/plugins via `app-server`; Grok and Antigravity have native `mcp` and `plugin` CLI commands; Google offers an official managed remote MCP server for Drive (`drivemcp.googleapis.com`).
4. **Official CLI cloud/remote bridges:** `claude --cloud` / `--teleport` / `remote-control`, `codex cloud list|exec|status|diff|apply`, and `agy --remote-agent` / `agy remote-control`.

---

## 1. Claude (Anthropic)

### 1.1 `claude.ai` Artifacts (including Claude Code-published artifacts)
- **Official way?** **Yes (for Claude Code-published artifacts via CLI + plain URLs); No (general consumer `claude.ai` artifact CRUD API).**
  - **Claude Code Docs — Share session output as artifacts** ([`https://code.claude.com/docs/en/artifacts`](https://code.claude.com/docs/en/artifacts), feature shipped in Claude Code `v2.1.281`, 2026-09-23; docs checked 2027-01-02):
    > "An artifact is a live, interactive web page that Claude Code publishes from your session to a private URL on claude.ai. You open it in a browser, and it updates in place as the session continues. Share it from the page header when you want someone else to see it too."
    > "In a browser, your gallery at `claude.ai/code/artifacts` lists the artifacts you've created."
  - **Enterprise Compliance API (not for consumer apps):** `GET /v1/compliance/apps/artifacts/{artifact_version_id}` and `GET /v1/compliance/apps/code/artifacts` exist strictly for Enterprise compliance/eDiscovery admins, not individual users.
- **What it can do:**
  - **Create / update:** Claude Code itself publishes and updates artifacts during a session via its built-in `Artifact` tool / `claude-artifacts` workflow (and `/artifacts` manages them inside Claude Code).
  - **List / open:** Open the private artifact URL or the gallery (`https://claude.ai/code/artifacts`) in `BrowserPane` or the system browser. No consumer REST API exists to list/read arbitrary `claude.ai` web chat artifacts.
- **What it needs:** Claude Pro, Max, Ultra, Team, or Enterprise subscription signed in via `claude auth login` (Claude Code `>= 2.1.281`; Agent Zoo targets `2.1.331` per `docs/PROTOCOLS.md`). Explicitly **does not work** with API keys, Bedrock, Vertex, or Foundry.
- **Correction (checked 2027-01-02 on Claude Code 2.1.358): not available in Agent Zoo's Chat.** Anthropic's artifacts page says the tool is off by default with the `-p` flag, which is how Chat runs Claude. In three real `-p` runs (plain, `--settings '{"enableArtifact":true}'`, `--allowedTools Artifact`) the tool list had no `Artifact` tool, and the settings reference says `enableArtifact` can only turn it off. The Terminal view runs the normal CLI, where the page says artifacts are available; not tried there yet. So artifact cards in Chat (sections 5 and 6) only help with links that already exist.
- **Terms of Service:** Letting the user's own `claude` CLI publish an artifact and opening the resulting `claude.ai` URL in a browser pane where the user signs in directly is allowed. Extracting or reusing OAuth tokens to hit `claude.ai` endpoints directly is prohibited (see §1.7).
- **Stability:** **Medium-High.** New feature (Sept 2026) under active iteration, but first-class in Claude Code docs and backed by stable `claude.ai/code/artifacts` URLs.

### 1.2 `claude.ai` Projects and Their Files
- **Official way?** **No API or CLI access for consumer/Pro/Max/Ultra users.** Only a plain link (`https://claude.ai/projects`).
  - The developer Messages API (`https://api.anthropic.com/v1/messages`) is stateless and separate from `claude.ai` Projects. Enterprise accounts have a read-only **Compliance API** (`/v1/compliance/...`) for security/audit export only, not for user-facing third-party apps.
- **What it can do:** **Open only** (plain link to `https://claude.ai/projects` in `BrowserPane` or system browser). Cannot list, read, or upload project files officially.
- **What it needs:** User sign-in to `claude.ai` in the browser.
- **Terms of Service:** Plain links / embedded user browser session are fine; programmatic scraping or reusing `claude.ai` session cookies violates Anthropic's Consumer Terms.
- **Stability:** **High** (plain URL).

### 1.3 `claude.ai` Chat History (vs. Claude Code History)
- **Official way?** **No** for `claude.ai` web chats. **Yes (local files only)** for Claude Code CLI sessions (`~/.claude/projects/<folder>/<id>.jsonl`, which Agent Zoo already reads in `src/main/history-index.ts`).
  - Anthropic's Messages API docs explicitly state the API is stateless and does not store `claude.ai` chat history (checked 2027-01-02). Enterprise Compliance API is admin-audit only.
- **What it can do:** For `claude.ai` web chats: **Open only** (`https://claude.ai/recents`). For Claude Code local sessions: full list/read/resume (already built).
- **What it needs:** Nothing beyond a browser link for web history.
- **Terms of Service:** Same as §1.2.
- **Stability:** **High** for plain URL; **Medium** for local `.jsonl` format (internal format, already maintained in `history-index.ts`).

### 1.4 `claude.ai` Connectors Inside Claude Code
- **Official way?** **Yes — built into Claude Code's MCP layer.**
  - **Claude Code Docs — Connect Claude Code to tools via MCP** ([`https://code.claude.com/docs/en/mcp`](https://code.claude.com/docs/en/mcp), checked 2027-01-02):
    > "Claude Code can connect to hundreds of external tools and data sources through the Model Context Protocol (MCP), an open source standard for AI-tool integrations. MCP servers give Claude Code access to your tools, databases, and APIs."
  - Connectors configured at [`https://claude.ai/customize/connectors`](https://claude.ai/customize/connectors) automatically sync into Claude Code when signed in with a `claude.ai` account (controlled by `ENABLE_CLAUDEAI_MCP_SERVERS` / `disableClaudeAiConnectors`).
- **What it can do:**
  - **List / inspect / toggle / reconnect:** Already exposed through Claude Code's `control_request` `mcp_status`, `mcp_toggle`, `mcp_reconnect` (and Agent Zoo's `/mcp` panel in `src/renderer/src/components/Panels.tsx` already renders them!).
  - **Add / re-authorize:** Open `https://claude.ai/customize/connectors` in browser, or drop to Terminal `/mcp` for OAuth sign-in, or run `claude mcp add`.
- **What it needs:** `claude.ai` account sign-in in Claude Code (enabled by default unless disabled by user/org admin).
- **Terms of Service:** Fully supported — runs inside the user's own `claude` process using Claude Code's native connector/MCP machinery.
- **Stability:** **High.** Core documented feature.

### 1.5 Claude Code on the Web / Cloud Sessions / Remote Control
- **Official way?** **Yes — documented CLI flags and web URLs.**
  - **Use Claude Code in the cloud** ([`https://code.claude.com/docs/en/claude-code-on-the-web`](https://code.claude.com/docs/en/claude-code-on-the-web), checked 2027-01-02):
    > "A cloud session is a Claude Code session that runs on cloud infrastructure. By default it runs on infrastructure Anthropic manages, or on your organization's self-hosted environment when routed there. The session keeps running after you close your laptop, and you can check on it or steer it from any device."
  - **Continue local sessions from any device with Remote Control** ([`https://code.claude.com/docs/en/remote-control`](https://code.claude.com/docs/en/remote-control), checked 2027-01-02):
    > "Remote Control connects claude.ai/code or the Claude app for iOS and Android to a Claude Code session running on your machine. Start a task at your desk, then pick it up from your phone on the couch or a browser on another computer."
- **What it can do:**
  - **Create / open cloud session:** `claude --cloud "<prompt>"` (or `--cloud <url|id>`, already wired in `SessionManager.terminalCommand` in Terminal view) and `https://claude.ai/code`.
  - **Pull cloud session locally:** `claude --teleport` (interactive picker) or `claude --teleport <session-id>` checks out the branch and loads the conversation locally.
  - **Expose local session to web/mobile:** `claude remote-control` (alias `claude rc`) or `/remote-control` inside a session.
  - **List cloud sessions programmatically (JSON):** **No documented JSON list subcommand verified** (only interactive `claude --teleport` picker or browsing `https://claude.ai/code`; marked unverified below since `claude --help` could not run in sandbox).
- **What it needs:** Pro, Max, Ultra, Team, or Enterprise plan (API keys are not supported); GitHub connector at `https://claude.ai/connect-github` for cloud repo access; org admin enablement on Team/Enterprise.
- **Terms of Service:** Running the official `claude` CLI in a PTY/Terminal view or opening `https://claude.ai/code` in a browser is allowed.
- **Stability:** **High** (actively promoted core workflow; `--remote` was already aliased to `--cloud`).

### 1.6 Claude Skills and Plugins
- **Official way?** **Yes — documented CLI subcommands and marketplace format.**
  - **Plugins** ([`https://code.claude.com/docs/en/plugins`](https://code.claude.com/docs/en/plugins), checked 2027-01-02) and **Skills** ([`https://code.claude.com/docs/en/skills`](https://code.claude.com/docs/en/skills), checked 2027-01-02).
  - CLI commands: `claude plugin list|install|uninstall|update|enable|disable|validate`, `claude plugin marketplace add|list|update|remove`. Skills live in `~/.claude/skills/`, `.claude/skills/`, or inside plugins (`SKILL.md`). Official catalog: `https://claude.com/marketplace` and `https://github.com/anthropics/claude-plugins-official`.
- **What it can do:** List, install, enable/disable, update, validate via CLI; invoke skills as `/skill-name` (already merged into Agent Zoo's `/` menu from `initialize` `commands`).
- **What it needs:** Local Claude Code installation; no extra auth beyond normal login.
- **Terms of Service:** Fully allowed (standard CLI + local filesystem).
- **Stability:** **High.**

### 1.7 Anthropic Terms of Service Boundary
- **Legal and compliance** ([`https://code.claude.com/docs/en/legal-and-compliance`](https://code.claude.com/docs/en/legal-and-compliance), checked 2027-01-02):
  > "Developers building products or services that interact with Claude's capabilities, including those using the Agent SDK, should use API key authentication through Claude Console or a supported cloud provider. Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users."
- **Implication for Agent Zoo:** Never implement a custom `claude.ai` OAuth flow, never read `~/.claude` credentials, and never call Anthropic web APIs with consumer tokens. Spawning the user's own installed `claude` CLI locally and opening `claude.ai` pages in a user-controlled browser pane stays on the right side of the credential boundary (note: Anthropic's stance on third-party wrappers driving consumer subscriptions via the CLI remains strict in spirit, so Agent Zoo should never present itself as offering "Sign in with Claude.ai" or proxy consumer credentials).

---

## 2. OpenAI (Codex & ChatGPT)

### 2.1 Codex Cloud Tasks
- **Official way?** **Yes — documented CLI (`codex cloud` / `codex apply`) and web URLs.**
  - Official hub: [`https://developers.openai.com/codex`](https://developers.openai.com/codex), web UI [`https://chatgpt.com/codex`](https://chatgpt.com/codex), task deep-link `https://chatgpt.com/codex/tasks/<task_id>` (checked 2027-01-02).
  - CLI subcommands: `codex cloud list --json`, `codex cloud exec --env <ENV_ID> [--attempts 1..4] [--branch <branch>] "<prompt>"`, `codex cloud status [<task_id>]`, `codex cloud diff <task_id>`, `codex cloud apply <task_id>` (and `codex apply <task_id>`).
  - **Already in Agent Zoo:** `history-index.ts` already runs `codex cloud list --json --limit 20`, and `CloudTask` in `SessionSidebar.tsx` runs `codex cloud diff` and `codex cloud apply`.
- **What it can do:** **List, inspect status, view diff, apply locally, create (`exec`), and open on the web** (`https://chatgpt.com/codex/tasks/<id>`).
- **What it needs:** ChatGPT account with Codex Cloud enabled (Plus, Pro, Business/Team, Enterprise, Edu) and at least one configured Codex Cloud environment (`chatgpt.com/codex`).
- **Terms of Service:** Permitted via the official open-source Codex CLI (Apache-2.0, `github.com/openai/codex`).
- **Stability:** **Medium.** `codex cloud` is still marked experimental in Codex CLI; flags and JSON shapes can change between releases.

### 2.2 ChatGPT Projects
- **Official way?** **No API, no MCP, no CLI access.** Only a plain link (`https://chatgpt.com/`).
  - OpenAI's Platform Administration API has an `/v1/organization/projects` endpoint, but that manages **API billing/key projects**, not consumer **ChatGPT Projects** (folders of chats & uploaded files). OpenAI developer forum staff have confirmed ChatGPT Projects have no public REST API (checked 2027-01-02).
- **What it can do:** **Open only** (plain link to `https://chatgpt.com/` in `BrowserPane` or system browser).
- **What it needs:** User sign-in to ChatGPT in the browser.
- **Terms of Service:** Plain link is fine; scraping/cookie reuse violates OpenAI Terms of Use.
- **Stability:** **High** (plain URL).

### 2.3 ChatGPT Canvas
- **Official way?** **No API, no MCP, no CLI access.**
  - Canvas is a ChatGPT web/desktop UI surface only; the OpenAI Responses and Chat Completions APIs return standard text/markdown/structured outputs with no Canvas object or endpoint (checked 2027-01-02).
- **What it can do:** **Open only** via `https://chatgpt.com/` (no programmatic list/read/create).
- **What it needs:** Browser sign-in.
- **Terms of Service:** Plain link only.
- **Stability:** **Low/N/A** (no integration surface; legacy Canvas modes have also evolved/shifted inside ChatGPT's UI).

### 2.4 ChatGPT / Codex Connectors & Apps
- **Official way?** **Yes (for Codex's view of connected apps & MCP servers, via `codex app-server` and OpenAI's Apps SDK / Plugins).**
  - **OpenAI Apps SDK & MCP docs:** [`https://developers.openai.com/apps-sdk/build/mcp-server`](https://developers.openai.com/apps-sdk/build/mcp-server) and [`https://developers.openai.com/plugins/concepts/mcp-server`](https://developers.openai.com/plugins/concepts/mcp-server) (checked 2027-01-02).
  - **Codex `app-server` protocol** ([`https://developers.openai.com/docs/codex/app-server`](https://developers.openai.com/docs/codex/app-server), source in `openai/codex/codex-rs/app-server`): exposes `mcpServerStatus/list` (already used by Agent Zoo!), `config/mcpServer/reload` (already used), and **`app/list`** (enumerates integrated ChatGPT app connectors available to the Codex runtime).
- **What it can do:**
  - **List / reload:** List MCP servers (`mcpServerStatus/list`), list integrated apps/connectors (`app/list`), reload MCP config (`config/mcpServer/reload`).
  - **Create / configure:** Add MCP servers via `codex mcp add` or `~/.codex/config.toml`; manage ChatGPT apps/connectors in ChatGPT web settings (`https://chatgpt.com/#settings`).
- **What it needs:** Codex CLI signed in with ChatGPT account (`codex login`) or local MCP config.
- **Terms of Service:** Explicitly supported — `codex app-server` is OpenAI's official client protocol for IDE/desktop integrations, and OpenAI's **Sign in with ChatGPT Terms** (effective ~2026-11-04, `openai.com`) explicitly permit third-party local apps using official flows without scraping or touching raw passwords/cookies:
  > "SIWC lets users connect their ChatGPT accounts and, where enabled and otherwise eligible, use that connection to power features or perform actions in your app."
- **Stability:** **Medium-High.** `codex app-server` is actively maintained and open-source, though newer RPC methods (`app/list`, `plugin/list`) evolve with Codex releases.

### 2.5 Codex Plugins and Skills
- **Official way?** **Yes — documented plugin/skill format and `codex app-server` RPCs.**
  - **Plugin & Skill docs:** [`https://developers.openai.com/plugins/concepts/plugins`](https://developers.openai.com/plugins/concepts/plugins), [`https://developers.openai.com/plugins/build/skills`](https://developers.openai.com/plugins/build/skills), [`https://developers.openai.com/plugins/build/plugins`](https://developers.openai.com/plugins/build/plugins) (checked 2027-01-02). Repos: `openai/skills`, `openai/openai-plugins`.
  - Skills use `SKILL.md` in `.agents/skills` or `~/.agents/skills`; plugins use `.codex-plugin/plugin.json` bundling skills, `.mcp.json`, `.app.json`, and hooks.
  - `codex app-server` provides **`skills/list`** and **`plugin/list`**.
- **What it can do:** **List / read** installed skills and plugins directly via `codex app-server`; plugins and skills already activate automatically inside Codex sessions driven by Agent Zoo.
- **What it needs:** Installed `codex` CLI (`0.171.0` in `docs/PROTOCOLS.md`).
- **Terms of Service:** Fully permitted (Apache-2.0 CLI + documented protocol).
- **Stability:** **High** (shared `SKILL.md` standard across Claude, Codex, Antigravity, and Grok).

---

## 3. xAI (Grok)

### 3.1 Grok Projects / Workspaces (`grok.com`)
- **Official way?** **No consumer REST API or CLI access to `grok.com` Projects/Workspaces.** Only a plain link (`https://grok.com/`).
  - On `grok.com`, consumer/team **Projects** (grouped chats, custom instructions, uploaded files, and cloud repo workspaces on Team/Enterprise) have no public consumer REST API for listing/reading from a third-party app.
  - **Separate developer API (API key required):** xAI's **Collections API** (`https://management-api.x.ai/v1/collections` + `https://api.grok.com/v1/documents/search`, docs at `docs.x.ai`) provides programmatic document knowledge bases, but requires a separate **xAI API key + Management API key** (separate pay-as-you-go billing, not the user's SuperGrok/grok.com login) and is distinct from `grok.com` Projects.
- **What it can do:** For `grok.com` Projects: **Open only** (plain link). For local CLI sessions: `grok sessions list|search|delete`, `grok export` (Markdown export), `grok worktree`, and `grok memory` operate on local Grok CLI state.
- **What it needs:** Browser sign-in for `grok.com`; separate xAI Console API + Management keys for Collections API.
- **Terms of Service:** Plain link is allowed. Under xAI (SpaceXSI) Consumer Terms & Acceptable Use Policy (`x.ai`), automated/bot access to `grok.com` or sharing consumer session cookies in third-party apps is prohibited.
- **Stability:** **High** for plain URL; **Medium** for Collections API (API-key only).

### 3.2 Grok Tasks
- **Official way?** **No consumer API for `grok.com` scheduled/web Tasks.**
  - In the Grok CLI (`grok-build`), local background tasks (`/tasks`, `/loop`, monitors) exist inside CLI sessions, and `grok agent headless` / `grok agent serve` exist for local/relay runs, but there is no documented consumer REST API to list or trigger `grok.com` web Tasks from an external desktop app (checked 2027-01-02).
- **What it can do:** **Open only** (`https://grok.com/tasks` or `https://grok.com/` in browser); inside an active session, local tasks run via the CLI itself.
- **What it needs:** Browser sign-in on `grok.com`.
- **Terms of Service:** Same as §3.1 — no scraping or cookie reuse.
- **Stability:** **Low/N/A** (no public API surface).

### 3.3 Grok Connectors (and Grok CLI MCP / Plugins)
- **Official way?** **Yes (for CLI MCP servers & plugins, and for Remote MCP in the xAI API); Web link only for `grok.com` catalog connectors.**
  - **Web Connectors UI:** [`https://grok.com/connectors`](https://grok.com/connectors) (Google Drive, Gmail, Calendar, OneDrive, SharePoint, GitHub, Linear, Notion, Vercel, Slack, Salesforce — built-in OAuth connectors managed on `grok.com` / `console.x.ai`, checked 2027-01-02).
  - **Grok CLI MCP & Plugins:** `grok mcp` (e.g., `grok mcp add --transport http <name> <url>`, local `mcp.json`, OAuth 2.1, and interactive `ui://` MCP Apps), `grok plugin`, and `grok inspect` (lists discovered configs/hooks/MCPs).
  - **xAI API Remote MCP:** `https://api.x.ai/v1/responses` accepts Remote MCP `server_url` tools (requires `XAI_API_KEY`, separate from consumer login).
- **What it can do:**
  - **List / manage CLI MCP & plugins:** Via `grok mcp`, `grok plugin`, `grok inspect` (exact `--json` flags unverified locally — see §7).
  - **Web connectors:** **Open only** via `https://grok.com/connectors`. (Unverified whether `grok.com` web connectors automatically sync into `grok agent stdio` the way `claude.ai` connectors sync into Claude Code.)
- **What it needs:** Signed-in `grok` CLI (`grok login`) for CLI MCP/plugins; browser sign-in for `grok.com/connectors`.
- **Terms of Service:** Driving the official `grok agent stdio` (ACP) server and `grok` CLI subcommands is supported; do not touch `~/.grok/auth.json` tokens (Agent Zoo already reads only non-secret display fields in `src/main/accounts.ts`). Also note xAI's Consumer Terms grant a broad content license, unlike xAI Enterprise/API Terms.
- **Stability:** **Medium.** Grok CLI (`1.0.92`) and its ACP `_x.ai/*` extensions are younger and faster-moving than Claude/Codex.

---

## 4. Google (Antigravity, Gemini App, NotebookLM, AI Studio, Drive)

### 4.1 Antigravity Artifacts and Cloud Sessions (`agy`)
- **Official way?** **Yes — documented local artifact format, ACP server (`agy acp`), and CLI flags for Remote Agents, Remote Control, Hub, MCP, and Plugins.**
  - **Official docs** (checked 2027-01-02):
    - Artifacts: [`https://antigravity.google/docs/artifacts`](https://antigravity.google/docs/artifacts)
    - Remote Agents (cloud sessions): [`https://antigravity.google/docs/remote-agents`](https://antigravity.google/docs/remote-agents)
    - Remote Control: [`https://antigravity.google/docs/remote-control`](https://antigravity.google/docs/remote-control)
    - ACP Integration: [`https://antigravity.google/docs/ide/extensions/acp`](https://antigravity.google/docs/ide/extensions/acp)
    - CLI Reference: [`https://antigravity.google/docs/cli/reference.md`](https://antigravity.google/docs/cli/reference.md)
  - **Verified locally (`agy 1.6.7 --help`):**
    - `--remote-agent`: *"Run this session's conversations using remote agents; `--project` then names a remote project by ID or name, otherwise they open in this machine's default remote project"*
    - `--remote-control` & `agy remote-control [start|status|stop|pair|unpair]`: *"Connect this machine to web/mobile Remote Control"*
    - `--hub` / `--hub-port`: *"Serve the Web UI on a local port instead of the terminal UI"* (default port 4400)
    - `agy mcp [add|remove|list|enable|disable]` and `agy plugin [list --json|import|install|uninstall|enable|disable|validate]` (`import` even imports plugins from `claude` or `gemini`!)
    - Local artifacts: written by the agent to `~/.gemini/antigravity-cli/brain/<conversation-id>/` using `write_file`/`edit_file` with `ArtifactMetadata: { Summary, UserFacing, RequestFeedback }`. Web/mobile cloud surface: `https://antigravity.google.com`.
- **What it can do:**
  - **Artifacts:** Read/render local Markdown/HTML/image artifacts from `~/.gemini/antigravity-cli/brain/<sessionId>/` and detect creation/updates live from `agy acp` `tool_call` inputs (`ArtifactMetadata`).
  - **Cloud sessions & Remote Control:** Launch cloud sessions in Terminal view (`agy --remote-agent`), start/check/stop `agy remote-control`, or open `https://antigravity.google.com` in `BrowserPane`.
  - **Plugins & MCP:** List/toggle via `agy plugin list --json` and `agy mcp list`.
- **What it needs:** Installed `agy` CLI signed in via `agy login` (personal Google account, Google Workspace, or Gemini Enterprise).
- **Terms of Service:** **Explicitly permitted.** Revised Antigravity Terms of Service (Section 6) explicitly permit running the unmodified `agy` CLI via supported interfaces like ACP (`agy acp`), provided the caller does not inject spoofed system prompts or act as a bare model proxy to bypass quotas/billing.
- **Stability:** **High** for `agy acp`, `agy plugin`, `agy mcp`, and `agy remote-control`; **Medium** for the exact `brain/<id>` local artifact folder layout (convention-based, could evolve).

### 4.2 Gemini App Gems and Canvas (`gemini.google.com`)
- **Official way?** **No API, no MCP, no CLI access.** Plain link only (`https://gemini.google.com/`).
  - Both Gems (custom Gemini app personas) and Gemini Canvas (interactive web workspace) are strictly consumer/Workspace web-app features with no public REST API in the Gemini API (`https://ai.google.dev/`, checked 2027-01-02). Developers replicating Gems via API must pass `systemInstruction` to `generateContent` using an API key.
- **What it can do:** **Open only** (plain URL in `BrowserPane` or system browser).
- **What it needs:** Google account sign-in in the browser.
- **Terms of Service:** Plain link only; never use internal browser sandbox tokens or scrape `gemini.google.com`.
- **Stability:** **High** (plain URL).

### 4.3 NotebookLM (Consumer vs. Enterprise)
- **Official way?**
  - **Consumer NotebookLM (`https://notebooklm.google.com/`):** **No official API, no MCP, no CLI.** Plain link only.
  - **Gemini Notebook for Business / Enterprise (formerly NotebookLM Enterprise):** **Yes — official Google Cloud REST API** (`notebook.googleapis.com`).
    - Docs: [`https://cloud.google.com/gemini-notebook/docs/create-manage-notebooks-api`](https://cloud.google.com/gemini-notebook/docs/create-manage-notebooks-api) and [`https://cloud.google.com/gemini-notebook/docs/add-manage-sources-api`](https://cloud.google.com/gemini-notebook/docs/add-manage-sources-api) (checked 2027-01-02).
- **What it can do:**
  - Consumer: **Open only** (`https://notebooklm.google.com/`).
  - Enterprise API: Create, list, read, delete notebooks; add/manage data sources.
- **What it needs:** Consumer: browser sign-in. Enterprise API: Google Cloud project + Gemini Enterprise / NotebookLM Enterprise license + IAM/OAuth credentials (not usable with a personal consumer Google account).
- **Terms of Service:** Plain link allowed for consumer; Enterprise API governed by Google Cloud Terms.
- **Stability:** **High** for Enterprise API (Google Cloud managed service); **N/A** for consumer.

### 4.4 Google AI Studio (`aistudio.google.com`)
- **Official way?** **No AI Studio workspace/prompts REST API**, **but** AI Studio saves its prompts as JSON files inside a **`Google AI Studio`** folder in the user's own **Google Drive**!
  - Docs: [`https://ai.google.dev/`](https://ai.google.dev/) (checked 2027-01-02). AI Studio's web UI (`https://aistudio.google.com/`) autosaves prompts/chats to Google Drive (`drive.google.com`) as structured JSON files (often without a `.json` extension).
- **What it can do:**
  - **Open:** Plain link to `https://aistudio.google.com/`.
  - **List / read saved AI Studio prompts:** Indirectly reachable through the official **Google Drive API v3** or **Google Drive MCP server** (§4.5) by reading the user's `Google AI Studio` Drive folder (format itself is not a formally versioned API contract).
- **What it needs:** Browser sign-in for `aistudio.google.com`, or Drive OAuth/MCP (§4.5) to read the Drive folder.
- **Terms of Service:** Plain link or authorized Drive API/MCP access is allowed.
- **Stability:** **High** for plain link; **Low-Medium** for parsing AI Studio's Drive JSON schema (internal file format).

### 4.5 Google Drive
- **Official way?** **Yes — two official, well-documented paths:**
  1. **Official Google Drive Managed Remote MCP Server:** `https://drivemcp.googleapis.com/mcp/v1` (docs on `developers.google.com`, checked 2027-01-02):
     > "This is an MCP server provided by Drive API. The server provides tools for developers to build LLM applications on top of Drive."
  2. **Official Google Drive REST API v3:** [`https://developers.google.com/workspace/drive/api/reference/rest/v3`](https://developers.google.com/workspace/drive/api/reference/rest/v3) (checked 2027-01-02).
  - Also available indirectly inside Claude (`claude.ai/customize/connectors`) and Grok (`grok.com/connectors`) as first-party OAuth connectors!
- **What it can do:** **List, search, read, create, update, copy, share, comment** on Drive files & Shared Drives, inheriting the user's own Drive permissions.
- **What it needs:** **OAuth 2.0 Client ID** in a Google Cloud project.
  - **Critical friction:** `drive` and `drive.readonly` are **restricted scopes**. If Agent Zoo ships a single shared OAuth Client ID for all users, Google requires full **OAuth App Verification** (demo video, privacy policy, and potentially an annual CASA security assessment). For personal/BYO setup, a user can create their own Desktop OAuth Client ID in Testing/Personal mode (free, no Google review, though Testing-mode refresh tokens can expire every 7 days).
- **Terms of Service:** Fully allowed when adhering to the Google API Services User Data Policy (Limited Use requirements).
- **Stability:** **Very High** (Drive API v3 is a decade-stable platform; `drivemcp.googleapis.com` is Google-managed).

---

## 5. Summary Matrix & Ignored CLI Events

### 5.1 Official Access Matrix

| Provider | Surface | Official Path? | Capabilities | Auth / Plan Needed | ToS OK for 3P App? | Stability |
|---|---|---|---|---|---|---|
| **Claude** | `claude.ai` Artifacts | **Yes** (CC-published) / Link | Create/update (CC), Open URL | Pro/Max/Ultra/Team/Ent (`claude.ai` login, CC ≥2.1.281) | Yes (via CLI + browser) | Med-High |
| **Claude** | `claude.ai` Projects | **No API** (Link only) | Open (`claude.ai/projects`) | Browser sign-in | Plain link only | High (URL) |
| **Claude** | `claude.ai` Chat History | **No API** (Link only) | Open (`claude.ai/recents`); local CC `.jsonl` already read | Browser sign-in | Plain link only | High (URL) |
| **Claude** | `claude.ai` Connectors | **Yes** (MCP in CC) | List, toggle, reconnect, call tools; manage via web URL | `claude.ai` login in CC | Yes (via CLI) | High |
| **Claude** | Web / Cloud / Remote Control | **Yes** (CLI + Link) | Start (`--cloud`), pull (`--teleport`), expose (`remote-control`), open | Paid plan (no API key) | Yes (via CLI + browser) | High |
| **Claude** | Skills & Plugins | **Yes** (CLI + files) | List, install, enable/disable, invoke | Local `claude` CLI | Yes | High |
| **OpenAI** | Codex Cloud Tasks | **Yes** (CLI + Link) | List, exec, status, diff, apply, open URL | ChatGPT plan w/ Codex Cloud | Yes (Apache CLI / SIWC) | Medium |
| **OpenAI** | ChatGPT Projects | **No API** (Link only) | Open (`chatgpt.com`) | Browser sign-in | Plain link only | High (URL) |
| **OpenAI** | ChatGPT Canvas | **No API** (Link only) | Open (`chatgpt.com`) | Browser sign-in | Plain link only | Low/N/A |
| **OpenAI** | Connectors / Apps | **Yes** (`app-server` + MCP) | List (`app/list`, `mcpServerStatus/list`), reload | Codex login / MCP config | Yes (official protocol) | Med-High |
| **OpenAI** | Codex Plugins & Skills | **Yes** (`app-server` + files) | List (`plugin/list`, `skills/list`), invoke | Local `codex` CLI | Yes | High |
| **xAI** | Grok Projects / Workspaces | **No consumer API** (Link) | Open (`grok.com`); Collections API needs separate API key | Browser sign-in | Plain link only | High (URL) |
| **xAI** | Grok Tasks | **No consumer API** (Link) | Open (`grok.com`) | Browser sign-in | Plain link only | Low/N/A |
| **xAI** | Grok Connectors / MCP | **Yes** (CLI MCP/Plugin) / Link | CLI `grok mcp` / `plugin` / `inspect`; web `grok.com/connectors` | `grok login` / browser | Yes (official CLI) | Medium |
| **Google** | Antigravity Artifacts | **Yes** (local files + ACP) | Detect live via `ArtifactMetadata`, read/render local files | `agy login` | Yes (ToS §6) | Med-High |
| **Google** | Antigravity Cloud / RC | **Yes** (`agy` CLI + Link) | `--remote-agent`, `remote-control`, `--hub`, `antigravity.google.com` | `agy login` | Yes (ToS §6) | High |
| **Google** | Gemini Gems & Canvas | **No API** (Link only) | Open (`gemini.google.com`) | Browser sign-in | Plain link only | High (URL) |
| **Google** | NotebookLM | **No** (consumer) / **Yes** (Ent) | Consumer: Open only; Enterprise: CRUD REST API | Ent: GCP + Ent license | Yes (within tier) | High (Ent) |
| **Google** | AI Studio | **No API** (Link + Drive) | Open (`aistudio.google.com`); prompts live in Drive | Browser / Drive OAuth | Yes | High (URL) |
| **Google** | Google Drive | **Yes** (Drive MCP + API v3) | Full search, read, create, update, share | GCP OAuth 2.0 client | Yes (Google verification rules) | Very High |

### 5.2 Events, Methods & Flags Our Adapters Currently Ignore

Auditing `src/main/adapters/*` and `src/shared/commands.ts` reveals low-hanging signals we already receive or can query without adding any new auth:

- **Claude (`claude-mapper.ts`, `claude.ts`):**
  - `system: init` includes `mcp_servers`, `skills`, `plugins`, and `tools` — we currently only read `session_id`, `model`, `cwd`, `apiKeySource`, `permissionMode`, and `terminal_slash_commands`.
  - Built-in `Artifact` tool calls (or `claude-artifacts` MCP tool calls) fall through to `toolKind: "other"` / `"mcp"` and render as raw text in `ToolCard.tsx` instead of a rich link card opening in `BrowserPane`.
  - `claude --teleport` and `claude remote-control` are not exposed anywhere in the UI (only `claude --cloud <link>` is wired).
- **Codex (`codex.ts`, `codex-mapper.ts`, `history-index.ts`):**
  - `codex app-server` exposes `app/list`, `plugin/list`, and `skills/list` — none are queried yet.
  - `turn/diff/updated` notifications (noted in `docs/PROTOCOLS.md`) are dropped in `codex-mapper.ts`.
  - `codex cloud` already powers `list`, `diff`, and `apply`, but ignores `exec`, `status`, and the direct web URL `https://chatgpt.com/codex/tasks/<id>`.
- **Grok (`grok.ts`, `grok-mapper.ts`, `commands.ts`):**
  - `AGENT_QUERIES.grok` is `[]` (no `/mcp` or plugins panel), even though `grok mcp`, `grok plugin`, and `grok inspect` exist on the CLI.
  - `grok-mapper.ts` ignores any `_x.ai/*` notifications outside `model_changed`, `hook_*`, `response_completed`, and `turn_completed`.
- **Gemini / Antigravity (`gemini.ts`, `gemini-mapper.ts`, `commands.ts`):**
  - `gemini-mapper.ts` remaps `write_file`/`edit_file` inputs (`Path -> file_path`, etc.) and **ignores `ArtifactMetadata`** (`Summary`, `UserFacing`, `RequestFeedback`), so artifacts look like plain file edits outside `cwd` that `FilesPane` refuses to open.
  - `agy` CLI flags `--remote-agent`, `--remote-control` / `agy remote-control`, `--hub`, `agy mcp`, and `agy plugin list --json` are all unused (`AGENT_QUERIES.gemini` only exposes `set_permission_mode`).

---

## 6. Top 5 Recommendations (Ordered by Value vs. Effort)

### 1. Artifact & Provider-Link Cards That Open in the Built-In Browser Pane *(Cheapest Useful Version — Build First)*
> See the correction in 1.1: Claude can't publish artifacts from Agent Zoo's Chat at the moment.

- **Why first:** Directly answers the user's request across **all four providers** with minimal code, zero OAuth/ToS risk, and immediate visual payoff—especially for **Claude Code's live-updating artifacts**, **Codex Cloud tasks**, and quick jumps to `claude.ai/projects`, `chatgpt.com`, `grok.com`, `aistudio.google.com`, and `notebooklm.google.com`.
- **What the user sees:**
  - Any recognized provider link in chat or tool results (e.g., `claude.ai/artifacts/*`, `claude.ai/code/*`, `chatgpt.com/codex/tasks/*`, `antigravity.google.com/*`) renders as a compact **Link / Artifact Card** with **"Open beside chat"** (opens `BrowserPane` right next to the conversation so Claude artifacts update live in place) and **"Open in system browser"**.
  - The `BrowserPane` start screen adds a small **"Workspaces"** strip of one-click bookmarks (Claude Artifacts & Projects, Codex Cloud & ChatGPT, Grok, Antigravity, AI Studio, NotebookLM, Drive) using the existing persistent `persist:browser-pane` cookies so the user only signs in once.
  - The existing Codex `CloudTask` modal gains an **"Open on web"** button (`https://chatgpt.com/codex/tasks/<id>`).
- **Files to change:**
  - `src/renderer/src/components/BrowserPane.tsx` (accept external URL open requests, add `allowpopups="true"` to `<webview>` like `InAppPage.tsx`, add workspace bookmarks)
  - `src/renderer/src/App.tsx` (wire `openBrowser(url)` into pane state & context)
  - `src/renderer/src/components/Markdown.tsx` (render recognized provider URLs with an "Open beside chat" action)
  - `src/renderer/src/components/ToolCard.tsx` (surface artifact URLs returned by Claude's Artifact tool as a card)
  - `src/renderer/src/components/SessionSidebar.tsx` (`CloudTask` web link button)
  - `src/renderer/src/styles.css`
- **Rough size:** **~120–180 lines** across 6 files.
- **Risks:** Google/Cloudflare/passkey sign-in flows occasionally reject embedded Electron `<webview>`s despite `plainUserAgent` + `allowpopups`; keep "Open in your browser" one click away. Exact Claude Artifact tool result shape should be confirmed with one live capture.

### 2. Native Antigravity Artifact Cards & Local Preview (Gemini)
- **Why second:** Antigravity already produces rich local artifacts with structured metadata during normal `agy acp` turns, and Agent Zoo currently throws that metadata away and leaves the files unreachable from `FilesPane`.
- **What the user sees:** When Gemini writes a `UserFacing` artifact to `~/.gemini/antigravity-cli/brain/<sessionId>/`, the chat displays an **Artifact Card** showing its filename, `Summary`, and a **"View"** button (plus a review cue if `RequestFeedback` is true). Clicking **"View"** opens a clean rendered Markdown preview (reusing `Markdown.tsx`) or sandboxed HTML preview.
- **Files to change:**
  - `src/shared/events.ts` (optional `artifact?: { path: string; summary: string; userFacing: boolean; requestFeedback: boolean }` on tool events)
  - `src/main/adapters/gemini-mapper.ts` (extract `ArtifactMetadata` from `write_file`/`edit_file` inputs)
  - `src/main/index.ts` (read-only IPC strictly scoped via `inside()` to `~/.gemini/antigravity-cli/brain/<nativeId>/`)
  - `src/renderer/src/components/ToolCard.tsx` (render artifact card + preview trigger)
  - `src/renderer/src/styles.css`
- **Rough size:** **~140–200 lines** across 5 files.
- **Risks:** Brain directory path relies on `agy`'s default `--app-data-dir` convention (`~/.gemini/antigravity-cli/brain/<id>`). Must validate paths strictly and never render HTML artifacts outside a sandboxed `<webview>` or iframe.

### 3. Unified Connectors (MCP), Apps & Plugins Panel Across All Four Providers
- **Why third:** Connectors (MCP) and plugins/skills are the **only official programmatic bridge** to external tools and files (Drive, GitHub, Notion, Linear, Slack) across all four providers. Agent Zoo already built half of this (`Panels.tsx` for Claude & Codex `/mcp`).
- **What the user sees:**
  - **Claude `/mcp` panel:** Badges `claude.ai` connectors clearly and adds a **"Manage claude.ai connectors"** button opening `https://claude.ai/customize/connectors` in `BrowserPane`.
  - **Codex panel:** Adds tabs/sections populated by `codex app-server`'s `app/list`, `plugin/list`, and `skills/list` alongside MCP servers.
  - **Gemini & Grok:** Enables `/mcp` (and plugins list) by querying `agy mcp list` / `agy plugin list --json` and `grok mcp` / `grok plugin`, plus a link to `https://grok.com/connectors`.
- **Files to change:**
  - `src/shared/commands.ts` (add `mcp`/`plugins` to `GEMINI_PANELS`, `AGENT_QUERIES`, and Grok)
  - `src/main/adapters/codex.ts` & `src/main/adapters/codex-mapper.ts` (query `app/list`, `plugin/list`, `skills/list`)
  - `src/main/adapters/gemini.ts` & `src/main/adapters/grok.ts` (read-only CLI queries for MCP/plugins)
  - `src/renderer/src/components/Panels.tsx` & `src/renderer/src/styles.css`
- **Rough size:** **~220–320 lines** across 7 files (~90 lines if shipping Claude + Codex first).
- **Risks:** `app/list` and `plugin/list` schemas in `codex app-server` can change across releases (must degrade gracefully). `grok mcp` and `agy mcp list` text formats should be checked for `--json` flags before parsing.

### 4. Complete the Cloud Sessions & Remote-Control Loop (Claude, Codex, Gemini)
- **Why fourth:** Agent Zoo already lists Codex Cloud tasks and opens Claude cloud links; closing the loop lets users start cloud tasks and hand off local sessions to web/mobile from one place.
- **What the user sees:**
  - **Claude:** "Teleport cloud session" (`claude --teleport`) in the All Sessions drawer, plus a **"Remote Control"** action (runs `/remote-control` in Terminal view) so any local Claude chat can be steered from `claude.ai/code` or mobile.
  - **Codex:** "New Codex Cloud task" form (`codex cloud exec --env ...`) right beside existing `diff`/`apply` in `SessionSidebar.tsx`.
  - **Gemini:** "Remote Control" status/toggle (`agy remote-control status|start|stop`) and "Start Remote Agent" (`agy --remote-agent` in Terminal view).
- **Files to change:**
  - `src/main/session-manager.ts`, `src/main/index.ts`, `src/main/history-index.ts`
  - `src/renderer/src/components/SessionSidebar.tsx`, `src/shared/commands.ts`
- **Rough size:** **~180–260 lines** across 5 files.
- **Risks:** `codex cloud` is experimental; `claude --cloud` and `agy --remote-agent` run in Terminal view rather than Chat GUI; Remote Control requires the desktop machine to remain awake and signed into an eligible plan.

### 5. Optional Bring-Your-Own-OAuth Google Drive MCP Preset (Bridges Drive & AI Studio Prompts to All 4 Agents)
- **Why fifth:** Useful for users who want all four agents to read Google Drive docs (and saved Google AI Studio prompt files), **but** has the highest setup friction because Drive uses restricted OAuth scopes.
- **What the user sees:** A guided setup card in **Settings → Connectors** that registers Google's official managed remote MCP server (`https://drivemcp.googleapis.com/mcp/v1`) with `claude`, `codex`, `grok`, and `agy` using the user's own Google Cloud Desktop OAuth Client ID (avoiding app-wide Google OAuth verification/CASA audit for Agent Zoo), while pointing Claude/Grok users first to their zero-setup built-in web connectors.
- **Files to change:**
  - `src/main/connectors.ts` (new helper invoking each CLI's `mcp add`)
  - `src/main/index.ts`, `src/renderer/src/components/SettingsPage.tsx`
- **Rough size:** **~200–300 lines** across 3 files.
- **Risks:** High user setup friction (GCP console + OAuth consent screen; Testing-mode refresh tokens expire after 7 days unless published). Shipping a shared OAuth client ID inside Agent Zoo is **not recommended** unless the project commits to Google's restricted-scope verification and security audit.

---

## 7. Unverified Items / Limitations

The following items could not be verified directly during this research pass and should be spot-checked before coding:

1. **Local `--help` outputs for `claude`, `codex`, and `grok`:** Only `agy` (`1.6.7`) was accessible on `PATH` inside the helper sandbox (`claude`, `codex`, and `grok` binaries were not reachable). Their CLI flags and subcommands above were verified from `docs/PROTOCOLS.md`, Agent Zoo's adapters, and official web documentation—verify exact flags on the user's installed versions (`claude --help`, `claude --cloud --help`, `codex cloud --help`, `grok mcp --help`, `grok plugin --help`).
2. **Exact `stream-json` payload of Claude Code's `Artifact` tool:** Because we did not publish any artifact or run live account actions, the exact tool name (`Artifact` vs `mcp__claude-artifacts__*`) and JSON result field holding the `claude.ai` URL were not captured live. One live test turn in Claude Code `>= 2.1.281` will confirm the exact field to match in `claude-mapper.ts` / `ToolCard.tsx`.
3. **Exact JSON schemas of `codex app-server`'s `app/list`, `plugin/list`, `skills/list`:** Confirmed as implemented in `openai/codex` (`codex-rs/app-server`), but not tested live against Codex `0.171.0`.
4. **Whether `grok.com` web connectors sync into `grok agent stdio`:** Confirmed that `grok.com/connectors` and `grok mcp` both exist, but could not verify whether OAuth connectors added on `grok.com` automatically appear in local ACP sessions.
5. **Embedded `<webview>` sign-in compatibility:** `BrowserPane` strips `Electron` from its User-Agent (`plainUserAgent`) and supports pop-ups (`guardBrowserPage`), which helps, but actual login behavior for `claude.ai`, `chatgpt.com`, `grok.com`, and Google (`antigravity.google.com`, `aistudio.google.com`, `notebooklm.google.com`) inside `persist:browser-pane` was not tested live.
6. **Page publication dates:** Several official documentation pages returned by web search do not display a visible "last updated" date in search snippets; all web sources were checked on **2027-01-02** (Claude Code `v2.1.281` artifact release date verified as **2026-09-23**; OpenAI SIWC Terms effective date verified around **2026-11-04**).
