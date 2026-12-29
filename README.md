<p align="center">
  <img src="src/renderer/src/assets/agent-zoo-logo.png" width="160" alt="Agent Zoo logo with three mascots arranged in a triangle">
</p>

<h1 align="center">Agent Zoo</h1>

<p align="center">A desktop home for your coding agents. Run <b>Claude Code</b>, <b>Codex</b>, <b>Grok</b> and <b>Gemini</b> in one app, with real tool cards, diffs, one-click approvals and a mascot that reacts to what the agent is doing.</p>

---

## What it does

Agent Zoo drives the agent CLIs you already have installed, through their own machine interfaces, and draws the session as an interface instead of terminal text:

- **Tool cards:** shell commands with live output and exit status, edits as diffs with line numbers, file reads, searches and to-do lists.
- **Inline approvals:** see the command or the diff, then choose *Allow once*, *Always allow* or *Deny*.
- **Streaming replies** in markdown, with collapsible thinking.
- **Context and cost** at a glance, plus the agent's plan in a side panel.
- **A skin for each agent:** warm coral for Claude, mint on graphite for Codex, neon violet on black for Grok, starlight blue for Gemini. Light and dark follow your system.
- **Mascots** that sit on the input box and react to the session: idle, thinking, working, waiting for approval, done, or error. Describe a new one and any of the four agents will draw it. Any mascot can work for any agent, in a shade of that agent's colour.
- **Write as a document:** a long prompt gets a full Markdown editor that formats as you type and never sends by accident.
- **Agents in the browser:** an agent can open and use web pages in the Browser pane while you watch its pointer. It asks before each new site, starts without any of your logins, and leaves passwords and payment details to you. Take over or stop it at any time.
- **Files panel:** open and edit files, make new ones, and add files and folders by dropping them in.
- **Git history as a tree,** for the project and for each helper's work.
- **One project at a time** in the sidebar, with an agent and its helpers in one coloured block.
- **Chat or Terminal** for the same session, whenever you like: switching doesn't stop the agent.
- **Your own profile picture:** your initials, a mascot with the face you like, or a picture.

| Agent | How Agent Zoo talks to it |
|---|---|
| Claude Code | `claude -p` in two-way stream-json mode |
| Codex | `codex app-server` (JSON-RPC) |
| Grok | `grok agent stdio` (Agent Client Protocol) |
| Gemini | `agy acp`, Google's Antigravity CLI (Agent Client Protocol) |

The details are in [`docs/PROTOCOLS.md`](docs/PROTOCOLS.md).

### Agents working together

- **Crews and mail:** an agent and the helpers it starts form a crew with its own group chat, and write to each other and ask questions. Read every letter in the **Mailroom**, write to anyone yourself, or put agents in another crew. A crew that writes a lot without you pauses and asks.
- **Plan limits:** agents see how much of each provider's limit is used and when it resets, so they can share out the work. When a limit is nearly used up and resets soon, work from other agents waits for the reset.
- **Helpers:** an agent can ask for a helper, and nothing starts until you allow it. Or type `@codex fix the tests` yourself. A helper never gets more permissions than the chat that sent it, can work in a separate copy of the code, and reports back when it's done. Then review what it changed file by file, or choose another agent to review it for you, add it to your project, take it back out, or delete it.
- **Second opinion:** have another agent check the last answer.
- **Switch agent** in the middle of a conversation, or open a **side chat** that leaves the main one alone.
- **Queue messages** while an agent works.
- **Tasks, schedules and workflows:** a shared task board per project, prompts that run on a timer, and steps across several agents. Schedules run while Agent Zoo is open.
- **Needs you:** one list of everything that waits for your answer.
- **Terminal agents and your phone** (both off until you switch them on in Settings → Together): an agent in an ordinary terminal can join in, and a phone on the same network can watch and answer. The phone connection isn't encrypted, so use it only on a network you trust.

### Voice typing

- **Click the microphone** in the message box and talk: your words are written into your draft, for any agent, in the language you speak. The first time, Agent Zoo asks before it downloads a speech model (76 MB, [Whisper Base](https://huggingface.co/onnx-community/whisper-base)). It runs on your computer: the sound is never saved or sent anywhere. Read the text before you send it; the small model mishears a word now and then. Remove it in Settings → Technical.
- **Talk to Claude** and **Talk to Codex live** open that agent's own voice mode in the Terminal view.

## Status

Early but working. All four agents run end to end, on their own and together. See [`PLAN.md`](PLAN.md) for what's done and what's next, and [`docs/TOGETHER.md`](docs/TOGETHER.md) for how agents work together.

## Download

Get the latest version for Ubuntu (`.deb` or AppImage), Windows or macOS (Apple Silicon) from [agentzoo.filamentplatform.com](https://agentzoo.filamentplatform.com) or the [releases page](https://github.com/HasnainMSyed/Agent-Zoo/releases/latest). You also need at least one agent CLI installed and logged in. The Windows and Mac packages have no paid certificate, so both systems warn you the first time. New versions download by themselves: click **Update** when Agent Zoo offers one (on a Mac it downloads the new version for you to drag in).

## Remove it

Settings → General → **Remove Agent Zoo** removes the app and its data in one go. Your agents, their sign-ins and their conversations stay. If a helper's work isn't in your project yet, it tells you first.

## Run it from source

You need Node 20 or later and at least one of `claude`, `codex`, `grok` or `agy` (Antigravity, for Gemini) installed and logged in.

```bash
npm install
npm run dev
```

On Ubuntu and some other Linux distributions, Electron needs its sandbox helper owned by root once after install:

```bash
sudo chown root:root node_modules/electron/dist/chrome-sandbox
sudo chmod 4755 node_modules/electron/dist/chrome-sandbox
```

### Replay mode

Replay mode plays a recorded session through the real interface without spending tokens. It's handy for theme and mascot work:

```bash
python3 tools/record_claude.py sandbox fixtures/claude-twoway.ndjson   # record once (also record_codex.py, record_grok.py)
AGENTS_GUI_REPLAY=fixtures/claude-twoway.ndjson npm run dev
```

Recordings contain details of your local setup, so they are git-ignored.

### Tests

```bash
npm test        # adapter replay tests; the ones that need recordings skip when none are present
npm run typecheck
```

## Mascots

Each mascot is a **pack**: a folder with `mascot.json` and `mascot.svg`. The SVG uses a shared set of class names (`.body`, `.eyes`, `.e-open`, `.e-happy`, `.e-x`, `.e-sad`, and so on), and the app animates every state from CSS, so a pack contains no code. The built-in packs are in [`src/renderer/src/mascots/packs`](src/renderer/src/mascots/packs). To make your own, open Settings → Appearance → **Make a mascot**, describe it and pick the agent that draws it.

## Disclaimer

Agent Zoo is an independent project. It is not affiliated with or endorsed by Anthropic, OpenAI, xAI or Google. Claude, Codex, Grok and Gemini are trademarks of their respective owners. All mascots are original artwork.

## License

[MIT](LICENSE)
