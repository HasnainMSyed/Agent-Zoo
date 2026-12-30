import { useCallback } from "react";

const seen = new Map<string, number>();
/** When something was first shown, for things that don't say when they started waiting. Kept while the page is open. */
export function useMemory() {
  return useCallback((id: string) => {
    if (!seen.has(id)) seen.set(id, Date.now());
    return seen.get(id)!;
  }, []);
}
