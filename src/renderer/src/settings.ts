// App preferences, kept in this computer's local storage. Applied to the page by applySettings.

import type { AgentId } from "@shared/events";
import { cleanFont, fontStack, type FontChoice } from "./fonts";
import type { MascotState } from "./state";

/** The profile picture. `x` and `y` move the art, in percent of the circle; `color` is empty to follow the theme. */
export interface AvatarChoice { kind: "letters" | "mascot" | "image"; pack: string; face: MascotState; image: string; zoom: number; x: number; y: number; color: string }
export const AVATAR_DEFAULT: AvatarChoice = { kind: "letters", pack: "", face: "idle", image: "", zoom: 1, x: 0, y: 0, color: "" };
/** Keeps only what a picture may be (settings can be pasted from anywhere). */
export function cleanAvatar(raw: unknown): AvatarChoice {
  const a = { ...AVATAR_DEFAULT, ...(raw && typeof raw === "object" ? raw : {}) } as AvatarChoice, d = AVATAR_DEFAULT;
  const num = (v: unknown, min: number, max: number, or: number) => (typeof v === "number" && v >= min && v <= max ? v : or);
  const image = typeof a.image === "string" && a.image.length < 400_000 && /^data:image\/(webp|png|jpeg);base64,[\w+/=]+$/.test(a.image) ? a.image : "";
  return {
    kind: a.kind === "mascot" || (a.kind === "image" && image) ? a.kind : "letters", pack: typeof a.pack === "string" ? a.pack : "", image,
    face: ["idle", "thinking", "working", "waiting", "done", "error"].includes(a.face) ? a.face : d.face,
    zoom: num(a.zoom, 0.6, 4, 1), x: num(a.x, -100, 100, 0), y: num(a.y, -100, 100, 0), color: /^#[0-9a-f]{6}$/i.test(a.color) ? a.color : "",
  };
}

export interface Settings {
  displayName: string;                 // empty = the computer's user name
  avatar: AvatarChoice;
  theme: "system" | "light" | "dark";
  skin: "agent" | AgentId | "custom";  // "agent": the colours follow whichever agent is open; "custom": customTheme
  customTheme: CustomTheme;
  agentColors: Record<AgentId, string>; // session dots and agent markers
  textSize: "small" | "default" | "large" | "larger";
  textFont: FontChoice;                // for the whole app; "" = the usual one (fonts.ts)
  codeFont: FontChoice;                // for code, output and terminals
  reduceMotion: boolean;
  showMascots: boolean;
  mascotTint: boolean; // a mascot made for another agent takes on a shade of this agent's colour
  mascots: Partial<Record<AgentId, string>>; // chosen pack id per agent (built-in or "user:<folder>")
  defaultAgent: "last" | AgentId;
  claudeMode: string;                  // permission mode new Claude sessions start in
  codexMode: string; geminiMode: string; // the same for Codex and Gemini; "default": as in their own settings
  reopenLast: boolean;                 // at launch, reopen the session you were last in
  alerts: "background" | "always" | "off"; // desktop alerts when an agent finishes or needs you
  sound: "off" | "chime" | "pop" | "bell";  // played with an alert
  voiceLive: boolean;                  // voice typing shows the words while you speak, not only when you stop
  askFeedback: boolean;                // now and then, after an agent finishes, a small card asks how the app is doing
  askStar: boolean;                    // now and then, a small window asks for a star on GitHub
}

/** The colours a custom theme can change (CSS tokens), with their names in Settings. */
export const THEME_TOKENS = [
  ["--accent", "Accent"], ["--on-accent", "Text on accent"], ["--canvas", "Background"], ["--sidebar", "Sidebar"],
  ["--surface", "Cards"], ["--surface-2", "Raised"], ["--line", "Lines"], ["--text", "Text"], ["--muted", "Quiet text"], ["--link", "Links"],
] as const;
export type ThemeToken = (typeof THEME_TOKENS)[number][0];
/** A custom theme: an agent's palette as the base, with any colours changed, separately for light and dark. */
export interface CustomTheme { base: AgentId; light: Partial<Record<ThemeToken, string>>; dark: Partial<Record<ThemeToken, string>> }
export const CUSTOM_DEFAULT: CustomTheme = { base: "claude", light: {}, dark: {} };

/** Reads a shared theme (JSON), keeping only known tokens and colour values. */
export function parseTheme(text: string): CustomTheme | null {
  try {
    const raw = JSON.parse(text);
    const base = ["claude", "codex", "grok", "gemini"].includes(raw?.base) ? raw.base as AgentId : "claude";
    const clean = (o: unknown) => Object.fromEntries(Object.entries((o ?? {}) as Record<string, unknown>)
      .filter(([k, v]) => THEME_TOKENS.some(([t]) => t === k) && typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v)));
    return { base, light: clean(raw?.light), dark: clean(raw?.dark) };
  } catch { return null; }
}

export const AGENT_COLOR_DEFAULTS: Record<AgentId, string> = { claude: "#e07b55", codex: "#19c37d", grok: "#9b7bff", gemini: "#4e8cff" };

export const DEFAULT_SETTINGS: Settings = {
  displayName: "", avatar: AVATAR_DEFAULT, theme: "system", skin: "agent", agentColors: AGENT_COLOR_DEFAULTS,
  textSize: "default", textFont: "", codeFont: "", reduceMotion: false, showMascots: true, mascotTint: true, mascots: {}, defaultAgent: "last", claudeMode: "default", codexMode: "default", geminiMode: "default",
  reopenLast: true,
  alerts: "background", sound: "off", voiceLive: true, askFeedback: true, askStar: true,
  customTheme: CUSTOM_DEFAULT,
};

const KEY = "zoo.settings";

export function loadSettings(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Settings>;
    return { ...DEFAULT_SETTINGS, ...raw, avatar: cleanAvatar(raw.avatar), textFont: cleanFont(raw.textFont), codeFont: cleanFont(raw.codeFont), agentColors: { ...AGENT_COLOR_DEFAULTS, ...raw.agentColors }, customTheme: { ...CUSTOM_DEFAULT, ...raw.customTheme } };
  } catch { return DEFAULT_SETTINGS; }
}

/** Settings → Technical → Paste settings: known keys from a copied settings object, over the defaults. */
export function parseSettings(text: string): Settings | null {
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const known = Object.fromEntries(Object.entries(raw).filter(([k, v]) => k in DEFAULT_SETTINGS && typeof v === typeof DEFAULT_SETTINGS[k as keyof Settings]));
    if (!Object.keys(known).length) return null;
    const s = { ...DEFAULT_SETTINGS, ...known } as Settings;
    return { ...s, avatar: cleanAvatar(s.avatar), textFont: cleanFont(s.textFont), codeFont: cleanFont(s.codeFont), agentColors: { ...AGENT_COLOR_DEFAULTS, ...s.agentColors }, customTheme: parseTheme(JSON.stringify(s.customTheme)) ?? CUSTOM_DEFAULT };
  } catch { return null; }
}

/** What the user lets an agent do when it starts. Grok has no choice of its own. */
export const startMode = (s: Settings, agent: AgentId): string | undefined => agent === "claude" ? s.claudeMode : agent === "codex" ? s.codexMode : agent === "gemini" ? s.geminiMode : undefined;

export function saveSettings(s: Settings) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage unavailable */ }
}

/** Text size: how much bigger the words you read and write get (--text-scale in the styles). Buttons, menus and panels keep their size. */
export const TEXT_SCALE: Record<Settings["textSize"], number> = { small: 0.9, default: 1, large: 1.2, larger: 1.4 };
export const TEXT_SIZE_EVENT = "zoo:text-size"; // a new size or code font, for terminals, which can't read the styles

/** Puts the page-wide preferences on <html>; per-agent colours go on .app (see App). */
export function applySettings(s: Settings) {
  const root = document.documentElement;
  if (s.theme === "system") delete root.dataset.theme; else root.dataset.theme = s.theme;
  root.style.colorScheme = s.theme === "system" ? "light dark" : s.theme;
  const scale = String(TEXT_SCALE[s.textSize] ?? 1), text = fontStack(s.textFont, "text") ?? "", code = fontStack(s.codeFont, "code") ?? "";
  const changed = root.style.getPropertyValue("--text-scale") !== scale || root.style.getPropertyValue("--user-mono") !== code;
  root.style.setProperty("--text-scale", scale);
  root.style.setProperty("--user-font", text);
  root.style.setProperty("--user-mono", code);
  root.classList.toggle("own-font", Boolean(text));
  root.classList.toggle("own-mono", Boolean(code));
  if (changed) window.dispatchEvent(new Event(TEXT_SIZE_EVENT));
  root.classList.toggle("reduce-motion", s.reduceMotion);
  root.classList.toggle("no-mascots", !s.showMascots);
}

