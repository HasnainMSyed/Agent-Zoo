<p align="center">
  <img src="src/renderer/src/assets/agent-zoo-logo.png" width="130" alt="Agent Zoo logo: three small mascots">
</p>

<h1 align="center">Agent Zoo</h1>

<p align="center">One desktop app for <b>Claude Code</b>, <b>Codex</b>, <b>Grok</b> and <b>Gemini</b>.<br>See what your agents do, approve it with a click, and let them work together.</p>

<p align="center">
  <a href="https://github.com/HasnainMSyed/Agent-Zoo/releases/latest"><img src="https://img.shields.io/github/v/release/HasnainMSyed/Agent-Zoo?label=latest&color=d97757" alt="Latest version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-19c37d" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/runs%20on-Ubuntu%20%7C%20Windows%20%7C%20macOS-4e8cff" alt="Runs on Ubuntu, Windows and macOS">
</p>

<p align="center">
  <a href="https://github.com/HasnainMSyed/Agent-Zoo/releases/latest"><b>Download</b></a> ·
  <a href="https://agentzoo.filamentplatform.com">Website</a> ·
  <a href="#what-you-get">Features</a> ·
  <a href="#run-it-from-source">Run from source</a> ·
  <a href="https://github.com/HasnainMSyed/Agent-Zoo/issues">Report a problem</a>
</p>

![Claude adds plums to a small shop's code, then clicks Buy in the built-in browser to check it](docs/images/browser.png)

## Download

Get it from [the website](https://agentzoo.filamentplatform.com) or the [latest release](https://github.com/HasnainMSyed/Agent-Zoo/releases/latest):

| System | File |
|---|---|
| **Ubuntu** | `.deb` (recommended) or `.AppImage` |
| **Windows** | `Agent-Zoo-Setup-….exe` |
| **macOS** (Apple Silicon) | `.dmg` |

- **You need at least one agent** installed and signed in: `claude`, `codex`, `grok`, or `agy` (Google's Antigravity CLI, for Gemini). Agent Zoo uses the agents and accounts you already have.
- **Windows and macOS warn you the first time**, because the packages have no paid certificate.
- **Updates:** click **Update** when Agent Zoo offers one. On a Mac it downloads the new version for you to drag in.

Agent Zoo is young and changes quickly. If something breaks, [tell us](https://github.com/HasnainMSyed/Agent-Zoo/issues).

## What you get

### A clear view of the work

- **Cards instead of terminal text:** commands with live output, edits as diffs, searches, to-do lists and plans.
- **Approvals in place:** see the command or the change, then allow it once, always, or not at all.
- **Chat or Terminal** for the same session. Switching doesn't stop the agent.
- **Files, browser, terminal and Git history** beside the chat.
- **Pictures:** paste or drop them into the message box, for any agent.
- **Write as a document:** the message box grows into a Markdown editor for long prompts, and never sends by accident.
- **Model and effort** in one place, with a slider for how hard the agent should think.
- **Maths, colours and media in chat:** LaTeX formulas, coloured code, pictures, video, sound and PDFs. Files from the web load only when you ask.
- **Your projects as icons** or as a list, each with its own icon and colour.
- **Plan usage at a glance,** with the day and time each 5-hour and weekly limit resets.

### Agents that work together

![The Mailroom, with two crews of agents and their letters](docs/images/mailroom.png)

- **Helpers:** an agent can ask for a helper, and nothing starts until you allow it. Or type `@codex fix the tests` yourself. A helper never gets more permissions than the chat that sent it, and can work in its own copy of the code.
- **The right helper for the job:** agents see who already knows the work and which models there are. Tell them your favourites under Settings → Together → **Who should do what?**
- **Review:** go through a helper's changes file by file, or have another agent review them. Then add them to your project, or don't.
- **Crews:** an agent and its helpers share a group chat. Read every letter in the **Mailroom** and write to anyone. A crew that writes a lot without you pauses and asks.
- **Plan limits:** agents see how much is used and when it resets, and hold work for each other when a reset is close.
- **Switch agent** in the middle of a conversation, get a **second opinion**, or open a **side chat**.
- **Tasks, schedules and workflows,** plus one list of everything that needs you. Schedules run while Agent Zoo is open.
- **Agents in ordinary terminals** can join in, once you turn that on in Settings → Together.

### A list for everything you notice

Press **Ctrl+Shift+L** (⇧⌘L on a Mac) anywhere and write down what's wrong, with a screenshot if you have one. It's kept with the project and interrupts nobody. When you have enough for a new version, choose the ones you want and hand them to an agent in one go. What it fixes comes back as "ready to check", and only you close it.

### Your phone

Turn on **Settings → Together → Phone access** and scan the code. You can follow your agents, answer them, start a chat in a project you already use, write down a problem and see when your limits reset. At home it works over your own network without encryption, so use it only on one you trust. [Away from home, use Tailscale.](docs/PHONE.md)

### Agents in the browser

An agent can open web pages, click and type while you watch its pointer. It asks before each new site, starts without any of your logins, and leaves passwords and payment details to you. Take over or stop it at any time.

### Voice typing

Click the microphone and talk to any agent, in the language you speak. The words appear while you talk, or all at once when you stop (Settings → Technical → **Voice typing**). It runs on your computer after a one-time download (76 MB, [Whisper Base](https://huggingface.co/onnx-community/whisper-base)), and the sound is never saved or sent anywhere. The small model mishears a word now and then, so read before you send.

### Mascots

Each agent has its own colours and a mascot that thinks, works, waits and celebrates with it. Any mascot can work for any agent, and you can describe a new one for an agent to draw (Settings → Appearance → **Make a mascot**).

## Remove it

Settings → General → **Remove Agent Zoo** removes the app and its data. Your agents, their sign-ins and their conversations stay. If a helper's work isn't in your project yet, it tells you first.

## How it works

Agent Zoo runs the command-line agents on your computer through their own machine interfaces, and draws what they report:

| Agent | Interface |
|---|---|
| Claude Code | `claude -p` in two-way stream-json mode |
| Codex | `codex app-server` (JSON-RPC) |
| Grok | `grok agent stdio` (Agent Client Protocol) |
| Gemini | `agy acp` (Agent Client Protocol) |

More in [`docs/PROTOCOLS.md`](docs/PROTOCOLS.md) (the agents), [`docs/TOGETHER.md`](docs/TOGETHER.md) (how they work together) and [`PLAN.md`](PLAN.md) (what's done and what's next).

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

### Mascot packs

Each mascot is a **pack**: a folder with `mascot.json` and `mascot.svg`. The SVG uses a shared set of class names (`.body`, `.eyes`, `.e-open`, `.e-happy`, `.e-x`, `.e-sad`, and so on), and the app animates every state from CSS, so a pack contains no code. The built-in packs are in [`src/renderer/src/mascots/packs`](src/renderer/src/mascots/packs).

## Disclaimer

Agent Zoo is an independent project. It is not affiliated with or endorsed by Anthropic, OpenAI, xAI or Google. Claude, Codex, Grok and Gemini are trademarks of their respective owners. All mascots are original artwork.

## License

[MIT](LICENSE)
