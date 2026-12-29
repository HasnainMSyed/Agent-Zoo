// Changing what an agent may do while it works. Claude does this by itself. Codex and Gemini fix a turn's
// rules when the turn starts, so the app ends that turn between two steps and has them carry on in the new mode.
import type { AgentId } from "@shared/events";
import { CODEX_MODES, GEMINI_MODES } from "@shared/commands";

const ORDER: Partial<Record<AgentId, string[]>> = { codex: ["read-only", "auto", "full"], gemini: ["plan", "default", "accept-edits", "auto", "full"] };

/**
 * When a turn that started in one mode has to be carried on for another one to count:
 *  "never" - it needn't: the mode is in force already, or the app answers approvals itself (full access)
 *  "ask"   - at its next approval, so work that needs none isn't disturbed
 *  "soon"  - as soon as no step is running, because it may now do things the user no longer wants
 */
export function whenToSwitch(agent: AgentId, turn: string | undefined, next: string): "never" | "ask" | "soon" {
  const order = ORDER[agent];
  if (!order || !turn) return "never";
  // Gemini's full access is its normal mode with the app answering, which stops at once.
  const was = agent === "gemini" && turn === "full" ? "default" : turn;
  if (was === next) return "never";
  if (was === "plan" || next === "plan") return "soon";
  if (next === "full") return "never";
  return order.indexOf(next) > order.indexOf(was) ? "ask" : "soon";
}

export const modeName = (agent: AgentId, mode: string) => (agent === "codex" ? CODEX_MODES : GEMINI_MODES).find((m) => m.id === mode)?.label ?? mode;

/** What the agent is told when it carries on. */
export const carryOnText = (agent: AgentId, mode: string) =>
  `[Agent Zoo] I changed your approval mode to "${modeName(agent, mode)}". Nothing else changed, so carry on where you left off. If a step was cancelled just now, it didn't run: do it again if it's still needed.`;
