// The Files pane only reaches inside a session's folder, and never saves over a file that changed on disk.
import { afterAll, beforeAll, expect, test } from "vitest";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkName, copiedFiles, createEntry, importInto, listDir, moveEntry, readFileFor, renameEntry, writeFileFor } from "../src/main/files";

let base = "", root = "", outsideDir = "";
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "zoo-files-"));
  root = join(base, "project");
  outsideDir = join(base, "outside");
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
  writeFileSync(join(root, "blob.bin"), Buffer.from([1, 0, 2, 0]));
  writeFileSync(join(base, "secret.txt"), "outside");
  symlinkSync(join(base, "secret.txt"), join(root, "link-out"));
  symlinkSync(outsideDir, join(root, "link-dir-out"));
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

test("lists folders first", async () => {
  expect((await listDir(root, "")).map((e) => e.name)).toEqual(["link-dir-out", "src", "blob.bin", "link-out"]);
});

test("refuses paths outside the folder, including through a symlink", async () => {
  await expect(readFileFor(root, "../secret.txt")).rejects.toThrow("outside");
  await expect(readFileFor(root, "link-out")).rejects.toThrow("outside");
  await expect(listDir(root, "/etc")).rejects.toThrow("outside");
  await expect(writeFileFor(root, "../new.txt", "x")).rejects.toThrow("outside");
});

test("reads text, spots binary files", async () => {
  expect(await readFileFor(root, "src/a.ts")).toMatchObject({ kind: "text", text: "export const a = 1;\n" });
  expect((await readFileFor(root, "blob.bin")).kind).toBe("binary");
});

test("won't save over a file that changed since it was opened", async () => {
  const opened = await readFileFor(root, "src/a.ts");
  utimesSync(join(root, "src", "a.ts"), new Date(), new Date(Date.now() + 5000)); // someone else wrote it
  await expect(writeFileFor(root, "src/a.ts", "mine", opened.mtime)).rejects.toThrow("CHANGED_ON_DISK");
  await writeFileFor(root, "src/a.ts", "mine"); // "Keep mine"
  expect(await readFileFor(root, "src/a.ts")).toMatchObject({ text: "mine" });
});

test("creates files and folders, and refuses taken names", async () => {
  expect(await createEntry(root, "src", "notes.txt", false)).toEqual({ rel: "src/notes.txt", dir: false });
  expect(await readFileFor(root, "src/notes.txt")).toMatchObject({ kind: "text", text: "" });
  expect(await createEntry(root, "src", "components", true)).toEqual({ rel: "src/components", dir: true });
  expect(await createEntry(root, "src/components", "Box.tsx", false)).toEqual({ rel: "src/components/Box.tsx", dir: false });

  await expect(createEntry(root, "src", "notes.txt", false)).rejects.toThrow("already exists");
  await expect(createEntry(root, "src", "notes.txt", true)).rejects.toThrow("already exists");
  await expect(createEntry(root, "src", "components", true)).rejects.toThrow("already exists");
});

test("refuses bad names, including Windows rules", async () => {
  for (const bad of ["", "   ", ".", "..", "a/b", "a\\b", "a\0b"]) {
    await expect(createEntry(root, "", bad, false)).rejects.toThrow();
  }
  for (const bad of ["a<b", "a>b", "a:b", 'a"b', "a|b", "a?b", "a*b", "CON", "nul.txt", "COM1", "lpt9.log", "dot.", "space "]) {
    expect(() => checkName(bad, true)).toThrow();
  }
  expect(() => checkName("notes.txt", true)).not.toThrow();
});

test("refuses creating or importing outside the folder or through a symlink", async () => {
  await expect(createEntry(root, "..", "escape.txt", false)).rejects.toThrow("outside");
  await expect(createEntry(root, "link-dir-out", "escape.txt", false)).rejects.toThrow("outside");
  await expect(createEntry(root, "", "link-out", false)).rejects.toThrow("outside");

  const extFile = join(outsideDir, "hello.txt");
  writeFileSync(extFile, "hi");
  await expect(importInto(root, "..", [extFile])).rejects.toThrow("outside");
  await expect(importInto(root, "link-dir-out", [extFile])).rejects.toThrow("outside");
  await expect(importInto(root, "", ["relative.txt"])).rejects.toThrow();
  await expect(importInto(root, "", [123 as unknown as string])).rejects.toThrow();
});

test("imports files and folders without overwriting and keeps symlinks as symlinks", async () => {
  const drop = join(outsideDir, "drop");
  mkdirSync(join(drop, "pack"), { recursive: true });
  const srcFile = join(drop, "name.txt");
  writeFileSync(srcFile, "first");
  writeFileSync(join(drop, "pack", "inside.txt"), "hello");
  symlinkSync(join(base, "secret.txt"), join(drop, "pack", "kept-link"));

  const r1 = await importInto(root, "", [srcFile, join(drop, "pack")]);
  expect(r1).toEqual({ added: [{ rel: "name.txt", dir: false }, { rel: "pack", dir: true }], failed: [] });
  expect(readFileSync(join(root, "name.txt"), "utf8")).toBe("first");
  // Originals stay and symlinks inside copied folders are not followed.
  expect(readFileSync(srcFile, "utf8")).toBe("first");
  expect(lstatSync(join(root, "pack", "kept-link")).isSymbolicLink()).toBe(true);
  expect(readlinkSync(join(root, "pack", "kept-link"))).toBe(join(base, "secret.txt"));

  // Second import with the same names gets " (2)" instead of overwriting.
  writeFileSync(srcFile, "second");
  const r2 = await importInto(root, "", [srcFile, join(drop, "pack")]);
  expect(r2).toEqual({ added: [{ rel: "name (2).txt", dir: false }, { rel: "pack (2)", dir: true }], failed: [] });
  expect(readFileSync(join(root, "name.txt"), "utf8")).toBe("first");
  expect(readFileSync(join(root, "name (2).txt"), "utf8")).toBe("second");

  // Top-level symlink is copied as a symlink too.
  const topLink = join(drop, "top-link");
  symlinkSync(join(base, "secret.txt"), topLink);
  const r3 = await importInto(root, "", [topLink]);
  expect(r3).toEqual({ added: [{ rel: "top-link", dir: false }], failed: [] });
  expect(lstatSync(join(root, "top-link")).isSymbolicLink()).toBe(true);
});

test("refuses copying a folder into itself or a subfolder, and keeps going on partial failure", async () => {
  const selfRes = await importInto(root, "src", [join(root, "src")]);
  expect(selfRes.added).toEqual([]);
  expect(selfRes.failed).toHaveLength(1);
  expect(selfRes.failed[0]!.reason).toMatch(/into itself/i);

  const subRes = await importInto(root, "src/components", [join(root, "src")]);
  expect(subRes.added).toEqual([]);
  expect(subRes.failed).toHaveLength(1);
  expect(subRes.failed[0]!.reason).toMatch(/into itself/i);

  const good = join(outsideDir, "good.txt");
  writeFileSync(good, "ok");
  const missing = join(outsideDir, "does-not-exist.txt");
  const partial = await importInto(root, "src", [missing, good, join(root, "src")]);
  expect(partial.added).toEqual([{ rel: "src/good.txt", dir: false }]);
  expect(partial.failed.map((f) => f.name)).toEqual(["does-not-exist.txt", "src"]);
  expect(readFileSync(join(root, "src", "good.txt"), "utf8")).toBe("ok");
});

const project = () => {
  const p = mkdtempSync(join(base, "moves-"));
  mkdirSync(join(p, "a", "sub"), { recursive: true });
  mkdirSync(join(p, "b"));
  mkdirSync(join(p, ".git"));
  writeFileSync(join(p, "a", "one.txt"), "one");
  writeFileSync(join(p, "b", "one.txt"), "other");
  writeFileSync(join(p, ".git", "HEAD"), "ref");
  return p;
};
const names = (dir: string) => readdirSync(dir).sort();

test("renames files and folders, also just the case", async () => {
  const p = project();
  await renameEntry(p, "a/one.txt", "two.txt");
  expect(names(join(p, "a"))).toEqual(["sub", "two.txt"]);
  await renameEntry(p, "a/two.txt", "Two.txt");
  expect(names(join(p, "a"))).toEqual(["Two.txt", "sub"]);
  await renameEntry(p, "a", "A");
  expect(readFileSync(join(p, "A", "Two.txt"), "utf8")).toBe("one");
  await renameEntry(p, "A", "A"); // unchanged: nothing happens
  expect(existsSync(join(p, "A"))).toBe(true);
});

test("never overwrites on rename or move", async () => {
  const p = project();
  writeFileSync(join(p, "a", "two.txt"), "two");
  mkdirSync(join(p, "empty"));
  await expect(renameEntry(p, "a/one.txt", "two.txt")).rejects.toThrow("already exists");
  await expect(renameEntry(p, "a/one.txt", "sub")).rejects.toThrow("already exists");
  await expect(renameEntry(p, "a", "empty")).rejects.toThrow("already exists"); // rename() alone would replace it
  await expect(moveEntry(p, "a/one.txt", "b")).rejects.toThrow("already exists");
  symlinkSync(join(p, "nowhere"), join(p, "dangling"));
  await expect(renameEntry(p, "a/one.txt", "../dangling")).rejects.toThrow("slashes");
  await expect(renameEntry(p, "b", "dangling")).rejects.toThrow("already exists");
  expect(readFileSync(join(p, "a", "one.txt"), "utf8")).toBe("one");
  expect(readFileSync(join(p, "b", "one.txt"), "utf8")).toBe("other");
});

test("moves files and folders, including to the top folder", async () => {
  const p = project();
  await moveEntry(p, "a/one.txt", "");
  await moveEntry(p, "a", "b");
  expect(names(p)).toEqual([".git", "b", "one.txt"]);
  expect(existsSync(join(p, "b", "a", "sub"))).toBe(true);
  await moveEntry(p, "one.txt", ""); // already there
  expect(readFileSync(join(p, "one.txt"), "utf8")).toBe("one");
});

test("refuses moving a folder into itself, the top folder, .git and anything outside", async () => {
  const p = project();
  await expect(moveEntry(p, "a", "a")).rejects.toThrow("into itself");
  await expect(moveEntry(p, "a", "a/sub")).rejects.toThrow("into itself");
  for (const top of ["", ".", "a/.."]) {
    await expect(renameEntry(p, top, "x")).rejects.toThrow("top folder");
    await expect(moveEntry(p, top, "b")).rejects.toThrow("top folder");
  }
  for (const git of [".git", ".git/HEAD"]) {
    await expect(renameEntry(p, git, "x")).rejects.toThrow(".git");
    await expect(moveEntry(p, git, "b")).rejects.toThrow(".git");
  }
  await expect(renameEntry(p, "a", ".GIT")).rejects.toThrow(".git");
  await expect(moveEntry(p, "a", ".git")).rejects.toThrow(".git");
  await expect(renameEntry(p, "../secret.txt", "x")).rejects.toThrow("outside");
  await expect(moveEntry(p, "a", "..")).rejects.toThrow("outside");
  await expect(renameEntry(p, "a/gone", "x")).rejects.toThrow("couldn't be found");
  await expect(moveEntry(p, "a", "b/one.txt")).rejects.toThrow("not a folder");
  symlinkSync(outsideDir, join(p, "out"));
  await expect(moveEntry(p, "a", "out")).rejects.toThrow("outside");
});

test("renaming or moving a link leaves what it points to alone", async () => {
  const p = project();
  symlinkSync(join(base, "secret.txt"), join(p, "file-link"));
  symlinkSync(join(p, "b"), join(p, "dir-link"));
  await renameEntry(p, "file-link", "renamed-link");
  await moveEntry(p, "renamed-link", "a");
  await moveEntry(p, "dir-link", "a");
  expect(readlinkSync(join(p, "a", "renamed-link"))).toBe(join(base, "secret.txt"));
  expect(readlinkSync(join(p, "a", "dir-link"))).toBe(join(p, "b"));
  expect(readFileSync(join(base, "secret.txt"), "utf8")).toBe("outside");
  expect(names(join(p, "b"))).toEqual(["one.txt"]);
});

test.skipIf(process.platform === "win32")("reads the files a Linux file manager copied", () => {
  expect(copiedFiles("copy\nfile:///tmp/a%20b.txt\nfile:///tmp/g%23.txt\0")).toEqual(["/tmp/a b.txt", "/tmp/g#.txt"]);
  expect(copiedFiles("cut\r\nfile:///tmp/x")).toEqual(["/tmp/x"]);
  expect(copiedFiles("copy\nhttps://example.com/a\nplain text\nfile://otherhost/a")).toEqual([]);
});
