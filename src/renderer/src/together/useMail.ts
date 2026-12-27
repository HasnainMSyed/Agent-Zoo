import { useEffect, useState } from "react";
import type { Letter } from "@shared/mail";

/** Every letter, kept current. */
export function useMail(project?: string): Letter[] {
  const [all, setAll] = useState<Letter[]>([]);
  useEffect(() => { window.agents.zoo.call("mail:list", {}).then(setAll).catch(() => {}); return window.agents.zoo.on("mail:changed", setAll); }, []);
  return project ? all.filter((l) => l.project === project) : all;
}
