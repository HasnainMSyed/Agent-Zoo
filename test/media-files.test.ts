// Security and behaviour checks for local/remote media in chat messages.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { fetchRemoteMedia, MEDIA_LIMITS, readMediaFor, verifyPdfForOpen } from "../src/main/files";
import { extractLocalMediaPaths } from "../src/renderer/src/components/media-paths";

let base = "";
let root = "";
let outside = "";

// Tiny valid 1x1 PNG bytes.
const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8cfc000000301010018dd8d0000000049454e44ae426082",
  "hex",
);
const TINY_SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle cx="5" cy="5" r="4"/></svg>');
const TINY_PDF = Buffer.from("%PDF-1.4\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n");

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "zoo-media-"));
  root = join(base, "session");
  outside = join(base, "outside");
  mkdirSync(join(root, "plots"), { recursive: true });
  mkdirSync(outside, { recursive: true });

  writeFileSync(join(root, "plots", "fig1.png"), TINY_PNG);
  writeFileSync(join(root, "plots", "my plot.png"), TINY_PNG);
  writeFileSync(join(root, "plots", "diagram.svg"), TINY_SVG);
  writeFileSync(join(root, "clip.mp3"), Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00]));
  writeFileSync(join(root, "demo.mp4"), Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]));
  writeFileSync(join(root, "paper.pdf"), TINY_PDF);
  writeFileSync(join(root, "fake.pdf"), Buffer.from("#!/bin/sh\necho nope\n"));
  writeFileSync(join(root, "script.sh"), Buffer.from("#!/bin/sh\n"));
  // Oversized image (> MEDIA_LIMITS.image).
  writeFileSync(join(root, "huge.png"), Buffer.alloc(MEDIA_LIMITS.image + 16, 0));

  writeFileSync(join(outside, "secret.png"), TINY_PNG);
  writeFileSync(join(outside, "secret.pdf"), TINY_PDF);
  symlinkSync(join(outside, "secret.png"), join(root, "link-secret.png"));
  symlinkSync(join(outside, "secret.pdf"), join(root, "link-secret.pdf"));
  symlinkSync(outside, join(root, "link-dir"));
  symlinkSync(join(root, "plots", "fig1.png"), join(root, "link-inside.png"));
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("readMediaFor & verifyPdfForOpen path security", () => {
  it("reads image, svg, audio, video, and valid PDF inside the session folder", async () => {
    const png = await readMediaFor(root, "plots/fig1.png");
    expect(png).toMatchObject({ kind: "image", mime: "image/png", name: "fig1.png", rel: "plots/fig1.png" });

    const encoded = await readMediaFor(root, "plots/my%20plot.png");
    expect(encoded).toMatchObject({ kind: "image", mime: "image/png", name: "my plot.png" });

    const svg = await readMediaFor(root, "plots/diagram.svg");
    expect(svg).toMatchObject({ kind: "image", mime: "image/svg+xml", name: "diagram.svg" });

    const audio = await readMediaFor(root, "./clip.mp3");
    expect(audio).toMatchObject({ kind: "audio", mime: "audio/mpeg", name: "clip.mp3" });

    const video = await readMediaFor(root, "demo.mp4");
    expect(video).toMatchObject({ kind: "video", mime: "video/mp4", name: "demo.mp4" });

    const pdf = await readMediaFor(root, "paper.pdf");
    expect(pdf).toMatchObject({ kind: "pdf", mime: "application/pdf", name: "paper.pdf", size: TINY_PDF.length });

    // Symlink staying inside the session folder is allowed.
    const inLink = await readMediaFor(root, "link-inside.png");
    expect(inLink).toMatchObject({ kind: "image", rel: "plots/fig1.png" });

    // file:// URL pointing inside the session folder is converted to bytes (never passed as file:// to renderer).
    const fileUrlInside = await readMediaFor(root, pathToFileURL(join(root, "plots", "fig1.png")).toString());
    expect(fileUrlInside).toMatchObject({ kind: "image", rel: "plots/fig1.png" });
  });

  it("refuses a path on another computer without looking there", async () => {
    for (const bad of ["//server/share/a.png", "\\\\server\\share\\a.png", "%5C%5Cserver%5Cshare%5Ca.png", "//server/share/a.pdf"]) {
      expect((await readMediaFor(root, bad)).kind, bad).toBe("outside");
    }
  });

  it("refuses .. traversal, absolute paths outside root, symlinks outside root, and file:// escapes", async () => {
    for (const bad of [
      "../outside/secret.png",
      "plots/../../outside/secret.png",
      join(outside, "secret.png"),
      "link-secret.png",
      "link-dir/secret.png",
      "../nonexistent.png",
      pathToFileURL(join(outside, "secret.png")).toString(),
    ]) {
      const res = await readMediaFor(root, bad);
      expect(res.kind, `expected outside for ${bad}`).toBe("outside");
    }
  });

  it("refuses non-file URL schemes, null bytes, remote file:// hosts, directories, and unsupported extensions", async () => {
    for (const bad of [
      "https://example.com/a.png",
      "http://example.com/a.png",
      "data:image/png;base64,AAAA",
      "javascript:alert(1)",
      "file://otherhost/share/a.png",
      "plots/fig1.png\0.png",
      "plots",
      "script.sh",
      "fake.pdf",
    ]) {
      const res = await readMediaFor(root, bad);
      expect(res.kind, `expected unsupported for ${bad}`).toBe("unsupported");
    }
  });

  it("enforces file size limits", async () => {
    const res = await readMediaFor(root, "huge.png");
    expect(res).toMatchObject({ kind: "too-big", mediaKind: "image", name: "huge.png" });
  });

  it("verifyPdfForOpen allows only real PDFs inside the session folder", async () => {
    const okPath = await verifyPdfForOpen(root, "paper.pdf");
    expect(okPath.endsWith("paper.pdf")).toBe(true);

    await expect(verifyPdfForOpen(root, "fake.pdf")).rejects.toThrow(/valid PDF/i);
    await expect(verifyPdfForOpen(root, "script.sh")).rejects.toThrow(/Only PDF/i);
    await expect(verifyPdfForOpen(root, "../outside/secret.pdf")).rejects.toThrow(/outside/i);
    await expect(verifyPdfForOpen(root, "link-secret.pdf")).rejects.toThrow(/outside/i);
    await expect(verifyPdfForOpen(root, "link-dir/secret.pdf")).rejects.toThrow(/outside/i);
  });

  it("fetchRemoteMedia rejects non-http(s) URLs and embedded credentials before touching the network", async () => {
    for (const bad of [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:image/svg+xml,<svg/>",
      "ftp://example.com/a.png",
      "https://user:pass@example.com/a.png",
      "not a url",
    ]) {
      const res = await fetchRemoteMedia(bad);
      expect(res.ok, `expected rejection for ${bad}`).toBe(false);
    }
  });
});

describe("extractLocalMediaPaths", () => {
  it("finds bare local media paths while skipping code fences, remote URLs, and explicit Markdown refs", () => {
    const md = [
      "I generated plots/convergence.png and `output/demo.mp4` plus report.pdf.",
      "Already embedded: ![fig](plots/inline.png) and [doc](slides.pdf).",
      "Remote URL: https://example.com/photo.png and bare domain example.com/other.png.",
      "```python",
      'plt.savefig("ignored/inside_code.png")',
      "```",
    ].join("\n");

    expect(extractLocalMediaPaths(md)).toEqual([
      "plots/convergence.png",
      "output/demo.mp4",
      "report.pdf",
    ]);
  });
});
