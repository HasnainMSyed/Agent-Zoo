import { expect, it } from "vitest";
import { dataPaths, installKind, safeToDelete } from "../src/main/removal-paths";

it("knows how it was installed", () => {
  expect(installKind("linux", true, "/opt/Agent Zoo/agent-zoo", {})).toBe("deb");
  expect(installKind("linux", true, "/tmp/.mount_x/agent-zoo", { APPIMAGE: "/home/a/Agent-Zoo.AppImage" })).toBe("appimage");
  expect(installKind("linux", true, "/home/a/unpacked/agent-zoo", {})).toBe("dev");
  expect(installKind("win32", true, "C:\\x.exe", {})).toBe("windows");
  expect(installKind("darwin", false, "/x", {})).toBe("dev");
});

it("only ever lists the app's own folders", () => {
  for (const [platform, data] of [["linux", "/home/a/.config/agent-zoo"], ["darwin", "/Users/a/Library/Application Support/agent-zoo"]] as const) {
    const list = dataPaths(platform, data, "/home/a", {});
    expect(list).toContain(data);
    expect(list.every(safeToDelete)).toBe(true);
  }
});

it("refuses anything that isn't the app's", () => {
  for (const p of ["/", "/home/a", "/home/a/.config", "agent-zoo", "/agent-zoo", "/home/a/agent-zoo/..", "/home/a/.claude"]) expect(safeToDelete(p)).toBe(false);
});
