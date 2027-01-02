# Agents working together: how it's built

Features are modules on top of `ZooCore` (`src/main/together/core.ts`). A module never imports another module; it uses the core.

| Part | Where |
|---|---|
| Shared types, envelopes | `src/shared/together.ts` + one `src/shared/<feature>.ts` per feature |
| Core: people, queue, tools, page calls | `src/main/together/core.ts`, `mcp-server.ts`, `store.ts` |
| Features (main process) | `src/main/together/{mail,helpers,conversation,automation,remote}.ts` |
| Parts of helpers | `limits.ts` (loop guard, plan limits), `tasks.ts` (task board), `worktrees.ts` (separate copies) |
| Reviewing a helper's work | `ReviewWork.tsx`, `HelpersRail.tsx` (page), `worktrees.ts` (`copyChanges`, `undoMerge`, `dropCopy`) |
| An agent's review of a helper's work | `helpers.ts` (`helpers:check`, `helpers:sendReview`), `ReviewWork.tsx` (`Check`) |
| Closing a helper's card | `helpers.ts` (`tidy`, `helpers:close`), `worktrees.ts` (`isAdded`), `HelpersRail.tsx` |
| Git history as a tree | `history.ts` (`gitLog`, `commitFiles`, `commitDiff`), `git-graph.ts` (`layout`), `GitTree.tsx` |
| Agents in the browser | `browser.ts` (who may do what), `page-outline.ts` (a page as text), `src/main/agent-page.ts` (drives the page), `AgentBrowser.tsx` |
| Phone page | `src/main/together/phone/` |
| Features (page) | `src/renderer/src/together/*.tsx`, one CSS file per feature |
| Tests | `test/together/*.test.ts` on `fake.ts` (pretend agents) |

**Calls between page and main:** add them to `ZooCalls` / `ZooEvents` / `TogetherSettings` in your own shared file:
```ts
import "./together";
declare module "./together" { interface ZooCalls { "mail:list": { in: { project: string }; out: Letter[] } } }
```
Main: `core.handle("mail:list", fn)`, `core.tell("mail:changed", x)`. Page: `window.agents.zoo.call(...)`, `.on(...)`. Settings: `core.defaults({...})`, `useZooSettings()`.

**Page context:** `useZoo()` (sessions, the active one, `start`, `select`, `send`, `openPane`, `setDraft`), `usePeople()`, `useQueue()`.

**People.** Every session has a handle, unique in its project (`codex`, `codex-2`) and kept across restarts. The lasting identity is `person.key` (`agent:nativeId`); the GUI id (`sessionId`) changes with every launch. Save `key`, never `sessionId`. `core.wake(person)` reopens a sleeping one.

**Crews** (`crews.ts`, `shared/crews.ts`). An agent and the helpers it started, however deep, are a crew, named after its lead. `core.crews.mates(person)` is who it can write to. Nothing is saved for this: `crewOf` follows `parent`, and only the user's own moves are kept. Answers still go through after two agents were split.

**Limits** (`limits.ts`, `shared/budget.ts`). A crew pauses after `crewLimit` letters without the user; copies of one letter share a `tally` and count once. When a provider's limit is at 95% or more and resets within about 5 hours, work from other agents is held until then; what the user sends or starts, urgent letters and report reminders are not. A longer wait only adds a sentence for the sender. `core.freshUsage()` reads old numbers again.

**Who to use now** (`useOrder` in `shared/budget.ts`). `zoo_people` ranks the providers by what is left of their week against the time left to use it. At least 15% left within 48 hours of the reset goes first ("use it first and a lot"), 80% or more of the 5-hour limit used goes to the back until that resets, and 95% or more goes last. It only ranks: which agent suits a task still comes first.

**Taking helpers off the list.** `closed` puts a card away under "closed helpers"; `away` takes it off the list for good. The user does that with × or Clear, the agent it worked for with `zoo_clear_helpers`, which refuses while a helper works, didn't finish, or has changes that aren't in the project (unless `anyway`). Neither deletes a chat, copy or commit, and a new task clears both.

**What a helper may do.** The approval card starts from `helperStart` in `shared/helpers.ts`: the user's setting for that agent, or "auto" when the asking chat works that way, never above that chat's own level. What the user picks on the card (`mode` in `helpers:decide`) counts as it is, also above that level. An agent can't ask for a level.

**Questions.** What a helper asks its user (`permission.request` with `question`) also goes to its lead as `helper-question`, which may answer with `zoo_answer_helper`. Only questions are kept there, so no agent can ever allow an action. Once answered by anyone, a letter still waiting is taken back. Claude's AskUserQuestion is turned into such questions in `claude-mapper.ts`.

**Cleaning up** (`cleanUp` in `helpers.ts`, `tidyCopies`, off by default). A copy goes a day after its work was seen in the project, if `isSpent`: nothing uncommitted, no ignored files except what an install or build makes again (`REBUILDABLE`). `record` and `said` are saved first, for Settings → Together → Past helpers.

**The board** (`Board.tsx`, order in `shared/board.ts`). Everything that waits for the user in a chat is one card at a time with arrows: stopped agents first, then new helpers, urgent letters, the rest, and the oldest first within each. A new arrival never replaces the card on screen. What a chat's own helpers ask can be answered there too. "Needs you" on the left uses the same order for all chats.

**Problems** (`tasks.ts`, `shared/tasks.ts`, `Problems.tsx`). A problem is a task with `problem: true`, on the same board and with the same ids, so `zoo_tasks` needs nothing new. An agent's "done" becomes `check`; only the user closes or reopens one. `tasks:handover` puts several in one message from the user, urgent first, with their pictures, and refuses text with an `<agent-zoo` tag, because agents can write problems down too (`by`). Pictures are files in `together/problem-pictures`, deleted with their problem.

**Reset times** are always written with `resetLine` or `clock` from `shared/budget.ts`. The phone writes its own, in the phone's time zone.

**Cutting in.** Use `core.makeWay(sessionId, itemId)`, never a plain interrupt: it lets the running edits and commands finish first. Only the user's Stop is immediate.

**Urgent letters** pass the user's review, a paused crew and plan limits, because they are worthless later. In return an agent gets three in ten minutes; further ones go as ordinary letters. They still count towards the pause, and the Mailroom shows them.

**Queue.** Never send into a busy session: `core.enqueue(sessionId, text, source)` delivers when it's free, one at a time, the user's messages first. Letters that aren't questions (`joins`) arrive together in one turn, so read messages with `parseEnvelopes`. `core.gate(fn)` can hold messages back with a reason; call `core.pump()` when that may have changed.

**Envelopes.** Anything an agent receives that the user didn't type is wrapped with `envelope(kind, attrs, body)`; the chat draws a card for it (`EnvelopeCard`).

**Tools for agents** (`core.tool`):
- Names start with `zoo_`. Input is JSON Schema. Validate it: models send wrong types.
- `ctx.caller` is the calling session. Never take a sender or parent from the arguments.
- **Answer within 45 seconds.** Claude gives up on a tool after 60 (measured; Codex, Grok and Gemini wait longer). For anything longer, return "still going, call again" and also deliver the result as an envelope later.
- Our tools need no approval from the agent (`--allowedTools mcp__agent-zoo` for Claude, `default_tools_approval_mode` for Codex, `ownTool` for Gemini, Grok doesn't ask). So a tool that starts, costs or changes something must ask the user itself.

Checked live 2026-12-27: all four agents list and call the tools.

**Rules from the user:** an agent may ask for a helper whenever it likes, but the user approves each one. Agents write only within their crew. Mail is delivered by itself and readable in the Mailroom; a setting shows each letter first instead. Helpers can't be allowed more than their parent.

**Agents in the browser** (`zoo_browser_*`):
- One agent at a time in the whole app, because there is one pane and the user should see all of it. It's free again when that agent's turn ends, or after 5 minutes without a step; not while it waits for the user.
- Every chat has its own in-memory partition (`agent-browser-…`), never `persist:browser-pane`: no agent gets the user's logins, or another chat's. It's gone when the chat closes.
- Permission is per origin (scheme, host and port), kept in memory. `AgentPages` asks the `Gate` in the page's events and again in `webRequest`, so a new way to navigate can't skip it. A page is only read or photographed when its own origin is allowed.
- Never use the protocol's `Input.insertText` or `Input.dispatchKeyEvent`: they type into whatever has the keyboard in the whole window, which can be the chat box. Typing runs in the page's own document instead. Clicks (`dispatchMouseEvent`) do reach the right page, but take the keyboard along; `AgentBrowser.tsx` puts it back.
- A page must be drawn to be photographed. A hidden pane with an agent's page is therefore placed behind the app, not `display: none`.
- Pictures: Claude, Codex and Grok see them in the tool result; Gemini gets a file it can open (checked live 2026-12-29).

**Side chats** are sessions with `info.sideChat`: left out of `people()`, the sidebar and the phone until the user keeps them.

**Ports.** Terminal agents: 47821, phone: 47822. If one is taken, the next free one is used and remembered (`ports.json`), because both sides keep the address.

**Hooks worth knowing:** `delivered` and `dropped` close the life of a queued message; anything that waits for a turn must handle `dropped` and `exited` as well as `turn.done`, or it waits forever. `core.needs(source, items)` fills the "Needs you" list.
