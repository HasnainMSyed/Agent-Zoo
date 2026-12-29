// Which files belong to Agent Zoo, for removing it (see removal.ts). Kept apart from Electron so it can be tested.

import { basename, dirname, isAbsolute, join, resolve } from "node:path";

const APP_ID = "io.github.hasnainmsyed.agentzoo";
export type InstallKind = "deb" | "appimage" | "windows" | "mac" | "dev";
type Env = Record<string, string | undefined>;

export function installKind(platform: string, packaged: boolean, exe: string, env: Env): InstallKind {
  if (!packaged) return "dev";
  if (platform === "win32") return "windows";
  if (platform === "darwin") return "mac";
  return env.APPIMAGE ? "appimage" : exe.startsWith("/opt/") ? "deb" : "dev";
}

/** Every folder and file the app keeps outside the program itself. */
export function dataPaths(platform: string, userData: string, home: string, env: Env): string[] {
  if (platform === "win32") return [userData, join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "agent-zoo-updater")];
  if (platform === "darwin") {
    const lib = join(home, "Library");
    return [userData, join(lib, "Caches", "agent-zoo-updater"), join(lib, "Caches", APP_ID), join(lib, "Logs", "agent-zoo"),
      join(lib, "Preferences", `${APP_ID}.plist`), join(lib, "Saved Application State", `${APP_ID}.savedState`)];
  }
  return [userData, join(env.XDG_CACHE_HOME || join(home, ".cache"), "agent-zoo-updater")];
}

/** A last check before anything is deleted for good: full paths, inside some folder, carrying the app's own name. */
export const safeToDelete = (path: string) => isAbsolute(path) && resolve(path) === path && dirname(path) !== resolve(path, "/")
  && /^(agent-zoo|io\.github\.hasnainmsyed\.agentzoo)/.test(basename(path));
