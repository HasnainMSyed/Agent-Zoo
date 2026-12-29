// Starring and reporting without leaving the app, through GitHub's own command-line tool (gh) when
// it's installed and signed in. Only ever called from a button press; the sign-in is never read.
import { execFile } from "node:child_process";
import { agentEnv, program } from "./env";

const REPO = "HasnainMSyed/Agent-Zoo";

function gh(args: string[], input?: unknown): Promise<string> {
  return new Promise((done, fail) => {
    const child = execFile(...program("gh", args), { windowsHide: true, env: agentEnv({ GH_PROMPT_DISABLED: "1" }), timeout: 20_000, maxBuffer: 1 << 20 },
      (err, out, stderr) => (err ? fail(new Error(String(stderr).trim().split("\n")[0] || "GitHub didn't answer.")) : done(String(out).trim())));
    child.stdin?.on("error", () => {});
    child.stdin?.end(input === undefined ? "" : JSON.stringify(input));
  });
}

/** Who gh is signed in as; undefined when it can't be used here. */
export const githubUser = () => gh(["api", "user", "--jq", ".login"]).then((u) => u || undefined, () => undefined);

export async function githubStar(): Promise<void> { await gh(["api", "--method", "PUT", `user/starred/${REPO}`, "--silent"]); }

/** Posts a public issue and returns its address. */
export async function githubReport(title: unknown, body: unknown): Promise<string> {
  if (typeof title !== "string" || !title.trim() || title.length > 200 || typeof body !== "string" || body.length > 20_000) throw new Error("Write a short title and keep the details under 20,000 characters.");
  return gh(["api", "--method", "POST", `repos/${REPO}/issues`, "--input", "-", "--jq", ".html_url"], { title: title.trim(), body });
}
