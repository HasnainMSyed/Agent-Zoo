import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ARTIFACT_TEXT_MAX, geminiBrainDir, readArtifactFor } from "../src/main/artifacts";

describe("geminiBrainDir", () => {
  it("builds ~/.gemini/antigravity-cli/brain/<id> for safe session ids", () => {
    expect(geminiBrainDir("24857e9b-062e-4369-a31a-00f650807fa3", "/home/alice"))
      .toBe(join("/home/alice", ".gemini", "antigravity-cli", "brain", "24857e9b-062e-4369-a31a-00f650807fa3"));
  });

  it("refuses traversal, slashes, dots, and control chars in session ids", () => {
    for (const bad of ["", ".", "..", "../other", "a/b", "a\\b", "foo..bar", "id\0x", "id with space"]) {
      expect(geminiBrainDir(bad, "/home/alice")).toBeNull();
    }
  });
});

describe("readArtifactFor", () => {
  let base: string;
  let brain: string;
  let sibling: string;
  let outsideFile: string;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "zoo-artifacts-"));
    brain = join(base, "brain", "sess-1");
    sibling = join(base, "brain", "sess-1-other");
    await mkdir(join(brain, "sub"), { recursive: true });
    await mkdir(sibling, { recursive: true });
    outsideFile = join(base, "secret.txt");
    await writeFile(outsideFile, "top secret", "utf8");
    await writeFile(join(sibling, "leak.md"), "sibling secret", "utf8");
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("reads markdown, image, and HTML (as source) inside the session's brain folder", async () => {
    const md = join(brain, "plan.md");
    const png = join(brain, "diagram.png");
    const html = join(brain, "preview.html");
    await writeFile(md, "# Hello\n\nBody", "utf8");
    await writeFile(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    await writeFile(html, "<script>alert(1)</script><h1>Hi</h1>", "utf8");

    expect(await readArtifactFor(brain, md)).toMatchObject({ kind: "markdown", text: "# Hello\n\nBody", name: "plan.md" });
    expect(await readArtifactFor(brain, "plan.md")).toMatchObject({ kind: "markdown", name: "plan.md" });
    const imgRes = await readArtifactFor(brain, png);
    expect(imgRes).toMatchObject({ kind: "image", mime: "image/png", name: "diagram.png" });
    expect(await readArtifactFor(brain, html)).toMatchObject({
      kind: "source", lang: "html", html: true, text: "<script>alert(1)</script><h1>Hi</h1>", name: "preview.html",
    });
  });

  it("refuses ../ traversal, absolute paths outside brain, and sibling-prefix folders", async () => {
    expect(await readArtifactFor(brain, "../../secret.txt")).toMatchObject({ kind: "outside" });
    expect(await readArtifactFor(brain, "../sess-1-other/leak.md")).toMatchObject({ kind: "outside" });
    expect(await readArtifactFor(brain, outsideFile)).toMatchObject({ kind: "outside" });
    expect(await readArtifactFor(brain, join(sibling, "leak.md"))).toMatchObject({ kind: "outside" });
    expect(await readArtifactFor(brain, "../nonexistent.md")).toMatchObject({ kind: "outside" });
    expect(await readArtifactFor(brain, "https://example.com/a.md")).toMatchObject({ kind: "outside" });
    expect(await readArtifactFor(brain, "javascript:alert(1)")).toMatchObject({ kind: "outside" });
  });

  it("refuses symlinks that escape the session's brain folder", async () => {
    const fileLink = join(brain, "escape.md");
    await symlink(outsideFile, fileLink);
    expect(await readArtifactFor(brain, fileLink)).toMatchObject({ kind: "outside" });
    expect(await readArtifactFor(brain, "escape.md")).toMatchObject({ kind: "outside" });

    const dirLink = join(brain, "dir-escape");
    await symlink(sibling, dirLink);
    expect(await readArtifactFor(brain, join(dirLink, "leak.md"))).toMatchObject({ kind: "outside" });
  });

  it("allows symlinks that stay inside the session's brain folder", async () => {
    const target = join(brain, "sub", "real.md");
    const link = join(brain, "alias.md");
    await writeFile(target, "inside ok", "utf8");
    await symlink(target, link);
    expect(await readArtifactFor(brain, link)).toMatchObject({ kind: "markdown", text: "inside ok" });
  });

  it("enforces size limits and rejects binary or missing files cleanly", async () => {
    const big = join(brain, "huge.md");
    await writeFile(big, "a".repeat(ARTIFACT_TEXT_MAX + 16), "utf8");
    expect(await readArtifactFor(brain, big)).toMatchObject({ kind: "too-big", name: "huge.md", limit: ARTIFACT_TEXT_MAX });

    const bin = join(brain, "raw.txt");
    await writeFile(bin, Buffer.from([0x61, 0x00, 0x62]));
    expect(await readArtifactFor(brain, bin)).toMatchObject({ kind: "unsupported" });

    expect(await readArtifactFor(brain, join(brain, "missing.md"))).toMatchObject({ kind: "not-found" });
    expect(await readArtifactFor(join(base, "no-such-brain"), "../secret.txt")).toMatchObject({ kind: "outside" });
  });
});
