// Shared types for safe main-process reads of Gemini (Antigravity) local artifacts.

export type ArtifactContent =
  | { kind: "markdown"; text: string; name: string; size: number }
  | { kind: "source"; text: string; lang: string; html?: boolean; name: string; size: number }
  | { kind: "image"; mime: string; data: Uint8Array; name: string; size: number }
  | { kind: "too-big"; name: string; size: number; limit: number }
  | { kind: "outside" | "not-found" | "unsupported"; reason: string };
