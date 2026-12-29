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

**Queue.** Never send into a busy session: `core.enqueue(sessionId, text, source)` delivers when it's free, one at a time, the user's messages first. `core.gate(fn)` can hold messages back with a reason; call `core.pump()` when that may have changed.

**Envelopes.** Anything an agent receives that the user didn't type is wrapped with `envelope(kind, attrs, body)`; the chat draws a card for it (`EnvelopeCard`).

**Tools for agents** (`core.tool`):
- Names start with `zoo_`. Input is JSON Schema. Validate it: models send wrong types.
- `ctx.caller` is the calling session. Never take a sender or parent from the arguments.
- **Answer within 45 seconds.** Claude gives up on a tool after 60 (measured; Codex, Grok and Gemini wait longer). For anything longer, return "still going, call again" and also deliver the result as an envelope later.
- Our tools need no approval from the agent (`--allowedTools mcp__agent-zoo` for Claude, `default_tools_approval_mode` for Codex, `ownTool` for Gemini, Grok doesn't ask). So a tool that starts, costs or changes something must ask the user itself.

Checked live 2026-12-27: all four agents list and call the tools.

**Rules from the user:** an agent may ask for a helper whenever it likes, but the user approves each one. Only sessions in the same project can write to each other. Mail is delivered by itself and readable in the Mailroom; a setting shows each letter first instead. Helpers can't be allowed more than their parent.

**Side chats** are sessions with `info.sideChat`: left out of `people()`, the sidebar and the phone until the user keeps them.

**Ports.** Terminal agents: 47821, phone: 47822. If one is taken, the next free one is used and remembered (`ports.json`), because both sides keep the address.

**Hooks worth knowing:** `delivered` and `dropped` close the life of a queued message; anything that waits for a turn must handle `dropped` and `exited` as well as `turn.done`, or it waits forever. `core.needs(source, items)` fills the "Needs you" list.
