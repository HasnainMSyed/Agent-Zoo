// Strict classifier for official provider workspace/artifact/share links shown as compact cards.
// Uses new URL() with strict https + exact host matching (no subdomains, no lookalikes, no network calls).

export interface ProviderLink {
  url: string;
  host: string;
  kind: string;
}

const MAX_URL_LEN = 2048;

function classify(host: string, parts: string[]): string | null {
  switch (host) {
    case "claude.ai": {
      if (parts[0] === "artifacts" && parts.length >= 2) return "Claude artifact";
      if (parts[0] === "public" && parts[1] === "artifacts" && parts.length >= 3) return "Claude artifact";
      if (parts[0] === "code" && parts[1] === "artifacts") return "Claude artifact";
      if ((parts[0] === "project" || parts[0] === "projects") && parts.length >= 2) return "Claude project";
      return null;
    }
    case "chatgpt.com": {
      if (parts[0] === "g" && typeof parts[1] === "string" && parts[1].startsWith("g-p-") && parts[1].length > 4) {
        return "ChatGPT project";
      }
      if ((parts[0] === "project" || parts[0] === "projects") && parts.length >= 2) return "ChatGPT project";
      if (parts[0] === "share" && parts.length >= 2) return "ChatGPT shared chat";
      return null;
    }
    case "grok.com": {
      if ((parts[0] === "project" || parts[0] === "projects") && parts.length >= 2) return "Grok project";
      if (parts[0] === "share" && parts.length >= 2) return "Grok shared chat";
      return null;
    }
    case "gemini.google.com": {
      // Google accounts may include a multi-account slot prefix like /u/0/gem/<id>.
      const p = parts[0] === "u" && /^\d+$/.test(parts[1] ?? "") ? parts.slice(2) : parts;
      if ((p[0] === "gem" || p[0] === "gems") && p.length >= 2) return "Gemini Gem";
      if (p[0] === "share" && p.length >= 2) return "Gemini shared chat";
      return null;
    }
    default:
      return null;
  }
}

/** Matches a bare https link to a supported provider artifact, project, Gem, or shared chat. */
export function matchProviderLink(raw: string): ProviderLink | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LEN || /[\s\x00-\x1f]/.test(trimmed)) return null;

  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return null;
  }

  if (u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  if (u.port) return null;

  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split("/").filter(Boolean);
  const kind = classify(host, parts);
  if (!kind) return null;

  return { url: u.toString(), host, kind };
}
