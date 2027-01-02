import { describe, expect, it } from "vitest";
import { addBookmark, BOOKMARKS_KEY, loadBookmarks, removeBookmark, safeBookmarkUrl, type BookmarkStorage } from "../src/renderer/src/browser-bookmarks";

function memStorage(): BookmarkStorage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
  };
}

describe("browser bookmarks", () => {
  it("allows only http and https URLs without embedded credentials", () => {
    expect(safeBookmarkUrl("https://claude.ai/projects")).toBe("https://claude.ai/projects");
    expect(safeBookmarkUrl("http://localhost:3000/app")).toBe("http://localhost:3000/app");
    for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,hi", "about:blank", "https://u:p@example.com", "not a url"]) {
      expect(safeBookmarkUrl(bad), bad).toBeNull();
    }
  });

  it("stores, deduplicates, and removes bookmarks per project", () => {
    const store = memStorage();
    addBookmark("/proj/a", "https://claude.ai/projects", "Claude Projects", store, 100);
    addBookmark("/proj/a", "http://localhost:5173", "Dev server", store, 200);
    addBookmark("/proj/b", "https://chatgpt.com/codex", "Codex", store, 300);

    expect(loadBookmarks("/proj/a", store).map((b) => b.url)).toEqual(["http://localhost:5173/", "https://claude.ai/projects"]);
    expect(loadBookmarks("/proj/b", store).map((b) => b.url)).toEqual(["https://chatgpt.com/codex"]);

    // Re-saving updates title and moves to the top without duplicating.
    addBookmark("/proj/a", "https://claude.ai/projects", "Renamed", store, 400);
    expect(loadBookmarks("/proj/a", store)).toEqual([
      { url: "https://claude.ai/projects", title: "Renamed", savedAt: 400 },
      { url: "http://localhost:5173/", title: "Dev server", savedAt: 200 },
    ]);

    // Invalid URLs are ignored.
    addBookmark("/proj/a", "javascript:alert(1)", "Bad", store, 500);
    expect(loadBookmarks("/proj/a", store)).toHaveLength(2);

    removeBookmark("/proj/a", "https://claude.ai/projects", store);
    expect(loadBookmarks("/proj/a", store).map((b) => b.url)).toEqual(["http://localhost:5173/"]);
  });

  it("handles corrupt storage and strips non-http entries safely", () => {
    const store = memStorage();
    store.setItem(BOOKMARKS_KEY, "{not valid json");
    expect(loadBookmarks("/proj/a", store)).toEqual([]);

    store.setItem(BOOKMARKS_KEY, JSON.stringify({
      "/proj/a": [{ url: "javascript:alert(1)", title: "XSS" }, { url: "https://grok.com/share/1", title: "Grok" }],
    }));
    expect(loadBookmarks("/proj/a", store).map((b) => b.url)).toEqual(["https://grok.com/share/1"]);
  });
});
