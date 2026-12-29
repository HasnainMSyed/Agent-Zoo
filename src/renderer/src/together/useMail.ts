import { useEffect, useState } from "react";
import type { CrewState } from "@shared/crews";
import type { Letter } from "@shared/mail";

/** Every letter, kept current. */
export function useMail(project?: string): Letter[] {
  const [all, setAll] = useState<Letter[]>([]);
  useEffect(() => { window.agents.zoo.call("mail:list", {}).then(setAll).catch(() => {}); return window.agents.zoo.on("mail:changed", setAll); }, []);
  return project ? all.filter((l) => l.project === project) : all;
}

/** Who the user moved between crews, and which crews are paused. */
export function useCrews(): CrewState {
  const [s, set] = useState<CrewState>({ moved: {}, always: [], paused: [] });
  useEffect(() => { window.agents.zoo.call("crews:state", {}).then(set).catch(() => {}); return window.agents.zoo.on("crews:state", set); }, []);
  return s;
}
